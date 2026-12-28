import AVFoundation
import CallKit
import UIKit
import WebRTC

/**
 Hands calls to iOS, so they ring, show on the lock screen and can be muted or
 ended like any phone call. iOS then decides when their sound starts and stops.
 It can refuse, such as when a copy of the app runs inside another app. Callers
 then get false and do it themselves.
 */
@MainActor
final class SystemCalls: NSObject {
    static let shared = SystemCalls()

    private struct Call {
        var id = UUID()
        var channelId: String
        var connected = false
        /** When iOS began showing it. */
        var since: Date?
    }
    private final class Once { var done = false }

    private let provider: CXProvider
    private let controller = CXCallController()
    private var ringing: Call?
    private var current: Call?
    /** Mutes that came from the app, so hearing about them again changes nothing. */
    private var ours: Set<UUID> = []
    /** Set while iOS has been asked to start a call and hasn't yet. */
    private var onStarted: (@MainActor (Bool) -> Void)?
    /** Rings with our own screen, if iOS can't. */
    private var ringOurselves: (@MainActor (Bool) -> Void)?
    /** iOS ends every call by itself, which happens where it can't show them. We do without it until the app is opened again. */
    private var useless = false
    /** Whether iOS has the call's sound running. */
    private(set) var soundOn = false

    private override init() {
        provider = CXProvider(configuration: Self.configuration())
        super.init()
        provider.setDelegate(self, queue: nil)
    }

    private static func configuration() -> CXProviderConfiguration {
        let config = CXProviderConfiguration()
        config.supportsVideo = false
        config.maximumCallGroups = 1
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        config.includesCallsInRecents = false
        config.ringtoneSound = Store.shared.prefs.sounds ? "Ringtone.wav" : "Silence.wav"
        config.iconTemplateImageData = UIImage(systemName: "bubble.left.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 34))?.pngData()
        return config
    }

    private func details(_ name: String) -> CXCallUpdate {
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: name)
        update.localizedCallerName = name
        update.hasVideo = false
        update.supportsDTMF = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        return update
    }

    // MARK: Someone calling you

