// Types shared by the worker and every client.

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_ATTACHMENTS = 10;
export const MAX_NOTE_LENGTH = 1000;
export const MAX_FAVORITE_GIFS = 500;
export const MESSAGE_PAGE = 50;
export const MAX_EMBEDS = 5;
/** Each application has one bot, so this covers both. */
export const MAX_APPS_PER_USER = 25;
export const MAX_REDIRECTS = 10;
export const MAX_TEAM = 10;
export const MAX_EMOJIS_PER_APP = 50;
export const MAX_WEBHOOKS_PER_CHANNEL = 10;
export const MAX_EMOJIS_PER_SERVER = 100;
export const MAX_EMOJI_BYTES = 1024 * 1024;

/** Image types the image host accepts. Everything else goes to IDrive e2. */
export const IMAGE_HOST_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/bmp",
];

export type Role = "owner" | "admin" | "member";
export type PresenceStatus = "online" | "idle" | "dnd" | "bro";
export const STATUSES: readonly PresenceStatus[] = ["online", "idle", "dnd", "bro"];

export interface User {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  pronouns: string;
  bio: string;
  statusText: string;
  isAppOwner: boolean;
  disabled: boolean;
  isBot: boolean;
  /** Bots only: who made it, and the slash commands it suggests. */
  botOwnerId: string | null;
  commands: BotCommand[];
  /** Bots only: whether anyone can add it to their server. */
  botPublic?: boolean;
  /** Bots only: commands in the Apps menu of people and messages. */
  menuCommands?: BotCommand[];
}

export type OptionType = "string" | "integer" | "number" | "boolean" | "user" | "channel";
export interface CommandOption {
  name: string;
  description: string;
  type: OptionType;
  required: boolean;
  choices?: { name: string; value: string | number }[];
}

export interface BotCommand {
  name: string;
  description: string;
  /** Shown after the name, such as "<dice>". */
  usage: string;
  /** "user" and "message" commands are in the Apps menu of a profile or message. Left out for slash commands. */
  type?: "user" | "message";
  /** Set when the app gets an interaction for it. Without this, it's only a suggestion and the bot reads the message. */
  options?: CommandOption[];
}

export type ButtonStyle = "primary" | "secondary" | "success" | "danger";
/** Things to press under a bot's message. */
export type MessageComponent =
  | { type: "button"; label: string; style: ButtonStyle; customId?: string; url?: string; disabled?: true }
  | {
      type: "select";
      customId: string;
      placeholder?: string;
      min: number;
      max: number;
      options: { label: string; value: string; description?: string }[];
      disabled?: true;
    };

export interface ModalField {
  customId: string;
  label: string;
  style: "short" | "paragraph";
  placeholder?: string;
  value?: string;
  required: boolean;
  min: number;
  max: number;
}
/** A form an app opens for one person. */
export interface ModalForm {
  /** Where to send the answers. */
  interactionId: string;
  botId: string;
  title: string;
  fields: ModalField[];
}

/** What an app gets when someone uses it. */
export interface Interaction {
  id: string;
  /** Lets the app answer for 15 minutes. */
  token: string;
  appId: string;
  type: "ping" | "command" | "button" | "select" | "modal";
  user?: User;
  channelId?: string;
  serverId?: string | null;
  /** Their role, in a server. */
  role?: Role | null;
  command?: { name: string; type: "slash" | "user" | "message"; options: Record<string, string | number | boolean>; targetId?: string | number };
  /** What was pressed, or which form was filled in. */
  customId?: string;
  /** Choices from a select. */
  values?: string[];
  /** Answers from a form, by customId. */
  fields?: Record<string, string>;
  /** The message it was used on. */
  message?: Message;
}

// ------------------------------------------------- applications and OAuth2

export const SCOPES = {
  identify: "See your username, display name and picture",
  email: "See your email address",
  servers: "See which servers you're in",
  friends: "See your friends list",
  "servers.join": "Add you to servers",
  bot: "Add a bot to a server",
  webhook: "Post messages in a channel you pick",
} as const;
export type Scope = keyof typeof SCOPES;

/** What everyone can see about an application. */
export interface AppInfo {
  id: string;
  name: string;
  description: string;
  iconUrl: string | null;
  tags: string[];
  termsUrl: string | null;
  privacyUrl: string | null;
}

export const APP_EVENTS = {
  app_authorized: "Someone authorizes your app or adds it to a server",
  app_deauthorized: "Someone removes your app's access",
  bot_removed: "Your bot is removed from a server",
} as const;
export type AppEvent = keyof typeof APP_EVENTS;

/** An application, for the people who work on it. */
export interface Application extends AppInfo {
  ownerId: string;
  teamIds: string[];
  bot: User;
  createdAt: number;
  publicKey: string;
  hasSecret: boolean;
  publicClient: boolean;
  redirects: string[];
  codeGrant: boolean;
  intents: { presence: boolean; members: boolean; content: boolean };
  installScopes: Scope[];
  installRole: "member" | "admin";
  interactionsUrl: string | null;
  eventsUrl: string | null;
  events: AppEvent[];
  emojis: CustomEmoji[];
  servers: { id: string; name: string; iconUrl: string | null; memberCount: number; role: Role }[];
  /** How many people have authorized it. */
  userCount: number;
}

