package app.bro.client

import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import app.bro.client.ui.Root
import kotlinx.coroutines.CompletableDeferred

/** Asks for permissions from anywhere in the app. */
object Permits {
    var launcher: ActivityResultLauncher<String>? = null
    var screenLauncher: ActivityResultLauncher<Intent>? = null
    var answer: CompletableDeferred<Boolean>? = null
    var screenAnswer: CompletableDeferred<Intent?>? = null

    suspend fun ask(permission: String): Boolean {
        if (ContextCompat.checkSelfPermission(App.context, permission) == PackageManager.PERMISSION_GRANTED) return true
        val launcher = launcher ?: return false
        answer?.complete(false)
        val waiting = CompletableDeferred<Boolean>()
        answer = waiting
        launcher.launch(permission)
        return waiting.await()
    }

    /** Null if they said no. */
    suspend fun askForScreen(): Intent? {
        val launcher = screenLauncher ?: return null
        val waiting = CompletableDeferred<Intent?>()
        screenAnswer = waiting
        launcher.launch(App.context.getSystemService(MediaProjectionManager::class.java).createScreenCaptureIntent())
        return waiting.await()
    }
}

class MainActivity : ComponentActivity() {
    companion object {
        /** A conversation to open once everything has loaded. */
        private var waiting: String? = null
        private var answering = false

        fun openWaiting() {
            val id = waiting ?: return
            // Android only allows the microphone once the app is on screen.
            if (answering && !Store.active) return
            val join = answering
            waiting = null
            answering = false
            Store.open(id)
            if (join) Store.joinRung(id)
        }

        /** Joins a call as soon as the app is open and connected. */
        fun answer(channelId: String) {
            waiting = channelId
            answering = true
        }
    }

    private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { Permits.answer?.complete(it) }
    private val screen = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        Permits.screenAnswer?.complete(if (it.resultCode == RESULT_OK) it.data else null)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        Permits.launcher = permission
        Permits.screenLauncher = screen
        if (savedInstanceState == null) {
            if (Voice.channelId == null) Files.tidy()
            openFrom(intent)
        }
        setContent { Root() }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        openFrom(intent)
    }

    private fun openFrom(intent: Intent) {
        val id = intent.getStringExtra("channelId")?.takeIf { it.isNotEmpty() } ?: return
        waiting = id
        answering = false
        if (Store.phase == Store.Phase.Ready) openWaiting()
    }

    override fun onStart() {
        super.onStart()
        Sounds.prepare()
        Socket.appChanged(active = true)
        Updates.appOpened()
    }

    override fun onResume() {
        super.onResume()
        if (Store.phase == Store.Phase.Ready) openWaiting()
    }

    override fun onStop() {
        super.onStop()
        Socket.appChanged(active = false)
    }

    override fun onDestroy() {
        if (isFinishing) {
            Permits.launcher = null
            Permits.screenLauncher = null
        }
        super.onDestroy()
    }
}
