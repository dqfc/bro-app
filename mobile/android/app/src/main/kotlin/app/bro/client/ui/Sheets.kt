package app.bro.client.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.bro.client.Api
import app.bro.client.Attachment
import app.bro.client.Channel
import app.bro.client.ChannelType
import app.bro.client.Favorites
import app.bro.client.Files
import app.bro.client.FriendState
import app.bro.client.Invite
import app.bro.client.Local
import app.bro.client.Markdown
import app.bro.client.Message
import app.bro.client.Note
import app.bro.client.PickedFile
import app.bro.client.Role
import app.bro.client.Server
import app.bro.client.Session
import app.bro.client.Sheet
import app.bro.client.Store
import app.bro.client.User
import app.bro.client.Voice
import app.bro.client.attempt
import app.bro.client.errorText
import app.bro.client.escaped
import app.bro.client.obj
import app.bro.client.scope
import app.bro.client.unlessCancelled
import app.bro.client.waitFor
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Composable
fun SheetContent(sheet: Sheet, close: () -> Unit) {
    when (sheet) {
        Sheet.AddServer -> Panel("Add a server", close) { AddServer() }
        is Sheet.ServerSettings -> Store.server(sheet.id)?.let { ServerSettings(it, close) }
        is Sheet.CreateChannel -> Panel("Create a channel", close) { CreateChannel(sheet.serverId, sheet.type) }
        is Sheet.EditChannel -> Store.channel(sheet.id)?.let { if (it.type == ChannelType.Dm) Panel("Edit group", close) { EditGroup(it) } else Panel("Edit channel", close) { EditChannel(it) } }
        is Sheet.Invite -> Store.server(sheet.serverId)?.let { Panel("Invite people", close) { InviteForm(it) } }
        is Sheet.Join -> Panel("Server invite", close) { JoinServer(sheet.code) }
        Sheet.Settings -> SettingsScreen(close)
        Sheet.Accounts -> Panel("Switch account", close) { Accounts() }
        Sheet.AddAccount -> Panel("Add an account", { Store.sheet = Sheet.Accounts }, back = true) { AddAccount() }
        is Sheet.Profile -> Store.users[sheet.id]?.let { Panel("Profile", close) { Profile(it) } }
        Sheet.NewDm -> NewDm(close)
        is Sheet.AddPeople -> Store.channel(sheet.id)?.let { NewDm(close, it) }
        is Sheet.Options -> Panel("Message", close) { Options(sheet.message) }
        is Sheet.React -> EmojiPicker("Add reaction", close) { Store.react(sheet.message, it) }
        is Sheet.Emoji -> EmojiPicker("Emoji", close) { Store.pickedEmoji = it }
        is Sheet.Gifs -> GifPicker(sheet.channelId, close)
        is Sheet.File -> Panel(sheet.attachment.name, close) { FileOptions(sheet.attachment, sheet.message) }
        is Sheet.Forward -> ForwardSheet(sheet.message, close)
        is Sheet.Pins -> Pins(sheet.channelId, close)
        is Sheet.Search -> SearchScreen(sheet.channelId, close)
        is Sheet.Members -> Panel("People", close) { Members(sheet.id) }
    }
}

/** A title, a close button, and something that scrolls. */
@Composable
fun Panel(title: String, close: () -> Unit, back: Boolean = false, content: @Composable ColumnScope.() -> Unit) = Column {
    TopBar(title, close, close = !back)
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp).padding(bottom = 12.dp), Arrangement.spacedBy(16.dp), content = content)
}

@Composable
private fun AddServer() {
    var name by remember { mutableStateOf("") }
    var invite by remember { mutableStateOf("") }
    val create = rememberAction()
    val join = rememberAction()
    Section("Create your own") {
        Field(name, { name = it }, "Server name")
        ErrorText(create.error)
        BigButton("Create", busy = create.busy, enabled = name.isNotBlank()) {
            create.run { showServer(Api.call<Made>("POST", "servers", obj("name" to name)).id) }
        }
    }
    Section("Join with an invite") {
        Field(invite, { invite = it }, "Invite link or code", plain = true)
        ErrorText(join.error)
        BigButton("Join", busy = join.busy, enabled = invite.isNotBlank()) {
            join.run { joinInvite(inviteCode(invite)) }
        }
    }
}

