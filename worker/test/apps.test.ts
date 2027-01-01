import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Application, Channel, Interaction, Message, ReadyPayload, Server, ServerEvent } from "../../shared/protocol";
import { parseCommands, parseComponents, parseRedirects, readOptions } from "../src/apps";
import { MIGRATIONS } from "../src/schema";

const BASE = "http://127.0.0.1:8779";

async function call<T = any>(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${BASE}/api/${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as T };
}
/** The token endpoint takes forms, as OAuth2 says. */
async function form(path: string, fields: Record<string, string>, basic?: string) {
  const res = await fetch(`${BASE}/api/oauth2/${path}`, {
    method: "POST",
    headers: basic ? { authorization: `Basic ${btoa(basic)}` } : {},
    body: new URLSearchParams(fields),
  });
  return { status: res.status, data: (await res.json()) as any };
}

class Client {
  events: ServerEvent[] = [];
  ready!: ReadyPayload;
  onEvent: (e: ServerEvent) => void = () => {};
  private ws!: WebSocket;
  constructor(private token: string) {}
  async open() {
    this.ws = new WebSocket(`${BASE.replace("http", "ws")}/api/ws`);
    this.ws.onmessage = (e) => {
      const event = JSON.parse(e.data as string) as ServerEvent;
      this.events.push(event);
      this.onEvent(event);
    };
    await new Promise((ok, no) => ((this.ws.onopen = ok), (this.ws.onerror = no)));
    this.ws.send(JSON.stringify({ op: "identify", token: this.token, active: true }));
    this.ready = (await this.next("ready")).d;
    return this;
  }
  async next<T extends ServerEvent["t"]>(t: T, match: (e: Extract<ServerEvent, { t: T }>) => boolean = () => true): Promise<Extract<ServerEvent, { t: T }>> {
    for (let i = 0; i < 160; i++) {
      const at = this.events.findIndex((e) => e.t === t && match(e as Extract<ServerEvent, { t: T }>));
      if (at >= 0) return this.events.splice(at, 1)[0] as Extract<ServerEvent, { t: T }>;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`Never got ${t}. Saw: ${this.events.map((e) => e.t).join(", ")}`);
  }
  close() {
    this.ws.close();
  }
}

let owner: string;
let sam: string;
let ownerId: string;
let samId: string;
let samWs: Client;
let server: Server;
let general: Channel;

const say = (token: string, content: string, extra: object = {}) => call<Message>("POST", `channels/${general.id}/messages`, { content, ...extra }, token);
const newApp = async (name: string, token = owner) => (await call<Application>("POST", "apps", { name }, token)).data;
const change = (app: Application, body: object, token = owner) => call<Application>("PATCH", `apps/${app.id}`, body, token);
const install = (app: Application, token = owner, extra: object = {}) => call("POST", "oauth2/authorize", { client_id: app.id, scope: "bot", serverId: server.id, ...extra }, token);

beforeAll(async () => {
  owner = (await call("POST", "auth/setup", { code: "let-me-in", username: "olive", password: "correct horse", displayName: "Olive" })).data.token;
  const invite = async () => {
    const [s] = (await call<Server[]>("GET", "servers", undefined, owner)).data;
    return (await call("POST", `servers/${s!.id}/invites`, {}, owner)).data.code;
  };
  sam = (await call("POST", "auth/register", { invite: await invite(), username: "sam", password: "battery staple", displayName: "Sam" })).data.token;
  ownerId = (await call("GET", "me", undefined, owner)).data.id;
  samId = (await call("GET", "me", undefined, sam)).data.id;
  server = (await call<Server[]>("GET", "servers", undefined, owner)).data[0]!;
  general = server.channels.find((c) => c.type === "text")!;
  samWs = await new Client(sam).open();
});

