import { create } from "zustand";
import type { ClientOp, SignalData, VoiceState } from "../../shared/protocol";
import { api, errorText } from "./api";
import { isDesktop } from "./platform";
import { findChannel, get as app, set as setApp, toast } from "./store";
import { audioContext, playJoin, playLeave, playMute, playShare, playUnmute, playUnshare } from "./sounds";

/** Screen share cap. Change these two to allow a sharper picture. */
export const SCREEN_MAX_HEIGHT = 640;
export const SCREEN_MAX_BITRATE = 1_000_000;
const SCREEN_MAX_FPS = 30;
const CAMERA_MAX_BITRATE = 600_000;
const MIC_MAX_BITRATE = 64_000;

type Kind = "mic" | "camera" | "screen";
type Media = Partial<Record<Kind, MediaStream>>;

interface VoiceUi {
  channelId: string | null;
  joining: boolean;
  muted: boolean;
  deafened: boolean;
  /** Our own outgoing camera and screen. */
  local: Media;
  /** What each other person is sending, by connection id. */
  remote: Record<string, Media>;
  connected: Record<string, boolean>;
  speaking: Record<string, boolean>;
  pttHeld: boolean;
}

export const useVoice = create<VoiceUi>()(() => ({
  channelId: null,
  joining: false,
  muted: false,
  deafened: false,
  local: {},
  remote: {},
  connected: {},
  speaking: {},
  pttHeld: false,
}));
const ui = useVoice.getState;
const setUi = useVoice.setState;

export const canShareScreen = () => typeof navigator.mediaDevices?.getDisplayMedia === "function";
export const canCall = () => typeof RTCPeerConnection === "function" && !!navigator.mediaDevices?.getUserMedia;

function micError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError") return "Bro app can't use your microphone. Allow it in your browser or system settings.";
  if (name === "NotFoundError") return "No microphone found";
  if (name === "NotReadableError") return "Another app is using your microphone";
  return errorText(err);
}

const RETRY_MS = 12_000;

/** One connection to one other person, using the "perfect negotiation" pattern. */
class Peer {
  readonly pc: RTCPeerConnection;
  private makingOffer = false;
  private ignoreOffer = false;
  private senders = new Map<MediaStreamTrack, RTCRtpSender>();
  private streams = new Map<string, MediaStream>();
  private kinds: Record<string, Kind> = {};
  private queue: Promise<void> = Promise.resolve();
  private retry: ReturnType<typeof setInterval> | undefined;

  constructor(
    readonly id: string,
    private polite: boolean,
    iceServers: RTCIceServer[],
    private manager: VoiceManager,
  ) {
    this.pc = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
    this.pc.onicecandidate = (e) => this.signal({ candidate: e.candidate?.toJSON() ?? null });
    this.pc.onnegotiationneeded = () => void this.offer();
    this.pc.ontrack = (e) => {
      const stream = e.streams[0];
      if (!stream) return;
      this.streams.set(stream.id, stream);
      stream.onremovetrack = () => this.publish();
      this.publish();
    };
    this.pc.onconnectionstatechange = () => {
      const state = this.pc.connectionState;
      setUi({ connected: { ...ui().connected, [id]: state === "connected" } });
      if (state === "failed") this.pc.restartIce();
      if (state === "connected") this.tuneSenders();
    };
    if (!polite) this.retry = setInterval(() => this.nudge(), RETRY_MS);
  }

  /** Starts over if a connection has made no progress for a while. */
  private nudge() {
    if (["new", "connecting", "failed"].includes(this.pc.connectionState)) this.pc.restartIce();
  }

  private signal(data: SignalData) {
    this.manager.send({ op: "signal", to: this.id, data });
  }

  private describe() {
    const d = this.pc.localDescription!;
    this.signal({ description: { type: d.type, sdp: d.sdp }, streams: this.manager.outgoing() });
  }

