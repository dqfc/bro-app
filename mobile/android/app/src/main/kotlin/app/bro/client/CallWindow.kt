package app.bro.client

import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.graphics.drawable.Icon
import android.os.Build
import android.util.Rational
import androidx.annotation.RequiresApi
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import org.webrtc.VideoTrack

/** Someone in the call, or the screen they're sharing. */
data class CallTile(val v: VoiceState, val screen: Boolean) {
    val id = if (screen) "${v.connId}-screen" else v.connId
    val isMe get() = v.connId == Store.connId
    val user get() = Store.users[v.userId]
    val name get() = (user?.displayName ?: "Unknown") + if (isMe) " (you)" else ""

    /** Their video, if we're getting it. */
    val track: VideoTrack?
        get() = when {
            Voice.channelId != v.channelId -> null
            isMe -> if (screen) null else Voice.localCamera
            screen -> Voice.remote[v.connId]?.screen
            else -> if (v.camera) Voice.remote[v.connId]?.camera else null
        }

    companion object {
        fun all(channelId: String?): List<CallTile> =
            Store.voice.filter { it.channelId == channelId }.flatMap { listOfNotNull(if (it.screen) CallTile(it, true) else null, CallTile(it, false)) }
    }
}

/** Where the call is shown: in its chat, floating over the app, or on the whole screen. */
object CallWindow {
    enum class Place { Chat, Popped, Full }

    var place by mutableStateOf(Place.Chat)
        private set

    /** Where to go back to from the whole screen. */
    private var before = Place.Chat

    /** The tile that was picked to be big. */
    var focus by mutableStateOf<String?>(null)

    /** How tall the call is in its chat, once someone has dragged it. */
    var height by mutableStateOf<Dp?>(null)

    /** How big the floating window is, whatever its shape, and where its middle is. */
    var scale by mutableFloatStateOf(190f)
        private set
    var spot by mutableStateOf<DpOffset?>(null)

    /** Whether the whole app is in Android's own floating window right now. */
    var inPip by mutableStateOf(false)

    /** Each video's width compared to its height. */
    private val shapes = mutableStateMapOf<String, Float>()
    private var last: String? = null

    val isFull get() = place == Place.Full && Voice.channelId != null
    val isPopped get() = place == Place.Popped && Voice.channelId != null
    val focused: CallTile? get() = focus?.let { id -> CallTile.all(Voice.channelId).find { it.id == id } }

    /** What's most worth watching when there's only room for one. Null if there's no video. */
    val stage: CallTile?
        get() {
            focused?.let { return it }
            val tiles = CallTile.all(Voice.channelId).filter { it.track != null }
            val theirs = tiles.filter { !it.isMe }
            val pick = theirs.find { it.screen } ?: theirs.find { it.v.connId in Voice.speaking } ?: theirs.find { it.id == last } ?: theirs.firstOrNull() ?: tiles.firstOrNull()
            last = pick?.id
            return pick
        }

    /** The same for outside the app, where seeing yourself is no use. */
    val pipStage get() = stage?.takeIf { !it.isMe }

    /** Whether the call should stay on screen after leaving the app. */
    val floats: Boolean
        get() {
            val id = Voice.channelId ?: return false
            if (place == Place.Popped) return true
            // Sharing your screen would only show the window to everyone.
            return !Voice.screenOn && (place == Place.Full || Store.channelId == id) && pipStage?.track != null
        }

    fun shape(tile: CallTile?): Float {
        if (tile == null) return 1.4f
        return (shapes[tile.id] ?: if (tile.track == null) 1.2f else if (tile.screen) 1.6f else 0.75f).coerceIn(0.45f, 2.3f)
    }

    fun measured(id: String, shape: Float) {
        if (shapes[id] != shape) shapes[id] = shape
    }

    fun resize(to: Float) {
        scale = to.coerceIn(120f, 900f)
    }

    fun fill() {
        // With only one thing to watch, go straight to it.
        if (focused == null) focus = CallTile.all(Voice.channelId).filter { it.track != null && !it.isMe }.singleOrNull()?.id
        before = place
        place = Place.Full
    }

    fun shrink() {
        place = before
    }

    fun popOut() {
        place = Place.Popped
    }

    fun putBack() {
        place = Place.Chat
    }

    /** Something else was opened, which the call shouldn't cover. */
    fun stepAside() {
        if (isFull) popOut()
    }

    fun reset() {
        place = Place.Chat
        focus = null
        spot = null
        shapes.clear()
        last = null
    }

    @RequiresApi(26)
    fun pip(floats: Boolean, shape: Float, silent: Boolean): PictureInPictureParams {
        val context = App.context
        fun action(icon: Int, label: String, does: String) = RemoteAction(Icon.createWithResource(context, icon), label, label, CallService.intent(context, does))
        return PictureInPictureParams.Builder()
            .setAspectRatio(Rational((shape * 1000).toInt(), 1000))
            .setActions(
                listOf(
                    if (silent) action(R.drawable.ic_mic_off, "Unmute", CallService.MUTE) else action(R.drawable.ic_mic, "Mute", CallService.MUTE),
                    action(R.drawable.ic_hang_up, "Leave call", CallService.LEAVE),
                ),
            )
            .apply { if (Build.VERSION.SDK_INT >= 31) setAutoEnterEnabled(floats).setSeamlessResizeEnabled(false) }
            .build()
    }
}
