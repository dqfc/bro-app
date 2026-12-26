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
    @State private var still: UIImage?
    @State private var broken = false

    var body: some View {
        if let video, !broken {
            ZStack {
                // Stays behind the video, so there's always something to see.
                if let still = still ?? LoopFiles.shared.ready(video) {
                    Image(uiImage: still).resizable().aspectRatio(contentMode: fill ? .fill : .fit)
                } else {
                    fallback(false)
                }
                if let file { Loop(file: file, fill: fill) { broken = true } }
            }
            .task(id: video) {
                let got = await LoopFiles.shared.get(video)
                if Task.isCancelled { return }
                guard let got else { return broken = true }
                file = got
                still = await LoopFiles.shared.still(video, got)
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
    private let stills = NSCache<NSString, UIImage>()
    private let folder: URL

    private init() {
        folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("gifs")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        stills.countLimit = 60
        let folder = self.folder
        Task.detached(priority: .background) {
            let old = Date.now.addingTimeInterval(-7 * 86400)
            for file in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
                let made = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
                if let made, made < old { try? FileManager.default.removeItem(at: file) }
            }
        }
    }

    func ready(_ link: String) -> UIImage? { stills.object(forKey: link as NSString) }

    /** The first moment of a video. */
    func still(_ link: String, _ file: URL) async -> UIImage? {
        if let got = ready(link) { return got }
        let maker = AVAssetImageGenerator(asset: AVURLAsset(url: file))
        maker.appliesPreferredTrackTransform = true
        guard let frame = try? await maker.image(at: .zero).image else { return nil }
        let image = UIImage(cgImage: frame)
        stills.setObject(image, forKey: link as NSString)
        return image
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
    var failed: () -> Void

    func makeUIView(context: Context) -> LoopView { LoopView(file, fill: fill) }
    func updateUIView(_ view: LoopView, context: Context) { view.failed = failed }
    static func dismantleUIView(_ view: LoopView, coordinator: ()) { view.stop() }
}

/** Plays only while it's on screen, and starts afresh each time it comes back. */
private final class LoopView: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }

    var failed: () -> Void = {}
    private let file: URL
    private var player: AVPlayer?
    private var watching: NSKeyValueObservation?

    init(_ file: URL, fill: Bool) {
        self.file = file
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        (layer as! AVPlayerLayer).videoGravity = fill ? .resizeAspectFill : .resizeAspect
        let center = NotificationCenter.default
        // iOS pauses videos when you leave the app.
        center.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(restart), name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { stop() } else if player == nil { start() }
    }

    private func start() {
        // Keeps other apps' music playing.
        Sounds.shared.useAppSession()
        let item = AVPlayerItem(url: file)
        let player = AVPlayer(playerItem: item)
        player.isMuted = true
        player.actionAtItemEnd = .none
        player.preventsDisplaySleepDuringVideoPlayback = false
        player.allowsExternalPlayback = false
        watching = item.observe(\.status) { [weak self] item, _ in
            if item.status == .failed { DispatchQueue.main.async { self?.failed() } }
        }
        NotificationCenter.default.addObserver(self, selector: #selector(again), name: AVPlayerItem.didPlayToEndTimeNotification, object: item)
        (layer as! AVPlayerLayer).player = player
        self.player = player
        player.play()
    }

    func stop() {
        guard let player else { return }
        NotificationCenter.default.removeObserver(self, name: AVPlayerItem.didPlayToEndTimeNotification, object: player.currentItem)
        watching = nil
        player.pause()
        (layer as! AVPlayerLayer).player = nil
        self.player = nil
    }

    @objc private func again() {
        player?.seek(to: .zero)
        player?.play()
    }

    @objc private func resume() { player?.play() }

    @objc private func restart() {
        DispatchQueue.main.async { [self] in
            stop()
            if window != nil { start() }
        }
    }
}
