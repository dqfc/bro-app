package app.bro.client

import android.Manifest
import android.app.DownloadManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.media.ExifInterface
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.core.net.toUri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlin.math.max
import kotlin.math.roundToInt

/** A file on its way to being sent. It's always our own temporary copy. */
class PickedFile(val file: File, val name: String, val type: String, val width: Int? = null, val height: Int? = null, val preview: Bitmap? = null)

/** A part of a picture, in fractions of its width and height. */
data class CropBox(val x: Float = 0f, val y: Float = 0f, val w: Float = 1f, val h: Float = 1f) {
    enum class Corner(val left: Boolean, val top: Boolean) { TopLeft(true, true), TopRight(false, true), BottomLeft(true, false), BottomRight(false, false) }

    fun moved(dx: Float, dy: Float) = copy(x = (x + dx).coerceIn(0f, max(0f, 1 - w)), y = (y + dy).coerceIn(0f, max(0f, 1 - h)))

    /** Drags one corner by this much. The opposite corner stays where it is. */
    fun dragged(corner: Corner, dx: Float, dy: Float, ratio: Float?, least: Float): CropBox {
        val roomW = if (corner.left) x + w else 1 - x
        val roomH = if (corner.top) y + h else 1 - y
        var newW = (w + if (corner.left) -dx else dx).coerceIn(minOf(least, roomW), roomW)
        var newH = (h + if (corner.top) -dy else dy).coerceIn(minOf(least, roomH), roomH)
        if (ratio != null) {
            newW = minOf(max(newW, newH * ratio), roomW, roomH * ratio)
            newH = newW / ratio
        }
        return CropBox(if (corner.left) x + w - newW else x, if (corner.top) y + h - newH else y, newW, newH)
    }

    companion object {
        /** The largest centred box. `ratio` is the box's width over its height, both as fractions. */
        fun centred(ratio: Float): CropBox {
            val w = minOf(1f, ratio)
            val h = minOf(1f, 1 / ratio)
            return CropBox((1 - w) / 2, (1 - h) / 2, w, h)
        }
    }
}

object Files {
    fun temporary(name: String): File {
        val folder = File(App.context.cacheDir, "files/${UUID.randomUUID()}").apply { mkdirs() }
        return File(folder, name.replace('/', '-').ifEmpty { "file" })
    }

    /** Copies left over from last time. */
    fun tidy() {
        File(App.context.cacheDir, "files").deleteRecursively()
    }

    private fun typeOf(name: String): String =
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

    private class About(val name: String, val type: String, val size: Long)

    private fun about(uri: Uri): About {
        val resolver = App.context.contentResolver
        var name = ""
        var size = 0L
        resolver.query(uri, null, null, null, null)?.use {
            if (it.moveToFirst()) {
                it.getColumnIndex(OpenableColumns.DISPLAY_NAME).let { i -> if (i >= 0) name = it.getString(i) ?: "" }
                it.getColumnIndex(OpenableColumns.SIZE).let { i -> if (i >= 0) size = it.getLong(i) }
            }
        }
        val type = resolver.getType(uri) ?: typeOf(name)
        if (!name.contains('.')) MimeTypeMap.getSingleton().getExtensionFromMimeType(type)?.let { name = "${name.ifEmpty { "file" }}.$it" }
        return About(name, type, size)
    }

    private fun keep(uri: Uri, name: String): File {
        val file = temporary(name)
        val input = App.context.contentResolver.openInputStream(uri) ?: throw IOException("No data")
        input.use { from -> file.outputStream().use { from.copyTo(it) } }
        return file
    }

    /** Gets a file ready to send, in a format everyone's device can open. */
    suspend fun prepare(uri: Uri, shrinking: (Float) -> Unit = {}): PickedFile = withContext(Dispatchers.IO) {
        try {
            val about = about(uri)
            var type = about.type
            val video = type.startsWith("video/")
            var file: File
            if (about.size > Limits.UPLOAD_BYTES) {
                if (!video) throw ApiError(413, "Files can be up to 50 MB")
                // Straight from the original, since there may not be room for a copy.
                file = Shrink.video(uri, about.name, shrinking)
                type = "video/mp4"
            } else {
                file = keep(uri, about.name)
                // Some apps don't say how large a file is.
                if (video && file.length() > Limits.UPLOAD_BYTES) {
                    val large = file
                    file = Shrink.video(large.toUri(), about.name, shrinking)
                    large.delete()
                    type = "video/mp4"
                }
            }
            if (type == "image/heic" || type == "image/heif") {
                val image = picture(file, 4096) ?: throw IOException("Unreadable picture")
                val jpeg = temporary("${file.nameWithoutExtension}.jpg")
                save(image, jpeg)
                return@withContext PickedFile(jpeg, jpeg.name, "image/jpeg", image.width, image.height, small(image))
            }
            when {
                type.startsWith("image/") -> {
                    val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeFile(file.path, size)
                    val turned = rotation(file) % 180 != 0
                    val width = (if (turned) size.outHeight else size.outWidth).takeIf { it > 0 }
                    val height = (if (turned) size.outWidth else size.outHeight).takeIf { it > 0 }
                    PickedFile(file, file.name, type, width, height, picture(file, 240))
                }
                type.startsWith("video/") -> {
                    val frame = frame { it.setDataSource(file.path) }
                    PickedFile(file, file.name, type, frame?.width, frame?.height, frame?.let(::small))
                }
                else -> PickedFile(file, file.name, type)
            }
        } catch (e: IOException) {
            throw ApiError(0, "Couldn't read that file")
        } catch (e: SecurityException) {
            throw ApiError(0, "Couldn't read that file")
        }
    }

