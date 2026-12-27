import Foundation
struct ApiError: LocalizedError { var status: Int; var message: String; var errorDescription: String? { message } }
enum Limits { static let uploadBytes = 5 * 1024 * 1024 }
enum Files {
    static func temporary(_ name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(name)
    }
    static func size(_ url: URL) -> Int { (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0 }
}
let name = CommandLine.arguments[1], source = URL(fileURLWithPath: name), began = Date()
do {
    // Giving up partway shouldn't crash or leave it running.
    let quit = Task { try await Shrink.video(source) { _ in } }
    try await Task.sleep(for: .milliseconds(700)); quit.cancel()
    print("cancelled:", await quit.result)
    let out = try await Shrink.video(source) { if Int($0 * 100) % 25 == 0 { print("at", $0) } }
    print("from", Files.size(source), "to", Files.size(out), "in", Date().timeIntervalSince(began))
    try? FileManager.default.removeItem(atPath: "out-\(name).mp4")
    try FileManager.default.moveItem(at: out, to: URL(fileURLWithPath: "out-\(name).mp4"))
} catch { print("FAILED", error) }