@Serializable
private data class Made(val id: String)

@Composable
private fun CreateChannel(serverId: String, start: ChannelType) {
    var type by remember { mutableStateOf(start) }
    var name by remember { mutableStateOf("") }
    val action = rememberAction()
    Tabs(listOf(ChannelType.Text to "Text", ChannelType.Voice to "Voice"), type) { type = it }
    Field(name, { name = it }, "Name", hint = if (type == ChannelType.Text) "Such as movie-night" else "Such as Game room")
    ErrorText(action.error)
    BigButton("Create channel", busy = action.busy, enabled = name.isNotBlank()) {
        action.run {
            val made: Made = Api.call("POST", "servers/$serverId/channels", obj("name" to name, "type" to type.key))
            Store.sheet = null
            if (type == ChannelType.Text) {
                waitFor { Store.channel(made.id) != null }
                Store.open(made.id)
            }
        }
    }
}

@Composable
private fun EditGroup(channel: Channel) {
    var name by remember { mutableStateOf(channel.name) }
    val action = rememberAction()
    ImageField("channels/${channel.id}", "iconFileId", channel.iconUrl != null) { DmPicture(channel, 76.dp) }
    Field(name, { name = it }, "Group name", hint = Store.title(channel.copy(name = "")))
    Soft("Leave it empty to use everyone's names.", size = 13)
    ErrorText(action.error)
    BigButton("Save", busy = action.busy, enabled = name != channel.name) {
        action.run {
            Api.raw("PATCH", "channels/${channel.id}", obj("name" to name))
            Store.sheet = null
        }
    }
    Section("People") {
        Column {
            for (user in Store.others(channel).mapNotNull { Store.users[it] }) PersonRow(user, null) {
                SmallButton("Remove") {
                    Store.ask("Remove ${user.displayName}?", "They won't see this group any more. Anyone in it can add them back.", "Remove") {
                        Api.raw("DELETE", "channels/${channel.id}/members/${user.id}")
                    }
                }
            }
            Line(Ico.AddPerson, "Add people") { Store.sheet = Sheet.AddPeople(channel.id) }
            Line(Ico.Leave, "Leave group", danger = true) {
                Store.ask("Leave this group?", "You won't see it any more unless someone adds you back.", "Leave group") {
                    Api.raw("DELETE", "channels/${channel.id}/members/${Store.me?.id}")
                }
            }
        }
    }
}

@Composable
private fun EditChannel(channel: Channel) {
    var name by remember { mutableStateOf(channel.name) }
    var topic by remember { mutableStateOf(channel.topic) }
    val action = rememberAction()
    val text = channel.type == ChannelType.Text
    Field(name, { name = it }, "Name")
    if (text) Field(topic, { topic = it }, "Topic", hint = "What this channel is for", lines = 4)
    ErrorText(action.error)
    BigButton("Save", busy = action.busy, enabled = name.isNotBlank()) {
        action.run {
            Api.raw("PATCH", "channels/${channel.id}", if (text) obj("name" to name, "topic" to topic) else obj("name" to name))
            Store.sheet = null
        }
    }
    Line(Ico.Trash, "Delete channel", danger = true) {
        val what = if (text) "Every message and file in it will be gone for good." else "Anyone in it will be disconnected."
        Store.ask("Delete ${channel.name}?", what, "Delete channel") {
            Api.raw("DELETE", "channels/${channel.id}")
            Store.sheet = null
        }
    }
}

fun inviteLink(code: String) = "${Session.server}/app/#/invite/$code"

/** Something long to copy, such as a link or token. */
@Composable
fun CopyBox(text: String) = SelectionContainer {
    Text(text, Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(C.field).padding(12.dp), style = Mono)
}

