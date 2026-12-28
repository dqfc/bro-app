package app.bro.client

import android.os.SystemClock
import android.net.Uri
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.text.Collator
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.decodeFromJsonElement

data class MessageList(val items: List<Message>, val hasBefore: Boolean, val hasAfter: Boolean)

data class Pending(
    val nonce: String,
    val content: String,
    val attachments: List<Attachment>,
    val replyTo: Long?,
    val error: String? = null,
)

/** Someone calling. A push only brings their name, so who it is comes once the app has connected. */
data class Ringing(val channelId: String, val fromUserId: String?, val name: String)
data class Toast(val text: String, val bad: Boolean)
class Question(val title: String, val text: String, val action: String, val run: suspend () -> Unit)

sealed interface Sheet {
    data object AddServer : Sheet
    data class ServerSettings(val id: String) : Sheet
    data class CreateChannel(val serverId: String, val type: ChannelType) : Sheet
    data class EditChannel(val id: String) : Sheet
    data class Invite(val serverId: String) : Sheet
    data class Join(val code: String) : Sheet
    data object Settings : Sheet
    data object Accounts : Sheet
    data object AddAccount : Sheet
    data class Profile(val id: String) : Sheet
    data object NewDm : Sheet
    data class AddPeople(val id: String) : Sheet
    data class Options(val message: Message) : Sheet
    data class React(val message: Message) : Sheet
    data class Pins(val channelId: String) : Sheet
    data class Search(val channelId: String?) : Sheet
    data class Members(val id: String) : Sheet
    data class File(val attachment: Attachment, val message: Message) : Sheet
    data class Forward(val message: Message) : Sheet
    data class Emoji(val channelId: String) : Sheet
    data class Gifs(val channelId: String) : Sheet
}

/** A message that arrived somewhere you aren't looking. */
data class Banner(val message: Message, val title: String, val text: String)

/** Everything the app knows. Only touched on the main thread. */
object Store {
    enum class Phase { LoggedOut, Connecting, Ready }

    var phase by mutableStateOf(if (Session.token == null) Phase.LoggedOut else Phase.Connecting)

    /** False while the connection is down after having been ready. */
    var online by mutableStateOf(true)
    var connId = ""
    var me by mutableStateOf<User?>(null)

    /** Everyone signed in on this phone. */
    var accounts by mutableStateOf(Local.load("accounts", emptyList<Account>()))
        private set
    var users by mutableStateOf<Map<String, User>>(emptyMap())
    var servers by mutableStateOf<List<Server>>(emptyList())
    var dms by mutableStateOf<List<Channel>>(emptyList())
    var friends by mutableStateOf<List<Friend>>(emptyList())

    /** Every server's own emoji, because they can be used anywhere. */
    var emojis by mutableStateOf<List<CustomEmoji>>(emptyList())
    /** Favorite GIFs, newest first. */
    var gifs by mutableStateOf<List<FavoriteGif>>(emptyList())

    /** For finding GIFs. Missing if the backend has no key. */
    var klipyKey by mutableStateOf<String?>(null)
    var reads by mutableStateOf<Map<String, ReadState>>(emptyMap())
    var presence by mutableStateOf<Map<String, Presence>>(emptyMap())
    var myStatus by mutableStateOf(Local.load("status", Presence.Online))
        private set
    var voice by mutableStateOf<List<VoiceState>>(emptyList())
    var fileTicket by mutableStateOf("")
    var email by mutableStateOf<String?>(null)
    var emailEnabled by mutableStateOf(false)

    /** Null means direct messages. */
    var serverId by mutableStateOf(Local.load<String?>("serverId", null))
        private set

    /** The conversation on screen, if there is one. */
    var channelId by mutableStateOf<String?>(null)
        private set
    var showFriends by mutableStateOf(false)
        private set

    /** Message to scroll to and highlight. */
    var jumpTo by mutableStateOf<Long?>(null)