/** What the consent page needs to ask. */
export interface AuthorizeInfo {
  app: AppInfo;
  bot: User;
  scopes: Scope[];
  redirectUri: string | null;
  role: "member" | "admin";
  /** Everything asked for was allowed before. */
  known: boolean;
  userCount: number;
  serverCount: number;
  /** Servers you can add a bot or webhook to. */
  servers: { id: string; name: string; iconUrl: string | null; hasBot: boolean; canMakeAdmin: boolean; channels: { id: string; name: string }[] }[];
}

/** An app you've given access to your account. */
export interface AuthorizedApp {
  app: AppInfo;
  scopes: Scope[];
  createdAt: number;
}

export interface EmbedMedia {
  url: string;
  video?: true;
  label?: string;
  /** Hidden until someone wants to see it. */
  spoiler?: true;
  width?: number;
  height?: number;
}

export type EmbedPart =
  /** Formatted text, which can have a small picture or a button at its side. */
  | { type: "text"; text: string; thumbUrl?: string; thumbLabel?: string; button?: { label: string; url: string } }
  | { type: "media"; items: EmbedMedia[] }
  | { type: "buttons"; buttons: { label: string; url: string }[] }
  | { type: "divider"; line: boolean };

export interface Embed {
  title?: string;
  description?: string;
  url?: string;
  /** Hex, such as "#ffcf33". */
  color?: string;
  imageUrl?: string;
  /** The picture's size, if it's known. */
  imageWidth?: number;
  imageHeight?: number;
  /** A video file that plays in the card, on previews of links. The picture is what to show until then. */
  videoUrl?: string;
  videoWidth?: number;
  videoHeight?: number;
  /** A page on this server with a YouTube or Vimeo player that starts right away, for once someone presses play. */
  playerUrl?: string;
  /** A richer layout, on some previews of links. It says everything the rest does, so it's shown in place of it. */
  parts?: EmbedPart[];
  /** The website it's about, on previews of links. */
  site?: string;
  footer?: string;
  fields?: { name: string; value: string; inline?: boolean }[];
}

export interface Webhook {
  id: string;
  channelId: string;
  serverId: string;
  name: string;
  avatarUrl: string | null;
  creatorId: string;
  /** Path to POST to, including the secret token. */
  path: string;
}

export interface Channel {
  id: string;
  serverId: string | null;
  type: "text" | "voice" | "dm";
  name: string;
  topic: string;
  position: number;
  lastMessageId: number;
  /** DMs only */
  memberIds?: string[];
  /** Whether it's a group chat rather than two people. DMs only. */
  group?: boolean;
  /** Who made the group, or whoever has been in it longest since they left. Null when it's two people. DMs only. */
  ownerId?: string | null;
  /** A group's picture, if it has one. DMs only. */
  iconUrl?: string | null;
}

export interface Member {
  userId: string;
  role: Role;
}

export interface Server {
  id: string;
  name: string;
  iconUrl: string | null;
  ownerId: string;
  channels: Channel[];
  members: Member[];
  emojis: CustomEmoji[];
}

/** A server's own emoji. Messages and reactions write it as :name:. */
export interface CustomEmoji {
  id: string;
  name: string;
  url: string;
}

export interface Attachment {
  id: string;
  name: string;
  type: string;
  size: number;
  width: number | null;
  height: number | null;
  /** Absolute for the image host, or a path on our own API for e2. */
  url: string;
  thumbUrl: string | null;
}

export interface Reaction {
  emoji: string;
  userIds: string[];
}

export interface ReplyPreview {
  id: number;
  authorId: string;
  /** Set instead of a user when a webhook wrote the original. */
  webhookName: string | null;
  content: string;
  hasAttachments: boolean;
}

export interface Message {
  id: number;
  channelId: string;
  authorId: string;
  content: string;
  createdAt: number;
  editedAt: number | null;
  pinned: boolean;
  replyTo: ReplyPreview | null;
  /** True when this was a reply but the original has been deleted. */
  replyDeleted: boolean;
  attachments: Attachment[];
  reactions: Reaction[];
  mentions: string[];
  mentionsEveryone: boolean;
  embeds: Embed[];
  /** Rows of buttons and menus, from a bot. */
  components?: MessageComponent[][];
  /** Set when this answers someone's use of an app other than by message. */
  usedBy?: { userId: string; name: string } | null;
  /** Only the person reading it can see it. */
  onlyYou?: true;
  /** Cards about the links in it, which come a moment later. */
  previews: Embed[];
  /** Set when a webhook posted this. authorId is then the webhook's id. */
  webhook: { name: string; avatarUrl: string | null } | null;
  /** Set when Bro app posted this about authorId. "join" means they joined the server. */
  system: "join" | "pin" | "add" | "name" | "icon" | "remove" | "call" | null;
  /** Set when this was forwarded. authorId is null when a webhook first wrote it. */
  forwarded: { authorId: string | null; name: string } | null;
  /** Echoed back so the sender can match an optimistic message. */
  nonce?: string;
}

