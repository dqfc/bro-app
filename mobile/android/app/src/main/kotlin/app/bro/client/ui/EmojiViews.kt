package app.bro.client.ui

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.bro.client.CustomEmoji
import app.bro.client.Store
import coil3.compose.AsyncImage
import coil3.request.ImageRequest

@Composable
private fun EmojiPicture(emoji: CustomEmoji, modifier: Modifier) {
    val key = emoji.url.substringBefore("?t=")
    AsyncImage(
        ImageRequest.Builder(LocalContext.current).data(Store.media(emoji.url)).memoryCacheKey(key).diskCacheKey(key).build(),
        ":${emoji.name}:", modifier, contentScale = ContentScale.Fit,
    )
}

/** An ordinary emoji, or a server's own one written as :name:. */
@Composable
fun EmojiView(emoji: String, size: Int) {
    val custom = if (emoji.startsWith(":")) Store.emoji(emoji) else null
    if (custom != null) EmojiPicture(custom, Modifier.size((size * 1.15f).dp)) else Text(emoji, fontSize = size.sp, maxLines = 1)
}

/** Draws the emoji marked in some text, by their IDs. */
fun inlineEmoji(used: Map<String, CustomEmoji>, size: Float): Map<String, InlineTextContent> = used.mapValues { (_, emoji) ->
    InlineTextContent(Placeholder((size * 1.35f).sp, (size * 1.35f).sp, PlaceholderVerticalAlign.TextCenter)) { EmojiPicture(emoji, Modifier.fillMaxSize()) }
}

private val customName = Regex(":[A-Za-z0-9_]{2,32}:")

/** Plain text, such as a status, with any custom emoji drawn in. */
@Composable
fun EmojiText(text: String, modifier: Modifier = Modifier, color: Color = Color.Unspecified, size: Int = 16, lines: Int = Int.MAX_VALUE) {
    val used = mutableMapOf<String, CustomEmoji>()
    val styled = buildAnnotatedString {
        var at = 0
        for (match in customName.findAll(text)) {
            append(text.substring(at, match.range.first))
            val custom = Store.emoji(match.value)
            if (custom == null) append(match.value) else {
                used[custom.id] = custom
                appendInlineContent(custom.id, match.value)
            }
            at = match.range.last + 1
        }
        append(text.substring(at))
    }
    Text(
        styled, modifier, color = color, fontSize = size.sp, lineHeight = (size * 1.4f).sp,
        maxLines = lines, overflow = TextOverflow.Ellipsis, inlineContent = inlineEmoji(used, size.toFloat()),
    )
}
