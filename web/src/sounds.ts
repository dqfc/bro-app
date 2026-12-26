import { get } from "./store";

let ctx: AudioContext | null = null;

/** Shared context, resumed on demand because browsers start it paused. */
export function audioContext(): AudioContext {
  ctx ??= new AudioContext();
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
  return ctx;
}

function tones(notes: [frequency: number, start: number, length: number][], volume = 0.08) {
  if (!get().prefs.sounds) return;
  try {
    const ac = audioContext();
    for (const [frequency, start, length] of notes) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      const at = ac.currentTime + start;
      osc.type = "triangle";
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(volume, at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
      osc.connect(gain).connect(ac.destination);
      osc.start(at);
      osc.stop(at + length);
    }
  } catch {
    // No audio output. Nothing to do.
  }
}

export const playMessage = () => tones([[660, 0, 0.12], [880, 0.07, 0.18]]);
export const playJoin = () => tones([[392, 0, 0.12], [587, 0.09, 0.18]]);
export const playLeave = () => tones([[587, 0, 0.12], [392, 0.09, 0.18]]);
export const playMute = () => tones([[330, 0, 0.09]]);
export const playUnmute = () => tones([[494, 0, 0.09]]);

let ringTimer: ReturnType<typeof setInterval> | null = null;
export function startRinging() {
  if (ringTimer) return;
  const ring = () => tones([[523, 0, 0.25], [659, 0.2, 0.25], [784, 0.4, 0.4]], 0.12);
  ring();
  ringTimer = setInterval(ring, 2200);
}
export function stopRinging() {
  if (ringTimer) clearInterval(ringTimer);
  ringTimer = null;
}
