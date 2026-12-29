package app.bro.client.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.staggeredgrid.LazyVerticalStaggeredGrid
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridCells
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridItemSpan
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import app.bro.client.FavoriteGif
import app.bro.client.Favorites
import app.bro.client.FoundGif
import app.bro.client.GifMedia
import app.bro.client.Klipy
import app.bro.client.LinkedImage
import app.bro.client.Message
import app.bro.client.Store
import app.bro.client.errorText
import app.bro.client.imagesIn
import app.bro.client.linkedSizes
import app.bro.client.unlessCancelled
import kotlinx.coroutines.delay

private class GifItem(val gif: FavoriteGif, val title: String = "GIF", val found: FoundGif? = null) {
    /** Width over height, within reason. */
    val shape = if ((gif.width ?: 0) > 0 && (gif.height ?: 0) > 0) (gif.width!!.toFloat() / gif.height!!).coerceIn(0.4f, 2.5f) else 4f / 3
}

@Composable
fun GifPicker(channelId: String, close: () -> Unit) {
    var favorites by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var asked by remember { mutableStateOf("") }
    var page by remember { mutableIntStateOf(1) }
    val found = remember { mutableStateListOf<FoundGif>() }
    var more by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    // Waits for a pause in the typing.
    LaunchedEffect(query) {
        val next = query.trim()
        if (next == asked) return@LaunchedEffect
        delay(400)
        asked = next
        page = 1
    }
    LaunchedEffect(asked, page) {
        busy = true
        error = null
        if (page == 1) found.clear()
        try {
            val (gifs, next) = Klipy.find(asked, page)
            found += gifs.filter { gif -> found.none { it.slug == gif.slug } }
            more = next
        } catch (e: Exception) {
            error = errorText(e.unlessCancelled())
            more = false
        }
        busy = false
    }

    /** GIFs go straight away, leaving whatever's in the box for later. */
    fun pick(item: GifItem) {
        item.found?.let { Klipy.shared(it, asked) }
        Store.sheet = null
        Store.sendMessage(channelId, item.gif.url, emptyList(), Store.replyingTo[channelId]?.id)
        Store.replyingTo.remove(channelId)
    }

    Column {
        TopBar("GIFs", close, close = true)
        Field(query, { query = it; favorites = false }, "Search KLIPY", Modifier.padding(14.dp, 10.dp), plain = true)
        Tabs(listOf(false to if (asked.isEmpty()) "Trending" else "Results", true to "Favorites"), favorites, Modifier.padding(horizontal = 14.dp)) { favorites = it }
        val saved = Store.gifs.partition { Klipy.owns(it.url) }
        val groups = if (!favorites) listOf("" to found.map { GifItem(it.favorite, it.title, it) }) else {
            val both = saved.first.isNotEmpty() && saved.second.isNotEmpty()
            listOf((if (both) "From KLIPY" else "") to saved.first.map { GifItem(it) }, (if (both) "Other GIFs" else "") to saved.second.map { GifItem(it) })
        }
        LazyVerticalStaggeredGrid(
            StaggeredGridCells.Fixed(2), Modifier.fillMaxWidth().height(440.dp).padding(horizontal = 14.dp),
            contentPadding = PaddingValues(vertical = 12.dp), verticalItemSpacing = 8.dp, horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            for ((name, list) in groups) {
                if (name.isNotEmpty()) item(key = name, span = StaggeredGridItemSpan.FullLine) { Bold(name, Modifier.padding(vertical = 4.dp), 13, C.soft) }
                items(list.size, key = { list[it].gif.url }) { i ->
                    if (!favorites && more && !busy && i == list.size - 1) LaunchedEffect(list.size) { page++ }
                    val item = list[i]
                    Box(Modifier.fillMaxWidth().aspectRatio(item.shape)) {
                        GifPicture(
                            item.gif.videoUrl, Store.showable(item.gif.previewUrl ?: item.gif.url), "Send ${item.title}",
                            Modifier.fillMaxSize().clip(RoundedCornerShape(10.dp)).background(C.field).clickable(role = Role.Button) { pick(item) },
                        ) {}
                        FavoriteButton(item.gif, Modifier.align(Alignment.TopEnd))
                    }
                }
            }
            item(key = "end", span = StaggeredGridItemSpan.FullLine) {
                if (favorites) {
                    if (Store.gifs.isEmpty()) Soft("No favorites yet. Press the star on any GIF to keep it here.")
                } else if (error != null) ErrorText(error)
                else if (busy) Box(Modifier.fillMaxWidth().padding(16.dp), Alignment.Center) { Soft("Loading") }
                else if (found.isEmpty()) Soft("No GIFs found")
            }
        }
    }
}

@Composable
fun FavoriteButton(gif: FavoriteGif, modifier: Modifier = Modifier) {
    val on = Favorites.has(gif)
    Box(modifier.size(44.dp).clip(CircleShape).clickable(role = Role.Button) { Favorites.set(gif, !on) }, Alignment.Center) {
        Box(Modifier.size(30.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)), Alignment.Center) {
            Icon(
                if (on) Ico.StarOn else Ico.Star, if (on) "Remove from favorites" else "Add to favorites",
                Modifier.size(17.dp), tint = if (on) Color(0xFFFFD34D) else Color.White,
            )
        }
    }
}

/** What a message says, and any pictures and videos it links to. If it's only one of their links, the link itself is hidden. */
@Composable
fun MessageText(text: String, m: Message? = null, held: (() -> Unit)? = null) {
    val broken = remember { mutableStateListOf<String>() }
    val previews = m?.previews.orEmpty()
    val shown = remember(text, previews) {
        imagesIn(text) + previews.filter { it.isPicture }.map {
            if (it.videoUrl != null) LinkedImage(it.url!!, it.url, "Video.mp4", "video/mp4") else LinkedImage(it.url!!, it.url, "Picture", "image/webp")
        }
    }.filter { it.link !in broken }
    val alone = shown.size == 1 && shown[0].link == text.trim()
    if (text.isNotEmpty() && !alone) MarkdownText(text, held = held)
    for (image in shown) LinkedPicture(image, m) { broken += image.link }
}

@Composable
private fun LinkedPicture(image: LinkedImage, m: Message?, failed: () -> Unit) {
    var media by remember(image) { mutableStateOf<GifMedia?>(image.klipy?.let(Klipy::ready)) }
    if (image.klipy != null && media == null) {
        LaunchedEffect(image) {
            val found = Klipy.lookUp(image.klipy)
            if (found == null) failed() else media = found
        }
        Box(Modifier.size(260.dp, 180.dp).clip(RoundedCornerShape(10.dp)).background(C.field))
        return
    }
    AttachmentView(image.attachment(media, linkedSizes[image.link]), m, failed)
}
