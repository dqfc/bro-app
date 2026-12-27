package app.bro.client

import android.content.Context
import android.util.Log
import androidx.emoji2.text.EmojiCompat
import androidx.emoji2.text.MetadataRepo
import kotlin.concurrent.thread

/**
 * Draws every emoji in the app's text as Twemoji, so they look the same on
 * every phone, new ones included.
 */
object Twemoji {
    fun setUp(context: Context) {
        EmojiCompat.init(Config(context))
    }

    private class Config(context: Context) : EmojiCompat.Config(EmojiCompat.MetadataRepoLoader { callback ->
        thread(name = "twemoji") {
            try {
                callback.onLoaded(MetadataRepo.create(context.assets, "twemoji.ttf"))
            } catch (e: Exception) {
                Log.w("BroApp", "Couldn't load Twemoji, so the phone's own emoji are used", e)
                callback.onFailed(e)
            }
        }
    }) {
        init {
            setReplaceAll(true)
            // It's off by default from Android 15, where the phone keeps its own emoji up to date.
            setUseAfterUpdatableSystemFonts(true)
        }
    }
}
