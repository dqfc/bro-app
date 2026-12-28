package app.bro.client

import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CompletableDeferred

/**
 * Keeps the microphone and connection alive during a call while the phone is
 * locked or another app is open. Android requires a notification for this.
 */
class CallService : Service() {
    companion object {
        private const val ID = 1
        const val LEAVE = "leave"
        const val MUTE = "mute"
        private var started: CompletableDeferred<Boolean>? = null

        /** Android only allows screen sharing once this is running with `screen` set. */
        suspend fun start(channelId: String, screen: Boolean): Boolean {
            val context = App.context
            val waiting = CompletableDeferred<Boolean>()
            started = waiting
            val intent = Intent(context, CallService::class.java).putExtra("channelId", channelId).putExtra("screen", screen)
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (e: RuntimeException) {
                // Android refuses this when the app isn't on screen.
                Log.w("BroApp", "Couldn't start the call service", e)
                return false
            }
            return waiting.await()
        }

        /** For buttons outside the app. */
        fun intent(context: Context, action: String): PendingIntent =
            PendingIntent.getService(context, 1, Intent(context, CallService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)

        fun stop() {
            App.context.stopService(Intent(App.context, CallService::class.java))
        }
    }

    private val wakeLock by lazy {
        getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "broapp:call").apply { setReferenceCounted(false) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == LEAVE) {
            Voice.leave()
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == MUTE) {
            if (Voice.channelId != null) Voice.toggleMute() else stopSelf()
            return START_NOT_STICKY
        }
        val channelId = intent?.getStringExtra("channelId") ?: ""
        var type = 0
        if (Build.VERSION.SDK_INT >= 30) type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        if (Build.VERSION.SDK_INT >= 29 && intent?.getBooleanExtra("screen", false) == true) {
            type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        }
        val title = Store.channel(channelId)?.let { Store.title(it) } ?: "Bro app"
        val notification = NotificationCompat.Builder(this, Alerts.CALLS)
            .setSmallIcon(R.drawable.ic_call)
            .setColor(0xFF25D366.toInt())
            .setContentTitle(title)
            .setContentText("You're in a call. Tap to go back to it.")
            .setContentIntent(Alerts.openIntent(this, channelId))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .addAction(0, "Leave call", intent(this, LEAVE))
            .build()
        val ok = try {
            ServiceCompat.startForeground(this, ID, notification, type)
            wakeLock.acquire(12 * 60 * 60 * 1000L)
            true
        } catch (e: RuntimeException) {
            Log.w("BroApp", "Couldn't keep the call running in the background", e)
            stopSelf()
            false
        }
        started?.complete(ok)
        // It may have ended while this was starting.
        if (Voice.channelId == null && !Voice.joining) stopSelf()
        return START_NOT_STICKY
    }

    /** Swiping the app away ends the call. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        Voice.leave()
        stopSelf()
    }

    override fun onDestroy() {
        if (wakeLock.isHeld) wakeLock.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
