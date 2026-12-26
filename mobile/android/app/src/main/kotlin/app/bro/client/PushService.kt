package app.bro.client

import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.launch

/** Notifications while the app is closed. Only works in builds that have a Firebase project. */
object Push {
    fun register() {
        if (FirebaseApp.getApps(App.context).isEmpty()) return
        FirebaseMessaging.getInstance().token.addOnSuccessListener { save(it) }
    }

    fun save(token: String) {
        if (Session.token == null) return
        scope.launch {
            runCatching { Api.raw("POST", "push", obj("kind" to "fcm", "data" to token)) }
                .onFailure { Log.w("BroApp", "Couldn't turn on push", it) }
        }
    }
}

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) = onMain { Push.save(token) }

    // The app is running, so the live connection shows it instead.
    override fun onMessageReceived(message: RemoteMessage) {}
}
