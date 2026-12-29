package app.bro.client

import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.compose.runtime.mutableStateMapOf
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** A picture or video a message links to. For a KLIPY page, where the picture is has to be looked up. */
data class LinkedImage(val link: String, val url: String, val name: String, val type: String, val klipy: KlipyPage? = null) {
    fun attachment(media: GifMedia?, size: Pair<Int, Int>?) = Attachment(
        id = link, name = name, type = type, width = media?.width ?: size?.first, height = media?.height ?: size?.second,
        url = media?.src ?: url, link = link, previewUrl = media?.previewUrl, videoUrl = media?.video, previewVideo = media?.previewVideo,
    )
}

data class KlipyPage(val kind: String, val slug: String) {
    val key get() = "$kind/$slug"
}

private val klipyLink = Regex("""https://(?:www\.)?klipy\.com/(gifs|stickers)/([\w-]+)/?(?:[?#].*)?""", RegexOption.IGNORE_CASE)
private val pictureLink = Regex("""https?://[^/]+/(?:.*/)?([^/]*\.(\w+))""", RegexOption.IGNORE_CASE)
private val pictureTypes = mapOf(
    "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "gif" to "image/gif",
    "webp" to "image/webp", "avif" to "image/avif", "bmp" to "image/bmp",
    "mp4" to "video/mp4", "m4v" to "video/mp4", "mov" to "video/quicktime", "webm" to "video/webm",
)

/** Code and spoilers, whose links are left alone. */
val hidden = Regex("""```[\s\S]*?```|`[^`\n]+`|\|\|[\s\S]+?\|\|""")

/** The pictures and videos a message links to, once each. */
fun imagesIn(text: String): List<LinkedImage> {
    if ("://" !in text) return emptyList()
    return Markdown.links(text.replace(hidden, " ")).mapNotNull { link ->
        klipyLink.matchEntire(link)?.let {
            val page = KlipyPage(it.groupValues[1].lowercase(), it.groupValues[2])
            return@mapNotNull LinkedImage(link, link, "${page.slug}.webp", "image/webp", page)
        }
        val own = Store.ownFile(link)
        if (own == null && !link.startsWith("https://", ignoreCase = true)) return@mapNotNull null
        val match = pictureLink.matchEntire(link.takeWhile { it != '?' && it != '#' }) ?: return@mapNotNull null
        val type = pictureTypes[match.groupValues[2].lowercase()] ?: return@mapNotNull null
        LinkedImage(link, own?.first ?: link, Uri.decode(match.groupValues[1]), type)
    }.take(5)
}

/** What to call a message that's only a link to a picture or video. */
fun onlyImage(text: String): String? {
    val image = imagesIn(text).singleOrNull()?.takeIf { it.link == text.trim() } ?: return null
    if (image.type.startsWith("video/")) return "Video"
    return if (image.type == "image/gif" || Klipy.owns(image.link)) "GIF" else "Picture"
}

@Serializable
data class FavoriteGif(
    /** Where the GIF is, which is also what gets sent. */
    val url: String,
    /** A smaller one for the picker. */
    val previewUrl: String? = null,
    /** The smaller one as a video, which is a much smaller file. */
    val videoUrl: String? = null,
    val width: Int? = null,
    val height: Int? = null,
)

/** What a KLIPY page shows. The videos are missing for stickers, which are see-through. */
@Serializable
data class GifMedia(
    val src: String,
    val previewUrl: String,
    val width: Int? = null,
    val height: Int? = null,
    val video: String? = null,
    val previewVideo: String? = null,
)

data class FoundGif(val slug: String, val title: String, val media: GifMedia) {
    val favorite get() = FavoriteGif("https://klipy.com/gifs/$slug", media.previewUrl, media.previewVideo, media.width, media.height)
}

/** KLIPY asks for requests to come straight from people's own devices, so these don't go through the backend. */
object Klipy {
    @Serializable
    private data class File(val url: String, val width: Int? = null, val height: Int? = null)

    @Serializable
    private data class Item(val slug: String? = null, val title: String? = null, val file: Map<String, Map<String, File>>? = null)

    @Serializable
    private data class Page(val data: List<Item> = emptyList(), @SerialName("has_next") val more: Boolean = false)

    @Serializable
    private data class Reply(val result: Boolean = false, val data: Page? = null)

    private val host = Regex("""https://(?:[\w-]+\.)*klipy\.com/.*""", RegexOption.IGNORE_CASE)
    fun owns(url: String) = host.matches(url)

