package app.bro.client

import android.Manifest
import android.content.Context
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjection
import android.os.SystemClock
import android.util.DisplayMetrics
import android.util.Log
import android.view.Display
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import org.webrtc.AddIceObserver
import org.webrtc.AudioTrack
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnection.PeerConnectionState
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.RtpSender
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoCapturer
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import java.util.UUID
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** What one person is sending. */
data class PeerMedia(
    val mic: AudioTrack? = null,
    val camera: VideoTrack? = null,
    val screen: VideoTrack? = null,
    val screenAudio: AudioTrack? = null,
)

/** Quality caps, the same as the website's. */
private object Caps {
    const val MIC = 64_000
    const val CAMERA = 600_000
    const val SCREEN = 1_000_000
    const val FPS = 30
    const val SCREEN_SIDE = 640
}

/** A camera or screen being sent, with everything that has to be cleaned up after. */
private class Capture(val capturer: VideoCapturer, val source: VideoSource, val helper: SurfaceTextureHelper, val track: VideoTrack, val kind: MediaKind) {
    val stream = UUID.randomUUID().toString()

    fun stop() {
        runCatching { capturer.stopCapture() }
        capturer.dispose()
        track.dispose()
        source.dispose()
        helper.dispose()
    }
}

object Voice {
    var channelId by mutableStateOf<String?>(null)
        private set
    var joining by mutableStateOf(false)
        private set
    var muted by mutableStateOf(false)
        private set
    var deafened by mutableStateOf(false)
        private set
    var frontCamera by mutableStateOf(true)
        private set
    var cameraOn by mutableStateOf(false)
        private set
    var screenOn by mutableStateOf(false)
        private set
    private var switching = false

    val remote = mutableStateMapOf<String, PeerMedia>()
    val connected = mutableStateMapOf<String, Boolean>()
    var speaking by mutableStateOf<Set<String>>(emptySet())
        private set

    private val peers = mutableMapOf<String, Peer>()
    private var mic: AudioTrack? = null
    private var micStream = ""
    private var camera: Capture? = null
    private var screen: Capture? = null
    private var ice = emptyList<PeerConnection.IceServer>()
    private var session = 0
    private var meter: Job? = null
    private val lastLoud = mutableMapOf<String, Long>()

    /** Our own camera, for the preview. */
    val localCamera: VideoTrack? get() = if (cameraOn) camera?.track else null

    val egl: EglBase by lazy { EglBase.create() }

