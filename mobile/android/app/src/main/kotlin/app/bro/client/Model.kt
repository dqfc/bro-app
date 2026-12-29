package app.bro.client

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonPrimitive

// These match shared/protocol.ts.

object Limits {
    const val UPLOAD_BYTES = 50L * 1024 * 1024
    const val MESSAGE_LENGTH = 4000
    const val ATTACHMENTS = 10
    val imageHostTypes = setOf("image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp")
}

/** In order of how much they can do. */
@Serializable
enum class Role(val label: String) {
    @SerialName("member") Member("Member"),
    @SerialName("admin") Admin("Admin"),
    @SerialName("owner") Owner("Owner");

    val key get() = name.lowercase()
}

@Serializable
enum class Presence(val label: String) {
    @SerialName("online") Online("Online"),
    @SerialName("idle") Idle("Away"),
    @SerialName("dnd") Dnd("Do not disturb"),
    @SerialName("bro") Bro("Bro"),
    @SerialName("offline") Offline("Offline");

    val key get() = name.lowercase()
}

@Serializable
data class BotCommand(val name: String, val description: String = "", val usage: String = "")

@Serializable
data class User(
    val id: String,
    val username: String,
    val displayName: String,
    val avatarUrl: String? = null,
    val bio: String = "",
    val statusText: String = "",
    val isAppOwner: Boolean = false,
    val disabled: Boolean = false,
    val isBot: Boolean = false,
    val botOwnerId: String? = null,
    val commands: List<BotCommand> = emptyList(),
    val bannerUrl: String? = null,
    val pronouns: String = "",
    /** Their own name, when displayName is your nickname for them. Only set by this app. */
    val realName: String? = null,
)

@Serializable
data class CustomEmoji(val id: String, val name: String, val url: String)

@Serializable
data class EmbedField(val name: String, val value: String, val inline: Boolean? = null)

@Serializable
data class EmbedButton(val label: String, val url: String)

@Serializable
data class EmbedMedia(
    val url: String,
    val video: Boolean = false,
    val label: String? = null,
    /** Hidden until someone wants to see it. */
    val spoiler: Boolean = false,
    val width: Int? = null,
    val height: Int? = null,
) {
    fun attachment(size: Pair<Int, Int>? = null) = Attachment(
        url, label ?: if (video) "Video.mp4" else "Picture.jpg", if (video) "video/mp4" else "image/jpeg",
        width = width ?: size?.first, height = height ?: size?.second, url = url, link = url,
    )
}

/** A piece of a card's layout. What it has depends on its type. */
@Serializable
data class EmbedPart(
    /** Either text, media, buttons or divider. Newer servers may have others. */
    val type: String,
    val text: String = "",
    val thumbUrl: String? = null,
    val thumbLabel: String? = null,
    val button: EmbedButton? = null,
    val items: List<EmbedMedia> = emptyList(),
    val buttons: List<EmbedButton> = emptyList(),
    val line: Boolean = false,
)

@Serializable
data class Embed(
    val title: String? = null,
    val description: String? = null,
    val url: String? = null,
    val color: String? = null,
    val imageUrl: String? = null,
    val imageWidth: Float? = null,
    val imageHeight: Float? = null,
    /** A video file that plays in the card, on previews of links. */
    val videoUrl: String? = null,
    val videoWidth: Float? = null,
    val videoHeight: Float? = null,
    /** A page on our server with a YouTube or Vimeo player that starts right away. */
    val playerUrl: String? = null,
    /** A richer layout, on some previews. It says everything the rest does, so it's shown in place of it. */
    val parts: List<EmbedPart>? = null,
    /** The website it's about, on previews of links. */
    val site: String? = null,
    val footer: String? = null,
    val fields: List<EmbedField>? = null,
) {
    /** A link that turned out to be a picture or a video, though it doesn't look like one. */
    val isPicture get() = url != null && (url == videoUrl || url == imageUrl && title == null && description == null && fields == null && footer == null)

    /** The video, with the picture to show until it plays. */
    val video get() = (playerUrl?.let { Session.server + it } ?: videoUrl)?.let { video ->
        val (w, h) = listOf(videoWidth to videoHeight, imageWidth to imageHeight).firstOrNull { (w, h) -> (w ?: 0f) >= 1 && (h ?: 0f) >= 1 } ?: (1280f to 720f)
        val name = title ?: "Video"
        Attachment(video, if (playerUrl != null) name else "${name.take(80)}.mp4", if (playerUrl != null) "video/player" else "video/mp4", width = w!!.toInt(), height = h!!.toInt(), url = video, thumbUrl = imageUrl, link = url)
    }
}

@Serializable
data class Webhook(val id: String, val channelId: String, val name: String, val avatarUrl: String? = null, val path: String)

@Serializable
enum class ChannelType {
    @SerialName("text") Text,
    @SerialName("voice") Voice,
    @SerialName("dm") Dm;

    val key get() = name.lowercase()
}

@Serializable
data class Channel(
    val id: String,
    val serverId: String? = null,
    val type: ChannelType,
    val name: String = "",
    val topic: String = "",
    val position: Int = 0,
    val lastMessageId: Long = 0,
    val memberIds: List<String>? = null,
    /** A group's picture, if it has one. */
    val iconUrl: String? = null,
    /** Whether it's a group chat. A group can be down to one or two people. */
    val group: Boolean? = null,
) {
    val isGroup get() = group ?: (memberIds.orEmpty().size > 2)
}