    private fun rotation(file: File): Int = try {
        when (ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
            ExifInterface.ORIENTATION_ROTATE_90, ExifInterface.ORIENTATION_TRANSPOSE -> 90
            ExifInterface.ORIENTATION_ROTATE_180 -> 180
            ExifInterface.ORIENTATION_ROTATE_270, ExifInterface.ORIENTATION_TRANSVERSE -> 270
            else -> 0
        }
    } catch (_: IOException) {
        0
    }

    /** Reads a picture the right way up, about as large as asked for. */
    private fun picture(file: File, side: Int): Bitmap? {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, options)
        var sample = 1
        while (max(options.outWidth, options.outHeight) / (sample * 2) >= side) sample *= 2
        val image = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return null
        val turn = rotation(file)
        if (turn == 0) return image
        return Bitmap.createBitmap(image, 0, 0, image.width, image.height, Matrix().apply { postRotate(turn.toFloat()) }, true)
    }

    private fun small(image: Bitmap): Bitmap {
        val scale = minOf(1f, 240f / max(image.width, image.height))
        return Bitmap.createScaledBitmap(image, max(1, (image.width * scale).toInt()), max(1, (image.height * scale).toInt()), true)
    }

    private fun save(image: Bitmap, file: File) = file.outputStream().use { image.compress(Bitmap.CompressFormat.JPEG, 90, it) }

    /** The first moment of a video. */
    private fun frame(open: (MediaMetadataRetriever) -> Unit): Bitmap? {
        val reader = MediaMetadataRetriever()
        return try {
            open(reader)
            reader.getFrameAtTime(0)
        } catch (_: RuntimeException) {
            null
        } finally {
            reader.release()
        }
    }

    private val frames = mutableMapOf<String, Bitmap>()

    suspend fun videoFrame(id: String, url: String): Bitmap? {
        frames[id]?.let { return it }
        val image = withContext(Dispatchers.IO) { frame { it.setDataSource(url, emptyMap()) } } ?: return null
        frames[id] = image
        return image
    }

    /** Animated GIFs would stop moving. */
    fun canCrop(file: PickedFile) = file.type.startsWith("image/") && file.type != "image/gif" && !file.type.startsWith("image/svg")

    /** A picture at about the size of the screen. */
    suspend fun view(file: PickedFile): Bitmap? = withContext(Dispatchers.IO) { picture(file.file, 1200) }

    /** Cuts the box out of a picture, and shrinks it to fit. */
    suspend fun cut(picked: PickedFile, box: CropBox, width: Int, height: Int): PickedFile = withContext(Dispatchers.IO) {
        // Reads no more than it needs, since large photos can run a phone out of memory.
        val side = (max(width / box.w, height / box.h) * 2).coerceAtMost(3000f).toInt()
        val image = picture(picked.file, side) ?: throw ApiError(0, "Couldn't read that picture")
        val left = (image.width * box.x).toInt()
        val top = (image.height * box.y).toInt()
        val w = (image.width * box.w).toInt().coerceIn(1, image.width - left)
        val h = (image.height * box.h).toInt().coerceIn(1, image.height - top)
        val scale = minOf(1f, width.toFloat() / w, height.toFloat() / h)
        val out = Bitmap.createBitmap(max(1, (w * scale).roundToInt()), max(1, (h * scale).roundToInt()), Bitmap.Config.ARGB_8888)
        Canvas(out).drawBitmap(image, Rect(left, top, left + w, top + h), Rect(0, 0, out.width, out.height), Paint(Paint.FILTER_BITMAP_FLAG))
        // The rest can be see-through, which JPEG can't be.
        val photo = picked.type == "image/jpeg"
        val file = temporary("${picked.file.nameWithoutExtension}.${if (photo) "jpg" else "png"}")
        if (photo) save(out, file) else file.outputStream().use { out.compress(Bitmap.CompressFormat.PNG, 100, it) }
        PickedFile(file, file.name, if (photo) "image/jpeg" else "image/png", out.width, out.height, small(out))
    }

    /** Saves a file to the phone's Downloads folder. */
    fun download(attachment: Attachment) = attempt {
        val url = Store.media(attachment.url, download = true) ?: return@attempt
        if (Build.VERSION.SDK_INT < 29 && !Permits.ask(Manifest.permission.WRITE_EXTERNAL_STORAGE)) {
            throw ApiError(0, "Bro app needs permission to save files")
        }
        App.context.getSystemService(DownloadManager::class.java).enqueue(
            DownloadManager.Request(url.toUri())
                .setTitle(attachment.name)
                .setMimeType(attachment.type)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, attachment.name.replace('/', '-'))
        )
        Store.say("Saving to your Downloads folder")
    }
}