describe("migration", () => {
  it("turns bots that already exist into applications, with the same access", () => {
    const db = new DatabaseSync(":memory:");
    const last = MIGRATIONS.findIndex((m) => m.some((s) => s.includes("CREATE TABLE apps ")));
    for (const m of MIGRATIONS.slice(0, last)) for (const s of m) db.exec(s);
    const add = db.prepare("INSERT INTO users (id, username, display_name, pw_hash, pw_salt, is_bot, bot_owner, disabled, created_at) VALUES (?, ?, ?, '', '', ?, ?, ?, 5)");
    add.run("me", "olive", "Olive", 0, null, 0);
    add.run("b1", "dice", "Dice", 1, "me", 0);
    add.run("b2", "deleted-b2", "Gone", 1, "me", 1);
    db.exec("INSERT INTO sessions VALUES ('hash', 'b1', 5)");
    for (const s of MIGRATIONS[last]!) db.exec(s);
    const apps = db.prepare("SELECT * FROM apps").all();
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({ id: "b1", owner_id: "me", name: "Dice", intent_presence: 1, intent_members: 1, intent_content: 1, install_scopes: '["bot"]' });
    expect(db.prepare("SELECT bot_public FROM users WHERE id = 'b1'").get()).toMatchObject({ bot_public: 0 });
    expect(db.prepare("SELECT user_id FROM sessions").get()).toMatchObject({ user_id: "b1" });
  });
});

describe("helpers", () => {
  it("only accepts redirects that can't run as this website", () => {
    const good = ["https://example.com/cb?x=1", "http://localhost:3000/cb", "http://127.0.0.1/cb", "com.example.app:/done"];
    expect(parseRedirects(good)).toEqual(good);
    for (const bad of ["javascript:alert(1)", "data:text/html,hi", "http://example.com", "https://a.com/#x", "https://me:pw@a.com", "file:///etc", "nope"]) {
      expect(() => parseRedirects([bad]), bad).toThrow();
    }
  });

  it("reads options by name or in order", () => {
    const [c] = parseCommands([
      {
        name: "Play",
        options: [
          { name: "song", required: true },
          { name: "times", type: "integer" },
          { name: "mode", choices: [{ name: "Loud", value: "l" }, { name: "Quiet", value: "q" }] },
          { name: "for", type: "user" },
        ],
      },
    ]);
    expect(c).toMatchObject({ name: "play", usage: "<song> [times] [mode] [for]" });
    const read = (typed: string) => readOptions(c!, typed, { user: (n) => (n === "sam" ? "id1" : null), channel: () => null });
    expect(read('"two words" 3 loud @sam')).toEqual({ song: "two words", times: 3, mode: "l", for: "id1" });
    expect(read("song:two words here times:3")).toEqual({ song: "two words here", times: 3 });
    expect(read("Hello mode:quiet")).toEqual({ song: "Hello", mode: "q" });
    expect(() => read("")).toThrow("song is missing");
    expect(() => read("a times:1.5")).toThrow("whole number");
    expect(() => read("a mode:medium")).toThrow("one of");
    expect(() => read("a for:@bob")).toThrow("someone here");
  });

  it("checks components, and understands Discord's", () => {
    const rows = parseComponents([{ type: 1, components: [{ type: 2, style: 4, label: "Stop", custom_id: "stop" }] }]);
    expect(rows).toEqual([[{ type: "button", label: "Stop", style: "danger", customId: "stop" }]]);
    expect(() => parseComponents([[{ type: "button", label: "x", url: "javascript:alert(1)" }]])).toThrow();
    expect(() => parseComponents([[{ type: "button", label: "a", customId: "1" }, { type: "button", label: "b", customId: "1" }]])).toThrow();
  });
});