@Serializable
data class Member(val userId: String, val role: Role)

@Serializable
data class Server(
    val id: String,
    val name: String,
    val iconUrl: String? = null,
    val ownerId: String,
    val channels: List<Channel>,
    val members: List<Member>,
    val emojis: List<CustomEmoji> = emptyList(),
)

@Serializable
data class Attachment(
    val id: String,
    val name: String,
    val type: String,
    val size: Long = 0,
    val width: Int? = null,
    val height: Int? = null,
    val url: String,
    val thumbUrl: String? = null,
    /** The link it came from, if it wasn't attached. */
    val link: String? = null,
    val previewUrl: String? = null,
    /** Set for a GIF that's also there as a video, which is a much smaller file. */
    val videoUrl: String? = null,
    val previewVideo: String? = null,
) {
    val isImage get() = type.startsWith("image/") && !type.startsWith("image/svg")
    val isVideo get() = type.startsWith("video/")

    /** A video that only plays in a player of its website. */
    val isPlayer get() = type == "video/player"
    val isAudio get() = type.startsWith("audio/")
}

@Serializable
data class Reaction(val emoji: String, val userIds: List<String>)

@Serializable
data class ReplyPreview(
    val id: Long,
    val authorId: String,
    val webhookName: String? = null,
    val content: String = "",
    val hasAttachments: Boolean = false,
)

@Serializable
data class WebhookAuthor(val name: String, val avatarUrl: String? = null)

@Serializable
data class Message(
    val id: Long,
    val channelId: String,
    val authorId: String,
    val content: String = "",
    val createdAt: Long,
    val editedAt: Long? = null,
    val pinned: Boolean = false,
    val replyTo: ReplyPreview? = null,
    val replyDeleted: Boolean = false,
    val attachments: List<Attachment> = emptyList(),
    val reactions: List<Reaction> = emptyList(),
    val mentions: List<String> = emptyList(),
    val mentionsEveryone: Boolean = false,
    val embeds: List<Embed> = emptyList(),
    /** Cards about the links in it, which come a moment later. */
    val previews: List<Embed> = emptyList(),
    val webhook: WebhookAuthor? = null,
    val nonce: String? = null,
    /** Set when this is something that happened, such as "join" or "pin". */
    val system: String? = null,
    val forwarded: ForwardedFrom? = null,
)

@Serializable
data class ForwardedFrom(val authorId: String? = null, val name: String)

@Serializable
data class VoiceState(
    val connId: String,
    val userId: String,
    val channelId: String,
    val muted: Boolean = false,
    val deafened: Boolean = false,
    val camera: Boolean = false,
    val screen: Boolean = false,
)

@Serializable
data class ReadState(val channelId: String, val lastReadId: Long = 0, val mentionCount: Int = 0)

@Serializable
data class Invite(
    val code: String,
    val creatorId: String,
    val expiresAt: Long? = null,
    val maxUses: Int? = null,
    val uses: Int = 0,
)

/** What an invite shows before you join. */
@Serializable
data class InviteInfo(
    val code: String,
    val serverId: String,
    val serverName: String,
    val iconUrl: String? = null,
    val memberCount: Int,
    val inviter: String? = null,
)

@Serializable
enum class FriendState {
    @SerialName("friend") Friend,
    @SerialName("incoming") Incoming,
    @SerialName("outgoing") Outgoing,
}

@Serializable
data class Note(val note: String)

@Serializable
data class Friend(val userId: String, val state: FriendState, val nickname: String? = null)

@Serializable
data class Ready(
    val connId: String,
    val me: User,
    val users: List<User>,
    val servers: List<Server>,
    val dms: List<Channel>,
    val friends: List<Friend> = emptyList(),
    val emojis: List<CustomEmoji> = emptyList(),
    val gifs: List<FavoriteGif> = emptyList(),
    val klipyKey: String? = null,
    val reads: List<ReadState>,
    val presence: Map<String, Presence>,
    val voice: List<VoiceState>,
    val fileTicket: String,
    val email: String? = null,
    val emailEnabled: Boolean = false,
)

@Serializable
data class StorageInfo(
    val usedBytes: Double,
    val limitBytes: Double,
    val fileCount: Int,
    val imageHostCount: Int,
    val imageHost: String? = null,
    val imageHostProblem: String? = null,
    val cleanupDays: Int,
    val cleanupMinMb: Int,
)

@Serializable
data class MessagePage(val messages: List<Message>, val hasBefore: Boolean, val hasAfter: Boolean)

// Calls

@Serializable
enum class MediaKind {
    @SerialName("mic") Mic,
    @SerialName("camera") Camera,
    @SerialName("screen") Screen;

    val key get() = name.lowercase()
}

@Serializable
data class SignalDescription(val type: String, val sdp: String? = null)

@Serializable
data class SignalCandidate(val candidate: String? = null, val sdpMid: String? = null, val sdpMLineIndex: Int? = null)

@Serializable
data class SignalData(
    val description: SignalDescription? = null,
    val candidate: SignalCandidate? = null,
    val streams: Map<String, MediaKind>? = null,
)

@Serializable
data class IceServer(val urls: JsonElement, val username: String? = null, val credential: String? = null) {
    /** Either one address or a list of them. */
    val all: List<String>
        get() = (urls as? JsonArray)?.map { it.jsonPrimitive.content } ?: listOf(urls.jsonPrimitive.content)
}

@Serializable
data class IceReply(val iceServers: List<IceServer>)
