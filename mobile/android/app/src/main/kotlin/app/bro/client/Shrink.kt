package app.bro.client

import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.FrameDropEffect
import androidx.media3.effect.Presentation
import androidx.media3.transformer.AudioEncoderSettings
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File

/** Makes a video small enough to send. */
@OptIn(UnstableApi::class)
object Shrink {
    /** What fits in the space there is. Longer videos get a smaller picture instead of a blocky one. */
    private class Plan(seconds: Double, bytes: Double) {
        private val total = bytes * 8 / seconds
        val audio = if (total > 500_000) 96_000 else if (total > 200_000) 64_000 else 32_000
        val video = minOf(2_500_000.0, total).toInt() - audio
        val side = if (video >= 700_000) 640 else if (video >= 350_000) 480 else 360
        val fits = video >= 100_000
    }

    /** How long a video is, and its shorter side. */
    private fun measure(uri: Uri): Pair<Double, Int>? {
        val reader = MediaMetadataRetriever()
        return try {
            reader.setDataSource(App.context, uri)
            fun number(key: Int) = reader.extractMetadata(key)?.toDoubleOrNull()?.takeIf { it > 0 }
            val length = number(MediaMetadataRetriever.METADATA_KEY_DURATION) ?: return null
            val width = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH) ?: return null
            val height = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT) ?: return null
            length / 1000 to minOf(width, height).toInt()
        } catch (_: RuntimeException) {
            null
        } finally {
            reader.release()
        }
    }

    suspend fun video(uri: Uri, name: String, progress: (Float) -> Unit): File {
        val (seconds, side) = withContext(Dispatchers.IO) { measure(uri) }
            ?: throw ApiError(413, "Files can be up to 50 MB, and this video can't be shrunk")
        var room = 0.94
        repeat(4) {
            val plan = Plan(seconds, Limits.UPLOAD_BYTES * room)
            if (!plan.fits) throw ApiError(413, "That video is too long to fit in 50 MB")
            val out = Files.temporary("${name.substringBeforeLast('.')}.mp4")
            try {
                write(uri, plan, minOf(side, plan.side), out, progress)
            } catch (e: Exception) {
                out.delete()
                if (e !is ExportException) throw e
                e.printStackTrace()
                throw ApiError(0, "Couldn't shrink that video")
            }
            val size = out.length()
            if (size <= Limits.UPLOAD_BYTES) return out
            // It came out larger than asked for, so ask for less.
            out.delete()
            room *= 0.94 * Limits.UPLOAD_BYTES / size
        }
        throw ApiError(413, "Couldn't get that video under 50 MB")
    }

    private suspend fun write(uri: Uri, plan: Plan, side: Int, out: File, progress: (Float) -> Unit) = withContext(Dispatchers.Main) {
        val done = CompletableDeferred<Unit>()
        val encoders = DefaultEncoderFactory.Builder(App.context)
            .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(plan.video).build())
            .setRequestedAudioEncoderSettings(AudioEncoderSettings.Builder().setBitrate(plan.audio).build())
            .build()
        val transformer = Transformer.Builder(App.context)
            .setVideoMimeType(MimeTypes.VIDEO_H264)
            .setAudioMimeType(MimeTypes.AUDIO_AAC)
            .setEncoderFactory(encoders)
            .addListener(object : Transformer.Listener {
                override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                    done.complete(Unit)
                }

                override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                    done.completeExceptionally(exportException)
                }
            })
            .build()
        val looks = listOf<Effect>(FrameDropEffect.createDefaultFrameDropEffect(30f), Presentation.createForShortSide(side))
        val item = EditedMediaItem.Builder(MediaItem.fromUri(uri)).setEffects(Effects(listOf<AudioProcessor>(), looks)).build()
        val composition = Composition.Builder(EditedMediaItemSequence.Builder(item).build())
            // HDR would look washed out in most browsers.
            .setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
            .build()
        val holder = ProgressHolder()
        transformer.start(composition, out.path)
        try {
            while (!done.isCompleted) {
                if (transformer.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) progress(holder.progress / 100f)
                withTimeoutOrNull(250) { done.await() }
            }
            done.await()
        } finally {
            if (!done.isCompleted) transformer.cancel()
        }
    }
}
