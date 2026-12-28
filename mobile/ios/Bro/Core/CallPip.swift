import AVKit
import UIKit
import WebRTC

/** Keeps a call's video on screen after you leave the app, using iOS's own floating window. */
@MainActor
final class CallPip: NSObject, AVPictureInPictureControllerDelegate {
    static let shared = CallPip()

    private var controller: AVPictureInPictureController?
    private var picture: PipPicture?
    /** Where the call is in the app right now, which is where the window grows out of. */
    private weak var source: UIView?
    private var running = false
    private var turn = 0

    func appeared(_ view: UIView) {
        source = view
        refresh()
    }

    func gone(_ view: UIView) {
        guard source === view else { return }
        source = nil
        refresh()
    }

    func appOpened() {
        if running { controller?.stopPictureInPicture() }
    }

    /** Runs again whenever anything it looked at changes. */
    private func refresh() {
        turn += 1
        let mine = turn
        withObservationTracking { apply() } onChange: { [weak self] in
            Task { @MainActor in
                if let self, mine == self.turn { self.refresh() }
            }
        }
    }

    private func apply() {
        let voice = Voice.shared
        let window = CallWindow.shared
        // Our own camera stops when the app isn't open, and our own screen would show itself.
        let tile = window.stage.flatMap { $0.isMe ? nil : $0 }
        let wanted = voice.channelId != nil && (window.place == .popped || (tile?.track != nil && !voice.screenOn))
        if running {
            if voice.channelId == nil { controller?.stopPictureInPicture() } else { show(tile) }
            return
        }
        guard wanted, let source, AVPictureInPictureController.isPictureInPictureSupported() else {
            controller = nil
            picture = nil
            return
        }
        if controller?.contentSource?.activeVideoCallSourceView !== source {
            let content = AVPictureInPictureVideoCallViewController()
            let picture = PipPicture(frame: content.view.bounds)
            picture.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            content.view.addSubview(picture)
            let made = AVPictureInPictureController(contentSource: .init(activeVideoCallSourceView: source, contentViewController: content))
            made.delegate = self
            made.canStartPictureInPictureAutomaticallyFromInline = true
            self.picture = picture
            controller = made
        }
        resize(tile)
    }

    private func resize(_ tile: CallTile?) {
        let shape = CallWindow.shared.shape(of: tile)
        let size = CGSize(width: 240 * sqrt(shape), height: 240 / sqrt(shape))
        guard let content = controller?.contentSource?.activeVideoCallContentViewController, content.preferredContentSize != size else { return }
        content.preferredContentSize = size
    }

    private func show(_ tile: CallTile?) {
        resize(tile)
        let others = CallTile.all(in: Voice.shared.channelId).filter { !$0.isMe && !$0.screen }
        let person = tile?.user ?? (others.first { Voice.shared.speaking.contains($0.v.connId) } ?? others.first)?.user
        picture?.show(tile?.track, person: person)
    }

    func pictureInPictureControllerWillStartPictureInPicture(_ controller: AVPictureInPictureController) {
        running = true
        refresh()
    }

    func pictureInPictureControllerDidStopPictureInPicture(_ controller: AVPictureInPictureController) { stopped() }

    func pictureInPictureController(_ controller: AVPictureInPictureController, failedToStartPictureInPictureWithError error: Error) {
        print("Couldn't start picture in picture:", error)
        stopped()
    }

    func pictureInPictureController(_ controller: AVPictureInPictureController, restoreUserInterfaceForPictureInPictureStopWithCompletionHandler done: @escaping (Bool) -> Void) {
        done(true)
    }

    private func stopped() {
        running = false
        picture?.show(nil, person: nil)
        refresh()
    }
}

/** What's inside the floating window. It isn't SwiftUI, so that it keeps up while the app is in the background. */
private final class PipPicture: UIView {
    private let video = SampleView()
    private let face = UIImageView()
    private let initials = UILabel()
    private let name = UILabel()
    private var track: RTCVideoTrack?
    private var person: String?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .black
        face.contentMode = .scaleAspectFill
        face.clipsToBounds = true
        face.backgroundColor = UIColor(white: 0.25, alpha: 1)
        initials.textColor = .white
        initials.textAlignment = .center
        face.addSubview(initials)
        name.textColor = .white
        name.textAlignment = .center
        name.font = .systemFont(ofSize: 15, weight: .semibold)
        for view in [face, name, video] { addSubview(view) }
    }

    required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        video.frame = bounds
        let size = min(bounds.width, bounds.height) * 0.45
        face.frame = CGRect(x: bounds.midX - size / 2, y: bounds.midY - size / 2 - 10, width: size, height: size)
        face.layer.cornerRadius = size / 2
        initials.frame = face.bounds
        initials.font = .systemFont(ofSize: max(1, size * 0.38), weight: .bold)
        name.frame = CGRect(x: 8, y: face.frame.maxY + 6, width: max(0, bounds.width - 16), height: 20)
    }

    func show(_ next: RTCVideoTrack?, person user: User?) {
        if track !== next {
            track?.remove(video.sink)
            track = next
            video.sink.clear()
            next?.add(video.sink)
        }
        video.isHidden = next == nil
        name.text = user?.displayName
        guard person != user?.id else { return }
        person = user?.id
        face.image = nil
        face.backgroundColor = UIColor(hue: Picture.hue(user?.id ?? "?") / 360, saturation: 0.55, brightness: 0.62, alpha: 1)
        initials.text = Picture.initials(user?.displayName ?? "?")
        initials.isHidden = false
        guard let url = Store.shared.media(user?.avatarUrl) else { return }
        Task { [weak self] in
            let image = await ImageLoader.shared.load(url)
            if let self, let image, self.person == user?.id {
                self.face.image = image
                self.initials.isHidden = true
            }
        }
    }
}

