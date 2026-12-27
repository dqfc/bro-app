package app.bro.client

import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.launch

/** Notifications while the app is closed. Only works in builds that have a Firebase project. */
object Push {
    val available get() = FirebaseApp.getApps(App.context).isNotEmpty()

    fun register() {
        if (!available) return
        FirebaseMessaging.getInstance().token
            .addOnSuccessListener { save(it) }
            .addOnFailureListener { Log.w("BroApp", "Google didn't give this phone a push address", it) }
    }

    fun save(token: String) {
        if (Session.token == null) return
        scope.launch {
            runCatching { Api.raw("POST", "push", obj("kind" to "android", "data" to token)) }
                .onFailure { Log.w("BroApp", "Couldn't turn on push", it) }
        }
    }
}

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) = onMain { Push.save(token) }

    override fun onMessageReceived(message: RemoteMessage) {
        // While you're in the app, the live connection takes care of it.
        if (Store.active || Session.token == null) return
        val data = message.data
        val title = data["title"] ?: return
        val channelId = data["channelId"].orEmpty()
        if (data["call"] == "1") onMain {
            // Already ringing if the live connection was quicker.
            if (Store.active || Store.ringing?.channelId == channelId || Store.justRang(channelId)) return@onMain
            if (!Store.prefs.notifications || Store.myStatus == Presence.Dnd) return@onMain
            Alerts.ring(Store.pushRinging(channelId, title), fromPush = true)
        } else Alerts.show(title, data["body"].orEmpty(), channelId, data["messageId"]?.toLongOrNull(), data["quote"] == "1")
    }
}