    val messages = mutableStateMapOf<String, MessageList>()
    val pending = mutableStateMapOf<String, List<Pending>>()
    val typing = mutableStateMapOf<String, Map<String, Long>>()
    val replyingTo = mutableStateMapOf<String, Message>()
    var editing by mutableStateOf<Message?>(null)
    private var drafts = Local.load<Map<String, String>>("drafts", emptyMap())

    var ringing by mutableStateOf<Ringing?>(null)
        private set
    var sheet by mutableStateOf<Sheet?>(null)
    var viewer by mutableStateOf<Attachment?>(null)
    var question by mutableStateOf<Question?>(null)
    var toast by mutableStateOf<Toast?>(null)
    var banner by mutableStateOf<Banner?>(null)

    /** An emoji picked for the message box. */
    var pickedEmoji by mutableStateOf<String?>(null)

    /** Whether the app is on screen. */
    var active = false

    private var savedPrefs by mutableStateOf(Local.load("prefs", Prefs()))
    var prefs: Prefs
        get() = savedPrefs
        set(value) {
            savedPrefs = value
            Local.save("prefs", value)
        }

    private val loading = mutableSetOf<String>()

    // Looking things up

    fun channel(id: String?): Channel? {
        if (id == null) return null
        for (server in servers) server.channels.find { it.id == id }?.let { return it }
        return dms.find { it.id == id }
    }

    fun server(id: String?): Server? = servers.find { it.id == id }
    fun name(userId: String): String = users[userId]?.displayName ?: "Unknown"
    fun others(ch: Channel): List<String> = ch.memberIds.orEmpty().filter { it != me?.id }

    fun title(ch: Channel): String = when {
        ch.type != ChannelType.Dm || ch.name.isNotEmpty() -> ch.name
        else -> others(ch).joinToString(", ") { name(it) }.ifEmpty { "Just you" }
    }

    fun members(ch: Channel): List<String> = ch.memberIds ?: server(ch.serverId)?.members?.map { it.userId }.orEmpty()
    fun role(serverId: String?): Role? = server(serverId)?.members?.find { it.userId == me?.id }?.role
    fun canManage(serverId: String?): Boolean = (role(serverId) ?: Role.Member) >= Role.Admin
    fun isUnread(ch: Channel): Boolean = ch.lastMessageId > (reads[ch.id]?.lastReadId ?: 0)
    fun mentions(ch: Channel): Int = if (isUnread(ch)) reads[ch.id]?.mentionCount ?: 0 else 0
    fun status(userId: String): Presence = presence[userId] ?: Presence.Offline

    val friendRequests: Int
        get() = friends.count { it.state == FriendState.Incoming && users[it.userId]?.disabled != true }

    fun List<User>.byName(): List<User> = sortedWith(compareBy(Collator.getInstance()) { it.displayName })

    fun people(state: FriendState): List<User> = friends
        .filter { it.state == state }
        .mapNotNull { users[it.userId] }
        .filter { !it.disabled || state == FriendState.Friend }
        .byName()

    /** Our own file links need the server address and a ticket. Others pass through. */
    fun media(url: String?, download: Boolean = false): String? = when {
        url.isNullOrEmpty() -> null
        !url.startsWith("/api/") -> url
        else -> "${Session.server}$url?t=${escaped(fileTicket)}${if (download) "&download=1" else ""}"
    }

    /** A link to share. It has no ticket, so it only opens for people who can see the file in Bro app. */
    fun link(url: String): String = if (url.startsWith("/api/")) Session.server + url else url

    /** Where to load something that may be a link to one of our own files. */
    fun showable(url: String): String? = media(ownFile(url)?.first ?: url)

    /** Runs something that nobody waits for. */
    fun later(run: suspend () -> Unit) {
        scope.launch { run() }
    }

    /** Reads a link to a file on this Bro app, giving its path and name. */
    fun ownFile(link: String): Pair<String, String>? {
        if (!link.startsWith("${Session.server}/api/files/", ignoreCase = true)) return null
        val path = link.drop(Session.server.length).takeWhile { it != '?' && it != '#' }
        val parts = path.split("/").filter { it.isNotEmpty() }
        return if (parts.size == 4) path to Uri.decode(parts[3]) else null
    }

