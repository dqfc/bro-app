package app.bro.client.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.bro.client.Channel
import app.bro.client.ChannelType
import app.bro.client.Message
import app.bro.client.MessageList
import app.bro.client.Sheet
import app.bro.client.Store
import app.bro.client.Voice
import app.bro.client.attempt
import app.bro.client.errorText
import app.bro.client.unlessCancelled
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Date

@Composable
fun ChannelScreen(channel: Channel, back: (() -> Unit)?) {
    val busy = Store.voice.any { it.channelId == channel.id }
    val inCall = Voice.channelId == channel.id
    var menu by remember { mutableStateOf(false) }
    LaunchedEffect(channel.id) { Store.markRead(channel.id) }

    var room by remember { mutableStateOf(700.dp) }
    val density = LocalDensity.current

    Column(Modifier.fillMaxSize().onSizeChanged { room = with(density) { it.height.toDp() } }.background(C.page)) {
        TopBar(Store.title(channel), back, person = Store.person(channel), group = channel.takeIf { it.isGroup }) {
            if (channel.type == ChannelType.Dm && !inCall) {
                IconButton(Ico.Phone, if (busy) "Join call" else "Start call", tint = if (busy) C.accentText else C.ink) { Voice.join(channel.id) }
            }
            Box {
                IconButton(Ico.More, "More") { menu = true }
                Menu(menu, { menu = false }, buildList {
                    add(MenuItem(Ico.Search, "Search") { Store.sheet = Sheet.Search(channel.id) })
                    if (channel.type != ChannelType.Voice) add(MenuItem(Ico.Pin, "Pinned messages") { Store.sheet = Sheet.Pins(channel.id) })
                    add(MenuItem(Ico.People, "People") { Store.sheet = Sheet.Members(channel.id) })
                    if (channel.isGroup) {
                        add(MenuItem(Ico.AddPerson, "Add people") { Store.sheet = Sheet.AddPeople(channel.id) })
                        add(MenuItem(Ico.Edit, "Edit group") { Store.sheet = Sheet.EditChannel(channel.id) })
                    }
                    if (Store.canManage(channel.serverId)) add(MenuItem(Ico.Edit, "Edit channel") { Store.sheet = Sheet.EditChannel(channel.id) })
                })
            }
        }
        if (channel.topic.isNotEmpty()) {
            EmojiText(channel.topic, Modifier.fillMaxWidth().background(C.side).padding(16.dp, 0.dp, 16.dp, 8.dp), C.soft, 13, 2)
        }
        HorizontalDivider(color = C.line)
        if (!Store.online) OfflineBar()
        if (Voice.channelId != null && !inCall) VoiceBar()
        if (channel.type == ChannelType.Voice) {
            CallScreen(channel, full = true, Modifier.weight(1f))
        } else {
            if (channel.type == ChannelType.Dm && (inCall || busy)) CallScreen(channel, full = false, room = room)
            Messages(channel, Modifier.weight(1f))
            Composer(channel)
        }
    }
}

private class Item(val message: Message, val head: Boolean, val day: LocalDate?, val isNew: Boolean)

private fun dayOf(m: Message): LocalDate = Instant.ofEpochMilli(m.createdAt).atZone(ZoneId.systemDefault()).toLocalDate()

/** Newest first. Messages close together from one author share a header. */
private fun arrange(list: MessageList, newFrom: Long?): List<Item> {
    val out = ArrayList<Item>(list.items.size)
    var before: Message? = null
    for (m in list.items) {
        val p = before
        val day = dayOf(m).takeIf { p == null || dayOf(p) != it }
        val isNew = newFrom != null && p != null && m.id > newFrom && p.id <= newFrom
        val head = day != null || isNew || p == null || p.system != null || p.authorId != m.authorId || p.webhook?.name != m.webhook?.name ||
            m.createdAt - p.createdAt > 300_000 || m.replyTo != null || m.replyDeleted
        out += Item(m, head, day, isNew)
        before = m
    }
    return out.asReversed()
}

/**
 * The messages, laid out from the bottom up. The first item is always the
 * same empty space, so when you're at the bottom, new messages stay in view.
 */
