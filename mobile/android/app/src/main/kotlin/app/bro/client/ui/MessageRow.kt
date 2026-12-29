package app.bro.client.ui

import android.graphics.Bitmap
import android.media.MediaPlayer
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import app.bro.client.Attachment
import app.bro.client.CustomEmoji
import app.bro.client.Embed
import app.bro.client.EmbedButton
import app.bro.client.EmbedMedia
import app.bro.client.EmbedPart
import app.bro.client.Favorites
import app.bro.client.Files
import app.bro.client.Markdown
import app.bro.client.Message
import app.bro.client.Pending
import app.bro.client.Sheet
import app.bro.client.Store
import app.bro.client.formatBytes
import app.bro.client.linkedSizes
import java.io.IOException
import java.text.DateFormat
import java.util.Date
import kotlin.math.min
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Text

/** Turns parsed markdown into styled text. */
private class Styler(val field: Color, val soft: Color, val accent: Color, val shown: Boolean, val show: () -> Unit) {
    /** The custom emoji in what's been styled so far. */
    val used = mutableMapOf<String, CustomEmoji>()

    fun style(parts: List<Markdown.Inline>): AnnotatedString = buildAnnotatedString { add(parts) }

    private fun AnnotatedString.Builder.add(parts: List<Markdown.Inline>) = parts.forEach { add(it) }

    private fun AnnotatedString.Builder.add(part: Markdown.Inline) {
        when (part) {
            is Markdown.Inline.Text -> append(part.text)
            is Markdown.Inline.Code -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = field, fontSize = 14.sp)) { append(part.text) }
            is Markdown.Inline.Link -> {
                val file = Store.ownFile(part.url)
                if (file != null) {
                    // Opens with your own access, whoever sent the link.
                    val pill = TextLinkStyles(SpanStyle(accent, fontWeight = FontWeight.SemiBold, background = C.go.copy(alpha = 0.14f)))
                    withLink(LinkAnnotation.Url(Store.media(file.first) ?: part.url, pill)) { if (part.label == listOf(Markdown.Inline.Text(part.url))) append(file.second) else add(part.label) }
                    return
                }
                val style = TextLinkStyles(SpanStyle(accent, textDecoration = TextDecoration.Underline))
                val code = invitesIn(part.url).firstOrNull()
                val link = if (code == null) LinkAnnotation.Url(part.url, style) else LinkAnnotation.Clickable("invite", style) { Store.sheet = Sheet.Join(code) }
                withLink(link) { add(part.label) }
            }
            is Markdown.Inline.Bold -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { add(part.inner) }
            is Markdown.Inline.Italic -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { add(part.inner) }
            is Markdown.Inline.Strike -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { add(part.inner) }
            is Markdown.Inline.Underline -> withStyle(SpanStyle(textDecoration = TextDecoration.Underline)) { add(part.inner) }
            is Markdown.Inline.Spoiler ->
                if (shown) withStyle(SpanStyle(background = field)) { add(part.inner) }
                else {
                    // Blocks rather than the words, so there's nothing to read until it's pressed.
                    val length = style(part.inner).length.coerceIn(4, 24)
                    withLink(LinkAnnotation.Clickable("spoiler", TextLinkStyles(SpanStyle(soft))) { show() }) { append("\u2588".repeat(length)) }
                }
            is Markdown.Inline.Outside -> {
                val emoji = CustomEmoji("discord-${part.id}", part.name, "https://cdn.discordapp.com/emojis/${part.id}.webp?size=96")
                used[emoji.id] = emoji
                appendInlineContent(emoji.id, ":${emoji.name}:")
            }
            is Markdown.Inline.Emoji -> {
                val custom = Store.emoji(part.name)
                if (custom == null) append(":${part.name}:") else {
                    used[custom.id] = custom
                    appendInlineContent(custom.id, ":${custom.name}:")
                }
            }
            is Markdown.Inline.Mention -> {
                val name = part.name.lowercase()
                val user = Store.users.values.find { it.username == name }
                if (user == null && name != "everyone") {
                    append("@${part.name}")
                    return
                }
                val mine = user != null && user.id == Store.me?.id
                val style = SpanStyle(accent, fontWeight = FontWeight.SemiBold, background = C.go.copy(alpha = if (mine) 0.35f else 0.14f))
                if (user == null) withStyle(style) { append("@everyone") }
                else withLink(LinkAnnotation.Clickable("user", TextLinkStyles(style)) { Store.sheet = Sheet.Profile(user.id) }) { append("@${user.displayName}") }
            }
        }
    }
}

