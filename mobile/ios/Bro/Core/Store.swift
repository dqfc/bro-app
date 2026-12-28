import Foundation
import Observation
import SwiftUI

struct MessageList: Equatable {
    var items: [Message]
    var hasBefore: Bool
    var hasAfter: Bool
}

struct PendingMessage: Identifiable, Equatable {
    var nonce: String
    var content: String
    var attachments: [Attachment]
    var replyTo: Int?
    var error: String?
    var id: String { nonce }
}

struct Ringing: Equatable {
    var channelId: String
    var fromUserId: String
}

struct ToastMessage: Equatable {
    var id: Int
    var text: String
    var bad: Bool
}

enum Route: Hashable {
    case channel(String)
    case friends
}

enum Sheet: Identifiable, Hashable {
    case addServer
    case serverSettings(String)
    case createChannel(String, ChannelType)
    case editChannel(String)
    case invite(String)
    case join(String)
    case settings
    case accounts
    case profile(String)
    case newDm
    case addPeople(String)
    case message(Message)
    case react(Message)
    case forward(Message)
    case emoji(String)
    case gifs(String)
    case file(Attachment, Message)
    case pins(String)
    case search(String?)
    case members(String)
    var id: Self { self }
}

@MainActor
@Observable
final class Store {
    static let shared = Store()

    enum Phase { case loggedOut, connecting, ready }

    var phase: Phase = Session.token == nil ? .loggedOut : .connecting
    /** False while the connection is down after having been ready. */
    var online = true
    var connId = ""
    var me: User?
    /** Everyone signed in on this phone. */
    var accounts = Session.accounts
    var users: [String: User] = [:]
    var servers: [Server] = []
    var dms: [Channel] = []
    var friends: [Friend] = []
    /** Every server's own emoji, because they can be used anywhere. */
    var emojis: [CustomEmoji] = []
    /** Favorite GIFs, newest first. */
    var gifs: [FavoriteGif] = []
    /** For finding GIFs. Missing if the backend has no key. */
    var klipyKey: String?
    var reads: [String: ReadState] = [:]
    var presence: [String: Presence] = [:]
    var myStatus: Presence = Local.load("status", .online)
    var voice: [VoiceState] = []
    var fileTicket = ""
    var email: String?
    var emailEnabled = false

    /** Nil means direct messages. */
    var serverId: String? = Local.load("serverId", String?.none)
    /** The conversation on screen, if there is one. */
    var channelId: String?
    var path: [Route] = []
    /** The conversation whose screen is really up, whatever the path says. */
    @ObservationIgnored var showing: String?
    /** Message to scroll to and highlight. */
    var jumpTo: Int?

    var messages: [String: MessageList] = [:]
    var pending: [String: [PendingMessage]] = [:]
    var drafts: [String: String] = Local.load("drafts", [:])
    var typing: [String: [String: Date]] = [:]
    var replyingTo: [String: Message] = [:]
    var editing: Message?

    var ringing: Ringing?
    /** Whether iOS shows that call itself, so our own screen stays out of the way. */
    var systemRings = false
    var sheet: Sheet?
    var toast: ToastMessage?
    var banner: Banner?
    /** Whether the app is on screen. */
    var active = true

    var prefs: Prefs = Local.load("prefs", Prefs()) {
        didSet {
            Local.save("prefs", prefs)
            Look.shared.use(prefs.theme)
        }
    }
    /** Stay running in the background, so calls can ring. */
    var keepRunning: Bool = Local.load("keepRunning", false) {
        didSet {
            Local.save("keepRunning", keepRunning)
            Sounds.shared.keepAwake()
        }
    }

    private var loading: Set<String> = []
    private var toastCount = 0

    private init() {}

    // MARK: Looking things up

    func channel(_ id: String?) -> Channel? {
        guard let id else { return nil }
        for server in servers {
            if let found = server.channels.first(where: { $0.id == id }) { return found }
        }
        return dms.first { $0.id == id }
    }

