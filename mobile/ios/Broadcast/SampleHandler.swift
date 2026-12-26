import CoreMedia
import Network
import ReplayKit
import VideoToolbox

/** Runs while the screen is being shared, and passes a small copy of it to the app. */
class SampleHandler: RPBroadcastSampleHandler {
    /** The shorter side of the picture, the same cap every client has. */
    private static let shortSide = 640.0
    private static let fps = 15.0

    private let queue = DispatchQueue(label: "app.bro.screen")
    private var connection: NWConnection?
    private var ready = false
    private var sending = false
    private var ended = false
    private var last = -1.0
    private var shrinker: VTPixelTransferSession?
    private var small: CVPixelBuffer?

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        let connection = NWConnection(host: .ipv4(.loopback), port: ScreenLink.port, using: .tcp)
        self.connection = connection
        connection.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                self?.ready = true
                self?.watchForEnd()
            case .waiting, .failed:
                self?.end(self?.ready == true ? "Screen sharing has ended." : "Join a call in Bro app first, then share your screen.")
            default: break
            }
        }
        connection.start(queue: queue)
    }

    override func broadcastFinished() {
        queue.sync {
            ended = true
            connection?.cancel()
            connection = nil
        }
    }

    /** The app never sends anything. It just hangs up when you stop sharing. */
    private func watchForEnd() {
        connection?.receive(minimumIncompleteLength: 1, maximumLength: 1) { [weak self] _, _, _, _ in self?.end("Screen sharing has ended.") }
    }

    private func end(_ why: String) {
        guard !ended else { return }
        ended = true
        connection?.cancel()
        connection = nil
        finishBroadcastWithError(NSError(domain: "BroApp", code: 1, userInfo: [NSLocalizedDescriptionKey: why]))
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        guard sampleBufferType == .video, let image = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let at = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
        let orientation = (CMGetAttachment(sampleBuffer, key: RPVideoSampleOrientationKey as CFString, attachmentModeOut: nil) as? NSNumber)?.intValue ?? 1
        queue.sync {
            // Skips frames rather than letting them pile up, as there's little memory here.
            guard ready, !sending, !ended, at - last >= 1 / Self.fps - 0.005, let frame = packed(image, orientation) else { return }
            last = at
            sending = true
            connection?.send(content: frame, completion: .contentProcessed { [weak self] _ in self?.sending = false })
        }
    }

    private func packed(_ image: CVPixelBuffer, _ orientation: Int) -> Data? {
        let width = Double(CVPixelBufferGetWidth(image)), height = Double(CVPixelBufferGetHeight(image))
        let scale = min(1, Self.shortSide / min(width, height))
        let header = ScreenLink.Header(width: Int(width * scale) / 2 * 2, height: Int(height * scale) / 2 * 2, orientation: orientation)
        guard let small = shrunk(image, header.width, header.height) else { return nil }

        CVPixelBufferLockBaseAddress(small, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(small, .readOnly) }
        var out = header.data
        out.reserveCapacity(ScreenLink.headerSize + header.length)
        for (plane, rows) in [(0, header.height), (1, header.height / 2)] {
            guard let base = CVPixelBufferGetBaseAddressOfPlane(small, plane) else { return nil }
            let stride = CVPixelBufferGetBytesPerRowOfPlane(small, plane)
            for row in 0..<rows {
                out.append((base + row * stride).assumingMemoryBound(to: UInt8.self), count: header.width)
            }
        }
        return out
    }

    private func shrunk(_ image: CVPixelBuffer, _ width: Int, _ height: Int) -> CVPixelBuffer? {
        if shrinker == nil { VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &shrinker) }
        if small.map({ CVPixelBufferGetWidth($0) != width || CVPixelBufferGetHeight($0) != height }) ?? true {
            small = nil
            let options = [kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary] as CFDictionary
            CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, options, &small)
        }
        guard let shrinker, let small, VTPixelTransferSessionTransferImage(shrinker, from: image, to: small) == noErr else { return nil }
        return small
    }
}
