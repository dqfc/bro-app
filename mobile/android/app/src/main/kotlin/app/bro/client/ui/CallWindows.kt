package app.bro.client.ui

import android.content.pm.ActivityInfo
import android.os.Build
import android.view.accessibility.AccessibilityManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.bro.client.App
import app.bro.client.CallTile
import app.bro.client.CallWindow
import app.bro.client.Store
import app.bro.client.Voice
import kotlinx.coroutines.delay
import kotlin.math.sqrt

private val Shade = Color.Black.copy(alpha = 0.55f)

@Composable
private fun OverButton(icon: ImageVector, label: String, size: Dp = 46.dp, back: Color = Shade, run: () -> Unit) =
    IconButton(icon, label, tint = Color.White, back = back, size = size, iconSize = size * 0.45f, run = run)

/** Someone's video by itself, or their picture if there isn't any. */
@Composable
private fun Stage(tile: CallTile) = key(tile.id) {
    val track = tile.track
    Box(Modifier.fillMaxSize(), Alignment.Center) {
        when {
            track != null -> VideoView(track, fill = false, mirror = tile.isMe && Voice.frontCamera) { CallWindow.measured(tile.id, it) }
            tile.screen -> Text(if (tile.isMe) "You're sharing your screen" else "Loading screen", Modifier.padding(8.dp), color = Color.White.copy(alpha = 0.7f), fontSize = 13.sp, textAlign = TextAlign.Center)
            else -> Avatar(tile.user, 72.dp)
        }
    }
}

/** True for a few seconds after something changes, and always for a screen reader. */
@Composable
private fun HideSoon(shown: Boolean, vararg keys: Any?, hide: () -> Unit) = LaunchedEffect(shown, *keys) {
    if (!shown || App.context.getSystemService(AccessibilityManager::class.java).isTouchExplorationEnabled) return@LaunchedEffect
    delay(5000)
    hide()
}

/** The call in a small window of its own, over the rest of the app. */
@Composable
fun Popout() = BoxWithConstraints(Modifier.fillMaxSize()) {
    val tile = CallWindow.stage
    val shape = CallWindow.shape(tile)
    val space = DpSize(maxWidth, maxHeight)
    fun sizeFor(scale: Float, shape: Float, space: DpSize): DpSize {
        val width = (scale * sqrt(shape)).dp
        val height = (scale / sqrt(shape)).dp
        val fit = minOf(1f, (space.width - 16.dp) / width, space.height * 0.8f / height)
        return DpSize(maxOf(136.dp, width * fit), maxOf(100.dp, height * fit))
    }
    // Keeps all of it on the screen.
    fun inside(at: DpOffset, size: DpSize, space: DpSize): DpOffset {
        val x = size.width / 2 + 8.dp
        val y = size.height / 2 + 8.dp
        return DpOffset(at.x.coerceIn(x, maxOf(x, space.width - x)), at.y.coerceIn(y, maxOf(y, space.height - y)))
    }
    val size = sizeFor(CallWindow.scale, shape, space)
    val spot = inside(CallWindow.spot ?: DpOffset(maxWidth, size.height / 2 + 244.dp), size, space)
    // Gestures outlive the layout they started in, so they look these up as they go.
    val nowSpot by rememberUpdatedState(spot)
    val nowSpace by rememberUpdatedState(space)
    val nowShape by rememberUpdatedState(shape)
    var buttons by remember { mutableStateOf(true) }
    HideSoon(buttons) { buttons = false }

    val corners = RoundedCornerShape(16.dp)
    Box(
        Modifier.offset(spot.x - size.width / 2, spot.y - size.height / 2).size(size).shadow(12.dp, corners).clip(corners).background(Color.Black)
            .border(1.dp, Color.White.copy(alpha = 0.18f), corners)
            .pointerInput(Unit) { detectTapGestures { buttons = !buttons } }
            .pointerInput(Unit) {
                detectTransformGestures { _, pan, zoom, _ ->
                    CallWindow.resize(CallWindow.scale * zoom)
                    CallWindow.spot = inside(nowSpot + DpOffset(pan.x.toDp(), pan.y.toDp()), sizeFor(CallWindow.scale, nowShape, nowSpace), nowSpace)
                }
            },
        Alignment.Center,
    ) {
        if (tile != null) Stage(tile) else People()
        AnimatedVisibility(buttons, Modifier.fillMaxSize(), enter = fadeIn(), exit = fadeOut()) {
            val silent = Voice.muted || Voice.deafened
            Column(Modifier.fillMaxSize().padding(6.dp), Arrangement.SpaceBetween) {
                Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
                    OverButton(Ico.PopIn, "Put the call back in its chat", 38.dp) {
                        CallWindow.putBack()
                        Voice.channelId?.let { Store.open(it) }
                    }
                    OverButton(Ico.Expand, "Full screen", 38.dp) { CallWindow.fill() }
                }
                Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
                    OverButton(if (silent) Ico.MicOff else Ico.Mic, if (silent) "Unmute" else "Mute", 38.dp) { Voice.toggleMute() }
                    OverButton(Ico.HangUp, "Leave call", 38.dp, C.danger) { Voice.leave() }
                    Canvas(
                        Modifier.size(38.dp).semantics { contentDescription = "Drag to change the size" }.pointerInput(Unit) {
                            var scale = 0f
                            var from = DpOffset.Zero
                            var moved = Offset.Zero
                            detectDragGestures(onDragStart = {
                                scale = CallWindow.scale
                                from = nowSpot
                                moved = Offset.Zero
                            }) { change, by ->
                                change.consume()
                                moved += by
                                val old = sizeFor(scale, nowShape, nowSpace)
                                val grow = maxOf(moved.x, moved.y * nowShape).toDp()
                                CallWindow.resize((old.width + grow).value / sqrt(nowShape))
                                // The opposite corner stays where it is.
                                val now = sizeFor(CallWindow.scale, nowShape, nowSpace)
                                CallWindow.spot = DpOffset(from.x + (now.width - old.width) / 2, from.y + (now.height - old.height) / 2)
                            }
                        },
                    ) {
                        val pad = 9.dp.toPx()
                        val end = this.size.width - pad
                        for ((color, width) in listOf(Shade to 5.dp, Color.White to 2.5.dp)) for (part in listOf(0f, 0.5f)) {
                            val start = pad + (end - pad) * part
                            drawLine(color, Offset(end, start), Offset(start, end), width.toPx(), StrokeCap.Round)
                        }
                    }
                }
            }
        }
    }
}

