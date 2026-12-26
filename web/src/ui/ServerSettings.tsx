import { ArrowDown, ArrowUp, Hash, Trash2, Volume2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Invite, Role, Server, Webhook } from "../../../shared/protocol";
import { api, errorText, uploadFile } from "../api";
import { mediaUrl } from "../media";
import { apiBase } from "../platform";
import { myRole, openModal, useStore } from "../store";
import { canCrop } from "../crop";
import { Crop } from "./Crop";
import { ImagePicker, PICTURES } from "./ImagePicker";
import { attempt, Avatar, Button, copy, ErrorText, Field, IconButton, Picture, ServerIcon, useAction } from "./kit";
import { InviteForm, inviteLink } from "./Modals";
import { TabbedDialog } from "./Tabs";

export function ServerSettings({ server, tab, onClose }: { server: Server; tab?: string; onClose: () => void }) {
  return (
    <TabbedDialog
      title={server.name}
      initial={tab}
      onClose={onClose}
      tabs={{
        Overview: <Overview server={server} />,
        Channels: <Channels server={server} />,
        People: <People server={server} />,
        Emoji: <Emojis server={server} />,
        Invites: <Invites server={server} />,
        Webhooks: <Webhooks server={server} />,
      }}
    />
  );
}

function Overview({ server }: { server: Server }) {
  const { busy, error, run } = useAction();
  const [name, setName] = useState(server.name);
  const role = useStore((s) => myRole(server.id, s));
  return (
    <>
      <ImagePicker
        current={
          <span className="avatar" style={{ "--size": "72px" } as React.CSSProperties}>
            <ServerIcon server={server} />
          </span>
        }
        path={`servers/${server.id}`}
        field="iconFileId"
        hasImage={!!server.iconUrl}
      />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api("PATCH", `servers/${server.id}`, { name }));
        }}
      >
        <Field label="Server name">
          <span className="input-row">
            <input className="input" value={name} required maxLength={50} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" look="primary" busy={busy} disabled={name.trim() === server.name}>
              Save
            </Button>
          </span>
        </Field>
        <ErrorText>{error}</ErrorText>
      </form>
      {role === "owner" && (
        <section className="danger-zone">
          <h3>Delete this server</h3>
          <p className="muted">Every channel, message and file in it goes too. This can't be undone.</p>
          <Button
            look="danger"
            onClick={() =>
              openModal({
                kind: "confirm",
                title: `Delete ${server.name}?`,
                body: "Every channel, message and file in it will be gone for everyone. This can't be undone.",
                action: "Delete server",
                run: () => api("DELETE", `servers/${server.id}`),
              })
            }
          >
            Delete server
          </Button>
        </section>
      )}
    </>
  );
}