    /** The open server's emoji win if two servers share a name. */
    val serversHereFirst: List<Server> get() = servers.filter { it.id == serverId } + servers.filter { it.id != serverId }

    /** Finds a server's own emoji. Takes the name with or without its colons. */
    fun emoji(text: String): CustomEmoji? {
        val name = text.trim(':').lowercase()
        for (server in serversHereFirst) server.emojis.find { it.name == name }?.let { return it }
        return emojis.find { it.name == name }
    }

    /** Emoji from servers you aren't in, which you can still use. */
    val otherEmojis: List<CustomEmoji>
        get() {
            val seen = servers.flatMap { it.emojis }.map { it.name }.toMutableSet()
            return emojis.filter { seen.add(it.name) }
        }

    /** The other person in a conversation between two. */
    fun person(ch: Channel): User? = if (ch.type == ChannelType.Dm && !ch.isGroup) others(ch).singleOrNull()?.let { users[it] } else null

    fun isWatching(channelId: String): Boolean = active && this.channelId == channelId

    // Moving around

    fun say(text: String, bad: Boolean = false) {
        val mine = Toast(text, bad)
        toast = mine
        later(4000) { if (toast === mine) toast = null }
    }

    fun announce(next: Banner) {
        banner = next
        later(5000) { if (banner === next) banner = null }
    }

    fun ask(title: String, text: String, action: String, run: suspend () -> Unit) {
        question = Question(title, text, action, run)
    }

    fun selectServer(id: String?) {
        serverId = id
        Local.save("serverId", id)
    }

    fun open(channelId: String, jumpTo: Long? = null) {
        val ch = channel(channelId) ?: return
        selectServer(ch.serverId)
        this.jumpTo = jumpTo
        this.channelId = channelId
        showFriends = false
        sheet = null
        CallWindow.stepAside()
        banner = null
        Alerts.clear(channelId)
    }

    fun openFriends() {
        selectServer(null)
        channelId = null
        showFriends = true
    }

    /** Back at the list of channels. */
    fun closed() {
        channelId = null
        showFriends = false
        jumpTo = null
    }

    fun draft(channelId: String): String = drafts[channelId] ?: ""

    fun setDraft(channelId: String, text: String) {
        drafts = if (text.isEmpty()) drafts - channelId else drafts + (channelId to text)
        Local.save("drafts", drafts)
    }

    // Accounts

    /** Signs in, or switches to another account that's already signed in here. */
    fun login(token: String) {
        clear()
        Session.token = token
        Socket.start()
    }

    private fun keepAccounts(list: List<Account>) {
        accounts = list
        Local.save("accounts", list)
    }

    /** Keeps the account in use on the list, with its latest name and picture. */
    private fun rememberAccount() {
        val user = me ?: return
        val now = Account(user.id, user.username, user.displayName, user.avatarUrl, Session.token ?: return)
        keepAccounts(if (accounts.any { it.id == now.id }) accounts.map { if (it.id == now.id) now else it } else accounts + now)
    }

    suspend fun logout() {
        Voice.leave()
        runCatching { Api.raw("POST", "logout") }
        loggedOut()
    }

    /** Carries on as another account if there is one. */
    private fun loggedOut() {
        keepAccounts(accounts.filter { it.token != Session.token })
        accounts.firstOrNull()?.let { return login(it.token) }
        clear()
        Session.token = null
    }

    private fun clear() {
        Socket.stop()
        Voice.leave()
        stopRinging()
        Alerts.clearAll()
        drafts = emptyMap()
        Local.save<Map<String, String>>("drafts", null)
        phase = Phase.LoggedOut
        me = null
        users = emptyMap()
        servers = emptyList()
        dms = emptyList()
        friends = emptyList()
        gifs = emptyList()
        klipyKey = null
        reads = emptyMap()
        voice = emptyList()
        messages.clear()
        pending.clear()
        replyingTo.clear()
        editing = null
        sheet = null
        viewer = null
        banner = null
        closed()
        online = true
    }

