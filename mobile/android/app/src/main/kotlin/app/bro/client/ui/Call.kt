package app.bro.client.ui

import android.content.Context
import android.graphics.SurfaceTexture
import android.view.TextureView
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import app.bro.client.CallAudio
import app.bro.client.CallTile
import app.bro.client.CallWindow
import app.bro.client.Channel
import app.bro.client.Ringing
import app.bro.client.Store
import app.bro.client.User
import app.bro.client.Voice
import app.bro.client.VoiceState
import app.bro.client.onMain
import org.webrtc.EglBase
import org.webrtc.EglRenderer
import org.webrtc.GlRectDrawer
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import org.webrtc.VideoTrack
import java.util.concurrent.CountDownLatch

/** The biggest tiles that let everyone be seen at once, and how many go across. */
private fun fit(count: Int, width: Dp, height: Dp, gap: Dp): Pair<Int, DpSize> {
    var best = 1 to DpSize.Zero
    for (across in 1..count) {
        val rows = (count + across - 1) / across
        val w = (width - gap * (across - 1)) / across
        val h = (height - gap * (rows - 1)) / rows
        val size = DpSize(minOf(w, h * 1.7f), minOf(h, w))
        if (size.width > 0.dp && size.height > 0.dp && size.width.value * size.height.value > best.second.width.value * best.second.height.value) best = across to size
    }
    if (best.second.width >= 110.dp && best.second.height >= 76.dp) return best
    // Too many for that, so these scroll.
    val across = ((width + gap) / (150.dp + gap)).toInt().coerceIn(1, count)
    val w = maxOf(0.dp, (width - gap * (across - 1)) / across)
    return across to DpSize(w, w * 0.68f)
}

/** Everyone in a call. `room` is how much height the chat has in all, and `alone` means the call has the whole screen. */
@Composable
fun CallScreen(channel: Channel, full: Boolean, modifier: Modifier = Modifier, room: Dp = 700.dp, alone: Boolean = false) {
    val inCall = Voice.channelId == channel.id
    val place = CallWindow.place
    val away = inCall && !alone && place != CallWindow.Place.Chat
    val tiles = CallTile.all(channel.id)
    // Just pictures of everyone, until there's something to watch.
    val faces = tiles.none { it.screen || it.v.camera }
    val focused = if (inCall && !faces && !away) tiles.find { it.id == CallWindow.focus } else null

    if (inCall && !faces) {
        val view = LocalView.current
        DisposableEffect(Unit) {
            view.keepScreenOn = true
            onDispose { view.keepScreenOn = false }
        }
    }

    // Leaves room for some of the chat.
    val limit = maxOf(190.dp, room - 170.dp)
    val height = when {
        away && place == CallWindow.Place.Popped -> 176.dp
        !inCall -> minOf(236.dp, limit)
        else -> (CallWindow.height ?: if (focused != null) 420.dp else 266.dp).coerceIn(190.dp, limit)
    }
    Column(
        modifier.fillMaxWidth().then(if (full) Modifier else Modifier.height(height)).background(C.rail).padding(12.dp, 12.dp, 12.dp, if (inCall && !alone) 2.dp else 12.dp),
        Arrangement.spacedBy(10.dp), Alignment.CenterHorizontally,
    ) {
        when {
            away -> Column(Modifier.weight(1f).fillMaxWidth(), Arrangement.spacedBy(4.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
                if (place == CallWindow.Place.Popped) {
                    Soft("This call is in its own window")
                    LinkButton("Put it back here") { CallWindow.putBack() }
                }
            }
            tiles.isEmpty() -> Empty(Ico.Phone, "Nobody's here yet", "Join, and anyone in the server can hop in with you.", Modifier.weight(1f))
            focused != null -> {
                TileView(focused, true, Modifier.weight(1f).fillMaxWidth(), big = true) { CallWindow.focus = null }
                val rest = tiles.filter { it.id != focused.id }
                if (rest.isNotEmpty() && (full || height > 300.dp)) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
                    for (t in rest) TileView(t, true, Modifier.size(130.dp, 90.dp)) { CallWindow.focus = t.id }
                }
            }
            faces -> BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
                val size = (maxHeight * 0.66f).coerceIn(58.dp, 120.dp)
                FlowRow(
                    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(8.dp),
                    Arrangement.spacedBy(22.dp, Alignment.CenterHorizontally), Arrangement.spacedBy(22.dp, Alignment.CenterVertically),
                ) { for (t in tiles) Face(t.v, inCall, size) }
            }
            else -> BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
                val (across, size) = fit(tiles.size, maxWidth, maxHeight, 10.dp)
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), Arrangement.spacedBy(10.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
                    for (row in tiles.chunked(across)) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        for (t in row) TileView(t, inCall, Modifier.size(size)) { CallWindow.focus = t.id }
                    }
                }
            }
        }
        if (inCall) Controls()
        else BigButton(if (Voice.joining) "Joining" else "Join call", Modifier.widthIn(max = 280.dp), busy = Voice.joining) { Voice.join(channel.id) }
        if (inCall && !alone) Edge(if (full || away) null else height, limit)
    }
}

