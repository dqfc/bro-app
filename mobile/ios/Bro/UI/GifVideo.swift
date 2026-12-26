import AVFoundation
import CryptoKit
import SwiftUI

/** A GIF, as a silent video that repeats if there is one. Videos are far smaller. */
struct GifPicture<Fallback: View>: View {
    var video: String?
    /** The picture to show if there's no video, or it won't play. */
    var url: URL?
    var fill = true
    @ViewBuilder var fallback: (_ failed: Bool) -> Fallback
    @State private var file: URL?
    @State private var broken = false
    @State private var showing = false

    var body: some View {
        if let video, !broken {
            ZStack {
                fallback(false)
                if let file { Loop(file: file, fill: fill, playing: showing) { broken = true } }
            }
            .onAppear { showing = true }
            .onDisappear { showing = false }
            .task(id: video) {
                guard file == nil else { return }
                let got = await LoopFiles.shared.get(video)
                if Task.isCancelled { return }
                if let got { file = got } else { broken = true }
            }
        } else {
            RemoteImage(url: url, fill: fill, fallback: fallback)
        }
    }
}

/** Keeps the videos on the phone, so repeating doesn't download them again. */
@MainActor
private final class LoopFiles {
    static let shared = LoopFiles()
    private var loading: [String: Task<URL?, Never>] = [:]
    private let folder: URL

    private init() {
        folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("gifs")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let folder = self.folder
        Task.detached(priority: .background) {
            let old = Date.now.addingTimeInterval(-7 * 86400)
            for file in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
                let made = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
                if let made, made < old { try? FileManager.default.removeItem(at: file) }
            }
        }
    }

    func get(_ link: String) async -> URL? {
        guard let url = URL(string: link) else { return nil }
        let name = SHA256.hash(data: Data(link.utf8)).map { String(format: "%02x", $0) }.joined()
        let file = folder.appendingPathComponent("\(name).mp4")
        if FileManager.default.fileExists(atPath: file.path) { return file }
        if let running = loading[link] { return await running.value }
        // Runs on its own, so scrolling past doesn't stop it for anyone else waiting.
        let task = Task { () -> URL? in
            do {
                let (data, response) = try await URLSession.shared.data(from: url)
                guard (response as? HTTPURLResponse)?.statusCode == 200, !data.isEmpty else { return nil }
                try data.write(to: file, options: .atomic)
                return file
            } catch {
                print("Couldn't load a GIF:", error)
                return nil
            }
        }
        loading[link] = task
        let got = await task.value
        loading[link] = nil
        return got
    }
}

private struct Loop: UIViewRepresentable {
    var file: URL
    var fill: Bool
    var playing: Bool
    var failed: () -> Void

    func makeUIView(context: Context) -> LoopView { LoopView(file, fill: fill) }

    func updateUIView(_ view: LoopView, context: Context) {
        view.failed = failed
        view.wanted = playing
    }

    static func dismantleUIView(_ view: LoopView, coordinator: ()) { view.stop() }
}

private final class LoopView: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }

    var failed: () -> Void = {}
    var wanted = false { didSet { if wanted != oldValue { update() } } }
    private let player: AVQueuePlayer
    private let looper: AVPlayerLooper
    private var watching: [NSKeyValueObservation] = []

    init(_ file: URL, fill: Bool) {
        let player = AVQueuePlayer()
        self.player = player
        looper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(url: file))
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        player.isMuted = true
        player.preventsDisplaySleepDuringVideoPlayback = false
        player.allowsExternalPlayback = false
        let layer = self.layer as! AVPlayerLayer
        layer.videoGravity = fill ? .resizeAspectFill : .resizeAspect
        layer.player = player
        watching = [
            looper.observe(\.status, options: .initial) { [weak self] looper, _ in
                if looper.status == .failed { DispatchQueue.main.async { self?.failed() } }
            },
            player.observe(\.currentItem?.status) { [weak self] player, _ in
                if player.currentItem?.status == .failed { DispatchQueue.main.async { self?.failed() } }
            },
        ]
        // iOS pauses videos when you leave the app.
        NotificationCenter.default.addObserver(self, selector: #selector(update), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        update()
    }

    @objc private func update() {
        if wanted && window != nil {
            // Keeps other apps' music playing.
            if player.rate == 0 { Sounds.shared.useAppSession() }
            player.play()
        } else {
            player.pause()
        }
    }

    func stop() {
        watching = []
        looper.disableLooping()
        player.removeAllItems()
    }
}
