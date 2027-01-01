import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { APP_EVENTS, SCOPES, type AppEvent, type Application, type Scope } from "../../../shared/protocol";
import { api, errorText, uploadFile } from "../api";
import { mediaUrl } from "../media";
import { toast, useStore } from "../store";
import { ImagePicker, PICTURES } from "../ui/ImagePicker";
import { attempt, Avatar, Button, copy, ErrorText, Field, IconButton, Picture, Toggle, useAction } from "../ui/kit";
import { Logo } from "../ui/Logo";
import { Ask, start, SwitchAccount, type Question } from "./shell";

/** /developers, where people make and look after their applications. */

interface TabProps {
  app: Application;
  /** Changes something and shows the result. */
  change: (method: string, path: string, body?: unknown) => Promise<void>;
  ask: (q: Question) => void;
  onApp: (app: Application) => void;
  onGone: () => void;
}
const TABS: Record<string, (p: TabProps) => ReactNode> = {
  General: GeneralTab,
  Installation: InstallTab,
  OAuth2: OAuthTab,
  Bot: BotTab,
  Commands: CommandsTab,
  Emoji: EmojiTab,
  Events: EventsTab,
  Servers: ServersTab,
  Team: TeamTab,
};

const readHash = () => location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);

function Panel() {
  const [apps, setApps] = useState<Application[] | null>(null);
  const [problem, setProblem] = useState("");
  const [[appId, tab], setPlace] = useState(readHash);
  const [question, setQuestion] = useState<Question | null>(null);

  useEffect(() => {
    api<Application[]>("GET", "apps").then(setApps, (err) => setProblem(errorText(err)));
    const onHash = () => setPlace(readHash());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const app = apps?.find((a) => a.id === appId);
  const onApp = (next: Application) => setApps((all) => (all!.some((a) => a.id === next.id) ? all!.map((a) => (a.id === next.id ? next : a)) : [...all!, next]));
  const open = Object.hasOwn(TABS, tab ?? "") ? tab! : "General";
  const Tab = TABS[open]!;

  return (
    <div className="dev">
      <header className="dev-head">
        <a href="#/" className="dev-brand">
          <Logo size={32} /> Developer Panel
        </a>
        <nav>
          <a href="/docs/">API docs</a>
          <a href="/app/">Open app</a>
          <SwitchAccount />
        </nav>
      </header>
      {problem ? (
        <p className="error dev-main" role="alert">
          {problem}
        </p>
      ) : !apps ? (
        <p className="muted dev-main">Loading</p>
      ) : !app ? (
        <Apps
          apps={apps}
          onMade={(made) => {
            onApp(made);
            location.hash = `/${made.id}`;
          }}
        />
      ) : (
        <div className="dev-grid">
          <nav className="dev-tabs" aria-label={app.name}>
            <a href="#/" className="back">
              <ArrowLeft aria-hidden /> All apps
            </a>
            {Object.keys(TABS).map((t) => (
              <a key={t} href={`#/${app.id}/${t}`} aria-current={t === open ? "page" : undefined}>
                {t}
              </a>
            ))}
          </nav>
          <main className="dev-main" key={app.id + open}>
            <h1>
              {app.name} <small>{open}</small>
            </h1>
            <Tab
              app={app}
              onApp={onApp}
              ask={setQuestion}
              change={async (method, path, body) => onApp(await api<Application>(method, `apps/${app.id}${path}`, body))}
              onGone={() => {
                setApps(apps.filter((a) => a.id !== app.id));
                location.hash = "/";
              }}
            />
          </main>
        </div>
      )}
      {question && <Ask question={question} onClose={() => setQuestion(null)} />}
    </div>
  );
}

function Apps({ apps, onMade }: { apps: Application[]; onMade: (app: Application) => void }) {
  const { busy, error, run } = useAction();
  return (
    <main className="dev-main">
      <h1>Applications</h1>
      <p className="muted">
        An application lets your own program use Bro app. Each one has a bot, and can let people log in to your website with their account.
      </p>
      {apps.length > 0 && (
        <ul className="app-grid">
          {apps.map((a) => (
            <li key={a.id}>
              <a href={`#/${a.id}`}>
                <AppIcon app={a} />
                <strong>{a.name}</strong>
                <small>{a.servers.length === 1 ? "1 server" : `${a.servers.length} servers`}</small>
              </a>
            </li>
          ))}
        </ul>
      )}
      <form
        className="panel-box"
        onSubmit={(e) => {
          e.preventDefault();
          const d = Object.fromEntries(new FormData(e.currentTarget));
          void run(async () => onMade(await api<Application>("POST", "apps", d)));
        }}
      >
        <Field label="New application">
          <span className="input-row">
            <input className="input" name="name" required maxLength={32} placeholder="Its name" />
            <Button type="submit" look="primary" busy={busy}>
              <Plus aria-hidden /> Create
            </Button>
          </span>
        </Field>
        <ErrorText>{error}</ErrorText>
      </form>
    </main>
  );
}

const AppIcon = ({ app }: { app: Application }) => <Picture id={app.id} name={app.name} url={app.iconUrl ?? app.bot.avatarUrl} className="app-icon" />;

// ------------------------------------------------------------------- pieces

function Box({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel-box">
      <h2>{title}</h2>
      {hint && <p className="muted">{hint}</p>}
      {children}
    </section>
  );
}

/** A form that saves all of its fields at once. */
function SaveForm({ save, children }: { save: (d: Record<string, string>) => Promise<unknown>; children: ReactNode }) {
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void run(async () => {
      await save(d);
      toast("Saved");
    });
  };
  return (
    <form onSubmit={submit}>
      {children}
      <ErrorText>{error}</ErrorText>
      <Button type="submit" look="primary" busy={busy}>
        Save
      </Button>
    </form>
  );
}

function CopyField({ label, value, hint }: { label: string; value: string; hint?: ReactNode }) {
  return (
    <Field label={label} hint={hint}>
      <span className="input-row">
        <input className="input mono" readOnly value={value} onFocus={(e) => e.target.select()} />
        <Button onClick={() => copy(value, `${label} copied`)}>Copy</Button>
      </span>
    </Field>
  );
}

/** A secret that's shown once, and can be replaced. */
function Secret({ label, field, app, exists, warning, ask }: { label: string; field: "token" | "secret"; app: Application; exists: boolean; warning: string; ask: TabProps["ask"] }) {
  const [value, setValue] = useState("");
  const make = async () => setValue((await api<Record<string, string>>("POST", `apps/${app.id}/${field}`, {}))[field]!);
  return value ? (
    <CopyField label={label} value={value} hint="Copy it now, because it won't be shown again. Keep it secret." />
  ) : (
    <div>
      <p className="field-label">{label}</p>
      <p className="hint">{exists ? "It's hidden. If you've lost it, make a new one." : "There isn't one yet."}</p>
      <Button onClick={() => (exists ? ask({ title: `Make a new ${label.toLowerCase()}?`, body: warning, action: "Make a new one", run: make }) : void attempt(make()))}>
        {exists ? "New" : "Create"} {label.toLowerCase()}
      </Button>
    </div>
  );
}

function Checks<K extends string>({ options, chosen, onChange }: { options: Record<K, string>; chosen: K[]; onChange: (next: K[]) => void }) {
  return (
    <div className="checks">
      {(Object.keys(options) as K[]).map((k) => (
        <label className="check" key={k}>
          <input type="checkbox" checked={chosen.includes(k)} onChange={(e) => onChange(e.target.checked ? [...chosen, k] : chosen.filter((x) => x !== k))} />
          <span>
            <code>{k}</code> {options[k]}
          </span>
        </label>
      ))}
    </div>
  );
}

const installLink = (app: Application) => `${location.origin}/oauth2/authorize/?client_id=${app.id}`;

// --------------------------------------------------------------------- tabs

function GeneralTab({ app, change, ask, onApp, onGone }: TabProps) {
  const me = useStore((s) => s.me)!;
  return (
    <>
      <Box title="About" hint="People see this when they authorize your app.">
        <ImagePicker current={<AppIcon app={app} />} path={`apps/${app.id}`} field="iconFileId" hasImage={!!app.iconUrl} onSaved={(a) => onApp(a as Application)} />
        <SaveForm save={(d) => change("PATCH", "", { ...d, tags: d.tags!.split(",").map((t) => t.trim()).filter(Boolean) })}>
          <Field label="Name">
            <input className="input" name="name" required maxLength={32} defaultValue={app.name} />
          </Field>
          <Field label="Description">
            <textarea className="input" name="description" rows={3} maxLength={400} defaultValue={app.description} />
          </Field>
          <Field label="Tags" hint="Up to 5, with commas between them">
            <input className="input" name="tags" defaultValue={app.tags.join(", ")} placeholder="music, games" />
          </Field>
          <Field label="Terms of service link">
            <input className="input" name="termsUrl" type="url" defaultValue={app.termsUrl ?? ""} placeholder="https://example.com/terms" />
          </Field>
          <Field label="Privacy policy link">
            <input className="input" name="privacyUrl" type="url" defaultValue={app.privacyUrl ?? ""} placeholder="https://example.com/privacy" />
          </Field>
        </SaveForm>
      </Box>
      <Box title="Keys">
        <CopyField label="Application ID" value={app.id} hint="Also the client ID for OAuth2, and the bot's user ID" />
        <CopyField label="Public key" value={app.publicKey} hint="For checking that requests to your addresses come from Bro app" />
      </Box>
      <Box
        title="Interactions address"
        hint="Optional. Commands, buttons and forms are sent here instead of over the gateway, so the bot doesn't have to stay connected. Saving checks that it answers pings and turns away bad signatures."
      >
        <SaveForm save={(d) => change("PATCH", "", d)}>
          <Field label="Address">
            <input className="input" name="interactionsUrl" type="url" defaultValue={app.interactionsUrl ?? ""} placeholder="https://example.com/interactions" />
          </Field>
        </SaveForm>
      </Box>
      {app.ownerId === me.id && (
        <Box title="Delete application" hint="Its token and everyone's logins stop working, and the bot leaves every server. Its messages stay.">
          <Button
            look="danger"
            onClick={() =>
              ask({
                title: `Delete ${app.name}?`,
                body: "This can't be undone.",
                action: "Delete application",
                run: async () => {
                  await api("DELETE", `apps/${app.id}`);
                  onGone();
                },
              })
            }
          >
            Delete application
          </Button>
        </Box>
      )}
    </>
  );
}

function InstallTab({ app, change }: TabProps) {
  const [scopes, setScopes] = useState(app.installScopes);
  const [role, setRole] = useState(app.installRole);
  return (
    <>
      <Box title="Install link" hint="Share this so people can add your app. It asks for what you pick below.">
        <CopyField label="Link" value={installLink(app)} />
        {!app.bot.botPublic && <p className="muted">The bot is private, so this only works for you and your team. You can change that under Bot.</p>}
      </Box>
      <Box title="What it asks for" hint="Anything besides bot needs a full link with a redirect, which you can make under OAuth2.">
        <SaveForm save={() => change("PATCH", "", { installScopes: scopes, installRole: role })}>
          <Checks options={SCOPES} chosen={scopes} onChange={setScopes} />
          <RolePicker role={role} onChange={setRole} />
        </SaveForm>
      </Box>
    </>
  );
}

const RolePicker = ({ role, onChange }: { role: "member" | "admin"; onChange: (r: "member" | "admin") => void }) => (
  <Field label="The bot's role" hint="Only a server's owner can make it an admin. For anyone else it joins as a member.">
    <select className="input" value={role} onChange={(e) => onChange(e.target.value as "member" | "admin")}>
      <option value="member">Member</option>
      <option value="admin">Admin</option>
    </select>
  </Field>
);

function OAuthTab({ app, change, ask }: TabProps) {
  const [scopes, setScopes] = useState<Scope[]>(["identify"]);
  const [role, setRole] = useState<"member" | "admin">("member");
  const [redirect, setRedirect] = useState(app.redirects[0] ?? "");
  const chosen = app.redirects.includes(redirect) ? redirect : (app.redirects[0] ?? "");
  const needsRedirect = app.codeGrant || scopes.some((s) => s !== "bot");
  const url = new URL("/oauth2/authorize/", location.origin);
  url.searchParams.set("client_id", app.id);
  url.searchParams.set("scope", scopes.join(" "));
  if (scopes.includes("bot") && role === "admin") url.searchParams.set("role", role);
  if (needsRedirect && chosen) {
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", chosen);
  }
  return (
    <>
      <Box title="Client">
        <CopyField label="Client ID" value={app.id} />
        <Secret label="Client secret" field="secret" app={app} exists={app.hasSecret} ask={ask} warning="The old one stops working right away. People stay logged in, but your website needs the new one to refresh their access." />
        <Toggle
          label="Public client"
          hint="For phone apps and pages without a server, which can't keep a secret. They have to use PKCE instead."
          checked={app.publicClient}
          onChange={(publicClient) => void attempt(change("PATCH", "", { publicClient }))}
        />
      </Box>
      <Box title="Redirects" hint="Where people can be sent after they authorize. A link's redirect_uri has to match one of these exactly.">
        <SaveForm save={(d) => change("PATCH", "", { redirects: d.redirects!.split("\n").map((r) => r.trim()).filter(Boolean) })}>
          <Field label="One on each line">
            <textarea className="input mono" name="redirects" rows={4} spellCheck={false} defaultValue={app.redirects.join("\n")} placeholder="https://example.com/callback" />
          </Field>
        </SaveForm>
      </Box>
      <Box title="Link maker">
        <Checks options={SCOPES} chosen={scopes} onChange={setScopes} />
        {scopes.includes("bot") && <RolePicker role={role} onChange={setRole} />}
        {needsRedirect && app.redirects.length > 0 && (
          <Field label="Redirect">
            <select className="input" value={chosen} onChange={(e) => setRedirect(e.target.value)}>
              {app.redirects.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </Field>
        )}
        {!scopes.length ? (
          <p className="muted">Pick at least one scope.</p>
        ) : needsRedirect && !app.redirects.length ? (
          <p className="muted">Save a redirect first. These scopes need one.</p>
        ) : (
          <CopyField label="Link" value={url.href} hint={app.publicClient && needsRedirect ? "Your app has to add its own code_challenge and state" : undefined} />
        )}
      </Box>
    </>
  );
}

function BotTab({ app, change, ask, onApp }: TabProps) {
  const { bot } = app;
  const intent = (key: keyof Application["intents"], label: string, hint: string) => (
    <Toggle label={label} hint={hint} checked={app.intents[key]} onChange={(on) => void attempt(change("PATCH", "", { intents: { [key]: on } }))} />
  );
  return (
    <>
      <Box title="Profile">
        <ImagePicker
          what="banner"
          current={bot.bannerUrl ? <img className="banner" src={mediaUrl(bot.bannerUrl)} alt="The bot's banner" /> : null}
          path={`apps/${app.id}/bot`}
          field="bannerFileId"
          hasImage={!!bot.bannerUrl}
          onSaved={(a) => onApp(a as Application)}
        />
        <ImagePicker current={<Avatar user={bot} size={72} />} path={`apps/${app.id}/bot`} field="avatarFileId" hasImage={!!bot.avatarUrl} onSaved={(a) => onApp(a as Application)} />
        <SaveForm save={(d) => change("PATCH", "/bot", d)}>
          <div className="two">
            <Field label="Username">
              <input className="input" name="username" required maxLength={24} autoCapitalize="none" spellCheck={false} defaultValue={bot.username} />
            </Field>
            <Field label="Display name">
              <input className="input" name="displayName" required maxLength={32} defaultValue={bot.displayName} />
            </Field>
          </div>
          <Field label="Status">
            <input className="input" name="statusText" maxLength={100} defaultValue={bot.statusText} />
          </Field>
          <Field label="Bio">
            <textarea className="input" name="bio" rows={3} maxLength={300} defaultValue={bot.bio} />
          </Field>
        </SaveForm>
      </Box>
      <Box title="Token" hint="Your program logs in with this. Anyone who has it controls the bot.">
        <Secret label="Token" field="token" app={app} exists ask={ask} warning="The old one stops working right away, and the bot disconnects until you give it the new one." />
      </Box>
      <Box title="Adding it to servers">
        <Toggle label="Public bot" hint="Anyone can add it to servers where they're an admin. Otherwise only you and your team can." checked={!!bot.botPublic} onChange={(on) => void attempt(change("PATCH", "/bot", { public: on }))} />
        <Toggle label="Require a code grant" hint="The bot only joins once your website has exchanged the code. Leave this off unless you need it." checked={app.codeGrant} onChange={(codeGrant) => void attempt(change("PATCH", "", { codeGrant }))} />
      </Box>
      <Box title="What it can see" hint="Only turn on what it needs. Changes apply right away.">
        {intent("content", "Message content", "Read every message where it is. Without this it only reads direct messages, mentions and its own messages.")}
        {intent("members", "Members", "See who's in its servers, and when people change their profile.")}
        {intent("presence", "Presence", "See when people are online, away or busy.")}
      </Box>
    </>
  );
}

function CommandsTab({ app, change }: TabProps) {
  const all = [...app.bot.commands, ...(app.bot.menuCommands ?? [])];
  return (
    <>
      <Box
        title="Commands"
        hint={
          <>
            Your bot can set these itself with <code>PUT /api/commands</code>, or you can edit them here. <a href="/docs/#commands">How commands work</a>
          </>
        }
      >
        {all.length ? (
          <ul className="rows">
            {all.map((c) => (
              <li key={`${c.type} ${c.name}`}>
                <span className="grow-1">
                  <code>{c.type ? c.name : `/${c.name} ${c.usage}`}</code>
                  <small>{c.description}</small>
                </span>
                <span className="tag soft">{c.type === "user" ? "On people" : c.type === "message" ? "On messages" : c.options ? "Slash" : "Suggestion only"}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No commands yet.</p>
        )}
      </Box>
      <Box title="Edit as JSON">
        <SaveForm
          key={JSON.stringify(all)}
          save={async (d) => {
            let commands: unknown;
            try {
              commands = JSON.parse(d.commands!);
            } catch {
              throw new Error("That isn't valid JSON");
            }
            await change("PUT", "/commands", { commands });
          }}
        >
          <Field label="A list of commands">
            <textarea className="input mono" name="commands" rows={14} spellCheck={false} defaultValue={JSON.stringify(all.length ? all : [{ name: "roll", description: "Roll a die", options: [{ name: "sides", type: "integer", required: true }] }], null, 2)} />
          </Field>
        </SaveForm>
      </Box>
    </>
  );
}

function EmojiTab({ app, change }: TabProps) {
  const { busy, error, run } = useAction();
  return (
    <Box title="Emoji" hint="They belong to your app, but anyone can use them anywhere by writing :name:, like a server's emoji.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const d = new FormData(form);
          void run(async () => {
            const { id } = await uploadFile(d.get("file") as File).promise;
            await change("POST", "/emojis", { name: d.get("name"), fileId: id });
            form.reset();
          });
        }}
      >
        <div className="two">
          <Field label="Name">
            <input className="input" name="name" required maxLength={32} autoCapitalize="none" spellCheck={false} placeholder="party_cat" />
          </Field>
          <Field label="Picture" hint="Up to 1 MB">
            <input className="input" name="file" type="file" required accept={PICTURES} />
          </Field>
        </div>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" look="primary" busy={busy}>
          Add emoji
        </Button>
      </form>
      <ul className="rows">
        {app.emojis.map((e) => (
          <li key={e.id}>
            <img className="custom-emoji" src={mediaUrl(e.url)} alt="" />
            <code className="grow-1">:{e.name}:</code>
            <IconButton label={`Delete ${e.name}`} onClick={() => void attempt(change("DELETE", `/emojis/${e.id}`))}>
              <Trash2 />
            </IconButton>
          </li>
        ))}
      </ul>
    </Box>
  );
}

function EventsTab({ app, change }: TabProps) {
  const [events, setEvents] = useState<AppEvent[]>(app.events);
  return (
    <Box title="Events" hint="Get a signed request when something happens to your app. Saving checks the address the same way as the interactions one.">
      <SaveForm save={(d) => change("PATCH", "", { ...d, events })}>
        <Field label="Address">
          <input className="input" name="eventsUrl" type="url" defaultValue={app.eventsUrl ?? ""} placeholder="https://example.com/events" />
        </Field>
        <Checks options={APP_EVENTS} chosen={events} onChange={setEvents} />
      </SaveForm>
    </Box>
  );
}

function ServersTab({ app, change, ask }: TabProps) {
  return (
    <Box title="Servers" hint={`${app.userCount === 1 ? "1 person has" : `${app.userCount} people have`} authorized this app.`}>
      {!app.servers.length && <p className="muted">The bot isn't in any servers yet.</p>}
      <ul className="rows tall">
        {app.servers.map((s) => (
          <li key={s.id}>
            <span className="avatar" style={{ "--size": "40px" } as React.CSSProperties}>
              <Picture id={s.id} name={s.name} url={s.iconUrl} />
            </span>
            <span className="grow-1">
              {s.name}
              <small>
                {s.memberCount === 1 ? "1 member" : `${s.memberCount} members`}, bot is {s.role === "admin" ? "an admin" : "a member"}
              </small>
            </span>
            <Button onClick={() => ask({ title: `Leave ${s.name}?`, body: "An admin there can add the bot again.", action: "Leave server", run: () => change("DELETE", `/servers/${s.id}`) })}>Leave</Button>
          </li>
        ))}
      </ul>
      <Button look="primary" onClick={() => window.open(installLink(app), "_blank", "noopener")}>
        Add to a server
      </Button>
    </Box>
  );
}

function TeamTab({ app, change, ask, onGone }: TabProps) {
  const me = useStore((s) => s.me)!;
  const users = useStore((s) => s.users);
  const owner = app.ownerId === me.id;
  const { busy, error, run } = useAction();
  return (
    <Box title="Team" hint="People on the team can change everything here and see new tokens and secrets. Only the owner can manage the team or delete the app.">
      <ul className="rows tall">
        {[app.ownerId, ...app.teamIds].map((id) => (
          <li key={id}>
            <Avatar user={users[id]} size={40} />
            <span className="grow-1">
              {users[id]?.displayName ?? "Unknown"}
              <small>@{users[id]?.username}</small>
            </span>
            {id === app.ownerId && <span className="tag soft">Owner</span>}
            {owner && id !== me.id && (
              <Button
                onClick={() =>
                  ask({
                    title: `Make ${users[id]?.displayName} the owner?`,
                    body: "You stay on the team, but only they can undo this.",
                    action: "Hand over",
                    run: () => change("POST", "/transfer", { userId: id }),
                  })
                }
              >
                Make owner
              </Button>
            )}
            {owner && id !== me.id && <Button onClick={() => void attempt(change("DELETE", `/team/${id}`))}>Remove</Button>}
            {!owner && id === me.id && (
              <Button onClick={() => ask({ title: `Leave ${app.name}?`, body: "You won't see this app anymore.", action: "Leave team", run: async () => (await api("DELETE", `apps/${app.id}/team/${id}`), onGone()) })}>Leave</Button>
            )}
          </li>
        ))}
      </ul>
      {owner && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const d = Object.fromEntries(new FormData(form));
            void run(async () => {
              await change("POST", "/team", d);
              form.reset();
            });
          }}
        >
          <Field label="Add someone">
            <span className="input-row">
              <input className="input" name="username" required maxLength={25} autoCapitalize="none" spellCheck={false} placeholder="Their username" />
              <Button type="submit" look="primary" busy={busy}>
                Add
              </Button>
            </span>
          </Field>
          <ErrorText>{error}</ErrorText>
        </form>
      )}
    </Box>
  );
}

start(<Panel />);
