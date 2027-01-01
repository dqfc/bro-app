# Bro app API

Everything the Bro app clients do goes through this API, and your own programs can use it too. Post into a channel with a webhook, or build a bot that reads and replies.

Replace `https://YOUR-BRO-APP` in the examples with the address you open Bro app at.

## Which one do I need?

| You want to | Use |
|---|---|
| Send messages from another service, such as build results or alerts | A [webhook](#webhooks) |
| Read messages, or react | A [bot](#bots) |
| Answer slash commands, buttons and forms | [Interactions](#interactions) |
| Let people log in to your website with Bro app | [OAuth2](#oauth2) |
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

Every bot belongs to an application, which you make in the [Developer Panel](/developers/). The application, its bot and its OAuth2 client all have the same ID.

1. Open the Developer Panel and create an application.
2. Under **Bot**, press **New token** and copy it. It's shown once, and anyone who has it controls the bot. If it leaks, make a new one and the old one stops working.
3. Under **Installation**, open the install link and pick a server. You need to be an admin there.

A bot is in every channel of its servers, and any direct message that includes it. If a server's owner makes it an admin, it can also manage channels and delete other people's messages.

Bots that were made before there were applications are in the Developer Panel too. They kept their token, servers and everything they could see.

### What a bot can see

These are off for a new application. Turn on what it needs under **Bot**.

| Setting | Without it |
|---|---|
| Message content | Messages arrive with empty `content`, `attachments`, `embeds` and `previews`, unless they're direct messages, mention the bot or are its own. Searching and forwarding don't work. |
| Members | `members` only lists the bot itself, `GET users` only lists people it shares a direct message or group with, and there's no `user_update` for others. `GET users/:id` still works. |
| Presence | There are no `presence` events, and `presence` in `ready` is empty. |

[Interactions](#interactions) work without any of them.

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
  commands: [
    {
      name: "roll",
      description: "Roll a die",
      options: [{ name: "sides", description: "How many sides it has", type: "integer" }],
    },
  ],
});

function connect() {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/api/ws`);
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
    if (t !== "interaction_create" || d.command?.name !== "roll") return;

    const sides = d.command.options.sides ?? 6;
    const result = 1 + Math.floor(Math.random() * sides);
    await api("POST", `interactions/${d.id}/${d.token}`, {
      type: "message",
      content: `You rolled **${result}** out of ${sides}`,
    }).catch(console.error);
  };

  ws.onclose = () => {
    clearInterval(beat);
    setTimeout(connect, 3000);
  };
}
connect();
```

## Commands

`PUT /api/commands` replaces the bot's whole list, up to 50. You can also edit it in the Developer Panel.

```json
{
  "commands": [
    {
      "name": "play",
      "description": "Play a song",
      "options": [
        { "name": "song", "description": "What to play", "type": "string", "required": true },
        { "name": "volume", "type": "string", "choices": [{ "name": "Quiet", "value": "low" }, { "name": "Loud", "value": "high" }] }
      ]
    },
    { "name": "Report", "type": "message" }
  ]
}
```

| Field | Notes |
|---|---|
| `name` | Lowercase letters, numbers, `-` and `_`, up to 32 characters |
| `description` | Up to 100 characters |
| `options` | Up to 25, with required ones first. Use an empty list for a command without any. |
| `type` | Leave it out for a slash command. `user` and `message` commands are in the menu of people and messages on the web and desktop apps, take no options, and can have spaces and capitals in their names. |

Each option has a `name`, `description`, `required` and a `type`: `string`, `integer`, `number`, `boolean`, `user` or `channel`. The last two give you an ID. Text and number options can have up to 25 `choices`.

People type commands as messages, so they work in every version of the app. Options go in order, as in `/play "Blue sky" loud`, or by name, as in `/play volume:loud song:Blue sky`. Mistakes are pointed out to them before your bot hears about it. If two bots have the same command, `/play@dicebot` picks one.

Your bot then gets an [interaction](#interactions). A command without `options` is only a suggestion while people type: it can have a `usage` to show after its name, and your bot has to read the message itself, which needs Message content.

## Interactions

An interaction is someone using your app: a command, a button, a menu or a form. You have 5 seconds to answer before they're told it didn't respond, and 15 minutes to send more.

They arrive as `interaction_create` on the [gateway](#gateway). If you set an **interactions address** in the Developer Panel, they're sent there instead, and the bot doesn't need to be connected.

```json
{
  "id": "u71b…",
  "token": "Zk2…",
  "appId": "x81a…",
  "type": "command",
  "user": { "id": "p3…", "username": "sam", "displayName": "Sam" },
  "channelId": "k3J9…",
  "serverId": "s0d…",
  "role": "member",
  "command": { "name": "play", "type": "slash", "options": { "song": "Blue sky", "volume": "high" } }
}
```

| `type` | Also has |
|---|---|
| `command` | `command`. For `user` and `message` commands it has a `targetId`, and `message` ones come with the whole `message`. |
| `button` | `customId` and the `message` it's on |
| `select` | `customId`, `values` and the `message` it's on |
| `modal` | `customId`, `fields` with the answers by `customId`, and the `message` it started from, if any |

### Answer

Send the answer to `POST /api/interactions/:id/:token`. It needs no `Authorization`, because the token is enough. With an interactions address, reply to the request with the same JSON instead.

| `type` | What it does |
|---|---|
| `message` | Sends a message. Takes `content`, `embeds` and `components`. With `onlyYou` set to `true`, only the person who used it can see it. |
| `update` | Changes the message a button or menu is on. Takes the same fields. Send `"components": []` to remove the buttons. |
| `modal` | Opens a form. Takes `modal`. |
| `defer` | Shows the bot as typing, for when you need longer. Then send the message as a follow-up. Takes `onlyYou`. |
| `ack` | Does nothing visible |

Afterwards, for 15 minutes:

| Request | What it does |
|---|---|
| `POST interactions/:id/:token/messages` | Send another message. Takes the same fields as `message`. |
| `PATCH interactions/:id/:token/messages/:mid` | Edit one. Use `original` for the first. |
| `DELETE interactions/:id/:token/messages/:mid` | Delete one |

### Buttons and menus

A bot's messages and answers can have `components`: up to 5 rows, each a list of up to 5 buttons or one menu. They show in the web and desktop apps, but not in the phone apps yet.

```json
{
  "content": "Ready?",
  "components": [
    [
      { "type": "button", "label": "Start", "style": "success", "customId": "start" },
      { "type": "button", "label": "Rules", "url": "https://example.com/rules" }
    ],
    [
      {
        "type": "select", "customId": "team", "placeholder": "Pick a team", "min": 1, "max": 1,
        "options": [{ "label": "Red", "value": "red" }, { "label": "Blue", "value": "blue", "description": "Nearly full" }]
      }
    ]
  ]
}
```

Styles are `primary`, `secondary`, `success` and `danger`. Any component can be `disabled`. Discord's `type` numbers, `custom_id` and action rows work here too.

### Forms

```json
{
  "type": "modal",
  "modal": {
    "customId": "feedback",
    "title": "Tell us more",
    "fields": [
      { "customId": "what", "label": "What happened?", "style": "paragraph", "max": 500 },
      { "customId": "where", "label": "Where?", "required": false }
    ]
  }
}
```

A form has 1 to 5 fields. Each can also have a `placeholder`, a `value` to start with, and a `min` and `max` length. What people fill in arrives as an interaction with the type `modal`. Forms open in the web and desktop apps, but not in the phone apps yet.

### Your own address

Requests to your interactions and events addresses are signed with Ed25519, so you can tell they're from Bro app. The signature in `X-Signature-Ed25519` covers the `X-Signature-Timestamp` header followed by the raw body. Your application's public key is under **General**. Libraries that check Discord's signatures work as they are.

Saving an address sends it a ping, which has to be answered with `{"type": "pong"}`, and one with a wrong signature, which has to get status `401`.

```js
import { createPublicKey, verify } from "node:crypto";
import { createServer } from "node:http";

const key = createPublicKey({
  key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(process.env.PUBLIC_KEY, "hex")]),
  format: "der",
  type: "spki",
});

createServer(async (req, res) => {
  const body = Buffer.concat(await req.toArray()).toString();
  const signature = Buffer.from(req.headers["x-signature-ed25519"] ?? "", "hex");
  if (!verify(null, Buffer.from(req.headers["x-signature-timestamp"] + body), key, signature)) return res.writeHead(401).end();
  const interaction = JSON.parse(body);
  const answer = interaction.type === "ping" ? { type: "pong" } : { type: "message", content: `Hi ${interaction.user.displayName}` };
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(answer));
}).listen(3000);
```

### App events

Under **Events**, pick an address and what it should hear about. Each request has an `id`, `appId`, `type`, `createdAt` and `data`, and isn't sent again if it fails.

| `type` | `data` |
|---|---|
| `app_authorized` | `user`, `scopes`, and `serverId` if a bot or webhook was added |
| `app_deauthorized` | `user` |
| `bot_removed` | `serverId` |

## OAuth2

With OAuth2, people can log in to your website with their Bro app account, or add your bot to their server, without giving you their password. Any OAuth2 library works with these addresses:

| What | Address |
|---|---|
| Authorize | `https://YOUR-BRO-APP/oauth2/authorize/` |
| Token | `https://YOUR-BRO-APP/api/oauth2/token` |
| Revoke | `https://YOUR-BRO-APP/api/oauth2/revoke` |

1. In the Developer Panel, open **OAuth2**, make a client secret, and save your redirect. It has to match exactly.
2. Send people to the authorize address with `client_id`, `redirect_uri`, `response_type=code`, `scope` with spaces between them, and a random `state`. Add `prompt=none` to skip the question for people who already said yes.
3. They come back to your redirect with a `code` and your `state`, or `error=access_denied`. Check that `state` is the one you sent.
4. Within 5 minutes, exchange the code:

```bash
curl https://YOUR-BRO-APP/api/oauth2/token \
  -u "CLIENT_ID:CLIENT_SECRET" \
  -d grant_type=authorization_code \
  -d code=CODE \
  -d redirect_uri=https://example.com/callback
```

```json
{
  "access_token": "q8…",
  "token_type": "Bearer",
  "expires_in": 604800,
  "refresh_token": "Lm…",
  "scope": "identify"
}
```

Access tokens last a week. To get a new one, send `grant_type=refresh_token` with the `refresh_token`. Each refresh token works once and lasts 90 days, so keep the new one you get.

PKCE works, with `code_challenge_method=S256`. Apps that can't keep a secret, such as phone apps and pages without a server, should turn on **Public client**. They leave out the secret and have to use PKCE.

### Scopes

| Scope | What it allows, with `Authorization: Bearer ACCESS_TOKEN` |
|---|---|
| `identify` | `GET /api/me`: the person's `id`, `username`, `displayName`, `avatarUrl`, `bannerUrl`, `pronouns` and `bio` |
| `email` | Adds `email` to that, which is `null` if they haven't confirmed one. Needs `identify` too. |
| `servers` | `GET /api/me/servers`: each server's `id`, `name`, `iconUrl` and their `role` |
| `friends` | `GET /api/friends`: their friends |
| `servers.join` | Lets your bot add them to a server where it's an admin, with `PUT /api/servers/:id/members/:userId` and their `accessToken` in the body. Uses the bot's token. |
| `bot` | Adds the bot to a server they pick. Add `role=admin` to ask for it to be an admin. Needs no redirect when it's the only scope. |
| `webhook` | Makes a webhook in a channel they pick. The token reply has it in `webhook`, with its `url`. |

`GET /api/oauth2/me` works with any access token, and tells you its `app`, `scopes`, `expiresAt` and `user`.

People can take back access at any time under **Settings**, then **Apps**.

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

A message with buttons has `components`. An answer that only one person can see has `onlyYou` set to `true`. An answer to a button, menu, form or menu command has `usedBy`, with the `userId` and the `name` of what they used.

A forwarded message has `forwarded` set to the `authorId` and `name` of whoever first wrote it. `authorId` is `null` if that was a webhook.

Every server's own emoji are in the `emojis` list of the [ready event](#gateway), and anyone can use them anywhere. Write one as `:name:` in a message, or use that as the emoji in a reaction.

Ordinary emoji can be written as codes too, with the same names Discord uses, such as `:joy:`, `:flag_cw:` or `:wave_tone3:`. They turn into the emoji itself when the message is sent.

| Request | What it does |
|---|---|
| `GET channels/:id/messages` | The latest 50, oldest first, with `hasBefore` and `hasAfter`. Add `?before=`, `?after=` or `?around=` with a message ID to move through history. |
| `POST channels/:id/messages` | Send one. Takes `content`, `embeds`, [`components`](#buttons-and-menus), `replyTo` (a message ID) and `attachments` (a list of upload IDs, up to 10). To forward a message instead, send only `forward`, with its `channelId` and `messageId`. |
| `GET channels/:id/messages/:mid` | Get one |
| `PATCH channels/:id/messages/:mid` | Edit the bot's own. Takes `content`, `embeds` and `components`. |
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
| `GET users/:id` | One person |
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
| `interaction_create` | Someone used your app. See [interactions](#interactions). | An interaction |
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
| `\*` | The mark itself, with no formatting |
| `- item` or `1. item` | A list |
| `[text](https://example.com)` | A link |
| `\|\|secret\|\|` | A spoiler, hidden until someone clicks it |
