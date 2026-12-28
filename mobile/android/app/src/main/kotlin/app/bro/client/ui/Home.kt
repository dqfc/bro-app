package app.bro.client.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.bro.client.Api
import app.bro.client.CallWindow
import app.bro.client.Channel
import app.bro.client.ChannelType
import app.bro.client.FriendState
import app.bro.client.Presence
import app.bro.client.Role
import app.bro.client.Server
import app.bro.client.Sheet
import app.bro.client.Store
import app.bro.client.User
import app.bro.client.Voice
import app.bro.client.VoiceState
import app.bro.client.attempt

/** Servers down the side, and the current one's channels next to them. */
@Composable
fun Home(modifier: Modifier) = Column(modifier.background(C.rail)) {
    if (!Store.online) OfflineBar()
    Row(Modifier.weight(1f)) {
        ServerRail()
        Column(Modifier.weight(1f).fillMaxHeight().background(C.side)) {
            val server = Store.server(Store.serverId)
            if (server != null) ServerPane(server) else DmPane()
        }
    }
    VoiceBar()
    MeBar()
}

@Composable
fun OfflineBar() = Text(
    "Reconnecting", Modifier.fillMaxWidth().background(C.danger).padding(5.dp),
    color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
)

@Composable
private fun ServerRail() = Column(
    Modifier.width(70.dp).fillMaxHeight().verticalScroll(rememberScrollState()).padding(vertical = 10.dp),
    Arrangement.spacedBy(10.dp), Alignment.CenterHorizontally,
) {
    RailItem("Direct messages", Store.serverId == null, false, Store.friendRequests + Store.dms.sumOf { Store.mentions(it) }, { Store.selectServer(null) }) {
        RailIcon(Ico.Chat, C.go, C.goInk)
    }
    HorizontalDivider(Modifier.width(30.dp), color = C.line)
    for (server in Store.servers) {
        val text = server.channels.filter { it.type == ChannelType.Text }
        RailItem(server.name, Store.serverId == server.id, text.any { Store.isUnread(it) }, text.sumOf { Store.mentions(it) }, { Store.selectServer(server.id) }) {
            Picture(server.id, server.name, server.iconUrl, 48.dp)
        }
    }
    RailItem("Add a server", false, false, 0, { Store.sheet = Sheet.AddServer }) { RailIcon(Ico.Plus, C.field, C.ink) }
}

@Composable
private fun RailIcon(icon: ImageVector, back: Color, ink: Color) =
    Box(Modifier.size(48.dp).clip(RoundedCornerShape(17.dp)).background(back), Alignment.Center) { Icon(icon, null, tint = ink) }

@Composable
private fun RailItem(label: String, on: Boolean, unread: Boolean, badge: Int, run: () -> Unit, content: @Composable () -> Unit) {
    Box(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = label }.quietClick(run), Alignment.Center) {
        if (on || unread) {
            Box(Modifier.align(Alignment.CenterStart).offset(x = (-2).dp).width(5.dp).height(if (on) 34.dp else 8.dp).clip(CircleShape).background(C.ink))
        }
        Box {
            content()
            Badge(badge, Modifier.align(Alignment.BottomEnd).offset(5.dp, 4.dp))
        }
    }
}

@Composable
private fun ServerPane(server: Server) {
    val manage = Store.canManage(server.id)
    var menu by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.fillMaxWidth().height(54.dp).clickable { menu = true }.padding(horizontal = 16.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
            Bold(server.name, Modifier.weight(1f, fill = false), 19)
            Icon(Ico.ChevronDown, "Server menu", Modifier.size(18.dp))
        }
        Menu(menu, { menu = false }, buildList {
            if (manage) {
                add(MenuItem(Ico.AddPerson, "Invite people") { Store.sheet = Sheet.Invite(server.id) })
                add(MenuItem(Ico.Settings, "Server settings") { Store.sheet = Sheet.ServerSettings(server.id) })
                add(MenuItem(Ico.Plus, "Create channel") { Store.sheet = Sheet.CreateChannel(server.id, ChannelType.Text) })
            }
            add(MenuItem(Ico.People, "People") { Store.sheet = Sheet.Members(server.id) })
            if (Store.role(server.id) != Role.Owner) {
                add(MenuItem(Ico.Leave, "Leave server", danger = true) {
                    Store.ask("Leave ${server.name}?", "You'll need a new invite to come back.", "Leave server") { Api.raw("POST", "servers/${server.id}/leave") }
                })
            }
        })
    }
    HorizontalDivider(color = C.line)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 8.dp).padding(bottom = 16.dp), Arrangement.spacedBy(2.dp)) {
        for ((title, type) in listOf("Text" to ChannelType.Text, "Voice" to ChannelType.Voice)) {
            Row(Modifier.fillMaxWidth().padding(start = 8.dp, top = 10.dp).heightIn(min = 38.dp), verticalAlignment = Alignment.CenterVertically) {
                Bold(title, Modifier.weight(1f), 13, C.soft)
                if (manage) {
                    IconButton(Ico.Plus, "Create ${title.lowercase()} channel", tint = C.soft, size = 38.dp, iconSize = 18.dp) { Store.sheet = Sheet.CreateChannel(server.id, type) }
                }
            }
            for (channel in server.channels.filter { it.type == type }) ChannelRow(channel, manage)
        }
        if (manage && server.members.size < 2) {
            Nudge(Ico.AddPerson, "It's just you in here", "Send someone an invite link") { Store.sheet = Sheet.Invite(server.id) }
        }
    }
}

