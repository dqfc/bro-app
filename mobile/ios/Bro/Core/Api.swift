import Foundation

struct ApiError: LocalizedError {
    var status: Int
    var message: String
    var code: String?
    var errorDescription: String? { message }

    init(status: Int, message: String, code: String? = nil) {
        self.status = status
        self.message = message
        self.code = code
    }
}

func errorText(_ error: Error) -> String { error.localizedDescription }

/** Makes text safe to put in a path or query. */
func escaped(_ text: String) -> String {
    var ok = CharacterSet.alphanumerics.intersection(CharacterSet(charactersIn: "\u{0}"..."\u{7f}"))
    ok.insert(charactersIn: "-_.~")
    return text.addingPercentEncoding(withAllowedCharacters: ok) ?? text
}

enum Api {
    private struct Failure: Decodable {
        var error: String?
        var code: String?
    }

    private static func request(_ method: String, _ path: String) throws -> URLRequest {
        guard let url = URL(string: "\(Session.server)/api/\(path)") else {
            throw ApiError(status: 0, message: "The server address isn't right")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        if let token = Session.token { req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        return req
    }

    private static func check(_ data: Data, _ response: URLResponse, _ fallback: String) throws -> Data {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let failure = try? JSONDecoder().decode(Failure.self, from: data)
            throw ApiError(status: status, message: failure?.error ?? "\(fallback) (\(status))", code: failure?.code)
        }
        return data
    }

    @discardableResult
    static func raw(_ method: String, _ path: String, _ body: [String: Any]? = nil) async throws -> Data {
        var req = try request(method, path)
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "content-type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: req)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            if (error as? URLError)?.code == .cancelled { throw CancellationError() }
            throw ApiError(status: 0, message: "Can't reach Bro app. Check your connection.")
        }
        return try check(data, response, "Request failed")
    }

    static func get<T: Decodable>(_ path: String, as type: T.Type = T.self) async throws -> T {
        try decode(await raw("GET", path))
    }

    static func call<T: Decodable>(_ method: String, _ path: String, _ body: [String: Any]? = nil, as type: T.Type = T.self) async throws -> T {
        try decode(await raw(method, path, body))
    }

    private static func decode<T: Decodable>(_ data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            print("Couldn't read a reply:", error)
            throw ApiError(status: 0, message: "The server sent something this version doesn't understand")
        }
    }

    // MARK: Uploads

    static func upload(_ file: PickedFile, progress: @escaping @MainActor (Double) -> Void = { _ in }) async throws -> Attachment {
        let size = (try? FileManager.default.attributesOfItem(atPath: file.url.path)[.size] as? Int) ?? 0
        if size == 0 { throw ApiError(status: 400, message: "That file is empty") }
        if size > Limits.uploadBytes { throw ApiError(status: 413, message: "Files can be up to 50 MB") }
        var query = "name=\(escaped(file.name))&type=\(escaped(file.type))"
        if let w = file.width, let h = file.height { query += "&w=\(w)&h=\(h)" }

        func send(_ query: String) async throws -> Attachment {
            var req = try request("POST", "upload?\(query)")
            req.setValue(file.type, forHTTPHeaderField: "content-type")
            req.timeoutInterval = 300
            let watcher = UploadWatcher(progress)
            do {
                let (data, response) = try await URLSession.shared.upload(for: req, fromFile: file.url, delegate: watcher)
                return try decode(check(data, response, "The upload failed"))
            } catch let error as URLError {
                if error.code == .cancelled { throw CancellationError() }
                throw ApiError(status: 0, message: "The upload was interrupted")
            }
        }
        do {
            return try await send(query)
        } catch let error as ApiError where error.code == "image_host_failed" && Limits.imageHostTypes.contains(file.type) {
            // The image host is having a bad day, so keep it in our own storage.
            return try await send(query + "&store=e2")
        }
    }
}

private final class UploadWatcher: NSObject, URLSessionTaskDelegate {
    private let progress: @MainActor (Double) -> Void
    init(_ progress: @escaping @MainActor (Double) -> Void) { self.progress = progress }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        let fraction = Double(totalBytesSent) / Double(totalBytesExpectedToSend)
        let progress = self.progress
        DispatchQueue.main.async { progress(fraction) }
    }
}

func formatBytes(_ n: Double) -> String {
    if n < 1000 { return "\(Int(n)) B" }
    if n < 1e6 { return String(format: "%.0f KB", n / 1e3) }
    if n < 1e9 { return String(format: "%.1f MB", n / 1e6) }
    return String(format: "%.2f GB", n / 1e9)
}
