import Foundation

/** A picture or video a message links to. */
struct LinkedImage: Identifiable, Hashable {
    /** The link as it was written. */
    var link: String
    /** Where the picture is. For a KLIPY page, that has to be looked up. */
    var url: String
    var name: String
    var type: String
    var klipy: KlipyPage?
    var id: String { link }

    func attachment(_ media: GifMedia?, width: Int?, height: Int?) -> Attachment {
        Attachment(
            id: link, name: name, type: type, size: 0, width: media?.width ?? width, height: media?.height ?? height,
            url: media?.src ?? url, thumbUrl: nil, link: link, previewUrl: media?.previewUrl,
            videoUrl: media?.video, previewVideo: media?.previewVideo
        )
    }
}

struct KlipyPage: Hashable {
    var kind: String
    var slug: String
    var key: String { "\(kind)/\(slug)" }

    init?(_ link: String) {
        let parts = link.prefix { $0 != "?" && $0 != "#" }.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        guard link.lowercased().hasPrefix("https://"), parts.count == 4, ["klipy.com", "www.klipy.com"].contains(parts[1].lowercased()),
              ["gifs", "stickers"].contains(parts[2].lowercased()),
              parts[3].allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
        kind = parts[2].lowercased()
        slug = parts[3]
    }
}

private let pictureTypes = [
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif",
    "webp": "image/webp", "avif": "image/avif", "bmp": "image/bmp",
    "mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/quicktime", "webm": "video/webm",
]

/** Takes out code and spoilers, whose links are left alone. */
func withoutHidden(_ text: String) -> String {
    [#"```[\s\S]*?```"#, #"`[^`\n]+`"#, #"\|\|[\s\S]+?\|\|"#].reduce(text) {
        $0.replacingOccurrences(of: $1, with: " ", options: .regularExpression)
    }
}

/** The pictures and videos a message links to, once each. */
func images(in text: String) -> [LinkedImage] {
    guard text.contains("://") else { return [] }
    var out: [LinkedImage] = []
    for link in Markdown.links(withoutHidden(text)) where out.count < 5 {
        if let page = KlipyPage(link) {
            out.append(LinkedImage(link: link, url: link, name: "\(page.slug).webp", type: "image/webp", klipy: page))
            continue
        }
        let own = link.lowercased().hasPrefix(Session.server.lowercased() + "/api/files/")
        guard own || link.lowercased().hasPrefix("https://") else { continue }
        let path = String(link.prefix { $0 != "?" && $0 != "#" })
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count > 3, let last = parts.last, let dot = last.lastIndex(of: "."),
              let type = pictureTypes[last[last.index(after: dot)...].lowercased()] else { continue }
        out.append(LinkedImage(
            link: link, url: own ? String(path.dropFirst(Session.server.count)) : link,
            name: last.removingPercentEncoding ?? String(last), type: type
        ))
    }
    return out
}

/** What to call a message that's only a link to a picture or video. */
func onlyImage(_ text: String) -> String? {
    let found = images(in: text)
    guard found.count == 1, found[0].link == text.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
    if found[0].type.hasPrefix("video/") { return "Video" }
    return found[0].type == "image/gif" || Klipy.owns(found[0].link) ? "GIF" : "Picture"
}

struct FavoriteGif: Codable, Hashable {
    /** Where the GIF is, which is also what gets sent. */
    var url: String
    /** A smaller one for the picker. */
    var previewUrl: String?
    /** The smaller one as a video, which is a much smaller file. */
    var videoUrl: String?
    var width: Int?
    var height: Int?
}

/** What a KLIPY page shows. */
struct GifMedia: Codable, Hashable {
    var src: String
    var previewUrl: String
    var width: Int?
    var height: Int?
    /** The same things as videos. Missing for stickers, which are see-through. */
    var video: String?
    var previewVideo: String?
}

struct FoundGif: Identifiable, Hashable {
    var slug: String
    var title: String
    var media: GifMedia
    var id: String { slug }
    var favorite: FavoriteGif {
        FavoriteGif(url: "https://klipy.com/gifs/\(slug)", previewUrl: media.previewUrl, videoUrl: media.previewVideo, width: media.width, height: media.height)
    }
}

