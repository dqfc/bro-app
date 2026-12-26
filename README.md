<img src="web/public/icon.svg" width="72" alt="">

# Bro app

Chat, voice and video calls, and screen sharing for a small group. It runs on your own free Cloudflare account, in the browser and as apps for Windows, macOS, Linux, Android and iOS.

- Servers with text and voice channels, plus direct and group messages
- Calls with camera, screen sharing (up to 640p), per-person volume and push-to-talk
- Replies, reactions, pins, mentions, search, formatting and unread counts
- Files up to 50 MB
- Bots, slash commands and webhooks, described in the [API docs](docs/API.md)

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
| `FREEIMAGE_API_KEY` | Images, stored on freeimage.host |
| `E2_ENDPOINT`, `E2_REGION`, `E2_BUCKET`, `E2_ACCESS_KEY_ID`, `E2_SECRET_ACCESS_KEY` | Every other file, stored on IDrive e2 |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | Cloudflare's call relay, for networks that block direct calls |
| `SMTP_SERVER`, `SMTP_EMAIL`, `SMTP_PASSWORD` | Password reset emails. `SMTP_SERVER` can include a port, such as `smtp.example.com:587`. |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD` | Signing the Android app. The key's alias must be `bro`. |

Optional:

| Secret | What it's for |
|---|---|
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Push notifications in browsers. Make a pair with `npx web-push generate-vapid-keys`. |
| `GOOGLE_SERVICES_JSON`, `FIREBASE_SERVICE_ACCOUNT_JSON` | Push notifications on Android, for the package `app.bro.client` |
| `METERED_DOMAIN`, `METERED_API_KEY` | A Metered relay instead of Cloudflare's |

If you use your own domain, set the repository **variable** `BRO_URL` to its address so the apps connect there.

## How it fits together

| Folder | What's in it |
|---|---|
| `worker` | The backend: one Cloudflare Worker, and one Durable Object holding the database and live connections |
| `web` | The app, landing page and docs page |
| `desktop` | The Tauri app |
| `mobile` | The Capacitor apps |
| `shared` | Types used by both the backend and the app |

Calls go directly between people, and through the relay only when that isn't possible.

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
