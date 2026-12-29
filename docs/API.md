# Bro app API

Everything the Bro app clients do goes through this API, and your own programs can use it too. Post into a channel with a webhook, or build a bot that reads and replies.

Replace `https://YOUR-BRO-APP` in the examples with the address you open Bro app at.

## Which one do I need?

| You want to | Use |
|---|---|
| Send messages from another service, such as build results or alerts | A [webhook](#webhooks) |
| Read messages, answer commands, or react | A [bot](#bots) |
| Listen or play audio in calls | A [bot in a call](#calls) |

## Webhooks

A webhook is a secret address that posts into one text channel. It needs no login, so anyone who has the address can post with it.

To make one, open **Server settings**, then **Webhooks**. You need to be an admin of the server.

### Send a message

```bash
curl https://YOUR-BRO-APP/api/webhooks/ID/TOKEN \
  -H "Content-Type: application/json" \
  -d '{"content": "The backup finished"}'
```

| Field | Type | Notes |
|---|---|---|
| `content` | string | Up to 4,000 characters. Supports the same formatting as the app. |
| `username` | string | Replaces the webhook's name for this message. |
| `avatarUrl` | string | An `https` image, replacing the webhook's picture for this message. |
| `embeds` | list | Up to 5 [embeds](#embeds). |

You need `content`, `embeds` or both. The reply is the new [message](#messages), including its `id`.

Discord's `avatar_url`, and its number colors, `image` and `footer` objects in embeds, work here too, so most tools that can post to a Discord webhook can post to Bro app.

Webhooks can't use `@everyone`.

### Edit or delete a message

A webhook can change the messages it sent.

```bash
curl -X PATCH https://YOUR-BRO-APP/api/webhooks/ID/TOKEN/messages/42 \
  -H "Content-Type: application/json" \
  -d '{"content": "The backup finished in 3 minutes"}'
```

```bash
curl -X DELETE https://YOUR-BRO-APP/api/webhooks/ID/TOKEN/messages/42
```

## Embeds

An embed is a card inside a message. Bots and webhooks can send them, and people can't.

```json
{
  "embeds": [
    {
      "title": "Build 118 passed",
      "url": "https://example.com/builds/118",
      "description": "All **212** tests passed.",
      "color": "#25d366",
      "fields": [
        { "name": "Branch", "value": "main", "inline": true },
        { "name": "Time", "value": "3m 12s", "inline": true }
      ],
      "footer": "Example CI"
    }
  ]
}
```

| Field | Type | Limit |
|---|---|---|
| `title` | string | 200 characters |
| `url` | string | Makes the title a link |
| `description` | string | 4,000 characters, with formatting |
| `color` | string | A hex color such as `#25d366` |
| `imageUrl` | string | An `https` image |
| `fields` | list | 25 of `name` (200), `value` (1,000) and `inline` |
| `footer` | string | 200 characters |

Each embed needs a title, description, image or fields.

### Link previews

Bro app makes cards of its own for the links in a message, from what each page says about itself. They're in the message's `previews`, which look like embeds and can also have the website's name in `site`, and the picture's `imageWidth` and `imageHeight`. A link that leads straight to a picture gets one with only `url` and `imageUrl`.

If the page has a video file, from `og:video`, `twitter:player:stream` or `twitter:video`, its address is in `videoUrl`, with `videoWidth` and `videoHeight` if the page says. YouTube and Vimeo only have players of their own, so their previews have `playerUrl` instead: the path of a page on this server with that player, which starts playing as soon as it's opened.

Some previews also have `parts`, a richer layout to show in place of everything else. Links to X get one from [x.com.coolsite.cv](https://x.com.coolsite.cv), and so does any page that has a layout for Discord in a `discord:component-embed` script. Each part has a `type`:

- `text`: formatted `text`, which may have a picture (`thumbUrl`, `thumbLabel`) or a `button` with a `label` and `url` next to it.
- `media`: `items`, each with a `url` and maybe `video`, `label`, `spoiler`, `width` and `height`.
- `buttons`: `buttons`, each with a `label` and `url`.
- `divider`: some space, with a line if `line` is true. Links that end like a video, such as `.mp4`, play in the apps without a preview.

Previews arrive a moment after the message, in a `message_update`. Links inside code and spoilers don't get one, and neither do messages with embeds.

## Bots

A bot is an account that your program controls.

1. In Bro app, open **Settings**, then **Bots**, and create one.
2. Copy its token. It's shown once, and anyone who has it controls the bot. If it leaks, press **New token** and the old one stops working.
3. Pick a server under **Add to server**. You need to be an admin there.

A bot sees every channel in the servers it's in, and any direct message that includes it. If you make it an admin, it can also manage channels and delete other people's messages.

### A complete bot

This one answers `/roll 20`. It needs Node.js 22 or newer, and nothing else.

```js
const BASE = "https://YOUR-BRO-APP";
const TOKEN = process.env.BRO_TOKEN;

async function api(method, path, body) {
  const res = await fetch(`${BASE}/api/${path}`, {
    method,
    headers: { Authorization: `Bot ${TOKEN}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

await api("PUT", "commands", {
  commands: [{ name: "roll", usage: "<sides>", description: "Roll a die" }],
});

function connect() {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/api/ws`);
  let me;
  let beat;

  ws.onopen = () => {
    ws.send(JSON.stringify({ op: "identify", token: TOKEN }));
    beat = setInterval(() => ws.send("ping"), 30_000);
  };

  ws.onmessage = async (event) => {
    if (event.data === "pong") return;
    const { t, d } = JSON.parse(event.data);
    if (t === "auth_failed") {
      console.error("That token doesn't work");
      process.exit(1);
    }
    if (t === "ready") me = d.me;
    if (t !== "message_create" || d.authorId === me.id) return;

    const roll = /^\/roll(?: (\d+))?$/.exec(d.content);
    if (!roll) return;
    const sides = Number(roll[1] ?? 6);
    const result = 1 + Math.floor(Math.random() * sides);
    await api("POST", `channels/${d.channelId}/messages`, {
      content: `You rolled **${result}** out of ${sides}`,
      replyTo: d.id,
    }).catch(console.error);
  };

  ws.onclose = () => {
    clearInterval(beat);
    setTimeout(connect, 3000);
  };
}
connect();
```

### Slash commands

Commands are ordinary messages that start with `/`. Registering them makes the app suggest them while people type. Your bot then reads the message and decides what to do.

`PUT /api/commands` replaces the whole list, up to 50.

```json
{
  "commands": [
    { "name": "roll", "usage": "<sides>", "description": "Roll a die" }
  ]
}
```

Names can use lowercase letters, numbers, `-` and `_`, up to 32 characters.

## Requests

Send JSON to `https://YOUR-BRO-APP/api/…` with your bot's token:

```http
Authorization: Bot YOUR_TOKEN
Content-Type: application/json
```

Success is always status `200`. Anything else has an `error` you can show to a person:

```json
{ "error": "You don't have permission to do that" }
```

| Status | Meaning |
|---|---|
| `400` | Something in the request is wrong |
| `401` | The token is missing or doesn't work |
| `403` | The bot isn't allowed to do that |
| `404` | It doesn't exist, or the bot can't see it |
| `413` | The file is over 50 MB |
| `429` | Too many requests. Wait a minute before trying again |

### Limits

| What | Limit |
|---|---|
| Messages from a bot | 60 a minute |
| Messages from a webhook | 30 a minute |
| Uploads | 60 every 10 minutes |

The server runs on a free plan with 100,000 requests a day for everyone, so listen on the [gateway](#gateway) instead of polling for new messages.

## Messages

```json
{
  "id": 42,
  "channelId": "k3J9…",
  "authorId": "x81a…",
  "content": "Hello **everyone**",
  "createdAt": 1798243200000,
  "editedAt": null,
  "pinned": false,
  "replyTo": null,
  "replyDeleted": false,
  "attachments": [],
  "reactions": [{ "emoji": "👍", "userIds": ["x81a…"] }],
  "mentions": [],
  "mentionsEveryone": false,
  "embeds": [],
  "previews": [],
  "webhook": null,
  "system": null,
  "forwarded": null
}
```

Message IDs are numbers that go up over time. Every other ID is a string. Times are in milliseconds. When a webhook wrote the message, `webhook` holds the `name` and `avatarUrl` it used.

When someone joins a server, its first text channel gets a message with `system` set to `"join"`, and `authorId` is the person who joined. Pinning a message adds one with `system` set to `"pin"`, and `replyTo` is the pinned message. Adding people to a group chat adds one with `system` set to `"add"`, from whoever added them. Changing a group's name or picture adds one with `system` set to `"name"` or `"icon"`. Removing someone or leaving adds one with `system` set to `"remove"`. Starting a call in a direct message or group adds one with `system` set to `"call"`, and when the call ends a `message_update` changes its text to say how long it lasted. `system` is `null` on every other message.

A forwarded message has `forwarded` set to the `authorId` and `name` of whoever first wrote it. `authorId` is `null` if that was a webhook.

Every server's own emoji are in the `emojis` list of the [ready event](#gateway), and anyone can use them anywhere. Write one as `:name:` in a message, or use that as the emoji in a reaction.

Ordinary emoji can be written as codes too, with the same names Discord uses, such as `:joy:`, `:flag_cw:` or `:wave_tone3:`. They turn into the emoji itself when the message is sent.

| Request | What it does |
|---|---|
| `GET channels/:id/messages` | The latest 50, oldest first, with `hasBefore` and `hasAfter`. Add `?before=`, `?after=` or `?around=` with a message ID to move through history. |
| `POST channels/:id/messages` | Send one. Takes `content`, `embeds`, `replyTo` (a message ID) and `attachments` (a list of upload IDs, up to 10). To forward a message instead, send only `forward`, with its `channelId` and `messageId`. |
| `GET channels/:id/messages/:mid` | Get one |
| `PATCH channels/:id/messages/:mid` | Edit the bot's own. Takes `content` and `embeds`. |
| `DELETE channels/:id/messages/:mid` | Delete the bot's own, or anyone's if it's an admin |
| `PUT channels/:id/messages/:mid/reactions/:emoji` | React. URL-encode the emoji. |
| `DELETE channels/:id/messages/:mid/reactions/:emoji` | Remove the bot's reaction |
| `PUT channels/:id/messages/:mid/pin` | Pin. In a server, this needs an admin. |
| `DELETE channels/:id/messages/:mid/pin` | Unpin |
| `GET channels/:id/pins` | Pinned messages |
| `GET search?q=words` | Search everything the bot can see. Narrow it with `channelId` or `serverId`. |

To mention someone, write `@` and their username in `content`. `@everyone` works in servers where the bot is an admin.

## Files

Send the file as the request body. The reply has an `id` to put in a message's `attachments`.

```bash
curl "https://YOUR-BRO-APP/api/upload?name=chart.png&type=image/png" \
  -H "Authorization: Bot YOUR_TOKEN" \
  --data-binary @chart.png
```

Files can be up to 50 MB. For images, add `&w=` and `&h=` with the size in pixels so the app can leave the right space for them.

An attachment's `url` is either a full address, or a path starting with `/api/files/`. For a path, add your Bro app address in front. It leads straight to the stored file, and anyone with the link can open it. Add `?download=1` to save it instead of showing it. Before you've sent a file, only you can open it, with `?t=` and the `fileTicket` from the [ready event](#gateway).

## Servers, channels and people

| Request | What it does |
|---|---|
| `GET me` | The bot's own account |
| `PATCH me` | Change its `displayName`, `pronouns`, `bio`, `statusText`, `avatarFileId` or `bannerFileId` (the last two take an uploaded image's ID) |
| `GET users` | Everyone the bot can see |
| `GET servers` | The servers it's in, with their channels and members |
| `GET servers/:id` | One server |
| `GET channels/:id` | One channel |
| `POST servers/:id/channels` | Create one. Takes `name`, `type` (`text` or `voice`) and `topic`. Needs an admin. |
| `PATCH channels/:id` | Change `name` or `topic`. Needs an admin. In a group chat, anyone in it can change `name` or `iconFileId` (an uploaded image's ID). |
| `POST channels/:id/members` | Add people to a group chat. Takes `userIds`, a list. A group can have up to 10 people. |
| `DELETE channels/:id/members/:userId` | Remove someone from a group chat, or leave it with your own ID |
| `DELETE channels/:id` | Delete it and everything in it. Needs an admin. |
| `POST dms` | Open a direct message. Takes `userIds`, a list. Returns the channel. |
| `POST channels/:id/webhooks` | Create a webhook. Takes `name` and `avatarUrl`. Needs an admin. |
| `POST servers/:id/emojis` | Add an emoji. Takes `name` and `fileId` (an uploaded image's ID, up to 1 MB). Needs an admin. |
| `DELETE servers/:id/emojis/:emojiId` | Delete an emoji. Needs an admin. |
| `GET invites/:code` | What an invite is for: `serverId`, `serverName`, `iconUrl`, `memberCount` and `inviter`. Needs no token. |
| `POST servers/:id/leave` | Leave a server |

## Gateway

The gateway is a WebSocket at `wss://YOUR-BRO-APP/api/ws` that tells your bot about things as they happen.

1. Connect, and send `{"op": "identify", "token": "YOUR_TOKEN"}`.
2. You get a `ready` event with the bot's account, its servers, everyone it can see, and a `fileTicket`.
3. Send the plain text `ping` every 30 seconds or so. The server answers `pong`.
4. If the connection closes, wait a few seconds, then connect and identify again. You'll get a new `ready`.

If the token is wrong you get `auth_failed` and the connection closes.

### Events

Each one looks like `{"t": "message_create", "d": {…}}`.

| `t` | When | `d` |
|---|---|---|
| `ready` | You've identified | `me`, `users`, `servers`, `dms`, `emojis`, `presence`, `voice`, `fileTicket` |
| `message_create` | A message was sent, including the bot's own | A [message](#messages) |
| `message_update` | One was edited, pinned or reacted to, or got a link preview | The whole message |
| `message_delete` | One was deleted | `id`, `channelId` |
| `typing` | Someone is typing | `channelId`, `userId` |
| `presence` | Someone's status changed | `userId`, `status`: `online`, `idle`, `dnd`, `bro` or `offline`. You get `online` in place of `bro` unless you identify with `"bro": true`. |
| `user_update` | Someone joined or changed their profile | A user |
| `server_upsert` | A server the bot is in was added or changed | The whole server |
| `server_remove` | The bot left, or the server was deleted | `id` |
| `dm_upsert` | A direct message was opened, or a group chat changed | A channel. `group` is `true` for group chats, and `ownerId` is who made it. |
| `dm_remove` | The bot was removed from a group chat | `id` |
| `voice_state` | Someone joined a call or changed their mic, camera or screen | `connId`, `userId`, `channelId`, `muted`, `deafened`, `camera`, `screen` |
| `voice_leave` | Someone left a call | `connId`, `userId`, `channelId` |
| `voice_kicked` | The bot was taken out of a call | `reason` |
| `call_ring` | Someone started a call in a direct message or group | `channelId`, `fromUserId` |
| `signal` | Someone in the same call is setting up their connection. See [calls](#calls). | `from`, `data` |

More kinds may be added, so ignore any your bot doesn't know.

### Things you can send

| Message | What it does |
|---|---|
| `{"op": "typing", "channelId": "…"}` | Show the bot as typing for a few seconds |
| `{"op": "status", "status": "idle"}` | Set its status to `online`, `idle`, `dnd` or `bro` |
| `voice_join`, `voice_update`, `voice_leave`, `signal` | Join and take part in [calls](#calls) |

## Calls

Bots can join calls to listen, talk and play audio. The sound doesn't go through the gateway. Your bot makes a [WebRTC](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API) connection to each person in the call, and the gateway only passes the messages that set those up. Any WebRTC library works, such as `werift` for Node.js, `aiortc` for Python or `pion` for Go.

1. Get the relay servers from `GET /api/ice`, and give the `iceServers` in the reply to your library.
2. Send `{"op": "voice_join", "channelId": "…", "muted": false, "deafened": false}` with a voice channel, direct message or group chat's ID. Joining an empty call in a direct message or group rings everyone in it.
3. Connect to each person already there, who are in `voice` in the `ready` event, and to each `connId` you get a new `voice_state` for.
4. Send `{"op": "voice_leave"}` to leave.

Setup messages go to one person at a time as `{"op": "signal", "to": "their connId", "data": {…}}`, and theirs arrive as a `signal` event with `from` and `data`. `data` has one of these:

| Field | What it is |
|---|---|
| `description` | An offer or answer: `{"type": "offer", "sdp": "…"}` |
| `candidate` | A network route, as your library gives it |
| `streams` | Optional, next to `description`. Says what each stream ID carries: `mic`, `camera` or `screen`. Without it, streams with sound are the bot's voice and the rest are its camera. |

- Compare your own `connId`, from `ready`, with the other person's. The one that sorts last sends the first offer, and the other waits for it.
- Handle each person's signals one at a time, in the order they arrive. They send a new offer when they turn on a camera or share their screen, and the bot has to answer it.
- Audio is Opus at 48 kHz.
- Send `{"op": "voice_update", "muted": true, "deafened": false, "camera": false, "screen": false}` when any of those change, so the app shows it.
- A bot can be in several calls at once, with one gateway connection for each.
- Everyone sees the bot in the call. If it records, tell people first.

### A bot that plays and records

This one joins a call, plays a file and records each person to their own `.webm` file. It needs Node.js 22 or newer, [ffmpeg](https://ffmpeg.org), and `npm install werift`. Save it as `call.mjs`.

```js
import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { MediaStreamTrack, RTCPeerConnection } from "werift";
import { MediaRecorder } from "werift/nonstandard";

const BASE = "https://YOUR-BRO-APP";
const TOKEN = process.env.BRO_TOKEN;
const CHANNEL = process.env.CHANNEL; // A voice channel or direct message's ID
const SONG = process.argv[2];

const { iceServers } = await (await fetch(`${BASE}/api/ice`, { headers: { Authorization: `Bot ${TOKEN}` } })).json();
const ws = new WebSocket(`${BASE.replace("http", "ws")}/api/ws`);
const send = (message) => ws.send(JSON.stringify(message));
const peers = new Map(); // One connection to each person in the call
let me;

function connect(connId) {
  if (connId === me || peers.has(connId)) return peers.get(connId);
  const pc = new RTCPeerConnection({ iceServers });
  const track = new MediaStreamTrack({ kind: "audio" });
  const peer = { pc, track, queue: Promise.resolve() };
  peers.set(connId, peer);
  pc.addTransceiver(track, { direction: "sendrecv" });
  const signal = (data) => send({ op: "signal", to: connId, data });
  pc.onIceCandidate.subscribe((c) => c && signal({ candidate: c.toJSON() }));

  // Listening: record everyone to their own file.
  pc.onTrack.subscribe((theirs) => {
    if (theirs.kind === "audio") peer.recorder ??= new MediaRecorder({ path: `${connId}.webm`, numOfTracks: 1, tracks: [theirs] });
  });

  peer.receive = async ({ description, candidate }) => {
    if (candidate) return pc.addIceCandidate(candidate);
    if (!description) return;
    await pc.setRemoteDescription(description);
    if (description.type !== "offer") return;
    await pc.setLocalDescription(await pc.createAnswer());
    signal({ description: { type: "answer", sdp: pc.localDescription.sdp } });
  };
  // Of any two, the one whose connId sorts last makes the offer.
  if (me > connId) {
    peer.queue = (async () => {
      await pc.setLocalDescription(await pc.createOffer());
      signal({ description: { type: "offer", sdp: pc.localDescription.sdp } });
    })();
  }
  return peer;
}

async function leave(connId) {
  const peer = peers.get(connId);
  peers.delete(connId);
  await peer?.recorder?.stop();
  await peer?.pc.close();
}

// Playing: ffmpeg turns any audio into Opus, and everyone gets a copy.
function play(file) {
  const udp = createSocket("udp4");
  udp.on("message", (packet) => peers.forEach(({ track }) => track.writeRtp(packet)));
  udp.bind(0, "127.0.0.1", () => {
    const to = `rtp://127.0.0.1:${udp.address().port}`;
    const args = ["-re", "-i", file, "-vn", "-ac", "2", "-ar", "48000", "-c:a", "libopus", "-b:a", "64k", "-f", "rtp", to];
    spawn("ffmpeg", args, { stdio: "ignore" }).on("exit", () => udp.close());
  });
}

ws.onopen = () => {
  send({ op: "identify", token: TOKEN });
  setInterval(() => ws.send("ping"), 30_000);
};

ws.onmessage = (event) => {
  if (event.data === "pong") return;
  const { t, d } = JSON.parse(event.data);
  if (t === "ready") {
    me = d.connId;
    send({ op: "voice_join", channelId: CHANNEL, muted: false, deafened: false });
    for (const v of d.voice) if (v.channelId === CHANNEL) connect(v.connId);
    if (SONG) play(SONG);
  }
  if (t === "voice_state" && d.channelId === CHANNEL) connect(d.connId);
  if (t === "voice_leave") leave(d.connId);
  if (t === "signal") {
    const peer = connect(d.from);
    peer.queue = peer.queue.then(() => peer.receive(d.data)).catch(console.error);
  }
};
```

Start it with the bot's token and the ID of the channel:

```bash
BRO_TOKEN=… CHANNEL=… node call.mjs song.mp3
```

## Formatting

| Write | To get |
|---|---|
| `**bold**` | Bold |
| `*italic*` | Italic |
| `~~struck~~` | Strikethrough |
| `` `code` `` | Code |
| ` ``` ` on the lines before and after | A code block |
| `> quote` | A quote |
| `# Heading` | A heading, with one to three `#` |
| `-# small` | Small, fainter text |
| `<:name:1234567890123456789>` | An emoji from Discord, by its name and ID |
| `\\*` | The mark itself, with no formatting |
| `- item` or `1. item` | A list |
| `[text](https://example.com)` | A link |
| `\|\|secret\|\|` | A spoiler, hidden until someone clicks it |
