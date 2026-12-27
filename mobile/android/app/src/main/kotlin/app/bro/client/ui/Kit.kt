package app.bro.client.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.bro.client.App
import app.bro.client.Channel
import app.bro.client.Presence
import app.bro.client.Store
import app.bro.client.User
import app.bro.client.errorText
import app.bro.client.scope
import app.bro.client.unlessCancelled
import coil3.compose.SubcomposeAsyncImage
import coil3.request.ImageRequest
import coil3.request.crossfade
import kotlinx.coroutines.launch

private val LocalDark = staticCompositionLocalOf { false }

/** Dark, with black behind everything. */
private val LocalNight = staticCompositionLocalOf { false }

/** The website's colours. */
object C {
    private val dark @Composable @ReadOnlyComposable get() = LocalDark.current
    private val night @Composable @ReadOnlyComposable get() = LocalNight.current
    val page @Composable @ReadOnlyComposable get() = if (night) Color(0xFF000000) else if (dark) Color(0xFF1F2124) else Color(0xFFFFFFFF)
    val side @Composable @ReadOnlyComposable get() = if (night) Color(0xFF0A0B0C) else if (dark) Color(0xFF191A1D) else Color(0xFFF3F4F5)
    val rail @Composable @ReadOnlyComposable get() = if (night) Color(0xFF000000) else if (dark) Color(0xFF131416) else Color(0xFFE6E8EA)
    val field @Composable @ReadOnlyComposable get() = if (night) Color(0xFF18191C) else if (dark) Color(0xFF2B2D32) else Color(0xFFECEEF0)
    val line @Composable @ReadOnlyComposable get() = if (night) Color(0xFF26282C) else if (dark) Color(0xFF33363B) else Color(0xFFDDE0E3)
    val ink @Composable @ReadOnlyComposable get() = if (dark) Color(0xFFE9EAEC) else Color(0xFF1B1D20)
    val soft @Composable @ReadOnlyComposable get() = if (dark) Color(0xFFA4A7AD) else Color(0xFF5C6168)
    val accentText @Composable @ReadOnlyComposable get() = if (dark) Color(0xFF4FDC85) else Color(0xFF0B7A3B)
    val dangerText @Composable @ReadOnlyComposable get() = if (dark) Color(0xFFFF8B8E) else Color(0xFFB9252A)
    val go = Color(0xFF25D366)
    val goInk = Color(0xFF06210F)
    val danger = Color(0xFFE5484D)
    val away = Color(0xFFF5A524)
}

@Composable
fun isDark(): Boolean = when (Store.prefs.theme) {
    "dark", "night" -> true
    "light" -> false
    else -> isSystemInDarkTheme()
}

@Composable
fun BroTheme(content: @Composable () -> Unit) {
    val dark = isDark()
    CompositionLocalProvider(LocalDark provides dark, LocalNight provides (Store.prefs.theme == "night")) {
        val base = if (dark) darkColorScheme() else lightColorScheme()
        val colors = base.copy(
            primary = C.accentText, onPrimary = if (dark) C.goInk else Color.White,
            background = C.page, onBackground = C.ink, surface = C.page, onSurface = C.ink, onSurfaceVariant = C.soft,
            surfaceContainer = C.field, surfaceContainerHigh = C.field, surfaceContainerHighest = C.field, error = C.dangerText,
        )
        MaterialTheme(colorScheme = colors) {
            CompositionLocalProvider(LocalContentColor provides C.ink, content = content)
        }
    }
}

// Running things

/** Runs an action, tracking progress and showing any error. */
class Action {
    var busy by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)

    fun run(work: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                work()
            } catch (e: Exception) {
                error = errorText(e.unlessCancelled())
            } finally {
                busy = false
            }
        }
    }
}

@Composable
fun rememberAction() = remember { Action() }

fun copy(text: String, what: String) {
    App.context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Bro app", text))
    Store.say(what)
}

fun share(text: String) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
    App.context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}

// Text and buttons

@Composable
fun Soft(text: String, modifier: Modifier = Modifier, size: Int = 14, lines: Int = Int.MAX_VALUE) =
    Text(text, modifier, color = C.soft, fontSize = size.sp, lineHeight = (size * 1.35f).sp, maxLines = lines, overflow = TextOverflow.Ellipsis)

@Composable
fun Bold(text: String, modifier: Modifier = Modifier, size: Int = 16, color: Color = Color.Unspecified, lines: Int = 1) =
    Text(text, modifier, color = color, fontWeight = FontWeight.SemiBold, fontSize = size.sp, maxLines = lines, overflow = TextOverflow.Ellipsis)

