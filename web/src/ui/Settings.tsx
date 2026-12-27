import { useEffect, useState } from "react";
import type { StorageInfo, User } from "../../../shared/protocol";
import { api, errorText } from "../api";
import { formatBytes, mediaUrl } from "../media";
import { askToNotify } from "../notifications";
import { apiBase, isDesktop, isTouch } from "../platform";
import { logout } from "../socket";
import { canManage, openModal, set, setPrefs, toast, useStore, type Prefs } from "../store";
import { checkForUpdates, useUpdates } from "../updates";
import { voice } from "../voice";
import { keyName } from "./Call";
import { ImagePicker } from "./ImagePicker";
import { attempt, Avatar, Button, copy, ErrorText, Field, Toggle, useAction } from "./kit";
import { TabbedDialog } from "./Tabs";

export function Settings({ tab, onClose }: { tab?: string; onClose: () => void }) {
  const owner = useStore((s) => !!s.me?.isAppOwner);
  const updates = useUpdates((s) => s.able);
  return (
    <TabbedDialog
      title="Settings"
      initial={tab}
      onClose={onClose}
      tabs={{
        Profile: <Profile />,
        Account: <Account />,
        "Voice and video": <VoiceSettings />,
        "Look and sound": <Look />,
        Bots: <Bots />,
        ...(updates ? { Updates: <Updates close={onClose} /> } : {}),
        ...(owner ? { People: <People />, Storage: <Storage /> } : {}),
      }}
    />
  );
}

function Updates({ close }: { close: () => void }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <p className="muted">Bro app updates itself whenever it opens.</p>
      <ErrorText>{error}</ErrorText>
      <Button
        busy={busy}
        onClick={() =>
          void run(async () => {
            await checkForUpdates();
            // The prompt is behind this window.
            if (useUpdates.getState().version) close();
          })
        }
      >
        Check for updates
      </Button>
    </>
  );
}

function Profile() {
  const me = useStore((s) => s.me)!;
  const { busy, error, run } = useAction();
  return (
    <>
      <ImagePicker
        what="banner"
        current={me.bannerUrl ? <img className="banner" src={mediaUrl(me.bannerUrl)} alt="Your banner" /> : null}
        path="me"
        field="bannerFileId"
        hasImage={!!me.bannerUrl}
      />
      <ImagePicker current={<Avatar user={me} size={72} />} path="me" field="avatarFileId" hasImage={!!me.avatarUrl} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const d = Object.fromEntries(new FormData(e.currentTarget));
          void run(async () => {
            await api("PATCH", "me", d);
            toast("Profile saved");
          });
        }}
      >
        <Field label="Display name">
          <input className="input" name="displayName" required maxLength={32} defaultValue={me.displayName} />
        </Field>
        <Field label="Pronouns">
          <input className="input" name="pronouns" maxLength={40} defaultValue={me.pronouns} placeholder="they/them" />
        </Field>
        <Field label="Status">
          <input className="input" name="statusText" maxLength={100} defaultValue={me.statusText} placeholder="What you're up to" />
        </Field>
        <Field label="About me">
          <textarea className="input" name="bio" rows={3} maxLength={300} defaultValue={me.bio} />
        </Field>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" look="primary" busy={busy}>
          Save profile
        </Button>
      </form>
    </>
  );
}

function Account() {
  const me = useStore((s) => s.me)!;
  const email = useStore((s) => s.email);
  const emailEnabled = useStore((s) => s.emailEnabled);
  const mail = useAction();
  const pw = useAction();
  const [sentTo, setSentTo] = useState("");
  return (
    <>
      <p>
        Your username is <strong>@{me.username}</strong>
      </p>
      {(emailEnabled || email) && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const d = Object.fromEntries(new FormData(form)) as Record<string, string>;
            void mail.run(async () => {
              const res = await api<{ sent?: boolean }>("POST", "me/email", d);
              setSentTo(res.sent ? d.email! : "");
              if (!res.sent) set({ email: null });
              form.reset();
            });
          }}
        >
          <h3>Email</h3>
          <p className="muted">
            {email ? `${email} is confirmed. You can reset your password with it.` : "Add an email so you can reset your password if you forget it. Only you can see it."}
          </p>
          <div className="two">
            <Field label={email ? "New email" : "Email"} hint={email ? "Leave empty to remove it" : undefined}>
              <input className="input" name="email" type="email" required={!email} maxLength={254} autoComplete="email" />
            </Field>
            <Field label="Your password">
              <input className="input" name="password" type="password" required autoComplete="current-password" />
            </Field>
          </div>
          {sentTo && <p role="status">Check {sentTo} for a link to confirm it.</p>}
          <ErrorText>{mail.error}</ErrorText>
          <Button type="submit" busy={mail.busy}>
            {email ? "Change email" : "Add email"}
          </Button>
        </form>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const d = Object.fromEntries(new FormData(form));
          void pw.run(async () => {
            await api("POST", "me/password", d);
            form.reset();
            toast("Password changed. Your other devices were logged out.");
          });
        }}
      >
        <h3>Password</h3>
        <div className="two">
          <Field label="Current password">
            <input className="input" name="current" type="password" required autoComplete="current-password" />
          </Field>
          <Field label="New password">
            <input className="input" name="next" type="password" required minLength={8} maxLength={200} autoComplete="new-password" />
          </Field>
        </div>
        <ErrorText>{pw.error}</ErrorText>
        <Button type="submit" busy={pw.busy}>
          Change password
        </Button>
      </form>
      <h3>This device</h3>
      <div className="two">
        <Button onClick={() => openModal({ kind: "accounts" })}>Switch account</Button>
        <Button onClick={() => void logout()}>Log out</Button>
      </div>
    </>
  );
}