export interface VoiceState {
  connId: string;
  userId: string;
  channelId: string;
  muted: boolean;
  deafened: boolean;
  camera: boolean;
  screen: boolean;
}

export interface ReadState {
  channelId: string;
  lastReadId: number;
  /** Mentions and replies in servers, or all unread messages in DMs. */
  mentionCount: number;
}

export interface Invite {
  code: string;
  serverId: string;
  serverName: string;
  creatorId: string;
  expiresAt: number | null;
  maxUses: number | null;
  uses: number;
}

/** What an invite shows before you join. */
export interface InviteInfo {
  code: string;
  serverId: string;
  serverName: string;
  iconUrl: string | null;
  memberCount: number;
  inviter: string | null;
}

export interface Friend {
  userId: string;
  /** incoming: they asked you. outgoing: you asked them. */
  state: "friend" | "incoming" | "outgoing";
  /** What you call them, if you've picked something. Nobody else sees it. */
  nickname?: string;
}

export interface FavoriteGif {
  /** Where the GIF is, which is also what gets sent. */
  url: string;
  /** A smaller one for the picker. */
  previewUrl: string | null;
  /** The smaller one as a video, which is a much smaller file. */
  videoUrl: string | null;
  width: number | null;
  height: number | null;
}

export interface ReadyPayload {
  connId: string;
  me: User;
  users: User[];
  servers: Server[];
  dms: Channel[];
  friends: Friend[];
  /** Every server's own emoji, because they can be used anywhere. */
  emojis: CustomEmoji[];
  reads: ReadState[];
  presence: Record<string, PresenceStatus>;
  voice: VoiceState[];
  /** Appended to e2 file links, because media tags can't send headers. */
  fileTicket: string;
  /** Your favorite GIFs, newest first. */
  gifs: FavoriteGif[];
  /** For searching GIFs. KLIPY wants to hear from people's own devices, so this has to be sent to them. */
  klipyKey: string | null;
  vapidPublicKey: string | null;
  /** Only ever sent to its owner. */
  email: string | null;
  emailEnabled: boolean;
}

export interface SignalData {
  description?: { type: "offer" | "answer" | "pranswer" | "rollback"; sdp?: string };
  candidate?: {
    candidate?: string;
    sdpMid?: string | null;
    sdpMLineIndex?: number | null;
    usernameFragment?: string | null;
  } | null;
  /** Maps each outgoing stream id to what it carries. */
  streams?: Record<string, "mic" | "camera" | "screen">;
}

/** Client to server, over the WebSocket. */
export type ClientOp =
  | { op: "identify"; token: string; status?: PresenceStatus; active?: boolean; bro?: boolean }
  | { op: "status"; status: PresenceStatus }
  /** Whether this device is on screen. Push goes out only when none are. */
  | { op: "active"; active: boolean }
  | { op: "typing"; channelId: string }
  | { op: "voice_join"; channelId: string; muted: boolean; deafened: boolean }
  | { op: "voice_update"; muted: boolean; deafened: boolean; camera: boolean; screen: boolean }
  | { op: "voice_leave" }
  | { op: "signal"; to: string; data: SignalData };

/** Server to client, over the WebSocket. */
export type ServerEvent =
  | { t: "ready"; d: ReadyPayload }
  | { t: "auth_failed" }
  | { t: "message_create"; d: Message }
  | { t: "message_update"; d: Message }
  | { t: "message_delete"; d: { id: number; channelId: string } }
  | { t: "typing"; d: { channelId: string; userId: string } }
  | { t: "presence"; d: { userId: string; status: PresenceStatus | "offline" } }
  | { t: "user_update"; d: User }
  | { t: "emojis"; d: CustomEmoji[] }
  | { t: "gifs"; d: FavoriteGif[] }
  | { t: "server_upsert"; d: Server }
  | { t: "server_remove"; d: { id: string } }
  | { t: "dm_upsert"; d: Channel }
  | { t: "dm_remove"; d: { id: string } }
  | { t: "friend_update"; d: Friend }
  | { t: "friend_remove"; d: { userId: string } }
  | { t: "read"; d: ReadState }
  | { t: "voice_state"; d: VoiceState }
  | { t: "voice_leave"; d: { connId: string; userId: string; channelId: string } }
  | { t: "voice_kicked"; d: { reason: string } }
  | { t: "call_ring"; d: { channelId: string; fromUserId: string } }
  | { t: "signal"; d: { from: string; data: SignalData } }
  | { t: "interaction_create"; d: Interaction }
  | { t: "modal_open"; d: ModalForm };

export interface StorageInfo {
  usedBytes: number;
  limitBytes: number;
  fileCount: number;
  imageHostCount: number;
  /** Its name, such as "imgfly.me", if one is set up. */
  imageHost: string | null;
  /** What it said, if it's refusing images and they're going to e2 instead. */
  imageHostProblem: string | null;
  cleanupDays: number;
  cleanupMinMb: number;
}
