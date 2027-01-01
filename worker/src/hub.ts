import { DurableObject } from "cloudflare:workers";
import {
  MAX_ATTACHMENTS,
  MAX_EMOJI_BYTES,
  MAX_EMOJIS_PER_SERVER,
  MAX_APPS_PER_USER,
  MAX_EMOJIS_PER_APP,
  MAX_TEAM,
  MAX_MESSAGE_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_FAVORITE_GIFS,
  MAX_WEBHOOKS_PER_CHANNEL,
  MESSAGE_PAGE,
  type AppEvent,
  type AppInfo,
  type Application,
  type Attachment,
  type AuthorizedApp,
  type AuthorizeInfo,
  type BotCommand,
  type Channel,
  STATUSES,
  type CustomEmoji,
  type FavoriteGif,
  type ClientOp,
  type Embed,
  type Friend,
  type Interaction,
  type Invite,
  type InviteInfo,
  type Message,
  type MessageComponent,
  type ModalField,
  type PresenceStatus,
  type Reaction,
  type ReadState,
  type Role,
  type Scope,
  type Server,
  type ServerEvent,
  type StorageInfo,
  type User,
  type VoiceState,
  type Webhook,
} from "../../shared/protocol";
import {
  addParams,
  checkEndpoint,
  newKeys,
  OAuthError,
  parseCommands,
  parseComponents,
  parseEndpoint,
  parseEvents,
  parseLink,
  parseModal,
  parseRedirects,
  parseScopes,
  parseTags,
  postSigned,
  provesChallenge,
  readFields,
  readOptions,
} from "./apps";
import { withEmoji } from "./emoji";
import { parseEmbeds, webImage, webLink } from "./embeds";
import { withPlayer } from "./players";
import { linksIn, preview } from "./previews";
import type { Env } from "./env";
import { MIGRATIONS } from "./schema";
import { hasEmail, sendLinkEmail } from "./smtp";
import { sendFcm, sendWebPush, type PushPayload, type WebSubscription } from "./push";
import { e2Delete, e2Get, hasE2, IMAGE_HOST, ImageHostError, imageHostPut } from "./storage";
import { lasted, HttpError, hashPassword, hmac, json, newId, randomToken, safeEqual, sha256 } from "./util";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const SWEEP_MS = 60_000;
const MOVE_DELAY_MS = 1000;
const HOST_TRIES = 5;
/** Images waiting to go to the image host. Ones still in someone's message box wait until they're sent. */
const TO_MOVE = "SELECT * FROM files WHERE host_tries > 0 AND store = 'e2' AND ready = 1 AND scope != 'pending'";
/** Clients ping every 25 s, so two missed pings plus slack means it's gone. */
const STALE_MS = 75_000;
const CODE_MS = 5 * 60_000;
const ACCESS_MS = 7 * DAY;
const REFRESH_MS = 90 * DAY;
/** How long an app has to react, and then how long it can keep adding to its answer. */
const ANSWER_MS = 5000;
const INTERACTION_MS = 15 * 60_000;

type Row = Record<string, SqlStorageValue>;

interface UserRow extends Row {
  id: string;
  username: string;
  display_name: string;
  pw_hash: string;
  pw_salt: string;
  avatar_url: string | null;
  avatar_file: string | null;
  banner_url: string | null;
  banner_file: string | null;
  pronouns: string;
  bio: string;
  status_text: string;
  is_app_owner: number;
  disabled: number;
  is_bot: number;
  bot_owner: string | null;
  email: string | null;
  commands: string | null;
  bot_public: number;
  created_at: number;
}
/** Shares its id with its bot's account. */
interface AppRow extends Row {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  icon_url: string | null;
  icon_file: string | null;
  tags: string;
  terms_url: string | null;
  privacy_url: string | null;
  secret_hash: string | null;
  public_client: number;
  redirects: string;
  code_grant: number;
  intent_presence: number;
  intent_members: number;
  intent_content: number;
  install_scopes: string;
  install_role: "member" | "admin";
  public_key: string | null;
  private_key: string | null;
  interactions_url: string | null;
  events_url: string | null;
  events: string;
  created_at: number;
}
interface TokenRow extends Row {
  access_hash: string;
  refresh_hash: string | null;
  app_id: string;
  user_id: string;
  scopes: string;
  expires_at: number;
  refresh_expires_at: number;
}
interface InteractionRow extends Row {
  id: string;
  token: string;
  app_id: string;
  user_id: string;
  channel_id: string;
  type: Interaction["type"];
  /** What was used, such as a command's name. */
  label: string;
  source_id: number | null;
  state: "waiting" | "answered";
  only_user: number;
  reply_id: number | null;
  modal: string | null;
  created_at: number;
}
interface ChannelRow extends Row {
  id: string;
  server_id: string | null;
  type: "text" | "voice" | "dm";
  call_message: number | null;
  name: string;
  topic: string;
  position: number;
  last_message_id: number;
  icon_url: string | null;
  icon_file: string | null;
  is_group: number;
  owner_id: string | null;
}
interface MessageRow extends Row {
  id: number;
  channel_id: string;
  author_id: string;
  content: string;
  reply_to: number | null;
  mentions_everyone: number;
  pinned: number;
  created_at: number;
  edited_at: number | null;
  embeds: string | null;
  previews: string | null;
  webhook_name: string | null;
  webhook_avatar: string | null;
  system: Message["system"];
  forward_author: string | null;
  forward_name: string | null;
  components: string | null;
  used_by: string | null;
  only_for: string | null;
  interaction_id: string | null;
}
interface WebhookRow extends Row {
  id: string;
  channel_id: string;
  server_id: string;
  creator_id: string;
  name: string;
  avatar_url: string | null;
  token: string;
}
interface FileRow extends Row {
  id: string;
  uploader_id: string;
  scope: "pending" | "message" | "profile";
  message_id: number | null;
  name: string;
  type: string;
  size: number;
  width: number | null;
  height: number | null;
  store: "e2" | "image_host";
  object_key: string | null;
  url: string | null;
  thumb_url: string | null;
  ready: number;
  host_tries: number;
}

/** Everything we know about a socket. Stored on it so it survives hibernation. */
interface Conn {
  id: string;
  userId: string | null;
  sessionHash: string | null;
  status: PresenceStatus;
  active: boolean;
  /** Knows the Bro status. Phone apps before 0.3.1 can't read it, so they're told Online instead. */
  bro?: boolean;
  bot?: boolean;
  connectedAt: number;
  voice: { channelId: string; muted: boolean; deafened: boolean; camera: boolean; screen: boolean } | null;
  closed?: boolean;
}

interface UploadRequest {
  name: string;
  type: string;
  size: number;
  width: number | null;
  height: number | null;
  store: "e2" | "image_host";
  moveToHost: boolean;
}

interface Ctx {
  req: Request;
  url: URL;
  body: Record<string, unknown>;
  user: UserRow;
  sessionHash: string;
  p: string[];
}

