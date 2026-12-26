package app.bro.client

import android.content.Intent
import android.net.ConnectivityManager
import android.os.SystemClock
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request
import java.io.File
import java.io.IOException

/**
 * Keeps the app up to date from the project's releases. Each one has a
 * release.txt with its version number. If that's newer than this app, it
 * downloads the APK and asks to install it. Android checks it's really ours.
 */
object Updates {
    private const val HOUR = 3_600_000L
    private const val APK = "BroApp-Android.apk"

    /** Test builds don't know where to look, so they leave themselves alone. */
    val available get() = BuildConfig.UPDATES.isNotEmpty()

    /** The newer version, if there is one. */
    var found by mutableStateOf<String?>(null)
        private set

    /** Downloaded and ready to install. */
    var file by mutableStateOf<File?>(null)
        private set
    var progress by mutableStateOf<Float?>(null)
        private set
    var asking by mutableStateOf(false)
        private set

    private var lastCheck: Long? = null
    private var job: Job? = null
    private val folder get() = File(App.context.cacheDir, "updates")

    fun appOpened() {
        val last = lastCheck
        if (!available || job?.isActive == true || System.currentTimeMillis() < Local.load("updateLater", 0L)) return
        if (last != null && SystemClock.elapsedRealtime() - last < HOUR) return
        job = scope.launch {
            try {
                check()
                // On mobile data, ask before downloading.
                val network = App.context.getSystemService(ConnectivityManager::class.java)
                if (found != null && file == null && !network.isActiveNetworkMetered) download()
                if (found != null) asking = true
            } catch (e: Exception) {
                Log.w("BroApp", "Couldn't check for updates", e.unlessCancelled())
            }
        }
    }

    /** From the settings, so it always says something. */
    fun checkNow() = attempt {
        if (progress != null) {
            asking = true
            return@attempt
        }
        check()
        if (found == null) Store.say("You have the newest version") else asking = true
    }

    fun later() {
        asking = false
        Local.save("updateLater", System.currentTimeMillis() + 12 * HOUR)
    }

    fun accept() {
        if (file != null) {
            asking = false
            return install()
        }
        if (progress != null) return
        job = scope.launch {
            try {
                download()
                asking = false
                install()
            } catch (e: Exception) {
                asking = false
                Store.say(errorText(e.unlessCancelled()), bad = true)
            }
        }
    }

    private suspend fun check() {
        val newest = withContext(Dispatchers.IO) {
            try {
                Api.client.newCall(Request.Builder().url("${BuildConfig.UPDATES}/release.txt").build()).execute().use {
                    if (!it.isSuccessful) throw IOException("Got ${it.code}")
                    it.body.string().trim().removePrefix("v")
                }
            } catch (e: IOException) {
                Log.w("BroApp", "Couldn't read release.txt", e)
                throw ApiError(0, "Couldn't check for updates")
            }
        }
        lastCheck = SystemClock.elapsedRealtime()
        if (isNewer(newest, BuildConfig.VERSION_NAME)) {
            file = withContext(Dispatchers.IO) { saved(newest).takeIf { isRight(it, newest) } }
            found = newest
        } else {
            found = null
            file = null
            withContext(Dispatchers.IO) { folder.deleteRecursively() }
        }
    }

    private fun numbers(version: String): List<Int>? = version.split(".").map { it.toIntOrNull() ?: return null }

    private fun isNewer(version: String, than: String): Boolean {
        val a = numbers(version) ?: return false
        val b = numbers(than) ?: return false
        for (i in 0 until maxOf(a.size, b.size)) {
            val difference = a.getOrElse(i) { 0 }.compareTo(b.getOrElse(i) { 0 })
            if (difference != 0) return difference > 0
        }
        return false
    }

    private fun saved(version: String) = File(folder, "BroApp-$version.apk")

    private fun isRight(file: File, version: String): Boolean {
        if (!file.exists()) return false
        val info = App.context.packageManager.getPackageArchiveInfo(file.path, 0) ?: return false
        return info.packageName == App.context.packageName && info.versionName == version
    }

    private suspend fun download() {
        val version = found ?: return
        progress = 0f
        try {
            file = withContext(Dispatchers.IO) {
                folder.deleteRecursively()
                folder.mkdirs()
                val part = File(folder, "download.part")
                try {
                    Api.client.newCall(Request.Builder().url("${BuildConfig.UPDATES}/$APK").build()).execute().use { response ->
                        if (!response.isSuccessful) throw IOException("Got ${response.code}")
                        val total = response.body.contentLength()
                        var done = 0L
                        response.body.byteStream().use { from ->
                            part.outputStream().use { to ->
                                val buffer = ByteArray(64 * 1024)
                                while (true) {
                                    ensureActive()
                                    val count = from.read(buffer)
                                    if (count < 0) break
                                    to.write(buffer, 0, count)
                                    done += count
                                    if (total > 0) progress = done.toFloat() / total
                                }
                            }
                        }
                        if (total > 0 && done != total) throw IOException("Got $done of $total bytes")
                    }
                } catch (e: IOException) {
                    Log.w("BroApp", "Couldn't download the update", e)
                    throw ApiError(0, "Couldn't download the update")
                }
                if (!isRight(part, version)) throw ApiError(0, "The update didn't download properly. Try again later.")
                saved(version).also { if (!part.renameTo(it)) throw ApiError(0, "Couldn't save the update") }
            }
        } finally {
            progress = null
        }
    }

    /** Android shows its own prompt from here. The first time, it asks you to allow installs from Bro app. */
    private fun install() {
        val apk = file ?: return
        val uri = FileProvider.getUriForFile(App.context, "${App.context.packageName}.files", apk)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        try {
            App.context.startActivity(intent)
        } catch (e: RuntimeException) {
            Log.w("BroApp", "Couldn't open the installer", e)
            Store.say("Couldn't open the installer", bad = true)
        }
    }
}
