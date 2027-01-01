import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { SCOPES, type AuthorizedApp, type BotCommand, type Message, type MessageComponent, type ModalForm, type User } from "../../../shared/protocol";
import { api } from "../api";
import { apiBase, openExternal } from "../platform";
import { channelMembers, findChannel, openModal, toast, useStore } from "../store";
import { attempt, Button, Dialog, ErrorText, Field, Picture, useAction } from "./kit";

/** Buttons and menus under a bot's message. */
export function Components({ message: m }: { message: Message }) {
  const [busy, setBusy] = useState(false);
  const press = (customId: string, values?: string[]) => {
    setBusy(true);
    void attempt(api("POST", `channels/${m.channelId}/messages/${m.id}/press`, { customId, values })).finally(() => setBusy(false));
  };
  return (
    <div className="components" aria-busy={busy}>
      {m.components!.map((row, i) => (
        <div key={i} className="part-buttons">
          {row.map((c, j) =>
            c.type === "select" ? (
              <Select key={c.customId} menu={c} busy={busy} onPick={(values) => press(c.customId, values)} />
            ) : c.url ? (
              <Button key={j} disabled={c.disabled} onClick={() => void openExternal(c.url!)}>
                {c.label} <ExternalLink aria-hidden />
              </Button>
            ) : (
              <Button key={c.customId} className={c.style} look={c.style === "danger" ? "danger" : c.style === "success" ? "primary" : "plain"} disabled={c.disabled || busy} onClick={() => press(c.customId!)}>
                {c.label}
              </Button>
            ),
          )}
        </div>
      ))}
    </div>
  );
}

function Select({ menu, busy, onPick }: { menu: Extract<MessageComponent, { type: "select" }>; busy: boolean; onPick: (values: string[]) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const label = menu.placeholder ?? "Pick one";
  if (menu.max === 1 && menu.min === 1) {
    return (
      <select className="input" aria-label={label} value="" disabled={menu.disabled || busy} onChange={(e) => onPick([e.target.value])}>
        <option value="" disabled>
          {label}
        </option>
        {menu.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
            {o.description ? `: ${o.description}` : ""}
          </option>
        ))}
      </select>
    );
  }
  return (
    <fieldset className="pick-many" disabled={menu.disabled || busy}>
      <legend>{label}</legend>
      {menu.options.map((o) => (
        <label className="check" key={o.value}>
          <input type="checkbox" checked={picked.includes(o.value)} onChange={(e) => setPicked(e.target.checked ? [...picked, o.value] : picked.filter((v) => v !== o.value))} />
          <span>
            {o.label} {o.description && <small>{o.description}</small>}
          </span>
        </label>
      ))}
      <Button disabled={picked.length < menu.min || picked.length > menu.max} onClick={() => onPick(picked)}>
        Done
      </Button>
    </fieldset>
  );
}

/** A form an app opened. */
export function AppForm({ form }: { form: ModalForm }) {
  const bot = useStore((s) => s.users[form.botId]);
  const { busy, error, run } = useAction();
  const close = () => openModal(null);
  return (
    <Dialog title={form.title} onClose={close}>
      <p className="muted">This goes to {bot?.displayName ?? "an app"}. Don't share passwords here.</p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const fields = Object.fromEntries(new FormData(e.currentTarget));
          if (await run(() => api("POST", `interactions/${form.interactionId}/submit`, { fields }))) close();
        }}
      >
        {form.fields.map((f) => {
          const shared = { className: "input", name: f.customId, required: f.required, minLength: f.min || undefined, maxLength: f.max, placeholder: f.placeholder, defaultValue: f.value };
          return (
            <Field key={f.customId} label={f.label} hint={f.required ? undefined : "Optional"}>
              {f.style === "paragraph" ? <textarea {...shared} rows={4} /> : <input {...shared} />}
            </Field>
          );
        })}
        <ErrorText>{error}</ErrorText>
        <footer className="dialog-foot">
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" look="primary" busy={busy}>
            Submit
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

/** Commands that bots in a channel have for people or messages. */
export function useMenuCommands(channelId: string | null, type: "user" | "message"): { bot: User; command: BotCommand }[] {
  const channel = useStore((s) => findChannel(channelId, s));
  const users = useStore((s) => s.users);
  if (!channel) return [];
  return channelMembers(channel).flatMap((id) => {
    const bot = users[id];
    return bot && !bot.disabled ? (bot.menuCommands ?? []).filter((c) => c.type === type).map((command) => ({ bot, command })) : [];
  });
}

export const runMenuCommand = (channelId: string, { bot, command }: { bot: User; command: BotCommand }, targetId: string | number) =>
  api("POST", `channels/${channelId}/commands`, { botId: bot.id, type: command.type, name: command.name, targetId });

/** Settings: apps you've let into your account, and the way to your own. */
export function AppSettings() {
  const [apps, setApps] = useState<AuthorizedApp[] | null>(null);
  const { error, run } = useAction();
  const load = () => run(async () => setApps(await api<AuthorizedApp[]>("GET", "oauth2/grants")));
  useEffect(() => void load(), []);
  return (
    <>
      <h3>Apps with access to your account</h3>
      <ErrorText>{error}</ErrorText>
      {apps && !apps.length && <p className="muted">None. Apps show up here when you log in to one with Bro app.</p>}
      <ul className="rows tall">
        {apps?.map(({ app, scopes }) => (
          <li key={app.id}>
            <span className="avatar" style={{ "--size": "40px" } as React.CSSProperties}>
              <Picture id={app.id} name={app.name} url={app.iconUrl} />
            </span>
            <span className="grow-1">
              {app.name}
              <small>{scopes.map((s) => SCOPES[s]).join(". ")}</small>
            </span>
            <Button
              onClick={() =>
                run(async () => {
                  await api("DELETE", `oauth2/grants/${app.id}`);
                  toast(`${app.name} can't use your account anymore`);
                  await load();
                })
              }
            >
              Remove access
            </Button>
          </li>
        ))}
      </ul>
      <h3>Make your own</h3>
      <p className="muted">Bots, slash commands and logging in to other websites with Bro app are all set up in the Developer Panel. Bots you made before are there too.</p>
      <Button look="primary" onClick={() => void openExternal(`${apiBase()}/developers/`)}>
        Open Developer Panel <ExternalLink aria-hidden />
      </Button>
    </>
  );
}