    private suspend fun ask(path: String, body: String? = null): Page {
        val key = Store.klipyKey ?: throw ApiError(0, "GIFs aren't set up yet")
        val request = Request.Builder().url("https://api.klipy.com/api/v1/${escaped(key)}/$path")
        if (body != null) request.post(body.toRequestBody("application/json".toMediaType()))
        val (status, text) = try {
            Api.outside(request.build())
        } catch (e: IOException) {
            Log.w("BroApp", "Couldn't reach KLIPY", e)
            throw ApiError(0, "Can't reach KLIPY. Check your connection.")
        }
        if (status == 429) throw ApiError(429, "KLIPY has had too many searches this hour. Try again later.")
        val reply = if (status in 200..299) runCatching { json.decodeFromString<Reply>(text) }.getOrNull() else null
        if (reply?.result != true) throw ApiError(status, "KLIPY couldn't load any GIFs. Try again later.")
        return reply.data ?: Page()
    }

    private fun read(page: Page, kind: String): List<FoundGif> = page.data.mapNotNull { item ->
        // Android 8 can only play the older kind.
        val kinds = if (Build.VERSION.SDK_INT >= 28) listOf("webp", "gif") else listOf("gif")
        fun pick(size: String) = kinds.firstNotNullOfOrNull { item.file?.get(size)?.get(it) }
        val full = pick("md") ?: pick("hd")
        if (item.slug == null || full == null) return@mapNotNull null
        FoundGif(item.slug, item.title.orEmpty().ifEmpty { "GIF" }, GifMedia(
            full.url, (pick("sm") ?: full).url, full.width, full.height,
            video = item.file?.get("md")?.let { it["webm"] ?: it["mp4"] }?.url.takeIf { kind == "gifs" },
            // This one's kept with your favorites, so it has to play on every device.
            previewVideo = item.file?.get("sm")?.get("mp4")?.url.takeIf { kind == "gifs" },
        ))
    }

    suspend fun find(query: String, page: Int): Pair<List<FoundGif>, Boolean> {
        val paging = "page=$page&per_page=24"
        val got = ask(if (query.isEmpty()) "gifs/trending?$paging" else "gifs/search?$paging&q=${escaped(query)}")
        return read(got, "gifs") to got.more
    }

    // KLIPY limits how often it can be asked, so what a link leads to is kept.
    private val known by lazy { Local.load<Map<String, GifMedia>>("klipy-media", emptyMap()).toMutableMap() }
    private val asking = mutableMapOf<String, CompletableDeferred<GifMedia?>>()
    private val gone = mutableSetOf<String>()

    private fun remember(key: String, media: GifMedia) {
        if (known.size >= 300) known.clear()
        known[key] = media
        Local.save<Map<String, GifMedia>>("klipy-media", known)
    }

    fun ready(page: KlipyPage): GifMedia? = known[page.key]

    /** The picture on a KLIPY page, or nothing if it can't be found. */
    suspend fun lookUp(page: KlipyPage): GifMedia? {
        known[page.key]?.let { return it }
        if (page.key in gone || Store.klipyKey == null) return null
        // Runs on its own, so scrolling past doesn't stop it for anyone else waiting.
        return asking.getOrPut(page.key) {
            CompletableDeferred<GifMedia?>().also { answer ->
                Store.later {
                    val found = try {
                        read(ask("${page.kind}/items?slugs=${page.slug}"), page.kind).firstOrNull()?.media.also { if (it == null) gone += page.key }
                    } catch (e: Exception) {
                        Log.w("BroApp", "Couldn't look up a GIF", e)
                        null
                    }
                    if (found != null) remember(page.key, found)
                    asking.remove(page.key)
                    answer.complete(found)
                }
            }
        }.await()
    }

    /** Tells KLIPY which GIF was used, which it bases its results on. Nothing about who sent it. */
    fun shared(gif: FoundGif, query: String) {
        remember("gifs/${gif.slug}", gif.media)
        Store.later {
            try {
                ask("gifs/share/${escaped(gif.slug)}", obj("q" to query).toString())
            } catch (e: Exception) {
                Log.w("BroApp", "Couldn't tell KLIPY about that GIF", e)
            }
        }
    }
}

object Favorites {
    /** The favorite this picture would make, if it's a GIF. */
    fun from(a: Attachment): FavoriteGif? {
        val url = a.link ?: Store.link(a.url)
        return if (a.type == "image/gif" || Klipy.owns(url)) FavoriteGif(url, a.previewUrl, a.previewVideo, a.width, a.height) else null
    }

    fun has(gif: FavoriteGif) = Store.gifs.any { it.url == gif.url }

    fun set(gif: FavoriteGif, on: Boolean) = attempt {
        if (on) Api.raw("PUT", "gifs", obj("url" to gif.url, "previewUrl" to gif.previewUrl, "videoUrl" to gif.videoUrl, "width" to gif.width, "height" to gif.height))
        else Api.raw("POST", "gifs/remove", obj("url" to gif.url))
    }
}

/** How big linked pictures turned out to be, for the next time they're shown. */
val linkedSizes = mutableStateMapOf<String, Pair<Int, Int>>()
