package app.bro.client.ui

import android.net.Uri
import android.util.Log
import android.view.TextureView
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivity
import androidx.annotation.OptIn
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.media3.common.C as Media
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import app.bro.client.Api
import app.bro.client.App
import app.bro.client.Store
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Request

/** A GIF, as a silent video that repeats if there is one. Videos are far smaller. */
@Composable
fun GifPicture(
    video: String?,
    /** The picture to show if there's no video, or it won't play. */
    url: String?,
    label: String?,
    modifier: Modifier = Modifier,
    fill: Boolean = true,
    loaded: ((width: Int, height: Int) -> Unit)? = null,
    failed: (() -> Unit)? = null,
    fallback: @Composable (failed: Boolean) -> Unit,
) {
    var broken by remember(video) { mutableStateOf(false) }
    if (video == null || broken) return RemoteImage(url, label, modifier, fill, loaded, failed, fallback)
    var file by remember(video) { mutableStateOf(LoopFiles.ready(video)) }
    if (file == null) LaunchedEffect(video) {
        val got = LoopFiles.get(video)
        if (got == null) broken = true else file = got
    }
    Box(modifier.semantics { if (label != null) contentDescription = label }, Alignment.Center) {
        val ready = file
        if (ready == null) fallback(false) else key(ready) { Loop(ready, fill) { broken = true } }
    }
}

/** Keeps the videos on the phone, so repeating doesn't download them again. */
private object LoopFiles {
    private val folder by lazy {
        File(App.context.cacheDir, "gifs").apply {
            mkdirs()
            val old = System.currentTimeMillis() - 7 * 86_400_000L
            listFiles()?.forEach { if (it.lastModified() < old) it.delete() }
        }
    }
    private val loading = mutableMapOf<String, CompletableDeferred<File?>>()

    private fun place(link: String) =
        File(folder, MessageDigest.getInstance("SHA-256").digest(link.toByteArray()).joinToString("") { "%02x".format(it) })

    fun ready(link: String): File? = place(link).takeIf { it.exists() }

    // Runs on its own, so scrolling past doesn't stop it for anyone else waiting.
    suspend fun get(link: String): File? = ready(link) ?: loading.getOrPut(link) {
        CompletableDeferred<File?>().also { answer ->
            Store.later {
                val got = try {
                    withContext(Dispatchers.IO) { download(link) }
                } catch (e: Exception) {
                    Log.w("BroApp", "Couldn't load a GIF", e)
                    null
                }
                loading.remove(link)
                answer.complete(got)
            }
        }
    }.await()

    private fun download(link: String): File {
        val file = place(link)
        val part = File(folder, "${file.name}.part")
        Api.client.newCall(Request.Builder().url(link).build()).execute().use { res ->
            if (!res.isSuccessful) throw IOException("Got ${res.code}")
            part.outputStream().use { res.body.byteStream().copyTo(it) }
        }
        if (!part.renameTo(file)) throw IOException("Couldn't keep it")
        return file
    }
}

@OptIn(UnstableApi::class)
@Composable
private fun Loop(file: File, fill: Boolean, failed: () -> Unit) {
    val context = LocalContext.current
    val broken by rememberUpdatedState(failed)
    var shape by remember { mutableFloatStateOf(0f) }
    val player = remember {
        // Phones can only play so many videos at once with their own hardware. The rest use the processor.
        ExoPlayer.Builder(context, DefaultRenderersFactory(context).setEnableDecoderFallback(true)).build().apply {
            volume = 0f
            trackSelectionParameters = trackSelectionParameters.buildUpon().setTrackTypeDisabled(Media.TRACK_TYPE_AUDIO, true).build()
            repeatMode = Player.REPEAT_MODE_ONE
            addListener(object : Player.Listener {
                override fun onPlayerError(error: PlaybackException) {
                    Log.w("BroApp", "Couldn't play a GIF", error)
                    broken()
                }

                override fun onVideoSizeChanged(size: VideoSize) {
                    if (size.width > 0 && size.height > 0) shape = size.width * size.pixelWidthHeightRatio / size.height
                }
            })
            setMediaItem(MediaItem.fromUri(Uri.fromFile(file)))
            prepare()
        }
    }
    val lifecycle = (LocalActivity.current as? ComponentActivity)?.lifecycle
    DisposableEffect(Unit) {
        // Nothing plays while the app is out of sight.
        val watch = LifecycleEventObserver { source, _ -> player.playWhenReady = source.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) }
        lifecycle?.addObserver(watch)
        onDispose {
            lifecycle?.removeObserver(watch)
            player.release()
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize(), Alignment.Center) {
        val room = maxWidth / maxHeight
        val wide = if (shape > 0) shape else room
        val byHeight = (wide > room) == fill
        AndroidView(
            { TextureView(it).apply { isOpaque = false; player.setVideoTextureView(this) } },
            if (byHeight) Modifier.requiredSize(maxHeight * wide, maxHeight) else Modifier.requiredSize(maxWidth, maxWidth / wide),
        )
    }
}
