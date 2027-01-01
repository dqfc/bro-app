import type { ClientOp, Friend, Message, ServerEvent } from "../../shared/protocol";
import { accounts, forgetAccount, rememberAccount } from "./accounts";
import { api, getToken, setToken } from "./api";
import { apiBase, save } from "./platform";
import {
  applyReady,
  channelMembers,
  findChannel,
  get,
  openModal,
  selectChannel,
  selectServer,
  set,
  toast,
  type MessageList,
  type State,
  withNicknames,
  openFriends,
} from "./store";
import { enablePush, isWatching, onFriend, onIncoming, onRing } from "./notifications";
import { voice } from "./voice";

let ws: WebSocket | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;
let lastPong = 0;

export function send(op: ClientOp) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(op));
}
voice.send = send;

const isActive = () => document.visibilityState === "visible" && document.hasFocus();

export function connect() {
  const token = getToken();
  if (!token || !apiBase()) return;
  disconnect();
  if (get().phase !== "ready") set({ phase: "connecting" });
  const socket = new WebSocket(`${apiBase().replace(/^http/, "ws")}/api/ws`);
  ws = socket;
  lastPong = Date.now();
  socket.onopen = () => send({ op: "identify", token, status: get().myStatus, active: isActive(), bro: true });
  socket.onmessage = (e) => {
    if (socket !== ws) return;
    lastPong = Date.now();
    if (e.data === "pong") return;
    handle(JSON.parse(e.data as string) as ServerEvent);
  };
  socket.onclose = () => {
    if (socket !== ws) return;
    ws = null;
    if (!getToken()) return;
    set({ online: false });
    const wait = Math.min(1000 * 2 ** retries++, 20_000) * (0.7 + Math.random() * 0.6);
    retryTimer = setTimeout(connect, wait);
  };
}

function disconnect() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  const old = ws;
  ws = null;
  old?.close();
}

setInterval(() => {
  if (ws?.readyState !== WebSocket.OPEN) return;
  if (Date.now() - lastPong > 60_000) return connect();
  ws.send("ping");
}, 25_000);

function wake() {
  send({ op: "active", active: isActive() });
  if (!isActive()) return;
  if (getToken() && ws?.readyState !== WebSocket.OPEN && ws?.readyState !== WebSocket.CONNECTING) {
    retries = 0;
    connect();
  }
  const { channelId } = get();
  if (channelId) markRead(channelId);
}
document.addEventListener("visibilitychange", wake);
window.addEventListener("focus", wake);
window.addEventListener("blur", wake);
window.addEventListener("online", wake);

/** Signs in, or switches to another account that's already signed in here. */
export function login(token: string) {
  clear();
  setToken(token);
  retries = 0;
  connect();
}

export async function logout() {
  await voice.leave();
  await api("POST", "logout", {}).catch(() => {});
  loggedOut();
}

/** Carries on as another account if there is one. */
function loggedOut() {
  forgetAccount(getToken());
  const next = accounts()[0];
  if (next) return login(next.token);
  clear();
  setToken(null);
}

function clear() {
  disconnect();
  void voice.leave();
  save("drafts", null);
  set({
    phase: "logged-out",
    me: null,
    users: {},
    servers: [],
    dms: [],
    friends: [],
    emojis: [],
    gifs: [],
    klipyKey: null,
    reads: {},
    messages: {},
    pending: {},
    drafts: {},
    replyingTo: {},
    voice: [],
    modal: null,
    ringing: null,
  });
}

// ------------------------------------------------------------------- events

function patchList(channelId: string, fn: (list: MessageList) => MessageList) {
  const { messages } = get();
  const list = messages[channelId];
  if (list) set({ messages: { ...messages, [channelId]: fn(list) } });
}

const replace = <T,>(list: T[], item: T, same: (x: T) => boolean) =>
  list.some(same) ? list.map((x) => (same(x) ? item : x)) : [...list, item];

