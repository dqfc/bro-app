import joinUrl from "./assets/sounds/join.mp3";
import leaveUrl from "./assets/sounds/leave.mp3";
import messageUrl from "./assets/sounds/message.mp3";
import muteUrl from "./assets/sounds/mute.mp3";
import ringUrl from "./assets/sounds/ring.mp3";
import shareUrl from "./assets/sounds/share.mp3";
import unmuteUrl from "./assets/sounds/unmute.mp3";
import unshareUrl from "./assets/sounds/unshare.mp3";
import { get } from "./store";

const URLS = { message: messageUrl, join: joinUrl, leave: leaveUrl, mute: muteUrl, unmute: unmuteUrl, share: shareUrl, unshare: unshareUrl, ring: ringUrl };
type Sound = keyof typeof URLS;

let ctx: AudioContext | null = null;

/** Shared context, resumed on demand because browsers start it paused. */
export function audioContext(): AudioContext {
  ctx ??= new AudioContext();
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
  return ctx;
}

const loaded = new Map<Sound, Promise<AudioBuffer>>();
function load(sound: Sound): Promise<AudioBuffer> {
  let buffer = loaded.get(sound);
  if (!buffer) {
    buffer = fetch(URLS[sound])
      .then((res) => {
        if (!res.ok) throw new Error(`Couldn't load the ${sound} sound: ${res.status}`);
        return res.arrayBuffer();
      })
      .then((bytes) => audioContext().decodeAudioData(bytes));
    loaded.set(sound, buffer);
    // Try again next time if it failed.
    buffer.catch(() => loaded.delete(sound));
  }
  return buffer;
}

function start(buffer: AudioBuffer, loop = false): AudioBufferSourceNode {
  const ac = audioContext();
  const source = ac.createBufferSource();
  source.buffer = buffer;
  source.loop = loop;
  source.connect(ac.destination);
  source.start();
  return source;
}

async function play(sound: Sound) {
  if (!get().prefs.sounds) return;
  const asked = Date.now();
  try {
    const buffer = await load(sound);
    await audioContext().resume();
    // Browsers hold sound back until the first click. Drop anything that's
    // stale by then, so missed sounds don't all play at once.
    if (Date.now() - asked < 1500) start(buffer);
  } catch (err) {
    console.warn(err);
  }
}

export const playMessage = () => void play("message");
export const playJoin = () => void play("join");
export const playLeave = () => void play("leave");
export const playMute = () => void play("mute");
export const playUnmute = () => void play("unmute");
export const playShare = () => void play("share");
export const playUnshare = () => void play("unshare");

/** Set while a call is ringing. */
let ringing: { source?: AudioBufferSourceNode } | null = null;

export function startRinging() {
  if (ringing || !get().prefs.sounds) return;
  const ring: { source?: AudioBufferSourceNode } = (ringing = {});
  load("ring").then(
    (buffer) => {
      // The call may have been answered while the sound was loading.
      if (ringing === ring) ring.source = start(buffer, true);
    },
    (err) => console.warn(err),
  );
}

export function stopRinging() {
  ringing?.source?.stop();
  ringing = null;
}

/** Fetches the sounds ahead of time so the first one isn't late. */
export function preloadSounds() {
  if (!get().prefs.sounds) return;
  for (const sound of Object.keys(URLS) as Sound[]) load(sound).catch(() => {});
}