  private async offer() {
    // The other side opens. If both did at once, one would have to roll back,
    // and Chromium can then stop looking for network routes for good.
    if (this.polite && !this.pc.remoteDescription) return;
    try {
      this.makingOffer = true;
      await this.pc.setLocalDescription();
      this.describe();
    } catch (err) {
      if (this.pc.signalingState !== "closed") console.warn("Couldn't start a call offer", err);
    } finally {
      this.makingOffer = false;
    }
  }

  /** Signals are handled strictly one at a time, in the order they arrived. */
  receive(data: SignalData): Promise<void> {
    this.queue = this.queue.then(() => this.process(data)).catch((err) => console.warn("Call signal failed", err));
    return this.queue;
  }

  private async process({ description, candidate, streams }: SignalData) {
    if (this.pc.signalingState === "closed") return;
    if (description) {
      const collision = description.type === "offer" && (this.makingOffer || this.pc.signalingState !== "stable");
      this.ignoreOffer = !this.polite && collision;
      if (this.ignoreOffer) return;
      if (streams) this.kinds = streams;
      await this.pc.setRemoteDescription(description);
      if (description.type === "offer") {
        await this.pc.setLocalDescription();
        this.describe();
      }
      this.publish();
      this.tuneSenders();
    } else if (candidate) {
      try {
        await this.pc.addIceCandidate(candidate);
      } catch (err) {
        if (!this.ignoreOffer) throw err;
      }
    }
  }

  /** Tells the UI which of their streams are live. */
  private publish() {
    const media: Media = {};
    for (const [id, kind] of Object.entries(this.kinds)) {
      const stream = this.streams.get(id);
      if (stream?.getTracks().length) media[kind] = stream;
    }
    setUi({ remote: { ...ui().remote, [this.id]: media } });
    this.manager.watchLevel(this.id, media.mic ?? null);
  }

  add(stream: MediaStream) {
    for (const track of stream.getTracks()) {
      if (!this.senders.has(track)) this.senders.set(track, this.pc.addTrack(track, stream));
    }
  }

  remove(stream: MediaStream) {
    for (const track of stream.getTracks()) {
      const sender = this.senders.get(track);
      if (sender) this.pc.removeTrack(sender);
      this.senders.delete(track);
    }
  }

  async replaceTrack(from: MediaStreamTrack, to: MediaStreamTrack) {
    const sender = this.senders.get(from);
    if (!sender) return;
    await sender.replaceTrack(to);
    this.senders.delete(from);
    this.senders.set(to, sender);
  }

  /** Applies the quality caps. */
  private tuneSenders() {
    for (const [track, sender] of this.senders) {
      const kind = this.manager.kindOf(track);
      const params = sender.getParameters();
      const encoding = params.encodings?.[0];
      if (!kind || !encoding) continue;
      if (track.kind === "audio") {
        encoding.maxBitrate = MIC_MAX_BITRATE;
      } else if (kind === "camera") {
        encoding.maxBitrate = CAMERA_MAX_BITRATE;
      } else {
        encoding.maxBitrate = SCREEN_MAX_BITRATE;
        encoding.maxFramerate = SCREEN_MAX_FPS;
        // Some browsers capture at full size whatever we ask, so scale here too.
        const height = track.getSettings().height ?? 0;
        encoding.scaleResolutionDownBy = Math.max(1, height / SCREEN_MAX_HEIGHT);
      }
      sender.setParameters(params).catch((err) => console.warn("Couldn't cap quality", err));
    }
  }

  close() {
    this.pc.onconnectionstatechange = null;
    this.pc.onnegotiationneeded = null;
    clearInterval(this.retry);
    this.pc.close();
  }
}

interface Level {
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  stream: MediaStream;
  lastLoud: number;
}

class VoiceManager {
  /** Set by the socket module, which would otherwise import this in a circle. */
  send: (op: ClientOp) => void = () => {};

  private peers = new Map<string, Peer>();
  private mic: MediaStream | null = null;
  private ice: RTCIceServer[] = [];
  private levels = new Map<string, Level>();
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private session = 0;

  // ------------------------------------------------------- joining, leaving

