import Foundation

// These match shared/protocol.ts.

enum Limits {
    static let uploadBytes = 50 * 1024 * 1024
    static let messageLength = 4000
    static let attachments = 10
    static let imageHostTypes: Set<String> = ["image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp"]
}

enum Role: String, Codable, Comparable {
    case member, admin, owner
    private var rank: Int { self == .owner ? 2 : self == .admin ? 1 : 0 }
    static func < (a: Role, b: Role) -> Bool { a.rank < b.rank }
    var label: String { rawValue.capitalized }
}

enum Presence: String, Codable, CaseIterable {
    case online, idle, dnd, bro, offline
    var label: String {
        switch self {
        case .online: return "Online"
        case .idle: return "Away"
        case .dnd: return "Do not disturb"
        case .bro: return "Bro"
        case .offline: return "Offline"
        }
    }
}

struct BotCommand: Codable, Hashable {
    var name: String
    var description: String
    var usage: String
}

struct User: Codable, Identifiable, Hashable {
    var id: String
    var username: String
    var displayName: String
    var avatarUrl: String?
    var bannerUrl: String?
    var pronouns: String?
    /** What they call themselves, when displayName is your nickname for them. Never sent by the server. */
    var realName: String?
    var bio: String
    var statusText: String
    var isAppOwner: Bool
    var disabled: Bool
    var isBot: Bool
    var botOwnerId: String?
    var commands: [BotCommand]
}

struct EmbedField: Codable, Hashable {
    var name: String
    var value: String
    var inline: Bool?
}

struct EmbedButton: Codable, Hashable {
    var label: String
    var url: String
}

struct EmbedMedia: Codable, Hashable {
    var url: String
    var video: Bool?
    var label: String?
    /** Hidden until someone wants to see it. */
    var spoiler: Bool?
    var width: Int?
    var height: Int?

    var linked: LinkedImage {
        LinkedImage(link: url, url: url, name: label ?? (video == true ? "Video.mp4" : "Picture.jpg"), type: video == true ? "video/mp4" : "image/jpeg")
    }
}

/** A piece of a card's layout. What it has depends on its type. */
struct EmbedPart: Codable, Hashable {
    /** Either text, media, buttons or divider. Newer servers may have others. */
    var type: String
    var text: String?
    var thumbUrl: String?
    var thumbLabel: String?
    var button: EmbedButton?
    var items: [EmbedMedia]?
    var buttons: [EmbedButton]?
    var line: Bool?
}

struct Embed: Codable, Hashable {
    var title: String?
    var description: String?
    var url: String?
    var color: String?
    var imageUrl: String?
    var imageWidth: Double?
    var imageHeight: Double?
    /** A video file that plays in the card, on previews of links. */
    var videoUrl: String?
    var videoWidth: Double?
    var videoHeight: Double?
    /** A page on our server with a YouTube or Vimeo player that starts right away. */
    var playerUrl: String?
    /** A richer layout, on some previews. It says everything the rest does, so it's shown in place of it. */
    var parts: [EmbedPart]?
    /** The website it's about, on previews of links. */
    var site: String?
    var footer: String?
    var fields: [EmbedField]?

    /** A link that turned out to be a picture or a video, though it doesn't look like one. */
    var isPicture: Bool {
        guard let url else { return false }
        return url == videoUrl || (url == imageUrl && title == nil && description == nil && fields == nil && footer == nil)
    }

    /** The video, with the picture to show until it plays. */
    var video: Attachment? {
        guard let videoUrl = playerUrl.map({ Session.server + $0 }) ?? videoUrl else { return nil }
        var (w, h) = (videoWidth ?? 0, videoHeight ?? 0)
        if w < 1 || h < 1 { (w, h) = (imageWidth ?? 0, imageHeight ?? 0) }
        if w < 1 || h < 1 { (w, h) = (1280, 720) }
        return Attachment(id: videoUrl, name: playerUrl != nil ? title ?? "Video" : "\((title ?? "Video").prefix(80)).mp4", type: playerUrl != nil ? "video/player" : "video/mp4", size: 0, width: Int(min(w, 20_000)), height: Int(min(h, 20_000)), url: videoUrl, thumbUrl: imageUrl, link: url)
    }
}

struct Webhook: Codable, Identifiable, Hashable {
    var id: String
    var channelId: String
    var name: String
    var avatarUrl: String?
    var path: String
}

enum ChannelType: String, Codable { case text, voice, dm }

struct Channel: Codable, Identifiable, Hashable {
    var id: String
    var serverId: String?
    var type: ChannelType
    var name: String
    var topic: String
    var position: Int
    var lastMessageId: Int
    var memberIds: [String]?
    /** A group's picture, if it has one. */
    var iconUrl: String?
    /** Whether it's a group chat. A group can be down to one or two people. */
    var group: Bool?

    var isGroup: Bool { group ?? ((memberIds ?? []).count > 2) }
}

struct Member: Codable, Hashable, Identifiable {
    var userId: String
    var role: Role
    var id: String { userId }
}