function VoiceSettings() {
  const prefs = useStore((s) => s.prefs);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [listening, setListening] = useState(false);
  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) return;
    const refresh = () => void md.enumerateDevices().then(setDevices, () => {});
    refresh();
    md.addEventListener("devicechange", refresh);
    return () => md.removeEventListener("devicechange", refresh);
  }, []);
  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setListening(false);
      if (e.code === "Escape") return;
      setPrefs({ pttKey: e.code });
      void voice.bindPushToTalk();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [listening]);

  const change = (patch: Partial<Prefs>) => {
    setPrefs(patch);
    if ("micId" in patch || "noiseSuppression" in patch || "echoCancellation" in patch) void voice.refreshMic();
    if ("inputMode" in patch) void voice.bindPushToTalk();
  };
  const options = (kind: MediaDeviceKind) =>
    devices
      .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== "default")
      .map((d, i) => (
        <option key={d.deviceId} value={d.deviceId}>
          {d.label || `Device ${i + 1}`}
        </option>
      ));
  const speakers = options("audiooutput");
  return (
    <>
      <Field label="Microphone" hint={devices.some((d) => d.label) ? undefined : "Names appear once you've joined a call"}>
        <select className="input" value={prefs.micId} onChange={(e) => change({ micId: e.target.value })}>
          <option value="">System default</option>
          {options("audioinput")}
        </select>
      </Field>
      {"setSinkId" in HTMLMediaElement.prototype && speakers.length > 0 && (
        <Field label="Speaker">
          <select className="input" value={prefs.speakerId} onChange={(e) => change({ speakerId: e.target.value })}>
            <option value="">System default</option>
            {speakers}
          </select>
        </Field>
      )}
      <Toggle label="Reduce background noise" checked={prefs.noiseSuppression} onChange={(v) => change({ noiseSuppression: v })} />
      <Toggle label="Cancel echo" checked={prefs.echoCancellation} onChange={(v) => change({ echoCancellation: v })} />
      {!isTouch && (
        <>
          <Toggle
            label="Push to talk"
            hint={
              isDesktop
                ? "Your mic only opens while you hold a key, even when another window is in front. Pick a key you don't type with."
                : "Your mic only opens while you hold a key. In a browser this needs Bro app to be in front; the desktop app doesn't."
            }
            checked={prefs.inputMode === "ptt"}
            onChange={(v) => change({ inputMode: v ? "ptt" : "voice" })}
          />
          {prefs.inputMode === "ptt" && (
            <Field label="Key">
              <Button onClick={() => setListening(true)}>{listening ? "Press a key, or Escape to cancel" : keyName(prefs.pttKey)}</Button>
            </Field>
          )}
        </>
      )}
    </>
  );
}

/** The licenses ask for this to be shown wherever the sounds are used. */
const SOUNDS = [
  { use: "Messages", title: "UI Notify New Message V02", by: "zenosounds", id: 885455 },
  { use: "Joining a call", title: "UI Notify Quest Update V03", by: "zenosounds", id: 885459 },
  { use: "Leaving a call", title: "UI Notify Quest Update V02", by: "zenosounds", id: 885458 },
  { use: "Muting, camera off and (higher) sharing ends", title: "UI Notify New Friend V01", by: "zenosounds", id: 885450 },
  { use: "Unmuting, camera on and (higher) sharing starts", title: "UI Notify New Friend V02", by: "zenosounds", id: 885451 },
  { use: "Ringing", title: "ringtone2.wav", by: "lunarrrs", id: 650311, cc0: true },
];