@Composable
fun ErrorText(text: String?) {
    if (text != null) Text(text, color = C.dangerText, fontSize = 14.sp)
}

/** Like clickable, but without a ripple, for whole areas. */
fun Modifier.quietClick(run: () -> Unit) = clickable(interactionSource = null, indication = null, onClick = run)

@Composable
fun IconButton(
    icon: ImageVector,
    label: String,
    modifier: Modifier = Modifier,
    tint: Color = LocalContentColor.current,
    back: Color = Color.Transparent,
    size: Dp = 46.dp,
    iconSize: Dp = 22.dp,
    enabled: Boolean = true,
    shape: Shape = CircleShape,
    run: () -> Unit,
) {
    Box(
        modifier.size(size).clip(shape).background(back).clickable(enabled = enabled, role = Role.Button, onClickLabel = null, onClick = run)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(icon, null, Modifier.size(iconSize), tint = tint) }
}

@Composable
fun BigButton(text: String, modifier: Modifier = Modifier, busy: Boolean = false, enabled: Boolean = true, run: () -> Unit) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp).alpha(if (enabled) 1f else 0.5f).clip(RoundedCornerShape(12.dp)).background(C.go)
            .clickable(enabled = enabled && !busy, role = Role.Button, onClick = run).padding(horizontal = 16.dp),
        Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(18.dp), color = C.goInk, strokeWidth = 2.dp)
        Text(text, color = C.goInk, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun SmallButton(text: String, modifier: Modifier = Modifier, strong: Boolean = false, danger: Boolean = false, enabled: Boolean = true, run: () -> Unit) {
    val back = if (danger) C.danger else if (strong) C.go else C.field
    val ink = if (danger) Color.White else if (strong) C.goInk else C.ink
    Box(
        modifier.heightIn(min = 40.dp).alpha(if (enabled) 1f else 0.5f).clip(RoundedCornerShape(10.dp)).background(back)
            .clickable(enabled = enabled, role = Role.Button, onClick = run).padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center,
    ) { Text(text, color = ink, fontWeight = FontWeight.Medium, fontSize = 14.sp) }
}

@Composable
fun LinkButton(text: String, modifier: Modifier = Modifier, color: Color = C.accentText, run: () -> Unit) =
    Text(text, modifier.clip(RoundedCornerShape(6.dp)).clickable(role = Role.Button, onClick = run).padding(vertical = 10.dp), color = color, fontWeight = FontWeight.Medium)

/** Buttons beside each other, where one is chosen. */
@Composable
fun <T> Tabs(options: List<Pair<T, String>>, chosen: T, modifier: Modifier = Modifier, pick: (T) -> Unit) {
    Row(modifier.fillMaxWidth().clip(RoundedCornerShape(11.dp)).background(C.field).padding(3.dp)) {
        for ((value, label) in options) {
            val on = value == chosen
            Box(
                Modifier.weight(1f).heightIn(min = 38.dp).clip(RoundedCornerShape(9.dp)).background(if (on) C.go else Color.Transparent)
                    .clickable(role = Role.Tab) { pick(value) }.semantics { selected = on },
                contentAlignment = Alignment.Center,
            ) { Text(label, color = if (on) C.goInk else C.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center) }
        }
    }
}

@Composable
fun Field(
    value: String,
    change: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    hint: String? = null,
    secret: Boolean = false,
    plain: Boolean = false,
    lines: Int = 1,
    keyboard: KeyboardType = KeyboardType.Text,
    fill: ContentType? = null,
    done: (() -> Unit)? = null,
) {
    Column(modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp)) {
        TextField(
            value, change,
            Modifier.fillMaxWidth().semantics { if (fill != null) contentType = fill },
            label = { Text(label) },
            singleLine = lines == 1,
            maxLines = lines,
            visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = KeyboardOptions(
                capitalization = if (plain || secret) KeyboardCapitalization.None else KeyboardCapitalization.Sentences,
                autoCorrectEnabled = !plain && !secret,
                keyboardType = if (secret) KeyboardType.Password else keyboard,
                imeAction = if (done != null) ImeAction.Done else if (lines == 1) ImeAction.Next else ImeAction.Default,
            ),
            keyboardActions = if (done != null) KeyboardActions(onDone = { done() }) else KeyboardActions.Default,
            shape = RoundedCornerShape(10.dp),
            colors = TextFieldDefaults.colors(
                focusedContainerColor = C.field, unfocusedContainerColor = C.field,
                focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, disabledIndicatorColor = Color.Transparent,
                focusedLabelColor = C.soft, unfocusedLabelColor = C.soft, cursorColor = C.accentText,
            ),
        )
        if (hint != null) Soft(hint, Modifier.padding(start = 4.dp), 13)
    }
}

