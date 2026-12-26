package app.bro.client.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import app.bro.client.Store
import kotlin.math.roundToInt

/** A message that arrived somewhere you aren't looking. Press to open it, or swipe it away. */
@Composable
fun BannerBar(modifier: Modifier) {
    val banner = Store.banner
    var last by remember { mutableStateOf(banner) }
    if (banner != null) last = banner
    var pulled by remember { mutableFloatStateOf(0f) }
    AnimatedVisibility(banner != null, modifier.padding(10.dp), enter = slideInVertically { -it } + fadeIn(), exit = slideOutVertically { -it } + fadeOut()) {
        val shown = last ?: return@AnimatedVisibility
        val shape = RoundedCornerShape(20.dp)
        Row(
            Modifier.widthIn(max = 460.dp).fillMaxWidth().offset { IntOffset(0, pulled.roundToInt()) }
                .draggable(
                    rememberDraggableState { pulled = minOf(0f, pulled + it) }, Orientation.Vertical,
                    onDragStopped = {
                        if (pulled < -40f) Store.banner = null
                        pulled = 0f
                    },
                )
                .clip(shape).background(C.field).border(1.dp, C.line, shape)
                .clickable(onClickLabel = "Open the conversation") { Store.open(shown.message.channelId) }.padding(12.dp),
            Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
        ) {
            AuthorPicture(shown.message, 40)
            Column(Modifier.weight(1f)) {
                Bold(shown.title, size = 15)
                EmojiText(shown.text, color = C.soft, size = 14, lines = 2)
            }
        }
    }
}