    func server(_ id: String?) -> Server? { servers.first { $0.id == id } }
    func name(_ userId: String) -> String { users[userId]?.displayName ?? "Unknown" }
    func others(_ ch: Channel) -> [String] { (ch.memberIds ?? []).filter { $0 != me?.id } }

    /** The other person in a direct message that isn't a group. */
    func partner(_ ch: Channel) -> User? { ch.type == .dm && !ch.isGroup ? others(ch).first.flatMap { users[$0] } : nil }

    func title(_ ch: Channel) -> String {
        if ch.type != .dm || !ch.name.isEmpty { return ch.name }
        let names = others(ch).map(name)
        return names.isEmpty ? "Just you" : names.joined(separator: ", ")
    }

    func members(_ ch: Channel) -> [String] {
        ch.memberIds ?? server(ch.serverId)?.members.map(\.userId) ?? []
    }

    func role(_ serverId: String?) -> Role? {
        server(serverId)?.members.first { $0.userId == me?.id }?.role
    }

    func canManage(_ serverId: String?) -> Bool { (role(serverId) ?? .member) >= .admin }
    func isUnread(_ ch: Channel) -> Bool { ch.lastMessageId > (reads[ch.id]?.lastReadId ?? 0) }
    func mentions(_ ch: Channel) -> Int { isUnread(ch) ? (reads[ch.id]?.mentionCount ?? 0) : 0 }
    func status(_ userId: String) -> Presence { presence[userId] ?? .offline }

    var friendRequests: Int {
        friends.filter { $0.state == .incoming && users[$0.userId]?.disabled != true }.count
    }

    func people(_ state: FriendState) -> [User] {
        friends
            .filter { $0.state == state }
            .compactMap { users[$0.userId] }
            .filter { !$0.disabled || state == .friend }
            .sorted { $0.displayName.localizedCompare($1.displayName) == .orderedAscending }
    }

    /** Our own file links need the server address and a ticket. Others pass through. */
    func media(_ url: String?, download: Bool = false) -> URL? {
        guard let url, !url.isEmpty else { return nil }
        guard url.hasPrefix("/api/") else { return URL(string: url) }
        return URL(string: "\(Session.server)\(url)?t=\(escaped(fileTicket))\(download ? "&download=1" : "")")
    }

    /** A link to share. It has no ticket, so it only opens for people who can see the file in Bro app. */
    func link(_ url: String) -> String { url.hasPrefix("/api/") ? Session.server + url : url }

    /** Where to load something that may be a link to one of our own files. */
    func showable(_ url: String) -> URL? { media(ownFile(url)?.path ?? url) }

    // MARK: Favorite GIFs

    /** The favorite this picture would make, if it's a GIF. */
    func favorite(from a: Attachment) -> FavoriteGif? {
        let url = a.link ?? link(a.url)
        guard a.type == "image/gif" || Klipy.owns(url) else { return nil }
        return FavoriteGif(url: url, previewUrl: a.previewUrl, videoUrl: a.previewVideo, width: a.width, height: a.height)
    }

    func isFavorite(_ gif: FavoriteGif) -> Bool { gifs.contains { $0.url == gif.url } }

    func favorite(_ gif: FavoriteGif, _ on: Bool) {
        attempt {
            if on {
                var body: [String: Any] = ["url": gif.url]
                if let preview = gif.previewUrl { body["previewUrl"] = preview }
                if let video = gif.videoUrl { body["videoUrl"] = video }
                if let width = gif.width, let height = gif.height {
                    body["width"] = width
                    body["height"] = height
                }
                _ = try await Api.raw("PUT", "gifs", body)
            } else {
                _ = try await Api.raw("POST", "gifs/remove", ["url": gif.url])
            }
        }
    }

    /** Reads a link to a file on this Bro app. */
    func ownFile(_ link: String) -> (path: String, name: String)? {
        guard link.lowercased().hasPrefix(Session.server.lowercased() + "/api/files/") else { return nil }
        let path = String(link.dropFirst(Session.server.count).prefix { $0 != "?" && $0 != "#" })
        guard let name = path.split(separator: "/").last, path.split(separator: "/").count == 4 else { return nil }
        return (path, name.removingPercentEncoding ?? String(name))
    }

