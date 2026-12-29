package app.bro.client.ui

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.util.Log
import android.view.View
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import app.bro.client.App
import app.bro.client.Store

/** What a player shows when it fills the screen. */
class FullPlayer(val view: View, private val callback: WebChromeClient.CustomViewCallback) {
    fun leave() = callback.onCustomViewHidden()
}

fun openPage(url: Uri) {
    try {
        App.context.startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (e: ActivityNotFoundException) {
        Log.w("BroApp", "Nothing opens links", e)
        Store.say("No app here can open that link", bad = true)
    }
}

/** The page of a YouTube or Vimeo player. Anything it leads to opens in the browser. */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun WebPlayer(url: String, modifier: Modifier, full: (FullPlayer?) -> Unit) = AndroidView(
    factory = { context ->
        WebView(context).apply {
            setBackgroundColor(android.graphics.Color.BLACK)
            keepScreenOn = true
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (!request.isForMainFrame) return false
                    if (request.url.scheme == "https") openPage(request.url)
                    return true
                }

                // Without this, the whole app would go down with the page.
                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    Store.viewer = null
                    return true
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View, callback: CustomViewCallback) = full(FullPlayer(view, callback))
                override fun onHideCustomView() = full(null)
            }
            loadUrl(url)
        }
    },
    modifier = modifier,
    onRelease = {
        it.stopLoading()
        it.destroy()
    },
)