function SoundCredits() {
  return (
    <section>
      <h3>Sound credits</h3>
      <ul className="credits">
        {SOUNDS.map((s) => (
          <li key={s.id}>
            {s.use}:{" "}
            <a href={`https://freesound.org/people/${s.by}/sounds/${s.id}/`} target="_blank" rel="noopener noreferrer">
              {s.title}
            </a>{" "}
            by {s.by},{" "}
            <a
              href={s.cc0 ? "https://creativecommons.org/publicdomain/zero/1.0/" : "https://creativecommons.org/licenses/by/4.0/"}
              target="_blank"
              rel="noopener noreferrer"
            >
              {s.cc0 ? "CC0" : "CC BY 4.0"}
            </a>
          </li>
        ))}
      </ul>
      <p className="muted">From Freesound. Converted to MP3, with the volume adjusted.</p>
      <h3>Emoji credits</h3>
      <p className="muted">
        <a href="https://github.com/jdecked/twemoji" target="_blank" rel="noopener noreferrer">
          Twemoji
        </a>{" "}
        by Twitter and its contributors,{" "}
        <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">
          CC BY 4.0
        </a>
        . Made into a font.
      </p>
    </section>
  );
}

function Look() {
  const prefs = useStore((s) => s.prefs);
  const [asked, setAsked] = useState("");
  return (
    <>
      <Field label="Theme">
        <select className="input" value={prefs.theme} onChange={(e) => setPrefs({ theme: e.target.value as Prefs["theme"] })}>
          <option value="system">Match my device</option>
          <option value="dark">Dark</option>
          <option value="night">Night</option>
          <option value="light">Light</option>
        </select>
      </Field>
      <Toggle label="Play sounds" hint="For messages, calls and muting" checked={prefs.sounds} onChange={(sounds) => setPrefs({ sounds })} />
      <Toggle
        label="Show notifications"
        hint="For direct messages, mentions and calls"
        checked={prefs.desktopNotifications}
        onChange={(desktopNotifications) => setPrefs({ desktopNotifications })}
      />
      <Button
        onClick={() =>
          askToNotify().then(
            (ok) => setAsked(ok ? "This device can now notify you." : "Notifications are blocked here. Allow them for Bro app in your browser or system settings."),
            (err) => setAsked(errorText(err)),
          )
        }
      >
        Allow notifications on this device
      </Button>
      {asked && <p role="status">{asked}</p>}
      <SoundCredits />
    </>
  );
}