export class Hub extends DurableObject<Env> {
  private sql: SqlStorage;
  private attempts = new Map<string, { count: number; resetAt: number }>();
  private ticketSecret = "";

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      this.ticketSecret = this.getMeta("ticket_secret") ?? "";
      if (!this.ticketSecret) {
        this.ticketSecret = randomToken();
        this.setMeta("ticket_secret", this.ticketSecret);
      }
      await this.scheduleAlarm();
    });
  }

  // ---------------------------------------------------------------- database

  private all<T extends Row = Row>(query: string, ...args: SqlStorageValue[]): T[] {
    return this.sql.exec<T>(query, ...args).toArray();
  }
  private one<T extends Row = Row>(query: string, ...args: SqlStorageValue[]): T | null {
    return this.all<T>(query, ...args)[0] ?? null;
  }
  private run(query: string, ...args: SqlStorageValue[]): number {
    return this.sql.exec(query, ...args).rowsWritten;
  }

  private migrate() {
    this.run("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
    const current = Number(this.one("SELECT max(version) AS v FROM schema_version")?.v ?? 0);
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.ctx.storage.transactionSync(() => {
        for (const statement of MIGRATIONS[v]!) this.run(statement);
        this.run("INSERT INTO schema_version VALUES (?)", v + 1);
      });
    }
  }

  private getMeta(key: string): string | null {
    return (this.one("SELECT value FROM meta WHERE key = ?", key)?.value as string | undefined) ?? null;
  }
  private setMeta(key: string, value: string) {
    this.run("INSERT INTO meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
  }

  // ------------------------------------------------------------------- http

  override async fetch(req: Request): Promise<Response> {
    try {
      const url = new URL(req.url);
      if (url.pathname === "/api/ws") return this.openSocket(req);
      this.setMetaOnce("origin", url.origin);
      let body: Record<string, unknown> = {};
      if (req.method !== "GET" && req.headers.get("content-type")?.includes("application/json")) {
        const parsed: unknown = await req.json().catch(() => null);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "Invalid request");
        body = parsed as Record<string, unknown>;
      } else if (req.method === "POST" && url.pathname.startsWith("/api/oauth2/") && req.headers.get("content-type")?.includes("application/x-www-form-urlencoded")) {
        body = Object.fromEntries(new URLSearchParams(await req.text()));
      }
      return await this.route(req, url, body);
    } catch (err) {
      if (err instanceof OAuthError) return json({ error: err.code, error_description: err.message }, err.status);
      if (err instanceof HttpError) return json({ error: err.message, code: err.code }, err.status);
      console.error(err);
      return json({ error: "Something went wrong on the server" }, 500);
    }
  }

  private sessionOf(req: Request) {
    return this.findSession((req.headers.get("authorization") ?? "").replace(/^(Bearer|Bot) /, ""));
  }

  private setMetaOnce(key: string, value: string) {
    if (this.getMeta(key) === null) this.setMeta(key, value);
  }

  private async route(req: Request, url: URL, body: Record<string, unknown>): Promise<Response> {
    const p = url.pathname.slice("/api/".length).split("/").filter(Boolean).map(safeDecode);
    const key = `${req.method} ${p[0] ?? ""}`;
    const ip = req.headers.get("cf-connecting-ip") ?? "local";

    // Open routes
    if (p[0] === "auth") return this.authRoute(req, p, body, ip, url.origin);
    if (key === "GET invites" && p.length === 2) return json(this.describeInvite(p[1]!));

    if (p[0] === "webhooks" && p.length >= 3) return this.webhookRoute(req, p, body);

    if (key === "POST oauth2" && (p[1] === "token" || p[1] === "revoke")) return this.tokenRoute(req, p[1], body, ip);
    if (p[0] === "interactions" && p.length >= 3 && p[2] !== "submit") return this.answerRoute(req, p, body);

    // Everything else needs a session
    const session = await this.sessionOf(req);
    if (!session) {
      const granted = await this.grantedRoute(req, url, key, p);
      if (granted) return granted;
    }
    if (!session) throw new HttpError(401, "Please log in again", "unauthorized");
    if (session.user.is_bot && !BOT_ROUTES.has(p[0] ?? "")) throw new HttpError(403, "Bots can't do that");
    const c: Ctx = { req, url, body, user: session.user, sessionHash: session.hash, p };

    switch (key) {
      case "POST logout":
        this.endSession(c.sessionHash);
        return json({ ok: true });
      case "PATCH me":
        return this.updateUser(c, c.user, c.user.id);
      case "POST me":
        if (p[1] === "email" && !session.user.is_bot) return this.changeEmail(c);
        return this.changePassword(c);
      case "GET ice":
        return json({ iceServers: await this.iceServers() });
      case "POST servers":
      case "PATCH servers":
      case "DELETE servers":
      case "GET servers":
        return this.serverRoute(c);
      case "PATCH channels":
      case "DELETE channels":
      case "GET channels":
      case "POST channels":
      case "PUT channels":
        return this.channelRoute(c);
      case "PUT servers":
        return this.addWithToken(c);
      case "GET me":
        return json(toUser(c.user));
      case "PUT commands":
        return this.setCommands(c);
      case "GET users":
        if (p[1]) return json(toUser(this.getUser(p[1])));
        return json(this.usersFor(c.user));
      case "GET apps":
      case "POST apps":
      case "PUT apps":
      case "PATCH apps":
      case "DELETE apps":
        return this.appRoute(c);
      case "GET oauth2":
      case "POST oauth2":
      case "DELETE oauth2":
        return this.oauthRoute(c);
      case "POST interactions":
        return this.submitModal(c);
      // From before there were applications. Older versions of the phone apps use these.
      case "GET bots":
      case "POST bots":
      case "PATCH bots":
      case "DELETE bots":
        return this.botRoute(c);
      case "DELETE webhooks":
      case "PATCH webhooks":
        return this.manageWebhook(c);
      case "GET friends":
        if (p[2] === "mutual") return json(this.mutualFriends(c.user.id, p[1] ?? ""));
        return json(this.friendsOf(c.user.id));
      case "POST friends":
        return this.addFriend(c);
      case "PATCH friends":
        return this.nameFriend(c);
      case "DELETE friends":
        return this.removeFriend(c);
      case "PUT gifs":
      case "POST gifs":
        return this.gifRoute(c);
      case "GET notes":
      case "PUT notes":
        return this.noteRoute(c);
      case "POST dms":
        return this.openDm(c);
      case "POST invites":
        if (p[2] === "join") return this.joinWithInvite(c);
        break;
      case "DELETE invites":
        return this.deleteInvite(c);
      case "GET search":
        return this.search(c);
      case "POST push":
        return this.addPush(c);
      case "DELETE push":
        this.run("DELETE FROM push_subs WHERE session_hash = ?", c.sessionHash);
        return json({ ok: true });
      case "GET admin":
      case "POST admin":
      case "PATCH admin":
        return this.adminRoute(c);
    }
    throw new HttpError(404, "Not found");
  }

  /** Allows `max` tries per window. Kept in memory, which is enough here. */
  private limit(key: string, max: number, windowMs: number) {
    const now = Date.now();
    if (this.attempts.size > 5000) this.attempts.clear();
    const entry = this.attempts.get(key);
    if (!entry || entry.resetAt < now) {
      this.attempts.set(key, { count: 1, resetAt: now + windowMs });
    } else if (++entry.count > max) {
      throw new HttpError(429, "Too many attempts. Wait a few minutes and try again.");
    }
  }

  // ------------------------------------------------------------------- auth

  private async authRoute(req: Request, p: string[], body: Record<string, unknown>, ip: string, origin: string): Promise<Response> {
    const action = `${req.method} ${p[1] ?? ""}`;
    const hasUsers = () => !!this.one("SELECT 1 AS x FROM users LIMIT 1");

    if (action === "GET status") {
      return json({ needsSetup: !hasUsers(), setupReady: !!this.env.OWNER_SETUP_CODE, emailEnabled: hasEmail(this.env) });
    }

    if (action === "POST setup") {
      this.limit(`setup:${ip}`, 10, 15 * 60_000);
      if (hasUsers()) throw new HttpError(409, "Bro app is already set up. Log in instead.");
      const expected = this.env.OWNER_SETUP_CODE?.trim();
      if (!expected) throw new HttpError(503, "OWNER_SETUP_CODE isn't set on the server");
      if (!safeEqual(str(body.code, "Setup code", 1, 200), expected)) throw new HttpError(403, "Wrong setup code");
      const user = await this.createUser(body, true);
      if (!user) throw new HttpError(409, "Bro app is already set up. Log in instead.");
      this.createServer(user.id, "Bro app");
      return json({ token: await this.createSession(user.id) });
    }

    if (action === "POST register") {
      this.limit(`register:${ip}`, 20, 15 * 60_000);
      if (body.invite === undefined) {
        // People who are already here can make themselves more accounts.
        const session = await this.sessionOf(req);
        if (!session || session.user.is_bot) throw new HttpError(403, "You need an invite to join");
        const user = await this.createUser(body, false);
        this.broadcastAll({ t: "user_update", d: toUser(user!) });
        return json({ token: await this.createSession(user!.id) });
      }
      const code = str(body.invite, "Invite", 1, 100);
      this.validInvite(code);
      const user = await this.createUser(body, false);
      // Hashing the password took a moment, so check the invite is still good.
      let serverId: string;
      try {
        serverId = this.useInvite(code);
      } catch (err) {
        this.run("DELETE FROM users WHERE id = ?", user!.id);
        throw err;
      }
      this.broadcastAll({ t: "user_update", d: toUser(user!) });
      this.addMember(serverId, user!.id, "member");
      this.announceJoin(serverId, user!.id);
      return json({ token: await this.createSession(user!.id) });
    }

    if (action === "POST login") {
      const username = str(body.username, "Username", 1, 50).toLowerCase().trim();
      const password = str(body.password, "Password", 1, 200);
      this.limit(`login:${ip}`, 30, 15 * 60_000);
      this.limit(`login:${ip}:${username}`, 10, 15 * 60_000);
      const user = this.one<UserRow>("SELECT * FROM users WHERE username = ?", username);
      // Hash even when there's no such user, so timing doesn't reveal it.
      const hash = await hashPassword(password, user?.pw_salt ?? "none");
      if (!user || !safeEqual(hash, user.pw_hash)) throw new HttpError(401, "Wrong username or password");
      if (user.disabled) throw new HttpError(403, "This account has been turned off");
      return json({ token: await this.createSession(user.id) });
    }

    if (action === "POST forgot") {
      if (!hasEmail(this.env)) throw new HttpError(503, "Email isn't set up. Ask the app owner for a reset link.");
      this.limit(`forgot:${ip}`, 5, 15 * 60_000);
      const who = str(body.account, "Username or email", 1, 254).toLowerCase().trim();
      const user = this.one<UserRow>(
        "SELECT * FROM users WHERE (username = ?1 OR email = ?1) AND email IS NOT NULL AND disabled = 0",
        who,
      );
      // Sent in the background, so the reply is the same either way.
      if (user) this.ctx.waitUntil(this.emailReset(user, origin));
      return json({ ok: true });
    }

    if (action === "POST verify-email") {
      this.limit(`verify:${ip}`, 20, 15 * 60_000);
      const check = this.one<{ user_id: string; email: string }>(
        "SELECT user_id, email FROM email_checks WHERE token_hash = ? AND expires_at > ?",
        await sha256(str(body.token, "Link", 1, 200)),
        Date.now(),
      );
      if (!check) throw new HttpError(400, "This link has expired or was already used");
      if (this.one("SELECT 1 AS x FROM users WHERE email = ? AND id <> ?", check.email, check.user_id)) {
        throw new HttpError(409, "That email is already used by another account");
      }
      this.run("UPDATE users SET email = ? WHERE id = ?", check.email, check.user_id);
      this.run("DELETE FROM email_checks WHERE user_id = ?", check.user_id);
      return json({ email: check.email });
    }

    if (action === "POST reset") {
      this.limit(`reset:${ip}`, 10, 15 * 60_000);
      const hash = await sha256(str(body.token, "Reset link", 1, 200));
      const password = str(body.password, "Password", 8, 200);
      const find = () =>
        this.one<{ user_id: string }>(
          "SELECT user_id FROM resets WHERE token_hash = ? AND expires_at > ?",
          hash,
          Date.now(),
        );
      if (!find()) throw new HttpError(400, "This reset link has expired or was already used");
      const salt = randomToken(16);
      const pw = await hashPassword(password, salt);
      const reset = find();
      if (!reset) throw new HttpError(400, "This reset link has expired or was already used");
      this.run("UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?", pw, salt, reset.user_id);
      this.run("DELETE FROM resets WHERE user_id = ?", reset.user_id);
      this.endAllSessions(reset.user_id);
      return json({ token: await this.createSession(reset.user_id) });
    }

    throw new HttpError(404, "Not found");
  }

  private async createReset(userId: string, lifetime: number): Promise<string> {
    const token = randomToken();
    const hash = await sha256(token);
    this.run("DELETE FROM resets WHERE user_id = ?", userId);
    this.run("INSERT INTO resets VALUES (?, ?, ?)", hash, userId, Date.now() + lifetime);
    return token;
  }

  private async emailReset(user: UserRow, origin: string) {
    try {
      this.limit(`forgot-user:${user.id}`, 3, 60 * 60_000);
      const token = await this.createReset(user.id, 60 * 60_000);
      await sendLinkEmail(this.env, user.email!, {
        subject: "Reset your Bro app password",
        intro: `Hi ${user.display_name}, use this link to choose a new password.`,
        button: "Choose a new password",
        link: `${origin}/app/#/reset/${token}`,
        outro: "The link works once and expires in an hour. If you didn't ask for it, you can ignore this email.",
      });
    } catch (err) {
      console.error("Couldn't send a reset email", err);
    }
  }

  /** Sends a confirmation link, or removes the address when it's empty. */
  private async changeEmail(c: Ctx): Promise<Response> {
    const { user, body } = c;
    const email = str(body.email ?? "", "Email", 0, 254).toLowerCase().trim();
    this.limit(`email-pw:${user.id}`, 10, 15 * 60_000);
    // A borrowed, unlocked device shouldn't be enough to take over an account.
    const hash = await hashPassword(str(body.password, "Password", 1, 200), user.pw_salt);
    if (!safeEqual(hash, user.pw_hash)) throw new HttpError(403, "Your password is wrong");
    if (!email) {
      this.run("UPDATE users SET email = NULL WHERE id = ?", user.id);
      return json({ email: null });
    }
    if (!hasEmail(this.env)) throw new HttpError(503, "Email isn't set up on this server");
    if (!/^[^\s<>@,;:"\\]+@[^\s<>@,;:"\\]+\.[^\s<>@,;:"\\]+$/.test(email)) throw new HttpError(400, "That doesn't look like an email address");
    this.limit(`email:${user.id}`, 5, 60 * 60_000);
    const token = randomToken();
    const tokenHash = await sha256(token);
    this.run("DELETE FROM email_checks WHERE user_id = ?", user.id);
    this.run("INSERT INTO email_checks VALUES (?, ?, ?, ?)", tokenHash, user.id, email, Date.now() + DAY);
    try {
      await sendLinkEmail(this.env, email, {
        subject: "Confirm your email for Bro app",
        intro: `Hi ${user.display_name}, confirm this address so you can reset your password if you forget it.`,
        button: "Confirm email",
        link: `${c.url.origin}/app/#/verify/${token}`,
        outro: "The link expires in a day. If you didn't ask for it, you can ignore this email.",
      });
    } catch (err) {
      console.error("Couldn't send a confirmation email", err);
      throw new HttpError(502, "The confirmation email couldn't be sent. Check the address, or the server's SMTP settings.");
    }
    return json({ sent: true });
  }

  private async createUser(body: Record<string, unknown>, asOwner: boolean): Promise<UserRow | null> {
    const username = validUsername(body.username);
    const displayName = body.displayName ? cleanName(body.displayName, "Display name", 32) : username;
    const password = str(body.password, "Password", 8, 200);
    const salt = randomToken(16);
    const hash = await hashPassword(password, salt);
    // Checked after hashing, so two people signing up at once can't clash.
    if (asOwner && this.one("SELECT 1 AS x FROM users LIMIT 1")) return null;
    if (this.one("SELECT 1 AS x FROM users WHERE username = ?", username)) {
      throw new HttpError(409, "That username is taken");
    }
    const id = newId();
    this.run(
      `INSERT INTO users (id, username, display_name, pw_hash, pw_salt, is_app_owner, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      username,
      displayName,
      hash,
      salt,
      asOwner ? 1 : 0,
      Date.now(),
    );
    return this.getUser(id);
  }

  /** A username nobody else has. */
  private freeUsername(value: unknown, exceptId = ""): string {
    const username = validUsername(value);
    if (this.one("SELECT 1 AS x FROM users WHERE username = ? AND id <> ?", username, exceptId)) throw new HttpError(409, "That username is taken");
    return username;
  }

  private async createSession(userId: string): Promise<string> {
    const token = randomToken();
    this.run("INSERT INTO sessions VALUES (?, ?, ?)", await sha256(token), userId, Date.now());
    return token;
  }

  private async findSession(token: string): Promise<{ user: UserRow; hash: string } | null> {
    if (!token) return null;
    const hash = await sha256(token);
    const user = this.one<UserRow>(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND u.disabled = 0`,
      hash,
    );
    return user ? { user, hash } : null;
  }

  private endSession(hash: string) {
    this.run("DELETE FROM sessions WHERE token_hash = ?", hash);
    this.run("DELETE FROM push_subs WHERE session_hash = ?", hash);
    for (const { ws, conn } of this.conns()) {
      if (conn.sessionHash === hash) this.closeSocket(ws, 4001, "Logged out");
    }
  }

  private endAllSessions(userId: string, exceptHash?: string) {
    for (const s of this.all<{ token_hash: string }>("SELECT token_hash FROM sessions WHERE user_id = ?", userId)) {
      if (s.token_hash !== exceptHash) this.endSession(s.token_hash);
    }
  }

  private getUser(id: string): UserRow {
    const user = this.one<UserRow>("SELECT * FROM users WHERE id = ?", id);
    if (!user) throw new HttpError(404, "No such user");
    return user;
  }

  /** `uploaderId` is whoever uploaded the avatar: a bot's owner, for bots. */
  private updateUser({ body }: Ctx, user: UserRow, uploaderId: string): Response {
    if (user.is_bot && uploaderId !== user.id) {
      // Only for the people who make it. A bot can't change these itself.
      if (body.username !== undefined) {
        const username = this.freeUsername(body.username, user.id);
        this.run("UPDATE users SET username = ? WHERE id = ?", username, user.id);
      }
      if (body.public !== undefined) this.run("UPDATE users SET bot_public = ? WHERE id = ?", body.public === true ? 1 : 0, user.id);
    }
    if (body.displayName !== undefined) {
      this.run("UPDATE users SET display_name = ? WHERE id = ?", cleanName(body.displayName, "Display name", 32), user.id);
    }
    if (body.bio !== undefined) {
      this.run("UPDATE users SET bio = ? WHERE id = ?", this.tidy(str(body.bio, "About me", 0, 300)), user.id);
    }
    if (body.statusText !== undefined) {
      this.run("UPDATE users SET status_text = ? WHERE id = ?", this.tidy(str(body.statusText, "Status", 0, 100)), user.id);
    }
    if (body.avatarFileId !== undefined) {
      const file = this.claimProfileImage(body.avatarFileId, uploaderId, user.avatar_file);
      this.run("UPDATE users SET avatar_url = ?, avatar_file = ? WHERE id = ?", file?.url ?? null, file?.id ?? null, user.id);
    }
    if (body.pronouns !== undefined) {
      this.run("UPDATE users SET pronouns = ? WHERE id = ?", str(body.pronouns, "Pronouns", 0, 40).trim(), user.id);
    }
    if (body.bannerFileId !== undefined) {
      const file = this.claimProfileImage(body.bannerFileId, uploaderId, user.banner_file);
      this.run("UPDATE users SET banner_url = ?, banner_file = ? WHERE id = ?", file?.url ?? null, file?.id ?? null, user.id);
    }
    const updated = toUser(this.getUser(user.id));
    this.broadcastAll({ t: "user_update", d: updated });
    return json(updated);
  }

  /** What people write, ready to keep. Codes such as :flag_cw: become emoji, unless a server has its own by that name. */
  private tidy(text: string): string {
    return withEmoji(dropTickets(text.trim()), (code) => !!this.one("SELECT 1 AS x FROM emojis WHERE name = ? LIMIT 1", code));
  }

  private allEmojis(): CustomEmoji[] {
    return this.all<{ id: string; name: string; url: string }>("SELECT id, name, url FROM emojis ORDER BY created_at, id");
  }

  /** Turns a fresh upload into an avatar, banner, server icon or emoji, and drops the old one. */
  private claimProfileImage(value: unknown, userId: string, oldFileId: string | null, maxBytes = Infinity) {
    let next: { id: string; url: string } | null = null;
    if (value !== null) {
      const file = this.one<FileRow>(
        "SELECT * FROM files WHERE id = ? AND uploader_id = ? AND scope = 'pending' AND ready = 1",
        str(value, "Image", 1, 50),
        userId,
      );
      if (!file || !file.type.startsWith("image/")) throw new HttpError(400, "That image couldn't be used");
      if (file.size > maxBytes) throw new HttpError(413, `That picture is too big. Pick one under ${maxBytes / 1024 / 1024} MB.`);
      this.run("UPDATE files SET scope = 'profile' WHERE id = ?", file.id);
      this.ctx.waitUntil(this.scheduleAlarm());
      next = { id: file.id, url: toAttachment(file).url };
    }
    if (oldFileId) this.deleteFiles("id = ?", oldFileId);
    return next;
  }

  private async changePassword(c: Ctx): Promise<Response> {
    if (c.p[1] !== "password" || c.user.is_bot) throw new HttpError(404, "Not found");
    this.limit(`pw:${c.user.id}`, 10, 15 * 60_000);
    const current = await hashPassword(str(c.body.current, "Current password", 1, 200), c.user.pw_salt);
    if (!safeEqual(current, c.user.pw_hash)) throw new HttpError(403, "Your current password is wrong");
    const salt = randomToken(16);
    const next = await hashPassword(str(c.body.next, "New password", 8, 200), salt);
    this.run("UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?", next, salt, c.user.id);
    this.endAllSessions(c.user.id, c.sessionHash);
    return json({ ok: true });
  }

  // ---------------------------------------------------------------- servers

  private roleIn(serverId: string, userId: string): Role | null {
    const row = this.one<{ role: Role }>(
      "SELECT role FROM members WHERE server_id = ? AND user_id = ?",
      serverId,
      userId,
    );
    return row?.role ?? null;
  }

  private needRole(serverId: string, userId: string, min: Role): Role {
    const role = this.roleIn(serverId, userId);
    if (!role) throw new HttpError(404, "No such server");
    if (RANK[role] < RANK[min]) throw new HttpError(403, "You don't have permission to do that");
    return role;
  }

  private createServer(ownerId: string, name: string): string {
    const id = newId();
    const now = Date.now();
    this.run("INSERT INTO servers (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)", id, name, ownerId, now);
    this.run("INSERT INTO members VALUES (?, ?, 'owner', ?)", id, ownerId, now);
    for (const [i, [type, label]] of ([["text", "general"], ["voice", "Lounge"]] as const).entries()) {
      this.run(
        "INSERT INTO channels (id, server_id, type, name, position, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        newId(),
        id,
        type,
        label,
        i,
        now,
      );
    }
    return id;
  }

  private addMember(serverId: string, userId: string, role: Role) {
    this.run("INSERT OR IGNORE INTO members VALUES (?, ?, ?, ?)", serverId, userId, role, Date.now());
    // Existing history counts as read, so nobody joins to a wall of unreads.
    this.run(
      `INSERT OR IGNORE INTO reads SELECT ?, id, last_message_id FROM channels WHERE server_id = ?`,
      userId,
      serverId,
    );
    this.pushServer(serverId);
  }

  /** Says in the server's first text channel that someone joined. */
  private announceJoin(serverId: string, userId: string) {
    const ch = this.one<ChannelRow>(
      "SELECT * FROM channels WHERE server_id = ? AND type = 'text' ORDER BY position, created_at LIMIT 1",
      serverId,
    );
    if (!ch) return;
    this.announce(ch, userId, "join", "joined the server");
  }

  /** Adds a line about something that happened. Nobody gets a notification for it. */
  private announce(ch: ChannelRow, userId: string, system: NonNullable<Message["system"]>, text: string, about: number | null = null) {
    const id = Number(
      this.one(
        "INSERT INTO messages (channel_id, author_id, content, created_at, system, reply_to) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
        ch.id,
        userId,
        text,
        Date.now(),
        system,
        about,
      )!.id,
    );
    this.run("UPDATE channels SET last_message_id = ? WHERE id = ?", id, ch.id);
    this.setRead(userId, ch.id, id);
    this.broadcast(this.audience(ch), { t: "message_create", d: this.loadMessage(id) });
    return id;
  }

  private loadServer(id: string): Server | null {
    const s = this.one<{ id: string; name: string; icon_url: string | null; owner_id: string }>(
      "SELECT * FROM servers WHERE id = ?",
      id,
    );
    if (!s) return null;
    return {
      id: s.id,
      name: s.name,
      iconUrl: s.icon_url,
      ownerId: s.owner_id,
      channels: this.all<ChannelRow>("SELECT * FROM channels WHERE server_id = ? ORDER BY position, created_at", id).map(
        (ch) => this.toChannel(ch),
      ),
      members: this.all<{ user_id: string; role: Role }>(
        "SELECT user_id, role FROM members WHERE server_id = ? ORDER BY joined_at",
        id,
      ).map((m) => ({ userId: m.user_id, role: m.role })),
      emojis: this.all<{ id: string; name: string; url: string }>(
        "SELECT id, name, url FROM emojis WHERE server_id = ? ORDER BY name",
        id,
      ),
    };
  }

  private pushServer(id: string) {
    const server = this.loadServer(id);
    if (server) this.broadcast(server.members.map((m) => m.userId), { t: "server_upsert", d: server });
  }

  private async serverRoute(c: Ctx): Promise<Response> {
    const { req, p, body, user } = c;
    if (req.method === "GET" && p.length === 1) {
      return json(
        this.all<{ server_id: string }>("SELECT server_id FROM members WHERE user_id = ?", user.id).map((r) =>
          this.serverFor(user, r.server_id),
        ),
      );
    }
    if (req.method === "POST" && p.length === 1) {
      if (user.is_bot) throw new HttpError(403, "Bots can't create servers");
      const id = this.createServer(user.id, cleanName(body.name, "Server name", 50));
      this.pushServer(id);
      return json(this.loadServer(id));
    }
    const id = p[1] ?? "";
    const role = this.needRole(id, user.id, "member");
    const action = `${req.method} ${p[2] ?? ""}`;

    switch (action) {
      case "GET ":
        return json(this.serverFor(user, id));
      case "POST bots": {
        this.needRole(id, user.id, "admin");
        const bot = this.ownBot(user.id, str(body.botId, "Bot", 1, 50));
        this.addMember(id, bot.id, "member");
        return json({ ok: true });
      }
      case "POST emojis": {
        this.needRole(id, user.id, "admin");
        const emoji = this.addEmoji(c, id, MAX_EMOJIS_PER_SERVER, "server");
        this.pushServer(id);
        return json(emoji);
      }
      case "DELETE emojis": {
        this.needRole(id, user.id, "admin");
        this.removeEmoji(id, p[3] ?? "");
        this.pushServer(id);
        return json({ ok: true });
      }
      case "GET webhooks":
        this.needRole(id, user.id, "admin");
        return json(this.all<WebhookRow>("SELECT * FROM webhooks WHERE server_id = ? ORDER BY created_at", id).map(toWebhook));
      case "PATCH ": {
        this.needRole(id, user.id, "admin");
        if (body.name !== undefined) {
          this.run("UPDATE servers SET name = ? WHERE id = ?", cleanName(body.name, "Server name", 50), id);
        }
        if (body.iconFileId !== undefined) {
          const old = this.one<{ icon_file: string | null }>("SELECT icon_file FROM servers WHERE id = ?", id);
          const file = this.claimProfileImage(body.iconFileId, user.id, old?.icon_file ?? null);
          this.run("UPDATE servers SET icon_url = ?, icon_file = ? WHERE id = ?", file?.url ?? null, file?.id ?? null, id);
        }
        this.pushServer(id);
        return json({ ok: true });
      }
      case "DELETE ": {
        this.needRole(id, user.id, "owner");
        const members = this.memberIds(id);
        for (const app of this.all<AppRow>("SELECT a.* FROM apps a JOIN members m ON m.user_id = a.id WHERE m.server_id = ?", id)) {
          this.tellApp(app, "bot_removed", { serverId: id });
        }
        for (const ch of this.all<{ id: string }>("SELECT id FROM channels WHERE server_id = ?", id)) {
          this.destroyChannel(ch.id);
        }
        this.deleteFiles("id = (SELECT icon_file FROM servers WHERE id = ?1) OR id IN (SELECT file_id FROM emojis WHERE server_id = ?1)", id);
        for (const table of ["members", "invites", "webhooks", "emojis"]) this.run(`DELETE FROM ${table} WHERE server_id = ?`, id);
        this.run("DELETE FROM servers WHERE id = ?", id);
        this.broadcast(members, { t: "server_remove", d: { id } });
        this.broadcastAll({ t: "emojis", d: this.allEmojis() });
        return json({ ok: true });
      }
      case "POST leave":
        if (role === "owner") throw new HttpError(400, "Hand the server to someone else first, or delete it");
        this.removeMember(id, user.id);
        return json({ ok: true });
      case "PATCH members": {
        this.needRole(id, user.id, "owner");
        const target = p[3] ?? "";
        if (!this.roleIn(id, target)) throw new HttpError(404, "They aren't in this server");
        if (target === user.id) throw new HttpError(400, "You can't change your own role");
        if (body.role === "owner" && this.getUser(target).is_bot) throw new HttpError(400, "A bot can't own a server");
        if (body.role === "owner") {
          this.run("UPDATE members SET role = 'admin' WHERE server_id = ? AND user_id = ?", id, user.id);
          this.run("UPDATE servers SET owner_id = ? WHERE id = ?", target, id);
        } else if (body.role !== "admin" && body.role !== "member") {
          throw new HttpError(400, "Unknown role");
        }
        this.run("UPDATE members SET role = ? WHERE server_id = ? AND user_id = ?", body.role, id, target);
        this.pushServer(id);
        return json({ ok: true });
      }
      case "DELETE members": {
        const target = p[3] ?? "";
        const targetRole = this.roleIn(id, target);
        if (!targetRole) throw new HttpError(404, "They aren't in this server");
        if (RANK[role] < RANK.admin || RANK[role] <= RANK[targetRole]) {
          throw new HttpError(403, "You don't have permission to do that");
        }
        this.removeMember(id, target);
        return json({ ok: true });
      }
      case "POST channels": {
        this.needRole(id, user.id, "admin");
        if (body.type !== "text" && body.type !== "voice") throw new HttpError(400, "Unknown channel type");
        const channelId = newId();
        const next = this.one("SELECT coalesce(max(position), 0) + 1 AS n FROM channels WHERE server_id = ?", id);
        this.run(
          "INSERT INTO channels (id, server_id, type, name, topic, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          channelId,
          id,
          body.type,
          channelName(body.name, body.type),
          body.topic === undefined ? "" : this.tidy(str(body.topic, "Topic", 0, 300)),
          Number(next!.n),
          Date.now(),
        );
        this.pushServer(id);
        return json({ id: channelId });
      }
      case "POST channel-order": {
        this.needRole(id, user.id, "admin");
        const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
        ids.forEach((channelId, i) =>
          this.run("UPDATE channels SET position = ? WHERE id = ? AND server_id = ?", i, channelId, id),
        );
        this.pushServer(id);
        return json({ ok: true });
      }
      case "GET invites": {
        this.needRole(id, user.id, "admin");
        return json(
          this.all<{ code: string }>("SELECT code FROM invites WHERE server_id = ? ORDER BY created_at DESC", id)
            .map((r) => this.loadInvite(r.code)!)
            .filter((i) => inviteUsable(i)),
        );
      }
      case "POST invites": {
        this.needRole(id, user.id, "admin");
        const days = optionalInt(body.days, 1, 365);
        const maxUses = optionalInt(body.maxUses, 1, 1000);
        const code = randomToken(9);
        const now = Date.now();
        this.run(
          "INSERT INTO invites (code, server_id, creator_id, created_at, expires_at, max_uses) VALUES (?, ?, ?, ?, ?, ?)",
          code,
          id,
          user.id,
          now,
          days ? now + days * DAY : null,
          maxUses,
        );
        return json(this.loadInvite(code));
      }
    }
    throw new HttpError(404, "Not found");
  }

  /** `home` is the server or application it belongs to. */
  private addEmoji({ body, user }: Ctx, home: string, max: number, what: string): CustomEmoji {
    const name = str(body.name, "Name", 1, 40).trim().replace(/^:|:$/g, "").toLowerCase();
    if (!/^[a-z0-9_]{2,32}$/.test(name)) throw new HttpError(400, "Names are 2 to 32 letters, numbers or underscores");
    if (this.one("SELECT 1 AS x FROM emojis WHERE server_id = ? AND name = ?", home, name)) {
      throw new HttpError(409, `This ${what} already has :${name}:`);
    }
    if (Number(this.one("SELECT count(*) AS n FROM emojis WHERE server_id = ?", home)!.n) >= max) {
      throw new HttpError(400, `${what === "app" ? "An app" : "A server"} can have up to ${max} emoji`);
    }
    const file = this.claimProfileImage(body.fileId ?? "", user.id, null, MAX_EMOJI_BYTES)!;
    const emoji = { id: newId(), name, url: file.url };
    this.run("INSERT INTO emojis VALUES (?, ?, ?, ?, ?, ?)", emoji.id, home, name, file.url, file.id, Date.now());
    this.broadcastAll({ t: "emojis", d: this.allEmojis() });
    return emoji;
  }

  private removeEmoji(home: string, id: string) {
    const gone = this.one<{ file_id: string }>("DELETE FROM emojis WHERE id = ? AND server_id = ? RETURNING file_id", id, home);
    if (!gone) throw new HttpError(404, "That emoji is gone");
    this.deleteFiles("id = ?", gone.file_id);
    this.broadcastAll({ t: "emojis", d: this.allEmojis() });
  }

  private memberIds(serverId: string): string[] {
    return this.all<{ user_id: string }>("SELECT user_id FROM members WHERE server_id = ?", serverId).map((m) => m.user_id);
  }

  private removeMember(serverId: string, userId: string) {
    const app = this.one<AppRow>("SELECT * FROM apps WHERE id = ?", userId);
    if (app) this.tellApp(app, "bot_removed", { serverId });
    this.run("DELETE FROM members WHERE server_id = ? AND user_id = ?", serverId, userId);
    for (const table of ["reads", "mentions"]) {
      this.run(
        `DELETE FROM ${table} WHERE user_id = ? AND channel_id IN (SELECT id FROM channels WHERE server_id = ?)`,
        userId,
        serverId,
      );
    }
    for (const { ws, conn } of this.conns()) {
      if (conn.userId !== userId || !conn.voice) continue;
      if (this.one("SELECT 1 AS x FROM channels WHERE id = ? AND server_id = ?", conn.voice.channelId, serverId)) {
        this.leaveVoice(ws, conn, "You're no longer in that server");
      }
    }
    this.broadcast([userId], { t: "server_remove", d: { id: serverId } });
    this.pushServer(serverId);
  }

  // ---------------------------------------------------------------- invites

  private loadInvite(code: string): Invite | null {
    const r = this.one<{
      code: string;
      server_id: string;
      server_name: string;
      creator_id: string;
      expires_at: number | null;
      max_uses: number | null;
      uses: number;
    }>(`SELECT i.*, s.name AS server_name FROM invites i JOIN servers s ON s.id = i.server_id WHERE i.code = ?`, code);
    return (
      r && {
        code: r.code,
        serverId: r.server_id,
        serverName: r.server_name,
        creatorId: r.creator_id,
        expiresAt: r.expires_at,
        maxUses: r.max_uses,
        uses: r.uses,
      }
    );
  }

  private validInvite(code: string): Invite {
    const invite = this.loadInvite(code);
    if (!invite || !inviteUsable(invite)) throw new HttpError(404, "This invite is invalid or has expired");
    return invite;
  }

  private useInvite(code: string): string {
    const invite = this.validInvite(code);
    this.run("UPDATE invites SET uses = uses + 1 WHERE code = ?", code);
    return invite.serverId;
  }

  private describeInvite(code: string): InviteInfo {
    const invite = this.validInvite(code);
    const server = this.loadServer(invite.serverId)!;
    return {
      code,
      serverId: server.id,
      serverName: server.name,
      iconUrl: server.iconUrl,
      memberCount: server.members.length,
      inviter: this.one<UserRow>("SELECT * FROM users WHERE id = ?", invite.creatorId)?.display_name ?? null,
    };
  }

  private joinWithInvite(c: Ctx): Response {
    if (c.user.is_bot) throw new HttpError(403, "A server admin has to add bots");
    const invite = this.validInvite(c.p[1] ?? "");
    if (!this.roleIn(invite.serverId, c.user.id)) {
      this.useInvite(invite.code);
      this.addMember(invite.serverId, c.user.id, "member");
      this.announceJoin(invite.serverId, c.user.id);
    }
    return json({ serverId: invite.serverId });
  }

  private deleteInvite(c: Ctx): Response {
    const invite = this.loadInvite(c.p[1] ?? "");
    if (!invite) throw new HttpError(404, "No such invite");
    this.needRole(invite.serverId, c.user.id, "admin");
    this.run("DELETE FROM invites WHERE code = ?", invite.code);
    return json({ ok: true });
  }

  // --------------------------------------------------------------- channels

  private toChannel(ch: ChannelRow): Channel {
    return {
      id: ch.id,
      serverId: ch.server_id,
      type: ch.type,
      name: ch.name,
      topic: ch.topic,
      position: ch.position,
      lastMessageId: ch.last_message_id,
      ...(ch.type === "dm" ? { memberIds: this.audience(ch), group: !!ch.is_group, ownerId: ch.owner_id, iconUrl: ch.icon_url } : {}),
    };
  }

  /** Everyone who can see a channel. */
  private audience(ch: ChannelRow): string[] {
    if (ch.server_id) return this.memberIds(ch.server_id);
    return this.all<{ user_id: string }>("SELECT user_id FROM dm_members WHERE channel_id = ?", ch.id).map((m) => m.user_id);
  }

  /** Loads a channel, or fails as if it didn't exist when the user can't see it. */
  private channelFor(id: string, userId: string): ChannelRow {
    const ch = this.one<ChannelRow>("SELECT * FROM channels WHERE id = ?", id);
    const allowed =
      ch &&
      (ch.server_id
        ? !!this.roleIn(ch.server_id, userId)
        : !!this.one("SELECT 1 AS x FROM dm_members WHERE channel_id = ? AND user_id = ?", id, userId));
    if (!ch || !allowed) throw new HttpError(404, "No such channel");
    return ch;
  }

  private isModerator(ch: ChannelRow, userId: string): boolean {
    const role = ch.server_id ? this.roleIn(ch.server_id, userId) : null;
    return !!role && RANK[role] >= RANK.admin;
  }

  /** A message, if this person can see it. Some answers from apps are only for one person. */
  private messageIn(ch: ChannelRow, id: unknown, userId: string): MessageRow | null {
    return this.one<MessageRow>("SELECT * FROM messages WHERE id = ? AND channel_id = ? AND (only_for IS NULL OR only_for = ?)", Number(id) || 0, ch.id, userId);
  }

  /** Everyone who can see a message. */
  private seenBy(ch: ChannelRow, msg: { only_for: string | null; author_id: string }): string[] {
    return msg.only_for ? [msg.only_for, msg.author_id] : this.audience(ch);
  }

  private removeMessage(ch: ChannelRow, msg: MessageRow) {
    this.destroyMessage(msg.id);
    this.broadcast(this.seenBy(ch, msg), { t: "message_delete", d: { id: msg.id, channelId: ch.id } });
  }

  private async channelRoute(c: Ctx): Promise<Response> {
    const { req, p, body, user } = c;
    const ch = this.channelFor(p[1] ?? "", user.id);
    // With an ID after it, "messages" is about that one message, further down.
    const action = `${req.method} ${p[2] === "messages" && p[3] ? "message" : (p[2] ?? "")}`;

    switch (action) {
      case "PATCH ": {
        if (ch.type === "dm") {
          if (!ch.is_group) throw new HttpError(400, "You can only change group chats");
          const name = body.name === undefined ? ch.name : str(body.name, "Name", 0, 50).trim();
          this.run("UPDATE channels SET name = ? WHERE id = ?", name, ch.id);
          if (body.iconFileId !== undefined) {
            const file = this.claimProfileImage(body.iconFileId, user.id, ch.icon_file);
            this.run("UPDATE channels SET icon_url = ?, icon_file = ? WHERE id = ?", file?.url ?? null, file?.id ?? null, ch.id);
          }
          this.pushDm(ch.id);
          if (name !== ch.name) this.announce(ch, user.id, "name", name ? `named the group ${name}` : "removed the group's name");
          if (body.iconFileId) this.announce(ch, user.id, "icon", "changed the group's picture");
          else if (body.iconFileId === null && ch.icon_file) this.announce(ch, user.id, "icon", "removed the group's picture");
          return json({ ok: true });
        }
        this.needRole(ch.server_id!, user.id, "admin");
        if (body.name !== undefined) {
          this.run("UPDATE channels SET name = ? WHERE id = ?", channelName(body.name, ch.type), ch.id);
        }
        if (body.topic !== undefined) {
          this.run("UPDATE channels SET topic = ? WHERE id = ?", this.tidy(str(body.topic, "Topic", 0, 300)), ch.id);
        }
        this.pushServer(ch.server_id!);
        return json({ ok: true });
      }
      case "DELETE ":
        if (!ch.server_id) throw new HttpError(400, "Direct messages can't be deleted");
        this.needRole(ch.server_id, user.id, "admin");
        this.destroyChannel(ch.id);
        this.pushServer(ch.server_id);
        return json({ ok: true });
      case "GET ":
        return json(this.toChannel(ch));
      case "POST members":
        return this.addToGroup(c, ch);
      case "DELETE members":
        return this.removeFromGroup(c, ch);
      case "POST webhooks":
        return this.createWebhook(c, ch);
      case "GET messages": {
        const page = this.listMessages(c, ch);
        return json({ ...page, messages: page.messages.map((m) => this.messageFor(user, m)) });
      }
      case "GET pins":
        return json(
          this.toMessages(
            this.all<MessageRow>("SELECT * FROM messages WHERE channel_id = ? AND pinned = 1 ORDER BY id DESC LIMIT 50", ch.id),
          ).map((m) => this.messageFor(user, m)),
        );
      case "POST messages":
        return this.postMessage(c, ch);
      case "POST commands":
        return this.useMenuCommand(c, ch);
      case "POST read": {
        // The newest may be an answer only they can see.
        const newest = this.one("SELECT id FROM messages WHERE channel_id = ? AND (only_for IS NULL OR only_for = ?) ORDER BY id DESC LIMIT 1", ch.id, user.id);
        const last = Math.min(Number(body.messageId) || 0, Number(newest?.id ?? 0));
        this.markRead(user.id, ch, last);
        return json({ ok: true });
      }
    }

    // Everything left acts on a single message.
    if (p[2] !== "messages") throw new HttpError(404, "Not found");
    const msg = this.messageIn(ch, p[3], user.id);
    if (!msg) throw new HttpError(404, "That message is gone");
    if (req.method === "GET" && !p[4]) return json(this.messageFor(user, this.loadMessage(msg.id)));
    const isAuthor = msg.author_id === user.id;

    switch (`${req.method} ${p[4] ?? ""}`) {
      case "PATCH ": {
        if (!isAuthor || msg.system) throw new HttpError(403, "You can only edit your own messages");
        if (msg.forward_name !== null) throw new HttpError(403, "Forwarded messages can't be edited");
        const content = user.is_bot && body.content === undefined ? msg.content : this.tidy(str(body.content, "Message", 0, MAX_MESSAGE_LENGTH));
        this.editMessage(msg, content, user.is_bot ? body.embeds : undefined, user.is_bot ? body.components : undefined);
        return this.pushMessage(ch, msg.id, user);
      }
      case "DELETE ":
        if (!isAuthor && msg.only_for !== user.id && !this.isModerator(ch, user.id)) {
          throw new HttpError(403, "You can only delete your own messages");
        }
        this.removeMessage(ch, msg);
        return json({ ok: true });
      case "POST press":
        return this.pressComponent(c, ch, msg);
      case "PUT pin":
      case "DELETE pin":
        if (ch.server_id && !this.isModerator(ch, user.id)) throw new HttpError(403, "Only admins can pin messages");
        if (msg.system || msg.only_for) throw new HttpError(400, "That message can't be pinned");
        this.run("UPDATE messages SET pinned = ? WHERE id = ?", req.method === "PUT" ? 1 : 0, msg.id);
        if (req.method === "PUT" && !msg.pinned) this.announce(ch, user.id, "pin", "pinned a message", msg.id);
        return this.pushMessage(ch, msg.id, user);
      case "PUT reactions": {
        const emoji = p[5] ?? "";
        const custom = /^:([a-z0-9_]{2,32}):$/.exec(emoji)?.[1];
        if (custom) {
          // Everyone can use every server's emoji, wherever they are.
          if (!this.one("SELECT 1 AS x FROM emojis WHERE name = ? LIMIT 1", custom)) throw new HttpError(400, "That isn't an emoji");
        } else if (!emoji || emoji.length > 16 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3/u.test(emoji)) {
          throw new HttpError(400, "That isn't an emoji");
        }
        const kinds = Number(this.one("SELECT count(DISTINCT emoji) AS n FROM reactions WHERE message_id = ?", msg.id)!.n);
        const known = this.one("SELECT 1 AS x FROM reactions WHERE message_id = ? AND emoji = ?", msg.id, emoji);
        if (!known && kinds >= 20) throw new HttpError(400, "That message has enough reactions");
        this.run("INSERT OR IGNORE INTO reactions VALUES (?, ?, ?, ?)", msg.id, emoji, user.id, Date.now());
        return this.pushMessage(ch, msg.id, user);
      }
      case "DELETE reactions":
        this.run("DELETE FROM reactions WHERE message_id = ? AND emoji = ? AND user_id = ?", msg.id, p[5] ?? "", user.id);
        return this.pushMessage(ch, msg.id, user);
    }
    throw new HttpError(404, "Not found");
  }

  private friendsOf(userId: string): Friend[] {
    return this.all<{ from_id: string; to_id: string; accepted: number }>(
      "SELECT from_id, to_id, accepted FROM friends WHERE from_id = ?1 OR to_id = ?1 ORDER BY created_at",
      userId,
    ).map((r) => {
      const sent = r.from_id === userId;
      const other = sent ? r.to_id : r.from_id;
      return {
        userId: other,
        state: r.accepted ? "friend" : sent ? "outgoing" : "incoming",
        nickname: this.nickname(userId, other),
      };
    });
  }

  /** Sends a request, or accepts the one they already sent you. */
  private addFriend(c: Ctx): Response {
    const me = c.user;
    this.limit(`friend:${me.id}`, 30, 15 * 60_000);
    const name = typeof c.body.username === "string" ? c.body.username.trim().replace(/^@/, "").toLowerCase() : "";
    const user = this.one<UserRow>(
      "SELECT * FROM users WHERE (id = ? OR username = ?) AND disabled = 0",
      typeof c.body.userId === "string" ? c.body.userId : "",
      name,
    );
    if (!user) throw new HttpError(404, name ? `Nobody here has the username ${name.slice(0, 24)}` : "Enter a username");
    if (user.id === me.id) throw new HttpError(400, "That's your own username");
    if (user.is_bot) throw new HttpError(400, "Bots can't be friends. Send it a message instead.");

    const current = this.friendsOf(me.id).find((f) => f.userId === user.id)?.state;
    if (current === "friend") throw new HttpError(409, `You're already friends with ${user.display_name}`);
    if (current === "outgoing") throw new HttpError(409, `You've already sent ${user.display_name} a request`);

    const accepting = current === "incoming";
    if (accepting) this.run("UPDATE friends SET accepted = 1 WHERE from_id = ? AND to_id = ?", user.id, me.id);
    else this.run("INSERT INTO friends VALUES (?, ?, 0, ?)", me.id, user.id, Date.now());

    const mine: Friend = { userId: user.id, state: accepting ? "friend" : "outgoing" };
    this.broadcast([me.id], { t: "friend_update", d: mine });
    this.broadcast([user.id], { t: "friend_update", d: { userId: me.id, state: accepting ? "friend" : "incoming" } });
    this.notify([user.id], () => ({
      title: me.display_name,
      body: accepting ? "Accepted your friend request" : "Sent you a friend request",
      channelId: "",
      tag: `friend-${me.id}`,
    }));
    return json(mine);
  }

  /** What `userId` calls `friendId`, if they've picked something. */
  private nickname(userId: string, friendId: string): string | undefined {
    return this.one<{ nickname: string }>("SELECT nickname FROM nicknames WHERE user_id = ? AND friend_id = ?", userId, friendId)?.nickname;
  }

  /** Only ever your own friends, so it can't be used to look through someone else's. */
  private mutualFriends(me: string, other: string): string[] {
    const accepted = (id: string) => this.friendsOf(id).filter((f) => f.state === "friend").map((f) => f.userId);
    const theirs = new Set(other === me ? [] : accepted(other));
    return accepted(me).filter((id) => theirs.has(id));
  }

  /** Sets or clears your own name for a friend. */
  private nameFriend(c: Ctx): Response {
    const me = c.user.id;
    const other = c.p[1] ?? "";
    if (!this.friendsOf(me).some((f) => f.userId === other && f.state === "friend")) throw new HttpError(404, "You're not friends");
    const nickname = c.body.nickname ? cleanName(c.body.nickname, "Nickname", 32) : null;
    if (nickname) this.run("INSERT OR REPLACE INTO nicknames VALUES (?, ?, ?)", me, other, nickname);
    else this.run("DELETE FROM nicknames WHERE user_id = ? AND friend_id = ?", me, other);
    const friend = this.friendsOf(me).find((f) => f.userId === other)!;
    this.broadcast([me], { t: "friend_update", d: friend });
    return json(friend);
  }

  private gifsOf(userId: string): FavoriteGif[] {
    return this.all<{ url: string; preview_url: string | null; video_url: string | null; width: number | null; height: number | null }>(
      "SELECT url, preview_url, video_url, width, height FROM favorite_gifs WHERE user_id = ? ORDER BY created_at DESC, rowid DESC",
      userId,
    ).map((g) => ({ url: g.url, previewUrl: g.preview_url, videoUrl: g.video_url, width: g.width, height: g.height }));
  }

  /** Adds or removes a favorite GIF. */
  private gifRoute(c: Ctx): Response {
    const me = c.user.id;
    const url = webLink(c.body.url);
    if (!url) throw new HttpError(400, "That isn't a link to a GIF");
    if (c.req.method === "POST") {
      if (c.p[1] !== "remove") throw new HttpError(404, "Not found");
      this.run("DELETE FROM favorite_gifs WHERE user_id = ? AND url = ?", me, url);
    } else {
      const count = Number(this.one("SELECT count(*) AS n FROM favorite_gifs WHERE user_id = ? AND url != ?", me, url)!.n);
      if (count >= MAX_FAVORITE_GIFS) throw new HttpError(400, `You can have up to ${MAX_FAVORITE_GIFS} favorite GIFs`);
      const side = (n: unknown) => (typeof n === "number" && n >= 1 && n <= 20_000 ? Math.round(n) : null);
      this.run(
        "INSERT OR IGNORE INTO favorite_gifs VALUES (?, ?, ?, ?, ?, ?, ?)",
        me,
        url,
        webLink(c.body.previewUrl) ?? null,
        side(c.body.width),
        side(c.body.height),
        Date.now(),
        webLink(c.body.videoUrl) ?? null,
      );
    }
    this.broadcast([me], { t: "gifs", d: this.gifsOf(me) });
    return json({ ok: true });
  }

  /** Your private note about someone. Nothing else ever reads these. */
  private noteRoute(c: Ctx): Response {
    const me = c.user.id;
    const about = this.one<{ id: string }>("SELECT id FROM users WHERE id = ?", c.p[1] ?? "")?.id;
    if (!about) throw new HttpError(404, "That person isn't here");
    if (c.req.method === "PUT") {
      const note = str(c.body.note, "Note", 0, MAX_NOTE_LENGTH).trim();
      if (note) this.run("INSERT OR REPLACE INTO notes VALUES (?, ?, ?)", me, about, note);
      else this.run("DELETE FROM notes WHERE user_id = ? AND about_id = ?", me, about);
    }
    const note = this.one<{ note: string }>("SELECT note FROM notes WHERE user_id = ? AND about_id = ?", me, about)?.note ?? "";
    return json({ note });
  }

  /** Unfriends someone, declines their request, or takes yours back. */
  private removeFriend(c: Ctx): Response {
    const other = c.p[1] ?? "";
    const me = c.user.id;
    const gone = this.one(
      "DELETE FROM friends WHERE (from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1) RETURNING 1 AS x",
      me,
      other,
    );
    if (gone) {
      this.run("DELETE FROM nicknames WHERE (user_id = ?1 AND friend_id = ?2) OR (user_id = ?2 AND friend_id = ?1)", me, other);
      this.broadcast([me], { t: "friend_remove", d: { userId: other } });
      this.broadcast([other], { t: "friend_remove", d: { userId: me } });
    }
    return json({ ok: true });
  }

  private openDm(c: Ctx): Response {
    const raw = Array.isArray(c.body.userIds) ? c.body.userIds : [];
    const ids = [...new Set([c.user.id, ...raw.filter((x): x is string => typeof x === "string")])].sort();
    if (ids.length < 2) throw new HttpError(400, "Pick someone to message");
    if (ids.length > 10) throw new HttpError(400, "Group chats can have up to 10 people");
    for (const id of ids) this.getUser(id);
    const key = ids.join(",");
    const existing = this.one<ChannelRow>("SELECT * FROM channels WHERE dm_key = ?", key);
    if (existing) return json(this.toChannel(existing));
    const id = newId();
    const group = ids.length > 2;
    this.run(
      "INSERT INTO channels (id, type, name, dm_key, is_group, owner_id, created_at) VALUES (?, 'dm', '', ?, ?, ?, ?)",
      id,
      key,
      group ? 1 : 0,
      group ? c.user.id : null,
      Date.now(),
    );
    for (const userId of ids) this.run("INSERT INTO dm_members VALUES (?, ?)", id, userId);
    this.pushDm(id);
    return json(this.toChannel(this.one<ChannelRow>("SELECT * FROM channels WHERE id = ?", id)!));
  }

  private addToGroup({ user, body }: Ctx, ch: ChannelRow): Response {
    const before = this.audience(ch);
    if (!ch.is_group) throw new HttpError(400, "You can only add people to group chats");
    const raw = Array.isArray(body.userIds) ? body.userIds : [];
    const ids = [...new Set(raw.filter((x): x is string => typeof x === "string" && !before.includes(x)))];
    if (!ids.length) throw new HttpError(400, "Pick someone who isn't in the group yet");
    if (before.length + ids.length > 10) throw new HttpError(400, "Group chats can have up to 10 people");
    const added = ids.map((id) => this.getUser(id));
    if (added.some((u) => u.disabled)) throw new HttpError(400, "That account is turned off");
    // Earlier messages count as read, so nobody joins to a wall of unreads.
    for (const id of ids) {
      this.run("INSERT INTO dm_members VALUES (?, ?)", ch.id, id);
      this.setRead(id, ch.id, ch.last_message_id);
    }
    this.rekey(ch.id, [...before, ...ids]);
    this.pushDm(ch.id);
    // Lets them see a call that's already going.
    for (const { conn } of this.conns()) {
      if (conn.voice?.channelId === ch.id) this.broadcast(ids, { t: "voice_state", d: toVoice(conn) });
    }
    const names = new Intl.ListFormat("en").format(added.map((u) => u.display_name));
    this.announce(ch, user.id, "add", `added ${names} to the group`);
    return json({ ok: true });
  }

  /** Takes someone out of a group chat, or leaves it if that's you. */
  private removeFromGroup({ user, p }: Ctx, ch: ChannelRow): Response {
    if (!ch.is_group) throw new HttpError(400, "You can only remove people from group chats");
    const gone = p[3] ?? "";
    const before = this.audience(ch);
    if (!before.includes(gone)) throw new HttpError(404, "They aren't in this group");
    for (const { ws, conn } of this.conns()) {
      if (conn.userId === gone && conn.voice?.channelId === ch.id) this.leaveVoice(ws, conn, "You're no longer in that group");
    }
    this.run("DELETE FROM dm_members WHERE channel_id = ? AND user_id = ?", ch.id, gone);
    this.broadcast([gone], { t: "dm_remove", d: { id: ch.id } });
    const left = before.filter((id) => id !== gone);
    if (left.length) {
      if (ch.owner_id === gone) {
        this.run("UPDATE channels SET owner_id = (SELECT user_id FROM dm_members WHERE channel_id = ?1 ORDER BY rowid LIMIT 1) WHERE id = ?1", ch.id);
      }
      this.rekey(ch.id, left);
      this.pushDm(ch.id);
      const text = gone === user.id ? "left the group" : `removed ${this.getUser(gone).display_name} from the group`;
      this.announce(ch, user.id, "remove", text);
    } else {
      this.destroyChannel(ch.id);
      if (ch.icon_file) this.deleteFiles("id = ?", ch.icon_file);
    }
    for (const table of ["reads", "mentions"]) this.run(`DELETE FROM ${table} WHERE user_id = ? AND channel_id = ?`, gone, ch.id);
    return json({ ok: true });
  }

  /** The key finds a chat by who's in it. If these people already have one, that one keeps it. Two people always get their own chat, not a group. */
  private rekey(id: string, people: string[]) {
    const key = [...people].sort().join(",");
    const taken = people.length <= 2 || this.one("SELECT 1 AS x FROM channels WHERE dm_key = ? AND id != ?", key, id);
    this.run("UPDATE channels SET dm_key = ? WHERE id = ?", taken ? null : key, id);
  }

  private pushDm(id: string) {
    const ch = this.toChannel(this.one<ChannelRow>("SELECT * FROM channels WHERE id = ?", id)!);
    this.broadcast(ch.memberIds!, { t: "dm_upsert", d: ch });
  }

  private destroyChannel(id: string) {
    for (const { ws, conn } of this.conns()) {
      if (conn.voice?.channelId === id) this.leaveVoice(ws, conn, "That channel was deleted");
    }
    this.deleteFiles("message_id IN (SELECT id FROM messages WHERE channel_id = ?)", id);
    this.run("DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE channel_id = ?)", id);
    this.run("DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE channel_id = ?)", id);
    for (const table of ["webhooks", "mentions", "reads", "messages"]) this.run(`DELETE FROM ${table} WHERE channel_id = ?`, id);
    this.run("DELETE FROM channels WHERE id = ?", id);
  }

  // --------------------------------------------------------------- messages

  private listMessages(c: Ctx, ch: ChannelRow): { messages: Message[]; hasBefore: boolean; hasAfter: boolean } {
    const q = (name: string) => Number(c.url.searchParams.get(name)) || 0;
    const mine = "(only_for IS NULL OR only_for = ?)";
    const before = (id: number, n: number) =>
      this.all<MessageRow>(`SELECT * FROM messages WHERE channel_id = ? AND id < ? AND ${mine} ORDER BY id DESC LIMIT ?`, ch.id, id, c.user.id, n + 1);
    const after = (id: number, n: number) =>
      this.all<MessageRow>(`SELECT * FROM messages WHERE channel_id = ? AND id > ? AND ${mine} ORDER BY id LIMIT ?`, ch.id, id, c.user.id, n + 1);

    if (q("around")) {
      const half = MESSAGE_PAGE / 2;
      const older = before(q("around") + 1, half);
      const newer = after(q("around"), half);
      return {
        messages: this.toMessages([...older.slice(0, half).reverse(), ...newer.slice(0, half)]),
        hasBefore: older.length > half,
        hasAfter: newer.length > half,
      };
    }
    if (q("after")) {
      const rows = after(q("after"), MESSAGE_PAGE);
      return { messages: this.toMessages(rows.slice(0, MESSAGE_PAGE)), hasBefore: true, hasAfter: rows.length > MESSAGE_PAGE };
    }
    const rows = before(q("before") || Number.MAX_SAFE_INTEGER, MESSAGE_PAGE);
    return {
      messages: this.toMessages(rows.slice(0, MESSAGE_PAGE).reverse()),
      hasBefore: rows.length > MESSAGE_PAGE,
      hasAfter: false,
    };
  }

  private toMessages(rows: MessageRow[]): Message[] {
    return rows.map((m) => {
      const reactions = new Map<string, Reaction>();
      for (const r of this.all<{ emoji: string; user_id: string }>(
        "SELECT emoji, user_id FROM reactions WHERE message_id = ? ORDER BY created_at",
        m.id,
      )) {
        const entry = reactions.get(r.emoji) ?? { emoji: r.emoji, userIds: [] };
        entry.userIds.push(r.user_id);
        reactions.set(r.emoji, entry);
      }
      const original = m.reply_to ? this.one<MessageRow>("SELECT * FROM messages WHERE id = ?", m.reply_to) : null;
      return {
        id: m.id,
        channelId: m.channel_id,
        authorId: m.author_id,
        content: m.content,
        createdAt: m.created_at,
        editedAt: m.edited_at,
        pinned: !!m.pinned,
        replyTo: original && {
          id: original.id,
          authorId: original.author_id,
          webhookName: original.webhook_name,
          content: original.content.slice(0, 200),
          hasAttachments: !!this.one("SELECT 1 AS x FROM files WHERE message_id = ? LIMIT 1", original.id),
        },
        replyDeleted: !!m.reply_to && !original,
        attachments: this.all<FileRow>("SELECT * FROM files WHERE message_id = ? ORDER BY created_at, rowid", m.id).map(
          toAttachment,
        ),
        reactions: [...reactions.values()],
        mentions: this.all<{ user_id: string }>("SELECT user_id FROM mentions WHERE message_id = ?", m.id).map((r) => r.user_id),
        mentionsEveryone: !!m.mentions_everyone,
        embeds: m.embeds ? (JSON.parse(m.embeds) as Embed[]) : [],
        ...(m.components && { components: JSON.parse(m.components) as MessageComponent[][] }),
        ...(m.used_by && { usedBy: JSON.parse(m.used_by) as Message["usedBy"] }),
        ...(m.only_for && { onlyYou: true as const }),
        previews: m.previews ? (JSON.parse(m.previews) as Embed[]).map(withPlayer) : [],
        webhook: m.webhook_name === null ? null : { name: m.webhook_name, avatarUrl: m.webhook_avatar },
        system: m.system,
        forwarded: m.forward_name === null ? null : { authorId: m.forward_author, name: m.forward_name },
      };
    });
  }

  private loadMessage(id: number): Message {
    return this.toMessages([this.one<MessageRow>("SELECT * FROM messages WHERE id = ?", id)!])[0]!;
  }

  private editMessage(msg: MessageRow, content: string, embeds?: unknown, components?: unknown) {
    const nextComponents = components === undefined ? msg.components : encodeList(parseComponents(components));
    const nextEmbeds = embeds === undefined ? msg.embeds : encodeList(parseEmbeds(embeds));
    const hasFiles = !!this.one("SELECT 1 AS x FROM files WHERE message_id = ?", msg.id);
    if (!content && !hasFiles && !nextEmbeds) throw new HttpError(400, "A message can't be empty");
    this.run(
      "UPDATE messages SET content = ?, embeds = ?, components = ?, edited_at = ? WHERE id = ?",
      content,
      nextEmbeds,
      nextComponents,
      Date.now(),
      msg.id,
    );
    this.run("DELETE FROM messages_fts WHERE rowid = ?", msg.id);
    if (content && !msg.only_for) this.run("INSERT INTO messages_fts (rowid, content) VALUES (?, ?)", msg.id, content);
    if (nextEmbeds || linksIn(content).join() !== linksIn(msg.content).join()) {
      this.run("UPDATE messages SET previews = NULL WHERE id = ?", msg.id);
      this.ctx.waitUntil(this.addPreviews(msg.id));
    }
  }

  /** What links led to lately, so posting one again doesn't ask again. */
  private readonly previews = new Map<string, { at: number; card: Promise<Embed | null> }>();

  private previewOf(link: string): Promise<Embed | null> {
    const known = this.previews.get(link);
    if (known && known.at > Date.now() - 15 * 60_000) return known.card;
    const card = preview(link, undefined, this.env.IMAGE_HOST_ORIGIN && new URL(this.env.IMAGE_HOST_ORIGIN).host);
    this.previews.delete(link);
    this.previews.set(link, { at: Date.now(), card });
    if (this.previews.size > 200) this.previews.delete(this.previews.keys().next().value!);
    return card;
  }

  /** Looks at a message's links once it's been sent, and adds a card for each that has something to show. */
  private async addPreviews(id: number) {
    const read = () => this.one<MessageRow>("SELECT * FROM messages WHERE id = ?", id);
    const before = read();
    // Bots and webhooks that bring their own cards don't need more.
    if (!before || before.embeds || before.system) return;
    const origin = this.getMeta("origin");
    const links = linksIn(before.content).filter((l) => !l.startsWith(`${origin}/`) && l !== origin && !KLIPY_PAGE.test(l));
    if (!links.length) return;
    const cards = (await Promise.all(links.map((l) => this.previewOf(l)))).filter((card) => card !== null);
    const now = read();
    // It may have been changed or deleted in the meantime.
    if (!cards.length || !now || now.content !== before.content || now.embeds) return;
    this.run("UPDATE messages SET previews = ? WHERE id = ?", JSON.stringify(cards), id);
    const ch = this.one<ChannelRow>("SELECT * FROM channels WHERE id = ?", now.channel_id);
    if (ch) this.pushMessage(ch, id);
  }

  /** Tells everyone a message changed, and replies to whoever changed it. */
  private pushMessage(ch: ChannelRow, id: number, by?: UserRow): Response {
    const message = this.loadMessage(id);
    const row = this.one<MessageRow>("SELECT only_for, author_id FROM messages WHERE id = ?", id)!;
    this.broadcast(this.seenBy(ch, row), { t: "message_update", d: message });
    return json(by ? this.messageFor(by, message) : message);
  }

  private postMessage(c: Ctx, ch: ChannelRow): Response {
    const { user, body } = c;
    this.limit(`msg:${user.id}`, 60, 60_000);
    if (body.forward !== undefined) return this.forwardMessage(c, ch);
    const fileIds = Array.isArray(body.attachments)
      ? [...new Set(body.attachments.filter((x): x is string => typeof x === "string"))]
      : [];
    if (fileIds.length > MAX_ATTACHMENTS) throw new HttpError(400, `Up to ${MAX_ATTACHMENTS} files per message`);
    for (const id of fileIds) {
      const ok = this.one(
        "SELECT 1 AS x FROM files WHERE id = ? AND uploader_id = ? AND scope = 'pending' AND ready = 1",
        id,
        user.id,
      );
      if (!ok) throw new HttpError(400, "One of those files didn't finish uploading");
    }
    const replyId = Number(body.replyTo) || null;
    const original = replyId
      ? this.one<MessageRow>("SELECT * FROM messages WHERE id = ? AND channel_id = ? AND only_for IS NULL", replyId, ch.id)
      : null;
    if (replyId && !original) throw new HttpError(400, "The message you're replying to is gone");

    const content = this.tidy(str(body.content ?? "", "Message", 0, MAX_MESSAGE_LENGTH));
    // Mistakes in a command come back to whoever typed it, and nothing gets posted.
    const command = user.is_bot ? null : this.readCommand(ch, content);
    const message = this.publish(ch, {
      authorId: user.id,
      authorName: user.display_name,
      content,
      embeds: user.is_bot ? parseEmbeds(body.embeds) : [],
      components: user.is_bot ? parseComponents(body.components) : [],
      canMentionEveryone: !ch.server_id || this.isModerator(ch, user.id),
      fileIds,
      original,
      webhookAvatar: undefined,
      nonce: typeof body.nonce === "string" ? body.nonce.slice(0, 64) : undefined,
    });
    this.setRead(user.id, ch.id, message.id);
    if (command) this.ctx.waitUntil(this.runCommand(ch, user, command, message.id));
    return json(this.messageFor(user, message));
  }

  /** Sends a copy of any message you can read to somewhere else you can write. */
  private forwardMessage({ user, body }: Ctx, ch: ChannelRow): Response {
    const from = (body.forward ?? {}) as { channelId?: unknown; messageId?: unknown };
    const source = this.channelFor(str(from.channelId, "Channel", 1, 50), user.id);
    const msg = this.messageIn(source, from.messageId, user.id);
    if (!msg) throw new HttpError(404, "That message is gone");
    if (user.is_bot && !this.intents(user.id).content) throw new HttpError(403, NO_CONTENT);
    if (msg.system || msg.only_for) throw new HttpError(400, "That message can't be forwarded");
    const fileIds = this.all<FileRow>("SELECT * FROM files WHERE message_id = ? ORDER BY created_at, rowid", msg.id).map((f) => {
      // A second record of the same stored file, so deleting either message leaves the other's alone.
      const id = newId();
      this.run(
        `INSERT INTO files (id, uploader_id, name, type, size, width, height, store, object_key, url, thumb_url, host_tries, ready, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        id, user.id, f.name, f.type, f.size, f.width, f.height, f.store, f.object_key, f.url, f.thumb_url, f.host_tries, Date.now(),
      );
      return id;
    });
    // Forwarding a forward still credits whoever wrote it.
    const isForward = msg.forward_name !== null;
    const message = this.publish(ch, {
      authorId: user.id,
      authorName: user.display_name,
      content: msg.content,
      embeds: msg.embeds ? (JSON.parse(msg.embeds) as Embed[]) : [],
      canMentionEveryone: false,
      fileIds,
      original: null,
      webhookAvatar: undefined,
      forwarded: {
        authorId: isForward ? msg.forward_author : msg.webhook_name === null ? msg.author_id : null,
        name: msg.forward_name ?? msg.webhook_name ?? this.getUser(msg.author_id).display_name,
      },
    });
    this.setRead(user.id, ch.id, message.id);
    return json(message);
  }

  /** Stores a message from a person, bot or webhook and tells everyone. */
  private publish(
    ch: ChannelRow,
    m: {
      authorId: string;
      authorName: string;
      content: string;
      embeds: Embed[];
      canMentionEveryone: boolean;
      fileIds: string[];
      original: MessageRow | null;
      /** Undefined for people and bots; a url or null for webhooks. */
      webhookAvatar: string | null | undefined;
      nonce?: string;
      forwarded?: { authorId: string | null; name: string };
      components?: MessageComponent[][];
      usedBy?: Message["usedBy"];
      /** Keeps it between the app and this person. */
      onlyFor?: string | null;
      interactionId?: string;
    },
  ): Message {
    if (!m.content && !m.fileIds.length && !m.embeds.length) throw new HttpError(400, "A message can't be empty");
    const onlyFor = m.onlyFor ?? null;
    const audience = this.seenBy(ch, { only_for: onlyFor, author_id: m.authorId });
    // Names in a forwarded message were meant for somewhere else, so they don't notify anyone.
    const text = m.forwarded ? "" : stripCode(m.content);
    const everyone = m.canMentionEveryone && /(^|[^\w@])@everyone\b/.test(text);
    const mentioned = new Set<string>();
    if (everyone) for (const id of audience) mentioned.add(id);
    for (const [, , name] of text.matchAll(/(^|[^\w@])@([a-z0-9_]{2,24})\b/gi)) {
      const id = this.one<{ id: string }>("SELECT id FROM users WHERE username = ?", name!.toLowerCase())?.id;
      if (id && audience.includes(id)) mentioned.add(id);
    }
    // Whoever used a command is waiting for the answer, so it doesn't need to ping them.
    if (m.original && !m.interactionId && audience.includes(m.original.author_id)) mentioned.add(m.original.author_id);
    mentioned.delete(m.authorId);

    const isWebhook = m.webhookAvatar !== undefined;
    const id = Number(
      this.one(
        `INSERT INTO messages (channel_id, author_id, content, reply_to, mentions_everyone, embeds,
                               webhook_name, webhook_avatar, forward_author, forward_name, created_at,
                               components, used_by, only_for, interaction_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        ch.id,
        m.authorId,
        m.content,
        m.original?.id ?? null,
        everyone ? 1 : 0,
        encodeList(m.embeds),
        isWebhook ? m.authorName : null,
        m.webhookAvatar ?? null,
        m.forwarded?.authorId ?? null,
        m.forwarded?.name ?? null,
        Date.now(),
        encodeList(m.components ?? []),
        m.usedBy ? JSON.stringify(m.usedBy) : null,
        onlyFor,
        m.interactionId ?? null,
      )!.id,
    );
    if (onlyFor) {
      // Nobody else may notice it, so it doesn't count as the channel's newest or get searched.
      const message = this.loadMessage(id);
      this.broadcast(audience, { t: "message_create", d: message });
      return message;
    }
    if (m.content) this.run("INSERT INTO messages_fts (rowid, content) VALUES (?, ?)", id, m.content);
    for (const userId of mentioned) this.run("INSERT OR IGNORE INTO mentions VALUES (?, ?, ?)", userId, ch.id, id);
    for (const fileId of m.fileIds) {
      this.run("UPDATE files SET scope = 'message', message_id = ? WHERE id = ?", id, fileId);
    }
    if (m.fileIds.length) this.ctx.waitUntil(this.scheduleAlarm());
    this.run("UPDATE channels SET last_message_id = ? WHERE id = ?", id, ch.id);

    const message = this.loadMessage(id);
    if (m.nonce) message.nonce = m.nonce;
    this.broadcast(audience, { t: "message_create", d: message });
    this.ctx.waitUntil(this.addPreviews(id));

    const files = m.fileIds.length;
    this.notify(ch.type === "dm" ? audience.filter((x) => x !== m.authorId) : [...mentioned], (to) => ({
      title: `${(isWebhook ? null : this.nickname(to, m.authorId)) ?? m.authorName}${ch.server_id ? ` in #${ch.name}` : ""}`,
      body:
        (IMAGE_LINK.test(m.content) ? (/\.gif|klipy\.com\//i.test(m.content) ? "Sent a GIF" : "Sent a picture") : m.content.slice(0, 180)) ||
        (files === 1 ? "Sent a file" : files ? `Sent ${files} files` : (m.embeds[0]?.title ?? "Sent a message")),
      channelId: ch.id,
      tag: ch.id,
      messageId: id,
      quote: !!ch.server_id,
    }));
    return message;
  }

  private setRead(userId: string, channelId: string, messageId: number) {
    this.run(
      `INSERT INTO reads VALUES (?, ?, ?)
       ON CONFLICT(user_id, channel_id) DO UPDATE SET last_read_id = max(last_read_id, excluded.last_read_id)`,
      userId,
      channelId,
      messageId,
    );
  }

  private markRead(userId: string, ch: ChannelRow, messageId: number) {
    this.setRead(userId, ch.id, messageId);
    // Keeps your other devices in step.
    this.broadcast([userId], { t: "read", d: this.readState(userId, ch) });
  }

  private readState(userId: string, ch: ChannelRow): ReadState {
    const lastReadId = Number(
      this.one("SELECT last_read_id FROM reads WHERE user_id = ? AND channel_id = ?", userId, ch.id)?.last_read_id ?? 0,
    );
    const count =
      ch.last_message_id <= lastReadId
        ? 0
        : ch.type === "dm"
          ? this.one(
              "SELECT count(*) AS n FROM (SELECT 1 FROM messages WHERE channel_id = ? AND id > ? AND author_id <> ? AND only_for IS NULL LIMIT 100)",
              ch.id,
              lastReadId,
              userId,
            )!.n
          : this.one(
              "SELECT count(*) AS n FROM mentions WHERE user_id = ? AND channel_id = ? AND message_id > ?",
              userId,
              ch.id,
              lastReadId,
            )!.n;
    return { channelId: ch.id, lastReadId, mentionCount: Number(count) };
  }

  private destroyMessage(id: number) {
    this.deleteFiles("message_id = ?", id);
    this.run("DELETE FROM reactions WHERE message_id = ?", id);
    this.run("DELETE FROM mentions WHERE message_id = ?", id);
    this.run("DELETE FROM messages_fts WHERE rowid = ?", id);
    this.run("DELETE FROM messages WHERE id = ?", id);
  }

  private search(c: Ctx): Response {
    if (c.user.is_bot && !this.intents(c.user.id).content) throw new HttpError(403, NO_CONTENT);
    const terms = (c.url.searchParams.get("q") ?? "").match(/[\p{L}\p{N}_]+/gu)?.slice(0, 10) ?? [];
    if (!terms.length) return json([]);
    // Quoted terms are always plain text to FTS5; the last one matches as a prefix.
    const match = terms.map((t, i) => `"${t}"${i === terms.length - 1 ? "*" : ""}`).join(" ");
    const channelId = c.url.searchParams.get("channelId");
    const serverId = c.url.searchParams.get("serverId");
    const rows = this.all<MessageRow>(
      `SELECT m.* FROM messages_fts f JOIN messages m ON m.id = f.rowid JOIN channels ch ON ch.id = m.channel_id
       WHERE messages_fts MATCH ?1
         AND (ch.server_id IN (SELECT server_id FROM members WHERE user_id = ?2)
              OR ch.id IN (SELECT channel_id FROM dm_members WHERE user_id = ?2))
         AND (?3 IS NULL OR ch.id = ?3) AND (?4 IS NULL OR ch.server_id = ?4)
       ORDER BY m.id DESC LIMIT 50`,
      match,
      c.user.id,
      channelId,
      serverId,
    );
    return json(this.toMessages(rows));
  }

  // ----------------------------------------------------------- applications

  /** An application this person works on. */
  private ownApp(userId: string, appId: string, ownerOnly = false): AppRow {
    const app = this.one<AppRow>("SELECT * FROM apps WHERE id = ?", appId);
    const inTeam = app && (app.owner_id === userId || !!this.one("SELECT 1 AS x FROM app_team WHERE app_id = ? AND user_id = ?", appId, userId));
    if (!app || !inTeam) throw new HttpError(404, "No such app, or it isn't yours");
    if (ownerOnly && app.owner_id !== userId) throw new HttpError(403, "Only the app's owner can do that");
    return app;
  }

  private ownBot(userId: string, botId: string): UserRow {
    this.ownApp(userId, botId);
    return this.getUser(botId);
  }

  /** An application that's in use: its owner hasn't been turned off. */
  private liveApp(id: unknown): AppRow | null {
    return this.one<AppRow>("SELECT a.* FROM apps a JOIN users u ON u.id = a.owner_id WHERE a.id = ? AND u.disabled = 0", String(id ?? ""));
  }

  private teamOf(appId: string): string[] {
    return this.all<{ user_id: string }>("SELECT user_id FROM app_team WHERE app_id = ?", appId).map((r) => r.user_id);
  }

  private appInfo(app: AppRow): AppInfo {
    return {
      id: app.id,
      name: app.name,
      description: app.description,
      iconUrl: app.icon_url ?? this.getUser(app.id).avatar_url,
      tags: JSON.parse(app.tags) as string[],
      termsUrl: app.terms_url,
      privacyUrl: app.privacy_url,
    };
  }

  private userCount(appId: string): number {
    return Number(this.one("SELECT count(*) AS n FROM oauth_grants WHERE app_id = ?", appId)!.n);
  }

  private toApplication(app: AppRow): Application {
    return {
      ...this.appInfo(app),
      iconUrl: app.icon_url,
      ownerId: app.owner_id,
      teamIds: this.teamOf(app.id),
      bot: toUser(this.getUser(app.id)),
      createdAt: app.created_at,
      publicKey: app.public_key ?? "",
      hasSecret: !!app.secret_hash,
      publicClient: !!app.public_client,
      redirects: JSON.parse(app.redirects) as string[],
      codeGrant: !!app.code_grant,
      intents: { presence: !!app.intent_presence, members: !!app.intent_members, content: !!app.intent_content },
      installScopes: JSON.parse(app.install_scopes) as Scope[],
      installRole: app.install_role,
      interactionsUrl: app.interactions_url,
      eventsUrl: app.events_url,
      events: JSON.parse(app.events) as AppEvent[],
      emojis: this.all<{ id: string; name: string; url: string }>("SELECT id, name, url FROM emojis WHERE server_id = ? ORDER BY name", app.id),
      servers: this.all<{ id: string; name: string; icon_url: string | null; role: Role; n: number }>(
        `SELECT s.id, s.name, s.icon_url, m.role, (SELECT count(*) FROM members WHERE server_id = s.id) AS n
         FROM members m JOIN servers s ON s.id = m.server_id WHERE m.user_id = ? ORDER BY m.joined_at`,
        app.id,
      ).map((s) => ({ id: s.id, name: s.name, iconUrl: s.icon_url, memberCount: s.n, role: s.role })),
      userCount: this.userCount(app.id),
    };
  }

  /** Bots from before there were applications get their keys the first time they're needed. */
  private async withKeys(app: AppRow): Promise<AppRow> {
    if (app.private_key) return app;
    const { publicKey, privateKey } = await newKeys();
    this.run("UPDATE apps SET public_key = ?, private_key = ? WHERE id = ? AND private_key IS NULL", publicKey, privateKey, app.id);
    return this.one<AppRow>("SELECT * FROM apps WHERE id = ?", app.id)!;
  }

  private checkAppCount(userId: string) {
    const owned = Number(this.one("SELECT count(*) AS n FROM apps WHERE owner_id = ?", userId)!.n);
    if (owned >= MAX_APPS_PER_USER) throw new HttpError(400, `You can have up to ${MAX_APPS_PER_USER} apps`);
  }

  /** Makes an application and its bot. */
  private createApp(ownerId: string, name: string, username: string, like: "new" | "old"): AppRow {
    this.checkAppCount(ownerId);
    const id = newId();
    const now = Date.now();
    // An empty hash never matches, so nobody can log in as a bot.
    this.run(
      `INSERT INTO users (id, username, display_name, pw_hash, pw_salt, is_bot, bot_owner, bot_public, created_at)
       VALUES (?, ?, ?, '', '', 1, ?, ?, ?)`,
      id, username, name, ownerId, like === "new" ? 1 : 0, now,
    );
    const all = like === "old" ? 1 : 0;
    this.run(
      "INSERT INTO apps (id, owner_id, name, intent_presence, intent_members, intent_content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id, ownerId, name, all, all, all, now,
    );
    this.broadcastAll({ t: "user_update", d: toUser(this.getUser(id)) });
    return this.ownApp(ownerId, id);
  }

  /** A free username that looks like the app's name. */
  private usernameLike(name: string): string {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 18) || "app";
    for (let tries = 0; ; tries++) {
      const username = tries || base.length < 2 || base === "everyone" ? `${base}_${Math.floor(1000 + Math.random() * 9000)}` : base;
      if (tries > 20 || !this.one("SELECT 1 AS x FROM users WHERE username = ?", username)) return this.freeUsername(username);
    }
  }

  private async newBotToken(botId: string): Promise<string> {
    this.endAllSessions(botId);
    return this.createSession(botId);
  }

  private deleteApp(app: AppRow) {
    const id = app.id;
    this.endAllSessions(id);
    for (const s of this.all<{ server_id: string }>("SELECT server_id FROM members WHERE user_id = ?", id)) this.removeMember(s.server_id, id);
    this.deleteFiles("id = (SELECT icon_file FROM apps WHERE id = ?1) OR id IN (SELECT file_id FROM emojis WHERE server_id = ?1)", id);
    for (const table of ["app_team", "oauth_grants", "oauth_codes", "oauth_tokens", "interactions"]) this.run(`DELETE FROM ${table} WHERE app_id = ?`, id);
    const hadEmojis = this.run("DELETE FROM emojis WHERE server_id = ?", id);
    this.run("DELETE FROM apps WHERE id = ?", id);
    // The account stays so old messages keep an author, but the name is freed.
    this.run("UPDATE users SET disabled = 1, bot_public = 0, username = ?, commands = NULL WHERE id = ?", `deleted-${id}`, id);
    this.broadcastAll({ t: "user_update", d: toUser(this.getUser(id)) });
    if (hadEmojis) this.broadcastAll({ t: "emojis", d: this.allEmojis() });
  }

  private async appRoute(c: Ctx): Promise<Response> {
    const { req, p, body, user } = c;
    if (p.length === 1) {
      if (req.method === "GET") {
        const mine = this.all<AppRow>(
          "SELECT * FROM apps WHERE owner_id = ?1 OR id IN (SELECT app_id FROM app_team WHERE user_id = ?1) ORDER BY created_at",
          user.id,
        );
        return json((await Promise.all(mine.map((a) => this.withKeys(a)))).map((a) => this.toApplication(a)));
      }
      if (req.method === "POST") {
        this.limit(`apps:${user.id}`, 20, 60 * 60_000);
        const name = cleanName(body.name, "Name", 32);
        const app = this.createApp(user.id, name, this.usernameLike(name), "new");
        return json(this.toApplication(await this.withKeys(app)));
      }
      throw new HttpError(404, "Not found");
    }

    const app = this.ownApp(user.id, p[1]!);
    const done = async () => json(this.toApplication(await this.withKeys(this.ownApp(user.id, app.id))));
    switch (`${req.method} ${p[2] ?? ""}`) {
      case "GET ":
        return done();
      case "PATCH ":
        await this.updateApp(c, app);
        return done();
      case "DELETE ":
        this.ownApp(user.id, app.id, true);
        this.deleteApp(app);
        return json({ ok: true });
      case "PATCH bot":
        this.updateUser(c, this.getUser(app.id), user.id);
        return done();
      case "PUT commands": {
        const commands = parseCommands(body.commands);
        this.saveCommands(app.id, commands);
        return done();
      }
      case "POST token":
        return json({ token: await this.newBotToken(app.id) });
      case "POST secret": {
        const secret = randomToken();
        const hash = await sha256(secret);
        this.run("UPDATE apps SET secret_hash = ? WHERE id = ?", hash, app.id);
        return json({ secret });
      }
      case "POST emojis":
        this.addEmoji(c, app.id, MAX_EMOJIS_PER_APP, "app");
        return done();
      case "DELETE emojis":
        this.removeEmoji(app.id, p[3] ?? "");
        return done();
      case "DELETE servers":
        if (!this.roleIn(p[3] ?? "", app.id)) throw new HttpError(404, "The bot isn't in that server");
        this.removeMember(p[3]!, app.id);
        return done();
      case "POST team": {
        this.ownApp(user.id, app.id, true);
        const username = str(body.username, "Username", 1, 50).trim().replace(/^@/, "").toLowerCase();
        const friend = this.one<UserRow>("SELECT * FROM users WHERE username = ? AND is_bot = 0 AND disabled = 0", username);
        if (!friend) throw new HttpError(404, "Nobody has that username");
        if (friend.id === app.owner_id) throw new HttpError(400, "They already own this app");
        if (this.teamOf(app.id).length >= MAX_TEAM) throw new HttpError(400, `A team can have up to ${MAX_TEAM} people besides you`);
        this.run("INSERT OR IGNORE INTO app_team VALUES (?, ?)", app.id, friend.id);
        return done();
      }
      case "DELETE team": {
        const gone = p[3] ?? "";
        if (gone !== user.id) this.ownApp(user.id, app.id, true);
        this.run("DELETE FROM app_team WHERE app_id = ? AND user_id = ?", app.id, gone);
        return gone === user.id ? json({ ok: true }) : done();
      }
      case "POST transfer": {
        this.ownApp(user.id, app.id, true);
        const next = str(body.userId, "Person", 1, 50);
        if (!this.teamOf(app.id).includes(next)) throw new HttpError(400, "Add them to the team first");
        if (this.getUser(next).disabled) throw new HttpError(400, "Their account is turned off");
        this.checkAppCount(next);
        this.run("DELETE FROM app_team WHERE app_id = ? AND user_id = ?", app.id, next);
        this.run("INSERT INTO app_team VALUES (?, ?)", app.id, user.id);
        this.run("UPDATE apps SET owner_id = ? WHERE id = ?", next, app.id);
        this.run("UPDATE users SET bot_owner = ? WHERE id = ?", next, app.id);
        this.broadcastAll({ t: "user_update", d: toUser(this.getUser(app.id)) });
        return done();
      }
    }
    throw new HttpError(404, "Not found");
  }

  private async updateApp(c: Ctx, old: AppRow) {
    const { body, user } = c;
    // Everything is checked before anything is saved.
    const next: Record<string, SqlStorageValue> = {};
    const has = (key: string) => body[key] !== undefined;
    if (has("name")) next.name = cleanName(body.name, "Name", 32);
    if (has("description")) next.description = str(body.description, "Description", 0, 400).trim();
    if (has("tags")) next.tags = JSON.stringify(parseTags(body.tags));
    if (has("termsUrl")) next.terms_url = parseLink(body.termsUrl, "The terms of service link");
    if (has("privacyUrl")) next.privacy_url = parseLink(body.privacyUrl, "The privacy policy link");
    if (has("redirects")) next.redirects = JSON.stringify(parseRedirects(body.redirects));
    if (has("publicClient")) next.public_client = body.publicClient === true ? 1 : 0;
    if (has("codeGrant")) next.code_grant = body.codeGrant === true ? 1 : 0;
    if (has("installScopes")) next.install_scopes = JSON.stringify(parseScopes(body.installScopes));
    if (has("installRole")) next.install_role = body.installRole === "admin" ? "admin" : "member";
    if (has("events")) next.events = JSON.stringify(parseEvents(body.events));
    const intents = (body.intents ?? {}) as Record<string, unknown>;
    for (const name of ["presence", "members", "content"]) {
      if (typeof intents[name] === "boolean") next[`intent_${name}`] = intents[name] ? 1 : 0;
    }
    for (const [key, column, label] of [["interactionsUrl", "interactions_url", "The interactions address"], ["eventsUrl", "events_url", "The events address"]] as const) {
      if (!has(key)) continue;
      const address = parseEndpoint(body[key], label);
      next[column] = address;
      if (address && address !== old[column]) {
        this.limit(`endpoint:${user.id}`, 20, 10 * 60_000);
        const { private_key } = await this.withKeys(old);
        await checkEndpoint(address, private_key!, { id: newId(), appId: old.id, type: "ping", token: "" });
      }
    }
    if (has("iconFileId")) {
      const file = this.claimProfileImage(body.iconFileId, user.id, old.icon_file);
      next.icon_url = file?.url ?? null;
      next.icon_file = file?.id ?? null;
    }
    const columns = Object.keys(next);
    if (columns.length) this.run(`UPDATE apps SET ${columns.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, ...Object.values(next), old.id);
  }

  /** Lets an app know about something, if it asked to. */
  private tellApp(app: AppRow, type: AppEvent, data: object) {
    if (!app.events_url || !app.private_key || !(JSON.parse(app.events) as AppEvent[]).includes(type)) return;
    this.ctx.waitUntil(
      postSigned(app.events_url, app.private_key, { id: newId(), appId: app.id, type, createdAt: Date.now(), data }).then(
        (res) => res.body?.cancel(),
        (err) => console.warn("Couldn't tell an app about something", err),
      ),
    );
  }

  /** What older phone apps use, from when there were only bots. */
  private async botRoute(c: Ctx): Promise<Response> {
    const { req, p, body, user } = c;
    if (p.length === 1) {
      if (req.method === "GET") {
        return json(this.all<UserRow>("SELECT * FROM users WHERE bot_owner = ? AND disabled = 0 ORDER BY created_at", user.id).map(toUser));
      }
      if (req.method === "POST") {
        const username = this.freeUsername(body.username);
        const app = this.createApp(user.id, body.displayName ? cleanName(body.displayName, "Display name", 32) : username, username, "old");
        return json({ bot: toUser(this.getUser(app.id)), token: await this.createSession(app.id) });
      }
    }
    const bot = this.ownBot(user.id, p[1] ?? "");
    if (req.method === "POST" && p[2] === "token") return json({ token: await this.newBotToken(bot.id) });
    if (req.method === "PATCH") return this.updateUser(c, bot, user.id);
    if (req.method === "DELETE") {
      this.deleteApp(this.ownApp(user.id, bot.id, true));
      return json({ ok: true });
    }
    throw new HttpError(404, "Not found");
  }

  // ----------------------------------------------------- what a bot can see

  private intents(botId: string): { presence: boolean; members: boolean; content: boolean } {
    const app = this.one<AppRow>("SELECT intent_presence, intent_members, intent_content FROM apps WHERE id = ?", botId);
    return { presence: !!app?.intent_presence, members: !!app?.intent_members, content: !!app?.intent_content };
  }

  /** Everyone, or only itself and the people it has chats with for a bot that can't see members. */
  private usersFor(user: UserRow): User[] {
    if (!user.is_bot || this.intents(user.id).members) return this.all<UserRow>("SELECT * FROM users ORDER BY created_at").map(toUser);
    return this.all<UserRow>(
      `SELECT * FROM users WHERE id = ?1 OR id IN
        (SELECT user_id FROM dm_members WHERE channel_id IN (SELECT channel_id FROM dm_members WHERE user_id = ?1)) ORDER BY created_at`,
      user.id,
    ).map(toUser);
  }

  private serverFor(user: UserRow, id: string): Server | null {
    const server = this.loadServer(id);
    if (!server || !user.is_bot || this.intents(user.id).members) return server;
    return { ...server, members: server.members.filter((m) => m.userId === user.id) };
  }

  /** Without Message content, a bot only reads its own messages, direct messages and ones that mention it. */
  private messageFor(user: { id: string; is_bot: number }, m: Message): Message {
    if (!user.is_bot || this.intents(user.id).content) return m;
    if (this.one("SELECT 1 AS x FROM channels WHERE id = ? AND type = 'dm'", m.channelId)) return m;
    // What a message replies to was written by someone else, so it's hidden even on the bot's own.
    const replyTo = m.replyTo && { ...m.replyTo, content: m.replyTo.authorId === user.id ? m.replyTo.content : "" };
    if (m.authorId === user.id || m.mentions.includes(user.id)) return { ...m, replyTo };
    const { components: _, ...rest } = m;
    return { ...rest, content: "", attachments: [], embeds: [], previews: [], replyTo };
  }

  /** An event as a bot gets it, or null if it doesn't. */
  private eventFor(botId: string, event: ServerEvent): ServerEvent | null {
    switch (event.t) {
      case "message_create":
      case "message_update":
        return { t: event.t, d: this.messageFor({ id: botId, is_bot: 1 }, event.d) };
      case "user_update":
        return event.d.id === botId || this.intents(botId).members ? event : null;
      case "server_upsert":
        return this.intents(botId).members ? event : { t: event.t, d: { ...event.d, members: event.d.members.filter((m) => m.userId === botId) } };
      default:
        return event;
    }
  }

  // ----------------------------------------------------------------- oauth2

  /** Checks a request for access, the same way when it's shown and when it's approved. */
  private readRequest(user: UserRow, ask: Record<string, unknown>) {
    const app = this.liveApp(ask.client_id);
    if (!app) throw new HttpError(404, "This app doesn't exist anymore");
    const scopes = ask.scope ? parseScopes(ask.scope) : (JSON.parse(app.install_scopes) as Scope[]);
    if (!scopes.length) throw new HttpError(400, "This link doesn't ask for anything. It needs a scope.");
    const redirectUri = typeof ask.redirect_uri === "string" && ask.redirect_uri ? ask.redirect_uri : null;
    if (redirectUri && !(JSON.parse(app.redirects) as string[]).includes(redirectUri)) {
      throw new HttpError(400, "This link's redirect_uri isn't one the app has saved in the Developer Panel");
    }
    if (!redirectUri && (app.code_grant || scopes.some((s) => s !== "bot"))) throw new HttpError(400, "This link is missing its redirect_uri");
    if (ask.response_type && ask.response_type !== "code") throw new HttpError(400, "Only response_type=code works here");
    const challenge = typeof ask.code_challenge === "string" && ask.code_challenge ? ask.code_challenge : null;
    if (challenge && (ask.code_challenge_method !== "S256" || !/^[\w-]{43}$/.test(challenge))) throw new HttpError(400, "code_challenge_method has to be S256");
    if (app.public_client && redirectUri && !challenge) throw new HttpError(400, "This app has to send a code_challenge");
    if (scopes.includes("bot") && !this.getUser(app.id).bot_public) {
      const team = app.owner_id === user.id || this.teamOf(app.id).includes(user.id);
      if (!team) throw new HttpError(403, "This bot is private. Only the people who make it can add it to servers.");
    }
    const role: "member" | "admin" = ask.role === "admin" || (ask.role === undefined && app.install_role === "admin") ? "admin" : "member";
    return { app, scopes, redirectUri, challenge, role };
  }

  private async oauthRoute(c: Ctx): Promise<Response> {
    const { req, p, user, body } = c;
    switch (`${req.method} ${p[1] ?? ""}`) {
      case "GET authorize":
        return json(this.describeRequest(user, Object.fromEntries(c.url.searchParams)));
      case "POST authorize":
        return this.approve(c, body);
      case "GET grants": {
        const grants = this.all<{ app_id: string; scopes: string; created_at: number }>("SELECT * FROM oauth_grants WHERE user_id = ? ORDER BY created_at DESC", user.id);
        return json(
          grants.map((g): AuthorizedApp => ({
            app: this.appInfo(this.one<AppRow>("SELECT * FROM apps WHERE id = ?", g.app_id)!),
            scopes: parseScopes(g.scopes),
            createdAt: g.created_at,
          })),
        );
      }
      case "DELETE grants": {
        this.endGrant(p[2] ?? "", user.id);
        return json({ ok: true });
      }
    }
    throw new HttpError(404, "Not found");
  }

  private endGrant(appId: string, userId: string) {
    for (const table of ["oauth_codes", "oauth_tokens"]) this.run(`DELETE FROM ${table} WHERE app_id = ? AND user_id = ?`, appId, userId);
    const had = this.one("DELETE FROM oauth_grants WHERE app_id = ? AND user_id = ? RETURNING app_id", appId, userId);
    const app = this.liveApp(appId);
    if (had && app) this.tellApp(app, "app_deauthorized", { user: toUser(this.getUser(userId)) });
  }

  private describeRequest(user: UserRow, ask: Record<string, unknown>): AuthorizeInfo {
    const { app, scopes, redirectUri, role } = this.readRequest(user, ask);
    const before = this.one<{ scopes: string }>("SELECT scopes FROM oauth_grants WHERE app_id = ? AND user_id = ?", app.id, user.id);
    const needsServer = scopes.includes("bot") || scopes.includes("webhook");
    return {
      app: this.appInfo(app),
      bot: toUser(this.getUser(app.id)),
      scopes,
      redirectUri,
      role,
      known: !needsServer && !!before && scopes.every((s) => before.scopes.split(" ").includes(s)),
      userCount: this.userCount(app.id),
      serverCount: Number(this.one("SELECT count(*) AS n FROM members WHERE user_id = ?", app.id)!.n),
      servers: !needsServer
        ? []
        : this.all<{ server_id: string; role: Role }>("SELECT server_id, role FROM members WHERE user_id = ? AND role <> 'member' ORDER BY joined_at", user.id).map((m) => {
            const s = this.loadServer(m.server_id)!;
            return {
              id: s.id,
              name: s.name,
              iconUrl: s.iconUrl,
              hasBot: s.members.some((x) => x.userId === app.id),
              canMakeAdmin: m.role === "owner",
              channels: s.channels.filter((ch) => ch.type === "text").map((ch) => ({ id: ch.id, name: ch.name })),
            };
          }),
    };
  }

  private async approve(c: Ctx, body: Record<string, unknown>): Promise<Response> {
    const { user } = c;
    this.limit(`authorize:${user.id}`, 30, 10 * 60_000);
    const { app, scopes, redirectUri, challenge, role } = this.readRequest(user, body);
    let serverId: string | null = null;
    let channelId: string | null = null;
    if (scopes.includes("webhook")) {
      const ch = this.channelFor(str(body.channelId, "Channel", 1, 50), user.id);
      if (!ch.server_id || ch.type !== "text") throw new HttpError(400, "Pick a text channel");
      this.needRole(ch.server_id, user.id, "admin");
      channelId = ch.id;
      serverId = ch.server_id;
    }
    if (scopes.includes("bot")) {
      const picked = str(body.serverId, "Server", 1, 50);
      if (serverId && serverId !== picked) throw new HttpError(400, "Pick a channel in the same server");
      serverId = picked;
      this.needRole(serverId, user.id, "admin");
      // With a code grant, the bot waits until its website has finished the job.
      if (!app.code_grant) this.installBot(app, serverId, user.id, role);
    }
    const account = scopes.filter((s) => s !== "bot" && s !== "webhook");
    let location: string | null = null;
    if (redirectUri) {
      const code = randomToken();
      const hash = await sha256(code);
      this.run(
        "INSERT INTO oauth_codes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        hash, app.id, user.id, scopes.join(" "), redirectUri, challenge, serverId, channelId, role, Date.now() + CODE_MS,
      );
      location = addParams(redirectUri, {
        code,
        state: typeof body.state === "string" ? body.state : undefined,
        server_id: serverId ?? undefined,
      });
      if (account.length) {
        const before = this.one<{ scopes: string }>("SELECT scopes FROM oauth_grants WHERE app_id = ? AND user_id = ?", app.id, user.id);
        const all = parseScopes([...account, ...(before?.scopes.split(" ") ?? [])]).join(" ");
        this.run(
          "INSERT INTO oauth_grants VALUES (?, ?, ?, ?) ON CONFLICT(app_id, user_id) DO UPDATE SET scopes = excluded.scopes",
          app.id, user.id, all, Date.now(),
        );
      }
    }
    this.tellApp(app, "app_authorized", { user: toUser(user), scopes, serverId });
    return json({ location });
  }

  /** Adds an app's bot to a server for an admin. Only a server's owner can hand out the admin role. */
  private installBot(app: AppRow, serverId: string, byId: string, role: "member" | "admin") {
    const mine = this.needRole(serverId, byId, "admin");
    const admin = role === "admin" && mine === "owner";
    if (!this.roleIn(serverId, app.id)) {
      this.addMember(serverId, app.id, admin ? "admin" : "member");
    } else if (admin) {
      this.run("UPDATE members SET role = 'admin' WHERE server_id = ? AND user_id = ?", serverId, app.id);
      this.pushServer(serverId);
    }
  }

  /** The app behind a request for tokens, which proves itself with its secret. Public clients can't keep one. */
  private async clientOf(req: Request, body: Record<string, unknown>): Promise<AppRow> {
    let id = body.client_id;
    let secret = body.client_secret;
    const basic = /^Basic (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    if (basic) {
      try {
        const [user = "", ...pass] = atob(basic).split(":");
        id = decodeURIComponent(user);
        secret = decodeURIComponent(pass.join(":"));
      } catch {
        throw new OAuthError("invalid_client", "The Authorization header can't be read", 401);
      }
    }
    const given = typeof secret === "string" && secret ? await sha256(secret) : null;
    const app = this.liveApp(id);
    const proven = app && (given ? !!app.secret_hash && safeEqual(given, app.secret_hash) : !!app.public_client);
    if (!app || !proven) throw new OAuthError("invalid_client", "The client ID or secret is wrong", 401);
    return app;
  }

  private async tokenRoute(req: Request, action: string, body: Record<string, unknown>, ip: string): Promise<Response> {
    try {
      this.limit(`oauth:${ip}`, 300, 60_000);
      const app = await this.clientOf(req, body);
      if (action === "revoke") {
        const hash = await sha256(String(body.token ?? ""));
        this.run("DELETE FROM oauth_tokens WHERE app_id = ?1 AND (access_hash = ?2 OR refresh_hash = ?2)", app.id, hash);
        return json({});
      }
      if (body.grant_type === "authorization_code") return await this.exchangeCode(app, body, new URL(req.url).origin);
      if (body.grant_type === "refresh_token") {
        const hash = await sha256(String(body.refresh_token ?? ""));
        // Each one works once. Taking it and checking it is a single step, so it can't be used twice at the same time.
        const old = this.one<TokenRow>("DELETE FROM oauth_tokens WHERE refresh_hash = ? AND app_id = ? RETURNING *", hash, app.id);
        if (!old || old.refresh_expires_at < Date.now() || this.getUser(old.user_id).disabled) {
          throw new OAuthError("invalid_grant", "That refresh token has expired or was already used");
        }
        return json(await this.issueTokens(app.id, old.user_id, old.scopes));
      }
      throw new OAuthError("unsupported_grant_type", "grant_type has to be authorization_code or refresh_token");
    } catch (err) {
      if (err instanceof HttpError) throw new OAuthError(err.status === 429 ? "slow_down" : "invalid_request", err.message, err.status);
      throw err;
    }
  }

  private async exchangeCode(app: AppRow, body: Record<string, unknown>, origin: string): Promise<Response> {
    const hash = await sha256(String(body.code ?? ""));
    const code = this.one<{ user_id: string; scopes: string; redirect_uri: string; challenge: string | null; server_id: string | null; channel_id: string | null; role: "member" | "admin"; expires_at: number }>(
      "DELETE FROM oauth_codes WHERE code_hash = ? AND app_id = ? RETURNING *",
      hash,
      app.id,
    );
    if (!code || code.expires_at < Date.now()) throw new OAuthError("invalid_grant", "That code has expired or was already used");
    if (body.redirect_uri !== code.redirect_uri) throw new OAuthError("invalid_grant", "redirect_uri has to be the one the code was sent to");
    if (code.challenge ? !(await provesChallenge(String(body.code_verifier ?? ""), code.challenge)) : app.public_client) {
      throw new OAuthError("invalid_grant", "code_verifier doesn't match the code_challenge");
    }
    const user = this.getUser(code.user_id);
    if (user.disabled) throw new OAuthError("invalid_grant", "That account has been turned off");
    const scopes = code.scopes.split(" ");
    let webhook: Webhook | undefined;
    if (scopes.includes("bot") && app.code_grant) this.installBot(app, code.server_id!, user.id, code.role);
    if (scopes.includes("webhook")) webhook = this.makeWebhook(this.channelFor(code.channel_id!, user.id), user.id, app.name, this.appInfo(app).iconUrl);
    return json({
      ...(await this.issueTokens(app.id, user.id, code.scopes)),
      ...(code.server_id && { server: { id: code.server_id, name: this.loadServer(code.server_id)?.name } }),
      ...(webhook && { webhook: { ...webhook, url: origin + webhook.path } }),
    });
  }

  private async issueTokens(appId: string, userId: string, scopes: string) {
    const [access, refresh] = [randomToken(), randomToken()];
    const [accessHash, refreshHash] = [await sha256(access), await sha256(refresh)];
    const now = Date.now();
    this.run("INSERT INTO oauth_tokens VALUES (?, ?, ?, ?, ?, ?, ?)", accessHash, refreshHash, appId, userId, scopes, now + ACCESS_MS, now + REFRESH_MS);
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: scopes };
  }

  /** What someone let an app do, from the access token it got. */
  private async findGrant(token: string): Promise<{ app: AppRow; user: UserRow; scopes: string[]; expiresAt: number } | null> {
    if (!token) return null;
    const row = this.one<TokenRow>("SELECT * FROM oauth_tokens WHERE access_hash = ? AND expires_at > ?", await sha256(token), Date.now());
    const app = row && this.liveApp(row.app_id);
    const user = row && this.one<UserRow>("SELECT * FROM users WHERE id = ? AND disabled = 0", row.user_id);
    return app && user ? { app, user, scopes: row.scopes.split(" "), expiresAt: row.expires_at } : null;
  }

  /** The few things an access token can do. Null when it isn't one. */
  private async grantedRoute(req: Request, url: URL, key: string, p: string[]): Promise<Response | null> {
    const grant = await this.findGrant((req.headers.get("authorization") ?? "").replace(/^Bearer /, ""));
    if (!grant) return null;
    const { user, scopes } = grant;
    const need = (scope: Scope) => {
      if (!scopes.includes(scope)) throw new HttpError(403, `This needs the ${scope} scope`, "missing_scope");
    };
    // For other websites, so paths need our address in front.
    const full = (link: string | null) => (link?.startsWith("/") ? url.origin + link : link);
    const person = (u: UserRow) => ({
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      avatarUrl: full(u.avatar_url),
      bannerUrl: full(u.banner_url),
      pronouns: u.pronouns,
      bio: u.bio,
    });
    if (key === "GET oauth2" && p[1] === "me") {
      const info = this.appInfo(grant.app);
      return json({ app: { ...info, iconUrl: full(info.iconUrl) }, scopes, expiresAt: grant.expiresAt, user: scopes.includes("identify") ? person(user) : null });
    }
    if (key === "GET me" && p.length === 1) {
      need("identify");
      return json({ ...person(user), ...(scopes.includes("email") && { email: user.email }) });
    }
    if (key === "GET me" && p[1] === "servers") {
      need("servers");
      return json(
        this.all<{ id: string; name: string; icon_url: string | null; role: Role }>(
          "SELECT s.id, s.name, s.icon_url, m.role FROM members m JOIN servers s ON s.id = m.server_id WHERE m.user_id = ? ORDER BY m.joined_at",
          user.id,
        ).map((s) => ({ id: s.id, name: s.name, iconUrl: full(s.icon_url), role: s.role })),
      );
    }
    if (key === "GET friends" && p.length === 1) {
      need("friends");
      return json(this.friendsOf(user.id).filter((f) => f.state === "friend").map((f) => person(this.getUser(f.userId))));
    }
    throw new HttpError(403, "An access token can't do that", "missing_scope");
  }

  /** PUT servers/:id/members/:userId, for a bot with someone's permission to add them. */
  private async addWithToken(c: Ctx): Promise<Response> {
    const { p, user, body } = c;
    if (p[2] !== "members" || !p[3] || !user.is_bot) throw new HttpError(404, "Not found");
    this.needRole(p[1]!, user.id, "admin");
    const grant = await this.findGrant(str(body.accessToken, "accessToken", 1, 200));
    if (!grant || grant.app.id !== user.id || grant.user.id !== p[3] || !grant.scopes.includes("servers.join")) {
      throw new HttpError(403, "That access token isn't from this person, or doesn't have the servers.join scope");
    }
    this.needRole(p[1]!, user.id, "admin");
    const joined = !this.roleIn(p[1]!, grant.user.id);
    if (joined) {
      this.addMember(p[1]!, grant.user.id, "member");
      this.announceJoin(p[1]!, grant.user.id);
    }
    return json({ joined });
  }

  // ------------------------------------------------------------ interactions

  /** Requests waiting for an app to react. */
  private readonly waiting = new Map<string, () => void>();

  /** The app command in a message, if it starts with one. Two bots with the same one are told apart as /roll@dice. */
  private readCommand(ch: ChannelRow, content: string) {
    const typed = /^\/([\w-]{1,32})(?:@(\w{2,24}))?(?:\s+([\s\S]*))?$/.exec(content);
    if (!typed) return null;
    const people = this.audience(ch).flatMap((id) => this.one<UserRow>("SELECT * FROM users WHERE id = ? AND disabled = 0", id) ?? []);
    for (const bot of people) {
      if (!bot.is_bot || !bot.commands || (typed[2] && bot.username !== typed[2].toLowerCase())) continue;
      const command = (JSON.parse(bot.commands) as BotCommand[]).find((x) => !x.type && x.options && x.name === typed[1]!.toLowerCase());
      if (!command) continue;
      const options = readOptions(command, typed[3]?.trim() ?? "", {
        user: (name) => people.find((u) => u.username === name)?.id ?? null,
        channel: (name) => (ch.server_id ? (this.one<{ id: string }>("SELECT id FROM channels WHERE server_id = ? AND lower(name) = ?", ch.server_id, name)?.id ?? null) : null),
      });
      return { bot, name: command.name, options };
    }
    return null;
  }

  private async runCommand(ch: ChannelRow, user: UserRow, { bot, name, options }: NonNullable<ReturnType<Hub["readCommand"]>>, messageId: number) {
    try {
      await this.interact(ch, user, bot.id, { type: "command", label: name, sourceId: messageId, command: { name, type: "slash", options } });
    } catch (err) {
      if (!(err instanceof HttpError)) console.error(err);
      const content = err instanceof HttpError ? err.message : "Something went wrong with that command";
      this.publish(ch, { authorId: bot.id, authorName: bot.display_name, content, embeds: [], canMentionEveryone: false, fileIds: [], original: null, webhookAvatar: undefined, onlyFor: user.id });
    }
  }

  /** POST channels/:id/commands, for commands in the menu of a person or message. */
  private async useMenuCommand({ body, user }: Ctx, ch: ChannelRow): Promise<Response> {
    if (user.is_bot) throw new HttpError(403, "Bots can't use apps");
    const type = body.type === "user" ? "user" : "message";
    const name = str(body.name, "Command", 1, 32);
    const bot = this.getUser(str(body.botId, "App", 1, 50));
    const known = bot.commands && (JSON.parse(bot.commands) as BotCommand[]).some((x) => x.type === type && x.name === name);
    if (!known) throw new HttpError(404, "That command is gone");
    const target = type === "user" ? this.getUser(str(body.targetId, "Person", 1, 50)) : null;
    const msg = type === "message" ? this.messageIn(ch, body.targetId, user.id) : null;
    if (!target && !msg) throw new HttpError(404, "That message is gone");
    await this.interact(ch, user, bot.id, {
      type: "command",
      label: name,
      command: { name, type, options: {}, targetId: target?.id ?? msg!.id },
      message: msg ? this.loadMessage(msg.id) : undefined,
    });
    return json({ ok: true });
  }

  /** POST channels/:id/messages/:mid/press, for a button or menu. */
  private async pressComponent({ body, user }: Ctx, ch: ChannelRow, msg: MessageRow): Promise<Response> {
    if (user.is_bot) throw new HttpError(403, "Bots can't use apps");
    const id = str(body.customId, "customId", 1, 100);
    const component = (JSON.parse(msg.components ?? "[]") as MessageComponent[][]).flat().find((x) => x.customId === id);
    if (!component || component.disabled) throw new HttpError(400, "That can't be pressed anymore");
    const base = { customId: id, sourceId: msg.id, message: this.loadMessage(msg.id) };
    if (component.type === "button") {
      await this.interact(ch, user, msg.author_id, { ...base, type: "button", label: component.label });
    } else {
      const given = Array.isArray(body.values) ? body.values : [];
      const values = component.options.map((o) => o.value).filter((v) => given.includes(v));
      if (values.length < component.min || values.length > component.max) throw new HttpError(400, "Pick a different number of options");
      await this.interact(ch, user, msg.author_id, { ...base, type: "select", label: component.placeholder ?? "Menu", values });
    }
    return json({ ok: true });
  }

  /** POST interactions/:id/submit, with the answers to a form. */
  private async submitModal({ p, body, user }: Ctx): Promise<Response> {
    const from = this.one<InteractionRow>("SELECT * FROM interactions WHERE id = ? AND user_id = ? AND modal IS NOT NULL", p[1] ?? "", user.id);
    if (p[2] !== "submit" || !from || from.created_at < Date.now() - INTERACTION_MS) throw new HttpError(404, "This form has expired");
    const ch = this.channelFor(from.channel_id, user.id);
    const modal = JSON.parse(from.modal!) as { customId: string; fields: ModalField[] };
    const fields = readFields(modal.fields, body.fields);
    const source = from.source_id ? this.messageIn(ch, from.source_id, user.id) : null;
    await this.interact(ch, user, from.app_id, {
      type: "modal",
      label: from.label,
      sourceId: source?.id,
      customId: modal.customId,
      fields,
      message: source ? this.loadMessage(source.id) : undefined,
    });
    this.run("UPDATE interactions SET modal = NULL WHERE id = ?", from.id);
    return json({ ok: true });
  }

  /** Tells an app someone used it, and waits for it to react. */
  private async interact(
    ch: ChannelRow,
    user: UserRow,
    appId: string,
    use: { type: Interaction["type"]; label: string; sourceId?: number } & Pick<Interaction, "command" | "customId" | "values" | "fields" | "message">,
  ): Promise<void> {
    this.limit(`use:${user.id}`, 60, 60_000);
    const app = this.liveApp(appId);
    if (!app || !this.audience(ch).includes(appId)) throw new HttpError(404, "That app isn't here anymore");
    const { label, sourceId, ...sent } = use;
    const id = newId();
    const token = randomToken();
    this.run(
      "INSERT INTO interactions (id, token, app_id, user_id, channel_id, type, label, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, token, appId, user.id, ch.id, use.type, label, sourceId ?? null, Date.now(),
    );
    const interaction: Interaction = {
      ...sent,
      id,
      token,
      appId,
      user: toUser(user),
      channelId: ch.id,
      serverId: ch.server_id,
      role: ch.server_id ? this.roleIn(ch.server_id, user.id) : null,
    };
    if (app.interactions_url) {
      const { private_key } = await this.withKeys(app);
      let said: unknown;
      try {
        const res = await postSigned(app.interactions_url, private_key!, interaction);
        if (!res.ok) throw new Error(`It answered with ${res.status}`);
        said = await res.json();
      } catch (err) {
        console.warn("An app didn't answer", err);
        throw new HttpError(502, `${app.name} didn't respond`);
      }
      // It may have answered with its own request already.
      const row = this.one<InteractionRow>("SELECT * FROM interactions WHERE id = ?", id);
      if (row?.state !== "waiting") return;
      try {
        this.answer(row, (said ?? {}) as Record<string, unknown>);
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        console.warn("An app's answer didn't work", err.message);
        throw new HttpError(502, `${app.name} sent an answer that doesn't work`);
      }
      return;
    }
    const listening = this.conns().some(({ conn }) => conn.userId === appId);
    if (!listening) throw new HttpError(503, `${app.name} isn't running right now`);
    const answered = new Promise<boolean>((ok) => {
      const late = setTimeout(() => ok(false), ANSWER_MS);
      this.waiting.set(id, () => {
        clearTimeout(late);
        ok(true);
      });
    });
    this.broadcast([appId], { t: "interaction_create", d: interaction });
    const inTime = await answered;
    this.waiting.delete(id);
    if (!inTime) throw new HttpError(504, `${app.name} didn't respond`);
  }

  /** Requests to interactions/:id/:token. The token is enough, so no account is needed. */
  private answerRoute(req: Request, p: string[], body: Record<string, unknown>): Response {
    const row = this.one<InteractionRow>("SELECT * FROM interactions WHERE id = ?", p[1]!);
    if (!row || !safeEqual(p[2]!, row.token) || row.created_at < Date.now() - INTERACTION_MS) throw new HttpError(404, "This interaction has expired");
    this.limit(`answer:${row.app_id}`, 300, 60_000);
    if (req.method === "POST" && p.length === 3) {
      if (row.state !== "waiting") throw new HttpError(409, "This interaction already has an answer. Send more messages to /messages.");
      return json({ message: this.answer(row, body) });
    }
    if (p[3] !== "messages") throw new HttpError(404, "Not found");
    if (req.method === "POST" && p.length === 4) {
      if (row.state === "waiting") throw new HttpError(400, "Answer the interaction first");
      return json(this.sayFor(row, body));
    }
    const id = p[4] === "original" ? row.reply_id : Number(p[4]);
    const msg = this.one<MessageRow>("SELECT * FROM messages WHERE id = ? AND interaction_id = ?", id || 0, row.id);
    if (!msg) throw new HttpError(404, "That message is gone");
    const ch = this.one<ChannelRow>("SELECT * FROM channels WHERE id = ?", msg.channel_id)!;
    if (req.method === "PATCH") {
      this.editAnswer(msg, body);
      return this.pushMessage(ch, msg.id);
    }
    if (req.method === "DELETE") {
      this.removeMessage(ch, msg);
      return json({ ok: true });
    }
    throw new HttpError(404, "Not found");
  }

  private editAnswer(msg: MessageRow, body: Record<string, unknown>) {
    const content = body.content === undefined ? msg.content : this.tidy(str(body.content, "Message", 0, MAX_MESSAGE_LENGTH));
    this.editMessage(msg, content, body.embeds, body.components);
  }

  /** An app's first reaction to an interaction. */
  private answer(row: InteractionRow, body: Record<string, unknown>): Message | null {
    let message: Message | null = null;
    switch (body.type) {
      case "message":
        message = this.sayFor(row, body);
        break;
      case "defer": {
        // The message comes later, so show that it's working on it.
        this.run("UPDATE interactions SET only_user = ? WHERE id = ?", body.onlyYou === true ? 1 : 0, row.id);
        const ch = this.channelFor(row.channel_id, row.app_id);
        this.broadcast(body.onlyYou === true ? [row.user_id] : this.audience(ch), { t: "typing", d: { channelId: ch.id, userId: row.app_id } });
        break;
      }
      case "ack":
        break;
      case "update": {
        const msg = this.one<MessageRow>("SELECT * FROM messages WHERE id = ? AND author_id = ?", row.source_id ?? 0, row.app_id);
        if (!msg) throw new HttpError(400, "There's no message of this app's to update");
        this.editAnswer(msg, body);
        this.pushMessage(this.channelFor(row.channel_id, row.app_id), msg.id);
        break;
      }
      case "modal": {
        if (row.type === "modal") throw new HttpError(400, "A form can't open another form");
        const modal = parseModal(body.modal);
        this.run("UPDATE interactions SET modal = ? WHERE id = ?", JSON.stringify(modal), row.id);
        this.broadcast([row.user_id], { t: "modal_open", d: { interactionId: row.id, botId: row.app_id, title: modal.title, fields: modal.fields } });
        break;
      }
      default:
        throw new HttpError(400, "An answer's type is message, defer, ack, update or modal");
    }
    this.run("UPDATE interactions SET state = 'answered' WHERE id = ?", row.id);
    this.waiting.get(row.id)?.();
    return message;
  }

  /** Posts a message as the app's bot, in answer to someone. */
  private sayFor(row: InteractionRow, body: Record<string, unknown>): Message {
    this.limit(`msg:${row.app_id}`, 60, 60_000);
    const ch = this.channelFor(row.channel_id, row.app_id);
    // Nobody gets answers in a place they've left.
    this.channelFor(row.channel_id, row.user_id);
    const first = row.reply_id === null;
    const onlyYou = body.onlyYou === true || (first && !!row.only_user);
    const typed = first && row.type === "command" && row.source_id ? this.one<MessageRow>("SELECT * FROM messages WHERE id = ?", row.source_id) : null;
    const message = this.publish(ch, {
      authorId: row.app_id,
      authorName: this.getUser(row.app_id).display_name,
      content: this.tidy(str(body.content ?? "", "Message", 0, MAX_MESSAGE_LENGTH)),
      embeds: parseEmbeds(body.embeds),
      components: parseComponents(body.components),
      canMentionEveryone: !ch.server_id || this.isModerator(ch, row.app_id),
      fileIds: [],
      original: typed,
      webhookAvatar: undefined,
      usedBy: first && !typed ? { userId: row.user_id, name: row.label } : null,
      onlyFor: onlyYou ? row.user_id : null,
      interactionId: row.id,
    });
    if (first) this.run("UPDATE interactions SET reply_id = ? WHERE id = ?", message.id, row.id);
    return message;
  }

  // ------------------------------------------------------ commands, webhooks

  private setCommands(c: Ctx): Response {
    if (!c.user.is_bot) throw new HttpError(403, "Only bots can register commands");
    const commands = parseCommands(c.body.commands);
    this.saveCommands(c.user.id, commands);
    return json(commands);
  }

  private saveCommands(botId: string, commands: BotCommand[]) {
    this.run("UPDATE users SET commands = ? WHERE id = ?", JSON.stringify(commands), botId);
    this.broadcastAll({ t: "user_update", d: toUser(this.getUser(botId)) });
  }

  private createWebhook(c: Ctx, ch: ChannelRow): Response {
    if (!ch.server_id || ch.type !== "text") throw new HttpError(400, "Webhooks only work in text channels");
    this.needRole(ch.server_id, c.user.id, "admin");
    return json(this.makeWebhook(ch, c.user.id, cleanName(c.body.name, "Webhook name", 50), webImage(c.body.avatarUrl)));
  }

  private makeWebhook(ch: ChannelRow, creatorId: string, name: string, avatarUrl: string | null): Webhook {
    const count = Number(this.one("SELECT count(*) AS n FROM webhooks WHERE channel_id = ?", ch.id)!.n);
    if (count >= MAX_WEBHOOKS_PER_CHANNEL) {
      throw new HttpError(400, `A channel can have up to ${MAX_WEBHOOKS_PER_CHANNEL} webhooks`);
    }
    const id = newId();
    this.run(
      "INSERT INTO webhooks VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      ch.id,
      ch.server_id,
      creatorId,
      name,
      avatarUrl,
      randomToken(24),
      Date.now(),
    );
    return toWebhook(this.one<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", id)!);
  }

  private manageWebhook(c: Ctx): Response {
    const hook = this.one<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", c.p[1] ?? "");
    if (!hook) throw new HttpError(404, "No such webhook");
    this.needRole(hook.server_id, c.user.id, "admin");
    if (c.req.method === "DELETE") {
      this.run("DELETE FROM webhooks WHERE id = ?", hook.id);
      return json({ ok: true });
    }
    if (c.body.name !== undefined) {
      this.run("UPDATE webhooks SET name = ? WHERE id = ?", cleanName(c.body.name, "Webhook name", 50), hook.id);
    }
    if (c.body.avatarUrl !== undefined) {
      this.run("UPDATE webhooks SET avatar_url = ? WHERE id = ?", webImage(c.body.avatarUrl), hook.id);
    }
    return json(toWebhook(this.one<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", hook.id)!));
  }

  /** Requests to a webhook's own secret url. No account needed. */
  private webhookRoute(req: Request, p: string[], body: Record<string, unknown>): Response {
    const hook = this.one<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", p[1]!);
    if (!hook || !safeEqual(p[2]!, hook.token)) throw new HttpError(404, "No such webhook");
    this.limit(`hook:${hook.id}`, 30, 60_000);
    const ch = this.one<ChannelRow>("SELECT * FROM channels WHERE id = ?", hook.channel_id)!;

    if (req.method === "POST" && p.length === 3) {
      const message = this.publish(ch, {
        authorId: hook.id,
        // avatar_url is accepted too, so scripts written for Discord work.
        authorName: body.username ? cleanName(body.username, "Name", 50) : hook.name,
        webhookAvatar: webImage(body.avatarUrl ?? body.avatar_url) ?? hook.avatar_url,
        content: str(body.content ?? "", "Message", 0, MAX_MESSAGE_LENGTH).trim(),
        embeds: parseEmbeds(body.embeds),
        canMentionEveryone: false,
        fileIds: [],
        original: null,
      });
      return json(message);
    }
    if (p[3] === "messages" && p.length === 5) {
      const msg = this.one<MessageRow>(
        "SELECT * FROM messages WHERE id = ? AND channel_id = ? AND author_id = ?",
        Number(p[4]) || 0,
        ch.id,
        hook.id,
      );
      if (!msg) throw new HttpError(404, "That message is gone");
      if (req.method === "PATCH") {
        const content = body.content === undefined ? msg.content : str(body.content, "Message", 0, MAX_MESSAGE_LENGTH).trim();
        this.editMessage(msg, content, body.embeds);
        return this.pushMessage(ch, msg.id);
      }
      if (req.method === "DELETE") {
        this.removeMessage(ch, msg);
        return json({ ok: true });
      }
    }
    throw new HttpError(404, "Not found");
  }

  // ------------------------------------------------------------------ files

  private storageUsed(): number {
    return Number(this.one("SELECT coalesce(sum(size), 0) AS n FROM (SELECT DISTINCT object_key, size FROM files WHERE store = 'e2')")!.n);
  }
  private storageLimit(): number {
    return (Number(this.env.E2_LIMIT_GB) || 9.5) * 1e9;
  }

  /** Called by the worker before it streams an upload. */
  async beginUpload(
    token: string,
    up: UploadRequest,
  ): Promise<{ id: string; key: string } | { error: string; status: number }> {
    const session = await this.findSession(token);
    if (!session) return { status: 401, error: "Please log in again" };
    try {
      this.limit(`upload:${session.user.id}`, 60, 10 * 60_000);
    } catch {
      return { status: 429, error: "That's a lot of uploads. Wait a few minutes and try again." };
    }
    if (up.store === "e2" && this.storageUsed() + up.size > this.storageLimit()) {
      return { status: 507, error: "File storage is full. Ask the owner to clear some old files." };
    }
    const id = newId();
    const key = up.store === "e2" ? `files/${id}` : null;
    this.run(
      `INSERT INTO files (id, uploader_id, name, type, size, width, height, store, object_key, host_tries, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      session.user.id,
      up.name,
      up.type,
      up.size,
      up.width,
      up.height,
      up.store,
      key,
      key && up.moveToHost ? HOST_TRIES : 0,
      Date.now(),
    );
    return { id, key: key ?? "" };
  }

  /** Why images are going to e2 for now, if the image host has turned one away in the last hour. */
  private imageHostProblem(): string | null {
    const at = Number(this.getMeta("image_host_refused_at") ?? 0);
    const recent = Date.now() - at < 60 * 60_000 && this.getMeta("image_host_refused_by") === IMAGE_HOST;
    return recent ? this.getMeta("image_host_refusal") : null;
  }

  /** Moves images that have been posted or put on a profile from e2 to the image host. */
  private async moveImages(): Promise<void> {
    if (this.imageHostProblem()) return;
    await Promise.all(this.all<FileRow>(`${TO_MOVE} GROUP BY object_key LIMIT 4`).map((f) => this.moveImage(f)));
  }

  private async moveImage(f: FileRow): Promise<void> {
    const key = f.object_key!;
    this.run("UPDATE files SET host_tries = host_tries - 1 WHERE object_key = ?", key);
    try {
      const stored = await e2Get(this.env, key);
      if (!stored.ok || !stored.body) throw new Error(`e2 returned ${stored.status}`);
      const hosted = await imageHostPut(this.env, f.name, f.type, stored.body, f.size);
      // Make sure it's really there before letting go of our copy.
      const check = await fetch(hosted.url, { method: "HEAD", signal: AbortSignal.timeout(20_000) });
      if (!check.ok) throw new Error(`the image host returned ${check.status} for a new image`);
      this.run(
        "UPDATE files SET store = 'image_host', url = ?, thumb_url = ?, object_key = NULL, host_tries = 0 WHERE object_key = ?",
        hosted.url, hosted.thumbUrl, key,
      );
      this.run("INSERT OR IGNORE INTO trash VALUES (?)", key);
      await this.emptyTrash();
    } catch (err) {
      console.warn("Couldn't move an image", err);
      // Being turned away or ignored won't change with the next image, so stop asking for a while.
      if (err instanceof ImageHostError && err.refusal) this.imageHostRefused(err.refusal);
      else if (err instanceof Error && err.name === "TimeoutError") this.imageHostRefused("No answer");
    }
  }

  private imageHostRefused(why: string) {
    this.setMeta("image_host_refused_by", IMAGE_HOST);
    this.setMeta("image_host_refusal", why);
    this.setMeta("image_host_refused_at", String(Date.now()));
  }

  async finishUpload(id: string, url: string | null, thumbUrl: string | null): Promise<Attachment> {
    this.run("UPDATE files SET ready = 1, url = ?, thumb_url = ? WHERE id = ?", url, thumbUrl, id);
    await this.scheduleAlarm();
    return toAttachment(this.one<FileRow>("SELECT * FROM files WHERE id = ?", id)!);
  }

  async abortUpload(id: string): Promise<void> {
    this.deleteFiles("id = ? AND ready = 0", id);
  }

  /** Finds the file behind a link. Links work for anyone who has them, except files that haven't been used yet. */
  async findFile(
    id: string,
    ticket: string | null,
  ): Promise<{ key: string; name: string; type: string; size: number; movedTo: string | null } | null> {
    const f = this.one<FileRow>("SELECT * FROM files WHERE id = ? AND ready = 1", id);
    if (!f) return null;
    if (f.scope === "pending" && f.uploader_id !== (await this.checkTicket(ticket ?? ""))) return null;
    return { key: f.object_key ?? "", name: f.name, type: f.type, size: f.size, movedTo: f.url };
  }

  // Tickets change weekly rather than per link, so devices can cache files.
  private async makeTicket(userId: string, week = Math.floor(Date.now() / WEEK)): Promise<string> {
    return `${userId}.${week}.${await hmac(this.ticketSecret, `${userId}.${week}`)}`;
  }

  private async checkTicket(ticket: string): Promise<string | null> {
    const [userId, week] = ticket.split(".");
    if (!userId || !week) return null;
    const age = Math.floor(Date.now() / WEEK) - Number(week);
    if (age !== 0 && age !== 1) return null;
    if (!safeEqual(ticket, await this.makeTicket(userId, Number(week)))) return null;
    return this.one("SELECT 1 AS x FROM users WHERE id = ? AND disabled = 0", userId) ? userId : null;
  }

  /** Forgets matching files and queues their stored objects for deletion. */
  private deleteFiles(where: string, ...args: SqlStorageValue[]) {
    this.run(
      `INSERT OR IGNORE INTO trash SELECT object_key FROM files WHERE store = 'e2' AND object_key IS NOT NULL AND (${where})`,
      ...args,
    );
    this.run(`DELETE FROM files WHERE ${where}`, ...args);
    // Forwarded copies share the stored file, so it stays until the last one goes.
    this.run("DELETE FROM trash WHERE object_key IN (SELECT object_key FROM files WHERE object_key IS NOT NULL)");
    this.ctx.waitUntil(this.emptyTrash());
  }

  private async emptyTrash() {
    if (!hasE2(this.env)) return;
    const keys = this.all<{ object_key: string }>("SELECT object_key FROM trash LIMIT 40");
    await Promise.all(
      keys.map(async ({ object_key }) => {
        try {
          if (await e2Delete(this.env, object_key)) this.run("DELETE FROM trash WHERE object_key = ?", object_key);
        } catch (err) {
          // Stays in the trash and gets retried by the daily clean-up.
          console.warn("e2 delete failed", err);
        }
      }),
    );
  }

  // ------------------------------------------------------------------ admin

  private async adminRoute(c: Ctx): Promise<Response> {
    const { req, p, body, user } = c;
    if (!user.is_app_owner) throw new HttpError(403, "Only the app owner can do that");
    const action = `${req.method} ${p[1] ?? ""}`;

    if (action === "GET storage" || action === "PATCH storage") {
      if (req.method === "PATCH") {
        this.setMeta("cleanup_days", String(optionalInt(body.cleanupDays, 0, 3650) ?? 0));
        this.setMeta("cleanup_min_mb", String(optionalInt(body.cleanupMinMb, 0, 50) ?? 0));
        await this.scheduleAlarm();
      }
      const count = (store: string) => Number(this.one("SELECT count(*) AS n FROM files WHERE store = ?", store)!.n);
      const info: StorageInfo = {
        usedBytes: this.storageUsed(),
        limitBytes: this.storageLimit(),
        fileCount: count("e2"),
        imageHostCount: count("image_host"),
        imageHost: this.env.IMGFLY_API_KEY ? IMAGE_HOST : null,
        imageHostProblem: this.imageHostProblem(),
        cleanupDays: Number(this.getMeta("cleanup_days") ?? 0),
        cleanupMinMb: Number(this.getMeta("cleanup_min_mb") ?? 5),
      };
      return json(info);
    }

    const target = p[1] === "users" ? this.getUser(p[2] ?? "") : null;
    if (action === "POST users" && target && p[3] === "reset") {
      if (target.is_bot) throw new HttpError(400, "Bots don't have passwords");
      return json({ token: await this.createReset(target.id, DAY) });
    }
    if (action === "PATCH users" && target) {
      if (target.id === user.id) throw new HttpError(400, "You can't turn off your own account");
      if (typeof body.disabled !== "boolean") throw new HttpError(400, "Invalid request");
      this.run("UPDATE users SET disabled = ? WHERE id = ?", body.disabled ? 1 : 0, target.id);
      if (body.disabled) {
        this.endAllSessions(target.id);
        // Their bots go quiet too. New tokens can be made if they come back.
        for (const bot of this.all<{ id: string }>("SELECT id FROM users WHERE bot_owner = ?", target.id)) {
          this.endAllSessions(bot.id);
        }
        this.run("DELETE FROM oauth_tokens WHERE user_id = ?1 OR app_id IN (SELECT id FROM apps WHERE owner_id = ?1)", target.id);
        this.run("DELETE FROM oauth_codes WHERE user_id = ?1 OR app_id IN (SELECT id FROM apps WHERE owner_id = ?1)", target.id);
      }
      this.broadcastAll({ t: "user_update", d: toUser(this.getUser(target.id)) });
      return json({ ok: true });
    }
    throw new HttpError(404, "Not found");
  }

  // ------------------------------------------------------------------ calls

  private async iceServers(): Promise<unknown[]> {
    const stun = { urls: ["stun:stun.cloudflare.com:3478"] };
    const { TURN_KEY_ID, TURN_KEY_API_TOKEN, METERED_DOMAIN, METERED_API_KEY } = this.env;
    try {
      if (TURN_KEY_ID && TURN_KEY_API_TOKEN) {
        const res = await fetch(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(TURN_KEY_ID.trim())}/credentials/generate-ice-servers`,
          {
            method: "POST",
            headers: { authorization: `Bearer ${TURN_KEY_API_TOKEN.trim()}`, "content-type": "application/json" },
            body: JSON.stringify({ ttl: 86_400 }),
          },
        );
        if (!res.ok) throw new Error(`Cloudflare TURN replied ${res.status}`);
        const data = (await res.json()) as { iceServers: { urls: string | string[] } | { urls: string | string[] }[] };
        return [data.iceServers].flat().map((s) => ({
          ...s,
          // Browsers block port 53, which only slows connecting down.
          urls: [s.urls].flat().filter((u) => !/:53(\?|$)/.test(u)),
        }));
      }
      if (METERED_DOMAIN && METERED_API_KEY) {
        const host = METERED_DOMAIN.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
        const res = await fetch(`https://${host}/api/v1/turn/credentials?apiKey=${encodeURIComponent(METERED_API_KEY.trim())}`);
        if (!res.ok) throw new Error(`Metered replied ${res.status}`);
        return [stun, ...((await res.json()) as unknown[])];
      }
    } catch (err) {
      // Most calls connect directly, so carry on without a relay.
      console.error("Couldn't get relay credentials", err);
    }
    return [stun];
  }

  // ------------------------------------------------------------------- push

  private async addPush(c: Ctx): Promise<Response> {
    const { kind, data } = c.body;
    let stored: string;
    if (kind === "web") {
      const sub = data as WebSubscription | undefined;
      let endpoint: URL;
      try {
        endpoint = new URL(sub!.endpoint);
      } catch {
        throw new HttpError(400, "Invalid subscription");
      }
      if (endpoint.protocol !== "https:" || typeof sub?.keys?.p256dh !== "string" || typeof sub.keys.auth !== "string") {
        throw new HttpError(400, "Invalid subscription");
      }
      stored = JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
    } else if (kind === "fcm" || kind === "android") {
      stored = str(data, "Device token", 10, 4096);
    } else {
      throw new HttpError(400, "Unknown push type");
    }
    // One registration per device: the same subscription moves to the new session.
    this.run("DELETE FROM push_subs WHERE session_hash = ? OR data = ?", c.sessionHash, stored);
    this.run("INSERT INTO push_subs VALUES (?, ?, ?, ?, ?, ?)", newId(), c.user.id, c.sessionHash, kind, stored, Date.now());
    return json({ ok: true });
  }

  private notify(userIds: string[], payloadFor: (userId: string) => PushPayload) {
    const conns = this.conns();
    const contact = this.getMeta("origin") ?? "https://bro-app.workers.dev";
    for (const userId of new Set(userIds)) {
      const mine = conns.filter(({ conn }) => conn.userId === userId);
      if (mine.some(({ conn }) => conn.active || conn.status === "dnd")) continue;
      const payload = payloadFor(userId);
      for (const sub of this.all<{ id: string; kind: string; data: string }>(
        "SELECT id, kind, data FROM push_subs WHERE user_id = ?",
        userId,
      )) {
        const { env } = this;
        let sending: Promise<boolean> | null = null;
        if (sub.kind === "web" && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
          sending = sendWebPush(env, JSON.parse(sub.data) as WebSubscription, payload, contact);
        } else if (sub.kind !== "web" && env.FIREBASE_SERVICE_ACCOUNT_JSON) {
          sending = sendFcm(env, sub.data, payload, sub.kind === "android");
        }
        if (!sending) continue;
        this.ctx.waitUntil(
          sending.then(
            (alive) => {
              if (!alive) this.run("DELETE FROM push_subs WHERE id = ?", sub.id);
            },
            (err) => console.warn("push failed", err),
          ),
        );
      }
    }
  }

  // ---------------------------------------------------------------- sockets

  private openSocket(req: Request): Response {
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new HttpError(426, "Expected a WebSocket");
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    this.saveConn(pair[1], {
      id: newId(),
      userId: null,
      sessionHash: null,
      status: "online",
      active: false,
      connectedAt: Date.now(),
      voice: null,
    });
    this.ctx.waitUntil(this.scheduleAlarm());
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private conn(ws: WebSocket): Conn | null {
    return ws.deserializeAttachment() as Conn | null;
  }
  private saveConn(ws: WebSocket, conn: Conn) {
    ws.serializeAttachment(conn);
  }
  /** Live, logged-in connections. */
  private conns(): { ws: WebSocket; conn: Conn }[] {
    const out: { ws: WebSocket; conn: Conn }[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const conn = this.conn(ws);
      if (conn?.userId && !conn.closed) out.push({ ws, conn });
    }
    return out;
  }

  private send(ws: WebSocket, event: ServerEvent) {
    try {
      ws.send(JSON.stringify(event));
    } catch {
      // Already closing; the close handler tidies up.
    }
  }
  private broadcast(userIds: Iterable<string>, event: ServerEvent) {
    const wanted = new Set(userIds);
    const text = JSON.stringify(event);
    for (const { ws, conn } of this.conns()) {
      if (!wanted.has(conn.userId!)) continue;
      const seen = conn.bot ? this.eventFor(conn.userId!, event) : event;
      if (!seen) continue;
      try {
        ws.send(seen === event ? text : JSON.stringify(seen));
      } catch {
        // As above.
      }
    }
  }
  private broadcastAll(event: ServerEvent) {
    this.broadcast(this.conns().map(({ conn }) => conn.userId!), event);
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const conn = this.conn(ws);
    if (!conn || conn.closed || typeof raw !== "string" || raw.length > 256 * 1024) return;
    let msg: ClientOp;
    try {
      msg = JSON.parse(raw) as ClientOp;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.op === "identify") return this.identify(ws, conn, msg);
    if (!conn.userId) return;

    switch (msg.op) {
      case "status":
        if (!STATUSES.includes(msg.status)) return;
        conn.status = msg.status;
        this.saveConn(ws, conn);
        this.pushPresence(conn.userId);
        return;
      case "active":
        conn.active = !!msg.active;
        this.saveConn(ws, conn);
        return;
      case "typing": {
        const ch = this.tryChannel(msg.channelId, conn.userId);
        if (!ch) return;
        this.broadcast(
          this.audience(ch).filter((id) => id !== conn.userId),
          { t: "typing", d: { channelId: ch.id, userId: conn.userId } },
        );
        return;
      }
      case "voice_join":
        return this.joinVoice(ws, conn, msg);
      case "voice_update":
        if (!conn.voice) return;
        conn.voice = {
          channelId: conn.voice.channelId,
          muted: !!msg.muted,
          deafened: !!msg.deafened,
          camera: !!msg.camera,
          screen: !!msg.screen,
        };
        this.saveConn(ws, conn);
        this.pushVoice(conn);
        return;
      case "voice_leave":
        this.leaveVoice(ws, conn);
        return;
      case "signal": {
        // Only people in the same call can reach each other.
        const target = this.conns().find(({ conn: other }) => other.id === msg.to);
        if (!conn.voice || target?.conn.voice?.channelId !== conn.voice.channelId) return;
        const data = { ...msg.data };
        if (data.description?.sdp && !data.streams) data.streams = guessStreams(String(data.description.sdp));
        this.send(target.ws, { t: "signal", d: { from: conn.id, data } });
        return;
      }
    }
  }

  private tryChannel(id: string, userId: string): ChannelRow | null {
    try {
      return this.channelFor(String(id), userId);
    } catch {
      return null;
    }
  }

  private async identify(ws: WebSocket, conn: Conn, msg: Extract<ClientOp, { op: "identify" }>) {
    if (conn.userId) return;
    const session = await this.findSession(String(msg.token));
    if (!session) {
      this.send(ws, { t: "auth_failed" });
      return this.closeSocket(ws, 4001, "Please log in again");
    }
    const { user, hash } = session;
    const ticket = await this.makeTicket(user.id);
    conn.userId = user.id;
    conn.sessionHash = hash;
    conn.active = !!msg.active;
    conn.bro = msg.bro === true;
    conn.bot = !!user.is_bot;
    if (msg.status && STATUSES.includes(msg.status)) conn.status = msg.status;
    this.saveConn(ws, conn);

    const servers = this.all<{ server_id: string }>(
      "SELECT server_id FROM members WHERE user_id = ? ORDER BY joined_at",
      user.id,
    ).map((r) => this.serverFor(user, r.server_id)!);
    const dmRows = this.all<ChannelRow>(
      `SELECT c.* FROM channels c JOIN dm_members d ON d.channel_id = c.id WHERE d.user_id = ?
       ORDER BY c.last_message_id DESC`,
      user.id,
    );
    const serverRows = this.all<ChannelRow>(
      "SELECT c.* FROM channels c JOIN members m ON m.server_id = c.server_id WHERE m.user_id = ? AND c.type <> 'dm'",
      user.id,
    );
    const visible = new Set([...dmRows, ...serverRows].map((ch) => ch.id));
    const conns = this.conns();
    const presence: Record<string, PresenceStatus> = {};
    for (const id of user.is_bot && !this.intents(user.id).presence ? [] : new Set(conns.map(({ conn: x }) => x.userId!))) {
      const status = this.presenceOf(id);
      if (status !== "offline") presence[id] = status === "bro" && !conn.bro ? "online" : status;
    }

    this.send(ws, {
      t: "ready",
      d: {
        connId: conn.id,
        me: toUser(user),
        users: this.usersFor(user),
        servers,
        dms: dmRows.map((ch) => this.toChannel(ch)),
        friends: this.friendsOf(user.id),
        emojis: this.allEmojis(),
        reads: [...dmRows, ...serverRows].map((ch) => this.readState(user.id, ch)),
        presence,
        voice: conns.filter(({ conn: x }) => x.voice && visible.has(x.voice.channelId)).map(({ conn: x }) => toVoice(x)),
        fileTicket: ticket,
        gifs: this.gifsOf(user.id),
        klipyKey: (!user.is_bot && this.env.KLIPY_API_KEY?.trim()) || null,
        email: user.email,
        emailEnabled: hasEmail(this.env),
        vapidPublicKey: (this.env.VAPID_PRIVATE_KEY && this.env.VAPID_PUBLIC_KEY?.trim()) || null,
      },
    });
    this.pushPresence(user.id);
  }

  /** One status for all of someone's devices. The ones people pick on purpose come first. */
  private presenceOf(userId: string): PresenceStatus | "offline" {
    const statuses = this.conns()
      .filter(({ conn }) => conn.userId === userId)
      .map(({ conn }) => conn.status);
    if (!statuses.length) return "offline";
    if (statuses.includes("dnd")) return "dnd";
    if (statuses.includes("bro")) return "bro";
    return statuses.includes("online") ? "online" : "idle";
  }

  private pushPresence(userId: string) {
    const status = this.presenceOf(userId);
    for (const { ws, conn } of this.conns()) {
      if (conn.bot && !this.intents(conn.userId!).presence) continue;
      this.send(ws, { t: "presence", d: { userId, status: status === "bro" && !conn.bro ? "online" : status } });
    }
  }

  private joinVoice(ws: WebSocket, conn: Conn, msg: Extract<ClientOp, { op: "voice_join" }>) {
    const ch = this.tryChannel(msg.channelId, conn.userId!);
    if (!ch || ch.type === "text") return;
    if (conn.voice) this.leaveVoice(ws, conn, undefined, ch.id);
    // One call per person: joining here hangs up on your other devices. Bots can be in several, one for each connection.
    const isBot = !!this.getUser(conn.userId!).is_bot;
    for (const other of this.conns()) {
      if (other.conn.userId === conn.userId && other.conn.voice && (!isBot || other.conn.voice.channelId === ch.id)) {
        this.leaveVoice(other.ws, other.conn, "You joined from another device", ch.id);
      }
    }
    const alone = !this.conns().some(({ conn: x }) => x.voice?.channelId === ch.id);
    conn.voice = { channelId: ch.id, muted: !!msg.muted, deafened: !!msg.deafened, camera: false, screen: false };
    this.saveConn(ws, conn);
    this.pushVoice(conn);

    if (ch.type === "dm" && alone) {
      // There's still one if they only switched devices, or everyone is coming back after losing connection.
      if (ch.call_message === null) {
        this.run("UPDATE channels SET call_message = ? WHERE id = ?", this.announce(ch, conn.userId!, "call", "started a call"), ch.id);
      }
      const others = this.audience(ch).filter((id) => id !== conn.userId);
      this.broadcast(others, { t: "call_ring", d: { channelId: ch.id, fromUserId: conn.userId! } });
      const caller = this.getUser(conn.userId!);
      this.notify(others, (to) => ({
        title: this.nickname(to, caller.id) ?? caller.display_name,
        body: "Is calling you",
        channelId: ch.id,
        tag: `call-${ch.id}`,
        call: true,
      }));
    }
  }

  private pushVoice(conn: Conn) {
    const ch = this.one<ChannelRow>("SELECT * FROM channels WHERE id = ?", conn.voice!.channelId);
    if (ch) this.broadcast(this.audience(ch), { t: "voice_state", d: toVoice(conn) });
  }

  /** `next` is the channel they're about to join, if any. Going back into the same one doesn't end its call. */
  private leaveVoice(ws: WebSocket, conn: Conn, kickReason?: string, next?: string) {
    if (!conn.voice) return;
    const { channelId } = conn.voice;
    conn.voice = null;
    this.saveConn(ws, conn);
    if (kickReason) this.send(ws, { t: "voice_kicked", d: { reason: kickReason } });
    const ch = this.one<ChannelRow>("SELECT * FROM channels WHERE id = ?", channelId);
    if (ch) {
      this.broadcast(this.audience(ch), { t: "voice_leave", d: { connId: conn.id, userId: conn.userId!, channelId } });
      if (channelId !== next) this.endCall(ch);
    }
  }

  /** Once everyone has left, changes the notice about a call to say how long it lasted. */
  private endCall(ch: ChannelRow) {
    if (ch.call_message === null || this.conns().some(({ conn }) => conn.voice?.channelId === ch.id)) return;
    this.run("UPDATE channels SET call_message = NULL WHERE id = ?", ch.id);
    const notice = this.one<MessageRow>("SELECT * FROM messages WHERE id = ?", ch.call_message);
    if (!notice) return;
    this.run("UPDATE messages SET content = ? WHERE id = ?", `started a call that lasted ${lasted(Date.now() - notice.created_at)}`, notice.id);
    this.pushMessage(ch, notice.id);
  }

  private closeSocket(ws: WebSocket, code: number, reason: string) {
    this.dropConn(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  /** Removes a connection from calls and presence. Safe to call twice. */
  private dropConn(ws: WebSocket) {
    const conn = this.conn(ws);
    if (!conn || conn.closed) return;
    this.leaveVoice(ws, conn);
    conn.closed = true;
    this.saveConn(ws, conn);
    if (conn.userId) this.pushPresence(conn.userId);
  }

  override webSocketClose(ws: WebSocket): void {
    this.dropConn(ws);
  }
  override webSocketError(ws: WebSocket): void {
    this.dropConn(ws);
  }

  // ------------------------------------------------------------ maintenance

  private async scheduleAlarm() {
    const daily = Number(this.getMeta("next_daily") ?? 0) || Date.now() + DAY;
    this.setMeta("next_daily", String(daily));
    let next = this.ctx.getWebSockets().length ? Math.min(daily, Date.now() + SWEEP_MS) : daily;
    if (this.env.IMGFLY_API_KEY && this.one(`${TO_MOVE} LIMIT 1`)) {
      const paused = this.imageHostProblem() ? Number(this.getMeta("image_host_refused_at")) + 60 * 60_000 : 0;
      next = Math.min(next, Math.max(paused, Date.now() + MOVE_DELAY_MS));
    }
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    // Phones that lose signal don't say goodbye, so clear out silent sockets.
    for (const ws of this.ctx.getWebSockets()) {
      const lastPing = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      const seen = Math.max(lastPing, this.conn(ws)?.connectedAt ?? 0);
      if (now - seen > STALE_MS) this.closeSocket(ws, 4000, "Timed out");
    }
    // An update to the backend drops everyone without a goodbye, so calls nobody came back to end here.
    for (const ch of this.all<ChannelRow>("SELECT * FROM channels WHERE call_message IS NOT NULL")) this.endCall(ch);
    if (now >= Number(this.getMeta("next_daily") ?? 0)) {
      this.setMeta("next_daily", String(now + DAY));
      this.dailyCleanup(now);
    }
    if (this.env.IMGFLY_API_KEY) await this.moveImages();
    await this.scheduleAlarm();
  }

  private dailyCleanup(now: number) {
    this.deleteFiles("scope = 'pending' AND created_at < ?", now - DAY);
    const days = Number(this.getMeta("cleanup_days") ?? 0);
    if (days > 0) {
      const minBytes = Number(this.getMeta("cleanup_min_mb") ?? 5) * 1024 * 1024;
      this.deleteFiles(
        "store = 'e2' AND scope = 'message' AND created_at < ? AND size >= ?",
        now - days * DAY,
        minBytes,
      );
    }
    this.run("DELETE FROM resets WHERE expires_at < ?", now);
    this.run("DELETE FROM email_checks WHERE expires_at < ?", now);
    this.run("DELETE FROM invites WHERE expires_at < ?", now);
    this.run("DELETE FROM oauth_codes WHERE expires_at < ?", now);
    this.run("DELETE FROM oauth_tokens WHERE refresh_expires_at < ?", now);
    this.run("DELETE FROM interactions WHERE created_at < ?", now - DAY);
  }
}

// ------------------------------------------------------------------- helpers

const RANK: Record<Role, number> = { member: 0, admin: 1, owner: 2 };

/** The parts of the API a bot token can use. */
const BOT_ROUTES = new Set(["me", "commands", "users", "servers", "channels", "dms", "search", "ice", "webhooks", "invites"]);

const NO_CONTENT = "Turn on Message content for this bot in the Developer Panel first";

const encodeList = (list: unknown[]) => (list.length ? JSON.stringify(list) : null);

const inviteUsable = (i: Invite) =>
  (i.expiresAt === null || i.expiresAt > Date.now()) && (i.maxUses === null || i.uses < i.maxUses);

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new HttpError(400, "Invalid request");
  }
}

function str(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== "string") throw new HttpError(400, `${label} is missing`);
  if (value.length < min) {
    throw new HttpError(400, min === 1 ? `${label} is missing` : `${label} needs at least ${min} characters`);
  }
  if (value.length > max) throw new HttpError(400, `${label} can be up to ${max} characters`);
  return value;
}

function validUsername(value: unknown): string {
  const username = str(value, "Username", 2, 24).toLowerCase().trim();
  if (!/^[a-z0-9_]{2,24}$/.test(username) || username === "everyone") {
    throw new HttpError(400, "Usernames are 2 to 24 letters, numbers or underscores");
  }
  return username;
}

function cleanName(value: unknown, label: string, max: number): string {
  const name = str(value, label, 1, max * 2)
    .replace(/\s+/g, " ")
    .trim();
  return str(name, label, 1, max);
}

function channelName(value: unknown, type: string): string {
  const name = cleanName(value, "Channel name", 40);
  if (type !== "text") return name;
  const slug = name
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_-]/gu, "");
  return str(slug, "Channel name", 1, 40);
}

function optionalInt(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, "Invalid number");
  }
  return value;
}