describe("applications", () => {
  it("are made with a bot, and changed only by their team", async () => {
    const app = await newApp("Dice Roller!");
    expect(app).toMatchObject({ ownerId, name: "Dice Roller!", hasSecret: false, redirects: [], intents: { presence: false, members: false, content: false } });
    expect(app.bot).toMatchObject({ id: app.id, username: "dice_roller", isBot: true, botPublic: true });
    expect(app.publicKey).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(app)).not.toMatch(/private|secret_hash/i);

    for (const [method, path, body] of [["GET", "", undefined], ["PATCH", "", { name: "x" }], ["POST", "/token", {}], ["POST", "/secret", {}], ["DELETE", "", undefined]] as const) {
      expect((await call(method, `apps/${app.id}${path}`, body, sam)).status).toBe(404);
    }
    const next = await change(app, { description: "Rolls", tags: ["games", "games", "fun"], termsUrl: "https://a.com/t", redirects: ["https://a.com/cb"] });
    expect(next.data).toMatchObject({ description: "Rolls", tags: ["games", "fun"], termsUrl: "https://a.com/t", redirects: ["https://a.com/cb"] });
    // One bad value means nothing is saved.
    expect((await change(app, { name: "Changed", redirects: ["javascript:alert(1)"] })).status).toBe(400);
    expect((await call("GET", `apps/${app.id}`, undefined, owner)).data.name).toBe("Dice Roller!");

    expect((await call("POST", `apps/${app.id}/team`, { username: "sam" }, owner)).data.teamIds).toEqual([samId]);
    expect((await change(app, { description: "By Sam" }, sam)).status).toBe(200);
    expect((await call("DELETE", `apps/${app.id}`, undefined, sam)).status).toBe(403);
    expect((await call("POST", `apps/${app.id}/transfer`, { userId: samId }, sam)).status).toBe(403);
    const moved = (await call("POST", `apps/${app.id}/transfer`, { userId: samId }, owner)).data;
    expect(moved).toMatchObject({ ownerId: samId, teamIds: [ownerId], bot: { botOwnerId: samId } });

    const { token } = (await call("POST", `apps/${app.id}/token`, {}, sam)).data;
    expect((await call("GET", "me", undefined, token)).data.username).toBe("dice_roller");
    expect((await call("GET", "apps", undefined, token)).status).toBe(403);
    expect((await call("GET", "oauth2/grants", undefined, token)).status).toBe(403);
    expect((await call("DELETE", `apps/${app.id}`, undefined, sam)).status).toBe(200);
    expect((await call("GET", "me", undefined, token)).status).toBe(401);
  });

  it("include bots made the old way, which older phone apps still do", async () => {
    const { bot, token } = (await call("POST", "bots", { username: "oldie", displayName: "Oldie" }, owner)).data;
    const app = (await call<Application[]>("GET", "apps", undefined, owner)).data.find((a) => a.id === bot.id)!;
    expect(app).toMatchObject({ name: "Oldie", intents: { presence: true, members: true, content: true }, bot: { botPublic: false } });
    expect((await call("GET", "me", undefined, token)).data.id).toBe(bot.id);
    await call("DELETE", `bots/${bot.id}`, undefined, owner);
  });
});

describe("adding a bot", () => {
  it("needs an admin, respects private bots, and only lets owners hand out admin", async () => {
    const app = await newApp("Helper");
    expect((await install(app, sam)).status).toBe(403);
    await call("PATCH", `servers/${server.id}/members/${samId}`, { role: "admin" }, owner);
    await call("PATCH", `apps/${app.id}/bot`, { public: false }, owner);
    expect((await call("GET", `oauth2/authorize?client_id=${app.id}`, undefined, sam)).status).toBe(403);
    await call("PATCH", `apps/${app.id}/bot`, { public: true }, owner);

    const info = (await call("GET", `oauth2/authorize?client_id=${app.id}&role=admin`, undefined, sam)).data;
    expect(info).toMatchObject({ scopes: ["bot"], role: "admin", redirectUri: null, servers: [{ id: server.id, hasBot: false, canMakeAdmin: false }] });
    expect(await install(app, sam, { role: "admin" })).toEqual({ status: 200, data: { location: null } });
    const role = async () => (await call<Application>("GET", `apps/${app.id}`, undefined, owner)).data.servers[0]?.role;
    expect(await role()).toBe("member");
    await install(app, owner, { role: "admin" });
    expect(await role()).toBe("admin");
    await call("PATCH", `servers/${server.id}/members/${samId}`, { role: "member" }, owner);
    expect((await call("DELETE", `apps/${app.id}/servers/${server.id}`, undefined, owner)).data.servers).toEqual([]);
    await call("DELETE", `apps/${app.id}`, undefined, owner);
  });
});