@Composable
fun InviteForm(server: Server, made: () -> Unit = {}) {
    var days by remember { mutableStateOf(7) }
    var uses by remember { mutableStateOf(10) }
    var invite by remember { mutableStateOf<Invite?>(null) }
    val action = rememberAction()
    val done = invite
    if (done != null) {
        val link = inviteLink(done.code)
        Section(note = "Anyone with this link can make an account and join.") {
            CopyBox(link)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                SmallButton("Copy link", strong = true) { copy(link, "Invite link copied") }
                SmallButton("Share link") { share(link) }
            }
        }
        return
    }
    Section {
        Choice("Expires", listOf(1 to "In a day", 7 to "In a week", 30 to "In a month", 0 to "Never"), days) { days = it }
        Choice("Can be used", listOf(1 to "Once", 10 to "10 times", 0 to "Any number of times"), uses) { uses = it }
        ErrorText(action.error)
        BigButton("Create invite link", busy = action.busy) {
            action.run {
                invite = Api.call("POST", "servers/${server.id}/invites", obj("days" to days.takeIf { it > 0 }, "maxUses" to uses.takeIf { it > 0 }))
                made()
            }
        }
    }
}

/** The banner, with the picture over its edge and the status in a thought bubble beside it. */
@Composable
private fun ProfileTop(user: User) = BoxWithConstraints(Modifier.fillMaxWidth()) {
    val height = if (user.bannerUrl != null) maxWidth / 3 else 76.dp
    val shape = RoundedCornerShape(12.dp)
    if (user.bannerUrl != null) RemoteImage(Store.media(user.bannerUrl), null, Modifier.fillMaxWidth().height(height).clip(shape).background(C.field)) {}
    else Box(Modifier.fillMaxWidth().height(height).clip(shape).background(C.go.copy(alpha = 0.2f)))
    Row(Modifier.padding(start = 10.dp, top = height - 46.dp), Arrangement.spacedBy(14.dp), Alignment.Bottom) {
        Box(Modifier.background(C.page, RoundedCornerShape(35.dp)).padding(5.dp)) { Avatar(user, 86.dp, presence = true) }
        if (user.statusText.isNotEmpty()) Box(Modifier.padding(bottom = 10.dp)) {
            Box(Modifier.offset(14.dp, (-8).dp).size(20.dp).clip(CircleShape).background(C.field))
            Box(Modifier.offset(1.dp, (-17).dp).size(9.dp).clip(CircleShape).background(C.field))
            EmojiText(user.statusText, Modifier.clip(RoundedCornerShape(19.dp)).background(C.field).padding(15.dp, 9.dp))
        }
    }
}

@Composable
private fun Nickname(user: User) {
    val current = if (user.realName == null) "" else user.displayName
    var nickname by remember(current) { mutableStateOf(current) }
    val action = rememberAction()
    Section("Nickname") {
        Field(nickname, { nickname = it }, "Nickname", hint = "Only you see this. Leave it empty to use their own name.")
        ErrorText(action.error)
        if (nickname.trim() != current) SmallButton("Save nickname", strong = true, enabled = !action.busy) { action.run { Store.nameFriend(user.id, nickname.trim()) } }
    }
}

/** Something only you can see about someone. */
@Composable
private fun NoteSection(userId: String) {
    var saved by remember(userId) { mutableStateOf<String?>(null) }
    var note by remember(userId) { mutableStateOf("") }
    val action = rememberAction()
    fun show(got: Note) {
        saved = got.note
        note = got.note
    }
    LaunchedEffect(userId) { action.run { show(Api.get("notes/$userId")) } }
    Section("Note") {
        Field(note, { if (saved != null) note = it.take(1000) }, "Note", hint = "Only you see this.", lines = 6)
        ErrorText(action.error)
        if (saved != null && note.trim() != saved) SmallButton("Save note", strong = true, enabled = !action.busy) {
            action.run { show(Api.call("PUT", "notes/$userId", obj("note" to note.trim()))) }
        }
    }
}

