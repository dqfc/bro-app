package app.bro.client

import android.os.SystemClock
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import kotlin.math.min
import kotlin.math.pow
import kotlin.random.Random

/** The live connection to the server. It reconnects by itself. */
object Socket {
    private val client = Api.client.newBuilder().readTimeout(0, TimeUnit.SECONDS).build()
    private var socket: WebSocket? = null
    private var retry: Job? = null
    private var heartbeat: Job? = null
    private var retries = 0
    private var lastHeard = 0L

    private fun now() = SystemClock.elapsedRealtime()

    fun start() {
        retries = 0
        connect()
    }

    fun stop() {
        retry?.cancel()
        heartbeat?.cancel()
        val old = socket
        socket = null
        old?.cancel()
    }

    private fun connect() {
        val token = Session.token ?: return
        if (Session.server.isEmpty()) return
        stop()
        if (Store.phase != Store.Phase.Ready) Store.phase = Store.Phase.Connecting
        lastHeard = now()
        val request = Request.Builder().url("${Session.server}/api/ws").build()
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) = onMain {
                if (socket !== webSocket) return@onMain
                lastHeard = now()
                retries = 0
                if (text != "pong") Store.handle(text)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = onMain { dropped(webSocket) }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                onMain { dropped(webSocket) }
            }
        })
        // Queued until it's open.
        send(obj("op" to "identify", "token" to token, "status" to Store.myStatus.key, "active" to Store.active, "bro" to true))
        beat(socket!!)
    }

    private fun beat(mine: WebSocket) {
        heartbeat = scope.launch {
            while (true) {
                delay(25_000)
                if (socket !== mine) return@launch
                if (now() - lastHeard > 60_000) {
                    scope.launch { connect() }
                    return@launch
                }
                mine.send("ping")
            }
        }
    }

    private fun dropped(old: WebSocket) {
        if (socket !== old) return
        socket = null
        heartbeat?.cancel()
        if (Session.token == null) return
        Store.online = false
        val wait = min(2.0.pow(retries), 20.0) * Random.nextDouble(0.7, 1.3)
        retries++
        retry = scope.launch {
            delay((wait * 1000).toLong())
            scope.launch { connect() }
        }
    }

    fun networkChanged() {
        if (Session.token != null && socket == null) start()
    }

    /** Connects without counting as being in the app, to follow a call that's ringing. */
    fun wake() {
        if (Session.token != null && (socket == null || now() - lastHeard > 35_000)) start()
    }

    /** Android may freeze the app in the background, so check on the way back. */
    fun appChanged(active: Boolean) {
        Store.active = active
        if (Session.token == null) return
        if (active && (socket == null || now() - lastHeard > 35_000)) start() else send(obj("op" to "active", "active" to active))
        if (active) Store.channelId?.let { Store.markRead(it) }
    }

    fun send(op: JsonObject) {
        socket?.send(op.toString())
    }
}