describe("oauth2", () => {
  const redirect = "https://site.example/cb";
  let app: Application;
  let secret: string;
  const authorize = async (scope: string, extra: object = {}, token = sam) =>
    call<{ location: string }>("POST", "oauth2/authorize", { client_id: app.id, scope, redirect_uri: redirect, response_type: "code", state: "s&1", ...extra }, token);
  const codeFrom = (location: string) => new URL(location).searchParams.get("code")!;
  const exchange = (code: string, extra: Record<string, string> = {}) =>
    form("token", { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: app.id, client_secret: secret, ...extra });

  beforeAll(async () => {
    app = await newApp("Site");
    await change(app, { redirects: [redirect] });
    secret = (await call("POST", `apps/${app.id}/secret`, {}, owner)).data.secret;
  });

  it("gives tokens that only do what was allowed", async () => {
    const { data } = await authorize("identify servers");
    expect(data.location.startsWith(`${redirect}?code=`)).toBe(true);
    expect(new URL(data.location).searchParams.get("state")).toBe("s&1");
    const code = codeFrom(data.location);
    const got = await exchange(code);
    expect(got.data).toMatchObject({ token_type: "Bearer", scope: "identify servers", expires_in: 604_800 });
    const access = got.data.access_token;
    const me = (await call("GET", "me", undefined, access)).data;
    expect(me).toMatchObject({ id: samId, username: "sam" });
    expect(me).not.toHaveProperty("email");
    expect((await call("GET", "me/servers", undefined, access)).data).toEqual([{ id: server.id, name: server.name, iconUrl: null, role: "member" }]);
    expect((await call("GET", "oauth2/me", undefined, access)).data).toMatchObject({ app: { id: app.id }, user: { id: samId } });
    for (const [method, path, body] of [
      ["GET", "friends"], ["GET", "users"], ["GET", "servers"], ["GET", "apps"], ["GET", "oauth2/grants"], ["GET", `channels/${general.id}/messages`],
      ["PATCH", "me", { bio: "hacked" }], ["POST", "logout", {}], ["POST", `channels/${general.id}/messages`, { content: "hi" }],
      ["POST", "oauth2/authorize", { client_id: app.id, scope: "identify email", redirect_uri: redirect }],
    ] as [string, string, unknown?][]) {
      expect((await call(method, path, body, access)).status, `${method} ${path}`).toBe(403);
    }
    // A code works once.
    expect(await exchange(code)).toMatchObject({ status: 400, data: { error: "invalid_grant" } });
  });

  it("refuses wrong redirects, secrets, scopes and other apps' codes", async () => {
    expect((await authorize("identify", { redirect_uri: "https://evil.example/cb" })).status).toBe(400);
    expect((await authorize("identify", { redirect_uri: `${redirect}/more` })).status).toBe(400);
    expect((await authorize("identify", { redirect_uri: undefined })).status).toBe(400);
    expect((await authorize("identify", { response_type: "token" })).status).toBe(400);
    expect((await authorize("everything")).status).toBe(400);
    const code = async () => codeFrom((await authorize("identify")).data.location);
    expect(await exchange(await code(), { client_secret: "nope" })).toMatchObject({ status: 401, data: { error: "invalid_client" } });
    expect(await exchange(await code(), { client_secret: "" })).toMatchObject({ status: 401 });
    expect(await exchange(await code(), { redirect_uri: "https://site.example/other" })).toMatchObject({ status: 400, data: { error: "invalid_grant" } });
    const other = await newApp("Other");
    const otherSecret = (await call("POST", `apps/${other.id}/secret`, {}, owner)).data.secret;
    expect(await exchange(await code(), { client_id: other.id, client_secret: otherSecret })).toMatchObject({ status: 400 });
    await call("DELETE", `apps/${other.id}`, undefined, owner);
  });

  it("refreshes once per token, and revokes", async () => {
    const first = (await exchange(codeFrom((await authorize("identify")).data.location))).data;
    // HTTP Basic works too.
    const next = await form("token", { grant_type: "refresh_token", refresh_token: first.refresh_token }, `${app.id}:${secret}`);
    expect(next.status).toBe(200);
    expect((await call("GET", "me", undefined, first.access_token)).status).toBe(401);
    expect((await call("GET", "me", undefined, next.data.access_token)).status).toBe(200);
    expect(await form("token", { grant_type: "refresh_token", refresh_token: first.refresh_token }, `${app.id}:${secret}`)).toMatchObject({ status: 400, data: { error: "invalid_grant" } });
    await form("revoke", { token: next.data.access_token }, `${app.id}:${secret}`);
    expect((await call("GET", "me", undefined, next.data.access_token)).status).toBe(401);

    const again = (await exchange(codeFrom((await authorize("identify")).data.location))).data;
    expect((await call("GET", "oauth2/grants", undefined, sam)).data).toMatchObject([{ app: { id: app.id }, scopes: ["identify", "servers"] }]);
    expect((await call("GET", `oauth2/authorize?client_id=${app.id}&scope=identify&redirect_uri=${redirect}`, undefined, sam)).data.known).toBe(true);
    await call("DELETE", `oauth2/grants/${app.id}`, undefined, sam);
    expect((await call("GET", "me", undefined, again.access_token)).status).toBe(401);
    expect((await call("GET", "oauth2/grants", undefined, sam)).data).toEqual([]);
  });

  it("checks PKCE, and needs it from public clients", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const pkce = { code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" };
    const code = async () => codeFrom((await authorize("identify", pkce)).data.location);
    expect(await exchange(await code())).toMatchObject({ status: 400, data: { error: "invalid_grant" } });
    expect(await exchange(await code(), { code_verifier: randomBytes(32).toString("base64url") })).toMatchObject({ status: 400 });
    expect((await exchange(await code(), { code_verifier: verifier })).status).toBe(200);
    expect((await authorize("identify", { ...pkce, code_challenge_method: "plain" })).status).toBe(400);

    await change(app, { publicClient: true });
    expect((await authorize("identify")).status).toBe(400);
    expect((await exchange(await code(), { client_secret: "", code_verifier: verifier })).status).toBe(200);
    await change(app, { publicClient: false });
  });

  it("waits for the code before adding a bot that requires a code grant", async () => {
    await change(app, { codeGrant: true });
    const { data } = await authorize("bot", { serverId: server.id }, owner);
    const servers = async () => (await call<Application>("GET", `apps/${app.id}`, undefined, owner)).data.servers.length;
    expect(await servers()).toBe(0);
    expect((await exchange(codeFrom(data.location))).data.server).toEqual({ id: server.id, name: server.name });
    expect(await servers()).toBe(1);
    await change(app, { codeGrant: false });
  });

  it("makes a webhook in the channel that was picked", async () => {
    expect((await authorize("webhook", { channelId: general.id }, sam)).status).toBe(403);
    const { data } = await authorize("webhook", { channelId: general.id }, owner);
    const { webhook } = (await exchange(codeFrom(data.location))).data;
    expect(webhook).toMatchObject({ channelId: general.id, name: "Site" });
    const posted = await fetch(webhook.url, { method: "POST", headers: { "content-type": "application/json" }, body: '{"content":"hello"}' });
    expect(posted.status).toBe(200);
  });

  it("lets a bot add people who agreed to it", async () => {
    const other = (await call<Server>("POST", "servers", { name: "Second" }, owner)).data;
    await call("POST", "oauth2/authorize", { client_id: app.id, scope: "bot", serverId: other.id, role: "admin" }, owner);
    const { token } = (await call("POST", `apps/${app.id}/token`, {}, owner)).data;
    const weak = (await exchange(codeFrom((await authorize("identify")).data.location))).data.access_token;
    const join = (accessToken: string, who = samId) => call("PUT", `servers/${other.id}/members/${who}`, { accessToken }, token);
    expect((await join(weak)).status).toBe(403);
    const strong = (await exchange(codeFrom((await authorize("servers.join")).data.location))).data.access_token;
    expect((await join(strong, ownerId)).status).toBe(403);
    expect((await join(strong)).data).toEqual({ joined: true });
    expect((await call<Server[]>("GET", "servers", undefined, sam)).data.map((s) => s.name)).toContain("Second");
  });

  it("stops working when the app's owner is turned off", async () => {
    const invite = (await call("POST", `servers/${server.id}/invites`, {}, owner)).data.code;
    const eve = (await call("POST", "auth/register", { invite, username: "eve", password: "battery staple" })).data.token;
    const eveId = (await call("GET", "me", undefined, eve)).data.id;
    const theirs = await newApp("Eves", eve);
    await change(theirs, { redirects: [redirect] }, eve);
    const key = (await call("POST", `apps/${theirs.id}/secret`, {}, eve)).data.secret;
    const { location } = (await call("POST", "oauth2/authorize", { client_id: theirs.id, scope: "identify", redirect_uri: redirect }, sam)).data;
    const got = (await exchange(codeFrom(location), { client_id: theirs.id, client_secret: key })).data;
    expect((await call("GET", "me", undefined, got.access_token)).status).toBe(200);
    await call("PATCH", `admin/users/${eveId}`, { disabled: true }, owner);
    expect((await call("GET", "me", undefined, got.access_token)).status).toBe(401);
    expect((await call("GET", `oauth2/authorize?client_id=${theirs.id}&scope=identify&redirect_uri=${redirect}`, undefined, sam)).status).toBe(404);
  });
});

