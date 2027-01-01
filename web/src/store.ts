import { create } from "zustand";
import type {
  Attachment,
  Channel,
  CustomEmoji,
  FavoriteGif,
  Friend,
  Message,
  ModalForm,
  PresenceStatus,
  ReadState,
  ReadyPayload,
  Role,
  Server,
  User,
  VoiceState,
} from "../../shared/protocol";
import { load, save } from "./platform";

export interface MessageList {
  items: Message[];
  hasBefore: boolean;
  hasAfter: boolean;
}

export interface PendingMessage {
  nonce: string;
  content: string;
  attachments: Attachment[];
  replyTo: number | null;
  createdAt: number;
  error: string | null;
}

export type Modal =
  | { kind: "add-server" }
  | { kind: "server-settings"; serverId: string; tab?: string }
  | { kind: "create-channel"; serverId: string; type: "text" | "voice" }
  | { kind: "edit-channel"; channelId: string }
  | { kind: "invite"; serverId: string }
  | { kind: "join"; code: string }
  | { kind: "accounts" }
  | { kind: "add-account" }
  | { kind: "settings"; tab?: string }
  | { kind: "profile"; userId: string }
  | { kind: "new-dm" }
  | { kind: "add-people"; channelId: string }
  | { kind: "forward"; message: Message }
  | { kind: "app-form"; form: ModalForm }
  | { kind: "image"; src: string; name: string; videos?: string[] }
  | { kind: "confirm"; title: string; body: string; action: string; run: () => Promise<unknown> };

/** The open server's emoji win if two servers share a name. */
export function serversHereFirst(s: State = get()): Server[] {
  return [...s.servers].sort((a, b) => Number(b.id === s.serverId) - Number(a.id === s.serverId));
}

export function findEmoji(name: string, s: State = get()): CustomEmoji | undefined {
  const lower = name.toLowerCase();
  for (const server of serversHereFirst(s)) {
    const found = server.emojis.find((e) => e.name === lower);
    if (found) return found;
  }
  return s.emojis.find((e) => e.name === lower);
}

/** Emoji from servers you aren't in, which you can still use. */
export function otherEmojis(s: State = get()): CustomEmoji[] {
  const mine = new Set(s.servers.flatMap((x) => x.emojis.map((e) => e.name)));
  return s.emojis.filter((e, i) => !mine.has(e.name) && s.emojis.findIndex((x) => x.name === e.name) === i);
}

/** Someone as you see them: displayName is your nickname for them, if you've picked one. */
export type Person = User & { realName?: string };

export function withNicknames(users: Record<string, Person>, friends: Friend[]): Record<string, Person> {
  const nicknames = new Map(friends.map((f) => [f.userId, f.nickname]));
  return Object.fromEntries(
    Object.entries(users).map(([id, u]) => {
      const nickname = nicknames.get(id);
      const realName = u.realName ?? u.displayName;
      if (nickname ? u.realName && u.displayName === nickname : !u.realName) return [id, u];
      return [id, { ...u, displayName: nickname ?? realName, realName: nickname ? realName : undefined }];
    }),
  );
}

export interface Prefs {
  theme: "system" | "dark" | "night" | "light";
  inputMode: "voice" | "ptt";
  /** KeyboardEvent.code */
  pttKey: string;
  micId: string;
  speakerId: string;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  sounds: boolean;
  desktopNotifications: boolean;
  /** Per person playback volume, 0 to 1. */
  volumes: Record<string, number>;
}

const DEFAULT_PREFS: Prefs = {
  theme: "system",
  inputMode: "voice",
  pttKey: "F8",
  micId: "",
  speakerId: "",
  noiseSuppression: true,
  echoCancellation: true,
  sounds: true,
  desktopNotifications: true,
  volumes: {},
};

