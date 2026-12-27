package app.bro.client.ui

import android.Manifest
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import app.bro.client.Api
import app.bro.client.ApiError
import app.bro.client.App
import app.bro.client.Attachment
import app.bro.client.Channel
import app.bro.client.ChannelType
import app.bro.client.CropBox
import app.bro.client.Files
import app.bro.client.Limits
import app.bro.client.Local
import app.bro.client.Permits
import app.bro.client.PickedFile
import app.bro.client.Sheet
import app.bro.client.Socket
import app.bro.client.Store
import app.bro.client.User
import app.bro.client.attempt
import app.bro.client.errorText
import app.bro.client.json
import app.bro.client.obj
import app.bro.client.scope
import app.bro.client.unlessCancelled
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

/** One file being added to a message. */
private class Upload {
    var name by mutableStateOf("")
    var preview by mutableStateOf<Bitmap?>(null)
    var progress by mutableStateOf(0f)
    var preparing by mutableStateOf(true)

    /** How far it is with making a large video smaller. */
    var shrinking by mutableStateOf<Float?>(null)
    var done by mutableStateOf<Attachment?>(null)
    var error by mutableStateOf<String?>(null)

    /** What was picked, so cropping again starts from the full picture. */
    var original by mutableStateOf<PickedFile?>(null)
    var box: CropBox? = null
    var job: Job? = null
}

private class Suggestion(val insert: String, val label: String, val detail: String, val user: User? = null, val emoji: String? = null)

