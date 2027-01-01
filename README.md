<img src="web/public/icon.svg" width="72" alt="">

# Bro app

Chat, voice and video calls, and screen sharing for a small group. It runs on your own free Cloudflare account, in the browser and as apps for Windows, macOS, Linux, Android and iOS.

- Servers with text and voice channels, plus direct and group messages
- Calls with camera, screen sharing (up to 640p), per-person volume and push-to-talk
- Replies (swipe a message left on a phone), reactions, pins, forwarding, mentions, search, formatting and unread counts
- Profiles with banners, pronouns and statuses, friends with private nicknames and notes, and custom emoji that work everywhere
- Files up to 50 MB (the phone apps shrink larger videos to fit), pictures shown from their links, and a GIF picker with favorites
- A Developer Panel at `/developers/` for bots, slash commands, buttons and forms, and logging in to other websites with Bro app (OAuth2), described in the [API docs](docs/API.md)

## Set it up

1. Add the [secrets](#secrets) under **Settings → Secrets and variables → Actions**.
2. Push to `main`. The **Deploy** workflow puts Bro app on Cloudflare and shows its address in the run's summary.
3. Open that address, choose **Open app**, and create the first account with your `OWNER_SETUP_CODE`. That account owns the app.
4. Invite people from your server's menu. Accounts can only be made with an invite.

To publish the installable apps, open **Actions → Release → Run workflow** and enter a version such as `v0.1.1`. Pushing a tag with that name works too. It builds every app, and the landing page links to the newest release.

## Secrets

| Secret | What it's for |
|---|---|
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Deploying |
| `OWNER_SETUP_CODE` | Creating the first account |
| `IMGFLY_API_KEY` | Images, stored on imgfly.me. They're sent through IDrive e2 and moved over in the background, and stay on IDrive e2 if imgfly.me won't take them. |
| `E2_ENDPOINT`, `E2_REGION`, `E2_BUCKET`, `E2_ACCESS_KEY_ID`, `E2_SECRET_ACCESS_KEY` | Every other file, stored on IDrive e2 |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | Cloudflare's call relay, for networks that block direct calls |
| `SMTP_SERVER`, `SMTP_EMAIL`, `SMTP_PASSWORD` | Password reset emails. `SMTP_SERVER` can include a port, such as `smtp.example.com:587`. |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Signing updates for the desktop apps. The public half is in `desktop/src-tauri/tauri.conf.json`. |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD` | Signing the Android app. The key's alias must be `bro`. |

Optional:

| Secret | What it's for |
|---|---|
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Push notifications in browsers. Make a pair with `npx web-push generate-vapid-keys`. |
| `GOOGLE_SERVICES_JSON`, `FIREBASE_SERVICE_ACCOUNT_JSON` | Push notifications on Android, for the package `app.bro.client` |
| `KLIPY_API_KEY` | Finding GIFs with KLIPY. Everyone who signs in gets this key, because KLIPY only takes searches straight from people's devices. A testing key does 100 searches an hour. |
| `METERED_DOMAIN`, `METERED_API_KEY` | A Metered relay instead of Cloudflare's |

If you use your own domain, set the repository **variable** `BRO_URL` to its address so the apps connect there.

## How it fits together

| Folder | What's in it |
|---|---|
| `worker` | The backend: one Cloudflare Worker, and one Durable Object holding the database and live connections |
| `web` | The app, landing page, docs page and Developer Panel |
| `desktop` | The Tauri app |
| `mobile/ios` | The iPhone and iPad app, in Swift. `project.yml` becomes an Xcode project with XcodeGen. |
| `mobile/android` | The Android app, in Kotlin |
| `shared` | Types used by both the backend and the app |

Calls go directly between people, and through the relay only when that isn't possible.

## Phone apps

- **Android** checks each release's `release.txt` when it opens. If there's a newer version, it downloads the APK and asks to install it. The first time, Android asks you to allow installs from Bro app.
- **iPhone** calls use Apple's call screen. Without a paid Apple developer account they only ring while the app is running, which the "Keep running for calls" setting takes care of.
- **iPhone** screen sharing runs in an app extension. When you sideload the IPA, keep its app extensions, or the share button won't work.

## Work on it

You need Node.js 24. Put `OWNER_SETUP_CODE=anything` in `worker/.dev.vars`, plus any storage secrets you want to try.

```bash
npm install
```

```bash
npm run dev
```

Then open `http://localhost:8787`. For live reloading, also run `npm run dev:web` and use port 5173.

```bash
npm run typecheck && npm test
```

## Sound credits

The sounds in `web/src/assets/sounds` come from Freesound. They were converted to MP3 and had their volume adjusted. The app shows these credits in **Settings → Look and sound**.

| File | Sound | License |
|---|---|---|
| `message.mp3` | [UI Notify New Message V02](https://freesound.org/people/zenosounds/sounds/885455/) by zenosounds | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| `join.mp3` | [UI Notify Quest Update V03](https://freesound.org/people/zenosounds/sounds/885459/) by zenosounds | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| `leave.mp3` | [UI Notify Quest Update V02](https://freesound.org/people/zenosounds/sounds/885458/) by zenosounds | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| `mute.mp3`, and `unshare.mp3` pitched up | [UI Notify New Friend V01](https://freesound.org/people/zenosounds/sounds/885450/) by zenosounds | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| `unmute.mp3`, and `share.mp3` pitched up | [UI Notify New Friend V02](https://freesound.org/people/zenosounds/sounds/885451/) by zenosounds | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| `ring.mp3` | [ringtone2.wav](https://freesound.org/people/lunarrrs/sounds/650311/) by lunarrrs | [CC0](https://creativecommons.org/publicdomain/zero/1.0/) |

## Emoji credits

The emoji are [Twemoji](https://github.com/jdecked/twemoji) by Twitter and its contributors, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). They were made into fonts for the website and apps.
