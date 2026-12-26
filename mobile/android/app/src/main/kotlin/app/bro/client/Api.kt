package app.bro.client

import android.net.Uri
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import okio.source
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class ApiError(val status: Int, override val message: String, val code: String? = null) : Exception(message)

fun errorText(error: Throwable): String = error.message ?: "Something went wrong"

/** Makes text safe to put in a path or query. */
fun escaped(text: String): String = Uri.encode(text)

/** Builds a JSON object from plain values. */
fun obj(vararg pairs: Pair<String, Any?>): JsonObject = JsonObject(pairs.associate { it.first to element(it.second) })

private fun element(value: Any?): JsonElement = when (value) {
    null -> JsonNull
    is JsonElement -> value
    is String -> JsonPrimitive(value)
    is Number -> JsonPrimitive(value)
    is Boolean -> JsonPrimitive(value)
    is Iterable<*> -> JsonArray(value.map(::element))
    is Map<*, *> -> JsonObject(value.entries.associate { it.key.toString() to element(it.value) })
    else -> throw IllegalArgumentException("Can't send a ${value::class}")
}

object Api {
    val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()

    @Serializable
    private data class Failure(val error: String? = null, val code: String? = null)

    private fun request(path: String): Request.Builder {
        val builder = try {
            Request.Builder().url("${Session.server}/api/$path")
        } catch (_: IllegalArgumentException) {
            throw ApiError(0, "The server address isn't right")
        }
        Session.token?.let { builder.header("authorization", "Bearer $it") }
        return builder
    }

    private suspend fun send(request: Request, offline: String, fallback: String, http: OkHttpClient = client): String {
        val (status, text) = try {
            withContext(Dispatchers.IO) { http.newCall(request).await().use { it.code to it.body.string() } }
        } catch (e: IOException) {
            Log.w("BroApp", "Request failed", e)
            throw ApiError(0, offline)
        }
        if (status in 200..299) return text
        val failure = runCatching { json.decodeFromString<Failure>(text) }.getOrNull()
        throw ApiError(status, failure?.error ?: "$fallback ($status)", failure?.code)
    }

    private suspend fun Call.await(): Response = suspendCancellableCoroutine { waiting ->
        waiting.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (waiting.isActive) waiting.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                if (waiting.isActive) waiting.resume(response) else response.close()
            }
        })
    }

    /** Asks another service something, giving its status and answer. */
    suspend fun outside(request: Request): Pair<Int, String> =
        withContext(Dispatchers.IO) { client.newCall(request).await().use { it.code to it.body.string() } }

    suspend fun raw(method: String, path: String, body: JsonObject? = null): String {
        val content = when {
            body != null -> body.toString()
            method == "GET" || method == "DELETE" -> null
            else -> "{}"
        }?.toRequestBody("application/json".toMediaType())
        return send(request(path).method(method, content).build(), "Can't reach Bro app. Check your connection.", "Request failed")
    }

    suspend inline fun <reified T> get(path: String): T = decode(raw("GET", path))
    suspend inline fun <reified T> call(method: String, path: String, body: JsonObject? = null): T = decode(raw(method, path, body))

    inline fun <reified T> decode(text: String): T = try {
        json.decodeFromString<T>(text)
    } catch (e: SerializationException) {
        Log.w("BroApp", "Couldn't read a reply", e)
        throw ApiError(0, "The server sent something this version doesn't understand")
    }

    // Uploads

    private val uploads = client.newBuilder().readTimeout(5, TimeUnit.MINUTES).writeTimeout(5, TimeUnit.MINUTES).build()

    suspend fun upload(file: PickedFile, progress: (Float) -> Unit = {}): Attachment {
        val size = file.file.length()
        if (size == 0L) throw ApiError(400, "That file is empty")
        if (size > Limits.UPLOAD_BYTES) throw ApiError(413, "Files can be up to 50 MB")
        var query = "name=${escaped(file.name)}&type=${escaped(file.type)}"
        if (file.width != null && file.height != null) query += "&w=${file.width}&h=${file.height}"

        suspend fun send(query: String): Attachment = decode(
            send(
                request("upload?$query").post(FileBody(file.file, file.type.toMediaTypeOrNull(), progress)).build(),
                "The upload was interrupted", "The upload failed", uploads,
            )
        )
        return try {
            send(query)
        } catch (e: ApiError) {
            if (e.code != "image_host_failed" || file.type !in Limits.imageHostTypes) throw e
            // The image host is having a bad day, so keep it in our own storage.
            send("$query&store=e2")
        }
    }
}

private class FileBody(val file: File, val type: MediaType?, val progress: (Float) -> Unit) : RequestBody() {
    override fun contentType() = type
    override fun contentLength() = file.length()
    override fun writeTo(sink: BufferedSink) {
        val total = file.length()
        var sent = 0L
        file.source().use { source ->
            while (true) {
                val read = source.read(sink.buffer, 64 * 1024)
                if (read == -1L) break
                sink.emitCompleteSegments()
                sent += read
                val fraction = sent.toFloat() / total
                onMain { progress(fraction) }
            }
        }
    }
}

fun formatBytes(n: Double): String = when {
    n < 1000 -> "${n.toInt()} B"
    n < 1e6 -> "%.0f KB".format(n / 1e3)
    n < 1e9 -> "%.1f MB".format(n / 1e6)
    else -> "%.2f GB".format(n / 1e9)
}

/** Cancelling isn't an error, so pass it on. */
fun Throwable.unlessCancelled(): Throwable = if (this is CancellationException) throw this else this
