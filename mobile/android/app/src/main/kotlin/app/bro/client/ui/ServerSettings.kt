package app.bro.client.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import app.bro.client.Api
import app.bro.client.ChannelType
import app.bro.client.Files
import app.bro.client.Invite
import app.bro.client.PickedFile
import app.bro.client.Role
import app.bro.client.Server
import app.bro.client.Session
import app.bro.client.Sheet
import app.bro.client.Store
import app.bro.client.Voice
import app.bro.client.Webhook
import app.bro.client.attempt
import app.bro.client.errorText
import app.bro.client.obj
import app.bro.client.unlessCancelled
import java.text.DateFormat
import java.util.Date

private enum class ServerTab(val label: String) { Channels("Channels"), People("People"), Invites("Invites"), Emoji("Emoji"), Webhooks("Webhooks") }

@Composable
fun ServerSettings(server: Server, close: () -> Unit) {
    var tab by remember { mutableStateOf<ServerTab?>(null) }
    val now = tab
    if (now != null) {
        BackHandler { tab = null }
        Panel(now.label, { tab = null }, back = true) {
            when (now) {
                ServerTab.Channels -> Channels(server)
                ServerTab.People -> People(server)
                ServerTab.Invites -> Invites(server)
                ServerTab.Emoji -> EmojiSettings(server)
                ServerTab.Webhooks -> Webhooks(server)
            }
        }
        return
    }
    var name by remember { mutableStateOf(server.name) }
    val action = rememberAction()
    Panel(server.name, close) {
        ImageField("servers/${server.id}", "iconFileId", server.iconUrl != null) { Picture(server.id, server.name, server.iconUrl, 76.dp) }
        Field(name, { name = it }, "Server name")
        ErrorText(action.error)
        BigButton("Save", busy = action.busy, enabled = name.isNotBlank() && name != server.name) {
            action.run { Api.raw("PATCH", "servers/${server.id}", obj("name" to name)) }
        }
        Column {
            for ((t, icon) in listOf(ServerTab.Channels to Ico.Hash, ServerTab.People to Ico.People, ServerTab.Invites to Ico.AddPerson, ServerTab.Emoji to Ico.Smile, ServerTab.Webhooks to Ico.Link)) {
                Line(icon, t.label, end = { Icon(Ico.ChevronRight, null, Modifier.size(18.dp), tint = C.soft) }) { tab = t }
            }
        }
        if (Store.role(server.id) == Role.Owner) {
            Line(Ico.Trash, "Delete server", "Every channel, message and file in it goes too. This can't be undone.", danger = true) {
                Store.ask("Delete ${server.name}?", "Every channel, message and file in it will be gone for everyone. This can't be undone.", "Delete server") {
                    Api.raw("DELETE", "servers/${server.id}")
                }
            }
        }
    }
}

@Composable
private fun Channels(server: Server) {
    for ((title, type) in listOf("Text channels" to ChannelType.Text, "Voice channels" to ChannelType.Voice)) {
        val list = server.channels.filter { it.type == type }
        fun move(from: Int, to: Int) = attempt {
            val moved = list.toMutableList().apply { add(to, removeAt(from)) }
            Api.raw("POST", "servers/${server.id}/channel-order", obj("ids" to (moved + server.channels.filter { it.type != type }).map { it.id }))
        }
        if (list.isNotEmpty()) Section(title) {
            Column {
                list.forEachIndexed { i, channel ->
                    Line(if (type == ChannelType.Voice) Ico.Speaker else Ico.Hash, channel.name, end = {
                        IconButton(Ico.Up, "Move ${channel.name} up", tint = C.soft, enabled = i > 0) { move(i, i - 1) }
                        IconButton(Ico.ChevronDown, "Move ${channel.name} down", tint = C.soft, enabled = i < list.lastIndex) { move(i, i + 1) }
                    }) { Store.sheet = Sheet.EditChannel(channel.id) }
                }
            }
        }
    }
    BigButton("Create channel") { Store.sheet = Sheet.CreateChannel(server.id, ChannelType.Text) }
}

@Composable
private fun People(server: Server) = Column {
    val mine = Store.role(server.id) ?: Role.Member
    for (member in server.members) {
        val user = Store.users[member.userId] ?: continue
        val path = "servers/${server.id}/members/${user.id}"
        fun give(role: Role) = attempt { Api.raw("PATCH", path, obj("role" to role.key)) }
        var menu by remember(user.id) { mutableStateOf(false) }
        PersonRow(user, "@${user.username}") {
            Soft(member.role.label, size = 13)
            if (mine > member.role) Box {
                IconButton(Ico.More, "Options for ${user.displayName}") { menu = true }
                Menu(menu, { menu = false }, buildList {
                    if (mine == Role.Owner) {
                        if (member.role == Role.Member) add(MenuItem(Ico.Up, "Make admin") { give(Role.Admin) }) else add(MenuItem(Ico.ChevronDown, "Make member") { give(Role.Member) })
                        if (!user.isBot) add(MenuItem(Ico.Person, "Make owner") {
                            Store.ask("Hand over this server?", "${user.displayName} becomes the owner and you become an admin. Only they can undo it.", "Transfer ownership") {
                                Api.raw("PATCH", path, obj("role" to Role.Owner.key))
                            }
                        })
                    }
                    add(MenuItem(Ico.RemovePerson, "Remove", danger = true) {
                        Store.ask("Remove ${user.displayName}?", "They'll need a new invite to come back. Their messages stay.", "Remove") { Api.raw("DELETE", path) }
                    })
                })
            }
        }
    }
}