@Composable
fun MarkdownText(text: String, size: Int = 16, held: (() -> Unit)? = null) {
    var shown by remember { mutableStateOf(false) }
    val styler = Styler(C.field, C.soft, C.accentText, shown) { shown = true }
    val base = TextStyle(fontSize = size.sp, lineHeight = (size * 1.4f).sp)
    @Composable
    fun Rich(parts: List<Markdown.Inline>, style: TextStyle, modifier: Modifier = Modifier, emoji: Float = size.toFloat()) {
        val styled = styler.style(parts)
        Text(styled, modifier, style = style, inlineContent = inlineEmoji(styler.used, emoji))
    }
    Column(if (held == null) Modifier else Modifier.onHold(held), Arrangement.spacedBy(5.dp)) {
        for (block in remember(text) { Markdown.blocks(text) }) when (block) {
            is Markdown.Block.Jumbo -> Text(block.text, fontSize = 40.sp, lineHeight = 48.sp)
            is Markdown.Block.Text -> {
                val onlyEmoji = block.text.size <= 20 && block.text.all { (it is Markdown.Inline.Emoji && Store.emoji(it.name) != null) || (it is Markdown.Inline.Text && it.text.isBlank()) }
                if (onlyEmoji) Rich(block.text, base.copy(lineHeight = 48.sp), emoji = 32f) else Rich(block.text, base)
            }
            is Markdown.Block.Small -> {
                val little = size * 0.82f
                Rich(block.text, TextStyle(color = C.soft, fontSize = little.sp, lineHeight = (little * 1.45f).sp), emoji = little)
            }
            is Markdown.Block.Heading -> {
                val big = listOf(24, 20, 17)[block.level - 1]
                Rich(block.text, TextStyle(fontSize = big.sp, lineHeight = (big * 1.3f).sp, fontWeight = FontWeight.Bold), emoji = big.toFloat())
            }
            is Markdown.Block.Quote -> Row(Modifier.height(IntrinsicSize.Min), Arrangement.spacedBy(10.dp)) {
                Box(Modifier.width(3.dp).fillMaxHeight().clip(CircleShape).background(C.soft.copy(alpha = 0.5f)))
                Rich(block.text, base)
            }
            is Markdown.Block.Code -> SelectionContainer {
                Text(block.text, Modifier.clip(RoundedCornerShape(8.dp)).background(C.field).horizontalScroll(rememberScrollState()).padding(10.dp), style = Mono, softWrap = false)
            }
            is Markdown.Block.Items -> Column {
                block.items.forEachIndexed { i, item ->
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(if (block.ordered) "${block.start + i}." else "•", color = C.soft, style = base)
                        Rich(item, base)
                    }
                }
            }
        }
    }
}

/** Notices a long press before links do, since they'd otherwise keep it to themselves. */
private fun Modifier.onHold(run: () -> Unit) = pointerInput(Unit) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val ended = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
            do {
                val change = awaitPointerEvent(PointerEventPass.Initial).changes.find { it.id == down.id }
            } while (change != null && change.pressed && (change.position - down.position).getDistance() < viewConfiguration.touchSlop)
        }
        if (ended != null) return@awaitEachGesture
        run()
        // Letting go shouldn't open the link.
        do {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            event.changes.forEach { it.consume() }
        } while (event.changes.any { it.pressed })
    }
}

// Messages

@Composable
fun AuthorPicture(m: Message, size: Int = 40) {
    if (m.webhook != null) Picture(m.webhook.name, m.webhook.name, m.webhook.avatarUrl, size.dp) else Avatar(Store.users[m.authorId], size.dp)
}