/** Below the call: buttons to move it elsewhere, and a handle to drag it bigger or smaller. */
@Composable
private fun Edge(height: Dp?, limit: Dp) = Row(Modifier.fillMaxWidth().height(32.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
    if (CallWindow.place != CallWindow.Place.Chat) return@Row
    IconButton(Ico.PopOut, "Pop out", tint = C.soft, size = 40.dp, iconSize = 19.dp) { CallWindow.popOut() }
    if (height != null) {
        val nowHeight by rememberUpdatedState(height)
        val nowLimit by rememberUpdatedState(limit)
        Box(
            Modifier.weight(1f).fillMaxHeight()
                .semantics {
                    contentDescription = "Size of the call"
                    customActions = listOf(
                        CustomAccessibilityAction("Bigger") { CallWindow.height = minOf(nowLimit, nowHeight + 60.dp); true },
                        CustomAccessibilityAction("Smaller") { CallWindow.height = maxOf(190.dp, nowHeight - 60.dp); true },
                    )
                }
                .pointerInput(Unit) { detectTapGestures(onDoubleTap = { CallWindow.height = null }) }
                .pointerInput(Unit) {
                    var start = 0.dp
                    var moved = 0f
                    detectVerticalDragGestures(onDragStart = {
                        start = nowHeight
                        moved = 0f
                    }) { change, by ->
                        change.consume()
                        moved += by
                        CallWindow.height = (start + moved.toDp()).coerceIn(190.dp, nowLimit)
                    }
                },
            Alignment.Center,
        ) { Box(Modifier.size(44.dp, 5.dp).clip(CircleShape).background(C.soft.copy(alpha = 0.55f))) }
    }
    IconButton(Ico.Expand, "Full screen", tint = C.soft, size = 40.dp, iconSize = 19.dp) { CallWindow.fill() }
}

/** Someone without a camera on. The ring means they're talking, and they're faded until they've connected. */
@Composable
fun Face(v: VoiceState, live: Boolean, size: Dp, back: Color = C.rail) {
    val user = Store.users[v.userId]
    val isMe = v.connId == Store.connId
    val waiting = live && !isMe && Voice.connected[v.connId] != true
    val state = listOfNotNull(user?.displayName ?: "Unknown", "you".takeIf { isMe }, "connecting".takeIf { waiting }, if (v.deafened) "deafened" else "muted".takeIf { v.muted })
    Box(Modifier.semantics(mergeDescendants = true) { contentDescription = state.joinToString(", ") }) {
        Box(Modifier.border(4.dp, if (v.connId in Voice.speaking) C.go else Color.Transparent, CircleShape).padding(7.dp).alpha(if (waiting) 0.45f else 1f)) {
            Picture(user?.id ?: "?", user?.displayName ?: "?", user?.avatarUrl, size, round = true)
        }
        if (v.deafened || v.muted) Box(Modifier.align(Alignment.BottomEnd).size(34.dp).background(back, CircleShape).padding(3.dp).background(C.danger, CircleShape), Alignment.Center) {
            Icon(if (v.deafened) Ico.HeadphonesOff else Ico.MicOff, null, Modifier.size(16.dp), tint = Color.White)
        }
    }
}

@Composable
private fun TileView(t: CallTile, live: Boolean, modifier: Modifier, big: Boolean = false, click: () -> Unit) {
    val isMe = t.isMe
    val track = if (live) t.track else null
    val user = t.user
    val name = t.name
    val speaking = !t.screen && t.v.connId in Voice.speaking
    Box(
        modifier.clip(RoundedCornerShape(14.dp)).background(C.field).border(if (speaking) 3.dp else 0.dp, if (speaking) C.go else Color.Transparent, RoundedCornerShape(14.dp))
            .clickable(onClickLabel = if (big) "Back to everyone" else "Focus on $name", onClick = click),
        Alignment.Center,
    ) {
        when {
            track != null -> VideoView(track, fill = !t.screen && !big, mirror = isMe && Voice.frontCamera) { CallWindow.measured(t.id, it) }
            t.screen -> Soft(if (isMe) "You're sharing your screen" else if (live) "Loading screen" else "Join to watch", Modifier.padding(8.dp), 13)
            else -> Avatar(user, if (big) 110.dp else 60.dp)
        }
        Row(
            Modifier.align(Alignment.BottomStart).padding(6.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)).padding(8.dp, 4.dp),
            Arrangement.spacedBy(5.dp), Alignment.CenterVertically,
        ) {
            if (t.v.deafened) Icon(Ico.HeadphonesOff, "Deafened", Modifier.size(13.dp), tint = Color.White)
            else if (t.v.muted && !t.screen) Icon(Ico.MicOff, "Muted", Modifier.size(13.dp), tint = Color.White)
            Text(if (t.screen) "$name: screen" else name, color = Color.White, fontSize = 12.sp, lineHeight = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (live && !isMe && Voice.connected[t.v.connId] != true) Text("connecting", color = Color.White, fontSize = 12.sp, lineHeight = 15.sp, fontStyle = FontStyle.Italic)
        }
    }
}

@Composable
fun Controls() {
    val silent = Voice.muted || Voice.deafened
    var outputs by remember { mutableStateOf(false) }
    BoxWithConstraints(Modifier.fillMaxWidth(), Alignment.Center) {
        // Shrinks to fit narrow phones once there's a button for switching cameras.
        val count = if (Voice.cameraOn) 7 else 6
        val size = minOf(48.dp, (maxWidth - 8.dp - 6.dp * (count - 1)) / count)
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Control(size, if (silent) Ico.MicOff else Ico.Mic, if (silent) "Unmute" else "Mute", silent) { Voice.toggleMute() }
            Control(size, if (Voice.deafened) Ico.HeadphonesOff else Ico.Headphones, if (Voice.deafened) "Undeafen" else "Deafen", Voice.deafened) { Voice.toggleDeafen() }
            Control(size, if (Voice.cameraOn) Ico.Video else Ico.VideoOff, if (Voice.cameraOn) "Turn camera off" else "Turn camera on", Voice.cameraOn) { Voice.toggleCamera() }
            if (Voice.cameraOn) Control(size, Ico.Flip, "Switch camera", false) { Voice.flipCamera() }
            Control(size, if (Voice.screenOn) Ico.ScreenOff else Ico.Screen, if (Voice.screenOn) "Stop sharing" else "Share your screen", Voice.screenOn) { Voice.toggleScreen() }
            Box {
                Control(size, outputIcon(CallAudio.output), "Sound comes from: ${CallAudio.output.label}", false) { outputs = true }
                Menu(outputs, { outputs = false }, CallAudio.choices.map { o ->
                    MenuItem(if (o == CallAudio.output) Ico.Check else outputIcon(o), o.label) { CallAudio.choose(o) }
                })
            }
            Box(Modifier.width(size + 8.dp).height(size).clip(CircleShape).background(C.danger).clickable { Voice.leave() }, Alignment.Center) {
                Icon(Ico.HangUp, "Leave call", Modifier.size(22.dp), tint = Color.White)
            }
        }
    }
}