    fun changeStatus(status: Presence) {
        myStatus = status
        Local.save("status", status)
        Socket.send(obj("op" to "status", "status" to status.key))
    }

    // Events

    @Serializable
    private data class Event(val t: String, val d: JsonElement? = null)

    @Serializable
    private data class Deleted(val id: Long, val channelId: String)

    @Serializable
    private data class Typing(val channelId: String, val userId: String)

    @Serializable
    private data class PresenceChange(val userId: String, val status: Presence)

    @Serializable
    private data class Removed(val id: String)

    @Serializable
    private data class FriendRemoved(val userId: String)

    @Serializable
    private data class Left(val connId: String, val channelId: String)

    @Serializable
    private data class Kicked(val reason: String)

    @Serializable
    private data class Signal(val from: String, val data: SignalData)

    fun handle(text: String) {
        try {
            dispatch(json.decodeFromString<Event>(text))
        } catch (e: IllegalArgumentException) {
            Log.w("BroApp", "Couldn't read an event", e)
        }
    }

    private inline fun <reified T> Event.body(): T = json.decodeFromJsonElement(d ?: throw IllegalArgumentException("Empty $t"))

    private fun dispatch(event: Event) {
        when (event.t) {
            "ready" -> ready(event.body())
            "auth_failed" -> {
                loggedOut()
                say("You've been logged out", bad = true)
            }
            "message_create" -> created(event.body())
            "message_update" -> {
                val m: Message = event.body()
                patch(m.channelId) { list ->
                    list.copy(items = list.items.map {
                        when {
                            it.id == m.id -> m
                            it.replyTo?.id == m.id -> it.copy(replyTo = it.replyTo.copy(content = m.content.take(200)))
                            else -> it
                        }
                    })
                }
            }
            "message_delete" -> {
                val gone: Deleted = event.body()
                if (replyingTo[gone.channelId]?.id == gone.id) replyingTo.remove(gone.channelId)
                if (editing?.id == gone.id) editing = null
                patch(gone.channelId) { list ->
                    list.copy(items = list.items.filter { it.id != gone.id }.map {
                        if (it.replyTo?.id == gone.id) it.copy(replyTo = null, replyDeleted = true) else it
                    })
                }
            }
            "typing" -> {
                val t: Typing = event.body()
                val until = System.currentTimeMillis() + 6000
                typing[t.channelId] = typing[t.channelId].orEmpty() + (t.userId to until)
                later(6000) { if (typing[t.channelId]?.get(t.userId) == until) stopTyping(t.channelId, t.userId) }
            }
            "presence" -> {
                val p: PresenceChange = event.body()
                presence = if (p.status == Presence.Offline) presence - p.userId else presence + (p.userId to p.status)
            }
            "user_update" -> {
                val user: User = event.body()
                users = users + (user.id to named(user))
                if (user.id == me?.id) me = user
            }
            "server_upsert" -> {
                val server: Server = event.body()
                if (servers.any { it.id == server.id }) {
                    servers = servers.map { if (it.id == server.id) server else it }
                } else {
                    servers = servers + server
                    // Matches the server, which counts everything before you joined as read.
                    reads = server.channels.associate { it.id to ReadState(it.id, it.lastMessageId) } + reads
                }
                leaveMissingChannel()
            }
            "server_remove" -> {
                val gone: Removed = event.body()
                servers = servers.filter { it.id != gone.id }
                if (serverId == gone.id) selectServer(servers.firstOrNull()?.id)
                if (sheet == Sheet.ServerSettings(gone.id)) sheet = null
                leaveMissingChannel()
            }
            "dm_upsert" -> {
                val dm: Channel = event.body()
                dms = if (dms.any { it.id == dm.id }) dms.map { if (it.id == dm.id) dm else it } else listOf(dm) + dms
            }
            "dm_remove" -> {
                val gone = event.body<Removed>().id
                if (Voice.channelId == gone) Voice.leave()
                dms = dms.filter { it.id != gone }
                if (sheet in listOf(Sheet.EditChannel(gone), Sheet.Members(gone), Sheet.AddPeople(gone))) sheet = null
                leaveMissingChannel()
            }
            "emojis" -> emojis = event.body()
            "gifs" -> gifs = event.body()
            "friend_update" -> {
                val friend: Friend = event.body()
                val known = friends.find { it.userId == friend.userId }?.state
                friends = friends.filter { it.userId != friend.userId } + friend
                renamed(friend.userId)
                if (friend.state == FriendState.Incoming && known == null) Alerts.friend(friend.userId, "Sent you a friend request")
                if (friend.state == FriendState.Friend && known == FriendState.Outgoing) Alerts.friend(friend.userId, "Accepted your friend request")
            }
            "friend_remove" -> {
                val gone: FriendRemoved = event.body()
                friends = friends.filter { it.userId != gone.userId }
                renamed(gone.userId)
            }
            "read" -> {
                val read: ReadState = event.body()
                reads = reads + (read.channelId to read)
                if (read.mentionCount == 0) Alerts.clear(read.channelId)
            }
            "voice_state" -> {
                val state: VoiceState = event.body()
                val before = voice.find { it.connId == state.connId }
                val isNew = before == null
                // Answered on another device.
                if (state.userId == me?.id && ringing?.channelId == state.channelId) stopRinging()
                if (before != null && before.screen != state.screen) Voice.screenHeard(state)
                voice = if (isNew) voice + state else voice.map { if (it.connId == state.connId) state else it }
                Voice.peerChanged(state, isNew)
            }
            "voice_leave" -> {
                val left: Left = event.body()
                voice = voice.filter { it.connId != left.connId }
                if (ringing?.channelId == left.channelId && voice.none { it.channelId == left.channelId }) stopRinging()
                Voice.peerLeft(left.connId)
            }
            "voice_kicked" -> {
                val why: Kicked = event.body()
                Voice.leave(tellServer = false)
                say(why.reason)
            }
            "call_ring" -> {
                val ring: RingEvent = event.body()
                startRinging(ring.channelId, ring.fromUserId)
            }
            "signal" -> {
                val signal: Signal = event.body()
                Voice.signal(signal.from, signal.data)
            }
        }
    }

