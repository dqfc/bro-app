import Network
import ReplayKit
import SwiftUI
import WebRTC

/** Takes the screen from the broadcast extension and hands it to the call. */
final class ScreenReceiver: RTCVideoCapturer {
    private let queue = DispatchQueue(label: "app.bro.screen.receiver")
    private var listener: NWListener?
    private var connection: NWConnection?
    private var latest: RTCCVPixelBuffer?
    private var rotation = RTCVideoRotation._0
    private var lastSent = DispatchTime.now()
    private var timer: DispatchSourceTimer?
    private let changed: @MainActor (Bool) -> Void

    /** `changed` hears when the screen starts and stops arriving. */
    init(changed: @escaping @MainActor (Bool) -> Void) {
        self.changed = changed
        super.init()
    }

    func listen() {
        let options = NWParameters.tcp
        options.allowLocalEndpointReuse = true
        // Only this phone can reach it.
        options.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: ScreenLink.port)
        do {
            let made = try NWListener(using: options)
            made.newConnectionHandler = { [weak self] in self?.accept($0) }
            made.stateUpdateHandler = { if case .failed(let error) = $0 { print("Couldn't wait for the screen:", error) } }
            made.start(queue: queue)
            listener = made
        } catch {
            print("Couldn't wait for the screen:", error)
        }
    }

    /** Ends the broadcast, but waits for another. */
    func hangUp() { queue.async { self.drop() } }

    func close() {
        listener?.cancel()
        listener = nil
        hangUp()
    }

    private func accept(_ next: NWConnection) {
        drop()
        connection = next
        next.stateUpdateHandler = { [weak self, weak next] state in
            guard let self, let next, next === self.connection else { return }
            switch state {
            case .failed, .cancelled: self.drop()
            default: break
            }
        }
        next.start(queue: queue)
        readHeader(next)
    }

    private func drop() {
        timer?.cancel()
        timer = nil
        connection?.cancel()
        connection = nil
        guard latest != nil else { return }
        latest = nil
        tell(false)
    }

    private func tell(_ on: Bool) { Task { @MainActor [changed] in changed(on) } }

    private func readHeader(_ from: NWConnection) {
        from.receive(minimumIncompleteLength: ScreenLink.headerSize, maximumLength: ScreenLink.headerSize) { [weak self] data, _, _, _ in
            guard let self, from === self.connection else { return }
            guard let data, let header = ScreenLink.Header(data) else { return self.drop() }
            self.readFrame(from, header)
        }
    }

    private func readFrame(_ from: NWConnection, _ header: ScreenLink.Header) {
        from.receive(minimumIncompleteLength: header.length, maximumLength: header.length) { [weak self] data, _, _, _ in
            guard let self, from === self.connection else { return }
            guard let data, data.count == header.length, let image = Self.picture(data, header) else { return self.drop() }
            let first = self.latest == nil
            self.latest = RTCCVPixelBuffer(pixelBuffer: image)
            self.rotation = Self.rotation(header.orientation)
            if first {
                self.tell(true)
                self.keepSending()
            }
            self.sendLatest()
            self.readHeader(from)
        }
    }

    private func sendLatest() {
        guard let latest else { return }
        lastSent = .now()
        delegate?.capturer(self, didCapture: RTCVideoFrame(buffer: latest, rotation: rotation, timeStampNs: Int64(lastSent.uptimeNanoseconds)))
    }

    /** A still screen sends nothing, so repeat it for anyone who joins late. */
    private func keepSending() {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak self] in
            guard let self, DispatchTime.now().uptimeNanoseconds - self.lastSent.uptimeNanoseconds > 900_000_000 else { return }
            self.sendLatest()
        }
        timer.resume()
        self.timer = timer
    }

    private static func rotation(_ orientation: Int) -> RTCVideoRotation {
        switch CGImagePropertyOrientation(rawValue: UInt32(orientation)) {
        case .left: return ._90
        case .down: return ._180
        case .right: return ._270
        default: return ._0
        }
    }

    private static func picture(_ data: Data, _ header: ScreenLink.Header) -> CVPixelBuffer? {
        var made: CVPixelBuffer?
        let options = [kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary, kCVPixelBufferMetalCompatibilityKey: true] as CFDictionary
        CVPixelBufferCreate(nil, header.width, header.height, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, options, &made)
        guard let made, CVPixelBufferLockBaseAddress(made, []) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(made, []) }
        return data.withUnsafeBytes { bytes -> CVPixelBuffer? in
            guard var from = bytes.baseAddress else { return nil }
            for (plane, rows) in [(0, header.height), (1, header.height / 2)] {
                guard let base = CVPixelBufferGetBaseAddressOfPlane(made, plane) else { return nil }
                let stride = CVPixelBufferGetBytesPerRowOfPlane(made, plane)
                for row in 0..<rows {
                    memcpy(base + row * stride, from, header.width)
                    from += header.width
                }
            }
            return made
        }
    }
}

/**
 Only Apple's own button can start sharing the whole screen, so this is that
 button without its picture, to go on top of ours.
 */
struct BroadcastPicker: UIViewRepresentable {
    /** Sideloading tools rename apps, so look the name up. Some leave the extension out. */
    static let extensionId: String? = {
        guard let folder = Bundle.main.builtInPlugInsURL,
              let found = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return nil }
        return found.first { $0.pathExtension == "appex" }.flatMap { Bundle(url: $0)?.bundleIdentifier }
    }()

    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let view = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 48, height: 48))
        view.preferredExtension = Self.extensionId
        view.showsMicrophoneButton = false
        for case let button as UIButton in view.subviews {
            button.setImage(UIImage(), for: .normal)
            button.accessibilityLabel = "Share your screen"
        }
        return view
    }

    func updateUIView(_ view: RPSystemBroadcastPickerView, context: Context) {}
}