  async join(channelId: string) {
    if (ui().channelId === channelId || ui().joining) return;
    if (!canCall()) {
      return toast("Calls don't work in this app yet. Open Bro app in your browser to join.", true);
    }
    await this.leave(true, false);
    const session = ++this.session;
    setUi({ joining: true });
    audioContext();
    if (app().ringing?.channelId === channelId) setApp({ ringing: null });
    try {
      const [mic, ice] = await Promise.all([
        this.captureMic(),
        api<{ iceServers: RTCIceServer[] }>("GET", "ice"),
      ]);
      if (session !== this.session) return mic.getTracks().forEach((t) => t.stop());
      this.mic = mic;
      this.ice = ice.iceServers;
      setUi({ channelId, joining: false, local: {}, remote: {}, connected: {}, speaking: {} });
      this.applyMute();
      this.watchLevel("me", mic);
      this.announceJoin();
      for (const v of app().voice) if (v.channelId === channelId) this.connect(v.connId);
      playJoin();
      void this.bindPushToTalk();
    } catch (err) {
      if (session !== this.session) return;
      setUi({ joining: false });
      toast(micError(err), true);
    }
  }

  private announceJoin() {
    const { channelId, muted, deafened } = ui();
    if (channelId) this.send({ op: "voice_join", channelId, muted, deafened });
  }

  async leave(tellServer = true, sound = true) {
    this.session++;
    const wasIn = ui().channelId;
    if (tellServer && wasIn) this.send({ op: "voice_leave" });
    this.closePeers();
    for (const stream of [this.mic, ...Object.values(ui().local)]) stream?.getTracks().forEach((t) => t.stop());
    this.mic = null;
    for (const id of [...this.levels.keys()]) this.watchLevel(id, null);
    setUi({ channelId: null, joining: false, local: {}, remote: {}, connected: {}, speaking: {}, pttHeld: false });
    if (!wasIn) return;
    if (sound) playLeave();
    await this.unbindPushToTalk();
  }

  private closePeers() {
    for (const peer of this.peers.values()) peer.close();
    this.peers.clear();
  }

  /** After the socket drops we get a new connection id, so rebuild the call. */
  async onReconnect() {
    const { channelId } = ui();
    if (!channelId) return;
    if (!findChannel(channelId)) return this.leave(false);
    this.closePeers();
    setUi({ remote: {}, connected: {} });
    this.announceJoin();
    this.announceState();
    const { me } = app();
    for (const v of app().voice) {
      // Our own old connection may linger for a moment.
      if (v.channelId === channelId && v.userId !== me?.id) this.connect(v.connId);
    }
  }

  private connect(connId: string): Peer | null {
    const { connId: mine } = app();
    if (connId === mine) return null;
    const existing = this.peers.get(connId);
    if (existing) return existing;
    const peer = new Peer(connId, mine < connId, this.ice, this);
    this.peers.set(connId, peer);
    if (this.mic) peer.add(this.mic);
    for (const stream of Object.values(ui().local)) if (stream) peer.add(stream);
    return peer;
  }

  onPeerState(v: VoiceState, isNew: boolean) {
    if (v.channelId !== ui().channelId || v.connId === app().connId) return;
    this.connect(v.connId);
    if (isNew) playJoin();
  }

  onPeerLeft(connId: string) {
    const peer = this.peers.get(connId);
    if (!peer) return;
    peer.close();
    this.peers.delete(connId);
    this.watchLevel(connId, null);
    const remote = { ...ui().remote };
    const connected = { ...ui().connected };
    delete remote[connId];
    delete connected[connId];
    setUi({ remote, connected });
    playLeave();
  }

  async onSignal(from: string, data: SignalData) {
    const { channelId } = ui();
    const known = app().voice.some((v) => v.connId === from && v.channelId === channelId);
    if (!channelId || !known) return;
    await this.connect(from)?.receive(data);
  }

  // ----------------------------------------------------------- microphone