@Composable
fun Composer(channel: Channel) {
    var field by remember { mutableStateOf(Store.draft(channel.id).let { TextFieldValue(it, TextRange(it.length)) }) }
    val uploads = remember { mutableStateListOf<Upload>() }
    var lastTyping by remember { mutableStateOf(0L) }
    val focus = remember { FocusRequester() }
    val editing = Store.editing?.takeIf { it.channelId == channel.id }
    val reply = Store.replyingTo[channel.id]

    var cropping by remember { mutableStateOf<Upload?>(null) }

    fun start(item: Upload, get: suspend () -> PickedFile) {
        item.job = scope.launch {
            try {
                val file = get()
                if (item.original == null) item.original = file
                item.name = file.name
                item.preview = file.preview
                item.preparing = false
                item.shrinking = null
                item.done = Api.upload(file) { item.progress = it }
            } catch (e: Exception) {
                item.preparing = false
                item.shrinking = null
                item.error = errorText(e.unlessCancelled())
            }
        }
    }

    fun add(uri: Uri) {
        if (uploads.size >= Limits.ATTACHMENTS) return Store.say("Up to ${Limits.ATTACHMENTS} files per message", bad = true)
        val item = Upload()
        uploads += item
        start(item) { Files.prepare(uri) { item.shrinking = it } }
    }

    // Survives Android closing the app to make room for the camera.
    var photo by rememberSaveable { mutableStateOf("") }
    val pickMedia = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(Limits.ATTACHMENTS)) { it.forEach(::add) }
    val pickFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { it.forEach(::add) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { if (it && photo.isNotEmpty()) add(photo.toUri()) }

    fun takePhoto() = attempt {
        if (!Permits.ask(Manifest.permission.CAMERA)) throw ApiError(0, "Bro app can't use your camera. Allow it in your phone's settings, under Apps.")
        val uri = FileProvider.getUriForFile(App.context, "${App.context.packageName}.files", Files.temporary("photo.jpg"))
        photo = uri.toString()
        camera.launch(uri)
    }

    LaunchedEffect(editing?.id) {
        if (editing != null) {
            field = TextFieldValue(editing.content, TextRange(editing.content.length))
            focus.requestFocus()
        } else {
            field = Store.draft(channel.id).let { TextFieldValue(it, TextRange(it.length)) }
        }
    }
    LaunchedEffect(reply?.id) { if (reply != null) focus.requestFocus() }
    DisposableEffect(Unit) { onDispose { uploads.forEach { it.job?.cancel() } } }

    val text = field.text.trim()
    val tooLong = text.length > Limits.MESSAGE_LENGTH
    val uploading = uploads.any { it.done == null && it.error == null }
    val ready = !uploading && !tooLong && (text.isNotEmpty() || uploads.any { it.done != null } || editing?.attachments?.isNotEmpty() == true)

    fun change(new: TextFieldValue) {
        val typed = new.text != field.text
        field = new
        if (editing != null || !typed) return
        Store.setDraft(channel.id, new.text)
        val now = System.currentTimeMillis()
        if (new.text.isNotEmpty() && now - lastTyping > 4000) {
            lastTyping = now
            Socket.send(obj("op" to "typing", "channelId" to channel.id))
        }
    }

    val picked = Store.pickedEmoji
    LaunchedEffect(picked) {
        if (picked == null) return@LaunchedEffect
        Store.pickedEmoji = null
        val at = field.selection
        val next = field.text.substring(0, at.min) + "$picked " + field.text.substring(at.max)
        change(TextFieldValue(next, TextRange(at.min + picked.length + 1)))
    }

    fun submit() {
        if (editing != null) {
            Store.editing = null
            if (text != editing.content) attempt { Api.raw("PATCH", "channels/${editing.channelId}/messages/${editing.id}", obj("content" to text)) }
            return
        }
        Store.sendMessage(channel.id, text, uploads.mapNotNull { it.done }, reply?.id)
        uploads.clear()
        field = TextFieldValue("")
        Store.setDraft(channel.id, "")
        Store.replyingTo.remove(channel.id)
        lastTyping = 0
    }

    cropping?.let { old ->
        val original = old.original ?: return@let
        Crop(original, start = old.box, close = { cropping = null }) { file, box ->
            cropping = null
            val index = uploads.indexOf(old)
            if (index < 0) return@Crop
            old.job?.cancel()
            // The cropped version uploads in its place.
            val item = Upload()
            item.original = original
            item.box = box
            uploads[index] = item
            start(item) { file }
        }
    }

    Column(Modifier.fillMaxWidth().background(C.page).padding(10.dp, 4.dp, 10.dp, 8.dp), Arrangement.spacedBy(6.dp)) {
        Typing(channel)
        Suggestions(channel, field) { word, insert ->
            val start = field.text.length - word.length
            val next = field.text.substring(0, start) + insert
            change(TextFieldValue(next, TextRange(next.length)))
        }
        if (editing != null) Context(Ico.Edit, "Editing your message") { Store.editing = null }
        else if (reply != null) Context(Ico.Reply, "Replying to ${reply.webhook?.name ?: Store.name(reply.authorId)}") { Store.replyingTo.remove(channel.id) }
        if (uploads.isNotEmpty()) {
            Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                for (item in uploads.toList()) UploadTile(item, crop = { cropping = item }) {
                    item.job?.cancel()
                    uploads -= item
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Bottom) {
            if (editing == null) {
                var menu by remember { mutableStateOf(false) }
                Box {
                    IconButton(Ico.Plus, "Add files", back = C.field, size = 44.dp) { menu = true }
                    Menu(menu, { menu = false }, listOfNotNull(
                        MenuItem(Ico.Image, "Photos and videos") { pickMedia.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)) },
                        MenuItem(Ico.Camera, "Take a photo") { takePhoto() },
                        if (Store.klipyKey == null) null else MenuItem(Ico.Gif, "GIFs") { Store.sheet = Sheet.Gifs(channel.id) },
                        MenuItem(Ico.Smile, "Emoji") { Store.sheet = Sheet.Emoji(channel.id) },
                        MenuItem(Ico.File, "Files") { pickFiles.launch(arrayOf("*/*")) },
                    ))
                }
            }
            val hint = if (channel.type == ChannelType.Dm) "Message ${Store.title(channel)}" else "Message #${channel.name}"
            BasicTextField(
                field, ::change,
                Modifier.weight(1f).focusRequester(focus).semantics { contentDescription = hint },
                textStyle = TextStyle(C.ink, 16.sp, lineHeight = 22.sp),
                cursorBrush = SolidColor(C.accentText),
                maxLines = 6,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            ) { inner ->
                Box(Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(22.dp)).background(C.field).padding(16.dp, 11.dp), Alignment.CenterStart) {
                    if (field.text.isEmpty()) Text(hint, color = C.soft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    inner()
                }
            }
            IconButton(
                if (editing == null) Ico.Send else Ico.Check, if (editing == null) "Send" else "Save",
                tint = if (ready) C.goInk else C.soft, back = if (ready) C.go else C.field, size = 44.dp, enabled = ready, run = ::submit,
            )
        }
        if (tooLong) ErrorText("Messages can be up to ${Limits.MESSAGE_LENGTH} characters. This one is ${text.length}.")
    }
}