/** Shows video without Metal, which iOS turns off in the background. */
private final class SampleView: UIView {
    private let screen = AVSampleBufferDisplayLayer()
    let sink: FrameSink
    private var angle = 0

    override init(frame: CGRect) {
        sink = FrameSink(screen.sampleBufferRenderer)
        super.init(frame: frame)
        screen.videoGravity = .resizeAspect
        layer.addSublayer(screen)
        sink.turned = { [weak self] angle in
            self?.angle = angle
            self?.setNeedsLayout()
        }
    }

    required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        let sideways = angle % 180 != 0
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        screen.transform = CATransform3DIdentity
        screen.bounds = CGRect(x: 0, y: 0, width: sideways ? bounds.height : bounds.width, height: sideways ? bounds.width : bounds.height)
        screen.position = CGPoint(x: bounds.midX, y: bounds.midY)
        screen.transform = CATransform3DMakeRotation(CGFloat(angle) * .pi / 180, 0, 0, 1)
        CATransaction.commit()
    }
}

private final class FrameSink: NSObject, RTCVideoRenderer {
    private let renderer: AVSampleBufferVideoRenderer
    private let lock = NSLock()
    private var pool: CVPixelBufferPool?
    private var poolSize = (width: 0, height: 0)
    private var angle = 0
    /** Which way up the video is, told on the main thread. */
    var turned: ((Int) -> Void)?

    init(_ renderer: AVSampleBufferVideoRenderer) { self.renderer = renderer }

    func clear() { renderer.flush(removingDisplayedImage: true, completionHandler: nil) }

    func setSize(_ size: CGSize) {}

    func renderFrame(_ frame: RTCVideoFrame?) {
        guard let frame else { return }
        lock.lock()
        defer { lock.unlock() }
        guard let pixels = pixels(frame.buffer), let sample = Self.wrap(pixels) else { return }
        let now = frame.rotation.rawValue
        if now != angle {
            angle = now
            DispatchQueue.main.async { [weak self] in self?.turned?(now) }
        }
        if renderer.status == .failed || renderer.requiresFlushToResumeDecoding { renderer.flush() }
        renderer.enqueue(sample)
    }

    private func pixels(_ buffer: RTCVideoFrameBuffer) -> CVPixelBuffer? {
        if let native = buffer as? RTCCVPixelBuffer { return native.pixelBuffer }
        let from = buffer.toI420()
        let width = Int(from.width), height = Int(from.height)
        if pool == nil || poolSize != (width, height) {
            let shape: [CFString: Any] = [
                kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                kCVPixelBufferWidthKey: width,
                kCVPixelBufferHeightKey: height,
                kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any](),
            ]
            pool = nil
            CVPixelBufferPoolCreate(nil, nil, shape as CFDictionary, &pool)
            poolSize = (width, height)
        }
        var made: CVPixelBuffer?
        guard let pool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &made) == kCVReturnSuccess, let made else { return nil }
        CVPixelBufferLockBaseAddress(made, [])
        defer { CVPixelBufferUnlockBaseAddress(made, []) }
        guard let y = CVPixelBufferGetBaseAddressOfPlane(made, 0), let uv = CVPixelBufferGetBaseAddressOfPlane(made, 1) else { return nil }
        let yRow = CVPixelBufferGetBytesPerRowOfPlane(made, 0), uvRow = CVPixelBufferGetBytesPerRowOfPlane(made, 1)
        for row in 0..<height { memcpy(y + row * yRow, from.dataY + row * Int(from.strideY), width) }
        // The colours come as two pictures, and go in as pairs.
        let across = Int(from.chromaWidth)
        for row in 0..<Int(from.chromaHeight) {
            let out = (uv + row * uvRow).assumingMemoryBound(to: UInt8.self)
            let u = from.dataU + row * Int(from.strideU), v = from.dataV + row * Int(from.strideV)
            for x in 0..<across {
                out[x * 2] = u[x]
                out[x * 2 + 1] = v[x]
            }
        }
        return made
    }

    private static func wrap(_ pixels: CVPixelBuffer) -> CMSampleBuffer? {
        var format: CMVideoFormatDescription?
        CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: pixels, formatDescriptionOut: &format)
        guard let format else { return nil }
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()), decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: pixels, formatDescription: format, sampleTiming: &timing, sampleBufferOut: &sample)
        guard let sample else { return nil }
        if let list = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true), CFArrayGetCount(list) > 0 {
            let first = unsafeBitCast(CFArrayGetValueAtIndex(list, 0), to: CFMutableDictionary.self)
            CFDictionarySetValue(
                first, Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(), Unmanaged.passUnretained(kCFBooleanTrue).toOpaque()
            )
        }
        return sample
    }
}