/** A titled group of settings. */
@Composable
fun Section(title: String? = null, note: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
        if (title != null) Bold(title, size = 15)
        content()
        if (note != null) Soft(note, size = 13)
    }
}

/** A row that does something when pressed. */
@Composable
fun Line(icon: ImageVector?, text: String, note: String? = null, danger: Boolean = false, end: @Composable RowScope.() -> Unit = {}, run: () -> Unit) {
    val color = if (danger) C.dangerText else C.ink
    Row(
        Modifier.fillMaxWidth().heightIn(min = 50.dp).clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClick = run).padding(horizontal = 6.dp, vertical = 6.dp),
        Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
    ) {
        if (icon != null) Icon(icon, null, Modifier.size(22.dp), tint = if (danger) color else C.soft)
        Column(Modifier.weight(1f)) {
            Text(text, color = color)
            if (!note.isNullOrEmpty()) Soft(note, size = 13)
        }
        end()
    }
}

@Composable
fun Toggle(text: String, on: Boolean, enabled: Boolean = true, change: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).alpha(if (enabled) 1f else 0.5f).quietClick { if (enabled) change(!on) },
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        Text(text, Modifier.weight(1f))
        Switch(on, change, enabled = enabled, colors = SwitchDefaults.colors(checkedTrackColor = C.go, checkedThumbColor = C.goInk))
    }
}

/** One choice out of several. */
@Composable
fun <T> Choice(title: String, options: List<Pair<T, String>>, chosen: T, enabled: Boolean = true, pick: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).alpha(if (enabled) 1f else 0.5f).clip(RoundedCornerShape(10.dp)).clickable(enabled = enabled) { open = true },
            Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
        ) {
            Text(title, Modifier.weight(1f))
            Soft(options.find { it.first == chosen }?.second ?: "$chosen", size = 15)
            Icon(Ico.ChevronDown, null, Modifier.size(18.dp), tint = C.soft)
        }
        Box(Modifier.align(Alignment.BottomEnd)) {
            Menu(open, { open = false }, options.map { (value, label) -> MenuItem(if (value == chosen) Ico.Check else null, label) { pick(value) } })
        }
    }
}

class MenuItem(val icon: ImageVector?, val label: String, val danger: Boolean = false, val run: () -> Unit)

@Composable
fun Menu(open: Boolean, close: () -> Unit, items: List<MenuItem>) {
    androidx.compose.material3.DropdownMenu(open, close, containerColor = C.field) {
        for (item in items) {
            val color = if (item.danger) C.dangerText else C.ink
            androidx.compose.material3.DropdownMenuItem(
                text = { Text(item.label, color = color, fontSize = 15.sp) },
                leadingIcon = item.icon?.let { { Icon(it, null, Modifier.size(20.dp), tint = color) } },
                onClick = {
                    close()
                    item.run()
                },
            )
        }
    }
}

