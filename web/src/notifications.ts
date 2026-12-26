import type { Message } from "../../shared/protocol";
import { api } from "./api";
import { isAndroidApp, isDesktop, isMobileApp } from "./platform";
import { channelMembers, findChannel, get, selectChannel, toast, useStore } from "./store";
import { playMessage } from "./sounds";

export const pushSupported = () =>
  isMobileApp
    ? isAndroidApp && import.meta.env.VITE_FCM === "1"
    : !isDesktop && "serviceWorker" in navigator && "PushManager" in window && !!get().vapidPublicKey;

let webPushOn = false;

function keyBytes(b64: string) {
  const bin = atob(b64.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Registers this device for push. `ask` may show the system prompt. */
export async function enablePush(ask: boolean): Promise<boolean> {
  if (!pushSupported()) return false;
  if (isAndroidApp) {
    const { PushNotifications } = await import("@capacitor/push-notifications");
    let { receive } = await PushNotifications.checkPermissions();
    if (receive !== "granted" && ask) ({ receive } = await PushNotifications.requestPermissions());
    if (receive !== "granted") return false;
    await PushNotifications.removeAllListeners();
    await PushNotifications.addListener("registration", (t) => void api("POST", "push", { kind: "fcm", data: t.value }));
    await PushNotifications.addListener("pushNotificationActionPerformed", (e) => {
      const id = (e.notification.data as { channelId?: string } | undefined)?.channelId;
      if (id) selectChannel(id);
    });
    await PushNotifications.register();
    return true;
  }
  if (Notification.permission === "default" && ask) await Notification.requestPermission();
  if (Notification.permission !== "granted") return false;
  const reg = await navigator.serviceWorker.ready;
  const key = keyBytes(get().vapidPublicKey!);
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with an older key can't be used, so start over.
  const oldKey = sub?.options.applicationServerKey;
  if (sub && oldKey && new Uint8Array(oldKey).some((b, i) => b !== key[i])) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api("POST", "push", { kind: "web", data: sub.toJSON() });
  webPushOn = true;
  return true;
}

/** Asks for permission to show notifications while the app is open. */
export async function askToNotify(): Promise<boolean> {
  if (pushSupported()) return enablePush(true);
  if (isDesktop) {
    const n = await import("@tauri-apps/plugin-notification");
    return (await n.isPermissionGranted()) || (await n.requestPermission()) === "granted";
  }
  return "Notification" in window && (await Notification.requestPermission()) === "granted";
}

async function show(title: string, body: string, channelId: string) {
  if (!get().prefs.desktopNotifications || isMobileApp) return;
  if (isDesktop) {
    const n = await import("@tauri-apps/plugin-notification");
    if (await n.isPermissionGranted()) n.sendNotification({ title, body });
    return;
  }
  // With push on, the service worker shows it instead.
  if (webPushOn || !("Notification" in window) || Notification.permission !== "granted") return;
  const shown = new Notification(title, { body, tag: channelId || undefined, icon: "/icon-192.png" });
  shown.onclick = () => {
    window.focus();
    selectChannel(channelId);
    shown.close();
  };
}

export const isWatching = (channelId: string) =>
  get().channelId === channelId && document.visibilityState === "visible" && document.hasFocus();

export function onIncoming(m: Message) {
  const s = get();
  const ch = findChannel(m.channelId);
  if (!ch || !s.me || m.authorId === s.me.id || isWatching(m.channelId)) return;
  if (ch.type !== "dm" && !m.mentions.includes(s.me.id)) return;
  if (s.myStatus === "dnd") return;
  playMessage();
  const from = m.webhook?.name ?? s.users[m.authorId]?.displayName ?? "Someone";
  const body = m.content.slice(0, 180) || (m.attachments.length ? "Sent a file" : "Sent a message");
  void show(ch.type === "dm" ? from : `${from} in #${ch.name}`, body, ch.id);
}

export function onFriend(userId: string, what: string) {
  const s = get();
  if (s.myStatus === "dnd") return;
  const name = s.users[userId]?.displayName ?? "Someone";
  playMessage();
  if (document.hasFocus()) toast(`${name} ${what.charAt(0).toLowerCase()}${what.slice(1)}`);
  else void show(name, what, "");
}

export function onRing(channelId: string, fromUserId: string) {
  const ch = findChannel(channelId);
  if (!ch || !channelMembers(ch).includes(fromUserId) || get().myStatus === "dnd") return;
  useStore.setState({ ringing: { channelId, fromUserId } });
  if (!document.hasFocus()) void show(get().users[fromUserId]?.displayName ?? "Someone", "Is calling you", channelId);
}
