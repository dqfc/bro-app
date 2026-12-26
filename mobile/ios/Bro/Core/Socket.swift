import Foundation

/** The live connection to the server. It reconnects by itself. */
@MainActor
final class Socket {
    static let shared = Socket()
    private var task: URLSessionWebSocketTask?
    private var retry: Task<Void, Never>?
    private var heartbeat: Task<Void, Never>?
    private var retries = 0
    private var lastHeard = Date()
    private var store: Store { Store.shared }

    func start() {
        retries = 0
        connect()
    }

    func stop() {
        retry?.cancel()
        retry = nil
        heartbeat?.cancel()
        heartbeat = nil
        let old = task
        task = nil
        old?.cancel(with: .goingAway, reason: nil)
    }

    private func connect() {
        guard let token = Session.token, !Session.server.isEmpty else { return }
        stop()
        if store.phase != .ready { store.phase = .connecting }
        // http becomes ws, and https becomes wss.
        guard let url = URL(string: "ws\(Session.server.dropFirst(4))/api/ws") else { return }
        let socket = URLSession.shared.webSocketTask(with: url)
        socket.maximumMessageSize = 32 * 1024 * 1024
        task = socket
        lastHeard = Date()
        socket.resume()
        send(["op": "identify", "token": token, "status": store.myStatus.rawValue, "active": store.active, "bro": true])
        listen(to: socket)
        beat(socket)
    }

    private func listen(to socket: URLSessionWebSocketTask) {
        Task { [weak self] in
            while true {
                do {
                    let message = try await socket.receive()
                    guard let self, self.task === socket else { return }
                    self.lastHeard = Date()
                    self.retries = 0
                    if case .string(let text) = message, text != "pong" { self.store.handle(Data(text.utf8)) }
                } catch {
                    self?.dropped(socket)
                    return
                }
            }
        }
    }

    private func beat(_ socket: URLSessionWebSocketTask) {
        heartbeat = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(25))
                guard let self, !Task.isCancelled, self.task === socket else { return }
                if Date().timeIntervalSince(self.lastHeard) > 60 { return self.connect() }
                socket.send(.string("ping")) { _ in }
            }
        }
    }

    private func dropped(_ socket: URLSessionWebSocketTask) {
        guard task === socket else { return }
        task = nil
        heartbeat?.cancel()
        guard Session.token != nil else { return }
        store.online = false
        let wait = min(pow(2, Double(retries)), 20) * Double.random(in: 0.7...1.3)
        retries += 1
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            if !Task.isCancelled { self?.connect() }
        }
    }

    /** iOS freezes connections in the background, so check on the way back. */
    func appChanged(active: Bool) {
        store.active = active
        guard Session.token != nil else { return }
        if active && (task == nil || Date().timeIntervalSince(lastHeard) > 30) {
            start()
        } else {
            send(["op": "active", "active": active])
        }
        if active, let id = store.channelId { store.markRead(id) }
    }

    func send(_ op: [String: Any]) {
        guard let task, let data = try? JSONSerialization.data(withJSONObject: op), let text = String(data: data, encoding: .utf8) else { return }
        task.send(.string(text)) { error in
            if let error { print("Couldn't send:", error.localizedDescription) }
        }
    }
}