struct Server: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var iconUrl: String?
    var ownerId: String
    var channels: [Channel]
    var members: [Member]
    var emojis: [CustomEmoji]?
}

/** A server's own emoji. Messages and reactions write it as :name:. */
struct CustomEmoji: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var url: String
}

struct ForwardedFrom: Codable, Hashable {
    var authorId: String?
    var name: String
}

struct Attachment: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var type: String
    var size: Int
    var width: Int?
    var height: Int?
    var url: String
    var thumbUrl: String?
    /** The link it came from, if it wasn't attached. */
    var link: String?
    var previewUrl: String?
    /** Set for a GIF that's also there as a video, which is a much smaller file. */
    var videoUrl: String?
    var previewVideo: String?

    var isImage: Bool { type.hasPrefix("image/") && !type.hasPrefix("image/svg") }
    var isVideo: Bool { type.hasPrefix("video/") }
    /** A video that only plays in a player of its website. */
    var isPlayer: Bool { type == "video/player" }
    var isAudio: Bool { type.hasPrefix("audio/") }
}

struct Reaction: Codable, Hashable {
    var emoji: String
    var userIds: [String]
}

struct ReplyPreview: Codable, Hashable {
    var id: Int
    var authorId: String
    var webhookName: String?
    var content: String
    var hasAttachments: Bool
}

struct WebhookAuthor: Codable, Hashable {
    var name: String
    var avatarUrl: String?
}

struct Message: Codable, Identifiable, Hashable {
    var id: Int
    var channelId: String
    var authorId: String
    var content: String
    var createdAt: Double
    var editedAt: Double?
    var pinned: Bool
    var replyTo: ReplyPreview?
    var replyDeleted: Bool
    var attachments: [Attachment]
    var reactions: [Reaction]
    var mentions: [String]
    var mentionsEveryone: Bool
    var embeds: [Embed]
    /** Cards about the links in it, which come a moment later. */
    var previews: [Embed]?
    var webhook: WebhookAuthor?
    /** Set when Bro app posted this about the author, such as "join". */
    var system: String?
    var forwarded: ForwardedFrom?
    var nonce: String?

    var date: Date { Date(timeIntervalSince1970: createdAt / 1000) }
}

struct VoiceState: Codable, Hashable, Identifiable {
    var connId: String
    var userId: String
    var channelId: String
    var muted: Bool
    var deafened: Bool
    var camera: Bool
    var screen: Bool
    var id: String { connId }
}

struct ReadState: Codable, Hashable {
    var channelId: String
    var lastReadId: Int
    var mentionCount: Int
}

struct Invite: Codable, Identifiable, Hashable {
    var code: String
    var serverId: String
    var serverName: String
    var creatorId: String
    var expiresAt: Double?
    var maxUses: Int?
    var uses: Int
    var id: String { code }
}

/** What an invite shows before you join. */
struct InviteInfo: Codable, Hashable {
    var code: String
    var serverId: String
    var serverName: String
    var iconUrl: String?
    var memberCount: Int
    var inviter: String?
}

enum FriendState: String, Codable { case friend, incoming, outgoing }

struct Friend: Codable, Hashable {
    var userId: String
    var state: FriendState
    var nickname: String?
}

struct ReadyPayload: Decodable {
    var connId: String
    var me: User
    var users: [User]
    var servers: [Server]
    var dms: [Channel]
    var friends: [Friend]
    var emojis: [CustomEmoji]?
    var gifs: [FavoriteGif]?
    var klipyKey: String?
    var reads: [ReadState]
    var presence: [String: Presence]
    var voice: [VoiceState]
    var fileTicket: String
    var email: String?
    var emailEnabled: Bool
}

struct StorageInfo: Codable {
    var usedBytes: Double
    var limitBytes: Double
    var fileCount: Int
    var imageHostCount: Int
    var imageHost: String?
    var imageHostProblem: String?
    var cleanupDays: Int
    var cleanupMinMb: Int
}

struct MessagePage: Decodable {
    var messages: [Message]
    var hasBefore: Bool
    var hasAfter: Bool
}

// MARK: - Calls

enum MediaKind: String, Codable { case mic, camera, screen }

struct SignalDescription: Codable {
    var type: String
    var sdp: String?
}

struct SignalCandidate: Codable {
    var candidate: String?
    var sdpMid: String?
    var sdpMLineIndex: Int?
}

struct SignalData: Codable {
    var description: SignalDescription?
    var candidate: SignalCandidate?
    var streams: [String: MediaKind]?
}

struct IceServer: Decodable {
    var urls: [String]
    var username: String?
    var credential: String?

    enum CodingKeys: CodingKey { case urls, username, credential }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // Either one address or a list of them.
        if let one = try? c.decode(String.self, forKey: .urls) { urls = [one] } else { urls = try c.decode([String].self, forKey: .urls) }
        username = try c.decodeIfPresent(String.self, forKey: .username)
        credential = try c.decodeIfPresent(String.self, forKey: .credential)
    }
}
