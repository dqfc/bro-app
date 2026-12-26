export const isDesktop = "__TAURI_INTERNALS__" in window;
export const isTouch = matchMedia("(pointer: coarse)").matches;
export const isAndroid = !isDesktop && /Android/.test(navigator.userAgent);
export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);

export const APK_URL = "https://github.com/dqfc/bro-app/releases/latest/download/BroApp-Android.apk";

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

/** Where the backend lives. Empty when a desktop app hasn't been told yet. */
export function apiBase(): string {
  if (!isDesktop) return location.origin;
  return trimSlash(load("server", "") || import.meta.env.VITE_API_BASE || "");
}
export function setApiBase(address: string) {
  const withScheme = /^https?:\/\//.test(address.trim()) ? address.trim() : `https://${address.trim()}`;
  save("server", trimSlash(new URL(withScheme).origin));
}

export async function openExternal(url: string) {
  if (isDesktop) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