private fun outputIcon(output: CallAudio.Output): ImageVector = when (output) {
    CallAudio.Output.Speaker -> Ico.Speaker
    CallAudio.Output.Earpiece -> Ico.Smartphone
    CallAudio.Output.Wired -> Ico.Headphones
    CallAudio.Output.Bluetooth -> Ico.Bluetooth
}

@Composable
private fun Control(size: Dp, icon: ImageVector, label: String, lit: Boolean, run: () -> Unit) =
    IconButton(icon, label, tint = if (lit) C.goInk else C.ink, back = if (lit) C.go else C.field, size = size, run = run)

// Video

/** Draws a video track. Unlike a SurfaceView, it can be clipped, scrolled and drawn over. */
private class VideoTexture(context: Context) : TextureView(context), VideoSink, TextureView.SurfaceTextureListener {
    private val renderer = EglRenderer("tile")
    private var ratio = 0f
    var track: VideoTrack? = null
        set(value) {
            if (field === value) return
            // It may already be gone if the call ended.
            runCatching { field?.removeSink(this) }
            field = value
            runCatching { value?.addSink(this) }
        }
    var mirror = false
        set(value) {
            field = value
            renderer.setMirror(value)
        }

    /** Told the shape of the video whenever it changes. */
    var onRatio: (Float) -> Unit = {}

