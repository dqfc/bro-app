# Bro app API

Everything the Bro app clients do goes through this API, and your own programs can use it too. Post into a channel with a webhook, or build a bot that reads and replies.

Replace `https://YOUR-BRO-APP` in the examples with the address you open Bro app at.

## Which one do I need?

| You want to | Use |
|---|---|
| Send messages from another service, such as build results or alerts | A [webhook](#webhooks) |
| Read messages, answer commands, or react | A [bot](#bots) |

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
  "webhook": null,
  "system": null,
  "forwarded": null
}
```

Message IDs are numbers that go up over time. Every other ID is a string. Times are in milliseconds. When a webhook wrote the message, `webhook` holds the `name` and `avatarUrl` it used.

When someone joins a server, its first text channel gets a message with `system` set to `"join"`, and `authorId` is the person who joined. Pinning a message adds one with `system` set to `"pin"`, and `replyTo` is the pinned message. Adding people to a group chat adds one with `system` set to `"add"`, from whoever added them. Changing a group's name or picture adds one with `system` set to `"name"` or `"icon"`. `system` is `null` on every other message.

A forwarded message has `forwarded` set to the `authorId` and `name` of whoever first wrote it. `authorId` is `null` if that was a webhook.

Every server's own emoji are in the `emojis` list of the [ready event](#gateway), and anyone can use them anywhere. Write one as `:name:` in a message, or use that as the emoji in a reaction.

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
| `message_update` | One was edited, pinned or reacted to | The whole message |
| `message_delete` | One was deleted | `id`, `channelId` |
| `typing` | Someone is typing | `channelId`, `userId` |
| `presence` | Someone's status changed | `userId`, `status`: `online`, `idle`, `dnd`, `bro` or `offline`. You get `online` in place of `bro` unless you identify with `"bro": true`. |
| `user_update` | Someone joined or changed their profile | A user |
| `server_upsert` | A server the bot is in was added or changed | The whole server |
| `server_remove` | The bot left, or the server was deleted | `id` |
| `dm_upsert` | A direct message was opened | A channel |
| `voice_state` | Someone joined a call or changed their mic, camera or screen | `connId`, `userId`, `channelId`, `muted`, `deafened`, `camera`, `screen` |
| `voice_leave` | Someone left a call | `connId`, `userId`, `channelId` |

More kinds may be added, so ignore any your bot doesn't know.

### Things you can send

| Message | What it does |
|---|---|
| `{"op": "typing", "channelId": "…"}` | Show the bot as typing for a few seconds |
| `{"op": "status", "status": "idle"}` | Set its status to `online`, `idle`, `dnd` or `bro` |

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
| `- item` or `1. item` | A list |
| `[text](https://example.com)` | A link |
| `\|\|secret\|\|` | A spoiler, hidden until someone clicks it |