describe("what a bot can see", () => {
  it("depends on what's turned on", async () => {
    const app = await newApp("Watcher");
    await install(app);
    const { token } = (await call("POST", `apps/${app.id}/token`, {}, owner)).data;
    const bot = await new Client(token).open();
    expect(bot.ready.users.map((u) => u.id)).toEqual([app.id]);
    expect(bot.ready.servers[0]!.members.map((m) => m.userId)).toEqual([app.id]);
    expect(bot.ready.presence).toEqual({});

    const { data: m } = await say(sam, "the secret plan");
    expect((await bot.next("message_create", (e) => e.d.id === m.id)).d.content).toBe("");
    const path = `channels/${general.id}/messages`;
    expect((await call("GET", `${path}/${m.id}`, undefined, token)).data.content).toBe("");
    expect(JSON.stringify((await call("GET", path, undefined, token)).data)).not.toContain("secret plan");
    expect(JSON.stringify((await call("PUT", `${path}/${m.id}/reactions/${encodeURIComponent("👍")}`, {}, token)).data)).not.toContain("secret plan");
    expect(JSON.stringify((await call("POST", path, { content: "hm", replyTo: m.id }, token)).data)).not.toContain("secret plan");
    expect((await call("GET", "search?q=secret", undefined, token)).status).toBe(403);
    expect((await call("POST", path, { forward: { channelId: general.id, messageId: m.id } }, token)).status).toBe(403);
    // Mentions always come through.
    const { data: ping } = await say(sam, "hey @watcher");
    expect((await bot.next("message_create", (e) => e.d.id === ping.id)).d.content).toBe("hey @watcher");
    expect((await call("GET", `users/${samId}`, undefined, token)).data.username).toBe("sam");

    await change(app, { intents: { content: true, members: true } });
    const { data: later } = await say(sam, "now you see it");
    expect((await bot.next("message_create", (e) => e.d.id === later.id)).d.content).toBe("now you see it");
    expect((await call("GET", "users", undefined, token)).data.length).toBeGreaterThan(2);
    bot.close();
    await call("DELETE", `apps/${app.id}`, undefined, owner);
  });
});