/** KLIPY asks for requests to come straight from people's own devices, so these don't go through the backend. */
enum Klipy {
    private struct Reply: Decodable {
        struct Page: Decodable {
            var data: [Item]
            var has_next: Bool?
        }
        struct Item: Decodable {
            var slug: String?
            var title: String?
            var file: [String: [String: File]]?
        }
        struct File: Decodable {
            var url: String
            var width: Int?
            var height: Int?
        }
        var result: Bool
        var data: Page?
    }

    static func owns(_ url: String) -> Bool {
        guard let host = URLComponents(string: url)?.host?.lowercased() else { return false }
        return host == "klipy.com" || host.hasSuffix(".klipy.com")
    }

    @MainActor
    private static func ask(_ path: String, body: [String: String]? = nil) async throws -> Reply {
        guard let key = Store.shared.klipyKey, let url = URL(string: "https://api.klipy.com/api/v1/\(escaped(key))/\(path)") else {
            throw ApiError(status: 0, message: "GIFs aren't set up yet")
        }
        var req = URLRequest(url: url)
        if let body {
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "content-type")
            req.httpBody = try JSONEncoder().encode(body)
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: req)
        } catch {
            if Task.isCancelled { throw CancellationError() }
            throw ApiError(status: 0, message: "Can't reach KLIPY. Check your connection.")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 429 { throw ApiError(status: 429, message: "KLIPY has had too many searches this hour. Try again later.") }
        guard (200..<300).contains(status), let reply = try? JSONDecoder().decode(Reply.self, from: data), reply.result else {
            throw ApiError(status: status, message: "KLIPY couldn't load any GIFs. Try again later.")
        }
        return reply
    }

    private static func read(_ reply: Reply, _ kind: String) -> [FoundGif] {
        (reply.data?.data ?? []).compactMap { item in
            guard let slug = item.slug, let files = item.file,
                  let full = files["md"]?["webp"] ?? files["hd"]?["webp"] ?? files["md"]?["gif"] else { return nil }
            let small = files["sm"]?["webp"] ?? files["sm"]?["gif"] ?? full
            let title = item.title ?? ""
            return FoundGif(
                slug: slug, title: title.isEmpty ? "GIF" : title,
                media: GifMedia(src: full.url, previewUrl: small.url, width: full.width, height: full.height,
                    video: kind == "gifs" ? files["md"]?["mp4"]?.url : nil, previewVideo: kind == "gifs" ? files["sm"]?["mp4"]?.url : nil
                )
            )
        }
    }

    @MainActor
    static func find(_ query: String, page: Int) async throws -> (gifs: [FoundGif], more: Bool) {
        let paging = "page=\(page)&per_page=24"
        let reply = try await ask(query.isEmpty ? "gifs/trending?\(paging)" : "gifs/search?\(paging)&q=\(escaped(query))")
        return (read(reply, "gifs"), reply.data?.has_next ?? false)
    }

    // KLIPY limits how often it can be asked, so what a link leads to is kept.
    @MainActor private static var known: [String: GifMedia] = Local.load("klipy-media", [:])
    @MainActor private static var asking: [String: Task<GifMedia, Error>] = [:]

    @MainActor
    private static func remember(_ key: String, _ media: GifMedia) {
        if known.count >= 300 { known = [:] }
        known[key] = media
        Local.save("klipy-media", known)
    }

    @MainActor
    static func ready(_ page: KlipyPage) -> GifMedia? { known[page.key] }

    /** The picture on a KLIPY page. */
    @MainActor
    static func lookUp(_ page: KlipyPage) async throws -> GifMedia {
        if let media = known[page.key] { return media }
        if let running = asking[page.key] { return try await running.value }
        let task = Task { @MainActor () throws -> GifMedia in
            guard let found = read(try await ask("\(page.kind)/items?slugs=\(page.slug)"), page.kind).first else {
                throw ApiError(status: 404, message: "That GIF is gone")
            }
            remember(page.key, found.media)
            return found.media
        }
        asking[page.key] = task
        do {
            return try await task.value
        } catch {
            // Not finding one is final, but anything else is worth another try later.
            if (error as? ApiError)?.status != 404 { asking[page.key] = nil }
            throw error
        }
    }

    /** Tells KLIPY which GIF was used, which it bases its results on. Nothing about who sent it. */
    @MainActor
    static func shared(_ gif: FoundGif, query: String) {
        remember("gifs/\(gif.slug)", gif.media)
        Task {
            do { _ = try await ask("gifs/share/\(escaped(gif.slug))", body: ["q": query]) } catch { print("Couldn't tell KLIPY about that GIF:", error) }
        }
    }
}