@Composable
private fun Profile(user: User) {
    val action = rememberAction()
    val mine = user.id == Store.me?.id
    val shared = Store.servers.filter { s -> s.members.any { it.userId == user.id } }
    val friend = Store.friends.find { it.userId == user.id }?.state
    ProfileTop(user)
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
            Bold(user.displayName, Modifier.weight(1f, fill = false), 21)
            if (user.isBot) Tag("Bot")
        }
        Soft(listOfNotNull(user.realName, user.username, user.pronouns).filter { it.isNotEmpty() }.joinToString(" • "), size = 15)
        Soft(if (user.disabled) "Account turned off" else Store.status(user.id).label, size = 13)
    }
    var tab by remember(user.id) { mutableStateOf(ProfileTab.About) }
    var mutual by remember(user.id) { mutableStateOf<List<String>?>(null) }
    val loading = rememberAction()
    LaunchedEffect(user.id) {
        if (!mine && !user.isBot) loading.run { mutual = Api.call("GET", "friends/${user.id}/mutual") }
    }
    val friends = mutual?.mapNotNull { Store.users[it] }
    if (!mine && (!friends.isNullOrEmpty() || shared.isNotEmpty())) MutualLine(friends.orEmpty(), shared.size) { tab = it }
    ProfileButtons(user, mine, friend, action)
    ErrorText(action.error)
    if (!mine) Box(Modifier.fillMaxWidth()) {
        Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(1.dp).background(C.line))
        Row(Modifier.fillMaxWidth().selectableGroup()) {
            for (t in ProfileTab.entries) if (t != ProfileTab.Friends || !user.isBot) Box(
                Modifier.weight(1f).height(46.dp).clip(RoundedCornerShape(topStart = 8.dp, topEnd = 8.dp))
                    .selectable(t == tab, role = androidx.compose.ui.semantics.Role.Tab) { tab = t },
                Alignment.Center,
            ) {
                Text(t.name, color = if (t == tab) C.accentText else C.soft, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                if (t == tab) Box(Modifier.align(Alignment.BottomCenter).padding(horizontal = 10.dp).fillMaxWidth().height(3.dp).clip(CircleShape).background(C.accentText))
            }
        }
    }
    if (tab == ProfileTab.About) About(user, mine, friend) else Mutual(user, tab, friends, loading.error)
    ProfileActions(user, friend, shared, action)
}

/** Who and what you share, which opens the matching tab. */
@Composable
private fun MutualLine(friends: List<User>, servers: Int, open: (ProfileTab) -> Unit) = FlowRow(
    Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp),
) {
    if (friends.isNotEmpty()) Row(
        Modifier.align(Alignment.CenterVertically).clip(RoundedCornerShape(8.dp)).clickable { open(ProfileTab.Friends) }.padding(vertical = 4.dp),
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy((-8).dp)) {
            for (f in friends.take(3)) Avatar(f, 24.dp, Modifier.background(C.page, RoundedCornerShape(9.dp)).padding(2.dp))
        }
        Text("${friends.size} Mutual Friend${if (friends.size == 1) "" else "s"}", fontSize = 15.sp)
    }
    if (friends.isNotEmpty() && servers > 0) Text("•", Modifier.align(Alignment.CenterVertically), fontSize = 15.sp)
    if (servers > 0) Text(
        "$servers Mutual Server${if (servers == 1) "" else "s"}",
        Modifier.align(Alignment.CenterVertically).clip(RoundedCornerShape(8.dp)).clickable { open(ProfileTab.Servers) }.padding(vertical = 4.dp), fontSize = 15.sp,
    )
}

@Composable
private fun ProfileButtons(user: User, mine: Boolean, friend: FriendState?, action: Action) {
    if (mine) return Row { WideButton(Ico.Edit, "Edit profile", action) { Store.sheet = Sheet.Settings } }
    if (user.disabled) return
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            WideButton(Ico.Chat, "Message", action) { action.run { Store.openDm(listOf(user.id)) } }
            WideButton(Ico.Phone, "Call", action) {
                action.run {
                    Store.openDm(listOf(user.id))
                    Store.channelId?.let { Voice.join(it) }
                }
            }
        }
        if (!user.isBot && friend != FriendState.Friend) Row {
            val waiting = friend == FriendState.Outgoing
            val label = if (waiting) "Cancel request" else if (friend == FriendState.Incoming) "Accept request" else "Add friend"
            WideButton(if (waiting) Ico.RemovePerson else Ico.AddPerson, label, action, strong = !waiting) {
                action.run { if (waiting) Store.removeFriend(user.id) else Store.addFriend(user.id) }
            }
        }
    }
}