function Channels({ server }: { server: Server }) {
  const move = (type: string, index: number, by: number) => {
    const same = server.channels.filter((c) => c.type === type);
    const [item] = same.splice(index, 1);
    same.splice(index + by, 0, item!);
    const rest = server.channels.filter((c) => c.type !== type);
    void attempt(api("POST", `servers/${server.id}/channel-order`, { ids: [...same, ...rest].map((c) => c.id) }));
  };
  return (
    <>
      {(["text", "voice"] as const).map((type) => {
        const list = server.channels.filter((c) => c.type === type);
        return (
          <section key={type}>
            <h3>{type === "text" ? "Text channels" : "Voice channels"}</h3>
            <ul className="rows">
              {list.map((c, i) => (
                <li key={c.id}>
                  {type === "text" ? <Hash /> : <Volume2 />}
                  <span className="grow-1">{c.name}</span>
                  <IconButton label={`Move ${c.name} up`} disabled={i === 0} onClick={() => move(type, i, -1)}>
                    <ArrowUp />
                  </IconButton>
                  <IconButton label={`Move ${c.name} down`} disabled={i === list.length - 1} onClick={() => move(type, i, 1)}>
                    <ArrowDown />
                  </IconButton>
                  <Button onClick={() => openModal({ kind: "edit-channel", channelId: c.id })}>Edit</Button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <Button look="primary" onClick={() => openModal({ kind: "create-channel", serverId: server.id, type: "text" })}>
        Create channel
      </Button>
    </>
  );
}

function Emojis({ server }: { server: Server }) {
  const [name, setName] = useState("");
  const [file, setFile] = useState<{ file: File; preview: string } | null>(null);
  const [cropping, setCropping] = useState<File | null>(null);
  const { busy, error, run } = useAction();
  const drop = () => {
    if (file) URL.revokeObjectURL(file.preview);
    setFile(null);
  };
  const take = (next: File) => {
    drop();
    setFile({ file: next, preview: URL.createObjectURL(next) });
  };
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const uploaded = await uploadFile(file!.file).promise;
            await api("POST", `servers/${server.id}/emojis`, { name, fileId: uploaded.id });
            setName("");
            drop();
          });
        }}
      >
        <p className="muted">Anyone in this server can use these in messages and reactions, including in their direct messages.</p>
        <label className="file-choice">
          {file ? <img className="custom-emoji" src={file.preview} alt="" /> : <span className="custom-emoji" />}
          <span className="btn plain">{file ? "Change picture" : "Choose a picture"}</span>
          <input
            type="file"
            accept={PICTURES}
            onChange={(e) => {
              const next = e.target.files?.[0];
              e.target.value = "";
              if (!next) return;
              if (canCrop(next)) setCropping(next);
              else take(next);
              if (!name) setName(next.name.replace(/\.\w+$/, "").replace(/\W+/g, "_").replace(/^_+|_+$/g, "").toLowerCase().slice(0, 32));
            }}
          />
        </label>
        <Field label="Name" hint="Letters, numbers and underscores">
          <span className="input-row">
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase())}
              required
              pattern="[a-z0-9_]{2,32}"
              maxLength={32}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <Button type="submit" look="primary" busy={busy} disabled={!file}>
              Add emoji
            </Button>
          </span>
        </Field>
        <ErrorText>{error}</ErrorText>
      </form>
      {cropping && (
        <Crop
          file={cropping}
          fit={128}
          onClose={() => setCropping(null)}
          onDone={(done) => {
            setCropping(null);
            take(done);
          }}
        />
      )}
      <ul className="rows">
        {server.emojis.map((e) => (
          <li key={e.id}>
            <img className="custom-emoji" src={mediaUrl(e.url)} alt="" />
            <span className="grow-1">:{e.name}:</span>
            <IconButton
              label={`Delete :${e.name}:`}
              onClick={() =>
                openModal({
                  kind: "confirm",
                  title: `Delete :${e.name}:?`,
                  body: "Messages and reactions that use it will show its name instead.",
                  action: "Delete emoji",
                  run: () => api("DELETE", `servers/${server.id}/emojis/${e.id}`),
                })
              }
            >
              <Trash2 />
            </IconButton>
          </li>
        ))}
      </ul>
    </>
  );
}

const RANK: Record<Role, number> = { member: 0, admin: 1, owner: 2 };

