package app.bro.client

import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.LaunchedEffect
import androidx.core.content.ContextCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.Lifecycle
import app.bro.client.ui.Root
import kotlinx.coroutines.CompletableDeferred

/** Asks for permissions from anywhere in the app. */
object Permits {
    var launcher: ActivityResultLauncher<String>? = null
    var screenLauncher: ActivityResultLauncher<Intent>? = null
    var answer: CompletableDeferred<Boolean>? = null
    var screenAnswer: CompletableDeferred<Intent?>? = null

    val asking get() = answer?.isActive == true || screenAnswer?.isActive == true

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
        setContent {
            Root()
            val floats = CallWindow.floats
            val shape = CallWindow.shape(CallWindow.pipStage)
            val silent = Voice.muted || Voice.deafened
            LaunchedEffect(floats, shape, silent) { if (canFloat) runCatching { setPictureInPictureParams(CallWindow.pip(floats, shape, silent)) } }
        }
    }

    private val canFloat by lazy { packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE) }

    /** Newer versions of Android do this by themselves. */
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (Build.VERSION.SDK_INT >= 31 || !canFloat || !CallWindow.floats || Permits.asking) return
        // It can still be turned off for the app in Android's settings.
        runCatching { enterPictureInPictureMode(CallWindow.pip(true, CallWindow.shape(CallWindow.pipStage), Voice.muted || Voice.deafened)) }
    }

    @Suppress("DEPRECATION")
    @Deprecated("Deprecated in Java")
    override fun startActivityForResult(intent: Intent, requestCode: Int, options: Bundle?) {
        // Picking a photo isn't leaving the app.
        super.startActivityForResult(intent.addFlags(Intent.FLAG_ACTIVITY_NO_USER_ACTION), requestCode, options)
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        CallWindow.inPip = isInPictureInPictureMode
        // Nobody can read messages in there, so they should still notify.
        Socket.appChanged(active = !isInPictureInPictureMode && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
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
        Socket.appChanged(active = !isInPictureInPictureMode)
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