@Composable
private fun RowScope.WideButton(icon: ImageVector, text: String, action: Action, strong: Boolean = false, run: () -> Unit) = Row(
    Modifier.weight(1f).height(48.dp).clip(RoundedCornerShape(12.dp)).background(if (strong) C.go else C.field)
        .clickable(enabled = !action.busy, role = androidx.compose.ui.semantics.Role.Button, onClick = run).padding(horizontal = 10.dp),
    Arrangement.spacedBy(9.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
) {
    val ink = if (strong) C.goInk else C.ink
    Icon(icon, null, Modifier.size(20.dp), tint = ink)
    Text(text, color = ink, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

private enum class ProfileTab { About, Friends, Servers, Groups }

/** What you have in common with someone, one kind at a time. */
@Composable
private fun Mutual(user: User, tab: ProfileTab, friends: List<User>?, error: String?) {
    Section("Mutual ${tab.name.lowercase()}") {
        val count = when (tab) {
            ProfileTab.Friends -> {
                friends?.forEach { person -> PersonRow(person, "@${person.username}", click = { Store.sheet = Sheet.Profile(person.id) }) }
                ErrorText(error)
                friends?.size
            }
            ProfileTab.Servers -> {
                val servers = Store.servers.filter { s -> s.members.any { it.userId == user.id } }
                for (s in servers) PlaceRow(s.id, s.name, s.iconUrl, "${s.members.size} members") { scope.launch { showServer(s.id) } }
                servers.size
            }
            else -> {
                val groups = Store.dms.filter { it.isGroup && user.id in it.memberIds.orEmpty() }
                for (g in groups) PlaceRow(g.id, Store.title(g), g.iconUrl, "${g.memberIds.orEmpty().size} people") { Store.open(g.id) }
                groups.size
            }
        }
        if (count == 0) Soft("No mutual ${tab.name.lowercase()}") else if (count == null && error == null) Soft("Loading")
    }
}

@Composable
private fun PlaceRow(id: String, name: String, url: String?, note: String, click: () -> Unit) = Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(onClick = click).padding(6.dp),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Picture(id, name, url, 40.dp)
    Column(Modifier.weight(1f)) {
        Text(name, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Soft(note, size = 13, lines = 1)
    }
}

@Composable
private fun About(user: User, mine: Boolean, friend: FriendState?) {
    if (user.bio.isNotEmpty()) Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Bold("Bio", size = 15)
        EmojiText(user.bio)
    }
    user.botOwnerId?.let { Soft("Made by ${Store.name(it)}") }
    if (user.commands.isNotEmpty()) Section("Commands") {
        for (c in user.commands) Column {
            Text("/${c.name} ${c.usage}", style = Mono)
            if (c.description.isNotEmpty()) Soft(c.description, size = 13)
        }
    }
    if (friend == FriendState.Friend) Nickname(user)
    if (!mine) NoteSection(user.id)
    if (!mine && !user.isBot) Section("Call volume") {
        Slider(
            Store.prefs.volumes[user.id] ?: 1f,
            {
                Store.prefs = Store.prefs.copy(volumes = Store.prefs.volumes + (user.id to it))
                Voice.applyOutput()
            },
            colors = SliderDefaults.colors(thumbColor = C.go, activeTrackColor = C.go, inactiveTrackColor = C.field),
        )
    }
}

/** Things you rarely need, below everything else. */
@Composable
private fun ProfileActions(user: User, friend: FriendState?, shared: List<Server>, action: Action) {
    val addTo = if (user.isBot && user.botOwnerId == Store.me?.id) Store.servers.filter { Store.canManage(it.id) && it !in shared } else emptyList()
    val remove = friend == FriendState.Friend || (friend != null && user.disabled)
    if (!remove && addTo.isEmpty()) return
    Column {
        if (remove) Line(Ico.RemovePerson, if (friend == FriendState.Friend) "Remove friend" else "Remove request") { action.run { Store.removeFriend(user.id) } }
        for (s in addTo) Line(Ico.Plus, "Add to ${s.name}") { action.run { Api.raw("POST", "servers/${s.id}/bots", obj("botId" to user.id)) } }
    }
}

/** Starts a conversation, or adds people to a group. */
@Composable
private fun NewDm(close: () -> Unit, group: Channel? = null) {
    val picked = remember { mutableStateListOf<String>() }
    var query by remember { mutableStateOf("") }
    val action = rememberAction()
    val people = with(Store) { users.values.filter { it.id != me?.id && !it.disabled && it.id !in group?.memberIds.orEmpty() }.byName() }
        .filter { query.isBlank() || it.displayName.contains(query.trim(), true) || it.username.contains(query.trim(), true) }
    Column(Modifier.fillMaxSize()) {
        TopBar(if (group == null) "New message" else "Add people", close, close = true) {
            SmallButton(if (group != null) "Add" else if (picked.size > 1) "Start group" else "Message", strong = true, enabled = picked.isNotEmpty() && !action.busy) {
                action.run {
                    if (group == null) Store.openDm(picked.toList())
                    else {
                        Api.raw("POST", "channels/${group.id}/members", obj("userIds" to picked.toList()))
                        Store.sheet = null
                    }
                }
            }
        }
        Column(Modifier.padding(14.dp, 10.dp), Arrangement.spacedBy(8.dp)) {
            Field(query, { query = it }, "Find people", plain = true)
            if (group != null && people.isNotEmpty()) Soft("They'll be able to read earlier messages.", size = 13)
            ErrorText(action.error)
        }
        LazyColumn(Modifier.weight(1f).padding(horizontal = 8.dp)) {
            if (people.isEmpty()) item {
                Soft(if (query.isBlank()) (if (group == null) "Nobody else has joined yet. Invite someone to your server first." else "Everyone's already here.") else "Nobody matches \"$query\".", Modifier.padding(8.dp), 15)
            }
            items(people, { it.id }) { user ->
                val on = user.id in picked
                PersonRow(user, "@${user.username}", click = { if (on) picked -= user.id else picked += user.id }) {
                    Box(Modifier.size(26.dp).clip(CircleShape).background(if (on) C.go else C.field), Alignment.Center) {
                        if (on) Icon(Ico.Check, "Chosen", Modifier.size(17.dp), tint = C.goInk)
                    }
                }
            }
        }
    }
}

// Messages

@Composable
private fun Options(m: Message) {
    val mine = m.authorId == Store.me?.id
    val serverId = Store.channel(m.channelId)?.serverId
    val manage = Store.canManage(serverId)
    val path = "channels/${m.channelId}/messages/${m.id}"
    fun then(run: () -> Unit) {
        Store.sheet = null
        run()
    }
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
        for (emoji in remember { Emoji.recent.take(5) }) {
            Box(Modifier.size(48.dp).clip(CircleShape).background(C.field).clickable {
                Emoji.used(emoji)
                then { Store.react(m, emoji) }
            }, Alignment.Center) { EmojiView(emoji, 24) }
        }
        IconButton(Ico.Smile, "More reactions", back = C.field, size = 48.dp) { Store.sheet = Sheet.React(m) }
    }
    Column {
        Line(Ico.Reply, "Reply") {
            then {
                Store.editing = null
                Store.replyingTo[m.channelId] = m
            }
        }
        if (m.system == null && (manage || serverId == null)) {
            Line(if (m.pinned) Ico.Unpin else Ico.Pin, if (m.pinned) "Unpin message" else "Pin message") { then { attempt { Api.raw(if (m.pinned) "DELETE" else "PUT", "$path/pin") } } }
        }
        val links = remember(m.content) { Markdown.links(m.content).take(3) }
        for (link in links) Line(Ico.Link, "Copy link", if (links.size > 1) link else null) { then { copy(link, "Link copied") } }
        if (m.content.isNotEmpty()) Line(Ico.Copy, "Copy text") { then { copy(m.content, "Message copied") } }
        if (m.system == null) Line(Ico.Forward, "Forward") { Store.sheet = Sheet.Forward(m) }
        if (mine && m.system == null && m.forwarded == null) Line(Ico.Edit, "Edit") { then { Store.editing = m } }
        Line(Ico.Id, "Copy ID") { then { copy("${m.id}", "Message ID copied") } }
        if (mine || manage) Line(Ico.Trash, "Delete", danger = true) {
            val hosted = m.attachments.any { !it.url.startsWith("/api/") }
            Store.ask(
                "Delete this message?",
                if (hosted) "It'll be gone for everyone here. The image itself may stay on the image host for anyone who has its link." else "It'll be gone for everyone.",
                "Delete message",
            ) {
                Api.raw("DELETE", path)
                Store.sheet = null
            }
        }
    }
}

/** What you get from holding a picture or file. */
@Composable
private fun FileOptions(a: Attachment, m: Message) = Column {
    val kind = if (a.isImage) "image" else if (a.isVideo) "video" else "file"
    Line(Ico.Link, "Copy $kind link") {
        Store.sheet = null
        copy(a.link ?: Store.link(a.url), "Link copied")
    }
    Favorites.from(a)?.let { gif ->
        val on = Favorites.has(gif)
        Line(if (on) Ico.StarOn else Ico.Star, if (on) "Remove from favorites" else "Add to favorites") {
            Store.sheet = null
            Favorites.set(gif, !on)
        }
    }
    if (!a.isPlayer) Line(Ico.Download, "Download") {
        Store.sheet = null
        Files.download(a)
    }
    Line(Ico.More, "Message options") { Store.sheet = Sheet.Options(m) }
}

@Composable
private fun EmojiPicker(title: String, close: () -> Unit, picked: (String) -> Unit) {
    var query by remember { mutableStateOf("") }
    var tone by remember { mutableStateOf(Local.load("tone", "")) }
    val recent = remember { Emoji.recent }
    fun pick(emoji: String) {
        Emoji.used(emoji)
        picked(emoji)
        Store.sheet = null
    }
    Column {
        TopBar(title, close, close = true)
        Field(query, { query = it }, "Search emoji", Modifier.padding(14.dp, 10.dp), plain = true)
        if (query.isBlank()) Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp), Arrangement.spacedBy(4.dp)) {
            for (each in Emoji.tones) Box(
                Modifier.weight(1f).height(42.dp).clip(RoundedCornerShape(10.dp)).background(if (each == tone) C.field else Color.Transparent)
                    .selectable(each == tone, role = androidx.compose.ui.semantics.Role.RadioButton) {
                        tone = each
                        Local.save("tone", each)
                    }
                    .semantics { contentDescription = if (each.isEmpty()) "No skin tone" else "Skin tone $each" },
                Alignment.Center,
            ) { EmojiView(Emoji.inTone("👋", each), 22) }
        }
        val groups = if (query.isBlank()) listOf("Recent" to recent) +
            Store.serversHereFirst.filter { it.emojis.isNotEmpty() }.map { s -> s.name to s.emojis.map { ":${it.name}:" } } +
            listOf("Other servers" to Store.otherEmojis.map { ":${it.name}:" }).filter { it.second.isNotEmpty() } + remember(tone) { Emoji.grids(tone) } else listOf("" to Emoji.search(query))
        LazyVerticalGrid(GridCells.Adaptive(48.dp), Modifier.height(400.dp).padding(horizontal = 10.dp)) {
            for ((name, list) in groups) {
                if (name.isNotEmpty()) item(span = { GridItemSpan(maxLineSpan) }) { Bold(name, Modifier.padding(6.dp, 10.dp), 13, C.soft) }
                items(list.size) { i ->
                    Box(Modifier.size(48.dp).clip(RoundedCornerShape(10.dp)).clickable { pick(list[i]) }, Alignment.Center) { EmojiView(list[i], 27) }
                }
            }
        }
    }
}