@Composable
fun Empty(icon: ImageVector, title: String, text: String, modifier: Modifier = Modifier, extra: @Composable () -> Unit = {}) {
    Column(modifier.fillMaxWidth().padding(32.dp), Arrangement.spacedBy(10.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
        Icon(icon, null, Modifier.size(38.dp), tint = C.soft)
        Bold(title, size = 19, lines = 3)
        Text(text, color = C.soft, textAlign = TextAlign.Center)
        extra()
    }
}

// Pictures

/** A picture from the internet. The ticket in our own links changes, so it's left out of what it's saved as. */
@Composable
fun RemoteImage(
    url: String?,
    label: String?,
    modifier: Modifier = Modifier,
    fill: Boolean = true,
    loaded: ((width: Int, height: Int) -> Unit)? = null,
    failed: (() -> Unit)? = null,
    fallback: @Composable (failed: Boolean) -> Unit,
) {
    if (url == null) return Box(modifier, Alignment.Center) { fallback(true) }
    val key = url.substringBefore("?t=")
    SubcomposeAsyncImage(
        ImageRequest.Builder(LocalContext.current).data(url).memoryCacheKey(key).diskCacheKey(key).crossfade(true).build(),
        label, modifier,
        contentScale = if (fill) ContentScale.Crop else ContentScale.Fit,
        loading = { Box(Modifier, Alignment.Center) { fallback(false) } },
        error = { Box(Modifier, Alignment.Center) { fallback(true) } },
        onSuccess = { loaded?.invoke(it.result.image.width, it.result.image.height) },
        onError = { failed?.invoke() },
    )
}

/** Someone's picture, or their initials on a colour that's always theirs. */
@Composable
fun Picture(id: String, name: String, url: String?, size: Dp, modifier: Modifier = Modifier, round: Boolean = false) {
    val hues = listOf(32f, 352f, 268f, 214f, 176f, 142f, 20f, 300f)
    val hue = hues[(id.hashCode().toUInt() % 8u).toInt()]
    val initials = name.split(" ").filter { it.isNotEmpty() }.take(2).joinToString("") { String(Character.toChars(it.codePointAt(0))) }.uppercase()
    RemoteImage(Store.media(url), null, modifier.size(size).clip(RoundedCornerShape(size * if (round) 0.5f else 0.36f))) {
        Box(Modifier.size(size).background(Color.hsv(hue, 0.55f, 0.62f)).clearAndSetSemantics {}, Alignment.Center) {
            Text(initials, color = Color.White, fontWeight = FontWeight.Bold, fontSize = (size.value * 0.38f).sp, lineHeight = (size.value * 0.4f).sp)
        }
    }
}

/** A group's picture, or the first other person's if it has none. */
@Composable
fun DmPicture(channel: Channel, size: Dp = 40.dp, presence: Boolean = false) {
    if (channel.iconUrl != null) Picture(channel.id, Store.title(channel), channel.iconUrl, size)
    else Avatar(Store.users[Store.others(channel).firstOrNull()], size, presence = presence && !channel.isGroup)
}

@Composable
fun Avatar(user: User?, size: Dp = 40.dp, modifier: Modifier = Modifier, presence: Boolean = false) {
    Box(modifier) {
        Picture(user?.id ?: "?", user?.displayName ?: "?", user?.avatarUrl, size)
        if (presence && user != null) StatusDot(Store.status(user.id), Modifier.align(Alignment.BottomEnd).offset(3.dp, 3.dp), if (size > 60.dp) 27.dp else 16.dp)
    }
}

@Composable
fun StatusDot(status: Presence, modifier: Modifier = Modifier, size: Dp = 16.dp) {
    val color = when (status) {
        Presence.Online -> C.go
        Presence.Idle -> C.away
        Presence.Dnd -> C.danger
        Presence.Bro -> Color(0xFF9B51E0)
        Presence.Offline -> Color.Gray
    }
    Box(
        modifier.size(size).clip(CircleShape).background(C.page).padding(size * 0.16f).clip(CircleShape).background(color).semantics { contentDescription = status.label },
        Alignment.Center,
    ) { if (status == Presence.Dnd) Box(Modifier.size(size * 0.38f, size * 0.14f).clip(CircleShape).background(Color.White)) }
}

@Composable
fun Badge(count: Int, modifier: Modifier = Modifier) {
    if (count <= 0) return
    Box(modifier.defaultMinSize(19.dp, 19.dp).clip(CircleShape).background(C.danger).padding(horizontal = 5.dp), Alignment.Center) {
        Text(if (count > 99) "99+" else "$count", color = Color.White, fontSize = 11.sp, lineHeight = 14.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
fun Tag(text: String) = Text(
    text, Modifier.clip(RoundedCornerShape(4.dp)).background(C.go).padding(horizontal = 5.dp, vertical = 1.dp),
    color = C.goInk, fontSize = 11.sp, lineHeight = 14.sp, fontWeight = FontWeight.Bold,
)

/** One person in a list. */
@Composable
fun PersonRow(user: User, note: String?, modifier: Modifier = Modifier, presence: Boolean = true, click: (() -> Unit)? = null, end: @Composable RowScope.() -> Unit = {}) {
    Row(
        modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).then(if (click != null) Modifier.clickable(onClick = click) else Modifier).padding(6.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        Avatar(user, 40.dp, presence = presence)
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(user.displayName, Modifier.weight(1f, fill = false), fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (user.isBot) Tag("Bot")
            }
            if (!note.isNullOrEmpty()) EmojiText(note, color = C.soft, size = 13, lines = 1)
        }
        end()
    }
}

@Composable
fun Spinner(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().padding(16.dp), Alignment.Center) {
    CircularProgressIndicator(Modifier.size(26.dp), color = C.accentText, strokeWidth = 3.dp)
}

val Mono = TextStyle(fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace, fontSize = 13.sp, lineHeight = 18.sp)
