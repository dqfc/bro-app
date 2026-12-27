package app.bro.client

import android.app.Application
import android.content.Context
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.Looper
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.gif.AnimatedImageDecoder
import coil3.gif.GifDecoder
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

private val main = Handler(Looper.getMainLooper())

fun onMain(run: () -> Unit) {
    main.post(run)
}

fun later(ms: Long, run: () -> Unit) {
    main.postDelayed(run, ms)
}

/** For work that belongs to the app rather than to a screen. */
val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

/** For one-off buttons with nowhere to put an error. */
fun attempt(run: suspend () -> Unit) {
    scope.launch {
        try {
            run()
        } catch (e: Exception) {
            Store.say(errorText(e.unlessCancelled()), bad = true)
        }
    }
}

class App : Application(), SingletonImageLoader.Factory {
    companion object {
        lateinit var context: Context
            private set
    }

    override fun onCreate() {
        super.onCreate()
        context = this
        Twemoji.setUp(this)
        Alerts.setUp()
        // Reconnect as soon as there's a network, rather than at the next retry.
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = onMain { Socket.networkChanged() }
        })
        if (Session.token != null) Socket.start()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        Voice.screenTurned()
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader = ImageLoader.Builder(context)
        .components {
            add(OkHttpNetworkFetcherFactory(callFactory = { Api.client }))
            add(if (Build.VERSION.SDK_INT >= 28) AnimatedImageDecoder.Factory() else GifDecoder.Factory())
        }
        .crossfade(true)
        .build()
}
