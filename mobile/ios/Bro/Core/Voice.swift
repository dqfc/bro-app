import AVFoundation
import Observation
import UIKit
import WebRTC

/** What one person is sending. */
struct PeerMedia {
    var mic: RTCAudioTrack?
    var camera: RTCVideoTrack?
    var screen: RTCVideoTrack?
    var screenAudio: RTCAudioTrack?
}

/** Quality caps, the same as the website's. */
private enum Caps {
    static let mic = 64_000
    static let camera = 600_000
    static let cameraHeight = 540.0
    static let screen = 1_000_000
    static let fps = 30
}

@MainActor
@Observable
final class Voice {
    static let shared = Voice()

    var channelId: String?
    var joining = false
    var muted = false
    var deafened = false
    var cameraOn = false
    var frontCamera = true
    var screenOn = false
    /** Our own camera, for the preview. */
    var localCamera: RTCVideoTrack?
    var remote: [String: PeerMedia] = [:]
    var connected: [String: Bool] = [:]
    var speaking: Set<String> = []

    @ObservationIgnored private var peers: [String: Peer] = [:]
    @ObservationIgnored private var mic: RTCAudioTrack?
    @ObservationIgnored private var micStream = ""
    @ObservationIgnored private var cameraStream = ""
    @ObservationIgnored private var capturer: RTCCameraVideoCapturer?
    @ObservationIgnored private var screenStream = ""
    @ObservationIgnored private var screenTrack: RTCVideoTrack?
    @ObservationIgnored private var screenSource: RTCVideoSource?
    @ObservationIgnored private var receiver: ScreenReceiver?
    @ObservationIgnored private var ice: [RTCIceServer] = []
    @ObservationIgnored private var session = 0
    /** Whether iOS is running this call, and with it the sound. */
    @ObservationIgnored private var bySystem = false
    @ObservationIgnored private var soundOn = false
    @ObservationIgnored private var sayLeft = false
    @ObservationIgnored private var saidJoined = false
    @ObservationIgnored private var meter: Task<Void, Never>?
    @ObservationIgnored private var lastLoud: [String: Date] = [:]

    private var store: Store { Store.shared }