    init {
        renderer.init(Voice.egl.eglBaseContext, EglBase.CONFIG_PLAIN, GlRectDrawer())
        surfaceTextureListener = this
    }

    override fun onFrame(frame: VideoFrame) {
        renderer.onFrame(frame)
        val now = frame.rotatedWidth.toFloat() / frame.rotatedHeight
        if (now != ratio) {
            ratio = now
            onMain { onRatio(now) }
        }
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        if (bottom > top) renderer.setLayoutAspectRatio((right - left).toFloat() / (bottom - top))
    }

    override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) = renderer.createEglSurface(texture)
    override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) {}
    override fun onSurfaceTextureUpdated(texture: SurfaceTexture) {}
    override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
        // Android frees it as soon as this returns, so drawing has to have stopped.
        val done = CountDownLatch(1)
        renderer.releaseEglSurface { done.countDown() }
        done.await()
        return true
    }

    fun release() {
        track = null
        renderer.release()
    }
}

@Composable
fun VideoView(track: VideoTrack, fill: Boolean, mirror: Boolean, measured: (Float) -> Unit) {
    var ratio by remember { mutableFloatStateOf(0f) }
    BoxWithConstraints(Modifier.fillMaxSize(), Alignment.Center) {
        val shape = when {
            fill || ratio == 0f -> Modifier.fillMaxSize()
            ratio > maxWidth / maxHeight -> Modifier.fillMaxWidth().aspectRatio(ratio)
            else -> Modifier.fillMaxHeight().aspectRatio(ratio, matchHeightConstraintsFirst = true)
        }
        AndroidView(
            factory = { VideoTexture(it) },
            modifier = shape,
            onRelease = { it.release() },
            update = {
                it.onRatio = { now ->
                    ratio = now
                    measured(now)
                }
                it.mirror = mirror
                it.track = track
            },
        )
    }
}

private fun caller(ring: Ringing): User? =
    Store.users[ring.fromUserId ?: Store.voice.find { it.channelId == ring.channelId && it.userId != Store.me?.id }?.userId]