    @Serializable
    private data class RingEvent(val channelId: String, val fromUserId: String)

    private fun stopTyping(channelId: String, userId: String) {
        typing[channelId]?.let { typing[channelId] = it - userId }
    }

    private fun leaveMissingChannel() {
        if (channelId != null && channel(channelId) == null) closed()
    }

    /** Someone as you see them, with your nickname for them if you've picked one. */
    private fun named(user: User): User {
        val real = user.realName ?: user.displayName
        val nickname = friends.find { it.userId == user.id }?.nickname
        return if (nickname.isNullOrEmpty()) user.copy(displayName = real, realName = null) else user.copy(displayName = nickname, realName = real)
    }

    private fun renamed(userId: String) {
        users[userId]?.let { users = users + (userId to named(it)) }
    }

    private fun ready(d: Ready) {
        connId = d.connId
        me = d.me
        friends = d.friends
        emojis = d.emojis
        gifs = d.gifs
        klipyKey = d.klipyKey
        users = d.users.associate { it.id to named(it) }
        servers = d.servers
        dms = d.dms
        reads = d.reads.associateBy { it.channelId }
        presence = d.presence
        voice = d.voice
        fileTicket = d.fileTicket
        email = d.email
        emailEnabled = d.emailEnabled
        typing.clear()
        // Anything cached may be out of date after a reconnect. Keep what's on
        // screen until its replacement arrives, so it doesn't flash.
        messages.keys.toList().forEach { if (it != channelId || messages[it]?.hasAfter == true) messages.remove(it) }
        online = true
        phase = Phase.Ready
        rememberAccount()
        if (serverId != null && server(serverId) == null) selectServer(servers.firstOrNull()?.id)
        if (serverId == null && dms.isEmpty() && friends.isEmpty()) selectServer(servers.firstOrNull()?.id)
        leaveMissingChannel()
        channelId?.let { id ->
            if (messages[id] != null) scope.launch {
                runCatching { loadLatest(id) }
                markRead(id)
            }
        }
        Voice.reconnected()
        ringing?.let { ring -> if (voice.none { it.channelId == ring.channelId }) stopRinging() }
        Push.register()
        Alerts.askOnce()
        MainActivity.openWaiting()
    }