    func isWatching(_ channelId: String) -> Bool { active && self.channelId == channelId }

    // MARK: Moving around

    func say(_ text: String, bad: Bool = false) {
        toastCount += 1
        let mine = toastCount
        withAnimation { toast = ToastMessage(id: mine, text: text, bad: bad) }
        Task {
            try? await Task.sleep(for: .seconds(4))
            if toast?.id == mine { withAnimation { toast = nil } }
        }
    }

    func announce(_ next: Banner) {
        withAnimation(.snappy) { banner = next }
        Task {
            try? await Task.sleep(for: .seconds(5))
            if banner == next { withAnimation { banner = nil } }
        }
    }

    func selectServer(_ id: String?) {
        serverId = id
        Local.save("serverId", id)
    }

    func open(_ channelId: String, jumpTo: Int? = nil) {
        guard let ch = channel(channelId) else { return }
        selectServer(ch.serverId)
        if banner != nil { withAnimation { banner = nil } }
        self.jumpTo = jumpTo
        self.channelId = channelId
        sheet = nil
        CallWindow.shared.stepAside()
        path = [.channel(channelId)]
        // A change to the path can get lost while a sheet or picker is still closing.
        Task {
            try? await Task.sleep(for: .milliseconds(700))
            if self.channelId == channelId, sheet == nil { TopWindow.closeLeftovers() }
            guard self.channelId == channelId, path == [.channel(channelId)], showing != channelId else { return }
            path = []
            try? await Task.sleep(for: .milliseconds(50))
            path = [.channel(channelId)]
            self.channelId = channelId
        }
    }

    func openFriends() {
        selectServer(nil)
        channelId = nil
        path = [.friends]
    }

    /** Back at the list of channels. */
    func closed() {
        channelId = nil
        jumpTo = nil
    }

    func setDraft(_ channelId: String, _ text: String) {
        drafts[channelId] = text.isEmpty ? nil : text
        Local.save("drafts", drafts)
    }

    // MARK: Accounts

    /** Signs in, or switches to another account that's already signed in here. */
    func login(_ token: String) {
        clear()
        Session.token = token
        Socket.shared.start()
    }

    /** Keeps the account in use on the list, with its latest name and picture. */
    private func rememberAccount() {
        guard let me, let token = Session.token else { return }
        let now = Account(id: me.id, username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl, token: token)
        if let i = accounts.firstIndex(where: { $0.id == me.id }) { accounts[i] = now } else { accounts.append(now) }
        Session.accounts = accounts
    }

    func logout() async {
        Voice.shared.leave()
        _ = try? await Api.raw("POST", "logout", [:])
        loggedOut()
    }

    /** Carries on as another account if there is one. */
    private func loggedOut() {
        accounts.removeAll { $0.token == Session.token }
        Session.accounts = accounts
        if let next = accounts.first { return login(next.token) }
        clear()
        Session.token = nil
    }

    private func clear() {
        Socket.shared.stop()
        Voice.shared.leave()
        stopRinging()
        Alerts.clearAll()
        Local.save("drafts", [String: String]?.none)
        phase = .loggedOut
        me = nil
        users = [:]; servers = []; dms = []; friends = []; reads = [:]; gifs = []; klipyKey = nil
        messages = [:]; pending = [:]; drafts = [:]; replyingTo = [:]; voice = []
        editing = nil; sheet = nil; ringing = nil; banner = nil; channelId = nil; path = []
        online = true
    }

    func setStatus(_ status: Presence) {
        myStatus = status
        Local.save("status", status)
        Socket.shared.send(["op": "status", "status": status.rawValue])
    }

    // MARK: Events