@Composable
private fun EmojiSettings(server: Server) {
    var name by remember { mutableStateOf("") }
    var file by remember { mutableStateOf<PickedFile?>(null) }
    var cropping by remember { mutableStateOf<PickedFile?>(null) }
    val reading = rememberAction()
    val action = rememberAction()
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) reading.run {
            val picked = Files.prepare(uri)
            if (Files.canCrop(picked)) cropping = picked else file = picked
        }
    }
    cropping?.let { picked ->
        Crop(picked, 128, 128, close = { cropping = null }) { cut, _ ->
            cropping = null
            file = cut
        }
    }
    Section(note = "Names use letters, numbers and underscores. Everyone in Bro app can use these anywhere, including in other servers.") {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            file?.preview?.let { Image(it.asImageBitmap(), null, Modifier.size(40.dp)) }
            SmallButton(if (file == null) "Choose a picture" else "Change picture", enabled = !reading.busy) {
                pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            }
        }
        ErrorText(reading.error)
        Field(name, { name = it }, "Name", plain = true)
        ErrorText(action.error)
        BigButton("Add emoji", busy = action.busy, enabled = file != null && name.length >= 2) {
            action.run {
                val uploaded = Api.upload(file ?: return@run)
                Api.raw("POST", "servers/${server.id}/emojis", obj("name" to name.trim(), "fileId" to uploaded.id))
                name = ""
                file = null
            }
        }
    }
    if (server.emojis.isNotEmpty()) Section("Emoji") {
        for (emoji in server.emojis) Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            EmojiView(":${emoji.name}:", 28)
            Text(":${emoji.name}:", Modifier.weight(1f))
            IconButton(Ico.Trash, "Delete ${emoji.name}", tint = C.soft) {
                Store.ask("Delete :${emoji.name}:?", "Messages and reactions that use it will show its name instead.", "Delete emoji") {
                    Api.raw("DELETE", "servers/${server.id}/emojis/${emoji.id}")
                }
            }
        }
    }
}

@Composable
private fun Invites(server: Server) {
    var found by remember { mutableStateOf<List<Invite>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var version by remember { mutableStateOf(0) }
    LaunchedEffect(version) {
        try {
            found = Api.get("servers/${server.id}/invites")
        } catch (e: Exception) {
            error = errorText(e.unlessCancelled())
        }
    }
    InviteForm(server) { version++ }
    Section("Active invites") {
        ErrorText(error)
        if (found?.isEmpty() == true) Soft("None right now.", size = 15)
        for (i in found.orEmpty()) Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val used = if (i.maxUses != null) "used ${i.uses} of ${i.maxUses} times" else "used ${i.uses} times"
            val ends = if (i.expiresAt != null) "expires ${DateFormat.getDateInstance().format(Date(i.expiresAt))}" else "never expires"
            Text(i.code, style = Mono)
            Soft("By ${Store.name(i.creatorId)}, $used, $ends", size = 13)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SmallButton("Copy link") { copy(inviteLink(i.code), "Invite link copied") }
                SmallButton("Delete") {
                    attempt {
                        Api.raw("DELETE", "invites/${i.code}")
                        version++
                    }
                }
            }
        }
    }
}

@Composable
private fun Webhooks(server: Server) {
    val text = server.channels.filter { it.type == ChannelType.Text }
    var found by remember { mutableStateOf<List<Webhook>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var version by remember { mutableStateOf(0) }
    var name by remember { mutableStateOf("") }
    var channelId by remember { mutableStateOf(text.firstOrNull()?.id ?: "") }
    val action = rememberAction()
    val links = LocalUriHandler.current
    LaunchedEffect(version) {
        try {
            found = Api.get("servers/${server.id}/webhooks")
        } catch (e: Exception) {
            error = errorText(e.unlessCancelled())
        }
    }
    Section {
        Soft("A webhook is a secret address that posts into a channel, so other services can send messages here.", size = 15)
        SmallButton("How to use webhooks") { links.openUri("${Session.server}/docs/#webhooks") }
        Field(name, { name = it }, "Name", hint = "Such as Deploys")
        Choice("Posts in", text.map { it.id to "#${it.name}" }, channelId) { channelId = it }
        ErrorText(action.error)
        BigButton("Create webhook", busy = action.busy, enabled = name.isNotBlank() && channelId.isNotEmpty()) {
            action.run {
                Api.raw("POST", "channels/$channelId/webhooks", obj("name" to name))
                name = ""
                version++
            }
        }
    }
    ErrorText(error)
    for (hook in found.orEmpty()) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Picture(hook.name, hook.name, hook.avatarUrl, 40.dp)
            Column(Modifier.weight(1f)) {
                Bold(hook.name)
                Soft("#${server.channels.find { it.id == hook.channelId }?.name ?: ""}", size = 13)
            }
            IconButton(Ico.Copy, "Copy URL for ${hook.name}") { copy("${Session.server}${hook.path}", "Webhook URL copied. Keep it secret.") }
            IconButton(Ico.Trash, "Delete ${hook.name}", tint = C.dangerText) {
                Store.ask("Delete ${hook.name}?", "Anything still posting to it will stop working.", "Delete webhook") {
                    Api.raw("DELETE", "webhooks/${hook.id}")
                    version++
                }
            }
        }
    }
}