    private fun created(m: Message) {
        val mine = m.authorId == me?.id
        if (mine && m.nonce != null) dropPending(m.channelId, m.nonce)
        fun bump(c: Channel) = if (c.id == m.channelId) c.copy(lastMessageId = maxOf(c.lastMessageId, m.id)) else c
        servers = servers.map { s -> if (s.channels.any { it.id == m.channelId }) s.copy(channels = s.channels.map(::bump)) else s }
        if (dms.any { it.id == m.channelId }) dms = dms.map(::bump).sortedByDescending { it.lastMessageId }
        add(m)
        stopTyping(m.channelId, m.authorId)
        if (mine) {
            reads = reads + (m.channelId to ReadState(m.channelId, m.id))
            return
        }
        if (channel(m.channelId)?.type == ChannelType.Dm || me?.id in m.mentions) {
            val old = reads[m.channelId]
            reads = reads + (m.channelId to ReadState(m.channelId, old?.lastReadId ?: 0, (old?.mentionCount ?: 0) + 1))
        }
        Alerts.incoming(m)
        if (isWatching(m.channelId)) markRead(m.channelId)
    }

    private fun startRinging(channelId: String, from: String) {
        val ch = channel(channelId) ?: return
        if (from !in members(ch) || myStatus == Presence.Dnd) return
        val ring = Ringing(channelId, from, name(from))
        keepRinging(ring)
        Sounds.startRinging()
        Alerts.ring(ring)
    }

    private fun keepRinging(ring: Ringing) {
        ringing = ring
        later(Alerts.RING_MS) { if (ringing === ring) stopRinging() }
    }

    /** A call that arrived while the app was closed. The notification rings, and connecting tells us when it's over. */
    fun pushRinging(channelId: String, name: String): Ringing {
        val ring = Ringing(channelId, null, name)
        keepRinging(ring)
        Socket.wake()
        return ring
    }

    /** Answers, unless they've already hung up. */
    fun joinRung(channelId: String) {
        if (voice.any { it.channelId == channelId }) Voice.join(channelId) else say("They've already hung up.")
    }

    /** The last call that rang, because its push can arrive after it was declined. */
    private var lastRing: Pair<String, Long>? = null

    fun justRang(channelId: String) = lastRing?.let { it.first == channelId && SystemClock.elapsedRealtime() - it.second < 6000 } == true

    fun stopRinging() {
        ringing?.let { lastRing = it.channelId to SystemClock.elapsedRealtime() }
        ringing = null
        Sounds.stopRinging()
        Alerts.stopRing()
    }

    // Messages

    private fun patch(channelId: String, change: (MessageList) -> MessageList) {
        messages[channelId]?.let { messages[channelId] = change(it) }
    }

    private fun add(m: Message) = patch(m.channelId) { list ->
        // While reading old history, new messages wait until you scroll down.
        if (list.hasAfter || list.items.any { it.id == m.id }) list else list.copy(items = list.items + m)
    }

    fun markRead(channelId: String) {
        val ch = channel(channelId) ?: return
        if (!online || messages[channelId]?.hasAfter == true || !isUnread(ch)) return
        reads = reads + (channelId to ReadState(channelId, ch.lastMessageId))
        scope.launch { runCatching { Api.raw("POST", "channels/$channelId/read", obj("messageId" to ch.lastMessageId)) } }
    }

    private suspend fun page(channelId: String, query: String): MessageList? {
        val key = "$channelId?$query"
        if (!loading.add(key)) return null
        try {
            val got: MessagePage = Api.get("channels/$channelId/messages?$query")
            return MessageList(got.messages, got.hasBefore, got.hasAfter)
        } finally {
            loading.remove(key)
        }
    }