function bumpChannel(m: Message) {
  const bump = <T extends { id: string; lastMessageId: number }>(c: T): T =>
    c.id === m.channelId ? { ...c, lastMessageId: Math.max(c.lastMessageId, m.id) } : c;
  const s = get();
  set({
    servers: s.servers.map((x) => (x.channels.some((c) => c.id === m.channelId) ? { ...x, channels: x.channels.map(bump) } : x)),
    dms: s.dms.map(bump).sort((a, b) => b.lastMessageId - a.lastMessageId),
  });
}

function handle(e: ServerEvent) {
  const s = get();
  switch (e.t) {
    case "ready":
      retries = 0;
      applyReady(e.d);
      rememberAccount(e.d.me);
      void voice.onReconnect();
      void enablePush(false).catch((err) => console.warn("Push isn't available", err));
      return;
    case "auth_failed":
      loggedOut();
      return toast("You've been logged out", true);
    case "message_create": {
      const m = e.d;
      const mine = m.authorId === s.me?.id;
      if (m.nonce && mine) dropPending(m.channelId, m.nonce);
      bumpChannel(m);
      patchList(m.channelId, (list) =>
        // While reading old history, new messages wait until you scroll down.
        list.hasAfter || list.items.some((x) => x.id === m.id) ? list : { ...list, items: [...list.items, m] },
      );
      const typing = { ...s.typing[m.channelId] };
      delete typing[m.authorId];
      set({ typing: { ...get().typing, [m.channelId]: typing } });
      if (mine) {
        setRead(m.channelId, m.id, 0);
      } else {
        const ch = findChannel(m.channelId);
        const counts = ch?.type === "dm" || (s.me && m.mentions.includes(s.me.id));
        if (counts) {
          const read = get().reads[m.channelId];
          setRead(m.channelId, read?.lastReadId ?? 0, (read?.mentionCount ?? 0) + 1);
        }
        onIncoming(m);
        if (isWatching(m.channelId)) markRead(m.channelId);
      }
      return;
    }
    case "message_update":
      return patchList(e.d.channelId, (list) => ({
        ...list,
        items: list.items.map((m) =>
          m.id === e.d.id
            ? e.d
            : m.replyTo?.id === e.d.id
              ? { ...m, replyTo: { ...m.replyTo, content: e.d.content.slice(0, 200) } }
              : m,
        ),
      }));
    case "message_delete":
      if (s.replyingTo[e.d.channelId]?.id === e.d.id) {
        set({ replyingTo: { ...s.replyingTo, [e.d.channelId]: undefined } });
      }
      return patchList(e.d.channelId, (list) => ({
        ...list,
        items: list.items
          .filter((m) => m.id !== e.d.id)
          .map((m) => (m.replyTo?.id === e.d.id ? { ...m, replyTo: null, replyDeleted: true } : m)),
      }));
    case "typing": {
      const until = Date.now() + 6000;
      set({ typing: { ...s.typing, [e.d.channelId]: { ...s.typing[e.d.channelId], [e.d.userId]: until } } });
      setTimeout(() => {
        const now = get().typing[e.d.channelId];
        if (now?.[e.d.userId] !== until) return;
        const next = { ...now };
        delete next[e.d.userId];
        set({ typing: { ...get().typing, [e.d.channelId]: next } });
      }, 6000);
      return;
    }
    case "presence": {
      const presence = { ...s.presence };
      if (e.d.status === "offline") delete presence[e.d.userId];
      else presence[e.d.userId] = e.d.status;
      return set({ presence });
    }
    case "user_update":
      return set({ users: withNicknames({ ...s.users, [e.d.id]: e.d }, s.friends), me: e.d.id === s.me?.id ? e.d : s.me });
    case "server_upsert": {
      const isNew = !s.servers.some((x) => x.id === e.d.id);
      set({ servers: replace(s.servers, e.d, (x) => x.id === e.d.id) });
      if (isNew) {
        // Matches the server, which counts everything before you joined as read.
        const reads = { ...get().reads };
        for (const c of e.d.channels) reads[c.id] ??= { channelId: c.id, lastReadId: c.lastMessageId, mentionCount: 0 };
        set({ reads });
      }
      if (s.serverId === e.d.id && !e.d.channels.some((c) => c.id === s.channelId)) selectServer(e.d.id);
      return;
    }
    case "gifs":
      return set({ gifs: e.d });
    case "emojis":
      return set({ emojis: e.d });
    case "server_remove":
      set({ servers: s.servers.filter((x) => x.id !== e.d.id) });
      if (s.serverId === e.d.id) selectServer(get().servers[0]?.id ?? null);
      return;
    case "dm_upsert":
      return set({ dms: replace(s.dms, e.d, (x) => x.id === e.d.id) });
    case "dm_remove":
      set({ dms: s.dms.filter((x) => x.id !== e.d.id) });
      if (s.channelId === e.d.id) openFriends();
      return;
    case "friend_update": {
      const known = s.friends.find((f) => f.userId === e.d.userId)?.state;
      const friends = replace(s.friends, e.d, (f) => f.userId === e.d.userId);
      set({ friends, users: withNicknames(s.users, friends) });
      if (e.d.state === "incoming" && !known) onFriend(e.d.userId, "Sent you a friend request");
      if (e.d.state === "friend" && known === "outgoing") onFriend(e.d.userId, "Accepted your friend request");
      return;
    }
    case "friend_remove": {
      const friends = s.friends.filter((f) => f.userId !== e.d.userId);
      return set({ friends, users: withNicknames(s.users, friends) });
    }
    case "read":
      return set({ reads: { ...s.reads, [e.d.channelId]: e.d } });
    case "voice_state": {
      const before = s.voice.find((v) => v.connId === e.d.connId);
      if (before && before.screen !== e.d.screen) voice.onScreenChange(e.d.channelId, e.d.screen);
      set({ voice: replace(s.voice, e.d, (v) => v.connId === e.d.connId) });
      return voice.onPeerState(e.d, !s.voice.some((v) => v.connId === e.d.connId));
    }
    case "voice_leave": {
      const left = s.voice.filter((v) => v.connId !== e.d.connId);
      set({ voice: left });
      if (s.ringing?.channelId === e.d.channelId && !left.some((v) => v.channelId === e.d.channelId)) {
        set({ ringing: null });
      }
      return voice.onPeerLeft(e.d.connId);
    }
    case "voice_kicked":
      void voice.leave(false);
      return toast(e.d.reason);
    case "call_ring":
      return onRing(e.d.channelId, e.d.fromUserId);
    case "modal_open":
      return openModal({ kind: "app-form", form: e.d });
    case "signal":
      return void voice.onSignal(e.d.from, e.d.data);
  }
}