@Composable
private fun Typing(channel: Channel) {
    val names = Store.typing[channel.id].orEmpty().keys.filter { it != Store.me?.id }.map { Store.name(it) }.sorted()
    if (names.isEmpty()) return
    val who = if (names.size == 1) "${names[0]} is typing" else "${names.dropLast(1).joinToString(", ")} and ${names.last()} are typing"
    Soft(if (names.size > 3) "Several people are typing" else who, Modifier.padding(start = 6.dp), 12, 1)
}

@Composable
private fun Context(icon: ImageVector, text: String, cancel: () -> Unit) = Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(C.field).padding(start = 12.dp),
    Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
) {
    Icon(icon, null, Modifier.size(16.dp), tint = C.soft)
    Bold(text, Modifier.weight(1f), 13, C.soft)
    IconButton(Ico.Close, "Cancel", tint = C.soft, size = 40.dp, iconSize = 18.dp, run = cancel)
}

@Composable
private fun UploadTile(item: Upload, crop: () -> Unit, remove: () -> Unit) = Box(Modifier.width(if (item.error == null) 88.dp else 140.dp).clip(RoundedCornerShape(9.dp)).background(C.field)) {
    Column(Modifier.padding(bottom = 6.dp), Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally) {
        Box(Modifier.fillMaxWidth().height(64.dp), Alignment.Center) {
            val preview = item.preview
            if (preview != null) Image(preview.asImageBitmap(), null, Modifier.fillMaxWidth().height(64.dp), contentScale = ContentScale.Crop)
            else Icon(Ico.File, null, tint = C.soft)
        }
        Text(
            item.error ?: if (item.shrinking != null) "Shrinking" else if (item.preparing) "Preparing" else item.name, Modifier.padding(horizontal = 6.dp),
            color = if (item.error == null) C.soft else C.dangerText, fontSize = 11.sp, lineHeight = 14.sp,
            maxLines = if (item.error == null) 1 else 4, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center,
        )
        if (item.done == null && item.error == null) LinearProgressIndicator({ item.shrinking ?: item.progress }, Modifier.fillMaxWidth().padding(horizontal = 6.dp), color = C.go, trackColor = C.line)
    }
    IconButton(Ico.Close, "Remove ${item.name}", Modifier.align(Alignment.TopEnd).padding(3.dp), Color.White, Color.Black.copy(alpha = 0.6f), 28.dp, 15.dp, run = remove)
    if (item.original?.let(Files::canCrop) == true) {
        IconButton(Ico.Crop, "Crop ${item.name}", Modifier.align(Alignment.TopStart).padding(3.dp), Color.White, Color.Black.copy(alpha = 0.6f), 28.dp, 15.dp, run = crop)
    }
}