@Composable
private fun CallPage(ring: Ringing, note: String, buttons: @Composable () -> Unit) = Column(
    Modifier.fillMaxSize().background(C.rail).quietClick {}.safeDrawingPadding().padding(28.dp, 40.dp),
    Arrangement.SpaceBetween, Alignment.CenterHorizontally,
) {
    Column(Modifier.weight(1f), Arrangement.Center, Alignment.CenterHorizontally) {
        val user = caller(ring)
        if (user != null) Avatar(user, 132.dp) else Picture(ring.channelId, ring.name, null, 132.dp)
        Text(ring.name, Modifier.padding(top = 22.dp), color = C.ink, fontSize = 28.sp, lineHeight = 34.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(note, Modifier.padding(top = 6.dp), color = C.soft, fontSize = 17.sp, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
    Row(Modifier.widthIn(max = 380.dp).fillMaxWidth(), Arrangement.SpaceEvenly) { buttons() }
}

@Composable
private fun CallButton(icon: ImageVector, label: String, tint: Color, back: Color, run: () -> Unit) =
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        IconButton(icon, label, tint = tint, back = back, size = 74.dp, iconSize = 32.dp, run = run)
        Text(label, color = C.soft, fontSize = 14.sp)
    }

/** Someone's calling. */
@Composable
fun RingingScreen(ring: Ringing, decline: () -> Unit, answer: () -> Unit) {
    val group = Store.channel(ring.channelId)?.takeIf { it.isGroup }
    CallPage(ring, if (group != null) "Calling ${Store.title(group)}" else "Is calling you") {
        CallButton(Ico.HangUp, "Decline", Color.White, C.danger, decline)
        CallButton(Ico.Phone, "Answer", C.goInk, C.go, answer)
    }
}

/** A call answered over the lock screen, which only shows what's needed for it. */
@Composable
fun LockedCall(ring: Ringing, open: () -> Unit, leave: () -> Unit) {
    val inCall = Voice.channelId == ring.channelId
    val silent = Voice.muted || Voice.deafened
    CallPage(ring, if (inCall) "In call" else "Connecting") {
        if (inCall) CallButton(if (silent) Ico.MicOff else Ico.Mic, if (silent) "Unmute" else "Mute", if (silent) C.goInk else C.ink, if (silent) C.go else C.field) { Voice.toggleMute() }
        CallButton(Ico.Chat, "Open app", C.ink, C.field, open)
        CallButton(Ico.HangUp, "Leave call", Color.White, C.danger, leave)
    }
}

/** The small version, for when you're already in another call. */
@Composable
fun IncomingCall(ring: Ringing?, modifier: Modifier) {
    var last by remember { mutableStateOf<Ringing?>(null) }
    if (ring != null) last = ring
    AnimatedVisibility(ring != null, modifier.padding(10.dp), enter = slideInVertically { -it } + fadeIn(), exit = slideOutVertically { -it } + fadeOut()) {
        val shown = last ?: return@AnimatedVisibility
        val channel = Store.channel(shown.channelId) ?: return@AnimatedVisibility
        Row(
            Modifier.widthIn(max = 460.dp).fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(C.field).border(1.dp, C.line, RoundedCornerShape(22.dp)).padding(14.dp),
            Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
        ) {
            Avatar(caller(shown), 48.dp)
            Column(Modifier.weight(1f)) {
                Bold(shown.name)
                Soft(if ((channel.memberIds?.size ?: 0) > 2) "Calling ${Store.title(channel)}" else "Is calling you", size = 13, lines = 1)
            }
            IconButton(Ico.HangUp, "Decline", tint = Color.White, back = C.danger, size = 50.dp) { Store.stopRinging() }
            IconButton(Ico.Phone, "Answer", tint = C.goInk, back = C.go, size = 50.dp) {
                Store.open(shown.channelId)
                Voice.join(shown.channelId)
            }
        }
    }
}