    @ObservationIgnored private(set) lazy var factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        let encoder = RTCDefaultVideoEncoderFactory()
        let decoder = RTCDefaultVideoDecoderFactory()
        return RTCPeerConnectionFactory(encoderFactory: encoder, decoderFactory: decoder)
    }()

    private init() {}

    // MARK: Joining and leaving

    func join(_ id: String) {
        guard channelId != id, !joining else { return }
        leave(sound: false, next: id)
        session += 1
        let mine = session
        joining = true
        saidJoined = false
        sayLeft = false
        if store.ringing?.channelId == id { store.stopRinging() }
        Task {
            do {
                guard await AVAudioApplication.requestRecordPermission() else {
                    throw ApiError(status: 0, message: "Bro app can't use your microphone. Allow it in Settings, under Bro app.")
                }
                let got: IceReply = try await Api.get("ice")
                guard mine == session else { return }
                ice = got.iceServers.map { RTCIceServer(urlStrings: $0.urls, username: $0.username, credential: $0.credential) }
                let taken = await SystemCalls.shared.start(id, name: store.channel(id).map { store.title($0) } ?? "Bro app")
                guard mine == session else { return }
                try startAudio(bySystem: taken)
                micStream = UUID().uuidString
                let prefs = store.prefs
                let source = factory.audioSource(with: RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: [
                    "googEchoCancellation": prefs.echoCancellation ? "true" : "false",
                    "googNoiseSuppression": prefs.noiseSuppression ? "true" : "false",
                    "googAutoGainControl": "true",
                    "googHighpassFilter": "true",
                ]))
                mic = factory.audioTrack(with: source, trackId: UUID().uuidString)
                channelId = id
                joining = false
                applyMute()
                announceJoin()
                for v in store.voice where v.channelId == id { connect(v.connId) }
                sayJoined()
                if store.channel(id)?.type != .dm { SystemCalls.shared.connected() }
                startMeter()
                waitForScreen()
                holdOpen()
            } catch {
                guard mine == session else { return }
                joining = false
                stopAudio()
                SystemCalls.shared.ended()
                if !(error is CancellationError) { store.say(errorText(error), bad: true) }
            }
        }
    }

    private struct IceReply: Decodable { var iceServers: [IceServer] }

    /** `next` is the channel you're moving to, if any. iOS may already have started that call. */
    func leave(tellServer: Bool = true, sound: Bool = true, next: String? = nil) {
        session += 1
        joining = false
        guard channelId != nil else {
            if next == nil { stopAudio() }
            return SystemCalls.shared.ended(unless: next)
        }
        if tellServer { Socket.shared.send(["op": "voice_leave"]) }
        stopCamera(announce: false)
        receiver?.close()
        receiver = nil
        screenChanged(false, announce: false)
        closePeers()
        mic = nil
        meter?.cancel()
        meter = nil
        lastLoud = [:]
        channelId = nil
        speaking = []
        CallWindow.shared.reset()
        holdOpen()
        let waits = bySystem
        stopAudio()
        SystemCalls.shared.ended(unless: next)
        guard sound else { return }
        // iOS is still letting go of the sound, which would cut this off.
        if waits { sayLeft = true } else { Sounds.shared.play(.leave) }
    }

    private func closePeers() {
        for peer in peers.values { peer.close() }
        peers = [:]
        remote = [:]
        connected = [:]
    }

    /** After the connection drops we get a new id, so rebuild the call. */
    func reconnected() {
        guard let channelId else { return }
        guard store.channel(channelId) != nil else { return leave(tellServer: false) }
        closePeers()
        announceJoin()
        announceState()
        // Our own old connection may linger for a moment.
        for v in store.voice where v.channelId == channelId && v.userId != store.me?.id { connect(v.connId) }
        holdOpen()
    }

    private func announceJoin() {
        guard let channelId else { return }
        Socket.shared.send(["op": "voice_join", "channelId": channelId, "muted": muted, "deafened": deafened])
    }

    private func announceState() {
        guard channelId != nil else { return }
        Socket.shared.send(["op": "voice_update", "muted": muted || deafened, "deafened": deafened, "camera": cameraOn, "screen": screenOn])
    }

    // MARK: The phone's audio

    /** The speaker unless something better is plugged in or paired. */
    private func configuration(shared: Bool) -> RTCAudioSessionConfiguration {
        let config = RTCAudioSessionConfiguration.webRTC()
        config.category = AVAudioSession.Category.playAndRecord.rawValue
        config.mode = AVAudioSession.Mode.videoChat.rawValue
        config.categoryOptions = [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]
        if shared { config.categoryOptions.insert(.mixWithOthers) }
        // WebRTC applies this itself whenever it starts sound, so it can't undo ours.
        RTCAudioSessionConfiguration.setWebRTC(config)
        return config
    }

    private func startAudio(bySystem: Bool) throws {
        guard bySystem else { return try startSound() }
        prepareForSystem()
        if SystemCalls.shared.soundOn { return systemStartedSound() }
        // iOS sometimes forgets to say when, so don't leave anyone in silence.
        let mine = session
        Task {
            try? await Task.sleep(for: .seconds(3))
            if mine == session, !soundOn { try? startSound() }
        }
    }

    /** Has to be ready before iOS starts the call, because it's iOS that turns the sound on. */
    func prepareForSystem() {
        Sounds.shared.inCall = true
        bySystem = true
        let audio = RTCAudioSession.sharedInstance()
        audio.useManualAudio = true
        audio.lockForConfiguration()
        defer { audio.unlockForConfiguration() }
        do { try audio.setConfiguration(configuration(shared: false)) } catch { print("Couldn't set up the call's sound:", error) }
    }

    /** Without iOS running the call, turns the sound on right away. */
    private func startSound() throws {
        Sounds.shared.inCall = true
        bySystem = false
        let audio = RTCAudioSession.sharedInstance()
        audio.useManualAudio = true
        audio.lockForConfiguration()
        defer { audio.unlockForConfiguration() }
        try audio.setConfiguration(configuration(shared: true), active: true)
        audio.isAudioEnabled = true
        soundStarted()
    }

    /** iOS dropped its side of the call. Joining does this by itself once it has waited a moment. */
    func systemGone() {
        soundOn = false
        if channelId != nil { try? startSound() }
    }

    func systemStartedSound() {
        guard Sounds.shared.inCall else { return }
        RTCAudioSession.sharedInstance().isAudioEnabled = true
        soundStarted()
    }

    private func soundStarted() {
        guard !soundOn else { return }
        soundOn = true
        sayJoined()
        holdOpen()
    }

    /** Once per call, as soon as you're in and can hear it. */
    private func sayJoined() {
        guard soundOn, channelId != nil, !saidJoined else { return }
        saidJoined = true
        Sounds.shared.play(.join)
    }

    /** The end of a call, or something more important such as a phone call. */
    func systemStoppedSound() {
        soundOn = false
        // We took over from iOS during the call.
        if Sounds.shared.inCall, !bySystem, channelId != nil { try? startSound() }
        guard !Sounds.shared.inCall else { return }
        Sounds.shared.useAppSession()
        Sounds.shared.keepAwake()
        guard sayLeft else { return }
        sayLeft = false
        Sounds.shared.play(.leave)
    }

    private func stopAudio() {
        guard Sounds.shared.inCall else { return }
        let audio = RTCAudioSession.sharedInstance()
        audio.isAudioEnabled = false
        Sounds.shared.inCall = false
        soundOn = false
        if bySystem {
            bySystem = false
            // It says when it's done. If it doesn't, carry on anyway.
            Task {
                try? await Task.sleep(for: .seconds(2))
                if !Sounds.shared.inCall { systemStoppedSound() }
            }
            return
        }
        audio.lockForConfiguration()
        // Fails if WebRTC is still letting go of it, which is harmless.
        try? audio.setActive(false)
        audio.unlockForConfiguration()
        Sounds.shared.useAppSession()
        Sounds.shared.keepAwake()
    }

    private func holdOpen() {
        Sounds.shared.holdCallOpen(channelId != nil && peers.isEmpty && soundOn)
        UIApplication.shared.isIdleTimerDisabled = channelId != nil && (cameraOn || remote.values.contains { $0.camera != nil || $0.screen != nil })
    }

    // MARK: Everyone else

    @discardableResult
    private func connect(_ connId: String) -> Peer? {
        guard connId != store.connId else { return nil }
        if let known = peers[connId] { return known }
        guard let peer = Peer(id: connId, polite: store.connId < connId, ice: ice, voice: self) else { return nil }
        peers[connId] = peer
        if let mic { peer.add(mic, stream: micStream) }
        if let localCamera { peer.add(localCamera, stream: cameraStream) }
        if let screenTrack { peer.add(screenTrack, stream: screenStream, screen: true) }
        holdOpen()
        return peer
    }

    func peerChanged(_ v: VoiceState, isNew: Bool) {
        guard let channelId, v.channelId == channelId, v.connId != store.connId else { return }
        connect(v.connId)
        if isNew { Sounds.shared.play(.join) }
    }

    func peerLeft(_ connId: String) {
        guard let peer = peers.removeValue(forKey: connId) else { return }
        peer.close()
        remote[connId] = nil
        connected[connId] = nil
        speaking.remove(connId)
        Sounds.shared.play(.leave)
        holdOpen()
    }

    func signal(from: String, _ data: SignalData) {
        guard let channelId, store.voice.contains(where: { $0.connId == from && $0.channelId == channelId }) else { return }
        connect(from)?.receive(data)
    }

    fileprivate func published(_ id: String, _ media: PeerMedia) {
        guard peers[id] != nil else { return }
        remote[id] = media
        applyOutput()
        holdOpen()
    }

    fileprivate func stateChanged(_ id: String, connected isConnected: Bool) {
        guard peers[id] != nil else { return }
        connected[id] = isConnected
        if isConnected { SystemCalls.shared.connected() }
    }

    /** Which stream carries what, so the other side can label them. */
    fileprivate func outgoing() -> [String: String] {
        var out: [String: String] = [:]
        if mic != nil { out[micStream] = MediaKind.mic.rawValue }
        if localCamera != nil { out[cameraStream] = MediaKind.camera.rawValue }
        if screenTrack != nil { out[screenStream] = MediaKind.screen.rawValue }
        return out
    }

    // MARK: Muting

    func toggleMute() {
        // Unmuting while deafened undoes both, so you can hear the reply.
        if deafened {
            deafened = false
            muted = false
        } else {
            muted.toggle()
        }
        Sounds.shared.play(muted ? .mute : .unmute)
        applyMute()
        announceState()
    }

    func toggleDeafen() {
        deafened.toggle()
        Sounds.shared.play(deafened ? .mute : .unmute)
        applyMute()
        announceState()
    }

    private func applyMute() {
        mic?.isEnabled = !muted && !deafened
        if channelId != nil { SystemCalls.shared.muted(muted || deafened) }
        applyOutput()
    }

    /** Applies deafen and each person's volume. */
    func applyOutput() {
        for (id, media) in remote {
            let userId = store.voice.first { $0.connId == id }?.userId ?? ""
            let volume = store.prefs.volumes[userId] ?? 1
            for track in [media.mic, media.screenAudio].compactMap({ $0 }) {
                track.isEnabled = !deafened
                track.source.volume = volume
            }
        }
    }

    // MARK: Camera

    func toggleCamera() {
        if cameraOn { return stopCamera(announce: true) }
        Task {
            guard await AVCaptureDevice.requestAccess(for: .video) else {
                return store.say("Bro app can't use your camera. Allow it in Settings, under Bro app.", bad: true)
            }
            guard channelId != nil, !cameraOn else { return }
            let source = factory.videoSource()
            let camera = RTCCameraVideoCapturer(delegate: source)
            guard startCapture(camera) else { return store.say("Couldn't start your camera", bad: true) }
            let track = factory.videoTrack(with: source, trackId: UUID().uuidString)
            capturer = camera
            cameraStream = UUID().uuidString
            localCamera = track
            cameraOn = true
            for peer in peers.values { peer.add(track, stream: cameraStream) }
            Sounds.shared.play(.unmute)
            announceState()
            holdOpen()
        }
    }

    func flipCamera() {
        guard let capturer else { return }
        frontCamera.toggle()
        if !startCapture(capturer) { frontCamera.toggle() }
    }

    private func startCapture(_ camera: RTCCameraVideoCapturer) -> Bool {
        let devices = RTCCameraVideoCapturer.captureDevices()
        let side: AVCaptureDevice.Position = frontCamera ? .front : .back
        guard let device = devices.first(where: { $0.position == side }) ?? devices.first else { return false }
        // The smallest picture that's still at least 960 wide.
        let formats = RTCCameraVideoCapturer.supportedFormats(for: device).sorted {
            CMVideoFormatDescriptionGetDimensions($0.formatDescription).width < CMVideoFormatDescriptionGetDimensions($1.formatDescription).width
        }
        guard let format = formats.first(where: { CMVideoFormatDescriptionGetDimensions($0.formatDescription).width >= 960 }) ?? formats.last else { return false }
        let fastest = format.videoSupportedFrameRateRanges.map(\.maxFrameRate).max() ?? 30
        camera.startCapture(with: device, format: format, fps: min(Caps.fps, Int(fastest)))
        return true
    }

    private func stopCamera(announce: Bool) {
        guard cameraOn, let track = localCamera else { return }
        capturer?.stopCapture()
        capturer = nil
        localCamera = nil
        cameraOn = false
        for peer in peers.values { peer.remove(track) }
        if announce {
            announceState()
            Sounds.shared.play(.mute)
        }
        holdOpen()
    }

    // MARK: Screen

    /** Sharing starts from Apple's own button, so be ready for it during every call. */
    private func waitForScreen() {
        let made = ScreenReceiver { [weak self] on in self?.screenChanged(on, announce: true) }
        made.listen()
        receiver = made
    }

    func stopScreen() { receiver?.hangUp() }

    private func screenChanged(_ on: Bool, announce: Bool) {
        guard on != screenOn, !on || channelId != nil else { return }
        screenOn = on
        if on {
            let source = factory.videoSource(forScreenCast: true)
            let track = factory.videoTrack(with: source, trackId: UUID().uuidString)
            receiver?.delegate = source
            screenSource = source
            screenTrack = track
            screenStream = UUID().uuidString
            for peer in peers.values { peer.add(track, stream: screenStream, screen: true) }
        } else {
            if let screenTrack { for peer in peers.values { peer.remove(screenTrack) } }
            receiver?.delegate = nil
            screenTrack = nil
            screenSource = nil
        }
        if announce { announceState() }
    }

    /** Our own screen, for the preview. */
    var localScreen: RTCVideoTrack? { screenOn ? screenTrack : nil }

    /** Anyone in the call starting or stopping, us included. */
    func screenHeard(_ v: VoiceState, was: Bool) {
        guard let channelId, v.channelId == channelId, v.screen != was else { return }
        Sounds.shared.play(v.screen ? .share : .unshare)
    }

    // MARK: Who's talking

    private func startMeter() {
        meter?.cancel()
        meter = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                guard let self, !Task.isCancelled else { return }
                for (id, peer) in self.peers {
                    peer.levels { [weak self] mine, theirs in self?.heard(id, mine: mine, theirs: theirs) }
                }
                self.updateSpeaking()
            }
        }
    }

    private func heard(_ id: String, mine: Double, theirs: Double) {
        if theirs > 0.02 { lastLoud[id] = Date() }
        if mine > 0.02 && !muted && !deafened { lastLoud[store.connId] = Date() }
    }

    private func updateSpeaking() {
        // Hold briefly so it doesn't flicker between words.
        let now = Date()
        let next = Set(lastLoud.filter { now.timeIntervalSince($0.value) < 0.6 }.keys)
        if next != speaking { speaking = next }
    }
}

