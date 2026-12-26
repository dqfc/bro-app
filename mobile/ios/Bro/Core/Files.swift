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

    /** Gets a file ready to send, in a format everyone's device can open. */
    static func prepare(_ source: URL) async throws -> PickedFile {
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
            if let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPreset1280x720) {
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

        var file = PickedFile(url: url, name: url.lastPathComponent, type: kind.preferredMIMEType ?? "application/octet-stream")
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

    /** Cuts a profile picture to a 256 point square. */
    static func square(_ source: URL) throws -> PickedFile {
        guard let image = UIImage(contentsOfFile: source.path) else { throw ApiError(status: 0, message: "Couldn't read that picture") }
        let size = CGSize(width: 256, height: 256)
        let scale = max(size.width / image.size.width, size.height / image.size.height)
        let drawn = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(x: (size.width - drawn.width) / 2, y: (size.height - drawn.height) / 2, width: drawn.width, height: drawn.height))
        }
        return PickedFile(url: try save(small, as: "picture.jpg"), name: "picture.jpg", type: "image/jpeg", width: 256, height: 256)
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