    /** `refused` gets true if a Focus is why, so nothing should make a sound. */
    func ring(_ channelId: String, name: String, refused: @escaping @MainActor (Bool) -> Void) {
        stopRinging()
        if useless { return refused(false) }
        let call = Call(channelId: channelId)
        ringing = call
        ringOurselves = refused
        let once = Once()
        let finish: @MainActor (Error?, Bool) -> Void = { [weak self] error, late in
            guard let self else { return }
            // It was over before iOS had even shown it, or iOS took so long that we rang ourselves.
            if error == nil, !late, self.ringing?.id != call.id, self.current?.id != call.id {
                self.provider.reportCall(with: call.id, endedAt: nil, reason: .remoteEnded)
            }
            guard !once.done else { return }
            once.done = true
            if error == nil, !late, self.ringing?.id == call.id { self.ringing?.since = .now }
            guard error != nil || late, self.ringing?.id == call.id else { return }
            self.ringing = nil
            let code = (error as? CXErrorCodeIncomingCallError)?.code
            refused(code == .filteredByDoNotDisturb || code == .filteredByBlockList)
        }
        provider.configuration = Self.configuration()
        provider.reportNewIncomingCall(with: call.id, update: details(name)) { error in
            DispatchQueue.main.async { finish(error, false) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { finish(nil, true) }
    }

    /** They gave up, or you answered somewhere else. */
    func stopRinging() {
        guard let call = ringing else { return }
        ringing = nil
        provider.reportCall(with: call.id, endedAt: nil, reason: .remoteEnded)
    }

    // MARK: Being in a call

    /** Tells iOS you're joining a call. True means it will start the sound. */
    func start(_ channelId: String, name: String) async -> Bool {
        if current?.channelId == channelId { return true }
        if useless { return false }
        let call = Call(channelId: channelId, since: .now)
        current = call
        let action = CXStartCallAction(call: call.id, handle: CXHandle(type: .generic, value: name))
        // Joining is slow enough that iOS would give up on the call, so it goes first.
        let taken = await request(action, untilStarted: true)
        guard current?.id == call.id else {
            if taken { provider.reportCall(with: call.id, endedAt: nil, reason: .remoteEnded) }
            return false
        }
        guard taken else {
            current = nil
            provider.reportCall(with: call.id, endedAt: nil, reason: .failed)
            return false
        }
        // Starting can be slow, and iOS only ends it by itself after that.
        current?.since = .now
        provider.reportCall(with: call.id, updated: details(name))
        provider.reportOutgoingCall(with: call.id, startedConnectingAt: nil)
        return true
    }

    /** Starts the timer iOS shows. */
    func connected() {
        guard let call = current, !call.connected else { return }
        current?.connected = true
        provider.reportOutgoingCall(with: call.id, connectedAt: nil)
    }

    /** Ends the call for iOS as well, unless it's the one you're moving to. */
    func ended(unless next: String? = nil) {
        guard let call = current, call.channelId != next else { return }
        current = nil
        provider.reportCall(with: call.id, endedAt: nil, reason: .remoteEnded)
    }

    func muted(_ muted: Bool) {
        guard let call = current else { return }
        let action = CXSetMutedCallAction(call: call.id, muted: muted)
        ours.insert(action.uuid)
        Task { if !(await request(action)) { ours.remove(action.uuid) } }
    }

    /** iOS answers straight away. If it doesn't, joining shouldn't wait for it. */
    private func request(_ action: CXAction, untilStarted: Bool = false) async -> Bool {
        let once = Once()
        defer { if untilStarted { onStarted = nil } }
        return await withCheckedContinuation { done in
            let finish: @MainActor (Bool) -> Void = { ok in
                guard !once.done else { return }
                once.done = true
                done.resume(returning: ok)
            }
            if untilStarted { onStarted = finish }
            controller.request(CXTransaction(action: action)) { error in
                if let error { print("iOS didn't take the call:", error) }
                DispatchQueue.main.async { if error != nil || !untilStarted { finish(error == nil) } }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { finish(false) }
        }
    }

    // MARK: What people do on Apple's call screen

    private func answered(_ action: CXAnswerCallAction) {
        guard let call = ringing, call.id == action.callUUID else { return action.fail() }
        ringing = nil
        current = call
        current?.connected = true
        // Its screen works, so ending it there always means you did.
        current?.since = nil
        let voice = Voice.shared
        // Anything else has ended by now, or was still being joined.
        voice.leave(sound: false, next: call.channelId)
        voice.prepareForSystem()
        Store.shared.answer(call.channelId)
        action.fulfill()
    }

    private func hungUp(_ action: CXEndCallAction) {
        if let call = ringing, call.id == action.callUUID {
            ringing = nil
            // Nobody declines a call the moment it shows up.
            if call.since.map({ $0.timeIntervalSinceNow > -1 }) ?? true { useless = true }
            if useless { ringOurselves?(false) } else { Store.shared.stopRinging() }
        } else if let call = current, call.id == action.callUUID {
            current = nil
            // Nor before there's any sound, just after joining it in the app.
            if !soundOn, let since = call.since, since.timeIntervalSinceNow > -3 { useless = true }
            if useless { Voice.shared.systemGone() } else { Voice.shared.leave() }
        }
        action.fulfill()
    }

    private func started(_ action: CXStartCallAction) {
        guard current?.id == action.callUUID else { return action.fail() }
        Voice.shared.prepareForSystem()
        action.fulfill()
        onStarted?(true)
    }

    private func mutedThere(_ action: CXSetMutedCallAction) {
        let voice = Voice.shared
        if ours.remove(action.uuid) == nil, current?.id == action.callUUID, action.isMuted != (voice.muted || voice.deafened) { voice.toggleMute() }
        action.fulfill()
    }

    /** iOS has forgotten every call, so carry on without it. */
    private func reset() {
        let wasRinging = ringing != nil, wasInCall = current != nil
        ringing = nil
        current = nil
        soundOn = false
        if wasRinging { ringOurselves?(false) }
        onStarted?(false)
        if wasInCall { Voice.shared.systemGone() }
    }

    private func sound(_ on: Bool, _ session: AVAudioSession) {
        soundOn = on
        let audio = RTCAudioSession.sharedInstance()
        if on {
            audio.audioSessionDidActivate(session)
            Voice.shared.systemStartedSound()
        } else {
            audio.audioSessionDidDeactivate(session)
            audio.isAudioEnabled = false
            Voice.shared.systemStoppedSound()
        }
    }
}

/** iOS calls these on the main queue, because that's what the provider was given. */
extension SystemCalls: CXProviderDelegate {
    nonisolated func providerDidReset(_ provider: CXProvider) { MainActor.assumeIsolated { reset() } }
    nonisolated func provider(_ provider: CXProvider, perform action: CXStartCallAction) { MainActor.assumeIsolated { started(action) } }
    nonisolated func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) { MainActor.assumeIsolated { answered(action) } }
    nonisolated func provider(_ provider: CXProvider, perform action: CXEndCallAction) { MainActor.assumeIsolated { hungUp(action) } }
    nonisolated func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) { MainActor.assumeIsolated { mutedThere(action) } }
    nonisolated func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) { MainActor.assumeIsolated { sound(true, audioSession) } }
    nonisolated func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) { MainActor.assumeIsolated { sound(false, audioSession) } }
}