    private struct Kind: Decodable { var t: String }
    private struct Event<T: Decodable>: Decodable { var d: T }
    private struct Deleted: Decodable { var id: Int; var channelId: String }
    private struct Typing: Decodable { var channelId: String; var userId: String }
    private struct PresenceChange: Decodable { var userId: String; var status: Presence }
    private struct Removed: Decodable { var id: String }
    private struct FriendRemoved: Decodable { var userId: String }
    private struct Left: Decodable { var connId: String; var channelId: String }
    private struct Kicked: Decodable { var reason: String }
    private struct Ring: Decodable { var channelId: String; var fromUserId: String }
    private struct Signal: Decodable { var from: String; var data: SignalData }

    func handle(_ data: Data) {
        do {
            try dispatch(data)
        } catch {
            print("Couldn't read an event:", error)
        }
    }

    private func dispatch(_ data: Data) throws {
        let decoder = JSONDecoder()
        func body<T: Decodable>(_ type: T.Type) throws -> T { try decoder.decode(Event<T>.self, from: data).d }

        switch try decoder.decode(Kind.self, from: data).t {
        case "ready": ready(try body(ReadyPayload.self))
        case "auth_failed":
            loggedOut()
            say("You've been logged out", bad: true)
        case "message_create": created(try body(Message.self))
        case "message_update":
            let m = try body(Message.self)
            patch(m.channelId) { list in
                for i in list.items.indices {
                    if list.items[i].id == m.id {
                        list.items[i] = m
                    } else if list.items[i].replyTo?.id == m.id {
                        list.items[i].replyTo?.content = String(m.content.prefix(200))
                    }
                }
            }
        case "message_delete":
            let gone = try body(Deleted.self)
            if replyingTo[gone.channelId]?.id == gone.id { replyingTo[gone.channelId] = nil }
            if editing?.id == gone.id { editing = nil }
            patch(gone.channelId) { list in
                list.items.removeAll { $0.id == gone.id }
                for i in list.items.indices where list.items[i].replyTo?.id == gone.id {
                    list.items[i].replyTo = nil
                    list.items[i].replyDeleted = true
                }
            }
        case "typing":
            let t = try body(Typing.self)
            let until = Date().addingTimeInterval(6)
            typing[t.channelId, default: [:]][t.userId] = until
            Task {
                try? await Task.sleep(for: .seconds(6))
                if typing[t.channelId]?[t.userId] == until { typing[t.channelId]?[t.userId] = nil }
            }
        case "presence":
            let p = try body(PresenceChange.self)
            presence[p.userId] = p.status == .offline ? nil : p.status
        case "user_update":
            let user = try body(User.self)
            users[user.id] = named(user)
            if user.id == me?.id { me = user }
        case "server_upsert":
            let server = try body(Server.self)
            if let i = servers.firstIndex(where: { $0.id == server.id }) {
                servers[i] = server
            } else {
                servers.append(server)
                // Matches the server, which counts everything before you joined as read.
                for c in server.channels where reads[c.id] == nil {
                    reads[c.id] = ReadState(channelId: c.id, lastReadId: c.lastMessageId, mentionCount: 0)
                }
            }
            leaveMissingChannel()
        case "server_remove":
            let gone = try body(Removed.self)
            servers.removeAll { $0.id == gone.id }
            if serverId == gone.id { selectServer(servers.first?.id) }
            if sheet == .serverSettings(gone.id) { sheet = nil }
            leaveMissingChannel()
        case "dm_upsert":
            let dm = try body(Channel.self)
            if let i = dms.firstIndex(where: { $0.id == dm.id }) { dms[i] = dm } else { dms.insert(dm, at: 0) }
        case "dm_remove":
            let gone = try body(Removed.self).id
            if voice.contains(where: { $0.channelId == gone && $0.connId == connId }) { Voice.shared.leave() }
            dms.removeAll { $0.id == gone }
            if [.editChannel(gone), .members(gone), .addPeople(gone)].contains(sheet) { sheet = nil }
            leaveMissingChannel()
        case "friend_update":
            let friend = try body(Friend.self)
            let known = friends.first { $0.userId == friend.userId }?.state
            friends.removeAll { $0.userId == friend.userId }
            friends.append(friend)
            if let user = users[friend.userId] { users[friend.userId] = named(user) }
            if friend.state == .incoming && known == nil { Alerts.friend(friend.userId, "Sent you a friend request") }
            if friend.state == .friend && known == .outgoing { Alerts.friend(friend.userId, "Accepted your friend request") }
        case "gifs":
            gifs = try body([FavoriteGif].self)
        case "emojis":
            emojis = try body([CustomEmoji].self)
        case "friend_remove":
            let gone = try body(FriendRemoved.self)
            friends.removeAll { $0.userId == gone.userId }
            if let user = users[gone.userId] { users[gone.userId] = named(user) }
        case "read":
            let read = try body(ReadState.self)
            reads[read.channelId] = read
        case "voice_state":
            let state = try body(VoiceState.self)
            let isNew: Bool
            // Answered on another device.
            if state.userId == me?.id, ringing?.channelId == state.channelId { stopRinging() }
            if let i = voice.firstIndex(where: { $0.connId == state.connId }) {
                isNew = false
                Voice.shared.screenHeard(state, was: voice[i].screen)
                voice[i] = state
            } else {
                isNew = true
                voice.append(state)
            }
            Voice.shared.peerChanged(state, isNew: isNew)
        case "voice_leave":
            let left = try body(Left.self)
            voice.removeAll { $0.connId == left.connId }
            if ringing?.channelId == left.channelId, !voice.contains(where: { $0.channelId == left.channelId }) { stopRinging() }
            Voice.shared.peerLeft(left.connId)
        case "voice_kicked":
            let why = try body(Kicked.self)
            Voice.shared.leave(tellServer: false)
            say(why.reason)
        case "call_ring":
            let ring = try body(Ring.self)
            startRinging(ring.channelId, from: ring.fromUserId)
        case "signal":
            let signal = try body(Signal.self)
            Voice.shared.signal(from: signal.from, signal.data)
        default: break
        }
    }

