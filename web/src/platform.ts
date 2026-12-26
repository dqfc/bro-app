import { Capacitor, registerPlugin } from "@capacitor/core";

export const isDesktop = "__TAURI_INTERNALS__" in window;
export const isMobileApp = Capacitor.isNativePlatform();
export const isAndroidApp = Capacitor.getPlatform() === "android";
export const isInstalled = isDesktop || isMobileApp;
export const isTouch = matchMedia("(pointer: coarse)").matches;
export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);

export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`bro.${key}`);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}
export function save(key: string, value: unknown) {
  try {
    if (value === null || value === undefined) localStorage.removeItem(`bro.${key}`);
    else localStorage.setItem(`bro.${key}`, JSON.stringify(value));
  } catch {
    // Private browsing can refuse storage. The app still works for this visit.
  }
}

const trimSlash = (s: string) => s.replace(/\/+$/, "");

/** Where the backend lives. Empty when an installed app hasn't been told yet. */
export function apiBase(): string {
  if (!isInstalled) return location.origin;
  return trimSlash(load("server", "") || import.meta.env.VITE_API_BASE || "");
}
export function setApiBase(address: string) {
  const withScheme = /^https?:\/\//.test(address.trim()) ? address.trim() : `https://${address.trim()}`;
  save("server", trimSlash(new URL(withScheme).origin));
}

/** Keeps calls running while the phone is locked or another app is open. */
interface VoiceServicePlugin {
  start(options: { title: string }): Promise<void>;
  stop(): Promise<void>;
}
const VoiceService = registerPlugin<VoiceServicePlugin>("VoiceService");

export async function keepCallAlive(title: string | null) {
  if (!isAndroidApp) return;
  try {
    await (title ? VoiceService.start({ title }) : VoiceService.stop());
  } catch (err) {
    console.warn("Voice service unavailable", err);
  }
}

export async function openExternal(url: string) {
  if (isDesktop) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