function setRead(channelId: string, lastReadId: number, mentionCount: number) {
  set({ reads: { ...get().reads, [channelId]: { channelId, lastReadId, mentionCount } } });
}

export function markRead(channelId: string) {
  const s = get();
  const ch = findChannel(channelId);
  if (!ch || !s.online || s.messages[channelId]?.hasAfter) return;
  if (ch.lastMessageId <= (s.reads[channelId]?.lastReadId ?? 0)) return;
  setRead(channelId, ch.lastMessageId, 0);
  void api("POST", `channels/${channelId}/read`, { messageId: ch.lastMessageId }).catch(() => {});
}

// ----------------------------------------------------------------- messages

const loading = new Set<string>();

async function fetchPage(channelId: string, query: string, merge: (page: MessageList, old?: MessageList) => MessageList) {
  const key = `${channelId}?${query}`;
  if (loading.has(key)) return;
  loading.add(key);
  try {
    const page = await api<{ messages: Message[]; hasBefore: boolean; hasAfter: boolean }>(
      "GET",
      `channels/${channelId}/messages?${query}`,
    );
    const next: MessageList = { items: page.messages, hasBefore: page.hasBefore, hasAfter: page.hasAfter };
    const { messages } = get();
    set({ messages: { ...messages, [channelId]: merge(next, messages[channelId]) } });
  } finally {
    loading.delete(key);
  }
}