/** Mentions inside code don't count. */
/** A message that's nothing but a link to a picture. */
/** The apps look these up themselves. */
const KLIPY_PAGE = /^https?:\/\/(www\.)?klipy\.com\/(gifs|stickers)\//i;
const IMAGE_LINK = /^https?:\/\/([^\s<>()\]]+\.(png|jpe?g|gif|webp|avif|bmp)|(www\.)?klipy\.com\/(gifs|stickers)\/[\w-]+)([?#]\S*)?$/i;
const stripCode = (s: string) => s.replace(/```[\s\S]*?```|`[^`\n]*`/g, " ");

function toUser(u: UserRow): User {
  const commands = u.commands ? (JSON.parse(u.commands) as BotCommand[]) : [];
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    avatarUrl: u.avatar_url,
    bannerUrl: u.banner_url,
    pronouns: u.pronouns,
    bio: u.bio,
    statusText: u.status_text,
    isAppOwner: !!u.is_app_owner,
    disabled: !!u.disabled,
    isBot: !!u.is_bot,
    botOwnerId: u.bot_owner,
    // Apart, because older phone apps would suggest every one as a slash command.
    commands: commands.filter((c) => !c.type),
    ...(u.is_bot && { botPublic: !!u.bot_public, menuCommands: commands.filter((c) => c.type) }),
  };
}

/** A copied file link can carry the ticket of whoever copied it, which nobody else should get. */
/** What each stream carries when a bot hasn't said. Sound is its voice, and a picture without any is its camera. */
function guessStreams(sdp: string): Record<string, "mic" | "camera"> | undefined {
  const streams: Record<string, "mic" | "camera"> = {};
  for (const part of sdp.split(/^m=/m).slice(1)) {
    const id = /^a=(?:ssrc:\d+ )?msid:([^\s]+)/m.exec(part)?.[1];
    if (!id || id === "-") continue;
    if (part.startsWith("audio")) streams[id] = "mic";
    else if (part.startsWith("video")) streams[id] ??= "camera";
  }
  return Object.keys(streams).length ? streams : undefined;
}

function dropTickets(text: string): string {
  return text.replace(/(\/api\/files\/[\w-]+\/[^\s?<>()]*)\?t=[^\s<>()]*/g, "$1");
}

function toAttachment(f: FileRow): Attachment {
  return {
    id: f.id,
    name: f.name,
    type: f.type,
    size: f.size,
    width: f.width,
    height: f.height,
    url: f.url ?? `/api/files/${f.id}/${encodeURIComponent(f.name)}`,
    thumbUrl: f.thumb_url,
  };
}

function toWebhook(w: WebhookRow): Webhook {
  return {
    id: w.id,
    channelId: w.channel_id,
    serverId: w.server_id,
    name: w.name,
    avatarUrl: w.avatar_url,
    creatorId: w.creator_id,
    path: `/api/webhooks/${w.id}/${w.token}`,
  };
}

function toVoice(conn: Conn): VoiceState {
  return { connId: conn.id, userId: conn.userId!, ...conn.voice! };
}
