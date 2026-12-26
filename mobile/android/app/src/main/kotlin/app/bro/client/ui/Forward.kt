package app.bro.client.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.bro.client.Channel
import app.bro.client.ChannelType
import app.bro.client.Markdown
import app.bro.client.Message
import app.bro.client.Store
import app.bro.client.User
import app.bro.client.errorText
import app.bro.client.scope
import app.bro.client.unlessCancelled
import kotlinx.coroutines.launch

private class Place(val id: String, val label: String, val detail: String, val user: User?, val channelId: String?, val dm: Channel? = null)

private fun places(): List<Pair<String, List<Place>>> {
    val chats = Store.dms.map { dm ->
        val others = Store.others(dm)
        val user = others.firstOrNull()?.let { Store.users[it] }
        Place(dm.id, Store.title(dm), if (others.size == 1) "@${user?.username ?: ""}" else "Group", user, dm.id, dm)
    }
    val direct = Store.dms.map { Store.others(it) }.filter { it.size == 1 }.flatten().toSet()
    val people = with(Store) { users.values.filter { it.id != me?.id && !it.disabled && it.id !in direct }.byName() }
        .map { Place(it.id, it.displayName, "@${it.username}", it, null) }
    val channels = Store.servers.flatMap { s -> s.channels.filter { it.type == ChannelType.Text }.map { Place(it.id, it.name, s.name, null, it.id) } }
    return listOf("Conversations" to chats, "People" to people, "Channels" to channels)
}

/** Sends a copy of a message to other conversations. */
@Composable
fun ForwardSheet(m: Message, close: () -> Unit) {
    var query by remember { mutableStateOf("") }
    val sending = remember { mutableStateListOf<String>() }
    val sent = remember { mutableStateListOf<String>() }
    var error by remember { mutableStateOf<String?>(null) }

    fun send(place: Place) {
        sending += place.id
        error = null
        scope.launch {
            try {
                Store.forward(m, place.channelId, place.user?.id)
                sent += place.id
            } catch (e: Exception) {
                error = errorText(e.unlessCancelled())
            } finally {
                sending -= place.id
            }
        }
    }

    Column(Modifier.fillMaxSize()) {
        TopBar("Forward message", close, close = true)
        Column(Modifier.padding(14.dp, 10.dp), Arrangement.spacedBy(8.dp)) {
            EmojiText(Markdown.plain(m.content).ifEmpty { m.attachments.firstOrNull()?.name ?: m.embeds.firstOrNull()?.title ?: "Message" }, color = C.soft, size = 15, lines = 3)
            Field(query, { query = it }, "Search people and channels", plain = true)
            ErrorText(error)
        }
        LazyColumn(Modifier.weight(1f).padding(horizontal = 8.dp)) {
            for ((title, all) in places()) {
                val list = all.filter { query.isBlank() || it.label.contains(query.trim(), true) || it.detail.contains(query.trim(), true) }
                if (list.isEmpty()) continue
                item(title) { Bold(title, Modifier.padding(8.dp, 10.dp), 13, C.soft) }
                items(list, { "$title-${it.id}" }) { place ->
                    Row(Modifier.fillMaxWidth().padding(6.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                        if (place.dm != null) DmPicture(place.dm, 38.dp)
                        else if (place.user != null) Avatar(place.user, 38.dp)
                        else Box(Modifier.size(38.dp), Alignment.Center) { Icon(Ico.Hash, null, tint = C.soft) }
                        Column(Modifier.weight(1f)) {
                            Bold(place.label)
                            Soft(place.detail, size = 13, lines = 1)
                        }
                        if (place.id in sent) Soft("Sent", Modifier.padding(horizontal = 12.dp))
                        else SmallButton(if (place.id in sending) "Sending" else "Send", strong = true, enabled = place.id !in sending) { send(place) }
                    }
                }
            }
        }
    }
}
