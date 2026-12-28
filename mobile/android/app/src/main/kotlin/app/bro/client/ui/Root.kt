package app.bro.client.ui

import android.graphics.Color as SystemColor
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import app.bro.client.CallWindow
import app.bro.client.Channel
import app.bro.client.MainActivity
import app.bro.client.R
import app.bro.client.Sheet
import app.bro.client.Store
import app.bro.client.Updates
import app.bro.client.User
import app.bro.client.Voice
import app.bro.client.attempt
import kotlinx.coroutines.delay

@Composable
fun Root() = BroTheme {
    val dark = isDark()
    val activity = LocalActivity.current as? ComponentActivity
    LaunchedEffect(dark) {
        // Keeps the clock and battery readable against our own colours.
        val style = SystemBarStyle.auto(SystemColor.TRANSPARENT, SystemColor.TRANSPARENT) { dark }
        activity?.enableEdgeToEdge(style, style)
    }
    val ring = Store.ringing
    // In a call already, so this one gets a small card instead.
    val busy = Voice.channelId != null || Voice.joining
    Box(Modifier.fillMaxSize().keepSize().background(if (Store.phase == Store.Phase.LoggedOut) C.page else C.rail).safeDrawingPadding()) {
        when (Store.phase) {
            Store.Phase.Ready -> Shell()
            Store.Phase.Connecting -> Connecting()
            Store.Phase.LoggedOut -> AuthScreen()
        }
        SheetHost()
        Store.viewer?.let { key(it.id) { Viewer(it) } }
    }
    if (CallWindow.isFull) FullCall()
    Box(Modifier.fillMaxSize().safeDrawingPadding()) {
        if (CallWindow.isPopped) Popout()
        BannerBar(Modifier.align(Alignment.TopCenter))
        IncomingCall(ring.takeIf { busy }, Modifier.align(Alignment.TopCenter))
        ToastBar(Modifier.align(Alignment.BottomCenter))
    }
    var last by remember { mutableStateOf(ring) }
    if (ring != null) last = ring
    AnimatedVisibility(ring != null && !busy, enter = fadeIn(), exit = fadeOut()) {
        val focus = LocalFocusManager.current
        LaunchedEffect(Unit) { focus.clearFocus() }
        // Going back shouldn't change what's behind it.
        if (ring != null) BackHandler {}
        last?.let { shown ->
            RingingScreen(shown, decline = { Store.stopRinging() }) {
                Store.stopRinging()
                MainActivity.answer(shown.channelId)
                if (Store.phase == Store.Phase.Ready) MainActivity.openWaiting()
            }
        }
    }
    if (CallWindow.inPip) return@BroTheme PipView()
    if (Updates.asking && !busy && ring == null) UpdateDialog()
    Store.question?.let { q ->
        AlertDialog(
            onDismissRequest = { Store.question = null },
            containerColor = C.page,
            title = { Text(q.title, fontWeight = FontWeight.SemiBold) },
            text = { Text(q.text, color = C.soft) },
            confirmButton = {
                TextButton({
                    Store.question = null
                    attempt(q.run)
                }) { Text(q.action, color = C.dangerText) }
            },
            dismissButton = { TextButton({ Store.question = null }) { Text("Cancel", color = C.ink) } },
        )
    }
}

/** In Android's floating window the app stays as big as it was, behind the call, so nothing in it is lost. */
private fun Modifier.keepSize(): Modifier = composed {
    val before = remember { intArrayOf(0, 0) }
    layout { content, space ->
        val kept = CallWindow.inPip && before[0] > 0
        if (!kept) {
            before[0] = space.maxWidth
            before[1] = space.maxHeight
        }
        val placed = content.measure(if (kept) Constraints.fixed(before[0], before[1]) else space)
        layout(space.maxWidth, space.maxHeight) { placed.place(0, 0) }
    }
}

@Composable
private fun UpdateDialog() {
    val progress = Updates.progress
    AlertDialog(
        onDismissRequest = { Updates.later() },
        containerColor = C.page,
        title = { Text("Bro app ${Updates.found} is out", fontWeight = FontWeight.SemiBold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(
                    if (progress != null) "Downloading the update." else if (Updates.file != null) "It's downloaded and ready to install." else "You're not on Wi-Fi. The download is about 50 MB.",
                    color = C.soft,
                )
                if (progress != null) LinearProgressIndicator({ progress }, Modifier.fillMaxWidth(), color = C.go, trackColor = C.line)
            }
        },
        confirmButton = {
            if (progress == null) TextButton({ Updates.accept() }) { Text(if (Updates.file != null) "Install" else "Download", color = C.accentText) }
        },
        dismissButton = { TextButton({ Updates.later() }) { Text(if (progress == null) "Later" else "Hide", color = C.ink) } },
    )
}

@Composable
private fun Connecting() {
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(6000)
        slow = true
    }
    Column(Modifier.fillMaxSize().padding(32.dp), Arrangement.spacedBy(18.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
        Logo(84)
        Text(if (slow) "Still connecting. Check your internet connection." else "Connecting", color = C.soft, textAlign = TextAlign.Center)
        if (slow) LinkButton("Log out") { attempt { Store.logout() } }
    }
}