describe("interactions over the gateway", () => {
  let app: Application;
  let bot: Client;
  let token: string;
  /** What the bot says next. */
  let reply: (i: Interaction) => unknown = () => ({ type: "ack" });
  const seen: Interaction[] = [];
  const answer = (i: Interaction, path: string, method: string, body?: unknown) => call("" + method, `interactions/${i.id}/${i.token}${path}`, body);

  beforeAll(async () => {
    app = await newApp("Dicey");
    await install(app);
    token = (await call("POST", `apps/${app.id}/token`, {}, owner)).data.token;
    await call("PUT", "commands", { commands: [
      { name: "roll", description: "Roll", options: [{ name: "sides", type: "integer", required: true }] },
      { name: "old", usage: "<x>" },
      { name: "Report", type: "message" },
      { name: "Wave", type: "user" },
    ] }, token);
    bot = await new Client(token).open();
    bot.onEvent = (e) => {
      if (e.t !== "interaction_create") return;
      seen.push(e.d);
      const body = reply(e.d);
      if (body) void answer(e.d, "", "POST", body);
    };
  });
  afterAll(() => bot.close());

  it("runs slash commands typed as messages, so every client can use them", async () => {
    const me = (await call("GET", `users/${app.id}`, undefined, sam)).data;
    expect(me.commands).toEqual([{ name: "roll", description: "Roll", usage: "<sides>", options: [{ name: "sides", description: "", type: "integer", required: true }] }, { name: "old", description: "", usage: "<x>" }]);
    expect(me.menuCommands.map((c: any) => c.name)).toEqual(["Report", "Wave"]);

    expect(await say(sam, "/roll lots")).toMatchObject({ status: 400, data: { error: "sides has to be a whole number" } });
    reply = (i) => ({ type: "message", content: `Rolled a ${i.command!.options.sides}` });
    const { data: typed } = await say(sam, "/roll 20");
    const got = await samWs.next("message_create", (e) => e.d.authorId === app.id && e.d.content === "Rolled a 20");
    expect(got.d.replyTo?.id).toBe(typed.id);
    expect(got.d.mentions).toEqual([]);
    expect(seen.at(-1)).toMatchObject({ type: "command", user: { id: samId }, role: "member", serverId: server.id, command: { name: "roll", type: "slash", options: { sides: 20 } } });
    // One without options stays an ordinary message.
    const before = seen.length;
    await say(sam, "/old thing");
    await say(sam, "/roll@somebody 5");
    await new Promise((r) => setTimeout(r, 300));
    expect(seen.length).toBe(before);
  });

  it("keeps private answers between the app and one person", async () => {
    const ownerWs = await new Client(owner).open();
    reply = () => ({ type: "message", content: "psst quietly", onlyYou: true });
    await say(sam, "/roll 1");
    const { d: m } = await samWs.next("message_create", (e) => e.d.content === "psst quietly");
    expect(m.onlyYou).toBe(true);
    const path = `channels/${general.id}/messages`;
    const list = async (who: string) => (await call(`GET`, path, undefined, who)).data.messages.map((x: Message) => x.content);
    expect(await list(sam)).toContain("psst quietly");
    expect(await list(owner)).not.toContain("psst quietly");
    for (const [method, sub, body] of [["GET", ""], ["DELETE", ""], ["PUT", "/pin", {}], ["PUT", "/reactions/%F0%9F%91%8D", {}]] as [string, string, unknown?][]) {
      expect((await call(method, `${path}/${m.id}${sub}`, body, owner)).status, method + sub).toBe(404);
    }
    expect((await call("GET", "search?q=quietly", undefined, owner)).data).toEqual([]);
    expect((await say(owner, "x", { replyTo: m.id })).status).toBe(400);
    // Reading up to it sticks, so the channel doesn't stay unread.
    await call("POST", `channels/${general.id}/read`, { messageId: m.id }, sam);
    expect((await samWs.next("read", (e) => e.d.lastReadId === m.id)).d.mentionCount).toBe(0);
    // A later edit stays private too.
    await answer(seen.at(-1)!, "/messages/original", "PATCH", { content: "psst edited" });
    await samWs.next("message_update", (e) => e.d.content === "psst edited");
    expect((await call("DELETE", `${path}/${m.id}`, undefined, sam)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(JSON.stringify(ownerWs.events)).not.toContain("psst");
    expect(ownerWs.events.some((e) => e.t === "message_delete" && e.d.id === m.id)).toBe(false);
    ownerWs.close();
  });

  it("handles buttons, menus, forms and follow-ups", async () => {
    const components = [[{ type: "button", label: "Yes", customId: "yes" }, { type: "button", label: "Off", customId: "off", disabled: true }], [{ type: "select", customId: "pick", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }] }]];
    const { data: m } = await say(token, "Sure?", { components });
    expect(m.components).toHaveLength(2);
    // People can't send them.
    expect((await say(sam, "Mine", { components })).data.components).toBeUndefined();
    const press = (customId: string, values?: string[]) => call("POST", `channels/${general.id}/messages/${m.id}/press`, { customId, values }, sam);
    expect((await press("nope")).status).toBe(400);
    expect((await press("off")).status).toBe(400);
    expect((await press("pick", ["c"])).status).toBe(400);

    reply = () => ({ type: "update", content: "Done", components: [] });
    expect((await press("yes")).status).toBe(200);
    const updated = await samWs.next("message_update", (e) => e.d.id === m.id && e.d.content === "Done");
    expect(updated.d.components).toBeUndefined();

    await call("PATCH", `channels/${general.id}/messages/${m.id}`, { components }, token);
    reply = (i) => (i.type === "modal" ? { type: "message", content: `Thanks, ${i.fields!.name}` } : { type: "modal", modal: { customId: "f", title: "Who?", fields: [{ customId: "name", label: "Name", max: 5 }] } });
    expect((await press("pick", ["b"])).status).toBe(200);
    expect(seen.at(-1)).toMatchObject({ type: "select", values: ["b"], customId: "pick", message: { id: m.id } });
    const { d: modal } = await samWs.next("modal_open");
    expect(modal).toMatchObject({ botId: app.id, title: "Who?" });
    const submit = (who: string, name: string) => call("POST", `interactions/${modal.interactionId}/submit`, { fields: { name } }, who);
    expect((await submit(owner, "Eve")).status).toBe(404);
    expect((await submit(sam, "Too long")).status).toBe(400);
    expect((await submit(sam, "Sam")).status).toBe(200);
    const thanks = await samWs.next("message_create", (e) => e.d.content === "Thanks, Sam");
    expect(thanks.d.usedBy).toMatchObject({ userId: samId });
    expect((await submit(sam, "Sam")).status).toBe(404);

    // Later messages, and only with the right token.
    const last = seen.at(-1)!;
    expect((await answer(last, "", "POST", { type: "ack" })).status).toBe(409);
    expect((await answer(last, "/messages", "POST", { content: "One more" })).data.content).toBe("One more");
    expect((await call("POST", `interactions/${last.id}/wrong/messages`, { content: "x" })).status).toBe(404);
    expect((await answer(last, `/messages/${m.id}`, "DELETE")).status).toBe(404);
    expect((await answer(last, "/messages/original", "DELETE")).status).toBe(200);
  });

  it("offers commands on messages and people", async () => {
    const { data: m } = await say(owner, "spam");
    reply = () => ({ type: "message", content: "Reported", onlyYou: true });
    const use = (body: object) => call("POST", `channels/${general.id}/commands`, { botId: app.id, ...body }, sam);
    expect((await use({ type: "message", name: "Report", targetId: m.id })).status).toBe(200);
    expect(seen.at(-1)).toMatchObject({ command: { name: "Report", type: "message", targetId: m.id }, message: { content: "spam" } });
    expect((await use({ type: "user", name: "Wave", targetId: ownerId })).status).toBe(200);
    expect((await use({ type: "user", name: "Report", targetId: ownerId })).status).toBe(404);
  });

  it("says so when the app is slow or off", async () => {
    const { data: m } = await say(token, "Press", { components: [[{ type: "button", label: "Go", customId: "go" }]] });
    const press = () => call("POST", `channels/${general.id}/messages/${m.id}/press`, { customId: "go" }, sam);
    reply = () => null;
    expect(await press()).toMatchObject({ status: 504, data: { error: "Dicey didn't respond" } });
    bot.close();
    await new Promise((r) => setTimeout(r, 300));
    expect(await press()).toMatchObject({ status: 503 });
    await say(sam, "/roll 3");
    expect((await samWs.next("message_create", (e) => e.d.content === "Dicey isn't running right now")).d.onlyYou).toBe(true);
  });
});