function Bots() {
  const users = useStore((s) => s.users);
  const servers = useStore((s) => s.servers);
  const me = useStore((s) => s.me)!;
  const bots = Object.values(users).filter((u) => u.botOwnerId === me.id && !u.disabled);
  const { busy, error, run } = useAction();
  const [token, setToken] = useState<{ name: string; value: string } | null>(null);
  const mine = servers.filter((s) => canManage(s.id));
  return (
    <>
      <p className="muted">
        A bot is an account your own program controls. It can read and send messages, react, and offer slash commands.{" "}
        <a href={`${apiBase()}/docs/#bots`} target="_blank" rel="noopener noreferrer">
          Read the API docs
        </a>
      </p>
      {token && (
        <Field label={`Token for ${token.name}`} hint="Copy it now, because it won't be shown again. Anyone who has it controls the bot.">
          <span className="input-row">
            <input className="input mono" readOnly value={token.value} onFocus={(e) => e.target.select()} />
            <Button look="primary" onClick={() => copy(token.value, "Token copied")}>
              Copy
            </Button>
          </span>
        </Field>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const d = Object.fromEntries(new FormData(form));
          void run(async () => {
            const made = await api<{ bot: User; token: string }>("POST", "bots", d);
            setToken({ name: made.bot.displayName, value: made.token });
            form.reset();
          });
        }}
      >
        <div className="two">
          <Field label="Bot username">
            <input className="input" name="username" required maxLength={24} autoCapitalize="none" spellCheck={false} placeholder="dicebot" />
          </Field>
          <Field label="Display name">
            <input className="input" name="displayName" maxLength={32} placeholder="Dice" />
          </Field>
        </div>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" look="primary" busy={busy}>
          Create bot
        </Button>
      </form>
      <ul className="rows tall">
        {bots.map((b) => {
          const missing = mine.filter((s) => !s.members.some((m) => m.userId === b.id));
          return (
            <li key={b.id}>
              <ImagePicker current={<Avatar user={b} size={40} presence />} path={`bots/${b.id}`} field="avatarFileId" hasImage={!!b.avatarUrl} />
              <span className="grow-1">
                {b.displayName}
                <small>@{b.username}</small>
              </span>
              {missing.length > 0 && (
                <select
                  className="input slim"
                  value=""
                  aria-label={`Add ${b.displayName} to a server`}
                  onChange={(e) => void attempt(api("POST", `servers/${e.target.value}/bots`, { botId: b.id }).then(() => toast(`${b.displayName} was added`)))}
                >
                  <option value="" disabled>
                    Add to server
                  </option>
                  {missing.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
              <Button
                onClick={() =>
                  run(async () => {
                    const { token: value } = await api<{ token: string }>("POST", `bots/${b.id}/token`, {});
                    setToken({ name: b.displayName, value });
                  })
                }
              >
                New token
              </Button>
              <Button
                onClick={() =>
                  openModal({
                    kind: "confirm",
                    title: `Delete ${b.displayName}?`,
                    body: "Its token stops working and it leaves every server. Its messages stay.",
                    action: "Delete bot",
                    run: () => api("DELETE", `bots/${b.id}`),
                  })
                }
              >
                Delete
              </Button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function People() {
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me)!;
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  const people = Object.values(users).filter((u) => !u.isBot);
  return (
    <>
      <p className="muted">Everyone with an account. You're the only one who can see this page.</p>
      {link && (
        <Field label={`Reset link for ${link.name}`} hint="Send it to them privately. It works once, for a day.">
          <span className="input-row">
            <input className="input" readOnly value={link.url} onFocus={(e) => e.target.select()} />
            <Button look="primary" onClick={() => copy(link.url, "Reset link copied")}>
              Copy
            </Button>
          </span>
        </Field>
      )}
      <ul className="rows">
        {people.map((u) => (
          <li key={u.id}>
            <Avatar user={u} size={34} presence />
            <span className="grow-1">
              {u.displayName}
              <small>
                @{u.username}
                {u.disabled && ", turned off"}
              </small>
            </span>
            {u.id !== me.id && (
              <>
                {!u.disabled && (
                  <Button
                    onClick={() =>
                      attempt(
                        api<{ token: string }>("POST", `admin/users/${u.id}/reset`, {}).then(({ token }) =>
                          setLink({ name: u.displayName, url: `${apiBase()}/app/#/reset/${token}` }),
                        ),
                      )
                    }
                  >
                    Reset password
                  </Button>
                )}
                <Button
                  onClick={() => {
                    const run = () => api("PATCH", `admin/users/${u.id}`, { disabled: !u.disabled });
                    if (u.disabled) return void attempt(run());
                    openModal({
                      kind: "confirm",
                      title: `Turn off ${u.displayName}'s account?`,
                      body: "They'll be logged out everywhere, and their bots will stop. You can turn it back on.",
                      action: "Turn off account",
                      run,
                    });
                  }}
                >
                  {u.disabled ? "Turn on" : "Turn off"}
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function Storage() {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => void run(async () => setInfo(await api("GET", "admin/storage"))), []);
  if (!info) return error ? <ErrorText>{error}</ErrorText> : <p className="muted">Loading</p>;
  const save = (patch: Partial<StorageInfo>) => {
    const next = { ...info, ...patch };
    setInfo(next);
    void run(() => api("PATCH", "admin/storage", { cleanupDays: next.cleanupDays, cleanupMinMb: next.cleanupMinMb }));
  };
  return (
    <>
      <h3>IDrive e2</h3>
      <meter className="meter" min={0} max={info.limitBytes} high={info.limitBytes * 0.85} value={info.usedBytes} aria-label="Storage used" />
      <p>
        {formatBytes(info.usedBytes)} of {formatBytes(info.limitBytes)} used by {info.fileCount} files.
      </p>
      {info.imageHost && (
        <p className="muted">
          Another {info.imageHostCount} images are on {info.imageHost} and don't count towards this.
        </p>
      )}
      {info.imageHostProblem && (
        <p className="error">{info.imageHost} is refusing new images, so they're saved here instead. It said: {info.imageHostProblem}</p>
      )}
      <h3>Automatic clean-up</h3>
      <div className="two">
        <Field label="Delete old files from messages">
          <select className="input" value={info.cleanupDays} onChange={(e) => save({ cleanupDays: Number(e.target.value) })}>
            <option value={0}>Never</option>
            <option value={30}>After 30 days</option>
            <option value={90}>After 90 days</option>
            <option value={180}>After 6 months</option>
            <option value={365}>After a year</option>
          </select>
        </Field>
        <Field label="Only files bigger than">
          <select className="input" value={info.cleanupMinMb} disabled={!info.cleanupDays} onChange={(e) => save({ cleanupMinMb: Number(e.target.value) })}>
            <option value={0}>Any size</option>
            <option value={5}>5 MB</option>
            <option value={10}>10 MB</option>
            <option value={25}>25 MB</option>
          </select>
        </Field>
      </div>
      <p className="muted">Runs once a day. Messages stay, but their deleted files can't be recovered.</p>
      <ErrorText>{error}</ErrorText>
      {busy && <p className="muted">Saving</p>}
    </>
  );
}
