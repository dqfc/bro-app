import { beforeAll, describe, expect, it } from "vitest";
import type { Channel, Message, ReadyPayload, Server, ServerEvent, User } from "../../shared/protocol";
import { withEmoji } from "../src/emoji";
import { lasted, secureUrl } from "../src/util";

const BASE = "http://127.0.0.1:8799";

async function call<T = any>(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${BASE}/api/${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as T };
}

/** A connected client that records events and lets tests wait for them. */
class Client {
  events: ServerEvent[] = [];
  ready!: ReadyPayload;
  private ws!: WebSocket;
  constructor(private token: string) {}
  async open(active = true, bro = false) {
    this.ws = new WebSocket(`${BASE.replace("http", "ws")}/api/ws`);
    this.ws.onmessage = (e) => {
      if (e.data !== "pong") this.events.push(JSON.parse(e.data as string));
    };
    await new Promise((ok, no) => ((this.ws.onopen = ok), (this.ws.onerror = no)));
    this.send({ op: "identify", token: this.token, active, bro });
    this.ready = (await this.next("ready")).d;
    return this;
  }
  send(op: object) {
    this.ws.send(JSON.stringify(op));
  }
  async next<T extends ServerEvent["t"]>(
    t: T,
    match: (e: Extract<ServerEvent, { t: T }>) => boolean = () => true,
  ): Promise<Extract<ServerEvent, { t: T }>> {
    for (let i = 0; i < 100; i++) {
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

let owner: string; // tokens
let sam: string;
let ownerWs: Client;
let samWs: Client;
let server: Server;
let general: Channel;
let lounge: Channel;
const id = (c: Client) => c.ready.me.id;

beforeAll(async () => {
  expect((await call("GET", "auth/status")).data).toEqual({
    needsSetup: true,
    setupReady: true,
    emailEnabled: true,
  });
  const account = { username: "Olive", password: "correct horse", displayName: "Olive" };
  expect((await call("POST", "auth/setup", { code: "nope", ...account })).status).toBe(403);
  owner = (await call("POST", "auth/setup", { code: "let-me-in", ...account })).data.token;
  expect((await call("POST", "auth/setup", { code: "let-me-in", ...account })).status).toBe(409);
  ownerWs = await new Client(owner).open();
  server = ownerWs.ready.servers[0]!;
  general = server.channels.find((c) => c.type === "text")!;
  lounge = server.channels.find((c) => c.type === "voice")!;

  const invite = (await call("POST", `servers/${server.id}/invites`, { maxUses: 1 }, owner)).data.code;
  expect((await call("GET", `invites/${invite}`)).data).toEqual({
    code: invite,
    serverId: server.id,
    serverName: "Bro app",
    iconUrl: null,
    memberCount: 1,
    inviter: "Olive",
  });
  const join = await call("POST", "auth/register", { invite, username: "sam", password: "battery staple" });
  sam = join.data.token;
  samWs = await new Client(sam).open();
  await ownerWs.next("server_upsert", (e) => e.d.members.length === 2);
  const hello = await ownerWs.next("message_create", (e) => e.d.system === "join");
  expect(hello.d).toMatchObject({ channelId: general.id, authorId: id(samWs), content: "joined the server" });
  expect((await call("PATCH", `channels/${general.id}/messages/${hello.d.id}`, { content: "x" }, sam)).status).toBe(403);
  // Single use, so it's spent now.
  expect((await call("POST", "auth/register", { invite, username: "eve", password: "battery staple" })).status).toBe(404);
});

const say = async (token: string, content: string, extra: object = {}, channel = general.id) =>
  (await call<Message>("POST", `channels/${channel}/messages`, { content, ...extra }, token)).data;

async function upload(token: string, name: string, type: string, data: Uint8Array<ArrayBuffer>) {
  const res = await fetch(`${BASE}/api/upload?${new URLSearchParams({ name, type })}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: data,
  });
  return { status: res.status, data: (await res.json()) as any };
}
const storedKeys = async () => (await (await fetch("http://127.0.0.1:8798/_keys")).json()) as string[];

describe("accounts", () => {
  it("logs in, and rejects bad credentials and tokens", async () => {
    expect((await call("POST", "auth/login", { username: "sam", password: "wrong wrong" })).status).toBe(401);
    const ok = await call("POST", "auth/login", { username: "SAM", password: "battery staple" });
    expect(ok.status).toBe(200);
    expect((await call("GET", "ice", undefined, "bogus")).status).toBe(401);
    expect((await call("POST", "logout", {}, ok.data.token)).status).toBe(200);
    expect((await call("GET", "ice", undefined, ok.data.token)).status).toBe(401);
  });

  it("lets only the app owner issue reset links, which work once", async () => {
    expect((await call("POST", `admin/users/${id(samWs)}/reset`, {}, sam)).status).toBe(403);
    const { token } = (await call("POST", `admin/users/${id(samWs)}/reset`, {}, owner)).data;
    const reset = await call("POST", "auth/reset", { token, password: "a whole new one" });
    expect(reset.status).toBe(200);
    expect((await call("POST", "auth/reset", { token, password: "a whole new one" })).status).toBe(400);
    expect((await call("GET", "ice", undefined, sam)).status).toBe(401);
    sam = reset.data.token;
    samWs = await new Client(sam).open();
  });
});

describe("email", () => {
  const inbox = async () => (await (await fetch("http://127.0.0.1:8798/_mail")).json()) as string[];
  /** Pulls the secret link out of the newest email. */
  const link = (mail: string, kind: string) => {
    const text = Buffer.from(mail.split("base64\r\n\r\n")[1]!.split("--")[0]!, "base64").toString();
    return new RegExp(`/app/#/${kind}/([\\w-]+)`).exec(text)![1]!;
  };

  it("confirms an address, then resets a password with it", async () => {
    expect((await call("POST", "me/email", { email: "sam@example.com", password: "wrong" }, sam)).status).toBe(403);
    // Nothing is confirmed yet, so this quietly does nothing.
    expect((await call("POST", "auth/forgot", { account: "sam" })).data).toEqual({ ok: true });
    const set = await call("POST", "me/email", { email: "Sam@Example.com", password: "a whole new one" }, sam);
    expect(set.data).toEqual({ sent: true });
    const [mail, ...rest] = await inbox();
    expect(rest).toEqual([]);
    expect(mail).toContain("To: <sam@example.com>");
    const token = link(mail!, "verify");
    expect((await call("POST", "auth/verify-email", { token })).data).toEqual({ email: "sam@example.com" });
    expect((await call("POST", "auth/verify-email", { token })).status).toBe(400);

    expect((await call("POST", "auth/forgot", { account: "nobody" })).data).toEqual({ ok: true });
    await call("POST", "auth/forgot", { account: "sam@example.com" });
    await expect.poll(async () => (await inbox()).length).toBe(2);
    const reset = await call("POST", "auth/reset", { token: link((await inbox())[1]!, "reset"), password: "a whole new one" });
    expect(reset.status).toBe(200);
    sam = reset.data.token;
    samWs = await new Client(sam).open();
    expect(samWs.ready).toMatchObject({ email: "sam@example.com", emailEnabled: true });
    // Other people never see it.
    expect(JSON.stringify(ownerWs.events)).not.toContain("sam@example.com");
    expect(JSON.stringify((await call("GET", "users", undefined, owner)).data)).not.toContain("sam@example.com");
  });
});

describe("messages", () => {
  it("delivers, edits, reacts, pins and deletes in real time", async () => {
    const sent = await say(owner, "hello @sam", { nonce: "n1" });
    const got = await samWs.next("message_create", (e) => e.d.id === sent.id);
    expect(got.d).toMatchObject({ content: "hello @sam", nonce: "n1", mentions: [id(samWs)] });

    const path = `channels/${general.id}/messages/${sent.id}`;
    expect((await call("PATCH", path, { content: "hijacked" }, sam)).status).toBe(403);
    await call("PATCH", path, { content: "hi @sam" }, owner);
    expect((await samWs.next("message_update")).d.editedAt).toBeTypeOf("number");
    await call("PUT", `${path}/reactions/${encodeURIComponent("🔥")}`, {}, sam);
    expect((await ownerWs.next("message_update", (e) => e.d.reactions.length > 0)).d.reactions).toEqual([
      { emoji: "🔥", userIds: [id(samWs)] },
    ]);
    expect((await call("PUT", `${path}/reactions/lol`, {}, sam)).status).toBe(400);
    expect((await call("PUT", `${path}/pin`, {}, sam)).status).toBe(403);
    await call("PUT", `${path}/pin`, {}, owner);
    const notice = await samWs.next("message_create", (e) => e.d.system === "pin");
    expect(notice.d).toMatchObject({ authorId: id(ownerWs), content: "pinned a message", replyTo: { id: sent.id } });
    expect((await call("PUT", `channels/${general.id}/messages/${notice.d.id}/pin`, {}, owner)).status).toBe(400);
    expect((await call("GET", `channels/${general.id}/pins`, undefined, sam)).data).toHaveLength(1);

    const reply = await say(sam, "yo", { replyTo: sent.id });
    expect(reply.replyTo).toMatchObject({ id: sent.id, content: "hi @sam" });
    expect((await call("DELETE", path, undefined, sam)).status).toBe(403);
    await call("DELETE", path, undefined, owner);
    await samWs.next("message_delete", (e) => e.d.id === sent.id);
    const list = (await call("GET", `channels/${general.id}/messages`, undefined, sam)).data;
    expect(list.messages.find((m: Message) => m.id === reply.id)).toMatchObject({ replyTo: null, replyDeleted: true });
  });

  it("only lets moderators ping everyone, and ignores mentions in code", async () => {
    expect((await say(sam, "@everyone hi")).mentionsEveryone).toBe(false);
    expect((await say(owner, "@everyone hi")).mentions).toEqual([id(samWs)]);
    expect((await say(owner, "`@sam`")).mentions).toEqual([]);
  });

  it("pages through history in order", async () => {
    const made: number[] = [];
    // Two senders, to stay under the per-person rate limit.
    for (let i = 0; i < 60; i++) made.push((await say(i % 2 ? sam : owner, `line ${i}`)).id);
    const last = (await call("GET", `channels/${general.id}/messages`, undefined, sam)).data;
    expect(last.messages.map((m: Message) => m.id)).toEqual(made.slice(-50));
    expect(last).toMatchObject({ hasBefore: true, hasAfter: false });
    const around = (await call("GET", `channels/${general.id}/messages?around=${made[30]}`, undefined, sam)).data;
    expect(around.messages.map((m: Message) => m.id)).toEqual(made.slice(6, 56));
    expect(around).toMatchObject({ hasBefore: true, hasAfter: true });
    const next = (await call("GET", `channels/${general.id}/messages?after=${made[57]}`, undefined, sam)).data;
    expect(next.messages.map((m: Message) => m.id)).toEqual(made.slice(58));
  });

  it("tracks unread mentions until read", async () => {
    const m = await say(owner, "@sam look");
    const again = await new Client(sam).open(false);
    const read = () => again.ready.reads.find((r) => r.channelId === general.id)!;
    expect(read().mentionCount).toBeGreaterThan(0);
    await call("POST", `channels/${general.id}/read`, { messageId: m.id }, sam);
    expect((await again.next("read")).d).toEqual({ channelId: general.id, lastReadId: m.id, mentionCount: 0 });
    again.close();
  });
});

describe("search and direct messages", () => {
  it("never shows a private chat to anyone else", async () => {
    const invite = (await call("POST", `servers/${server.id}/invites`, {}, owner)).data.code;
    const kim = (await call("POST", "auth/register", { invite, username: "kim", password: "password123" })).data.token;
    const dm = (await call("POST", "dms", { userIds: [id(samWs)] }, owner)).data as Channel;
    const secret = await say(owner, "pineapple secret", {}, dm.id);
    expect((await samWs.next("dm_upsert")).d.id).toBe(dm.id);
    expect((await call("POST", "dms", { userIds: [id(ownerWs)] }, sam)).data.id).toBe(dm.id);

    expect((await call("GET", "search?q=pineap", undefined, sam)).data).toHaveLength(1);
    expect((await call("GET", "search?q=pineapple", undefined, kim)).data).toEqual([]);
    expect((await call("GET", `search?q=${encodeURIComponent('" OR * NEAR(')}`, undefined, kim)).status).toBe(200);
    expect((await call("GET", `channels/${dm.id}/messages`, undefined, kim)).status).toBe(404);
    expect((await call("POST", `channels/${dm.id}/messages`, { content: "x" }, kim)).status).toBe(404);
    expect((await call("PUT", `channels/${dm.id}/messages/${secret.id}/reactions/%F0%9F%94%A5`, {}, kim)).status).toBe(404);
  });
});

describe("files", () => {
  const bytes = new Uint8Array(200_000).map((_, i) => i % 251);

  it("stores, links straight to storage, streams ranges and deletes", async () => {
    const dm = (await call("POST", "dms", { userIds: [id(samWs)] }, owner)).data as Channel;
    const up = await upload(owner, "clip.mp4", "video/mp4", bytes);
    expect(up.status).toBe(200);
    const url = `${BASE}${up.data.url}`;
    const samTicket = `?t=${encodeURIComponent(samWs.ready.fileTicket)}`;
    // Not sent yet, so only the uploader can see it.
    expect((await fetch(url + samTicket)).status).toBe(404);
    const msg = await say(owner, "", { attachments: [up.data.id] }, dm.id);

    const full = await fetch(url + samTicket);
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(bytes);
    expect(full.headers.get("content-type")).toBe("video/mp4");
    const part = await fetch(url + samTicket, { headers: { range: "bytes=10-19" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 10-19/200000");

    // It opens straight from storage, and the link works for anyone once the file is sent.
    const link = (await fetch(url, { redirect: "manual" })).headers.get("location")!;
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:8798\/bro\/files\/.*X-Amz-Signature=/);
    expect((await fetch(url, { redirect: "manual" })).headers.get("location")).toBe(link);
    expect((await fetch(url)).headers.get("content-disposition")).toMatch(/^inline; filename="clip.mp4"/);
    expect((await fetch(`${url}?download=1`)).headers.get("content-disposition")).toMatch(/^attachment/);

    // Some apps ask about a link before they open it.
    const about = await fetch(url, { method: "HEAD" });
    expect([about.status, about.redirected, about.headers.get("content-type"), about.headers.get("content-length")]).toEqual([200, false, "video/mp4", "200000"]);
    expect(about.headers.get("content-disposition")).toMatch(/^inline; filename="clip.mp4"/);
    expect((await fetch(`${url}?download=1`, { method: "HEAD" })).headers.get("content-disposition")).toMatch(/^attachment/);

    expect(await storedKeys()).toContain(`/bro/files/${up.data.id}`);
    await call("DELETE", `channels/${dm.id}/messages/${msg.id}`, undefined, owner);
    await expect.poll(storedKeys).not.toContain(`/bro/files/${up.data.id}`);
    expect((await fetch(url + samTicket)).status).toBe(404);
  });

  it("never serves uploaded pages inline", async () => {
    const up = await upload(owner, "evil.html", "text/html", new TextEncoder().encode("<script>1</script>"));
    const res = await fetch(`${BASE}${up.data.url}?t=${encodeURIComponent(ownerWs.ready.fileTicket)}`);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("refuses files over 50 MB, and other people's uploads", async () => {
    expect((await upload(owner, "big.bin", "", new Uint8Array(50 * 1024 * 1024 + 1))).status).toBe(413);
    const up = await upload(owner, "a.txt", "text/plain", bytes);
    expect((await call("POST", `channels/${general.id}/messages`, { attachments: [up.data.id] }, sam)).status).toBe(400);
  });
});

describe("calls", () => {
  it("shares voice state and relays signals only within the call", async () => {
    ownerWs.send({ op: "voice_join", channelId: lounge.id, muted: false, deafened: false });
    const joined = await samWs.next("voice_state");
    expect(joined.d).toMatchObject({ userId: id(ownerWs), channelId: lounge.id, screen: false });
    // Sam isn't in the call yet, so this goes nowhere.
    samWs.send({ op: "signal", to: ownerWs.ready.connId, data: { description: { type: "offer", sdp: "early" } } });
    samWs.send({ op: "voice_join", channelId: lounge.id, muted: true, deafened: false });
    await ownerWs.next("voice_state", (e) => e.d.userId === id(samWs));
    samWs.send({ op: "signal", to: ownerWs.ready.connId, data: { description: { type: "offer", sdp: "real" } } });
    const signal = await ownerWs.next("signal");
    expect(signal.d).toEqual({ from: samWs.ready.connId, data: { description: { type: "offer", sdp: "real" } } });

    // Joining from a second device hangs up the first.
    const phone = await new Client(sam).open();
    expect(phone.ready.voice).toHaveLength(2);
    phone.send({ op: "voice_join", channelId: lounge.id, muted: false, deafened: false });
    await samWs.next("voice_kicked");
    // Dropping the connection leaves the call.
    phone.close();
    await ownerWs.next("voice_leave", (e) => e.d.connId === phone.ready.connId);
    ownerWs.send({ op: "voice_leave" });
  });

  it("lets bots join several calls, and works out what their streams are", async () => {
    const { bot, token } = (await call("POST", "bots", { username: "dj_bot" }, owner)).data;
    expect((await call("GET", "ice", undefined, token)).status).toBe(200);
    await call("POST", `servers/${server.id}/bots`, { botId: bot.id }, owner);
    const dm = (await call("POST", "dms", { userIds: [id(ownerWs)] }, token)).data as Channel;
    const one = await new Client(token).open();
    const two = await new Client(token).open();
    ownerWs.send({ op: "voice_join", channelId: lounge.id, muted: false, deafened: false });
    one.send({ op: "voice_join", channelId: lounge.id, muted: false, deafened: false });
    two.send({ op: "voice_join", channelId: dm.id, muted: false, deafened: false });
    await ownerWs.next("voice_state", (e) => e.d.connId === one.ready.connId && e.d.channelId === lounge.id);
    await ownerWs.next("voice_state", (e) => e.d.connId === two.ready.connId && e.d.channelId === dm.id);
    expect(one.events.some((e) => e.t === "voice_kicked")).toBe(false);

    const sdp = "v=0\r\nm=audio 9 X 96\r\na=msid:voice t1\r\nm=video 9 X 97\r\na=msid:film t2\r\nm=audio 9 X 96\r\na=msid:- t3\r\n";
    one.send({ op: "signal", to: ownerWs.ready.connId, data: { description: { type: "offer", sdp } } });
    expect((await ownerWs.next("signal")).d.data.streams).toEqual({ voice: "mic", film: "camera" });
    one.close();
    two.close();
    ownerWs.send({ op: "voice_leave" });
    await call("DELETE", `bots/${bot.id}`, undefined, owner);
    ownerWs.events = [];
    samWs.events = [];
  });

  it("rings the other person in a direct call", async () => {
    const dm = (await call("POST", "dms", { userIds: [id(samWs)] }, owner)).data as Channel;
    ownerWs.send({ op: "voice_join", channelId: dm.id, muted: false, deafened: false });
    expect((await samWs.next("call_ring")).d).toEqual({ channelId: dm.id, fromUserId: id(ownerWs) });
    ownerWs.send({ op: "voice_leave" });
    await samWs.next("message_update", (e) => e.d.system === "call");
  });

  it("says in the chat when a call starts, and how long it lasted", async () => {
    const dm = (await call("POST", "dms", { userIds: [id(samWs)] }, owner)).data as Channel;
    const join = (ws: typeof ownerWs) => ws.send({ op: "voice_join", channelId: dm.id, muted: false, deafened: false });
    const notices = async () =>
      ((await call("GET", `channels/${dm.id}/messages`, undefined, sam)).data.messages as Message[]).filter((m) => m.system === "call");
    const before = (await notices()).length;
    samWs.events = [];
    join(ownerWs);
    const started = (await samWs.next("message_create", (e) => e.d.system === "call")).d;
    expect(started).toMatchObject({ channelId: dm.id, authorId: id(ownerWs), content: "started a call" });
    // Joining, switching devices and one person leaving are all still the same call.
    join(samWs);
    const phone = await new Client(owner).open();
    join(phone);
    await ownerWs.next("voice_kicked");
    samWs.send({ op: "voice_leave" });
    await phone.next("voice_leave", (e) => e.d.userId === id(samWs));
    join(phone);
    expect((await notices()).slice(before).map((m) => m.content)).toEqual(["started a call"]);
    // Losing connection ends it too.
    phone.close();
    const ended = (await samWs.next("message_update", (e) => e.d.id === started.id)).d;
    expect(ended).toMatchObject({ content: "started a call that lasted less than a minute", editedAt: null });
    expect(await notices()).toHaveLength(before + 1);
  });

  it("puts how long a call lasted into words", () => {
    const min = 60_000;
    expect([59_999, min, 12.4 * min, 59.6 * min, 65 * min, 122 * min].map(lasted)).toEqual([
      "less than a minute", "1 minute", "12 minutes", "1 hour", "1 hour 5 minutes", "2 hours 2 minutes",
    ]);
  });

  it("falls back to STUN when no relay is set up", async () => {
    expect((await call("GET", "ice", undefined, sam)).data.iceServers).toHaveLength(1);
  });
});

describe("servers", () => {
  it("enforces roles", async () => {
    expect((await call("POST", `servers/${server.id}/channels`, { type: "text", name: "x" }, sam)).status).toBe(403);
    expect((await call("DELETE", `servers/${server.id}`, undefined, sam)).status).toBe(403);
    await call("PATCH", `servers/${server.id}/members/${id(samWs)}`, { role: "admin" }, owner);
    const made = await call("POST", `servers/${server.id}/channels`, { type: "text", name: "Cool Stuff!" }, sam);
    expect(made.status).toBe(200);
    const upsert = await ownerWs.next("server_upsert", (e) => e.d.channels.some((c) => c.id === made.data.id));
    expect(upsert.d.channels.at(-1)!.name).toBe("cool-stuff");
    expect((await call("DELETE", `servers/${server.id}/members/${id(ownerWs)}`, undefined, sam)).status).toBe(403);
  });
});

describe("bots", () => {
  let bot: User;
  let token: string;

  it("can be made, added by an admin, and chat with embeds", async () => {
    const made = await call("POST", "bots", { username: "dicebot", displayName: "Dice" }, owner);
    ({ bot, token } = made.data);
    expect(bot).toMatchObject({ isBot: true, botOwnerId: id(ownerWs) });
    // Someone else's bot can't be added or managed.
    expect((await call("POST", `servers/${server.id}/bots`, { botId: bot.id }, sam)).status).toBe(404);
    expect((await call("POST", `bots/${bot.id}/token`, {}, sam)).status).toBe(404);
    expect((await call("POST", `channels/${general.id}/messages`, { content: "early" }, token)).status).toBe(404);
    expect((await call("POST", `servers/${server.id}/bots`, { botId: bot.id }, owner)).status).toBe(200);

    const ws = await new Client(token).open();
    await say(sam, "/roll 2d6");
    expect((await ws.next("message_create")).d.content).toBe("/roll 2d6");
    const reply = await say(token, "", { embeds: [{ title: "7", color: 0xffcf33, url: "javascript:alert(1)" }] });
    expect(reply.embeds).toEqual([{ title: "7", color: "#ffcf33" }]);
    ws.close();
  });

  it("registers commands but can't touch account or admin routes", async () => {
    const res = await call("PUT", "commands", { commands: [{ name: "Roll", description: "Roll dice", usage: "<dice>" }] }, token);
    expect(res.data).toEqual([{ name: "roll", description: "Roll dice", usage: "<dice>" }]);
    expect((await call("PUT", "commands", { commands: [] }, sam)).status).toBe(403);
    for (const [method, path] of [["POST", "servers"], ["POST", "bots"], ["GET", "admin/storage"], ["POST", "push"]] as const) {
      expect((await call(method, path, method === "GET" ? undefined : { name: "x" }, token)).status).toBe(403);
    }
    expect((await call("POST", "auth/login", { username: "dicebot", password: "anything" })).status).toBe(401);
  });

  it("ignores embeds from people", async () => {
    expect((await say(owner, "hi", { embeds: [{ title: "fake" }] })).embeds).toEqual([]);
  });

  it("stops working when the token is replaced or the bot is deleted", async () => {
    const next = (await call("POST", `bots/${bot.id}/token`, {}, owner)).data.token;
    expect((await call("GET", "me", undefined, token)).status).toBe(401);
    expect((await call("GET", "me", undefined, next)).data.username).toBe("dicebot");
    await call("DELETE", `bots/${bot.id}`, undefined, owner);
    expect((await call("GET", "me", undefined, next)).status).toBe(401);
  });
});

describe("webhooks", () => {
  it("post, edit and delete without an account", async () => {
    const hook = (await call("POST", `channels/${general.id}/webhooks`, { name: "Deploys" }, owner)).data;
    const posted = await call<Message>("POST", hook.path.slice(5), { content: "Shipped @everyone", username: "CI" });
    expect(posted.data).toMatchObject({ webhook: { name: "CI", avatarUrl: null }, mentionsEveryone: false });
    await samWs.next("message_create", (e) => e.d.id === posted.data.id);
    const edited = await call("PATCH", `${hook.path.slice(5)}/messages/${posted.data.id}`, { content: "Rolled back" });
    expect(edited.data.content).toBe("Rolled back");
    const other = await say(owner, "mine");
    expect((await call("DELETE", `${hook.path.slice(5)}/messages/${other.id}`)).status).toBe(404);
    expect((await call("POST", `webhooks/${hook.id}/wrong`, { content: "x" })).status).toBe(404);
    expect((await call("POST", hook.path.slice(5), {})).status).toBe(400);
    await call("DELETE", `webhooks/${hook.id}`, undefined, owner);
    expect((await call("POST", hook.path.slice(5), { content: "x" })).status).toBe(404);
  });
});

describe("friends", () => {
  it("sends, accepts and removes, and tells both people", async () => {
    const add = (body: object, token: string) => call("POST", "friends", body, token);
    const [olive, samId] = [id(ownerWs), id(samWs)];
    expect((await add({ username: "nobody" }, owner)).status).toBe(404);
    expect((await add({}, owner)).status).toBe(404);
    expect((await add({ username: "olive" }, owner)).status).toBe(400);

    expect((await add({ username: " @Sam " }, owner)).data).toEqual({ userId: samId, state: "outgoing" });
    await samWs.next("friend_update", (e) => e.d.userId === olive && e.d.state === "incoming");
    expect((await add({ username: "sam" }, owner)).status).toBe(409);
    expect((await call("GET", "friends", undefined, sam)).data).toEqual([{ userId: olive, state: "incoming" }]);

    expect((await add({ userId: olive }, sam)).data).toEqual({ userId: olive, state: "friend" });
    await ownerWs.next("friend_update", (e) => e.d.userId === samId && e.d.state === "friend");
    expect((await add({ username: "olive" }, sam)).status).toBe(409);
    const again = await new Client(owner).open();
    expect(again.ready.friends).toEqual([{ userId: samId, state: "friend" }]);
    again.close();

    expect((await call("PATCH", `friends/${samId}`, { nickname: " Sammy " }, owner)).data).toEqual({ userId: samId, state: "friend", nickname: "Sammy" });
    await ownerWs.next("friend_update", (e) => e.d.nickname === "Sammy");
    expect((await call("GET", "friends", undefined, sam)).data).toEqual([{ userId: olive, state: "friend" }]);
    expect((await call("PATCH", `friends/${samId}`, { nickname: "" }, owner)).data).toEqual({ userId: samId, state: "friend" });
    expect((await call("PATCH", "friends/nobody", { nickname: "x" }, owner)).status).toBe(404);

    // Notes are only ever shown to whoever wrote them.
    expect((await call("PUT", `notes/${samId}`, { note: " Likes tea\nOwes me a fiver " }, owner)).data).toEqual({ note: "Likes tea\nOwes me a fiver" });
    expect((await call("GET", `notes/${samId}`, undefined, owner)).data).toEqual({ note: "Likes tea\nOwes me a fiver" });
    expect((await call("GET", `notes/${samId}`, undefined, sam)).data).toEqual({ note: "" });
    expect((await call("GET", `notes/${olive}`, undefined, sam)).data).toEqual({ note: "" });
    expect((await call("PUT", `notes/${samId}`, { note: "x".repeat(1001) }, owner)).status).toBe(400);
    expect((await call("PUT", "notes/nobody", { note: "x" }, owner)).status).toBe(404);
    expect((await call("PUT", `notes/${samId}`, { note: "" }, owner)).data).toEqual({ note: "" });

    // Favorite GIFs, kept in step across your own devices.
    const gif = { url: "https://klipy.com/gifs/hello-hi-662", previewUrl: "https://static.klipy.com/ii/a/c.webp", videoUrl: "https://static.klipy.com/ii/a/c.mp4", width: 498, height: 280 };
    const second = { url: "https://example.com/cat.gif", previewUrl: null, videoUrl: null, width: null, height: null };
    for (const g of [gif, second, gif]) expect((await call("PUT", "gifs", g, sam)).status).toBe(200);
    expect((await call("PUT", "gifs", { url: "javascript:alert(1)" }, sam)).status).toBe(400);
    const gifWs = await new Client(sam).open();
    expect(gifWs.ready.gifs).toEqual([second, gif]);
    expect(gifWs.ready.klipyKey).toBe("gif-key");
    expect((await call("POST", "gifs/remove", { url: second.url }, sam)).status).toBe(200);
    await gifWs.next("gifs", (e) => e.d.length === 1 && e.d[0].url === gif.url);
    gifWs.close();
    const mine = await new Client(owner).open();
    expect(mine.ready.gifs).toEqual([]);

    // Apps that don't know the Bro status see Online.
    const knows = await new Client(owner).open(true, true);
    mine.send({ op: "status", status: "bro" });
    await mine.next("presence", (e) => e.d.userId === mine.ready.me.id && e.d.status === "online");
    await knows.next("presence", (e) => e.d.userId === mine.ready.me.id && e.d.status === "bro");
    const old = await new Client(sam).open();
    expect(old.ready.presence[mine.ready.me.id]).toBe("online");
    old.close();
    knows.close();
    mine.close();

    // Kim is friends with Sam, so Sam is a mutual friend of Olive and Kim.
    const kim = (await call("POST", "auth/login", { username: "kim", password: "password123" })).data.token;
    const kimId = (await call("GET", "me", undefined, kim)).data.id;
    await add({ userId: samId }, kim);
    expect((await call("GET", `friends/${kimId}/mutual`, undefined, owner)).data).toEqual([]);
    await add({ userId: kimId }, sam);
    expect((await call("GET", `friends/${kimId}/mutual`, undefined, owner)).data).toEqual([samId]);
    expect((await call("GET", `friends/${olive}/mutual`, undefined, kim)).data).toEqual([samId]);
    expect((await call("GET", `friends/${samId}/mutual`, undefined, owner)).data).toEqual([]);
    await call("DELETE", `friends/${samId}`, undefined, kim);

    expect((await call("DELETE", `friends/${samId}`, undefined, owner)).status).toBe(200);
    await samWs.next("friend_remove", (e) => e.d.userId === olive);
    expect((await call("GET", "friends", undefined, sam)).data).toEqual([]);
  });

  it("doesn't include bots", async () => {
    const { bot, token } = (await call("POST", "bots", { username: "pal_bot" }, owner)).data;
    expect((await call("POST", "friends", { userId: bot.id }, owner)).status).toBe(400);
    expect((await call("POST", "friends", { username: "olive" }, token)).status).toBe(403);
    await call("DELETE", `bots/${bot.id}`, undefined, owner);
  });
});

describe("image host", () => {
  const bytes = new Uint8Array(3000).map((_, i) => (i * 7) % 253);
  const location = async (url: string) =>
    (await fetch(`${BASE}${url}`, { redirect: "manual" })).headers.get("location");

  it("moves posted images there, and keeps their links and forwards working", async () => {
    const dm = (await call("POST", "dms", { userIds: [id(samWs)] }, owner)).data as Channel;
    const up = (await upload(owner, "cat.png", "image/png", bytes)).data;
    expect(up.url).toBe(`/api/files/${up.id}/cat.png`);
    const msg = await say(owner, "", { attachments: [up.id] }, dm.id);
    const copy = await call("POST", `channels/${dm.id}/messages`, { forward: { channelId: dm.id, messageId: msg.id } }, sam);
    expect(copy.status).toBe(200);

    await expect.poll(() => location(up.url), { timeout: 8000 }).toMatch(/\/hosted\//);
    expect(new Uint8Array(await (await fetch(`${BASE}${up.url}`)).arrayBuffer())).toEqual(bytes);
    await expect.poll(storedKeys).not.toContain(`/bro/files/${up.id}`);
    const seen = (await call("GET", `channels/${dm.id}/messages`, undefined, sam)).data.messages as Message[];
    const urls = seen.flatMap((m) => m.attachments.map((x) => x.url));
    expect(urls).toHaveLength(2);
    for (const url of urls) expect(url).toMatch(/^http:.*\/hosted\//);
  }, 15_000);

  it("moves profile pictures, but not images nobody has sent", async () => {
    const unsent = (await upload(sam, "draft.png", "image/png", bytes)).data;
    const face = (await upload(sam, "face.png", "image/png", bytes)).data;
    const saved = (await call("PATCH", "me", { avatarFileId: face.id }, sam)).data;
    await expect.poll(() => location(saved.avatarUrl), { timeout: 8000 }).toMatch(/\/hosted\//);
    expect(await storedKeys()).toContain(`/bro/files/${unsent.id}`);
    expect((await fetch(`${BASE}${unsent.url}`)).status).toBe(404);
  }, 15_000);
});

describe("profiles and emoji", () => {
  const bytes = new Uint8Array(500).fill(7);

  it("saves pronouns and a banner", async () => {
    const banner = (await upload(sam, "banner.svg", "image/x-test", bytes)).data;
    const saved = await call("PATCH", "me", { pronouns: " they/them ", bannerFileId: banner.id }, sam);
    expect(saved.data).toMatchObject({ pronouns: "they/them", bannerUrl: banner.url });
    expect((await call("PATCH", "me", { bannerFileId: null }, sam)).data.bannerUrl).toBeNull();
    await expect.poll(storedKeys).not.toContain(`/bro/files/${banner.id}`);
  });

  it("lets admins add emoji, and members react with them", async () => {
    const path = `servers/${server.id}/emojis`;
    const file = (await upload(owner, "wave.svg", "image/x-test", bytes)).data;
    expect((await call("POST", path, { name: "no spaces", fileId: file.id }, owner)).status).toBe(400);
    const made = (await call("POST", path, { name: ":Big_Wave:", fileId: file.id }, owner)).data;
    expect(made).toMatchObject({ name: "big_wave", url: file.url });
    await samWs.next("server_upsert", (e) => e.d.emojis.some((x) => x.id === made.id));
    const again = (await upload(owner, "wave.svg", "image/x-test", bytes)).data;
    expect((await call("POST", path, { name: "big_wave", fileId: again.id }, owner)).status).toBe(409);

    const msg = await say(owner, "hi :big_wave:");
    const react = (emoji: string) => call("PUT", `channels/${general.id}/messages/${msg.id}/reactions/${encodeURIComponent(emoji)}`, {}, sam);
    expect((await react(":big_wave:")).data.reactions).toEqual([{ emoji: ":big_wave:", userIds: [id(samWs)] }]);
    expect((await react(":nope:")).status).toBe(400);
    // People outside the server can use it too.
    const kim = (await call("POST", "auth/login", { username: "kim", password: "password123" })).data.token;
    const kimWs = await new Client(kim).open();
    expect(kimWs.ready.emojis).toMatchObject([{ id: made.id, name: "big_wave" }]);

    expect((await call("DELETE", `${path}/${made.id}`, undefined, owner)).status).toBe(200);
    expect((await kimWs.next("emojis")).d).toEqual([]);
    kimWs.close();
    await expect.poll(storedKeys).not.toContain(`/bro/files/${file.id}`);
  });
});

describe("file links", () => {
  it("never passes on the ticket in a pasted link", async () => {
    const msg = await say(owner, `${BASE}/api/files/abc/song.mp3?t=secret.123&download=1 and more`);
    expect(msg.content).toBe(`${BASE}/api/files/abc/song.mp3 and more`);
  });
});

describe("forwarding", () => {
  it("copies anyone's message, files included, and outlives the original", async () => {
    const file = (await upload(owner, "song.mp3", "audio/mpeg", new Uint8Array(500).fill(9))).data;
    const msg = await say(owner, "listen to this @kim", { attachments: [file.id] });
    const dm = (await call("POST", "dms", { userIds: [id(ownerWs)] }, sam)).data as Channel;
    const send = (token: string, to: string, from: { channelId: string; id: number }) =>
      call("POST", `channels/${to}/messages`, { forward: { channelId: from.channelId, messageId: from.id } }, token);
    const copy = (await send(sam, dm.id, msg)).data;
    expect(copy).toMatchObject({ authorId: id(samWs), content: msg.content, mentions: [], forwarded: { authorId: id(ownerWs), name: "Olive" } });
    expect((await call("PATCH", `channels/${dm.id}/messages/${copy.id}`, { content: "not what they said" }, sam)).status).toBe(403);
    expect((await send(owner, general.id, copy)).data.forwarded).toEqual({ authorId: id(ownerWs), name: "Olive" });

    // Only messages you can read.
    const kim = (await call("POST", "auth/login", { username: "kim", password: "password123" })).data.token;
    expect((await send(kim, general.id, copy)).status).toBe(404);

    await call("DELETE", `channels/${general.id}/messages/${msg.id}`, undefined, owner);
    const kept = await fetch(`${BASE}${copy.attachments[0].url}?t=${encodeURIComponent(samWs.ready.fileTicket)}`);
    expect(new Uint8Array(await kept.arrayBuffer())).toEqual(new Uint8Array(500).fill(9));
  });
});

describe("link previews", () => {
  it("adds cards to a message after it's sent, and keeps up with edits", async () => {
    const page = "http://127.0.0.1:8798/a-page";
    const picture = "http://127.0.0.1:8798/a-picture";
    const card = { url: page, site: "127.0.0.1", title: "A page", description: "About it" };
    const sent = (await call("POST", `channels/${general.id}/messages`, { content: `look ${page}` }, sam)).data as Message;
    expect(sent.previews).toEqual([]);
    const got = await samWs.next("message_update", (e) => e.d.id === sent.id);
    expect(got.d).toMatchObject({ previews: [card], embeds: [], editedAt: null });
    const path = `channels/${general.id}/messages/${sent.id}`;
    // The same link keeps its card.
    expect((await call("PATCH", path, { content: `look at ${page}` }, sam)).data.previews).toEqual([card]);
    expect((await call("PATCH", path, { content: picture }, sam)).data.previews).toEqual([]);
    const after = await samWs.next("message_update", (e) => e.d.id === sent.id && e.d.previews.length > 0 && e.d.content === picture);
    expect(after.d.previews).toEqual([{ url: picture, imageUrl: picture }]);
    expect((await call("PATCH", path, { content: "never mind" }, sam)).data.previews).toEqual([]);
  });
});

describe("groups", () => {
  it("lets anyone in a group change its name and picture", async () => {
    const kim = (await call("POST", "auth/login", { username: "kim", password: "password123" })).data.token;
    const kimWs = await new Client(kim).open();
    const group = (await call("POST", "dms", { userIds: [id(samWs), id(kimWs)] }, owner)).data as Channel;
    expect(group).toMatchObject({ name: "", iconUrl: null });
    const icon = (await upload(sam, "us.png", "image/png", new Uint8Array(300).fill(4))).data;
    expect((await call("PATCH", `channels/${group.id}`, { name: " Campers ", iconFileId: icon.id }, sam)).status).toBe(200);
    const changed = await kimWs.next("dm_upsert", (e) => e.d.name === "Campers");
    expect(changed.d.iconUrl).toContain(icon.id);
    // Saving the same name again says nothing.
    await call("PATCH", `channels/${group.id}`, { name: "Campers" }, sam);
    // Changing one leaves the other alone.
    await call("PATCH", `channels/${group.id}`, { iconFileId: null }, kim);
    expect((await call("GET", `channels/${group.id}`, undefined, owner)).data).toMatchObject({ name: "Campers", iconUrl: null });
    await call("PATCH", `channels/${group.id}`, { name: "" }, owner);
    const { messages } = (await call("GET", `channels/${group.id}/messages`, undefined, owner)).data as { messages: Message[] };
    expect(messages.map((m) => [m.authorId, m.system, m.content])).toEqual([
      [id(samWs), "name", "named the group Campers"],
      [id(samWs), "icon", "changed the group's picture"],
      [id(kimWs), "icon", "removed the group's picture"],
      [id(ownerWs), "name", "removed the group's name"],
    ]);
    kimWs.close();

    const pair = (await call("POST", "dms", { userIds: [id(samWs)] }, owner)).data as Channel;
    expect((await call("PATCH", `channels/${pair.id}`, { name: "Us" }, sam)).status).toBe(400);
    expect((await call("POST", `channels/${pair.id}/members`, { userIds: [id(kimWs)] }, sam)).status).toBe(400);
  });

  it("lets anyone in a group add people, and says so", async () => {
    const { code } = (await call("POST", `servers/${server.id}/invites`, {}, owner)).data;
    const join = async (username: string) =>
      (await call("POST", "auth/register", { invite: code, username, displayName: username.toUpperCase(), password: "password123" })).data.token as string;
    const ann = await new Client(await join("ann")).open();
    const benToken = await join("ben");
    const ben = await new Client(benToken).open();
    const group = (await call("POST", "dms", { userIds: [id(samWs), id(ann)] }, owner)).data as Channel;
    await call("POST", `channels/${group.id}/messages`, { content: "before Ben" }, owner);
    expect((await call("GET", `channels/${group.id}`, undefined, benToken)).status).toBe(404);

    expect((await call("POST", `channels/${group.id}/members`, { userIds: [id(ben), id(ann)] }, sam)).status).toBe(200);
    const seen = await ben.next("dm_upsert", (e) => e.d.id === group.id);
    expect(seen.d.memberIds).toHaveLength(4);
    const said = await ben.next("message_create", (e) => e.d.channelId === group.id);
    expect(said.d).toMatchObject({ system: "add", authorId: id(samWs), content: "added BEN to the group" });
    // Only the announcement is new to them.
    const again = await new Client(benToken).open();
    expect(again.ready.reads.find((r) => r.channelId === group.id)?.mentionCount).toBe(1);
    again.close();

    // The same people get this group back, and the original three can start another.
    expect((await call("POST", "dms", { userIds: [id(samWs), id(ann), id(ben)] }, owner)).data.id).toBe(group.id);
    const other = (await call("POST", "dms", { userIds: [id(samWs), id(ann)] }, owner)).data as Channel;
    expect(other.id).not.toBe(group.id);
    expect((await call("POST", `channels/${other.id}/members`, { userIds: [id(ben)] }, owner)).status).toBe(200);
    expect((await call("POST", `channels/${other.id}/members`, { userIds: [id(ben)] }, owner)).status).toBe(400);
    expect((await call("POST", "dms", { userIds: [id(samWs), id(ann), id(ben)] }, owner)).data.id).toBe(group.id);
    ann.close();
    ben.close();
  });

  it("lets anyone in a group remove people or leave, and says so", async () => {
    const { code } = (await call("POST", `servers/${server.id}/invites`, {}, owner)).data;
    const token = (await call("POST", "auth/register", { invite: code, username: "cat", displayName: "Cat", password: "password123" })).data.token as string;
    const cat = await new Client(token).open();
    const group = (await call("POST", "dms", { userIds: [id(samWs), id(cat)] }, owner)).data as Channel;
    expect(group).toMatchObject({ group: true, ownerId: id(ownerWs) });
    const pair = (await call("POST", "dms", { userIds: [id(samWs)] }, owner)).data as Channel;
    expect(pair).toMatchObject({ group: false, ownerId: null });
    expect((await call("DELETE", `channels/${pair.id}/members/${id(samWs)}`, undefined, owner)).status).toBe(400);

    expect((await call("DELETE", `channels/${group.id}/members/${id(cat)}`, undefined, sam)).status).toBe(200);
    expect((await cat.next("dm_remove")).d.id).toBe(group.id);
    expect((await call("GET", `channels/${group.id}/messages`, undefined, token)).status).toBe(404);
    expect((await call("DELETE", `channels/${group.id}/members/${id(cat)}`, undefined, sam)).status).toBe(404);
    // With two left it's still a group, and their own chat is still separate.
    expect((await call("GET", `channels/${group.id}`, undefined, owner)).data).toMatchObject({ group: true, memberIds: expect.arrayContaining([id(samWs), id(ownerWs)]) });
    expect((await call("POST", "dms", { userIds: [id(samWs)] }, owner)).data.id).toBe(pair.id);
    expect((await call("POST", `channels/${group.id}/members`, { userIds: [id(cat)] }, sam)).status).toBe(200);
    expect((await call("DELETE", `channels/${group.id}/members/${id(cat)}`, undefined, token)).status).toBe(200);
    const { messages } = (await call("GET", `channels/${group.id}/messages`, undefined, owner)).data as { messages: Message[] };
    expect(messages.map((m) => [m.authorId, m.system, m.content])).toEqual([
      [id(samWs), "remove", "removed Cat from the group"],
      [id(samWs), "add", "added Cat to the group"],
      [id(cat), "remove", "left the group"],
    ]);
    for (const t of [sam, owner]) {
      const who = t === sam ? samWs : ownerWs;
      // Someone always owns it, whoever leaves.
      const { ownerId } = (await call("GET", `channels/${group.id}`, undefined, t)).data as Channel;
      expect([id(samWs), id(ownerWs)]).toContain(ownerId);
      expect((await call("DELETE", `channels/${group.id}/members/${id(who)}`, undefined, t)).status).toBe(200);
    }
    expect((await call("GET", `channels/${group.id}`, undefined, owner)).status).toBe(404);
    cat.close();
  });
});

describe("removing people", () => {
  it("cuts off access straight away", async () => {
    await call("PATCH", `servers/${server.id}/members/${id(samWs)}`, { role: "member" }, owner);
    await call("DELETE", `servers/${server.id}/members/${id(samWs)}`, undefined, owner);
    await samWs.next("server_remove");
    expect((await call("GET", `channels/${general.id}/messages`, undefined, sam)).status).toBe(404);
    await call("PATCH", `admin/users/${id(samWs)}`, { disabled: true }, owner);
    expect((await call("GET", "ice", undefined, sam)).status).toBe(401);
    expect((await call("POST", "auth/login", { username: "sam", password: "a whole new one" })).status).toBe(403);
  });
});

describe("more accounts", () => {
  it("lets people who are already here make another without an invite", async () => {
    const body = { username: "olive_alt", displayName: "Olive again", password: "password123" };
    expect((await call("POST", "auth/register", body)).status).toBe(403);
    expect((await call("POST", "auth/register", body, "not-a-token")).status).toBe(403);
    const { status, data } = await call("POST", "auth/register", body, owner);
    expect(status).toBe(200);
    const alt = await new Client(data.token as string).open();
    expect(alt.ready.me).toMatchObject({ username: "olive_alt", isAppOwner: false });
    expect(alt.ready.servers).toEqual([]);
    alt.close();
  });
});

describe("emoji codes", () => {
  it("turns them into emoji", async () => {
    expect((await say(owner, "off to :flag_cw: :FIRE::+1: `:joy:` :nope:")).content).toBe("off to 🇨🇼 🔥👍 `:joy:` :nope:");
    const mine = (code: string) => code === "fire";
    expect(withEmoji(":fire: :joy:", mine)).toBe(":fire: 😂");
    expect(withEmoji("10:100:20 :100: https://a.example/:joy:/x", mine)).toBe("10:100:20 💯 https://a.example/:joy:/x");
    expect(withEmoji("```\n:joy:\n``` hi:joy:there :joy", mine)).toBe("```\n:joy:\n``` hi😂there :joy");
  });
});

describe("encryption", () => {
  it("sends http to https, except when developing", () => {
    expect(secureUrl("http://bro.example/app/?a=1")).toBe("https://bro.example/app/?a=1");
    expect(secureUrl("https://bro.example/app/")).toBeNull();
    expect(secureUrl("http://127.0.0.1:8787/app/")).toBeNull();
  });
});
