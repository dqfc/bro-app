package app.bro.client

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.core.app.RemoteInput
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import java.util.UUID

/** Sends what you type in a notification, without opening the app. */
class ReplyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val channelId = intent.getStringExtra("channelId") ?: return
        val title = intent.getStringExtra("title").orEmpty()
        val replyTo = intent.getLongExtra("replyTo", 0).takeIf { it > 0 }
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(Alerts.TYPED)?.toString()?.trim().orEmpty()
        val began = SystemClock.elapsedRealtime()
        val work = goAsync()
        scope.launch {
            val error = try {
                if (text.isNotEmpty()) {
                    // Android only gives this about ten seconds.
                    withTimeout(8_500) {
                        Api.raw(
                            "POST", "channels/$channelId/messages",
                            obj("content" to text, "replyTo" to replyTo, "nonce" to UUID.randomUUID().toString()),
                        )
                    }
                }
                null
            } catch (_: TimeoutCancellationException) {
                "It took too long."
            } catch (e: Exception) {
                errorText(e)
            }
            Alerts.replied(title, channelId, replyTo, text, error, began)
            work.finish()
        }
    }
}