describe("apps with an address", () => {
  let http: HttpServer;
  let key = "";
  let careless = false;
  const got: any[] = [];
  const url = "http://127.0.0.1:8774/";
  beforeAll(async () => {
    http = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(key, "hex")]);
        const ok = verify(null, Buffer.from(req.headers["x-signature-timestamp"] + body), createPublicKey({ key: spki, format: "der", type: "spki" }), Buffer.from(String(req.headers["x-signature-ed25519"]), "hex"));
        if (!ok && !careless) return void res.writeHead(401).end();
        const said = JSON.parse(body);
        if (said.type !== "ping") got.push(said);
        res.end(JSON.stringify(said.type === "ping" ? { type: "pong" } : { type: "message", content: `Hi ${said.user?.displayName}` }));
      });
    });
    await new Promise<void>((ok) => http.listen(8774, "127.0.0.1", ok));
  });
  afterAll(() => http.close());

  it("are checked, get signed requests, and hear about events", async () => {
    const app = await newApp("Serverless");
    key = app.publicKey;
    expect((await change(app, { interactionsUrl: "http://example.com/" })).status).toBe(400);
    careless = true;
    expect((await change(app, { interactionsUrl: url })).data).toMatchObject({ error: expect.stringContaining("check signatures") });
    careless = false;
    expect((await change(app, { interactionsUrl: url, eventsUrl: url, events: ["app_authorized", "bot_removed"] })).data).toMatchObject({ interactionsUrl: url, events: ["app_authorized", "bot_removed"] });
    await install(app);
    await call("PUT", `apps/${app.id}/commands`, { commands: [{ name: "hi", options: [] }] }, owner);
    await say(sam, "/hi");
    await samWs.next("message_create", (e) => e.d.content === "Hi Sam" && e.d.authorId === app.id);
    await call("DELETE", `servers/${server.id}/members/${app.id}`, undefined, owner);
    for (let i = 0; i < 40 && got.length < 3; i++) await new Promise((r) => setTimeout(r, 50));
    expect(got.map((g) => g.type)).toEqual(["app_authorized", "command", "bot_removed"]);
    expect(got[0].data).toMatchObject({ scopes: ["bot"], serverId: server.id, user: { id: ownerId } });
  });
});
