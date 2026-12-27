package app.bro.client

import android.Manifest
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import app.bro.client.ui.BroTheme
import app.bro.client.ui.LockedCall
import app.bro.client.ui.RingingScreen

/**
 * An incoming call, which fills the screen even while the phone is locked.
 * It's separate from the rest of the app so that nothing else can be seen
 * without unlocking.
 */
class CallActivity : ComponentActivity() {
    companion object {
        private const val ANSWER = "answer"
        private const val UNTIL = "until"

        fun intent(ring: Ringing, answer: Boolean = false): Intent = Intent(App.context, CallActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("channelId", ring.channelId)
            .putExtra("name", ring.name)
            .putExtra(UNTIL, System.currentTimeMillis() + Alerts.RING_MS)
            .putExtra(ANSWER, answer)
    }

    /** The call that was answered here, over the lock screen. */
    private var answered by mutableStateOf<Ringing?>(null)
    private var joined by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        take(intent)
        setContent {
            BroTheme {
                val ring = Store.ringing
                val call = answered
                val ready = Store.phase == Store.Phase.Ready
                LaunchedEffect(call, ready) {
                    if (call != null && ready && !joined) {
                        Store.joinRung(call.channelId)
                        joined = true
                    }
                }
                val over = if (call == null) ring == null else joined && Voice.channelId == null && !Voice.joining
                LaunchedEffect(over) { if (over) finish() }
                if (call != null) LockedCall(call, open = { unlock { openApp(call.channelId) } }, leave = { if (joined) Voice.leave() else finish() })
                else if (ring != null) RingingScreen(ring, decline = { Store.stopRinging() }, answer = { answer(ring) })
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        take(intent)
    }

    override fun onStart() {
        super.onStart()
        Sounds.prepare()
        Socket.wake()
    }

    private fun take(intent: Intent) {
        val id = intent.getStringExtra("channelId") ?: return finish()
        var ring = Store.ringing?.takeIf { it.channelId == id }
        // The app may have been stopped since the notification appeared.
        if (ring == null && System.currentTimeMillis() < intent.getLongExtra(UNTIL, 0)) {
            ring = Store.pushRinging(id, intent.getStringExtra("name").orEmpty())
        }
        if (ring == null) return finish()
        if (intent.getBooleanExtra(ANSWER, false)) answer(ring)
    }

    private fun answer(ring: Ringing) {
        val locked = getSystemService(KeyguardManager::class.java).isKeyguardLocked
        val canTalk = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (locked && canTalk) {
            joined = false
            answered = ring
            Store.stopRinging()
        } else unlock {
            Store.stopRinging()
            MainActivity.answer(ring.channelId)
            openApp(null)
        }
    }

    private fun openApp(channelId: String?) {
        val intent = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (channelId != null) intent.putExtra("channelId", channelId)
        startActivity(intent)
        finish()
    }

    /** Asks for the PIN or fingerprint first if the phone is locked. */
    private fun unlock(then: () -> Unit) {
        val guard = getSystemService(KeyguardManager::class.java)
        if (!guard.isKeyguardLocked) return then()
        guard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = then()
        })
    }
}

/** The notification's Decline button. */
class DeclineReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = Store.stopRinging()
}