@Composable
fun Logo(size: Int) = Image(painterResource(R.drawable.logo), null, Modifier.size(size.dp))

@Composable
private fun Shell() = BoxWithConstraints(Modifier.fillMaxSize()) {
    val channel = Store.channel(Store.channelId)
    if (maxWidth >= 720.dp) {
        Row(Modifier.fillMaxSize()) {
            Home(Modifier.width(340.dp).fillMaxHeight())
            Box(Modifier.weight(1f).fillMaxHeight().background(C.page)) {
                if (channel != null) key(channel.id) { ChannelScreen(channel, null) }
                else if (Store.serverId == null) FriendsScreen(null)
                else Empty(Ico.Chat, "Pick a conversation", "Choose a channel on the left.", Modifier.fillMaxSize())
            }
        }
    } else if (channel != null) {
        BackHandler { Store.closed() }
        key(channel.id) { ChannelScreen(channel) { Store.closed() } }
    } else if (Store.showFriends) {
        BackHandler { Store.closed() }
        FriendsScreen { Store.closed() }
    } else {
        Home(Modifier.fillMaxSize())
    }
}

/** The bar at the top of a page. */
@Composable
fun TopBar(title: String, back: (() -> Unit)?, close: Boolean = false, person: User? = null, group: Channel? = null, actions: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().background(C.side).heightIn(min = 54.dp).padding(start = if (back == null) 16.dp else 2.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        if (back != null) IconButton(if (close) Ico.Close else Ico.Back, if (close) "Close" else "Back", run = back)
        if (person != null) Row(
            Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = "Open profile") { Store.sheet = Sheet.Profile(person.id) }.padding(6.dp, 5.dp),
            Arrangement.spacedBy(11.dp), Alignment.CenterVertically,
        ) {
            Avatar(person, 36.dp, presence = true)
            Column {
                Bold(title, size = 17)
                if (person.statusText.isNotEmpty()) EmojiText(person.statusText, color = C.soft, size = 13, lines = 1)
            }
        } else if (group != null) Row(
            Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = "Edit group") { Store.sheet = Sheet.EditChannel(group.id) }.padding(6.dp, 5.dp),
            Arrangement.spacedBy(11.dp), Alignment.CenterVertically,
        ) {
            DmPicture(group, 36.dp)
            Column {
                Bold(title, size = 17)
                Soft("${group.memberIds.orEmpty().size} people", size = 13)
            }
        } else Bold(title, Modifier.weight(1f).padding(horizontal = 6.dp), 18)
        actions()
    }
}

/** Small ones slide up from the bottom, and big ones fill the screen. */
@Composable
private fun SheetHost() {
    val sheet = Store.sheet
    // Remembered so there's something to show while it slides away.
    var last by remember { mutableStateOf<Sheet?>(null) }
    if (sheet != null) last = sheet
    val full = when (last) {
        is Sheet.Settings, is Sheet.AddAccount, is Sheet.ServerSettings, is Sheet.Search, is Sheet.Pins, is Sheet.NewDm, is Sheet.AddPeople, is Sheet.Forward -> true
        else -> false
    }
    // Added only when it opens, because the newest handler is the one that runs.
    if (sheet != null) BackHandler { Store.sheet = null }
    AnimatedVisibility(sheet != null && !full, enter = fadeIn(), exit = fadeOut()) {
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.5f)).quietClick { Store.sheet = null })
    }
    AnimatedVisibility(sheet != null, enter = slideInVertically { it }, exit = slideOutVertically { it }) {
        BoxWithConstraints(Modifier.fillMaxSize(), Alignment.BottomCenter) {
            val shape = if (full) RoundedCornerShape(0.dp) else RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp)
            val size = if (full) Modifier.fillMaxSize() else Modifier.widthIn(max = 560.dp).fillMaxWidth().heightIn(max = maxHeight * 0.88f)
            // The empty click keeps presses from reaching what's behind.
            Box(size.clip(shape).background(C.page).quietClick {}) {
                last?.let { key(it) { SheetContent(it) { Store.sheet = null } } }
            }
        }
    }
}

@Composable
private fun ToastBar(modifier: Modifier) {
    val toast = Store.toast
    var last by remember { mutableStateOf(toast) }
    if (toast != null) last = toast
    AnimatedVisibility(toast != null, modifier.padding(horizontal = 20.dp).padding(bottom = 84.dp), enter = slideInVertically { it } + fadeIn(), exit = fadeOut()) {
        last?.let {
            Text(
                it.text,
                Modifier.clip(RoundedCornerShape(14.dp)).background(if (it.bad) C.danger else C.go).quietClick { Store.toast = null }.padding(16.dp, 12.dp),
                color = if (it.bad) Color.White else C.goInk, fontWeight = FontWeight.Medium,
            )
        }
    }
}