    private func leaveMissingChannel() {
        guard let channelId, channel(channelId) == nil else { return }
        path = []
        closed()
    }

    /** Someone under your nickname for them, if you've picked one. */
    private func named(_ user: User) -> User {
        var user = user
        let real = user.realName ?? user.displayName
        let nickname = friends.first { $0.userId == user.id }?.nickname
        user.displayName = nickname ?? real
        user.realName = nickname == nil ? nil : real
        return user
    }

    private func ready(_ d: ReadyPayload) {
        connId = d.connId
        me = d.me
        friends = d.friends
        emojis = d.emojis ?? []
        gifs = d.gifs ?? []
        klipyKey = d.klipyKey
        users = Dictionary(d.users.map { ($0.id, named($0)) }, uniquingKeysWith: { _, new in new })
        servers = d.servers
        dms = d.dms
        reads = Dictionary(d.reads.map { ($0.channelId, $0) }, uniquingKeysWith: { _, new in new })
        presence = d.presence
        voice = d.voice
        fileTicket = d.fileTicket
        email = d.email
        emailEnabled = d.emailEnabled
        typing = [:]
        // Anything cached may be out of date after a reconnect. Keep what's on
        // screen until its replacement arrives, so it doesn't flash.
        messages = messages.filter { $0.key == channelId && !$0.value.hasAfter }
        online = true
        phase = .ready
        rememberAccount()
        if let id = serverId, server(id) == nil { selectServer(servers.first?.id) }
        if serverId == nil && dms.isEmpty && friends.isEmpty { selectServer(servers.first?.id) }
        leaveMissingChannel()
        if let channelId, messages[channelId] != nil {
            Task {
                try? await loadLatest(channelId)
                markRead(channelId)
            }
        }
        Voice.shared.reconnected()
        Sounds.shared.keepAwake()
        Alerts.askOnce()
        if let ringing, !voice.contains(where: { $0.channelId == ringing.channelId }) { stopRinging() }
    }