export interface State {
  phase: "logged-out" | "connecting" | "ready";
  /** False while the socket is down after having been ready. */
  online: boolean;
  connId: string;
  me: User | null;
  users: Record<string, Person>;
  servers: Server[];
  dms: Channel[];
  friends: Friend[];
  emojis: CustomEmoji[];
  reads: Record<string, ReadState>;
  presence: Record<string, PresenceStatus>;
  myStatus: PresenceStatus;
  voice: VoiceState[];
  fileTicket: string;
  vapidPublicKey: string | null;
  gifs: FavoriteGif[];
  klipyKey: string | null;
  email: string | null;
  emailEnabled: boolean;

  serverId: string | null; // null means direct messages
  /** The Friends page was left open, so come back to it. */
  onFriends: boolean;
  channelId: string | null;
  /** Remembers where you were in each server. */
  lastChannel: Record<string, string>;
  /** Message to scroll to and highlight. */
  jumpTo: number | null;

  messages: Record<string, MessageList>;
  pending: Record<string, PendingMessage[]>;
  drafts: Record<string, string>;
  typing: Record<string, Record<string, number>>;
  replyingTo: Record<string, Message | undefined>;

  ringing: { channelId: string; fromUserId: string } | null;
  modal: Modal | null;
  /** Which full-width pane phones show. */
  drawer: boolean;
  showMembers: boolean;
  sidePanel: "pins" | "search" | null;
  toast: { id: number; text: string; bad: boolean } | null;
  prefs: Prefs;
}

export const useStore = create<State>()(() => ({
  phase: "logged-out",
  online: true,
  connId: "",
  me: null,
  users: {},
  servers: [],
  dms: [],
  friends: [],
  emojis: [],
  reads: {},
  presence: {},
  myStatus: load<PresenceStatus>("status", "online"),
  voice: [],
  fileTicket: "",
  vapidPublicKey: null,
  gifs: [],
  klipyKey: null,
  email: null,
  emailEnabled: false,
  serverId: load<string | null>("serverId", null),
  onFriends: load("onFriends", false),
  channelId: load<string | null>("channelId", null),
  lastChannel: load("lastChannel", {}),
  jumpTo: null,
  messages: {},
  pending: {},
  drafts: load("drafts", {}),
  typing: {},
  replyingTo: {},
  ringing: null,
  modal: null,
  drawer: false,
  showMembers: load("showMembers", true),
  sidePanel: null,
  toast: null,
  prefs: { ...DEFAULT_PREFS, ...load<Partial<Prefs>>("prefs", {}) },
}));

export const get = useStore.getState;
export const set = useStore.setState;

// ------------------------------------------------------------------ actions

let toastId = 0;
export function toast(text: string, bad = false) {
  const id = ++toastId;
  set({ toast: { id, text, bad } });
  setTimeout(() => get().toast?.id === id && set({ toast: null }), 4000);
}

export function setPrefs(patch: Partial<Prefs>) {
  const prefs = { ...get().prefs, ...patch };
  save("prefs", prefs);
  set({ prefs });
}

export const openModal = (modal: Modal | null) => set({ modal });

export function applyReady(d: ReadyPayload) {
  const users = withNicknames(Object.fromEntries(d.users.map((u) => [u.id, u])), d.friends);
  set({
    phase: "ready",
    online: true,
    connId: d.connId,
    me: d.me,
    users,
    servers: d.servers,
    dms: d.dms,
    friends: d.friends,
    emojis: d.emojis,
    reads: Object.fromEntries(d.reads.map((r) => [r.channelId, r])),
    presence: d.presence,
    voice: d.voice,
    fileTicket: d.fileTicket,
    vapidPublicKey: d.vapidPublicKey,
    gifs: d.gifs,
    klipyKey: d.klipyKey,
    email: d.email,
    emailEnabled: d.emailEnabled,
    // Anything cached may be out of date after a reconnect.
    messages: {},
    typing: {},
  });
  // Drop back somewhere sensible if the last place is gone.
  const { channelId, serverId, onFriends } = get();
  if (onFriends) return;
  if (channelId && findChannel(channelId)) return;
  if (serverId && d.servers.some((s) => s.id === serverId)) selectServer(serverId);
  else if (d.servers[0]) selectServer(d.servers[0].id);
  else set({ serverId: null, channelId: null });
}

