import { DurableObject } from "cloudflare:workers";
import {
  MAX_ATTACHMENTS,
  MAX_EMOJI_BYTES,
  MAX_EMOJIS_PER_SERVER,
  MAX_BOTS_PER_USER,
  MAX_MESSAGE_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_FAVORITE_GIFS,
  MAX_WEBHOOKS_PER_CHANNEL,
  MESSAGE_PAGE,
  type Attachment,
  type BotCommand,
  type Channel,
  STATUSES,
  type CustomEmoji,
  type FavoriteGif,
  type ClientOp,
  type Embed,
  type Friend,
  type Invite,
  type InviteInfo,
  type Message,
  type PresenceStatus,
  type Reaction,
  type ReadState,
  type Role,
  type Server,
  type ServerEvent,
  type StorageInfo,
  type User,
  type VoiceState,
  type Webhook,
} from "../../shared/protocol";
import { withEmoji } from "./emoji";
import { parseCommands, parseEmbeds, webImage, webLink } from "./embeds";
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
      }
      return await this.route(req, url, body);
    } catch (err) {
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

    // Everything else needs a session
    const session = await this.sessionOf(req);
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
      case "GET me":
        return json(toUser(c.user));
      case "PUT commands":
        return this.setCommands(c);
      case "GET users":
        return json(this.all<UserRow>("SELECT * FROM users ORDER BY created_at").map(toUser));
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
    const username = str(body.username, "Username", 2, 24).toLowerCase().trim();
    if (!/^[a-z0-9_]{2,24}$/.test(username) || username === "everyone") {
      throw new HttpError(400, "Usernames are 2 to 24 letters, numbers or underscores");
    }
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
          this.loadServer(r.server_id),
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
        return json(this.loadServer(id));
      case "POST bots": {
        this.needRole(id, user.id, "admin");
        const bot = this.ownBot(user.id, str(body.botId, "Bot", 1, 50));
        this.addMember(id, bot.id, "member");
        return json({ ok: true });
      }
      case "POST emojis": {
        this.needRole(id, user.id, "admin");
        const name = str(body.name, "Name", 1, 40).trim().replace(/^:|:$/g, "").toLowerCase();
        if (!/^[a-z0-9_]{2,32}$/.test(name)) throw new HttpError(400, "Names are 2 to 32 letters, numbers or underscores");
        if (this.one("SELECT 1 AS x FROM emojis WHERE server_id = ? AND name = ?", id, name)) {
          throw new HttpError(409, `This server already has :${name}:`);
        }
        if (Number(this.one("SELECT count(*) AS n FROM emojis WHERE server_id = ?", id)!.n) >= MAX_EMOJIS_PER_SERVER) {
          throw new HttpError(400, `A server can have up to ${MAX_EMOJIS_PER_SERVER} emoji`);
        }
        const file = this.claimProfileImage(body.fileId ?? "", user.id, null, MAX_EMOJI_BYTES)!;
        const emoji = { id: newId(), name, url: file.url };
        this.run("INSERT INTO emojis VALUES (?, ?, ?, ?, ?, ?)", emoji.id, id, name, file.url, file.id, Date.now());
        this.pushServer(id);
        this.broadcastAll({ t: "emojis", d: this.allEmojis() });
        return json(emoji);
      }
      case "DELETE emojis": {
        this.needRole(id, user.id, "admin");
        const gone = this.one<{ file_id: string }>("DELETE FROM emojis WHERE id = ? AND server_id = ? RETURNING file_id", p[3] ?? "", id);
        if (!gone) throw new HttpError(404, "That emoji is gone");
        this.deleteFiles("id = ?", gone.file_id);
        this.pushServer(id);
        this.broadcastAll({ t: "emojis", d: this.allEmojis() });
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

  private memberIds(serverId: string): string[] {
    return this.all<{ user_id: string }>("SELECT user_id FROM members WHERE server_id = ?", serverId).map((m) => m.user_id);
  }

  private removeMember(serverId: string, userId: string) {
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

  private async channelRoute(c: Ctx): Promise<Response> {
    const { req, p, body, user } = c;
    const ch = this.channelFor(p[1] ?? "", user.id);
    const action = `${req.method} ${p[2] ?? ""}`;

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
      case "GET messages":
        return json(this.listMessages(c, ch));
      case "GET pins":
        return json(
          this.toMessages(
            this.all<MessageRow>("SELECT * FROM messages WHERE channel_id = ? AND pinned = 1 ORDER BY id DESC LIMIT 50", ch.id),
          ),
        );
      case "POST messages":
        return this.postMessage(c, ch);
      case "POST read": {
        const last = Math.min(Number(body.messageId) || 0, ch.last_message_id);
        this.markRead(user.id, ch, last);
        return json({ ok: true });
      }
    }

    // Everything left acts on a single message.
    if (p[2] !== "messages") throw new HttpError(404, "Not found");
    const msg = this.one<MessageRow>("SELECT * FROM messages WHERE id = ? AND channel_id = ?", Number(p[3]) || 0, ch.id);
    if (!msg) throw new HttpError(404, "That message is gone");
    if (req.method === "GET" && !p[4]) return json(this.loadMessage(msg.id));
    const isAuthor = msg.author_id === user.id;

    switch (`${req.method} ${p[4] ?? ""}`) {
      case "PATCH ": {
        if (!isAuthor || msg.system) throw new HttpError(403, "You can only edit your own messages");
        if (msg.forward_name !== null) throw new HttpError(403, "Forwarded messages can't be edited");
        const content = this.tidy(str(body.content, "Message", 0, MAX_MESSAGE_LENGTH));
        this.editMessage(msg, content, user.is_bot ? body.embeds : undefined);
        return this.pushMessage(ch, msg.id);
      }
      case "DELETE ":
        if (!isAuthor && !this.isModerator(ch, user.id)) {
          throw new HttpError(403, "You can only delete your own messages");
        }
        this.destroyMessage(msg.id);
        this.broadcast(this.audience(ch), { t: "message_delete", d: { id: msg.id, channelId: ch.id } });
        return json({ ok: true });
      case "PUT pin":
      case "DELETE pin":
        if (ch.server_id && !this.isModerator(ch, user.id)) throw new HttpError(403, "Only admins can pin messages");
        if (msg.system) throw new HttpError(400, "That message can't be pinned");
        this.run("UPDATE messages SET pinned = ? WHERE id = ?", req.method === "PUT" ? 1 : 0, msg.id);
        if (req.method === "PUT" && !msg.pinned) this.announce(ch, user.id, "pin", "pinned a message", msg.id);
        return this.pushMessage(ch, msg.id);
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
        return this.pushMessage(ch, msg.id);
      }
      case "DELETE reactions":
        this.run("DELETE FROM reactions WHERE message_id = ? AND emoji = ? AND user_id = ?", msg.id, p[5] ?? "", user.id);
        return this.pushMessage(ch, msg.id);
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
    const before = (id: number, n: number) =>
      this.all<MessageRow>("SELECT * FROM messages WHERE channel_id = ? AND id < ? ORDER BY id DESC LIMIT ?", ch.id, id, n + 1);
    const after = (id: number, n: number) =>
      this.all<MessageRow>("SELECT * FROM messages WHERE channel_id = ? AND id > ? ORDER BY id LIMIT ?", ch.id, id, n + 1);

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

  private editMessage(msg: MessageRow, content: string, embeds?: unknown) {
    const nextEmbeds = embeds === undefined ? msg.embeds : encodeEmbeds(parseEmbeds(embeds));
    const hasFiles = !!this.one("SELECT 1 AS x FROM files WHERE message_id = ?", msg.id);
    if (!content && !hasFiles && !nextEmbeds) throw new HttpError(400, "A message can't be empty");
    this.run(
      "UPDATE messages SET content = ?, embeds = ?, edited_at = ? WHERE id = ?",
      content,
      nextEmbeds,
      Date.now(),
      msg.id,
    );
    this.run("DELETE FROM messages_fts WHERE rowid = ?", msg.id);
    if (content) this.run("INSERT INTO messages_fts (rowid, content) VALUES (?, ?)", msg.id, content);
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

  private pushMessage(ch: ChannelRow, id: number): Response {
    const message = this.loadMessage(id);
    this.broadcast(this.audience(ch), { t: "message_update", d: message });
    return json(message);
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
      ? this.one<MessageRow>("SELECT * FROM messages WHERE id = ? AND channel_id = ?", replyId, ch.id)
      : null;
    if (replyId && !original) throw new HttpError(400, "The message you're replying to is gone");

    const message = this.publish(ch, {
      authorId: user.id,
      authorName: user.display_name,
      content: this.tidy(str(body.content ?? "", "Message", 0, MAX_MESSAGE_LENGTH)),
      embeds: user.is_bot ? parseEmbeds(body.embeds) : [],
      canMentionEveryone: !ch.server_id || this.isModerator(ch, user.id),
      fileIds,
      original,
      webhookAvatar: undefined,
      nonce: typeof body.nonce === "string" ? body.nonce.slice(0, 64) : undefined,
    });
    this.setRead(user.id, ch.id, message.id);
    return json(message);
  }

  /** Sends a copy of any message you can read to somewhere else you can write. */
  private forwardMessage({ user, body }: Ctx, ch: ChannelRow): Response {
    const from = (body.forward ?? {}) as { channelId?: unknown; messageId?: unknown };
    const source = this.channelFor(str(from.channelId, "Channel", 1, 50), user.id);
    const msg = this.one<MessageRow>("SELECT * FROM messages WHERE id = ? AND channel_id = ?", Number(from.messageId) || 0, source.id);
    if (!msg) throw new HttpError(404, "That message is gone");
    if (msg.system) throw new HttpError(400, "That message can't be forwarded");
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
    },
  ): Message {
    if (!m.content && !m.fileIds.length && !m.embeds.length) throw new HttpError(400, "A message can't be empty");
    const audience = this.audience(ch);
    // Names in a forwarded message were meant for somewhere else, so they don't notify anyone.
    const text = m.forwarded ? "" : stripCode(m.content);
    const everyone = m.canMentionEveryone && /(^|[^\w@])@everyone\b/.test(text);
    const mentioned = new Set<string>();
    if (everyone) for (const id of audience) mentioned.add(id);
    for (const [, , name] of text.matchAll(/(^|[^\w@])@([a-z0-9_]{2,24})\b/gi)) {
      const id = this.one<{ id: string }>("SELECT id FROM users WHERE username = ?", name!.toLowerCase())?.id;
      if (id && audience.includes(id)) mentioned.add(id);
    }
    if (m.original && audience.includes(m.original.author_id)) mentioned.add(m.original.author_id);
    mentioned.delete(m.authorId);

    const isWebhook = m.webhookAvatar !== undefined;
    const id = Number(
      this.one(
        `INSERT INTO messages (channel_id, author_id, content, reply_to, mentions_everyone, embeds,
                               webhook_name, webhook_avatar, forward_author, forward_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        ch.id,
        m.authorId,
        m.content,
        m.original?.id ?? null,
        everyone ? 1 : 0,
        encodeEmbeds(m.embeds),
        isWebhook ? m.authorName : null,
        m.webhookAvatar ?? null,
        m.forwarded?.authorId ?? null,
        m.forwarded?.name ?? null,
        Date.now(),
      )!.id,
    );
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
              "SELECT count(*) AS n FROM (SELECT 1 FROM messages WHERE channel_id = ? AND id > ? AND author_id <> ? LIMIT 100)",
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

  // --------------------------------------------------------- bots, webhooks

  private ownBot(userId: string, botId: string): UserRow {
    const bot = this.one<UserRow>("SELECT * FROM users WHERE id = ? AND is_bot = 1 AND bot_owner = ? AND disabled = 0", botId, userId);
    if (!bot) throw new HttpError(404, "No such bot, or it isn't yours");
    return bot;
  }

  private async botRoute(c: Ctx): Promise<Response> {
    const { req, p, body, user } = c;
    if (p.length === 1) {
      if (req.method === "GET") {
        return json(
          this.all<UserRow>("SELECT * FROM users WHERE bot_owner = ? AND disabled = 0 ORDER BY created_at", user.id).map(toUser),
        );
      }
      if (req.method === "POST") {
        const owned = Number(this.one("SELECT count(*) AS n FROM users WHERE bot_owner = ? AND disabled = 0", user.id)!.n);
        if (owned >= MAX_BOTS_PER_USER) throw new HttpError(400, `You can have up to ${MAX_BOTS_PER_USER} bots`);
        const username = str(body.username, "Username", 2, 24).toLowerCase().trim();
        if (!/^[a-z0-9_]{2,24}$/.test(username) || username === "everyone") {
          throw new HttpError(400, "Usernames are 2 to 24 letters, numbers or underscores");
        }
        if (this.one("SELECT 1 AS x FROM users WHERE username = ?", username)) {
          throw new HttpError(409, "That username is taken");
        }
        const id = newId();
        // An empty hash never matches, so nobody can log in as a bot.
        this.run(
          `INSERT INTO users (id, username, display_name, pw_hash, pw_salt, is_bot, bot_owner, created_at)
           VALUES (?, ?, ?, '', '', 1, ?, ?)`,
          id,
          username,
          body.displayName ? cleanName(body.displayName, "Display name", 32) : username,
          user.id,
          Date.now(),
        );
        const token = await this.createSession(id);
        const bot = toUser(this.getUser(id));
        this.broadcastAll({ t: "user_update", d: bot });
        return json({ bot, token });
      }
    }

    const bot = this.ownBot(user.id, p[1] ?? "");
    if (req.method === "POST" && p[2] === "token") {
      this.endAllSessions(bot.id);
      return json({ token: await this.createSession(bot.id) });
    }
    if (req.method === "PATCH") return this.updateUser(c, bot, user.id);
    if (req.method === "DELETE") {
      this.endAllSessions(bot.id);
      for (const s of this.all<{ server_id: string }>("SELECT server_id FROM members WHERE user_id = ?", bot.id)) {
        this.removeMember(s.server_id, bot.id);
      }
      // The row stays so old messages keep an author, but the name is freed.
      this.run("UPDATE users SET disabled = 1, username = ?, commands = NULL WHERE id = ?", `deleted-${bot.id}`, bot.id);
      this.broadcastAll({ t: "user_update", d: toUser(this.getUser(bot.id)) });
      return json({ ok: true });
    }
    throw new HttpError(404, "Not found");
  }

  private setCommands(c: Ctx): Response {
    if (!c.user.is_bot) throw new HttpError(403, "Only bots can register commands");
    const commands = parseCommands(c.body.commands);
    this.run("UPDATE users SET commands = ? WHERE id = ?", JSON.stringify(commands), c.user.id);
    this.broadcastAll({ t: "user_update", d: toUser(this.getUser(c.user.id)) });
    return json(commands);
  }

  private createWebhook(c: Ctx, ch: ChannelRow): Response {
    if (!ch.server_id || ch.type !== "text") throw new HttpError(400, "Webhooks only work in text channels");
    this.needRole(ch.server_id, c.user.id, "admin");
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
      c.user.id,
      cleanName(c.body.name, "Webhook name", 50),
      webImage(c.body.avatarUrl),
      randomToken(24),
      Date.now(),
    );
    return json(toWebhook(this.one<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", id)!));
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
        this.destroyMessage(msg.id);
        this.broadcast(this.audience(ch), { t: "message_delete", d: { id: msg.id, channelId: ch.id } });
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
      try {
        ws.send(text);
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
    if (msg.status && STATUSES.includes(msg.status)) conn.status = msg.status;
    this.saveConn(ws, conn);

    const servers = this.all<{ server_id: string }>(
      "SELECT server_id FROM members WHERE user_id = ? ORDER BY joined_at",
      user.id,
    ).map((r) => this.loadServer(r.server_id)!);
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
    for (const id of new Set(conns.map(({ conn: x }) => x.userId!))) {
      const status = this.presenceOf(id);
      if (status !== "offline") presence[id] = status === "bro" && !conn.bro ? "online" : status;
    }

    this.send(ws, {
      t: "ready",
      d: {
        connId: conn.id,
        me: toUser(user),
        users: this.all<UserRow>("SELECT * FROM users ORDER BY created_at").map(toUser),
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
  }
}

// ------------------------------------------------------------------- helpers

const RANK: Record<Role, number> = { member: 0, admin: 1, owner: 2 };

/** The parts of the API a bot token can use. */
const BOT_ROUTES = new Set(["me", "commands", "users", "servers", "channels", "dms", "search", "ice", "webhooks", "invites"]);

const encodeEmbeds = (embeds: Embed[]) => (embeds.length ? JSON.stringify(embeds) : null);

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
    commands: u.commands ? (JSON.parse(u.commands) as BotCommand[]) : [],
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