@Composable
private fun Messages(channel: Channel, modifier: Modifier) {
    val list = Store.messages[channel.id]
    val state = rememberLazyListState()
    val ui = rememberCoroutineScope()
    var failed by remember { mutableStateOf<String?>(null) }
    var tries by remember { mutableStateOf(0) }
    var flash by remember { mutableStateOf<Long?>(null) }
    // Where you'd read up to when you opened the channel.
    val newFrom = remember {
        val read = Store.reads[channel.id]?.lastReadId ?: 0
        read.takeIf { channel.lastMessageId > read }
    }
    val items = remember(list, newFrom) { list?.let { arrange(it, newFrom) }.orEmpty() }
    val pending = Store.pending[channel.id].orEmpty().asReversed()
    // What comes before the messages in the list.
    val above = 1 + (if (list?.hasAfter == true) 1 else 0) + pending.size
    val away by remember { derivedStateOf { state.firstVisibleItemIndex > 1 } }

    LaunchedEffect(list == null, tries) {
        if (list != null || Store.jumpTo != null) return@LaunchedEffect
        failed = null
        try {
            Store.loadLatest(channel.id)
            if (Store.isWatching(channel.id)) Store.markRead(channel.id)
        } catch (e: Exception) {
            failed = errorText(e.unlessCancelled())
        }
    }

    val jump = Store.jumpTo
    LaunchedEffect(jump) {
        if (jump == null) return@LaunchedEffect
        try {
            if (Store.messages[channel.id]?.items?.any { it.id == jump } != true) Store.loadAround(channel.id, jump)
            // The list needs a moment to have them.
            delay(100)
            val now = Store.messages[channel.id]
            val index = now?.items?.asReversed()?.indexOfFirst { it.id == jump } ?: -1
            if (index >= 0) {
                val first = 1 + (if (now?.hasAfter == true) 1 else 0) + Store.pending[channel.id].orEmpty().size
                state.scrollToItem(first + index, -state.layoutInfo.viewportSize.height / 2)
                flash = jump
                launch {
                    delay(1600)
                    flash = null
                }
            }
        } catch (e: Exception) {
            val text = errorText(e.unlessCancelled())
            if (Store.messages[channel.id] == null) failed = text else Store.say(text, bad = true)
        }
        delay(1700)
        if (Store.jumpTo == jump) Store.jumpTo = null
    }

    // Loads more as you get near either end.
    LaunchedEffect(Unit) {
        snapshotFlow { (state.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) >= state.layoutInfo.totalItemsCount - 8 && Store.messages[channel.id]?.hasBefore == true }
            .distinctUntilChanged()
            .collect { near ->
                while (near && Store.messages[channel.id]?.hasBefore == true) {
                    val last = state.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
                    if (last < state.layoutInfo.totalItemsCount - 8) break
                    val loaded = runCatching { Store.loadOlder(channel.id) }.onFailure { it.unlessCancelled() }.isSuccess
                    delay(if (loaded) 50 else 3000)
                }
            }
    }
    LaunchedEffect(Unit) {
        snapshotFlow { state.firstVisibleItemIndex <= 1 && Store.jumpTo == null && Store.messages[channel.id]?.hasAfter == true }
            .distinctUntilChanged()
            .collect { near ->
                if (!near) return@collect
                val last = Store.messages[channel.id]?.items?.lastOrNull()?.id ?: return@collect
                attempt {
                    Store.loadNewer(channel.id)
                    delay(50)
                    // Stay where you were, with the newer ones below.
                    val now = Store.messages[channel.id] ?: return@attempt
                    val index = now.items.asReversed().indexOfFirst { it.id == last }
                    if (index > 0) state.scrollToItem(1 + (if (now.hasAfter) 1 else 0) + index)
                    Store.markRead(channel.id)
                }
            }
    }

    Box(modifier.fillMaxWidth()) {
        when {
            list != null -> LazyColumn(Modifier.fillMaxSize(), state, reverseLayout = true) {
                item("newest") { Spacer(Modifier.height(8.dp)) }
                if (list.hasAfter) item("after") { Spinner() }
                items(pending, { it.nonce }, { "pending" }) { PendingRow(channel.id, it) }
                items(items, { it.message.id }, { "message" }) { item ->
                    val back by animateColorAsState(if (flash == item.message.id) C.go.copy(alpha = 0.25f) else Color.Transparent)
                    Column {
                        if (item.day != null) Separator(DateFormat.getDateInstance(DateFormat.FULL).format(Date(item.message.createdAt)), C.soft)
                        if (item.isNew) Separator("New", C.dangerText)
                        MessageRow(item.message, item.head, Modifier.background(back))
                    }
                }
                if (list.hasBefore) item("before") { Spinner() } else item("beginning") { Beginning(channel) }
            }
            failed != null -> Column(Modifier.align(Alignment.Center).padding(24.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
                Soft(failed ?: "")
                SmallButton("Try again") { tries++ }
            }
            else -> Spinner(Modifier.align(Alignment.Center))
        }
        if (list != null && (away && items.isNotEmpty() || list.hasAfter)) {
            Row(
                Modifier.align(Alignment.BottomCenter).padding(bottom = 10.dp).clip(CircleShape).background(C.go).clickable {
                    ui.launch {
                        if (list.hasAfter) runCatching { Store.loadLatest(channel.id) }.onFailure { Store.say(errorText(it.unlessCancelled()), bad = true) }
                        state.scrollToItem(0)
                        Store.markRead(channel.id)
                    }
                }.padding(horizontal = 14.dp, vertical = 9.dp),
                Arrangement.spacedBy(7.dp), Alignment.CenterVertically,
            ) {
                Icon(Ico.Down, null, Modifier.size(17.dp), tint = C.goInk)
                Text("Latest messages", color = C.goInk, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
    // Your own message always brings you back down.
    LaunchedEffect(pending.firstOrNull()?.nonce) { if (pending.isNotEmpty() && above > 1) state.scrollToItem(0) }
}

@Composable
private fun Separator(text: String, color: Color) = Row(
    Modifier.fillMaxWidth().padding(16.dp, 10.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
) {
    HorizontalDivider(Modifier.weight(1f), color = color.copy(alpha = 0.35f))
    Text(text, color = color, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
    HorizontalDivider(Modifier.weight(1f), color = color.copy(alpha = 0.35f))
}

@Composable
private fun Beginning(channel: Channel) = Column(Modifier.fillMaxWidth().padding(16.dp).padding(top = 20.dp), Arrangement.spacedBy(4.dp)) {
    val dm = channel.type == ChannelType.Dm
    Bold(if (dm) Store.title(channel) else "#${channel.name}", size = 22, lines = 3)
    Soft(if (dm) "This is the start of your conversation." else "This is the start of the channel.", size = 16)
}
