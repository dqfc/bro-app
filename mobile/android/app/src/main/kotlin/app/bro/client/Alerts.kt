package app.bro.client

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.net.toUri

/** Notifications the app shows itself, which works while it's running. */
object Alerts {
    const val MESSAGES = "messages"
    const val RINGING = "ringing"
    const val CALLS = "calls"
    const val RING_MS = 45_000L
    private const val RINGING_CLOSED = "ringing_closed"
    private const val MESSAGE_ID = 10
    private const val RING_ID = 11
    private val manager get() = App.context.getSystemService(NotificationManager::class.java)

    fun setUp() {
        manager.createNotificationChannels(listOf(
            NotificationChannel(MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(
                    "android.resource://${App.context.packageName}/${R.raw.message}".toUri(),
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build(),
                )
            },
            // The app plays the ringtone itself, so it can loop and stop.
            NotificationChannel(RINGING, "Incoming calls", NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(null, null)
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 700, 600, 700, 600, 700)
            },
            NotificationChannel(RINGING_CLOSED, "Incoming calls while the app is closed", NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(
                    RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build(),
                )
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 700, 600, 700, 600, 700)
            },
            NotificationChannel(CALLS, "Calls in progress", NotificationManager.IMPORTANCE_LOW),
        ))
    }

    fun openIntent(context: Context, channelId: String): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra("channelId", channelId)
        return PendingIntent.getActivity(context, channelId.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    suspend fun ask(): Boolean {
        if (Build.VERSION.SDK_INT >= 33) Permits.ask(Manifest.permission.POST_NOTIFICATIONS)
        return manager.areNotificationsEnabled()
    }

    /** Android won't show anything until you've agreed, so this asks the first time you're in. */
    fun askOnce() {
        if (Build.VERSION.SDK_INT < 33 || !Store.active || Local.load("askedNotifications", false)) return
        Local.save("askedNotifications", true)
        Store.later { Permits.ask(Manifest.permission.POST_NOTIFICATIONS) }
    }

    /** What's been shown lately, since the live connection and a push can both bring the same thing. */
    private val shown = mutableMapOf<String, Long>()

    @Synchronized
    private fun isNew(key: String): Boolean {
        val now = SystemClock.elapsedRealtime()
        shown.values.removeAll { now - it > 120_000 }
        return shown.put(key, now) == null
    }

    fun show(title: String, body: String, channelId: String, messageId: Long? = null) {
        if (!Store.prefs.notifications || !isNew(messageId?.toString() ?: "$title\n$body")) return
        manager.notify(
            channelId, MESSAGE_ID,
            NotificationCompat.Builder(App.context, MESSAGES)
                .setSmallIcon(R.drawable.ic_message)
                .setColor(0xFF25D366.toInt())
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setContentIntent(openIntent(App.context, channelId))
                .setAutoCancel(true)
                .setSilent(!Store.prefs.sounds)
                .build(),
        )
    }

    fun clear(channelId: String) = manager.cancel(channelId, MESSAGE_ID)

    /** Fills the screen while the phone is locked, and drops down from the top while it's in use. */
    fun ring(ring: Ringing, fromPush: Boolean = false) {
        if (!Store.prefs.notifications) return
        val context = App.context
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val open = PendingIntent.getActivity(context, 1, CallActivity.intent(ring), flags)
        val answer = PendingIntent.getActivity(context, 2, CallActivity.intent(ring, answer = true), flags)
        val decline = PendingIntent.getBroadcast(context, 3, Intent(context, DeclineReceiver::class.java), flags)
        val caller = Person.Builder().setName(ring.name.ifEmpty { "Bro app" }).setImportant(true).build()
        val notification = NotificationCompat.Builder(context, if (fromPush && Store.prefs.sounds) RINGING_CLOSED else RINGING)
            .setSmallIcon(R.drawable.ic_call)
            .setColor(0xFF25D366.toInt())
            .setContentTitle(ring.name)
            .setContentText("Is calling you")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer))
            .setContentIntent(open)
            .setFullScreenIntent(open, true)
            .setTimeoutAfter(RING_MS)
            .setOngoing(true)
            .build()
        // Keeps ringing until it's answered, declined or over.
        notification.flags = notification.flags or Notification.FLAG_INSISTENT
        manager.notify(RING_ID, notification)
    }

    /** Android 14 and newer can refuse to fill the screen for a call. */
    val canFillScreen get() = Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()

    fun askToFillScreen() {
        if (Build.VERSION.SDK_INT < 34) return
        val settings = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, "package:${App.context.packageName}".toUri())
        runCatching { App.context.startActivity(settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            .onFailure { Store.say("Allow full screen notifications in your phone's settings, under Apps.") }
    }

    fun stopRing() = manager.cancel(RING_ID)

    fun incoming(m: Message) {
        val me = Store.me ?: return
        val ch = Store.channel(m.channelId) ?: return
        if (m.system != null || Store.isWatching(ch.id) || Store.myStatus == Presence.Dnd) return
        val forMe = ch.type == ChannelType.Dm || me.id in m.mentions
        val from = m.webhook?.name ?: Store.name(m.authorId)
        val body = Markdown.plain(m.content).take(180).ifEmpty { if (m.attachments.isEmpty()) "Sent a message" else "Sent a file" }
        val title = if (ch.type == ChannelType.Dm) from else "$from in #${ch.name}"
        if (Store.active) {
            // Anything new gets a banner while you're here. Only messages for you make a sound.
            if (forMe) Sounds.play(Sound.Message)
            Store.announce(Banner(m, title, body))
        } else if (forMe) {
            // The notification makes the sound.
            show(title, body, ch.id, m.id)
        }
    }

    fun friend(userId: String, what: String) {
        if (Store.myStatus == Presence.Dnd) return
        if (Store.active) {
            Sounds.play(Sound.Message)
            Store.say("${Store.name(userId)} ${what.replaceFirstChar { it.lowercase() }}")
        } else {
            show(Store.name(userId), what, "")
        }
    }
}