export function selectChannel(channelId: string, jumpTo: number | null = null) {
  const ch = findChannel(channelId);
  if (!ch) return;
  const serverId = ch.serverId;
  const lastChannel = { ...get().lastChannel, [serverId ?? "dms"]: channelId };
  save("lastChannel", lastChannel);
  save("channelId", channelId);
  save("serverId", serverId);
  save("onFriends", null);
  set({ serverId, channelId, lastChannel, onFriends: false, jumpTo, drawer: false, sidePanel: jumpTo ? get().sidePanel : null });
}

/** Leaves the open conversation for the list of friends. */
export function openFriends() {
  const lastChannel = { ...get().lastChannel };
  delete lastChannel.dms;
  save("lastChannel", lastChannel);
  save("channelId", null);
  save("serverId", null);
  save("onFriends", true);
  set({ serverId: null, channelId: null, lastChannel, onFriends: true, jumpTo: null, drawer: false, sidePanel: null });
}

export function selectServer(serverId: string | null) {
  const { servers, dms, lastChannel } = get();
  const remembered = lastChannel[serverId ?? "dms"];
  if (!serverId && !dms.some((c) => c.id === remembered)) {
    const { drawer } = get();
    openFriends();
    return set({ drawer });
  }
  const channels = serverId ? (servers.find((s) => s.id === serverId)?.channels ?? []) : dms;
  const next =
    channels.find((c) => c.id === remembered) ?? channels.find((c) => c.type !== "voice") ?? channels[0];
  if (next) {
    const { drawer } = get();
    selectChannel(next.id);
    // Picking a server keeps the drawer open, so you can then pick a channel.
    set({ drawer });
  } else {
    save("serverId", serverId);
    save("channelId", null);
    save("onFriends", null);
    set({ serverId, channelId: null, onFriends: false });
  }
}

export function setDraft(channelId: string, text: string) {
  const drafts = { ...get().drafts };
  if (text) drafts[channelId] = text;
  else delete drafts[channelId];
  save("drafts", drafts);
  set({ drafts });
}

// ---------------------------------------------------------------- selectors

export function findChannel(id: string | null, s: State = get()): Channel | null {
  if (!id) return null;
  for (const server of s.servers) {
    const ch = server.channels.find((c) => c.id === id);
    if (ch) return ch;
  }
  return s.dms.find((c) => c.id === id) ?? null;
}

export function dmName(ch: Channel, s: State = get()): string {
  if (ch.name) return ch.name;
  const others = (ch.memberIds ?? []).filter((id) => id !== s.me?.id);
  return others.map((id) => s.users[id]?.displayName ?? "Unknown").join(", ") || "Just you";
}

export const isGroup = (ch: Channel) => ch.group ?? (ch.memberIds?.length ?? 0) > 2;

export function channelTitle(ch: Channel, s: State = get()): string {
  return ch.type === "dm" ? dmName(ch, s) : ch.name;
}

export function channelMembers(ch: Channel, s: State = get()): string[] {
  if (ch.memberIds) return ch.memberIds;
  return s.servers.find((x) => x.id === ch.serverId)?.members.map((m) => m.userId) ?? [];
}

export function myRole(serverId: string | null, s: State = get()): Role | null {
  return s.servers.find((x) => x.id === serverId)?.members.find((m) => m.userId === s.me?.id)?.role ?? null;
}
export const canManage = (serverId: string | null, s: State = get()) => {
  const role = myRole(serverId, s);
  return role === "owner" || role === "admin";
};

export const isUnread = (ch: Channel, s: State = get()) => ch.lastMessageId > (s.reads[ch.id]?.lastReadId ?? 0);
export const mentionsIn = (ch: Channel, s: State = get()) => (isUnread(ch, s) ? (s.reads[ch.id]?.mentionCount ?? 0) : 0);
export const friendRequests = (s: State = get()) =>
  s.friends.filter((f) => f.state === "incoming" && !s.users[f.userId]?.disabled).length;
export const totalMentions = (s: State = get()) =>
  friendRequests(s) +
  [...s.dms, ...s.servers.flatMap((x) => x.channels)].reduce((n, ch) => n + mentionsIn(ch, s), 0);