  private async captureMic(): Promise<MediaStream> {
    const { micId, noiseSuppression, echoCancellation } = app().prefs;
    const audio: MediaTrackConstraints = { noiseSuppression, echoCancellation, autoGainControl: true };
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: micId ? { ...audio, deviceId: { exact: micId } } : audio });
    } catch (err) {
      // The chosen microphone may be unplugged. Use the default instead.
      if (!micId || !(err instanceof DOMException) || !/Overconstrained|NotFound/.test(err.name)) throw err;
      return navigator.mediaDevices.getUserMedia({ audio });
    }
  }

  /** Swaps the microphone mid-call after a settings change. */
  async refreshMic() {
    const old = this.mic;
    if (!old) return;
    try {
      const fresh = await this.captureMic();
      const from = old.getAudioTracks()[0]!;
      const to = fresh.getAudioTracks()[0]!;
      await Promise.all([...this.peers.values()].map((p) => p.replaceTrack(from, to)));
      from.stop();
      // Keep the same stream id, since that's how the others know it's the mic.
      old.removeTrack(from);
      old.addTrack(to);
      this.applyMute();
      this.watchLevel("me", old);
    } catch (err) {
      toast(micError(err), true);
    }
  }

  private applyMute() {
    const { muted, deafened, pttHeld } = ui();
    const open = !muted && !deafened && (app().prefs.inputMode === "voice" || pttHeld);
    this.mic?.getAudioTracks().forEach((t) => (t.enabled = open));
  }

  private announceState() {
    const { channelId, muted, deafened, local } = ui();
    if (!channelId) return;
    this.send({ op: "voice_update", muted: muted || deafened, deafened, camera: !!local.camera, screen: !!local.screen });
  }

  /** Anyone in the call starting or stopping, us included. */
  onScreenChange(channelId: string, on: boolean) {
    if (channelId === ui().channelId) (on ? playShare : playUnshare)();
  }

  toggleMute() {
    const { muted, deafened } = ui();
    // Unmuting while deafened undoes both, so you can hear the reply.
    if (deafened) setUi({ deafened: false, muted: false });
    else setUi({ muted: !muted });
    (ui().muted ? playMute : playUnmute)();
    this.applyMute();
    this.announceState();
  }

  toggleDeafen() {
    setUi({ deafened: !ui().deafened });
    (ui().deafened ? playMute : playUnmute)();
    this.applyMute();
    this.announceState();
  }

  // ------------------------------------------------------ camera and screen

  async toggleCamera() {
    if (ui().local.camera) return this.stopVideo("camera");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { max: 30 }, facingMode: "user" },
      });
      this.startVideo("camera", stream);
    } catch (err) {
      const denied = err instanceof DOMException && err.name === "NotAllowedError";
      toast(denied ? "Bro app can't use your camera. Allow it in your settings." : "Couldn't start your camera", true);
    }
  }

  async toggleScreen() {
    if (ui().local.screen) return this.stopVideo("screen");
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { height: { max: SCREEN_MAX_HEIGHT }, frameRate: { max: SCREEN_MAX_FPS } },
        audio: true,
      });
      this.startVideo("screen", stream);
    } catch (err) {
      // Closing the picker also lands here, and needs no message.
      if (!(err instanceof DOMException && err.name === "NotAllowedError")) toast("Couldn't share your screen", true);
    }
  }

  private startVideo(kind: "camera" | "screen", stream: MediaStream) {
    const track = stream.getVideoTracks()[0];
    if (!ui().channelId || !track) return stream.getTracks().forEach((t) => t.stop());
    // "detail" keeps text readable by dropping frames before sharpness.
    track.contentHint = kind === "screen" ? "detail" : "motion";
    // The browser's own "Stop sharing" button ends the track.
    track.onended = () => this.stopVideo(kind);
    setUi({ local: { ...ui().local, [kind]: stream } });
    for (const peer of this.peers.values()) peer.add(stream);
    this.announceState();
    if (kind === "camera") playUnmute();
  }

  private stopVideo(kind: "camera" | "screen") {
    const stream = ui().local[kind];
    if (!stream) return;
    const local = { ...ui().local };
    delete local[kind];
    setUi({ local });
    for (const peer of this.peers.values()) peer.remove(stream);
    stream.getTracks().forEach((t) => t.stop());
    this.announceState();
    if (kind === "camera") playMute();
  }

  outgoing(): Record<string, Kind> {
    const out: Record<string, Kind> = {};
    if (this.mic) out[this.mic.id] = "mic";
    for (const [kind, stream] of Object.entries(ui().local)) if (stream) out[stream.id] = kind as Kind;
    return out;
  }

  kindOf(track: MediaStreamTrack): Kind | null {
    if (this.mic?.getTracks().includes(track)) return "mic";
    for (const [kind, stream] of Object.entries(ui().local)) if (stream?.getTracks().includes(track)) return kind as Kind;
    return null;
  }

  // ---------------------------------------------------- speaking indicator

  watchLevel(id: string, stream: MediaStream | null) {
    const old = this.levels.get(id);
    if (old && old.stream === stream && id !== "me") return;
    old?.source.disconnect();
    this.levels.delete(id);
    if (stream?.getAudioTracks().length) {
      try {
        const ac = audioContext();
        const source = ac.createMediaStreamSource(stream);
        const analyser = ac.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        this.levels.set(id, { source, analyser, stream, lastLoud: 0 });
      } catch (err) {
        console.warn("No speaking indicator", err);
      }
    }
    if (this.levels.size && !this.levelTimer) this.levelTimer = setInterval(() => this.checkLevels(), 100);
    if (!this.levels.size && this.levelTimer) {
      clearInterval(this.levelTimer);
      this.levelTimer = null;
    }
  }

  private checkLevels() {
    const now = Date.now();
    const samples = new Float32Array(512);
    const speaking: Record<string, boolean> = {};
    for (const [id, level] of this.levels) {
      level.analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const x of samples) sum += x * x;
      if (Math.sqrt(sum / samples.length) > 0.012) level.lastLoud = now;
      // Hold briefly so it doesn't flicker between words.
      if (now - level.lastLoud < 300) speaking[id === "me" ? app().connId : id] = true;
    }
    const old = ui().speaking;
    const changed = Object.keys({ ...old, ...speaking }).some((id) => !!old[id] !== !!speaking[id]);
    if (changed) setUi({ speaking });
  }

  // ---------------------------------------------------------- push-to-talk

  private boundKey: string | null = null;

  private hold(held: boolean) {
    if (ui().pttHeld === held) return;
    setUi({ pttHeld: held });
    this.applyMute();
  }

  private keyDown = (e: KeyboardEvent) => {
    if (e.code === app().prefs.pttKey && !e.repeat) this.hold(true);
  };
  private keyUp = (e: KeyboardEvent) => {
    if (e.code === app().prefs.pttKey) this.hold(false);
  };
  private release = () => {
    if (!this.boundKey) this.hold(false);
  };

  async bindPushToTalk() {
    await this.unbindPushToTalk();
    const { inputMode, pttKey } = app().prefs;
    this.applyMute();
    if (inputMode !== "ptt" || !ui().channelId) return;
    window.addEventListener("keydown", this.keyDown);
    window.addEventListener("keyup", this.keyUp);
    window.addEventListener("blur", this.release);
    if (!isDesktop) return;
    // On desktop the key also works while another window is in front.
    try {
      const { register } = await import("@tauri-apps/plugin-global-shortcut");
      await register(pttKey, (e) => this.hold(e.state === "Pressed"));
      this.boundKey = pttKey;
    } catch (err) {
      console.warn("Global push-to-talk unavailable", err);
      toast("Push-to-talk only works while Bro app is focused on this system");
    }
  }

  private async unbindPushToTalk() {
    window.removeEventListener("keydown", this.keyDown);
    window.removeEventListener("keyup", this.keyUp);
    window.removeEventListener("blur", this.release);
    const key = this.boundKey;
    this.boundKey = null;
    if (!key) return;
    try {
      const { unregister } = await import("@tauri-apps/plugin-global-shortcut");
      await unregister(key);
    } catch (err) {
      console.warn("Couldn't release the push-to-talk key", err);
    }
  }
}

export const voice = new VoiceManager();