    val factory: PeerConnectionFactory by lazy {
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(App.context).createInitializationOptions())
        val audio = JavaAudioDeviceModule.builder(App.context)
            .setUseHardwareAcousticEchoCanceler(Store.prefs.echoCancellation && JavaAudioDeviceModule.isBuiltInAcousticEchoCancelerSupported())
            .setUseHardwareNoiseSuppressor(Store.prefs.noiseSuppression && JavaAudioDeviceModule.isBuiltInNoiseSuppressorSupported())
            .createAudioDeviceModule()
        PeerConnectionFactory.builder()
            .setAudioDeviceModule(audio)
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()
    }

    // Joining and leaving

    fun join(id: String) {
        if (channelId == id || joining) return
        leave(sound = false)
        val mine = ++session
        joining = true
        if (Store.ringing?.channelId == id) Store.stopRinging()
        scope.launch {
            try {
                if (!Permits.ask(Manifest.permission.RECORD_AUDIO)) {
                    throw ApiError(0, "Bro app can't use your microphone. Allow it in your phone's settings, under Apps.")
                }
                val got: IceReply = Api.get("ice")
                if (mine != session) return@launch
                ice = got.iceServers.map {
                    PeerConnection.IceServer.builder(it.all).setUsername(it.username ?: "").setPassword(it.credential ?: "").createIceServer()
                }
                CallService.start(id, screen = false)
                if (mine != session) return@launch
                CallAudio.start()
                val on = { yes: Boolean -> if (yes) "true" else "false" }
                val source = factory.createAudioSource(MediaConstraints().apply {
                    mandatory += MediaConstraints.KeyValuePair("googEchoCancellation", on(Store.prefs.echoCancellation))
                    mandatory += MediaConstraints.KeyValuePair("googNoiseSuppression", on(Store.prefs.noiseSuppression))
                    mandatory += MediaConstraints.KeyValuePair("googAutoGainControl", "true")
                    mandatory += MediaConstraints.KeyValuePair("googHighpassFilter", "true")
                })
                micStream = UUID.randomUUID().toString()
                mic = factory.createAudioTrack(UUID.randomUUID().toString(), source)
                channelId = id
                joining = false
                applyMute()
                announceJoin()
                Store.voice.filter { it.channelId == id }.forEach { connect(it.connId) }
                Sounds.play(Sound.Join)
                startMeter()
            } catch (e: Exception) {
                if (mine != session) return@launch
                joining = false
                CallAudio.stop()
                CallService.stop()
                if (e !is CancellationException) Store.say(errorText(e), bad = true)
            }
        }
    }

    fun leave(tellServer: Boolean = true, sound: Boolean = true) {
        session++
        val wasJoining = joining
        joining = false
        if (channelId == null) {
            if (wasJoining) CallService.stop()
            return
        }
        if (tellServer) Socket.send(obj("op" to "voice_leave"))
        stopCamera(announce = false)
        stopScreen(announce = false)
        closePeers()
        mic?.dispose()
        mic = null
        meter?.cancel()
        lastLoud.clear()
        channelId = null
        speaking = emptySet()
        CallWindow.reset()
        CallAudio.stop()
        CallService.stop()
        if (sound) Sounds.play(Sound.Leave)
    }

    private fun closePeers() {
        peers.values.forEach { it.close() }
        peers.clear()
        remote.clear()
        connected.clear()
    }

    /** After the connection drops we get a new id, so rebuild the call. */
    fun reconnected() {
        val id = channelId ?: return
        if (Store.channel(id) == null) return leave(tellServer = false)
        closePeers()
        announceJoin()
        announceState()
        // Our own old connection may linger for a moment.
        Store.voice.filter { it.channelId == id && it.userId != Store.me?.id }.forEach { connect(it.connId) }
    }

    private fun announceJoin() {
        Socket.send(obj("op" to "voice_join", "channelId" to (channelId ?: return), "muted" to muted, "deafened" to deafened))
    }

    private fun announceState() {
        if (channelId == null) return
        Socket.send(obj("op" to "voice_update", "muted" to (muted || deafened), "deafened" to deafened, "camera" to cameraOn, "screen" to screenOn))
    }

    // Everyone else

    private fun connect(connId: String): Peer? {
        if (connId == Store.connId) return null
        peers[connId]?.let { return it }
        val peer = Peer(connId, polite = Store.connId < connId, ice)
        peers[connId] = peer
        mic?.let { peer.add(it, micStream, MediaKind.Mic) }
        listOfNotNull(camera, screen).forEach { peer.add(it.track, it.stream, it.kind) }
        return peer
    }

    fun peerChanged(v: VoiceState, isNew: Boolean) {
        if (channelId == null || v.channelId != channelId || v.connId == Store.connId) return
        connect(v.connId)
        if (isNew) Sounds.play(Sound.Join)
    }

    /** Anyone in the call starting or stopping, us included. */
    fun screenHeard(v: VoiceState) {
        if (channelId != null && v.channelId == channelId) Sounds.play(if (v.screen) Sound.Share else Sound.Unshare)
    }

    fun peerLeft(connId: String) {
        val peer = peers.remove(connId) ?: return
        peer.close()
        remote.remove(connId)
        connected.remove(connId)
        speaking = speaking - connId
        Sounds.play(Sound.Leave)
    }

    fun signal(from: String, data: SignalData) {
        if (channelId == null || Store.voice.none { it.connId == from && it.channelId == channelId }) return
        connect(from)?.receive(data)
    }

    internal fun published(id: String, media: PeerMedia) {
        if (id !in peers) return
        remote[id] = media
        applyOutput()
    }

    internal fun stateChanged(id: String, isConnected: Boolean) {
        if (id in peers) connected[id] = isConnected
    }

    /** Which stream carries what, so the other side can label them. */
    internal fun outgoing(): Map<String, String> = buildMap {
        if (mic != null) put(micStream, MediaKind.Mic.key)
        listOfNotNull(camera, screen).forEach { put(it.stream, it.kind.key) }
    }

    // Muting

    fun toggleMute() {
        // Unmuting while deafened undoes both, so you can hear the reply.
        if (deafened) {
            deafened = false
            muted = false
        } else {
            muted = !muted
        }
        Sounds.play(if (muted) Sound.Mute else Sound.Unmute)
        applyMute()
        announceState()
    }

    fun toggleDeafen() {
        deafened = !deafened
        Sounds.play(if (deafened) Sound.Mute else Sound.Unmute)
        applyMute()
        announceState()
    }

    private fun applyMute() {
        mic?.setEnabled(!muted && !deafened)
        applyOutput()
    }

    /** Applies deafen and each person's volume. */
    fun applyOutput() {
        for ((id, media) in remote) {
            val userId = Store.voice.find { it.connId == id }?.userId
            val volume = Store.prefs.volumes[userId] ?: 1f
            for (track in listOfNotNull(media.mic, media.screenAudio)) {
                track.setEnabled(!deafened)
                track.setVolume(volume.toDouble())
            }
        }
    }

    // Camera and screen

    private fun publish(capture: Capture) = peers.values.forEach { it.add(capture.track, capture.stream, capture.kind) }

    private fun capture(capturer: VideoCapturer, kind: MediaKind, width: Int, height: Int): Capture {
        val helper = SurfaceTextureHelper.create(kind.key, egl.eglBaseContext)
        val source = factory.createVideoSource(capturer.isScreencast)
        capturer.initialize(helper, App.context, source.capturerObserver)
        capturer.startCapture(width, height, Caps.FPS)
        return Capture(capturer, source, helper, factory.createVideoTrack(UUID.randomUUID().toString(), source), kind)
    }

    fun toggleCamera() {
        if (cameraOn) return stopCamera(announce = true)
        attempt {
            if (!Permits.ask(Manifest.permission.CAMERA)) throw ApiError(0, "Bro app can't use your camera. Allow it in your phone's settings, under Apps.")
            if (channelId == null || cameraOn) return@attempt
            val cameras = Camera2Enumerator(App.context)
            val name = cameras.deviceNames.firstOrNull { cameras.isFrontFacing(it) } ?: cameras.deviceNames.firstOrNull() ?: throw ApiError(0, "Couldn't find a camera")
            frontCamera = cameras.isFrontFacing(name)
            val made = capture(cameras.createCapturer(name, null), MediaKind.Camera, 960, 540)
            camera = made
            cameraOn = true
            publish(made)
            announceState()
            Sounds.play(Sound.Unmute)
        }
    }

    fun flipCamera() {
        val capturer = camera?.capturer as? CameraVideoCapturer ?: return
        if (switching) return
        switching = true
        capturer.switchCamera(object : CameraVideoCapturer.CameraSwitchHandler {
            override fun onCameraSwitchDone(isFrontCamera: Boolean) = onMain {
                switching = false
                frontCamera = isFrontCamera
            }

            override fun onCameraSwitchError(error: String?) = onMain { switching = false }
        })
    }

    private fun stopCamera(announce: Boolean) {
        val old = camera ?: return
        camera = null
        cameraOn = false
        unpublish(old, announce)
        if (announce) Sounds.play(Sound.Mute)
    }

    private fun unpublish(old: Capture, announce: Boolean) {
        peers.values.forEach { it.remove(old.track) }
        old.stop()
        if (announce) announceState()
    }

    /** The whole screen, shrunk so its shorter side is at most 640. */
    private fun screenSize(): Pair<Int, Int> {
        val display = (App.context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplay(Display.DEFAULT_DISPLAY)
        val size = DisplayMetrics()
        @Suppress("DEPRECATION")
        display.getRealMetrics(size)
        val scale = minOf(1f, Caps.SCREEN_SIDE.toFloat() / minOf(size.widthPixels, size.heightPixels))
        // Encoders want even numbers.
        return (size.widthPixels * scale).toInt() / 2 * 2 to (size.heightPixels * scale).toInt() / 2 * 2
    }

    fun toggleScreen() {
        if (screenOn) return stopScreen(announce = true)
        attempt {
            val permission = Permits.askForScreen() ?: return@attempt
            val id = channelId ?: return@attempt
            if (screenOn) return@attempt
            if (!CallService.start(id, screen = true)) throw ApiError(0, "Couldn't start sharing your screen")
            if (channelId != id) return@attempt
            val (width, height) = screenSize()
            val capturer = ScreenCapturerAndroid(permission, object : MediaProjection.Callback() {
                override fun onStop() = onMain { stopScreen(announce = true) }
            })
            val made = capture(capturer, MediaKind.Screen, width, height)
            screen = made
            screenOn = true
            publish(made)
            announceState()
        }
    }

    private fun stopScreen(announce: Boolean) {
        val old = screen ?: return
        screen = null
        screenOn = false
        unpublish(old, announce)
        // Back to an ordinary call.
        val id = channelId
        if (announce && id != null) scope.launch { CallService.start(id, screen = false) }
    }

    fun screenTurned() {
        val (width, height) = if (screenOn) screenSize() else return
        screen?.capturer?.changeCaptureFormat(width, height, Caps.FPS)
    }

    // Who's talking

    private fun startMeter() {
        meter?.cancel()
        meter = scope.launch {
            while (true) {
                delay(250)
                for ((id, peer) in peers) peer.levels { mine, theirs -> heard(id, mine, theirs) }
                // Hold briefly so it doesn't flicker between words.
                val now = SystemClock.elapsedRealtime()
                val next = lastLoud.filter { now - it.value < 600 }.keys.toSet()
                if (next != speaking) speaking = next
            }
        }
    }

    private fun heard(id: String, mine: Double, theirs: Double) {
        val now = SystemClock.elapsedRealtime()
        if (theirs > 0.02) lastLoud[id] = now
        if (mine > 0.02 && !muted && !deafened) lastLoud[Store.connId] = now
    }
}

