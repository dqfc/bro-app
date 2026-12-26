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

/** A file on its way to being sent. It's always our own temporary copy. */
class PickedFile(val file: File, val name: String, val type: String, val width: Int? = null, val height: Int? = null, val preview: Bitmap? = null)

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

    private fun keep(uri: Uri): Pair<File, String> {
        val resolver = App.context.contentResolver
        var name = ""
        var size = 0L
        resolver.query(uri, null, null, null, null)?.use {
            if (it.moveToFirst()) {
                it.getColumnIndex(OpenableColumns.DISPLAY_NAME).let { i -> if (i >= 0) name = it.getString(i) ?: "" }
                it.getColumnIndex(OpenableColumns.SIZE).let { i -> if (i >= 0) size = it.getLong(i) }
            }
        }
        if (size > Limits.UPLOAD_BYTES) throw ApiError(413, "Files can be up to 50 MB")
        val type = resolver.getType(uri) ?: typeOf(name)
        if (!name.contains('.')) MimeTypeMap.getSingleton().getExtensionFromMimeType(type)?.let { name = "${name.ifEmpty { "file" }}.$it" }
        val file = temporary(name)
        val input = resolver.openInputStream(uri) ?: throw IOException("No data")
        input.use { from -> file.outputStream().use { from.copyTo(it) } }
        return file to type
    }

    /** Gets a file ready to send, in a format everyone's device can open. */
    suspend fun prepare(uri: Uri): PickedFile = withContext(Dispatchers.IO) {
        try {
            var (file, type) = keep(uri)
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

    /** Cuts a profile picture to a small square. Animated GIFs are left alone so they keep moving. */
    suspend fun square(uri: Uri): PickedFile {
        val picked = prepare(uri)
        if (picked.type == "image/gif") return picked
        return withContext(Dispatchers.IO) {
            val image = picture(picked.file, 512) ?: throw ApiError(0, "Couldn't read that picture")
            val side = minOf(image.width, image.height)
            val left = (image.width - side) / 2
            val top = (image.height - side) / 2
            val out = Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888)
            Canvas(out).drawBitmap(image, Rect(left, top, left + side, top + side), Rect(0, 0, 256, 256), Paint(Paint.FILTER_BITMAP_FLAG))
            // PNG keeps see-through pictures see-through.
            val file = temporary("picture.png")
            file.outputStream().use { out.compress(Bitmap.CompressFormat.PNG, 100, it) }
            PickedFile(file, "picture.png", "image/png", 256, 256)
        }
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
