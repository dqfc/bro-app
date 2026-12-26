package app.bro.client

import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.SoundPool
import android.util.Log
import java.io.IOException

enum class Sound { Message, Join, Leave, Mute, Unmute, Share, Unshare, Ring;

    val file get() = "${name.lowercase()}.mp3"
}

/** Plays the app's sounds. The MP3s are the same ones the website uses. */
object Sounds {
    /** One set of loaded sounds for each way of playing them. */
    private class Pool(usage: Int) {
        private val ids = mutableMapOf<Sound, Int>()
        private val ready = mutableSetOf<Int>()
        private var wanted: Int? = null
        private val pool = SoundPool.Builder().setMaxStreams(4).setAudioAttributes(attributes(usage)).build()

        init {
            pool.setOnLoadCompleteListener { _, id, status ->
                onMain {
                    if (status == 0) ready += id
                    if (wanted == id) start(id)
                }
            }
            for (sound in Sound.entries) {
                if (sound == Sound.Ring) continue
                try {
                    App.context.assets.openFd(sound.file).use { ids[sound] = pool.load(it, 1) }
                } catch (e: IOException) {
                    Log.w("BroApp", "Couldn't load ${sound.file}", e)
                }
            }
        }

        fun play(sound: Sound) {
            val id = ids[sound] ?: return
            // The first one may still be loading.
            if (id in ready) start(id) else wanted = id
        }

        private fun start(id: Int) {
            wanted = null
            if (id in ready) pool.play(id, 1f, 1f, 1, 0, 1f)
        }
    }

    private val pools = mutableMapOf<Int, Pool>()
    private var ring: MediaPlayer? = null

    private fun attributes(usage: Int) = AudioAttributes.Builder()
        .setUsage(usage)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()

    /** Media plays even on silent. The others follow the phone's own settings. */
    private fun usage(quiet: Int) = when {
        Voice.channelId != null -> AudioAttributes.USAGE_VOICE_COMMUNICATION
        Store.prefs.soundsWhenSilent -> AudioAttributes.USAGE_MEDIA
        else -> quiet
    }

    /** Loads them ahead of time, so the first one isn't late. */
    fun prepare() {
        usage(AudioAttributes.USAGE_NOTIFICATION).let { pools.getOrPut(it) { Pool(it) } }
    }

    /** `always` is for the test button, which should work with sounds off. */
    fun play(sound: Sound, always: Boolean = false) {
        if (!always && !Store.prefs.sounds) return
        val usage = usage(AudioAttributes.USAGE_NOTIFICATION)
        pools.getOrPut(usage) { Pool(usage) }.play(sound)
    }

    fun startRinging() {
        if (!Store.prefs.sounds || ring != null) return
        val player = MediaPlayer()
        try {
            player.setAudioAttributes(attributes(usage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)))
            App.context.assets.openFd(Sound.Ring.file).use { player.setDataSource(it.fileDescriptor, it.startOffset, it.length) }
            player.isLooping = true
            player.prepare()
            player.start()
            ring = player
        } catch (e: IOException) {
            Log.w("BroApp", "Couldn't ring", e)
            player.release()
        }
    }

    fun stopRinging() {
        ring?.release()
        ring = null
    }
}