/** Everyone's pictures, when nobody has any video on. */
@Composable
private fun People() {
    val people = CallTile.all(Voice.channelId)
    val shown = if (people.size == 3) 3 else 2
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        for (t in people.take(shown)) Face(t.v, true, if (shown == 3) 42.dp else 52.dp, Color.Black)
        if (people.size > shown) Text("+${people.size - shown}", color = Color.White, fontWeight = FontWeight.Bold)
    }
}

/** The call on the whole screen: everyone, or just the one that was picked. */
@Suppress("DEPRECATION") // The bar's colour still matters on older phones with buttons at the bottom.
@Composable
fun FullCall() {
    val activity = LocalActivity.current
    val focus = LocalFocusManager.current
    val tile = CallWindow.focused
    var buttons by remember(tile?.id) { mutableStateOf(true) }
    var turned by remember { mutableStateOf(false) }
    BackHandler { CallWindow.shrink() }
    LaunchedEffect(Unit) { focus.clearFocus() }
    if (tile != null) HideSoon(buttons, tile.id) { buttons = false }

    val bare = tile != null && !buttons
    DisposableEffect(bare) {
        val bars = activity?.window?.let { WindowCompat.getInsetsController(it, it.decorView) }
        bars?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (bare) bars?.hide(WindowInsetsCompat.Type.systemBars())
        onDispose { bars?.show(WindowInsetsCompat.Type.systemBars()) }
    }
    // The clock and buttons are white over the black.
    val black = tile != null
    val dark = isDark()
    DisposableEffect(black, dark) {
        val window = activity?.window
        val bars = window?.let { WindowCompat.getInsetsController(it, it.decorView) }
        val scrim = Build.VERSION.SDK_INT >= 29 && window?.isNavigationBarContrastEnforced == true
        val color = window?.navigationBarColor
        if (black) {
            bars?.isAppearanceLightStatusBars = false
            bars?.isAppearanceLightNavigationBars = false
            if (Build.VERSION.SDK_INT >= 29) window?.isNavigationBarContrastEnforced = false
            window?.navigationBarColor = android.graphics.Color.TRANSPARENT
        }
        onDispose {
            if (black) {
                bars?.isAppearanceLightStatusBars = !dark
                bars?.isAppearanceLightNavigationBars = !dark
                if (Build.VERSION.SDK_INT >= 29) window?.isNavigationBarContrastEnforced = scrim
                if (color != null) window.navigationBarColor = color
            }
        }
    }
    // Works even with the phone's rotation lock on.
    DisposableEffect(turned && tile != null) {
        if (turned && tile != null) activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        onDispose { activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED }
    }

    Box(Modifier.fillMaxSize().background(if (tile == null) C.rail else Color.Black).quietClick {}) {
        if (tile == null) {
            val channel = Store.channel(Voice.channelId)
            Column(Modifier.fillMaxSize().safeDrawingPadding()) {
                FullBar(null, false) {}
                if (channel != null) CallScreen(channel, full = true, Modifier.weight(1f), alone = true)
            }
            return@Box
        }
        key(tile.id) { Zoom({ buttons = !buttons }) { Stage(tile) } }
        AnimatedVisibility(buttons, Modifier.fillMaxSize(), enter = fadeIn(), exit = fadeOut()) {
            val dark = Color.Black.copy(alpha = 0.6f)
            Column(Modifier.fillMaxSize(), Arrangement.SpaceBetween) {
                Box(Modifier.fillMaxWidth().background(Brush.verticalGradient(listOf(dark, Color.Transparent))).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top)).padding(bottom = 24.dp)) {
                    FullBar(tile, turned) { turned = !turned }
                }
                Box(Modifier.fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Transparent, dark))).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom)).padding(12.dp, 24.dp, 12.dp, 14.dp)) { Controls() }
            }
        }
    }
}