@Composable
fun AuthorName(m: Message, modifier: Modifier = Modifier) = Row(modifier, Arrangement.spacedBy(5.dp), Alignment.CenterVertically) {
    val user = Store.users[m.authorId]
    Bold(m.webhook?.name ?: user?.displayName ?: "Unknown", Modifier.weight(1f, fill = false))
    if (m.webhook != null) Tag("Webhook") else if (user?.isBot == true) Tag("Bot")
}

@Composable
fun MessageRow(m: Message, head: Boolean, modifier: Modifier) {
    if (m.system != null) return EventRow(m, modifier)
    val haptics = LocalHapticFeedback.current
    val latest by rememberUpdatedState(m)
    fun options() {
        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        Store.sheet = Sheet.Options(latest)
    }
    val pinged = Store.me?.id in m.mentions
    val pull = remember { Animatable(0f) }
    Column(
        Modifier.fillMaxWidth().background(if (pinged) C.go.copy(alpha = 0.12f) else Color.Transparent).then(modifier)
            .combinedClickable(
                interactionSource = null, indication = null, onLongClickLabel = "Message options",
                onLongClick = ::options,
            ) {}
            .swipeLeft(pull) {
                Store.editing = null
                Store.replyingTo[latest.channelId] = latest
            }
            .padding(14.dp, if (head) 10.dp else 2.dp, 14.dp, 2.dp),
    ) {
        if (m.replyTo != null || m.replyDeleted) Reply(m)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (head) Box(Modifier.quietClick { if (m.webhook == null) Store.sheet = Sheet.Profile(m.authorId) }) { AuthorPicture(m) } else Spacer(Modifier.width(40.dp))
            Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
                if (head) Row(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
                    AuthorName(m, Modifier.weight(1f, fill = false).quietClick { if (m.webhook == null) Store.sheet = Sheet.Profile(m.authorId) })
                    Soft(DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(m.createdAt)), size = 12)
                    if (m.pinned) Icon(Ico.Pin, "Pinned", Modifier.size(13.dp), tint = C.soft)
                }
                m.forwarded?.let { from ->
                    Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Ico.Forward, null, Modifier.size(13.dp), tint = C.soft)
                        Soft("Forwarded from ${from.authorId?.let { Store.users[it]?.displayName } ?: from.name}", size = 13, lines = 1)
                    }
                }
                // Links swallow long presses, so messages with one listen for them first.
                if (m.content.isNotEmpty()) MessageText(m.content, m, held = if ("://" in m.content || '@' in m.content) ::options else null)
                if (m.editedAt != null) Soft("edited", size = 11)
                for (code in remember(m.content) { invitesIn(m.content) }) InviteCard(code)
                m.attachments.forEach { AttachmentView(it, m) }
                m.embeds.forEach { EmbedCard(it, m) }
                m.previews.forEach { if (!it.isPicture) EmbedCard(it, m) }
                if (m.reactions.isNotEmpty()) Reactions(m)
            }
        }
    }
}

/** Dragging something left past a point runs `act`. Scrolling up and down carries on as usual. */
@Composable
private fun Modifier.swipeLeft(pull: Animatable<Float, AnimationVector1D>, act: () -> Unit): Modifier {
    val haptics = LocalHapticFeedback.current
    val moves = rememberCoroutineScope()
    val icon = rememberVectorPainter(Ico.Reply)
    val soft = C.soft
    val strong = C.accentText
    return pointerInput(Unit) {
        val far = 56.dp.toPx()
        var at = 0f
        fun settle() {
            at = 0f
            moves.launch { pull.animateTo(0f) }
        }
        detectHorizontalDragGestures(
            onDragStart = { at = 0f },
            onDragEnd = {
                if (at <= -far) act()
                settle()
            },
            onDragCancel = ::settle,
        ) { change, amount ->
            change.consume()
            val next = (at + amount).coerceIn(-80.dp.toPx(), 0f)
            if (next <= -far && at > -far) haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            at = next
            moves.launch { pull.snapTo(next) }
        }
    }.drawWithContent {
        val by = pull.value
        val far = 56.dp.toPx()
        if (by < 0) translate(size.width - 42.dp.toPx(), (size.height - 22.dp.toPx()) / 2) {
            with(icon) { draw(Size(22.dp.toPx(), 22.dp.toPx()), min(1f, -by / far), ColorFilter.tint(if (by <= -far) strong else soft)) }
        }
        translate(by) { this@drawWithContent.drawContent() }
    }
}