@Composable
private fun ChannelRow(channel: Channel, manage: Boolean) {
    val voice = channel.type == ChannelType.Voice
    val unread = !voice && Store.isUnread(channel)
    val color = if (unread) C.ink else C.soft
    Row(
        Modifier.fillMaxWidth().height(43.dp).clip(RoundedCornerShape(9.dp)).background(if (Store.channelId == channel.id) C.field else Color.Transparent)
            .combinedClickable(onLongClick = { if (manage) Store.sheet = Sheet.EditChannel(channel.id) }, onLongClickLabel = if (manage) "Edit channel" else null) {
                Store.open(channel.id)
                if (voice) Voice.join(channel.id)
            }.padding(horizontal = 8.dp),
        Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
    ) {
        Icon(if (voice) Ico.Speaker else Ico.Hash, null, Modifier.size(20.dp), tint = C.soft)
        Text(channel.name, Modifier.weight(1f), color, fontWeight = if (unread) FontWeight.Bold else FontWeight.Normal, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Badge(Store.mentions(channel))
    }
    if (voice) {
        for (v in Store.voice.filter { it.channelId == channel.id }) {
            Row(
                Modifier.fillMaxWidth().height(36.dp).clip(RoundedCornerShape(9.dp)).clickable { Store.sheet = Sheet.Profile(v.userId) }.padding(start = 38.dp, end = 10.dp),
                Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
            ) {
                val speaking = v.connId in Voice.speaking
                Avatar(Store.users[v.userId], 26.dp, Modifier.border(if (speaking) 2.dp else 0.dp, if (speaking) C.go else Color.Transparent, RoundedCornerShape(9.dp)))
                Text(Store.name(v.userId), Modifier.weight(1f), fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                VoiceIcons(v)
            }
        }
    }
}

@Composable
private fun VoiceIcons(v: VoiceState) = Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
    @Composable
    fun show(icon: ImageVector, label: String) = Icon(icon, label, Modifier.size(15.dp), tint = C.soft)
    if (v.screen) show(Ico.Screen, "Sharing their screen")
    if (v.camera) show(Ico.Video, "Camera on")
    if (v.deafened) show(Ico.HeadphonesOff, "Deafened") else if (v.muted) show(Ico.MicOff, "Muted")
}

@Composable
private fun Nudge(icon: ImageVector, title: String, text: String, run: () -> Unit) = Row(
    Modifier.padding(top = 14.dp).fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(C.go.copy(alpha = 0.13f)).clickable(onClick = run).padding(14.dp),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Icon(icon, null, tint = C.accentText)
    Column {
        Bold(title, lines = 2)
        Soft(text, size = 13)
    }
}

@Composable
private fun DmPane() {
    val online = Store.people(FriendState.Friend).filter { it.id in Store.presence }
    Row(Modifier.fillMaxWidth().height(54.dp).padding(start = 16.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Bold("Direct messages", Modifier.weight(1f), 19)
        IconButton(Ico.NewChat, "New message") { Store.sheet = Sheet.NewDm }
    }
    HorizontalDivider(color = C.line)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(8.dp), Arrangement.spacedBy(2.dp)) {
        Row(
            Modifier.fillMaxWidth().height(50.dp).clip(RoundedCornerShape(9.dp)).background(if (Store.showFriends) C.field else Color.Transparent)
                .clickable { Store.openFriends() }.padding(horizontal = 8.dp),
            Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
        ) {
            Box(Modifier.width(40.dp), Alignment.Center) { Icon(Ico.People, null, tint = C.accentText) }
            Bold("Friends", Modifier.weight(1f))
            Badge(Store.friendRequests)
        }
        if (online.isNotEmpty()) OnlineFriends(online)
        if (Store.dms.isEmpty()) Nudge(Ico.Chat, "No conversations yet", "Message one person, or start a group") { Store.sheet = Sheet.NewDm }
        for (dm in Store.dms) DmRow(dm)
    }
}

@Composable
private fun OnlineFriends(people: List<User>) = Column(Modifier.padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
    Bold("Online", Modifier.padding(start = 8.dp), 13, C.soft)
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 4.dp), Arrangement.spacedBy(6.dp)) {
        for (user in people) {
            Column(
                Modifier.width(68.dp).clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = "Message") { attempt { Store.openDm(listOf(user.id)) } }.padding(vertical = 4.dp),
                Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally,
            ) {
                Avatar(user, 48.dp, presence = true)
                Text(user.displayName, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
private fun DmRow(channel: Channel) {
    val unread = Store.isUnread(channel)
    val note = when {
        Store.voice.any { it.channelId == channel.id } -> "In a call"
        channel.isGroup -> "${channel.memberIds.orEmpty().size} people"
        else -> Store.person(channel)?.statusText ?: ""
    }
    Row(
        Modifier.fillMaxWidth().height(56.dp).clip(RoundedCornerShape(9.dp)).background(if (Store.channelId == channel.id) C.field else Color.Transparent)
            .clickable { Store.open(channel.id) }.padding(horizontal = 8.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        DmPicture(channel, 40.dp, presence = true)
        Column(Modifier.weight(1f)) {
            Text(Store.title(channel), fontWeight = if (unread) FontWeight.Bold else FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (note.isNotEmpty()) EmojiText(note, color = C.soft, size = 13, lines = 1)
        }
        Badge(Store.mentions(channel))
    }
}

@Composable
fun VoiceBar() {
    if (!Voice.joining && Voice.channelId == null) return
    val channel = Store.channel(Voice.channelId)
    val waiting = Voice.joining || Store.voice.any { it.channelId == Voice.channelId && it.userId != Store.me?.id && Voice.connected[it.connId] != true }
    val silent = Voice.muted || Voice.deafened
    Row(Modifier.fillMaxWidth().background(C.field).height(56.dp).padding(start = 16.dp, end = 10.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
        Column(Modifier.weight(1f).quietClick { channel?.let { Store.open(it.id) } }) {
            Bold(if (Voice.joining) "Joining" else if (waiting) "Connecting" else "In call", size = 15, color = if (waiting) C.away else C.accentText)
            if (channel != null) Soft(Store.title(channel), size = 13, lines = 1)
        }
        IconButton(if (silent) Ico.MicOff else Ico.Mic, if (silent) "Unmute" else "Mute", tint = if (silent) C.dangerText else C.ink) { Voice.toggleMute() }
        if (Voice.channelId != null && CallWindow.place == CallWindow.Place.Chat) IconButton(Ico.PopOut, "Pop out", tint = C.ink) { CallWindow.popOut() }
        IconButton(Ico.HangUp, "Leave call", tint = Color.White, back = C.danger, size = 42.dp, iconSize = 20.dp) { Voice.leave() }
    }
}

@Composable
private fun MeBar() {
    var menu by remember { mutableStateOf(false) }
    val me = Store.me ?: return
    Row(Modifier.fillMaxWidth().height(62.dp).padding(start = 12.dp, end = 8.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) {
            Row(
                Modifier.clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = "Change status") { menu = true }.padding(4.dp),
                Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
            ) {
                Box {
                    Avatar(me, 40.dp)
                    StatusDot(Store.myStatus, Modifier.align(Alignment.BottomEnd).offset(3.dp, 3.dp))
                }
                Column {
                    Bold(me.displayName)
                    EmojiText(me.statusText.ifEmpty { Store.myStatus.label }, color = C.soft, size = 13, lines = 1)
                }
                Spacer(Modifier.width(4.dp))
            }
            Menu(menu, { menu = false }, listOf(Presence.Online, Presence.Idle, Presence.Dnd, Presence.Bro).map { status ->
                MenuItem(if (Store.myStatus == status) Ico.Check else null, status.label) { Store.changeStatus(status) }
            } + MenuItem(Ico.People, "Switch account") { Store.sheet = Sheet.Accounts })
        }
        IconButton(Ico.Settings, "Settings", tint = C.soft) { Store.sheet = Sheet.Settings }
    }
}
