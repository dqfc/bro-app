package app.bro.client

import android.content.Context
import androidx.core.content.edit
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.net.URI

val json = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
}

/** Small values kept on this phone. The app opts out of backups, so they stay here. */
object Local {
    val prefs by lazy { App.context.getSharedPreferences("bro", Context.MODE_PRIVATE) }

    inline fun <reified T> load(key: String, fallback: T): T {
        val text = prefs.getString(key, null) ?: return fallback
        return runCatching { json.decodeFromString<T>(text) }.getOrDefault(fallback)
    }

    inline fun <reified T> save(key: String, value: T?) =
        prefs.edit { if (value == null) remove(key) else putString(key, json.encodeToString(value)) }
}

/** An account that's signed in on this phone. */
@Serializable
data class Account(val id: String, val username: String, val displayName: String, val avatarUrl: String? = null, val token: String)

/** Where the app connects, and who as. */
object Session {
    private var cached: String? = null
    private var loaded = false

    /** Set when the app is built. Empty if nobody told the build. */
    val server: String
        get() = Local.load("server", "").ifEmpty { BuildConfig.SERVER.takeIf { it.startsWith("http") } ?: "" }

    fun setServer(address: String) {
        val trimmed = address.trim()
        val full = if (Regex("^https?://").containsMatchIn(trimmed)) trimmed else "https://$trimmed"
        val uri = runCatching { URI(full) }.getOrNull()
        val host = uri?.host
        if (host == null || (!host.contains(".") && host != "localhost")) throw ApiError(0, "That doesn't look like a web address")
        Local.save("server", "${uri.scheme}://$host${if (uri.port > 0) ":${uri.port}" else ""}")
    }

    var token: String?
        get() {
            if (!loaded) {
                cached = Local.load<String?>("token", null)
                loaded = true
            }
            return cached
        }
        set(value) {
            cached = value
            loaded = true
            Local.save("token", value)
        }
}

@Serializable
data class Prefs(
    val theme: String = "system",
    val sounds: Boolean = true,
    /** Play sounds even when the phone is on silent. */
    val soundsWhenSilent: Boolean = true,
    val notifications: Boolean = true,
    val noiseSuppression: Boolean = true,
    val echoCancellation: Boolean = true,
    /** Per person playback volume, 0 to 1. */
    val volumes: Map<String, Float> = emptyMap(),
)