@Composable
private fun Suggestions(channel: Channel, field: TextFieldValue, pick: (word: String, insert: String) -> Unit) {
    if (field.selection.end != field.text.length) return
    val word = field.text.takeLastWhile { !it.isWhitespace() }
    val list = suggest(channel, field.text, word)
    if (list.isEmpty()) return
    Column(Modifier.fillMaxWidth().heightIn(max = 220.dp).clip(RoundedCornerShape(12.dp)).background(C.field).verticalScroll(rememberScrollState())) {
        for (s in list) {
            Row(Modifier.fillMaxWidth().clickable { pick(word, s.insert) }.heightIn(min = 44.dp).padding(horizontal = 12.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                if (s.user != null) Avatar(s.user, 26.dp)
                if (s.emoji != null) EmojiView(s.emoji, 22)
                Bold(s.label, size = 15)
                if (s.detail.isNotEmpty()) Soft(s.detail, size = 13, lines = 1)
            }
        }
    }
}

private fun suggest(channel: Channel, text: String, word: String): List<Suggestion> {
    if (word.length < 1 || word[0] !in "/@:") return emptyList()
    val typed = word.drop(1).lowercase()
    val members = Store.members(channel).mapNotNull { Store.users[it] }
    return when {
        word[0] == '/' && word == text -> members.filter { it.isBot }.flatMap { bot ->
            bot.commands.filter { it.name.startsWith(typed) }.map { Suggestion("/${it.name} ", "/${it.name} ${it.usage}", it.description.ifEmpty { bot.displayName }, bot) }
        }
        word[0] == '@' -> members.filter { !it.disabled && (it.username.startsWith(typed) || it.displayName.lowercase().startsWith(typed)) }
            .map { Suggestion("@${it.username} ", it.displayName, "@${it.username}", it) } +
            if ("everyone".startsWith(typed) && (channel.serverId == null || Store.canManage(channel.serverId))) listOf(Suggestion("@everyone ", "@everyone", "Notify everybody here")) else emptyList()
        word[0] == ':' && word.length > 2 -> Emoji.search(typed, 6).map { Suggestion("$it ", Emoji.code(it), "", emoji = it) }
        else -> emptyList()
    }.take(8)
}

/** The same emoji list the website uses. */
object Emoji {
    @Serializable
    class Group(val name: String, val emoji: List<List<String>>)

    /** [emoji, its codes, words that find it]. Skin tones add the plain emoji and which tone it is. */
    val groups: List<Group> by lazy {
        App.context.assets.open("emoji.json").bufferedReader().use { json.decodeFromString(it.readText()) }
    }
    private val codes by lazy { groups.flatMap { it.emoji }.associate { it[0] to ":${it[1].substringBefore(' ')}:" } }

    /** Plain emoji to its skin tones, by number. */
    private val toned by lazy {
        groups.flatMap { it.emoji }.filter { it.size == 5 }.groupBy { it[3] }.mapValues { (_, all) -> all.associate { it[4] to it[0] } }
    }
    val tones = listOf("", "1", "2", "3", "4", "5")

    /** An emoji in the skin tone you picked, if it comes in any. */
    fun inTone(emoji: String, tone: String): String = toned[emoji]?.get(tone) ?: emoji

    /** What the picker shows. */
    fun grids(tone: String): List<Pair<String, List<String>>> =
        groups.map { group -> group.name to group.emoji.filter { it.size < 5 }.map { inTone(it[0], tone) } }

    /** An emoji's main code, such as :flag_cw:. Custom emoji are already codes. */
    fun code(emoji: String): String = codes[emoji] ?: emoji

    fun search(query: String, limit: Int = 60): List<String> {
        val q = query.trim().trim(':').lowercase()
        val tone = Local.load("tone", "")
        // Exact codes come first, then main codes, other codes and words that start with it, then anything containing it, then skin tones.
        val found = groups.flatMap { it.emoji }.mapNotNull { item ->
            val names = item[1].split(" ")
            when {
                q in names -> 0
                item.size == 5 -> if (q in item[1]) 5 else null
                item[1].startsWith(q) -> 1
                names.any { it.startsWith(q) } -> 2
                item[2].split(" ").any { it.startsWith(q) } -> 3
                q in item[1] || q in item[2] -> 4
                else -> null
            }?.let { it to if (item.size == 5) item[0] else inTone(item[0], tone) }
        }.sortedBy { it.first }.map { it.second }
        val custom = (Store.serversHereFirst.flatMap { it.emojis } + Store.otherEmojis).map { it.name }.filter { q in it }.map { ":$it:" }
        return (custom + found).distinct().take(limit)
    }

    val recent: List<String> get() = Local.load("emoji", listOf("👍", "❤️", "😂", "🔥")).filter { !it.startsWith(":") || Store.emoji(it) != null }
    fun used(emoji: String) = Local.save("emoji", (listOf(emoji) + recent.filter { it != emoji }).take(16))
}