export const loadLatest = (channelId: string) => fetchPage(channelId, "", (page) => page);
export const loadAround = (channelId: string, id: number) => fetchPage(channelId, `around=${id}`, (page) => page);

export function loadOlder(channelId: string) {
  const first = get().messages[channelId]?.items[0];
  if (!first) return Promise.resolve();
  return fetchPage(channelId, `before=${first.id}`, (page, old) =>
    // The list may have been reloaded while this was in flight.
    old?.items[0]?.id === first.id
      ? { items: [...page.items, ...old.items], hasBefore: page.hasBefore, hasAfter: old.hasAfter }
      : (old ?? page),
  );
}
export function loadNewer(channelId: string) {
  const last = get().messages[channelId]?.items.at(-1);
  if (!last) return Promise.resolve();
  return fetchPage(channelId, `after=${last.id}`, (page, old) =>
    old?.items.at(-1)?.id === last.id
      ? { items: [...old.items, ...page.items], hasBefore: old.hasBefore, hasAfter: page.hasAfter }
      : (old ?? page),
  );
}

function updatePending(channelId: string, fn: (list: NonNullable<State["pending"][string]>) => State["pending"][string]) {
  const { pending } = get();
  set({ pending: { ...pending, [channelId]: fn(pending[channelId] ?? []) } });
}
const dropPending = (channelId: string, nonce: string) =>
  updatePending(channelId, (list) => list.filter((p) => p.nonce !== nonce));

export async function sendMessage(
  channelId: string,
  content: string,
  attachments: State["pending"][string][number]["attachments"],
  replyTo: number | null,
) {
  if (get().messages[channelId]?.hasAfter) void loadLatest(channelId);
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  updatePending(channelId, (list) => [
    ...list,
    { nonce, content, attachments, replyTo, createdAt: Date.now(), error: null },
  ]);
  await deliver(channelId, nonce);
}

export async function deliver(channelId: string, nonce: string) {
  const p = get().pending[channelId]?.find((x) => x.nonce === nonce);
  if (!p) return;
  updatePending(channelId, (list) => list.map((x) => (x.nonce === nonce ? { ...x, error: null } : x)));
  try {
    const sent = await api<Message>("POST", `channels/${channelId}/messages`, {
      content: p.content,
      attachments: p.attachments.map((a) => a.id),
      replyTo: p.replyTo,
      nonce,
    });
    // Usually the socket got here first; this covers it being down.
    dropPending(channelId, nonce);
    patchList(channelId, (list) =>
      list.hasAfter || list.items.some((x) => x.id === sent.id) ? list : { ...list, items: [...list.items, sent] },
    );
  } catch (err) {
    const error = err instanceof Error ? err.message : "Couldn't send";
    updatePending(channelId, (list) => list.map((x) => (x.nonce === nonce ? { ...x, error } : x)));
  }
}
export const discard = dropPending;

export async function openDm(userIds: string[]) {
  const ch = await api<{ id: string }>("POST", "dms", { userIds });
  // The socket event normally lands first, but don't rely on it.
  if (!findChannel(ch.id)) set({ dms: [ch as State["dms"][number], ...get().dms] });
  selectChannel(ch.id);
  return ch.id;
}

export const addFriend = (who: { username: string } | { userId: string }) => api<Friend>("POST", "friends", who);
/** Your own name for a friend. Leave it empty to go back to theirs. */
export const nameFriend = (userId: string, nickname: string) => api<Friend>("PATCH", `friends/${userId}`, { nickname });
export const removeFriend = (userId: string) => api("DELETE", `friends/${userId}`);

export const isInChannel = (userId: string, channelId: string) => {
  const ch = findChannel(channelId);
  return !!ch && channelMembers(ch).includes(userId);
};