function People({ server }: { server: Server }) {
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const role = useStore((s) => myRole(server.id, s)) ?? "member";
  const setRole = (id: string, next: string) => {
    const run = () => api("PATCH", `servers/${server.id}/members/${id}`, { role: next });
    if (next !== "owner") return void attempt(run());
    openModal({
      kind: "confirm",
      title: `Hand ${server.name} to ${users[id]?.displayName}?`,
      body: "They become the owner and you become an admin. Only they can undo it.",
      action: "Transfer ownership",
      run,
    });
  };
  return (
    <ul className="rows">
      {server.members.map((m) => {
        const u = users[m.userId];
        return (
          <li key={m.userId}>
            <Avatar user={u} size={34} presence />
            <span className="grow-1">
              {u?.displayName} {u?.isBot && <span className="tag">Bot</span>}
              <small>@{u?.username}</small>
            </span>
            {role === "owner" && m.userId !== me?.id ? (
              <select className="input slim" value={m.role} aria-label={`Role for ${u?.displayName}`} onChange={(e) => setRole(m.userId, e.target.value)}>
                <option value="member">Member</option>
                <option value="admin">Admin</option>
                {!u?.isBot && <option value="owner">Owner</option>}
              </select>
            ) : (
              <span className="muted">{m.role === "owner" ? "Owner" : m.role === "admin" ? "Admin" : "Member"}</span>
            )}
            {RANK[role] > RANK[m.role] && (
              <Button
                onClick={() =>
                  openModal({
                    kind: "confirm",
                    title: `Remove ${u?.displayName}?`,
                    body: "They'll need a new invite to come back. Their messages stay.",
                    action: "Remove",
                    run: () => api("DELETE", `servers/${server.id}/members/${m.userId}`),
                  })
                }
              >
                Remove
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function useList<T>(path: string) {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = () => api<T[]>("GET", path).then(setItems, (err) => setError(errorText(err)));
  useEffect(() => void reload(), [path]);
  return { items, error, reload };
}

function Invites({ server }: { server: Server }) {
  const { items, error, reload } = useList<Invite>(`servers/${server.id}/invites`);
  const users = useStore((s) => s.users);
  return (
    <>
      <InviteForm server={server} onMade={() => void reload()} />
      <ErrorText>{error}</ErrorText>
      <h3>Active invites</h3>
      {items?.length === 0 && <p className="muted">None right now.</p>}
      <ul className="rows">
        {items?.map((i) => (
          <li key={i.code}>
            <span className="grow-1">
              <code>{i.code}</code>
              <small>
                By {users[i.creatorId]?.displayName ?? "someone"}, used {i.uses}
                {i.maxUses ? ` of ${i.maxUses}` : ""} times,{" "}
                {i.expiresAt ? `expires ${new Date(i.expiresAt).toLocaleDateString()}` : "never expires"}
              </small>
            </span>
            <Button onClick={() => copy(inviteLink(i.code), "Invite link copied")}>Copy</Button>
            <Button onClick={() => attempt(api("DELETE", `invites/${i.code}`).then(reload))}>Delete</Button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Webhooks({ server }: { server: Server }) {
  const { items, error, reload } = useList<Webhook>(`servers/${server.id}/webhooks`);
  const { busy, error: failed, run } = useAction();
  const text = server.channels.filter((c) => c.type === "text");
  return (
    <>
      <p className="muted">
        A webhook is a secret address that posts into a channel, so other services can send messages here.{" "}
        <a href={`${apiBase()}/docs/#webhooks`} target="_blank" rel="noopener noreferrer">
          How to use webhooks
        </a>
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const d = Object.fromEntries(new FormData(form)) as Record<string, string>;
          void run(async () => {
            await api("POST", `channels/${d.channel}/webhooks`, { name: d.name });
            form.reset();
            await reload();
          });
        }}
      >
        <div className="two">
          <Field label="Name">
            <input className="input" name="name" required maxLength={50} placeholder="Deploys" />
          </Field>
          <Field label="Posts in">
            <select className="input" name="channel">
              {text.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <ErrorText>{failed ?? error}</ErrorText>
        <Button type="submit" look="primary" busy={busy} disabled={!text.length}>
          Create webhook
        </Button>
      </form>
      <ul className="rows">
        {items?.map((w) => (
          <li key={w.id}>
            <span className="avatar" style={{ "--size": "34px" } as React.CSSProperties}>
              <Picture id={w.name} name={w.name} url={w.avatarUrl} />
            </span>
            <span className="grow-1">
              {w.name}
              <small>#{server.channels.find((c) => c.id === w.channelId)?.name}</small>
            </span>
            <Button onClick={() => copy(`${apiBase()}${w.path}`, "Webhook URL copied. Keep it secret.")}>Copy URL</Button>
            <Button
              onClick={() =>
                openModal({
                  kind: "confirm",
                  title: `Delete ${w.name}?`,
                  body: "Anything still posting to it will stop working.",
                  action: "Delete webhook",
                  run: () => api("DELETE", `webhooks/${w.id}`),
                })
              }
            >
              Delete
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}