@Composable
private fun FoundRow(m: Message) {
    val channel = Store.channel(m.channelId)
    val text = Markdown.plain(m.content).ifEmpty { m.attachments.firstOrNull()?.name ?: m.embeds.firstOrNull()?.title ?: "" }
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable { Store.open(m.channelId, jumpTo = m.id) }.padding(8.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        AuthorPicture(m, 38)
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                AuthorName(m, Modifier.weight(1f))
                Soft(DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(m.createdAt)), size = 12)
            }
            Text(text, maxLines = 3, overflow = TextOverflow.Ellipsis, fontSize = 15.sp)
            if (channel != null) Soft(if (channel.type == ChannelType.Dm) Store.title(channel) else "#${channel.name}", size = 12)
        }
    }
}

@Composable
private fun Pins(channelId: String, close: () -> Unit) {
    var found by remember { mutableStateOf<List<Message>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        try {
            found = Api.get("channels/$channelId/pins")
        } catch (e: Exception) {
            error = errorText(e.unlessCancelled())
        }
    }
    Column(Modifier.fillMaxSize()) {
        TopBar("Pinned messages", close, close = true)
        val list = found
        if (error != null) Box(Modifier.padding(16.dp)) { ErrorText(error) }
        else if (list == null) Spinner()
        else if (list.isEmpty()) Empty(Ico.Pin, "Nothing pinned here yet", "Pin a message from its menu to keep it handy.")
        else LazyColumn(Modifier.padding(8.dp)) { items(list, { it.id }) { FoundRow(it) } }
    }
}