private fun eventIcon(system: String?) = when (system) {
    "pin" -> Ico.Pin
    "add" -> Ico.AddPerson
    "name" -> Ico.Edit
    "icon" -> Ico.Image
    "remove" -> Ico.RemovePerson
    "call" -> Ico.Phone
    else -> Ico.Enter
}

/** Something that happened, such as someone joining. */
@Composable
private fun EventRow(m: Message, modifier: Modifier) = Row(
    modifier.fillMaxWidth().combinedClickable(
        onLongClickLabel = "Message options", onLongClick = { Store.sheet = Sheet.Options(m) },
    ) { if (m.system == "pin") m.replyTo?.let { Store.jumpTo = it.id } else Store.sheet = Sheet.Profile(m.authorId) }.padding(14.dp, 6.dp),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Box(Modifier.width(40.dp), Alignment.Center) { Icon(eventIcon(m.system), null, Modifier.size(18.dp), tint = C.accentText) }
    Text(
        buildAnnotatedString {
            withStyle(SpanStyle(C.ink, fontWeight = FontWeight.SemiBold)) { append(Store.name(m.authorId)) }
            append(" ${m.content}  ")
            withStyle(SpanStyle(fontSize = 12.sp)) { append(DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(m.createdAt))) }
        },
        Modifier.weight(1f), color = C.soft, fontSize = 15.sp,
    )
}

@Composable
private fun Reply(m: Message) = Row(
    Modifier.padding(start = 52.dp, bottom = 3.dp).quietClick { m.replyTo?.let { Store.jumpTo = it.id } },
    Arrangement.spacedBy(6.dp), Alignment.CenterVertically,
) {
    Icon(Ico.Reply, null, Modifier.size(13.dp), tint = C.soft)
    val r = m.replyTo
    if (r == null) return@Row Text("Original message was deleted", color = C.soft, fontSize = 13.sp, fontStyle = FontStyle.Italic)
    val text = Markdown.plain(r.content).ifEmpty { if (r.hasAttachments) "Sent a file" else "Sent a message" }
    Bold(r.webhookName ?: Store.name(r.authorId), size = 13, color = C.soft)
    EmojiText(text, color = C.soft, size = 13, lines = 1)
}