    suspend fun loadLatest(channelId: String) {
        page(channelId, "")?.let { messages[channelId] = it }
    }

    suspend fun loadAround(channelId: String, id: Long) {
        page(channelId, "around=$id")?.let { messages[channelId] = it }
    }

    suspend fun loadOlder(channelId: String) {
        val first = messages[channelId]?.items?.firstOrNull() ?: return
        val new = page(channelId, "before=${first.id}") ?: return
        // The list may have been reloaded while this was in flight.
        patch(channelId) { if (it.items.firstOrNull()?.id == first.id) it.copy(items = new.items + it.items, hasBefore = new.hasBefore) else it }
    }

    suspend fun loadNewer(channelId: String) {
        val last = messages[channelId]?.items?.lastOrNull() ?: return
        val new = page(channelId, "after=${last.id}") ?: return
        patch(channelId) { if (it.items.lastOrNull()?.id == last.id) it.copy(items = it.items + new.items, hasAfter = new.hasAfter) else it }
    }

    fun dropPending(channelId: String, nonce: String) {
        pending[channelId]?.let { pending[channelId] = it.filter { p -> p.nonce != nonce } }
    }

    private fun setPendingError(channelId: String, nonce: String, error: String?) {
        pending[channelId]?.let { pending[channelId] = it.map { p -> if (p.nonce == nonce) p.copy(error = error) else p } }
    }

    fun sendMessage(channelId: String, content: String, attachments: List<Attachment>, replyTo: Long?) {
        if (messages[channelId]?.hasAfter == true) scope.launch { runCatching { loadLatest(channelId) } }
        val nonce = UUID.randomUUID().toString()
        pending[channelId] = pending[channelId].orEmpty() + Pending(nonce, content, attachments, replyTo)
        deliver(channelId, nonce)
    }

    fun deliver(channelId: String, nonce: String) {
        val p = pending[channelId]?.find { it.nonce == nonce } ?: return
        setPendingError(channelId, nonce, null)
        scope.launch {
            try {
                val sent: Message = Api.call(
                    "POST", "channels/$channelId/messages",
                    obj("content" to p.content, "attachments" to p.attachments.map { it.id }, "replyTo" to p.replyTo, "nonce" to nonce),
                )
                // Usually the socket got here first; this covers it being down.
                dropPending(channelId, nonce)
                add(sent)
            } catch (e: Exception) {
                setPendingError(channelId, nonce, errorText(e.unlessCancelled()))
            }
        }
    }

    fun react(m: Message, emoji: String) {
        val on = me?.id in m.reactions.find { it.emoji == emoji }?.userIds.orEmpty()
        attempt { Api.raw(if (on) "DELETE" else "PUT", "channels/${m.channelId}/messages/${m.id}/reactions/${escaped(emoji)}") }
    }

    suspend fun openDm(userIds: Collection<String>) {
        val ch: Channel = Api.call("POST", "dms", obj("userIds" to userIds))
        // The socket event normally lands first, but don't rely on it.
        if (channel(ch.id) == null) dms = listOf(ch) + dms
        open(ch.id)
    }

    suspend fun addFriend(userId: String) {
        Api.raw("POST", "friends", obj("userId" to userId))
    }

    suspend fun nameFriend(userId: String, nickname: String) {
        Api.raw("PATCH", "friends/$userId", obj("nickname" to nickname))
    }

    /** To a channel, or to a person you may not have a conversation with yet. */
    suspend fun forward(m: Message, channelId: String?, userId: String?) {
        val to = channelId ?: Api.call<Channel>("POST", "dms", obj("userIds" to listOf(userId))).id
        Api.raw("POST", "channels/$to/messages", obj("forward" to obj("channelId" to m.channelId, "messageId" to m.id)))
    }

    suspend fun removeFriend(userId: String) {
        Api.raw("DELETE", "friends/$userId")
    }
}

/** The new server or channel arrives over the socket a moment after the reply. */
suspend fun waitFor(ready: () -> Boolean) {
    repeat(50) { if (!ready()) delay(100) }
}
