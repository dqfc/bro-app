import AVFoundation
import CoreTransferable
import SwiftUI
import UniformTypeIdentifiers

/** A file on its way to being sent. It's always our own temporary copy. */
struct PickedFile {
    var url: URL
    var name: String
    var type: String
    var width: Int?
    var height: Int?
    var preview: UIImage?
}

/** Whatever the photo picker hands over, copied somewhere we can keep it. */
struct PickedMedia: Transferable {
    var url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { PickedMedia(url: try Files.keep($0.file)) }
        FileRepresentation(importedContentType: .image) { PickedMedia(url: try Files.keep($0.file)) }
    }
}

enum Files {
    static func temporary(_ name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(name.isEmpty ? "file" : name)
    }

    static func keep(_ source: URL) throws -> URL {
        let mine = try temporary(source.lastPathComponent)
        try FileManager.default.copyItem(at: source, to: mine)
        return mine
    }

    static func save(_ image: UIImage, as name: String) throws -> URL {
        let url = try temporary(name)
        guard let data = image.jpegData(compressionQuality: 0.9) else { throw ApiError(status: 0, message: "Couldn't read that picture") }
        try data.write(to: url)
        return url
    }

    static func size(_ url: URL) -> Int {
        (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0
    }

    /** iOS doesn't know some of these, and calls others something browsers don't. */
    private static let audioTypes = [
        "mp3": "audio/mpeg", "m4a": "audio/mp4", "aac": "audio/aac", "wav": "audio/wav", "flac": "audio/flac",
        "ogg": "audio/ogg", "oga": "audio/ogg", "opus": "audio/ogg", "weba": "audio/webm",
    ]

    /** Shrinks a video that's too large to send. iOS stops this when the app goes to the background, so it starts over when you're back. */
    @MainActor private static func shrink(_ source: URL, _ progress: @escaping @MainActor (Double) -> Void) async throws -> URL {
        let app = UIApplication.shared
        for _ in 0..<5 {
            let left = Left()
            let watching = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in left.happened = true }
            defer { NotificationCenter.default.removeObserver(watching) }
            do {
                return try await Shrink.video(source, progress: progress)
            } catch let error as ApiError where error.status == 0 && left.happened {
                while app.applicationState != .active { try await Task.sleep(for: .milliseconds(500)) }
            }
        }
        throw ApiError(status: 0, message: "Couldn't shrink that video. Keep Bro app open while it works.")
    }

    private final class Left: @unchecked Sendable { var happened = false }

    /** Gets a file ready to send, in a format everyone's device can open. */
    static func prepare(_ source: URL, shrinking: @escaping @MainActor (Double) -> Void = { _ in }) async throws -> PickedFile {
        var url = source
        var kind = UTType(filenameExtension: url.pathExtension) ?? .data
        let base = url.deletingPathExtension().lastPathComponent

        if kind.conforms(to: .heic) || kind.conforms(to: .heif) {
            guard let image = UIImage(contentsOfFile: url.path) else { throw ApiError(status: 0, message: "Couldn't read that picture") }
            url = try save(image, as: "\(base).jpg")
            kind = .jpeg
        } else if kind.conforms(to: .quickTimeMovie) {
            // iPhone recordings are large and don't play in every browser.
            let asset = AVURLAsset(url: url)
            let mp4 = try temporary("\(base).mp4")
            // Longer ones would still be too large at this quality.
            let seconds = (try? await asset.load(.duration).seconds) ?? 0
            let long = seconds > 60 && size(url) > Limits.uploadBytes
            if !long, let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPreset1280x720) {
                export.outputURL = mp4
                export.outputFileType = .mp4
                export.shouldOptimizeForNetworkUse = true
                await export.export()
                if export.status == .completed {
                    url = mp4
                    kind = .mpeg4Movie
                }
            }
        }

        if kind.conforms(to: .movie), size(url) > Limits.uploadBytes {
            let small = try await shrink(source, shrinking)
            for old in Set([url, source]) { try? FileManager.default.removeItem(at: old) }
            url = small
            kind = .mpeg4Movie
        }

