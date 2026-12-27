import AVFoundation

enum Sound: String, CaseIterable { case message, join, leave, mute, unmute, share, unshare, ring }

/** Plays the app's sounds. The MP3s are the same ones the website uses. */
@MainActor
final class Sounds {
    static let shared = Sounds()
    private var players: [Sound: AVAudioPlayer] = [:]
    private var silence: AVAudioPlayer?
    private var callIsQuiet = false
    private var watch: Task<Void, Never>?
    /** A call owns the audio session, and our sounds then play through it. */
    var inCall = false

    private func player(_ sound: Sound) -> AVAudioPlayer? {
        if let ready = players[sound] { return ready }
        guard let url = Bundle.main.url(forResource: sound.rawValue, withExtension: "mp3") else {
            print("Missing sound:", sound.rawValue)
            return nil
        }
        do {
            let made = try AVAudioPlayer(contentsOf: url)
            made.prepareToPlay()
            players[sound] = made
            return made
        } catch {
            print("Couldn't load the \(sound.rawValue) sound:", error)
            return nil
        }
    }

    /** Whether the app should keep going in the background outside calls. */
    private var stays: Bool { Store.shared.keepRunning && Session.token != nil }

    /** In the background without a call, our own sounds can't follow silent mode. Notifications can. */
    var leftToNotifications: Bool { !Store.shared.active && !inCall && !Store.shared.prefs.soundsWhenSilent }

    /** Outside calls, mix with music and follow the silent mode setting. */
    func useAppSession() {
        guard !inCall else { return }
        let session = AVAudioSession.sharedInstance()
        // Only this kind of sound keeps an app running in the background.
        let loud = Store.shared.prefs.soundsWhenSilent || (stays && !Store.shared.active)
        do {
            try session.setCategory(loud ? .playback : .ambient, mode: .default, options: [.mixWithOthers])
            try session.setActive(true)
        } catch {
            print("Couldn't set up sound:", error)
        }
    }

    /** `always` is for the test button, which should work with sounds off. */
    func play(_ sound: Sound, always: Bool = false) {
        guard always || Store.shared.prefs.sounds else { return }
        useAppSession()
        guard let player = player(sound) else { return }
        player.numberOfLoops = 0
        player.currentTime = 0
        player.play()
    }

    func startRinging() {
        guard Store.shared.prefs.sounds, let player = player(.ring), !player.isPlaying else { return }
        useAppSession()
        player.numberOfLoops = -1
        player.currentTime = 0
        player.play()
    }

    func stopRinging() { players[.ring]?.stop() }

    /**
     iOS pauses an app in the background unless it's playing something. Until
     somebody else joins a call there's no sound, so play a quiet nothing.
     */
    func holdCallOpen(_ on: Bool) {
        callIsQuiet = on
        keepAwake()
    }

    /** Plays or stops that nothing, both for a quiet call and for the setting that keeps the app running. */
    func keepAwake() {
        if callIsQuiet || (stays && !inCall) {
            if silence == nil {
                silence = try? AVAudioPlayer(data: Self.silentWav())
                silence?.numberOfLoops = -1
            }
            if silence?.isPlaying == false { useAppSession() }
            silence?.play()
        } else {
            silence?.stop()
            silence = nil
        }
        guard stays else {
            watch?.cancel()
            watch = nil
            return
        }
        // Phone calls, alarms and other apps can stop it.
        if watch == nil {
            watch = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(4))
                    if !Task.isCancelled { self?.keepAwake() }
                }
            }
        }
    }

    private static func silentWav() -> Data {
        let rate: UInt32 = 8000
        let samples = Data(count: Int(rate) * 2)
        var wav = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { wav.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { wav.append(contentsOf: $0) } }
        wav.append(contentsOf: Array("RIFF".utf8)); u32(36 + UInt32(samples.count))
        wav.append(contentsOf: Array("WAVEfmt ".utf8)); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
        wav.append(contentsOf: Array("data".utf8)); u32(UInt32(samples.count))
        wav.append(samples)
        return wav
    }
}