    private func created(_ m: Message) {
        let mine = m.authorId == me?.id
        if let nonce = m.nonce, mine { dropPending(m.channelId, nonce) }
        for s in servers.indices {
            if let c = servers[s].channels.firstIndex(where: { $0.id == m.channelId }) {
                servers[s].channels[c].lastMessageId = max(servers[s].channels[c].lastMessageId, m.id)
            }
        }
        if let d = dms.firstIndex(where: { $0.id == m.channelId }) {
            dms[d].lastMessageId = max(dms[d].lastMessageId, m.id)
            dms.sort { $0.lastMessageId > $1.lastMessageId }
        }
        add(m)
        typing[m.channelId]?[m.authorId] = nil
        if mine {
            reads[m.channelId] = ReadState(channelId: m.channelId, lastReadId: m.id, mentionCount: 0)
            return
        }
        let ch = channel(m.channelId)
        if ch?.type == .dm || (me.map { m.mentions.contains($0.id) } ?? false) {
            let old = reads[m.channelId]
            reads[m.channelId] = ReadState(channelId: m.channelId, lastReadId: old?.lastReadId ?? 0, mentionCount: (old?.mentionCount ?? 0) + 1)
        }
        Alerts.incoming(m)
        if isWatching(m.channelId) { markRead(m.channelId) }
    }

    private func startRinging(_ channelId: String, from userId: String) {
        guard let ch = channel(channelId), members(ch).contains(userId), myStatus != .dnd else { return }
        if ringing != nil { stopRinging() }
        let ring = Ringing(channelId: channelId, fromUserId: userId)
        systemRings = active || prefs.notifications
        withAnimation { ringing = ring }
        let ringOurselves = { [self] (quiet: Bool) in
            guard ringing == ring else { return }
            withAnimation { systemRings = false }
            if !quiet { Sounds.shared.startRinging() }
            Alerts.ring(from: name(userId), channelId: channelId)
        }
        if systemRings {
            SystemCalls.shared.ring(channelId, name: ch.isGroup ? "\(name(userId)) in \(title(ch))" : name(userId), refused: ringOurselves)
        } else {
            ringOurselves(false)
        }
        Task {
            try? await Task.sleep(for: .seconds(45))
            if ringing == ring { stopRinging() }
        }
    }

    func stopRinging() {
        withAnimation { ringing = nil }
        Sounds.shared.stopRinging()
        SystemCalls.shared.stopRinging()
        Alerts.stopRing()
    }

    func answer(_ ring: Ringing) { answer(ring.channelId) }

    func answer(_ channelId: String) {
        open(channelId)
        Voice.shared.join(channelId)
        stopRinging()
    }

    // MARK: Messages

    private func patch(_ channelId: String, _ change: (inout MessageList) -> Void) {
        guard var list = messages[channelId] else { return }
        change(&list)
        messages[channelId] = list
    }

    private func add(_ m: Message) {
        patch(m.channelId) { list in
            // While reading old history, new messages wait until you scroll down.
            if list.hasAfter || list.items.contains(where: { $0.id == m.id }) { return }
            list.items.append(m)
        }
    }

    func markRead(_ channelId: String) {
        guard online, let ch = channel(channelId), messages[channelId]?.hasAfter != true else { return }
        guard ch.lastMessageId > (reads[channelId]?.lastReadId ?? 0) else { return }
        reads[channelId] = ReadState(channelId: channelId, lastReadId: ch.lastMessageId, mentionCount: 0)
        Task { _ = try? await Api.raw("POST", "channels/\(channelId)/read", ["messageId": ch.lastMessageId]) }
    }

    private func page(_ channelId: String, _ query: String) async throws -> MessageList? {
        let key = "\(channelId)?\(query)"
        guard loading.insert(key).inserted else { return nil }
        defer { loading.remove(key) }
        let got: MessagePage = try await Api.get("channels/\(channelId)/messages?\(query)")
        return MessageList(items: got.messages, hasBefore: got.hasBefore, hasAfter: got.hasAfter)
    }

    func loadLatest(_ channelId: String) async throws {
        if let new = try await page(channelId, "") { messages[channelId] = new }
    }

    func loadAround(_ channelId: String, _ id: Int) async throws {
        if let new = try await page(channelId, "around=\(id)") { messages[channelId] = new }
    }