        if ["caf", "aif", "aiff", "aifc", "amr", "qta"].contains(url.pathExtension.lowercased()) {
            // Browsers and Android can't play Apple's own recording formats.
            let m4a = try temporary("\(base).m4a")
            if let export = AVAssetExportSession(asset: AVURLAsset(url: url), presetName: AVAssetExportPresetAppleM4A) {
                export.outputURL = m4a
                export.outputFileType = .m4a
                await export.export()
                if export.status == .completed {
                    url = m4a
                    kind = .mpeg4Audio
                }
            }
        }

        let type = audioTypes[url.pathExtension.lowercased()] ?? kind.preferredMIMEType ?? "application/octet-stream"
        var file = PickedFile(url: url, name: url.lastPathComponent, type: type)
        if kind.conforms(to: .image), let image = UIImage(contentsOfFile: url.path) {
            file.width = Int(image.size.width * image.scale)
            file.height = Int(image.size.height * image.scale)
            file.preview = await image.byPreparingThumbnail(ofSize: fit(image.size, 240))
        } else if kind.conforms(to: .movie) {
            let maker = AVAssetImageGenerator(asset: AVURLAsset(url: url))
            maker.appliesPreferredTrackTransform = true
            if let frame = try? await maker.image(at: .zero).image {
                file.width = frame.width
                file.height = frame.height
                let image = UIImage(cgImage: frame)
                file.preview = await image.byPreparingThumbnail(ofSize: fit(image.size, 240))
            }
        }
        return file
    }

    private static func fit(_ size: CGSize, _ side: CGFloat) -> CGSize {
        let scale = min(1, side / max(size.width, size.height, 1))
        return CGSize(width: max(1, size.width * scale), height: max(1, size.height * scale))
    }

    /** Animated GIFs would stop moving. */
    static func canCrop(_ url: URL) -> Bool {
        guard let kind = UTType(filenameExtension: url.pathExtension) else { return false }
        return kind.conforms(to: .image) && !kind.conforms(to: .gif) && !kind.conforms(to: .svg)
    }

    /** Cuts the box out of a picture, and shrinks it to fit. */
    static func cut(_ source: URL, _ box: CropBox, within limit: CGSize) throws -> PickedFile {
        guard let image = UIImage(contentsOfFile: source.path) else { throw ApiError(status: 0, message: "Couldn't read that picture") }
        let full = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        let part = CGSize(width: full.width * box.w, height: full.height * box.h)
        let scale = min(1, limit.width / part.width, limit.height / part.height)
        let size = CGSize(width: max(1, (part.width * scale).rounded()), height: max(1, (part.height * scale).rounded()))
        // The rest can be see-through, which JPEG can't be.
        let photo = ["jpg", "jpeg", "heic", "heif"].contains(source.pathExtension.lowercased())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = photo
        let drawn = UIGraphicsImageRenderer(size: size, format: format).image { context in
            context.cgContext.interpolationQuality = .high
            image.draw(in: CGRect(x: -box.x * full.width * scale, y: -box.y * full.height * scale, width: full.width * scale, height: full.height * scale))
        }
        guard let data = photo ? drawn.jpegData(compressionQuality: 0.9) : drawn.pngData() else { throw ApiError(status: 0, message: "Couldn't read that picture") }
        let url = try temporary("\(source.deletingPathExtension().lastPathComponent).\(photo ? "jpg" : "png")")
        try data.write(to: url)
        return PickedFile(
            url: url, name: url.lastPathComponent, type: photo ? "image/jpeg" : "image/png", width: Int(size.width), height: Int(size.height),
            preview: drawn.preparingThumbnail(of: fit(size, 240))
        )
    }

    static func download(_ url: URL, name: String) async throws -> URL {
        do {
            let (got, response) = try await URLSession.shared.download(from: url)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
            let mine = try temporary(name.replacingOccurrences(of: "/", with: "-"))
            try FileManager.default.moveItem(at: got, to: mine)
            return mine
        } catch {
            throw ApiError(status: 0, message: "Couldn't download that file")
        }
    }
}