@Composable
private fun SearchScreen(channelId: String?, close: () -> Unit) {
    var query by remember { mutableStateOf("") }
    var here by remember { mutableStateOf(false) }
    var found by remember { mutableStateOf<List<Message>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(query, here) {
        error = null
        val q = query.trim()
        if (q.isEmpty()) {
            found = null
            return@LaunchedEffect
        }
        delay(250)
        val server = Store.channel(channelId)?.serverId
        val where = if (here && channelId != null) "&channelId=$channelId" else if (server != null) "&serverId=$server" else ""
        try {
            found = Api.get("search?q=${escaped(q)}$where")
        } catch (e: Exception) {
            error = errorText(e.unlessCancelled())
        }
    }
    Column(Modifier.fillMaxSize()) {
        TopBar("Search", close, close = true)
        Column(Modifier.padding(14.dp, 10.dp), Arrangement.spacedBy(4.dp)) {
            Field(query, { query = it }, "Search messages", plain = true)
            Toggle("Only this conversation", here) { here = it }
            ErrorText(error)
        }
        val list = found ?: return@Column
        if (list.isEmpty()) Soft("No messages match \"$query\".", Modifier.padding(horizontal = 18.dp), 15)
        LazyColumn(Modifier.padding(horizontal = 8.dp)) { items(list, { it.id }) { FoundRow(it) } }
    }
}

/** Everyone in a server or conversation. */
@Composable
private fun Members(id: String) {
    val channel = Store.channel(id)
    val server = Store.server(id) ?: Store.server(channel?.serverId)
    val ids = server?.members?.map { it.userId } ?: channel?.memberIds.orEmpty()
    val people = with(Store) { ids.mapNotNull { users[it] }.byName() }
    val (here, away) = people.partition { it.id in Store.presence }
    for ((title, list) in listOf("Here now" to here, "Offline" to away)) {
        if (list.isNotEmpty()) Section("$title (${list.size})") {
            Column {
                for (user in list) PersonRow(user, user.statusText, click = { Store.sheet = Sheet.Profile(user.id) }) {
                    val role = server?.members?.find { it.userId == user.id }?.role
                    if (role != null && role > Role.Member) Soft(role.label, size = 13)
                }
            }
        }
    }
}

/** Changes a profile, bot or server picture. */
@Composable
fun ImageField(path: String, field: String, hasImage: Boolean, what: String = "picture", width: Int = 256, height: Int = 256, current: @Composable () -> Unit) {
    val action = rememberAction()
    var cropping by remember { mutableStateOf<PickedFile?>(null) }
    suspend fun save(file: PickedFile) {
        val uploaded = Api.upload(file)
        Api.raw("PATCH", path, obj(field to uploaded.id))
    }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) action.run {
            val picked = Files.prepare(uri)
            if (Files.canCrop(picked)) cropping = picked else save(picked)
        }
    }
    cropping?.let { picked ->
        Crop(picked, width, height, locked = true, close = { cropping = null }) { file, _ ->
            cropping = null
            action.run { save(file) }
        }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
        current()
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SmallButton(if (action.busy) "Uploading" else if (hasImage || what == "picture") "Change $what" else "Add $what", enabled = !action.busy) {
                    pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                }
                if (hasImage) SmallButton("Remove", enabled = !action.busy) { action.run { Api.raw("PATCH", path, obj(field to null)) } }
            }
            ErrorText(action.error)
        }
    }
}