    func loadOlder(_ channelId: String) async throws {
        guard let first = messages[channelId]?.items.first, let new = try await page(channelId, "before=\(first.id)") else { return }
        patch(channelId) { list in
            // The list may have been reloaded while this was in flight.
            guard list.items.first?.id == first.id else { return }
            list.items = new.items + list.items
            list.hasBefore = new.hasBefore
        }
    }

    func loadNewer(_ channelId: String) async throws {
        guard let last = messages[channelId]?.items.last, let new = try await page(channelId, "after=\(last.id)") else { return }
        patch(channelId) { list in
            guard list.items.last?.id == last.id else { return }
            list.items += new.items
            list.hasAfter = new.hasAfter
        }
    }

    func dropPending(_ channelId: String, _ nonce: String) {
        pending[channelId]?.removeAll { $0.nonce == nonce }
    }

    func sendMessage(_ channelId: String, _ content: String, _ attachments: [Attachment], replyTo: Int?) {
        if messages[channelId]?.hasAfter == true { Task { try? await loadLatest(channelId) } }
        let nonce = UUID().uuidString.lowercased()
        pending[channelId, default: []].append(
            PendingMessage(nonce: nonce, content: content, attachments: attachments, replyTo: replyTo, error: nil)
        )
        deliver(channelId, nonce)
    }

    func deliver(_ channelId: String, _ nonce: String) {
        guard let i = pending[channelId]?.firstIndex(where: { $0.nonce == nonce }), let p = pending[channelId]?[i] else { return }
        pending[channelId]?[i].error = nil
        Task {
            do {
                let sent: Message = try await Api.call("POST", "channels/\(channelId)/messages", [
                    "content": p.content,
                    "attachments": p.attachments.map(\.id),
                    "replyTo": p.replyTo.map { $0 as Any } ?? NSNull(),
                    "nonce": nonce,
                ])
                // Usually the socket got here first; this covers it being down.
                dropPending(channelId, nonce)
                add(sent)
            } catch {
                if let i = pending[channelId]?.firstIndex(where: { $0.nonce == nonce }) {
                    pending[channelId]?[i].error = errorText(error)
                }
            }
        }
    }

    func react(_ m: Message, _ emoji: String) {
        let on = m.reactions.first { $0.emoji == emoji }?.userIds.contains(me?.id ?? "") ?? false
        attempt { try await Api.raw(on ? "DELETE" : "PUT", "channels/\(m.channelId)/messages/\(m.id)/reactions/\(escaped(emoji))", on ? nil : [:]) }
    }

    func openDm(_ userIds: [String]) async throws {
        let ch: Channel = try await Api.call("POST", "dms", ["userIds": userIds])
        // The socket event normally lands first, but don't rely on it.
        if channel(ch.id) == nil { dms.insert(ch, at: 0) }
        open(ch.id)
    }

    func addFriend(userId: String) async throws { try await Api.raw("POST", "friends", ["userId": userId]) }
    func nameFriend(_ userId: String, _ nickname: String) async throws { try await Api.raw("PATCH", "friends/\(userId)", ["nickname": nickname]) }

    /** To a channel, or to a person you may not have a conversation with yet. */
    func forward(_ m: Message, to channelId: String?, or userId: String?) async throws {
        var target = channelId
        if target == nil, let userId {
            let dm: Channel = try await Api.call("POST", "dms", ["userIds": [userId]])
            target = dm.id
        }
        guard let target else { return }
        try await Api.raw("POST", "channels/\(target)/messages", ["forward": ["channelId": m.channelId, "messageId": m.id]])
    }

    func removeFriend(_ userId: String) async throws { try await Api.raw("DELETE", "friends/\(userId)") }
}

/** For one-off buttons with nowhere to put an error. */
@MainActor
func attempt(_ run: @escaping @MainActor () async throws -> Void) {
    Task { @MainActor in
        do {
            try await run()
        } catch is CancellationError {
        } catch {
            Store.shared.say(errorText(error), bad: true)
        }
    }
}