/** One connection to one other person, using the "perfect negotiation" pattern. */
@MainActor
private final class Peer: NSObject {
    let id: String
    private let polite: Bool
    private let pc: RTCPeerConnection
    private unowned let voice: Voice
    private var makingOffer = false
    private var ignoreOffer = false
    private var senders: [String: RTCRtpSender] = [:]
    private var screens: Set<String> = []
    private var kinds: [String: MediaKind] = [:]
    /** Tracks they're sending, by stream. */
    private var incoming: [String: [RTCMediaStreamTrack]] = [:]
    private var queue: [SignalData] = []
    private var working = false
    private var closed = false
    private var retry: Task<Void, Never>?

    init?(id: String, polite: Bool, ice: [RTCIceServer], voice: Voice) {
        let config = RTCConfiguration()
        config.iceServers = ice
        config.sdpSemantics = .unifiedPlan
        config.bundlePolicy = .maxBundle
        config.continualGatheringPolicy = .gatherContinually
        // Lets our side drop its own offer when both arrive at once.
        config.enableImplicitRollback = true
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard let pc = voice.factory.peerConnection(with: config, constraints: constraints, delegate: nil) else { return nil }
        self.id = id
        self.polite = polite
        self.pc = pc
        self.voice = voice
        super.init()
        pc.delegate = self
        guard !polite else { return }
        // Starts over if a connection has made no progress for a while.
        retry = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(12))
                guard let self, !Task.isCancelled else { return }
                if [.new, .connecting, .failed].contains(self.pc.connectionState) { self.pc.restartIce() }
            }
        }
    }

    func close() {
        closed = true
        retry?.cancel()
        pc.delegate = nil
        pc.close()
    }

    func add(_ track: RTCMediaStreamTrack, stream: String, screen: Bool = false) {
        guard senders[track.trackId] == nil, let sender = pc.add(track, streamIds: [stream]) else { return }
        senders[track.trackId] = sender
        guard screen else { return }
        screens.insert(track.trackId)
        // The phone's own H.264 encoder can stop when the app is in the background, which is when you share a screen.
        guard let transceiver = pc.transceivers.first(where: { $0.sender.senderId == sender.senderId }) else { return }
        let codecs = voice.factory.rtpSenderCapabilities(forKind: kRTCMediaStreamTrackKindVideo).codecs
        let isVp8 = { (codec: RTCRtpCodecCapability) in codec.name.uppercased() == "VP8" }
        transceiver.setCodecPreferences(codecs.filter(isVp8) + codecs.filter { !isVp8($0) })
    }

    func remove(_ track: RTCMediaStreamTrack) {
        guard let sender = senders.removeValue(forKey: track.trackId) else { return }
        _ = pc.removeTrack(sender)
    }

    // MARK: Signalling

    private func send(_ data: [String: Any]) {
        Socket.shared.send(["op": "signal", "to": id, "data": data])
    }

    private func describe() {
        guard let local = pc.localDescription else { return }
        send(["description": ["type": RTCSessionDescription.string(for: local.type), "sdp": local.sdp], "streams": voice.outgoing()])
    }

    private func setLocal() async throws {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            pc.setLocalDescriptionWithCompletionHandler { error in
                if let error { done.resume(throwing: error) } else { done.resume() }
            }
        }
    }

    private func setRemote(_ sdp: RTCSessionDescription) async throws {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            pc.setRemoteDescription(sdp) { error in
                if let error { done.resume(throwing: error) } else { done.resume() }
            }
        }
    }

    private func addCandidate(_ candidate: RTCIceCandidate) async throws {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            pc.add(candidate) { error in
                if let error { done.resume(throwing: error) } else { done.resume() }
            }
        }
    }

    private func offer() async {
        // The other side opens. If both did at once, one would have to roll back.
        if closed || (polite && pc.remoteDescription == nil) { return }
        makingOffer = true
        defer { makingOffer = false }
        do {
            try await setLocal()
            if !closed { describe() }
        } catch {
            if !closed { print("Couldn't start a call offer:", error) }
        }
    }

    /** Signals are handled strictly one at a time, in the order they arrived. */
    func receive(_ data: SignalData) {
        queue.append(data)
        guard !working else { return }
        working = true
        Task {
            while !queue.isEmpty && !closed {
                let next = queue.removeFirst()
                do {
                    try await process(next)
                } catch {
                    print("Call signal failed:", error)
                }
            }
            working = false
        }
    }

    private func process(_ data: SignalData) async throws {
        if let description = data.description {
            let isOffer = description.type == "offer"
            let collision = isOffer && (makingOffer || pc.signalingState != .stable)
            ignoreOffer = !polite && collision
            if ignoreOffer { return }
            if let streams = data.streams { kinds = streams }
            try await setRemote(RTCSessionDescription(type: RTCSessionDescription.type(for: description.type), sdp: description.sdp ?? ""))
            if isOffer {
                try await setLocal()
                if !closed { describe() }
            }
            publish()
            tune()
        } else if let candidate = data.candidate, let sdp = candidate.candidate, !sdp.isEmpty {
            do {
                try await addCandidate(RTCIceCandidate(sdp: sdp, sdpMLineIndex: Int32(candidate.sdpMLineIndex ?? 0), sdpMid: candidate.sdpMid))
            } catch {
                if !ignoreOffer { throw error }
            }
        }
    }

    private func publish() {
        guard !closed else { return }
        var media = PeerMedia()
        for (stream, kind) in kinds {
            for track in incoming[stream] ?? [] {
                let audio = track as? RTCAudioTrack
                let video = track as? RTCVideoTrack
                switch kind {
                case .mic: media.mic = audio ?? media.mic
                case .camera: media.camera = video ?? media.camera
                case .screen:
                    media.screen = video ?? media.screen
                    media.screenAudio = audio ?? media.screenAudio
                }
            }
        }
        voice.published(id, media)
    }

    /** Applies the quality caps. */
    private func tune() {
        for (track, sender) in senders {
            let parameters = sender.parameters
            guard let encoding = parameters.encodings.first else { continue }
            if sender.track is RTCAudioTrack {
                encoding.maxBitrateBps = NSNumber(value: Caps.mic)
            } else {
                encoding.maxBitrateBps = NSNumber(value: screens.contains(track) ? Caps.screen : Caps.camera)
                encoding.maxFramerate = NSNumber(value: Caps.fps)
            }
            sender.parameters = parameters
        }
    }

    /** How loud we and they are, from 0 to 1. */
    func levels(_ done: @escaping @MainActor (Double, Double) -> Void) {
        guard !closed, pc.connectionState == .connected else { return }
        pc.statistics { report in
            var mine = 0.0
            var theirs = 0.0
            for stat in report.statistics.values {
                guard stat.values["kind"] as? String == "audio", let level = (stat.values["audioLevel"] as? NSNumber)?.doubleValue else { continue }
                if stat.type == "media-source" { mine = max(mine, level) }
                if stat.type == "inbound-rtp" { theirs = max(theirs, level) }
            }
            DispatchQueue.main.async { done(mine, theirs) }
        }
    }

    // MARK: From WebRTC, which calls on its own threads

    fileprivate func found(_ candidate: RTCIceCandidate) {
        guard !closed else { return }
        let mid: Any = candidate.sdpMid.map { $0 as Any } ?? NSNull()
        send(["candidate": ["candidate": candidate.sdp, "sdpMid": mid, "sdpMLineIndex": Int(candidate.sdpMLineIndex)]])
    }

    fileprivate func added(_ track: RTCMediaStreamTrack, streams: [String]) {
        for stream in streams {
            incoming[stream, default: []].removeAll { $0.trackId == track.trackId }
            incoming[stream, default: []].append(track)
        }
        publish()
    }

    fileprivate func removed(_ trackId: String) {
        for stream in incoming.keys { incoming[stream]?.removeAll { $0.trackId == trackId } }
        publish()
    }

    fileprivate func changed(_ state: RTCPeerConnectionState) {
        guard !closed else { return }
        voice.stateChanged(id, connected: state == .connected)
        if state == .failed { pc.restartIce() }
        if state == .connected { tune() }
    }

    fileprivate func negotiate() { Task { await offer() } }
}

extension Peer: RTCPeerConnectionDelegate {
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}

    nonisolated func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {
        DispatchQueue.main.async { self.negotiate() }
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        DispatchQueue.main.async { self.found(candidate) }
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
        DispatchQueue.main.async { self.changed(newState) }
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didAdd rtpReceiver: RTCRtpReceiver, streams mediaStreams: [RTCMediaStream]) {
        guard let track = rtpReceiver.track else { return }
        let streams = mediaStreams.map(\.streamId)
        DispatchQueue.main.async { self.added(track, streams: streams) }
    }

    nonisolated func peerConnection(_ peerConnection: RTCPeerConnection, didRemove rtpReceiver: RTCRtpReceiver) {
        guard let trackId = rtpReceiver.track?.trackId else { return }
        DispatchQueue.main.async { self.removed(trackId) }
    }
}