@Composable
private fun Reactions(m: Message) = FlowRow(Modifier.padding(top = 2.dp), Arrangement.spacedBy(6.dp), Arrangement.spacedBy(6.dp)) {
    for (r in m.reactions) {
        val mine = Store.me?.id in r.userIds
        Row(
            Modifier.height(32.dp).clip(CircleShape).background(if (mine) C.go.copy(alpha = 0.22f) else C.field)
                .border(1.dp, if (mine) C.go else Color.Transparent, CircleShape)
                .clickable { Store.react(m, r.emoji) }
                .semantics(mergeDescendants = true) { contentDescription = "${r.emoji}, ${r.userIds.joinToString(", ") { Store.name(it) }}" }
                .padding(horizontal = 10.dp),
            Arrangement.spacedBy(5.dp), Alignment.CenterVertically,
        ) {
            EmojiView(r.emoji, 16)
            Text("${r.userIds.size}", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
fun PendingRow(channelId: String, p: Pending) = Row(
    Modifier.fillMaxWidth().alpha(if (p.error == null) 0.6f else 1f).padding(14.dp, 8.dp), Arrangement.spacedBy(12.dp),
) {
    Avatar(Store.me)
    Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
            Bold(Store.me?.displayName ?: "")
            if (p.error == null) Soft("Sending", size = 12)
        }
        if (p.content.isNotEmpty()) MessageText(p.content)
        for (a in p.attachments) Soft(a.name, size = 13)
        if (p.error != null) {
            ErrorText(p.error)
            Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                LinkButton("Try again") { Store.deliver(channelId, p.nonce) }
                LinkButton("Discard", color = C.dangerText) { Store.dropPending(channelId, p.nonce) }
            }
        }
    }
}

// Files

@Composable
fun AttachmentView(a: Attachment, m: Message?, broken: (() -> Unit)? = null, tile: DpSize? = null) {
    val haptics = LocalHapticFeedback.current
    fun hold() {
        if (m == null) return
        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        Store.sheet = Sheet.File(a, m)
    }
    // Reserves the right space before a picture loads, so the chat doesn't jump.
    val w = a.width ?: 0
    val h = a.height ?: 0
    val scale = if (w > 0 && h > 0) minOf(1f, 270f / w, 320f / h) else 0f
    val size = if (tile != null) Modifier.size(tile) else if (scale > 0) Modifier.size(maxOf(60f, w * scale).dp, maxOf(44f, h * scale).dp) else Modifier.size(260.dp, 180.dp)
    val frame = size.clip(RoundedCornerShape(10.dp)).background(C.field).combinedClickable(onClickLabel = "Open", onLongClickLabel = "File options", onLongClick = ::hold) { Store.viewer = a }
    when {
        a.isImage -> Box {
            val link = a.link
            GifPicture(
                a.videoUrl, Store.media(if (a.type == "image/gif") a.url else a.thumbUrl ?: a.url), a.name, frame,
                loaded = { width, height -> if (link != null && w == 0 && width > 0 && height > 0) linkedSizes[link] = width to height },
                failed = broken,
            ) { failed -> if (failed) Soft(a.name, Modifier.padding(8.dp), 13) }
            if (m != null) Favorites.from(a)?.let { FavoriteButton(it, Modifier.align(Alignment.TopEnd)) }
        }
        a.isVideo -> Box(frame.semantics(mergeDescendants = true) { contentDescription = "Play ${a.name}" }, Alignment.Center) {
            var image by remember { mutableStateOf<Bitmap?>(null) }
            var poster by remember { mutableStateOf(Store.media(a.thumbUrl)) }
            LaunchedEffect(a.id, poster) {
                if (poster != null || a.isPlayer) return@LaunchedEffect
                val found = Store.media(a.url)?.let { Files.videoFrame(a.id, it) }
                image = found
                if (found == null) broken?.invoke()
                else if (a.link != null && w == 0) linkedSizes[a.link] = found.width to found.height
            }
            if (poster != null) RemoteImage(poster, null, Modifier.fillMaxSize(), failed = { poster = null }) {}
            image?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
            Box(Modifier.size(54.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)), Alignment.Center) { Icon(Ico.Play, null, tint = Color.White) }
        }
        else -> Column(Modifier.widthIn(max = 320.dp).clip(RoundedCornerShape(10.dp)).background(C.field).combinedClickable(interactionSource = null, indication = null, onLongClickLabel = "File options", onLongClick = ::hold) {}.padding(10.dp, 6.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(if (a.isAudio) Ico.Speaker else Ico.File, null, tint = C.accentText)
                Column(Modifier.weight(1f)) {
                    Text(a.name, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                    Soft(formatBytes(a.size.toDouble()), size = 13)
                }
                IconButton(Ico.Download, "Download ${a.name}") { Files.download(a) }
            }
            if (a.isAudio) Store.media(a.url)?.let { AudioPlayer(it) }
        }
    }
}

@Composable
private fun AudioPlayer(url: String) {
    var player by remember { mutableStateOf<MediaPlayer?>(null) }
    var ready by remember { mutableStateOf(false) }
    var playing by remember { mutableStateOf(false) }
    var progress by remember { mutableFloatStateOf(0f) }
    DisposableEffect(Unit) { onDispose { player?.release() } }
    LaunchedEffect(playing) {
        while (playing) {
            player?.let { if (ready && it.duration > 0) progress = it.currentPosition.toFloat() / it.duration }
            delay(250)
        }
    }
    fun toggle() {
        val current = player
        if (current == null) {
            val made = MediaPlayer()
            player = made
            playing = true
            made.setOnPreparedListener {
                ready = true
                if (playing) it.start()
            }
            made.setOnCompletionListener {
                playing = false
                progress = 0f
            }
            made.setOnErrorListener { _, _, _ ->
                playing = false
                ready = false
                made.release()
                player = null
                Store.say("Couldn't play that", bad = true)
                true
            }
            try {
                made.setDataSource(url)
                made.prepareAsync()
            } catch (e: IOException) {
                Log.w("BroApp", "Couldn't play", e)
                playing = false
            }
            return
        }
        playing = !playing
        if (ready) if (playing) current.start() else current.pause()
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(if (playing) Ico.Pause else Ico.Play, if (playing) "Pause" else "Play", run = ::toggle)
        LinearProgressIndicator({ progress }, Modifier.weight(1f), color = C.go, trackColor = C.line)
    }
}

/** A picture or video on its own, full screen. */
@Composable
fun Viewer(a: Attachment) {
    var full by remember { mutableStateOf<FullPlayer?>(null) }
    BackHandler {
        val player = full
        if (player == null) Store.viewer = null else {
            player.leave()
            full = null
        }
    }
    Box(Modifier.fillMaxSize().background(Color.Black).quietClick {}) {
        if (a.isPlayer) WebPlayer(a.url, Modifier.fillMaxSize().padding(top = 46.dp)) { full = it }
        else if (a.isVideo) VideoPlayer(a) else {
            var scale by remember { mutableFloatStateOf(1f) }
            var offset by remember { mutableStateOf(Offset.Zero) }
            GifPicture(
                a.videoUrl, Store.media(a.url), a.name,
                Modifier.fillMaxSize()
                    .pointerInput(Unit) {
                        detectTapGestures(onDoubleTap = {
                            scale = if (scale > 1f) 1f else 2.5f
                            offset = Offset.Zero
                        })
                    }
                    .pointerInput(Unit) {
                        detectTransformGestures { _, pan, zoom, _ ->
                            scale = (scale * zoom).coerceIn(1f, 6f)
                            offset = if (scale > 1f) offset + pan else Offset.Zero
                        }
                    }
                    .graphicsLayer {
                        scaleX = scale
                        scaleY = scale
                        translationX = offset.x
                        translationY = offset.y
                    },
                fill = false,
            ) { failed -> if (failed) Text("Couldn't load this picture", color = Color.White) else Spinner() }
        }
        Row(Modifier.fillMaxWidth().background(Color.Black.copy(alpha = 0.45f)), verticalAlignment = Alignment.CenterVertically) {
            IconButton(Ico.Close, "Close", tint = Color.White) { Store.viewer = null }
            Text(a.name, Modifier.weight(1f), color = Color.White, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            if (a.isPlayer) IconButton(Ico.Link, "Open in browser", tint = Color.White) { openPage((a.link ?: a.url).toUri()) }
            else IconButton(Ico.Download, "Download", tint = Color.White) { Files.download(a) }
        }
        full?.let { player -> key(player) { AndroidView({ player.view }, Modifier.fillMaxSize().background(Color.Black)) } }
    }
}

@Composable
private fun VideoPlayer(a: Attachment) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val player = remember {
        ExoPlayer.Builder(context).build().apply {
            Store.media(a.url)?.let { setMediaItem(MediaItem.fromUri(it)) }
            prepare()
            playWhenReady = true
        }
    }
    DisposableEffect(Unit) { onDispose { player.release() } }
    AndroidView({ PlayerView(it).apply { this.player = player; keepScreenOn = true } }, Modifier.fillMaxSize().padding(top = 46.dp))
}

@Composable
private fun EmbedCard(e: Embed, m: Message) {
    val color = e.color?.takeIf { Regex("#[0-9a-fA-F]{6}").matches(it) }?.let { Color(0xFF000000 or it.drop(1).toLong(16)) } ?: C.go
    // The bar is drawn rather than laid out, since pictures can't say how tall they'll be.
    Column(
        Modifier.widthIn(max = 340.dp).clip(RoundedCornerShape(8.dp)).background(C.field.copy(alpha = 0.6f))
            .drawBehind { drawRect(color, size = Size(4.dp.toPx(), size.height)) }
            .padding(start = 16.dp, top = 12.dp, end = 12.dp, bottom = 12.dp),
        Arrangement.spacedBy(6.dp),
    ) {
        if (e.parts != null) {
            for (part in e.parts) PartView(part, m)
            return@Column
        }
        if (e.site != null) Soft(e.site, size = 12)
        if (e.title != null) {
            Text(
                buildAnnotatedString {
                    if (e.url != null) withLink(LinkAnnotation.Url(e.url, TextLinkStyles(SpanStyle(C.accentText)))) { append(e.title) } else append(e.title)
                },
                fontWeight = FontWeight.SemiBold,
            )
        }
        if (e.description != null) MarkdownText(e.description, 15)
        for (f in e.fields.orEmpty()) Column {
            Bold(f.name, size = 13, lines = 3)
            MarkdownText(f.value, 15)
        }
        val video = e.video
        if (video != null) AttachmentView(video, m) else if (e.imageUrl != null) {
            val shape = if ((e.imageWidth ?: 0f) > 0 && (e.imageHeight ?: 0f) > 0) e.imageWidth!! / e.imageHeight!! else null
            // Taking up the right space from the start keeps the chat from jumping.
            val space = if (shape != null) Modifier.heightIn(max = 260.dp).aspectRatio(shape.coerceIn(0.2f, 8f)) else Modifier.fillMaxWidth().height(180.dp)
            RemoteImage(e.imageUrl, null, space.clip(RoundedCornerShape(8.dp)), fill = false) {}
        }
        if (e.footer != null) Soft(e.footer, size = 12)
    }
}

/** One piece of a card's layout. */
@Composable
private fun PartView(part: EmbedPart, m: Message) {
    when (part.type) {
        "text" -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.weight(1f)) { if (part.text.isNotEmpty()) MarkdownText(part.text, 15) }
            if (part.thumbUrl != null) AttachmentView(EmbedMedia(part.thumbUrl, label = part.thumbLabel).attachment(), m, tile = DpSize(60.dp, 60.dp))
            if (part.button != null) PartButton(part.button)
        }
        "media" ->
            if (part.items.size == 1) PartMedia(part.items[0], m, null)
            // Two of them fit next to each other on the narrowest phones.
            else for (pair in part.items.chunked(2)) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for (item in pair) PartMedia(item, m, DpSize(126.dp, 96.dp))
            }
        "buttons" -> FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) { for (b in part.buttons) PartButton(b) }
        "divider" -> if (part.line) Box(Modifier.fillMaxWidth().height(1.dp).background(C.line))
    }
}

@Composable
private fun PartButton(button: EmbedButton) = Text(
    button.label,
    Modifier.clip(CircleShape).background(C.line).clickable(role = Role.Button) { openPage(button.url.toUri()) }.padding(14.dp, 8.dp),
    fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
)

@Composable
private fun PartMedia(item: EmbedMedia, m: Message, tile: DpSize?) {
    var shown by remember(item) { mutableStateOf(!item.spoiler) }
    var broken by remember(item) { mutableStateOf(false) }
    when {
        !shown -> Box(
            Modifier.size(tile ?: DpSize(240.dp, 135.dp)).clip(RoundedCornerShape(10.dp)).background(C.field).clickable(onClickLabel = "Show") { shown = true },
            Alignment.Center,
        ) { Soft("Spoiler", size = 14) }
        broken -> LinkButton(if (item.video) "Open video" else "Open picture") { openPage(item.url.toUri()) }
        else -> AttachmentView(item.attachment(linkedSizes[item.url]), m, { broken = true }, tile)
    }
}