@Composable
private fun FullBar(tile: CallTile?, turned: Boolean, turn: () -> Unit) = Row(Modifier.fillMaxWidth().padding(10.dp, 6.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
    OverButton(Ico.Shrink, "Leave full screen") { CallWindow.shrink() }
    Text(
        if (tile == null) Store.channel(Voice.channelId)?.let { Store.title(it) }.orEmpty() else if (tile.screen) "${tile.name}: screen" else tile.name,
        Modifier.weight(1f), color = if (tile == null) C.ink else Color.White, fontSize = 17.sp, fontWeight = FontWeight.Bold,
        textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis,
    )
    if (tile != null) {
        val phone = LocalConfiguration.current.smallestScreenWidthDp < 600
        if (phone && (turned || CallWindow.shape(tile) > 1.2f)) OverButton(Ico.Turn, if (turned) "Turn back" else "Turn sideways", run = turn)
        if (CallTile.all(Voice.channelId).size > 1) OverButton(Ico.Grid, "Show everyone") { CallWindow.focus = null }
    }
    OverButton(Ico.PopOut, "Pop out") { CallWindow.popOut() }
}

/** Pinch or double-tap to look closer, and drag to look around. */
@Composable
private fun Zoom(tapped: () -> Unit, content: @Composable () -> Unit) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val tap by rememberUpdatedState(tapped)
    Box(
        Modifier.fillMaxSize()
            .pointerInput(Unit) {
                detectTapGestures(onTap = { tap() }, onDoubleTap = {
                    scale = if (scale > 1f) 1f else 2.5f
                    offset = Offset.Zero
                })
            }
            .pointerInput(Unit) {
                detectTransformGestures { _, pan, zoom, _ ->
                    scale = (scale * zoom).coerceIn(1f, 6f)
                    val x = size.width * (scale - 1) / 2
                    val y = size.height * (scale - 1) / 2
                    offset = Offset((offset.x + pan.x).coerceIn(-x, x), (offset.y + pan.y).coerceIn(-y, y))
                }
            }
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = offset.x
                translationY = offset.y
            },
    ) { content() }
}

/** All that's shown while the app is in Android's own floating window. */
@Composable
fun PipView() = Box(Modifier.fillMaxSize().background(Color.Black), Alignment.Center) {
    val tile = CallWindow.pipStage
    if (tile?.track != null) Stage(tile) else {
        val others = CallTile.all(Voice.channelId).filter { !it.isMe && !it.screen }
        val person = tile ?: others.find { it.v.connId in Voice.speaking } ?: others.firstOrNull()
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (person != null) {
                Face(person.v, true, 60.dp, Color.Black)
                Text(person.name, Modifier.padding(horizontal = 8.dp), color = Color.White, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            } else Text("Nobody else is here", Modifier.padding(8.dp), color = Color.White, fontSize = 13.sp, textAlign = TextAlign.Center)
        }
    }
}