/** One connection to one other person, using the "perfect negotiation" pattern. */
private class Peer(val id: String, val polite: Boolean, ice: List<PeerConnection.IceServer>) {
    private var makingOffer = false
    private var ignoreOffer = false
    private var closed = false
    private val senders = mutableMapOf<String, Pair<RtpSender, MediaKind>>()
    private var kinds = emptyMap<String, MediaKind>()

    /** Tracks they're sending, by stream. */
    private val incoming = mutableMapOf<String, List<MediaStreamTrack>>()
    private val queue = ArrayDeque<SignalData>()
    private var working = false

    // WebRTC calls this on its own threads.
    private val observer = object : PeerConnection.Observer {
        override fun onSignalingChange(state: PeerConnection.SignalingState?) {}
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {}
        override fun onIceConnectionReceivingChange(receiving: Boolean) {}
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) {}
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) {}
        override fun onAddStream(stream: MediaStream?) {}
        override fun onRemoveStream(stream: MediaStream?) {}
        override fun onDataChannel(channel: DataChannel?) {}

        override fun onRenegotiationNeeded() = onMain { scope.launch { offer() } }
        override fun onConnectionChange(state: PeerConnectionState) = onMain { changed(state) }

        override fun onIceCandidate(candidate: IceCandidate) = onMain {
            if (!closed) send("candidate" to obj("candidate" to candidate.sdp, "sdpMid" to candidate.sdpMid, "sdpMLineIndex" to candidate.sdpMLineIndex))
        }

        override fun onAddTrack(receiver: RtpReceiver, streams: Array<out MediaStream>) {
            val track = receiver.track() ?: return
            val trackId = track.id()
            val names = streams.map { it.id }
            onMain {
                if (closed) return@onMain
                for (name in names) incoming[name] = incoming[name].orEmpty().filter { !it.isDisposed && it.id() != trackId } + track
                publish()
            }
        }

        override fun onRemoveTrack(receiver: RtpReceiver) {
            val trackId = receiver.track()?.id() ?: return
            onMain {
                if (closed) return@onMain
                for (name in incoming.keys.toList()) incoming[name] = incoming[name].orEmpty().filter { !it.isDisposed && it.id() != trackId }
                publish()
            }
        }
    }

    private val pc: PeerConnection = run {
        val config = PeerConnection.RTCConfiguration(ice).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
            // Lets our side drop its own offer when both arrive at once.
            enableImplicitRollback = true
        }
        Voice.factory.createPeerConnection(config, observer) ?: throw ApiError(0, "Couldn't start the call")
    }

    /** Starts over if a connection has made no progress for a while. */
    private val retry = scope.launch {
        while (!polite) {
            delay(12_000)
            val state = pc.connectionState()
            if (state == PeerConnectionState.NEW || state == PeerConnectionState.CONNECTING || state == PeerConnectionState.FAILED) pc.restartIce()
        }
    }

    fun close() {
        closed = true
        retry.cancel()
        pc.close()
        // Later, so that the screen has let go of its pictures first.
        later(3000) { pc.dispose() }
    }

    fun add(track: MediaStreamTrack, stream: String, kind: MediaKind) {
        val trackId = track.id()
        if (trackId !in senders) senders[trackId] = pc.addTrack(track, listOf(stream)) to kind
    }

    fun remove(track: MediaStreamTrack) {
        senders.remove(track.id())?.let { pc.removeTrack(it.first) }
    }

    // Signalling

    private fun send(vararg data: Pair<String, Any?>) = Socket.send(obj("op" to "signal", "to" to id, "data" to obj(*data)))

    private fun describe() {
        val local = pc.localDescription ?: return
        send("description" to obj("type" to local.type.canonicalForm(), "sdp" to local.description), "streams" to Voice.outgoing())
    }

    private suspend fun set(run: (SdpObserver) -> Unit) = suspendCancellableCoroutine { waiting ->
        run(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription?) {}
            override fun onSetSuccess() {
                if (waiting.isActive) waiting.resume(Unit)
            }

            override fun onCreateFailure(error: String?) = fail(error)
            override fun onSetFailure(error: String?) = fail(error)
            private fun fail(error: String?) {
                if (waiting.isActive) waiting.resumeWithException(IllegalStateException(error))
            }
        })
    }

    private suspend fun offer() {
        // The other side opens. If both did at once, one would have to roll back.
        if (closed || (polite && pc.remoteDescription == null)) return
        makingOffer = true
        try {
            set { pc.setLocalDescription(it) }
            if (!closed) describe()
        } catch (e: IllegalStateException) {
            if (!closed) Log.w("BroApp", "Couldn't start a call offer", e)
        } finally {
            makingOffer = false
        }
    }

    /** Signals are handled strictly one at a time, in the order they arrived. */
    fun receive(data: SignalData) {
        queue += data
        if (working) return
        working = true
        scope.launch {
            while (queue.isNotEmpty() && !closed) {
                try {
                    process(queue.removeFirst())
                } catch (e: IllegalStateException) {
                    Log.w("BroApp", "Call signal failed", e)
                }
            }
            working = false
        }
    }

    private suspend fun process(data: SignalData) {
        if (data.description != null) {
            val isOffer = data.description.type == "offer"
            val collision = isOffer && (makingOffer || pc.signalingState() != PeerConnection.SignalingState.STABLE)
            ignoreOffer = !polite && collision
            if (ignoreOffer) return
            data.streams?.let { kinds = it }
            val type = SessionDescription.Type.fromCanonicalForm(data.description.type)
            set { pc.setRemoteDescription(it, SessionDescription(type, data.description.sdp ?: "")) }
            if (closed) return
            if (isOffer) {
                set { pc.setLocalDescription(it) }
                if (closed) return
                describe()
            }
            publish()
            tune()
        } else if (!data.candidate?.candidate.isNullOrEmpty()) {
            val c = data.candidate!!
            pc.addIceCandidate(IceCandidate(c.sdpMid ?: "", c.sdpMLineIndex ?: 0, c.candidate), object : AddIceObserver {
                override fun onAddSuccess() {}
                override fun onAddFailure(error: String?) {
                    if (!ignoreOffer) Log.w("BroApp", "Couldn't use a call route: $error")
                }
            })
        }
    }

    private fun publish() {
        if (closed) return
        var media = PeerMedia()
        for ((stream, kind) in kinds) {
            val tracks = incoming[stream].orEmpty().filter { !it.isDisposed }
            val audio = tracks.filterIsInstance<AudioTrack>().lastOrNull()
            val video = tracks.filterIsInstance<VideoTrack>().lastOrNull()
            media = when (kind) {
                MediaKind.Mic -> media.copy(mic = audio ?: media.mic)
                MediaKind.Camera -> media.copy(camera = video ?: media.camera)
                MediaKind.Screen -> media.copy(screen = video ?: media.screen, screenAudio = audio ?: media.screenAudio)
            }
        }
        Voice.published(id, media)
    }

    /** Applies the quality caps. */
    private fun tune() {
        for ((sender, kind) in senders.values) {
            val parameters = sender.parameters
            val encoding = parameters.encodings.firstOrNull() ?: continue
            when (kind) {
                MediaKind.Mic -> encoding.maxBitrateBps = Caps.MIC
                MediaKind.Camera -> encoding.maxBitrateBps = Caps.CAMERA
                MediaKind.Screen -> encoding.maxBitrateBps = Caps.SCREEN
            }
            if (kind != MediaKind.Mic) encoding.maxFramerate = Caps.FPS
            sender.parameters = parameters
        }
    }

    private fun changed(state: PeerConnectionState) {
        if (closed) return
        Voice.stateChanged(id, state == PeerConnectionState.CONNECTED)
        if (state == PeerConnectionState.FAILED) pc.restartIce()
        if (state == PeerConnectionState.CONNECTED) tune()
    }

    /** How loud we and they are, from 0 to 1. */
    fun levels(done: (Double, Double) -> Unit) {
        if (closed || pc.connectionState() != PeerConnectionState.CONNECTED) return
        pc.getStats { report ->
            var mine = 0.0
            var theirs = 0.0
            for (stat in report.statsMap.values) {
                if (stat.members["kind"] != "audio") continue
                val level = (stat.members["audioLevel"] as? Number)?.toDouble() ?: continue
                if (stat.type == "media-source") mine = maxOf(mine, level)
                if (stat.type == "inbound-rtp") theirs = maxOf(theirs, level)
            }
            onMain { done(mine, theirs) }
        }
    }
}
