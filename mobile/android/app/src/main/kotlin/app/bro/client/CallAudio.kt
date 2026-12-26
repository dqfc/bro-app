package app.bro.client

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** Chooses where a call's sound goes: the speaker, unless something better is connected. */
object CallAudio {
    enum class Output(val label: String) { Speaker("Speaker"), Earpiece("Phone"), Wired("Headphones"), Bluetooth("Bluetooth") }

    var output by mutableStateOf(Output.Speaker)
        private set
    var choices by mutableStateOf(listOf(Output.Speaker))
        private set

    private val manager = App.context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var running = false
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
        )
        .setOnAudioFocusChangeListener {}
        .build()

    private val changes = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) = refresh()
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) = refresh()
    }

    private fun kind(device: AudioDeviceInfo): Output? = when (device.type) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> Output.Speaker
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> Output.Earpiece
        AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
        AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE -> Output.Wired
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_HEARING_AID -> Output.Bluetooth
        else -> null
    }

    private fun devices(): List<AudioDeviceInfo> =
        if (Build.VERSION.SDK_INT >= 31) manager.availableCommunicationDevices
        else manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList()

    fun start() {
        if (running) return
        running = true
        manager.requestAudioFocus(focus)
        manager.mode = AudioManager.MODE_IN_COMMUNICATION
        // This also reports what's already connected.
        manager.registerAudioDeviceCallback(changes, Handler(Looper.getMainLooper()))
        refresh()
    }

    private fun refresh() {
        if (!running) return
        val before = choices
        choices = Output.entries.filter { o -> devices().any { kind(it) == o } }.ifEmpty { listOf(Output.Speaker) }
        val best = listOf(Output.Bluetooth, Output.Wired).firstOrNull { it in choices } ?: Output.Speaker
        // Keep what someone chose until something is plugged in or taken away.
        if (choices != before || output !in choices) choose(best) else choose(output)
    }

    fun choose(next: Output) {
        output = next
        if (!running) return
        if (Build.VERSION.SDK_INT >= 31) {
            devices().firstOrNull { kind(it) == next }?.let { manager.setCommunicationDevice(it) }
        } else {
            @Suppress("DEPRECATION")
            manager.isSpeakerphoneOn = next == Output.Speaker
            @Suppress("DEPRECATION")
            if (next == Output.Bluetooth) {
                manager.startBluetoothSco()
                manager.isBluetoothScoOn = true
            } else if (manager.isBluetoothScoOn) {
                manager.isBluetoothScoOn = false
                manager.stopBluetoothSco()
            }
        }
    }

    fun stop() {
        if (!running) return
        running = false
        manager.unregisterAudioDeviceCallback(changes)
        if (Build.VERSION.SDK_INT >= 31) {
            manager.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            manager.isSpeakerphoneOn = false
            @Suppress("DEPRECATION")
            if (manager.isBluetoothScoOn) {
                manager.isBluetoothScoOn = false
                manager.stopBluetoothSco()
            }
        }
        manager.mode = AudioManager.MODE_NORMAL
        manager.abandonAudioFocusRequest(focus)
        choices = listOf(Output.Speaker)
        output = Output.Speaker
    }
}
