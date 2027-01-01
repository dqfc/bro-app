import { Check, Hash, MessageCircle, Pencil, Phone, Plus, UserPlus, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { MAX_NOTE_LENGTH, type Channel, type Invite, type Message, type Server, type User } from "../../../shared/protocol";
import { api } from "../api";
import { joinInvite, showServer, waitFor } from "../invites";
import { plain } from "../markdown";
import { mediaUrl } from "../media";
import { apiBase, openExternal } from "../platform";
import { addFriend, nameFriend, openDm, removeFriend } from "../socket";
import { channelTitle, findChannel, isGroup, openModal, selectChannel, setPrefs, useStore, type Modal, type Person, type State } from "../store";
import { voice } from "../voice";
import { Accounts, AddAccount } from "./Accounts";
import { AppForm, runMenuCommand, useMenuCommands } from "./Apps";
import { inviteCode } from "./Auth";
import { JoinServer } from "./Invite";
import { attempt, IconButton, Avatar, Button, copy, Dialog, DmPicture, ErrorText, Field, Picture, STATUS_LABEL, useAction } from "./kit";
import { EmojiText } from "./Emoji";
import { GifVideo } from "./GifVideo";
import { ImagePicker } from "./ImagePicker";
import { GroupCrown } from "./Panels";
import { ServerSettings } from "./ServerSettings";
import { Settings } from "./Settings";

const close = () => openModal(null);

export function Modals() {
  const modal = useStore((s) => s.modal);
  if (!modal) return null;
  return <Current key={JSON.stringify(modal)} modal={modal} />;
}

function Current({ modal }: { modal: Modal }) {
  const server = useStore((s) => ("serverId" in modal ? s.servers.find((x) => x.id === modal.serverId) : undefined));
  const channel = useStore((s) => ("channelId" in modal ? findChannel(modal.channelId, s) : null));
  const user = useStore((s) => (modal.kind === "profile" ? s.users[modal.userId] : undefined));
  switch (modal.kind) {
    case "add-server":
      return <AddServer />;
    case "server-settings":
      return server ? <ServerSettings server={server} tab={modal.tab} onClose={close} /> : null;
    case "create-channel":
      return server ? <CreateChannel server={server} type={modal.type} /> : null;
    case "edit-channel":
      return !channel ? null : channel.type === "dm" ? <EditGroup channel={channel} /> : <EditChannel channel={channel} />;
    case "invite":
      return server ? <InvitePeople server={server} /> : null;
    case "join":
      return <JoinServer code={modal.code} />;
    case "accounts":
      return <Accounts />;
    case "add-account":
      return <AddAccount />;
    case "settings":
      return <Settings tab={modal.tab} onClose={close} />;
    case "profile":
      return user ? <Profile user={user} /> : null;
    case "new-dm":
      return <NewDm />;
    case "add-people":
      return channel ? <NewDm group={channel} /> : null;
    case "forward":
      return <Forward message={modal.message} />;
    case "app-form":
      return <AppForm form={modal.form} />;
    case "image":
      return (
        <Dialog title={modal.name} bare onClose={close}>
          <GifVideo videos={modal.videos ?? []} label={modal.name} className="lightbox" onClick={close}>
            <img className="lightbox" src={modal.src} alt={modal.name} onClick={close} />
          </GifVideo>
          <a className="lightbox-link" href={modal.src} target="_blank" rel="noopener noreferrer">
            Open original
          </a>
        </Dialog>
      );
    case "confirm":
      return <Confirm modal={modal} />;
  }
}

function Confirm({ modal }: { modal: Extract<Modal, { kind: "confirm" }> }) {
  const { busy, error, run } = useAction();
  return (
    <Dialog title={modal.title} onClose={close}>
      <p>{modal.body}</p>
      <ErrorText>{error}</ErrorText>
      <footer className="dialog-foot">
        <Button onClick={close}>Cancel</Button>
        <Button look="danger" busy={busy} autoFocus onClick={async () => (await run(modal.run)) && close()}>
          {modal.action}
        </Button>
      </footer>
    </Dialog>
  );
}

function AddServer() {
  const create = useAction();
  const join = useAction();
  const text = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    return String(new FormData(e.currentTarget).get("value")).trim();
  };
  return (
    <Dialog title="Add a server" onClose={close}>
      <form
        onSubmit={(e) => {
          const name = text(e);
          void create.run(async () => {
            const s = await api<Server>("POST", "servers", { name });
            close();
            showServer(s.id);
          });
        }}
      >
        <Field label="Create your own">
          <span className="input-row">
            <input className="input" name="value" required maxLength={50} placeholder="Server name" />
            <Button type="submit" look="primary" busy={create.busy}>
              Create
            </Button>
          </span>
        </Field>
        <ErrorText>{create.error}</ErrorText>
      </form>
      <form
        onSubmit={(e) => {
          const code = inviteCode(text(e));
          void join.run(async () => {
            await joinInvite(code);
            close();
          });
        }}
      >
        <Field label="Join with an invite">
          <span className="input-row">
            <input className="input" name="value" required placeholder="Invite link or code" autoComplete="off" />
            <Button type="submit" busy={join.busy}>
              Join
            </Button>
          </span>
        </Field>
        <ErrorText>{join.error}</ErrorText>
      </form>
    </Dialog>
  );
}

function CreateChannel({ server, type }: { server: Server; type: "text" | "voice" }) {
  const { busy, error, run } = useAction();
  const [kind, setKind] = useState(type);
  return (
    <Dialog title="Create a channel" onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get("name"));
          void run(async () => {
            const { id } = await api<{ id: string }>("POST", `servers/${server.id}/channels`, { name, type: kind });
            close();
            if (kind === "text") waitFor(() => !!findChannel(id), () => selectChannel(id));
          });
        }}
      >
        <div className="segmented" role="radiogroup" aria-label="Channel type">
          {(["text", "voice"] as const).map((k) => (
            <button type="button" role="radio" key={k} aria-checked={kind === k} onClick={() => setKind(k)}>
              {k === "text" ? "Text" : "Voice"}
            </button>
          ))}
        </div>
        <Field label="Name">
          <input className="input" name="name" required maxLength={40} autoFocus placeholder={kind === "text" ? "movie-night" : "Game room"} />
        </Field>
        <ErrorText>{error}</ErrorText>
        <footer className="dialog-foot">
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" look="primary" busy={busy}>
            Create channel
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

function EditGroup({ channel }: { channel: Channel }) {
  const { busy, error, run } = useAction();
  const people = useStore((s) => channelTitle({ ...channel, name: "" }, s));
  return (
    <Dialog title="Edit group" onClose={close}>
      <ImagePicker current={<DmPicture channel={channel} size={72} />} path={`channels/${channel.id}`} field="iconFileId" hasImage={!!channel.iconUrl} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const d = Object.fromEntries(new FormData(e.currentTarget));
          void run(async () => {
            await api("PATCH", `channels/${channel.id}`, d);
            close();
          });
        }}
      >
        <Field label="Group name" hint="Leave it empty to use everyone's names">
          <input className="input" name="name" maxLength={50} placeholder={people} defaultValue={channel.name} />
        </Field>
        <ErrorText>{error}</ErrorText>
        <footer className="dialog-foot">
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" look="primary" busy={busy}>
            Save
          </Button>
        </footer>
      </form>
      <GroupPeople channel={channel} />
    </Dialog>
  );
}

function GroupPeople({ channel }: { channel: Channel }) {
  const me = useStore((s) => s.me?.id);
  const users = useStore((s) => s.users);
  const title = useStore((s) => channelTitle(channel, s));
  const others = (channel.memberIds ?? []).filter((id) => id !== me);
  const remove = (id: string) => api("DELETE", `channels/${channel.id}/members/${id}`);
  return (
    <section className="group-people">
      <h3>People</h3>
      <ul className="rows">
        {others.map((id) => {
          const name = users[id]?.displayName ?? "Unknown";
          return (
            <li key={id}>
              <Avatar user={users[id]} size={34} />
              <span className="grow-1">
                {name} <GroupCrown channel={channel} userId={id} />
              </span>
              <Button
                onClick={() =>
                  openModal({
                    kind: "confirm",
                    title: `Remove ${name}?`,
                    body: "They won't see this group any more. Anyone in it can add them again.",
                    action: "Remove",
                    run: () => remove(id),
                  })
                }
              >
                Remove
              </Button>
            </li>
          );
        })}
      </ul>
      <Button onClick={() => openModal({ kind: "add-people", channelId: channel.id })}>Add people</Button>
      <Button
        look="danger"
        onClick={() =>
          openModal({
            kind: "confirm",
            title: `Leave ${title}?`,
            body: others.length ? "Someone in it will have to add you again." : "You're the last one here, so its messages will be gone for good.",
            action: "Leave group",
            run: () => remove(me!),
          })
        }
      >
        Leave group
      </Button>
    </section>
  );
}

function EditChannel({ channel }: { channel: Channel }) {
  const { busy, error, run } = useAction();
  return (
    <Dialog title="Edit channel" onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const d = Object.fromEntries(new FormData(e.currentTarget));
          void run(async () => {
            await api("PATCH", `channels/${channel.id}`, d);
            close();
          });
        }}
      >
        <Field label="Name">
          <input className="input" name="name" required maxLength={40} defaultValue={channel.name} />
        </Field>
        {channel.type === "text" && (
          <Field label="Topic" hint="Shown at the top of the channel">
            <input className="input" name="topic" maxLength={300} defaultValue={channel.topic} />
          </Field>
        )}
        <ErrorText>{error}</ErrorText>
        <footer className="dialog-foot">
          <Button
            look="danger"
            className="left"
            onClick={() =>
              openModal({
                kind: "confirm",
                title: `Delete ${channel.name}?`,
                body: channel.type === "text" ? "Every message and file in it will be gone for good." : "Anyone in it will be disconnected.",
                action: "Delete channel",
                run: () => api("DELETE", `channels/${channel.id}`),
              })
            }
          >
            Delete
          </Button>
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" look="primary" busy={busy}>
            Save
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

export const inviteLink = (code: string) => `${apiBase()}/app/#/invite/${code}`;

export function InviteForm({ server, onMade }: { server: Server; onMade?: () => void }) {
  const { busy, error, run } = useAction();
  const [made, setMade] = useState<Invite | null>(null);
  const [days, setDays] = useState("7");
  const [uses, setUses] = useState("10");
  if (made) {
    return (
      <Field label="Invite link" hint="Anyone with this link can make an account and join.">
        <span className="input-row">
          <input className="input" readOnly value={inviteLink(made.code)} onFocus={(e) => e.target.select()} />
          <Button look="primary" onClick={() => copy(inviteLink(made.code), "Invite link copied")}>
            Copy
          </Button>
        </span>
      </Field>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          setMade(
            await api<Invite>("POST", `servers/${server.id}/invites`, {
              days: Number(days) || null,
              maxUses: Number(uses) || null,
            }),
          );
          onMade?.();
        });
      }}
    >
      <div className="two">
        <Field label="Expires">
          <select className="input" value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="1">In a day</option>
            <option value="7">In a week</option>
            <option value="30">In a month</option>
            <option value="0">Never</option>
          </select>
        </Field>
        <Field label="Can be used">
          <select className="input" value={uses} onChange={(e) => setUses(e.target.value)}>
            <option value="1">Once</option>
            <option value="10">10 times</option>
            <option value="0">Any number of times</option>
          </select>
        </Field>
      </div>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" look="primary" busy={busy}>
        Create invite link
      </Button>
    </form>
  );
}

const InvitePeople = ({ server }: { server: Server }) => (
  <Dialog title={`Invite people to ${server.name}`} onClose={close}>
    <InviteForm server={server} />
  </Dialog>
);

function Nickname({ user }: { user: Person }) {
  const saved = user.realName ? user.displayName : "";
  const [name, setName] = useState(saved);
  const { busy, error, run } = useAction();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => nameFriend(user.id, name.trim()));
      }}
    >
      <Field label="Nickname" hint="Only you see this.">
        <span className="input-row">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={32} placeholder={user.realName ?? user.displayName} autoComplete="off" />
          <Button type="submit" busy={busy} disabled={name.trim() === saved}>
            Save
          </Button>
        </span>
      </Field>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

/** Something only you can see about someone. */
function Note({ userId }: { userId: string }) {
  const [saved, setSaved] = useState<string>();
  const [note, setNote] = useState("");
  const { busy, error, run } = useAction();
  const path = `notes/${userId}`;
  useEffect(() => {
    let here = true;
    void run(async () => {
      const got = await api<{ note: string }>("GET", path);
      if (!here) return;
      setSaved(got.note);
      setNote(got.note);
    });
    return () => {
      here = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const got = await api<{ note: string }>("PUT", path, { note });
          setSaved(got.note);
          setNote(got.note);
        });
      }}
    >
      <Field label="Note" hint="Only you see this.">
        <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={MAX_NOTE_LENGTH} disabled={saved === undefined} />
      </Field>
      {saved !== undefined && note.trim() !== saved && (
        <Button type="submit" busy={busy}>
          Save note
        </Button>
      )}
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

const PROFILE_TABS = ["About", "Friends", "Servers", "Groups"] as const;

/** What you have in common with someone, one kind at a time. */
function Mutual({ user, tab, friends, error }: { user: Person; tab: "Friends" | "Servers" | "Groups"; friends?: Person[]; error: string | null }) {
  const s = useStore();
  const rows: { id: string; name: string; note: string; user?: Person; url?: string | null; open: () => void }[] | undefined =
    tab === "Friends"
      ? friends?.map((u) => ({ id: u.id, name: u.displayName, note: `@${u.username}`, user: u, open: () => openModal({ kind: "profile", userId: u.id }) }))
      : tab === "Servers"
        ? s.servers
            .filter((x) => x.members.some((m) => m.userId === user.id))
            .map((x) => ({ id: x.id, name: x.name, note: `${x.members.length} members`, url: x.iconUrl, open: () => (close(), showServer(x.id)) }))
        : s.dms
            .filter((d) => isGroup(d) && d.memberIds!.includes(user.id))
            .map((d) => ({ id: d.id, name: channelTitle(d, s), note: `${d.memberIds!.length} people`, url: d.iconUrl, open: () => (close(), selectChannel(d.id)) }));

  if (!rows && error) return <ErrorText>{error}</ErrorText>;
  if (!rows) return <p className="muted">Loading</p>;
  if (!rows.length) return <p className="muted">No mutual {tab.toLowerCase()}</p>;
  return (
    <div>
      <p className="muted">
        {rows.length} mutual {rows.length === 1 ? tab.toLowerCase().slice(0, -1) : tab.toLowerCase()}
      </p>
      {rows.map((r) => (
        <button type="button" className="person" key={r.id} onClick={r.open}>
          {r.user ? <Avatar user={r.user} size={36} presence /> : <Picture id={r.id} name={r.name} url={r.url} />}
          <div className="dm-text">
            <span>{r.name}</span>
            <small>{r.note}</small>
          </div>
        </button>
      ))}
    </div>
  );
}

const count = (n: number, what: string) => `${n} Mutual ${what}${n === 1 ? "" : "s"}`;

function Profile({ user }: { user: Person }) {
  const [tab, setTab] = useState<(typeof PROFILE_TABS)[number]>("About");
  const me = useStore((s) => s.me);
  const status = useStore((s) => s.presence[user.id] ?? "offline");
  const volume = useStore((s) => s.prefs.volumes[user.id] ?? 1);
  const servers = useStore((s) => s.servers);
  const owner = useStore((s) => (user.botOwnerId ? s.users[user.botOwnerId] : undefined));
  const friend = useStore((s) => s.friends.find((f) => f.userId === user.id)?.state);
  const { busy, error, run } = useAction();
  const shared = servers.filter((s) => s.members.some((m) => m.userId === user.id));
  const mine = user.id === me?.id;
  const users = useStore((s) => s.users);
  const [mutual, setMutual] = useState<{ of: string; ids: string[] }>();
  const loading = useAction();
  useEffect(() => {
    if (!mine && !user.isBot) void loading.run(async () => setMutual({ of: user.id, ids: await api<string[]>("GET", `friends/${user.id}/mutual`) }));
    setTab("About");
  }, [user.id]);
  const friends = mutual?.of === user.id ? mutual.ids.flatMap((id) => users[id] ?? []) : undefined;
  const message = (call: boolean) =>
    run(async () => {
      const id = await openDm([user.id]);
      close();
      if (call) void voice.join(id);
    });
  const channelId = useStore((s) => s.channelId);
  const commands = useMenuCommands(channelId, "user");
  return (
    <Dialog title={user.displayName} onClose={close} className="profile-dialog">
      <div className="profile-top">
        {user.bannerUrl ? <img className="banner" src={mediaUrl(user.bannerUrl)} alt="" /> : <div className="banner none" />}
        <IconButton label="Close" onClick={close}>
          <X />
        </IconButton>
        <div className="profile">
          <Avatar user={user} size={88} presence />
          {user.statusText && (
            <p className="thought">
              <EmojiText text={user.statusText} />
            </p>
          )}
        </div>
      </div>
      <div>
        <h2>{user.displayName}</h2>
        <p className="muted">
          {[user.realName, user.username, user.pronouns].filter(Boolean).join(" • ")} {user.isBot && <span className="tag">Bot</span>}
        </p>
        <p className="muted">{user.disabled ? "Account turned off" : STATUS_LABEL[status]}</p>
      </div>
      {!mine && (!!friends?.length || shared.length > 0) && (
        <p className="mutual-line">
          {!!friends?.length && (
            <button type="button" onClick={() => setTab("Friends")}>
              <span className="mutual-faces">
                {friends.slice(0, 3).map((f) => (
                  <Avatar key={f.id} user={f} size={24} />
                ))}
              </span>
              {count(friends.length, "Friend")}
            </button>
          )}
          {!!friends?.length && shared.length > 0 && <span aria-hidden>•</span>}
          {shared.length > 0 && (
            <button type="button" onClick={() => setTab("Servers")}>
              {count(shared.length, "Server")}
            </button>
          )}
        </p>
      )}
      <div className="profile-actions">
        {mine && (
          <Button look="plain" onClick={() => openModal({ kind: "settings", tab: "Profile" })}>
            <Pencil /> Edit profile
          </Button>
        )}
        {!mine && !user.disabled && (
          <>
            <Button look="plain" busy={busy} onClick={() => message(false)}>
              <MessageCircle /> Message
            </Button>
            <Button look="plain" busy={busy} onClick={() => message(true)}>
              <Phone /> Call
            </Button>
          </>
        )}
        {user.isBot && !user.disabled && (user.botPublic || user.botOwnerId === me?.id) && (
          <Button look="primary" className="whole" onClick={() => void openExternal(`${apiBase()}/oauth2/authorize/?client_id=${user.id}`)}>
            <Plus /> Add app
          </Button>
        )}
        {!mine && !user.isBot && !user.disabled && friend !== "friend" && (
          <Button
            look={friend === "outgoing" ? "plain" : "primary"}
            className="whole"
            busy={busy}
            onClick={() => run(() => (friend === "outgoing" ? removeFriend(user.id) : addFriend({ userId: user.id })))}
          >
            {friend !== "outgoing" && <UserPlus />} {friend === "outgoing" ? "Cancel request" : friend === "incoming" ? "Accept request" : "Add friend"}
          </Button>
        )}
      </div>
      <ErrorText>{error}</ErrorText>
      {!mine && (
        <div className="friend-tabs" role="tablist" aria-label="Profile">
          {PROFILE_TABS.filter((t) => t !== "Friends" || !user.isBot).map((t) => (
            <button type="button" role="tab" key={t} aria-label={t === "About" ? t : `Mutual ${t.toLowerCase()}`} aria-selected={t === tab} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
      )}
      {tab === "About" ? (
        <>
          {user.bio && (
            <div>
              <h3>Bio</h3>
              <p className="bio">
                <EmojiText text={user.bio} />
              </p>
            </div>
          )}
          {owner && <p className="muted">Made by {owner.displayName}</p>}
          {user.commands.length > 0 && (
            <div className="commands">
              {user.commands.map((c) => (
                <p key={c.name}>
                  <code>
                    /{c.name} {c.usage}
                  </code>{" "}
                  {c.description}
                </p>
              ))}
            </div>
          )}
          {friend === "friend" && <Nickname key={`name-${user.id}`} user={user} />}
          {!mine && <Note key={`note-${user.id}`} userId={user.id} />}
          {!mine && !user.isBot && (
            <Field label={`Call volume: ${Math.round(volume * 100)}%`}>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                onChange={(e) => setPrefs({ volumes: { ...useStore.getState().prefs.volumes, [user.id]: Number(e.target.value) } })}
              />
            </Field>
          )}
        </>
      ) : (
        <Mutual user={user} tab={tab} friends={friends} error={loading.error} />
      )}
      {(commands.length > 0 || friend === "friend" || (friend && user.disabled)) && (
        <footer className="dialog-foot">
          {commands.map((c) => (
            <Button key={c.bot.id + c.command.name} busy={busy} title={c.bot.displayName} onClick={async () => {
              // The app may open a form of its own, so make room first.
              close();
              await attempt(runMenuCommand(channelId!, c, user.id));
            }}>
              {c.command.name}
            </Button>
          ))}
          {friend && (
            <Button busy={busy} onClick={() => run(() => removeFriend(user.id))}>
              {friend === "friend" ? "Remove friend" : "Remove request"}
            </Button>
          )}
        </footer>
      )}
    </Dialog>
  );
}

/** Everywhere you could send something: conversations, then people, then channels. */
function destinations(s: State): { key: string; label: string; detail: string; userId?: string; channelId?: string; dm?: Channel }[] {
  const direct = new Set(s.dms.flatMap((d) => (isGroup(d) ? [] : (d.memberIds ?? []))));
  return [
    ...s.dms.map((d) => {
      const others = d.memberIds?.filter((id) => id !== s.me?.id) ?? [];
      return { key: d.id, channelId: d.id, dm: d, label: channelTitle(d, s), detail: !isGroup(d) ? `@${s.users[others[0]!]?.username ?? ""}` : "Group", userId: others[0] };
    }),
    ...Object.values(s.users)
      .filter((u) => u.id !== s.me?.id && !u.disabled && !direct.has(u.id))
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .map((u) => ({ key: u.id, userId: u.id, label: u.displayName, detail: `@${u.username}` })),
    ...s.servers.flatMap((server) =>
      server.channels.filter((c) => c.type === "text").map((c) => ({ key: c.id, channelId: c.id, label: `#${c.name}`, detail: server.name })),
    ),
  ];
}

function Forward({ message }: { message: Message }) {
  const s = useStore();
  const [query, setQuery] = useState("");
  const [sent, setSent] = useState<Record<string, "sending" | "sent">>({});
  const { error, run } = useAction();
  const q = query.trim().toLowerCase();
  const list = destinations(s).filter((d) => `${d.label} ${d.detail}`.toLowerCase().includes(q));
  const preview = plain(message.content) || message.attachments[0]?.name || message.embeds[0]?.title || "";
  const send = (d: (typeof list)[number]) =>
    run(async () => {
      setSent((all) => ({ ...all, [d.key]: "sending" }));
      try {
        const channelId = d.channelId ?? (await api<{ id: string }>("POST", "dms", { userIds: [d.userId] })).id;
        await api("POST", `channels/${channelId}/messages`, { forward: { channelId: message.channelId, messageId: message.id } });
        setSent((all) => ({ ...all, [d.key]: "sent", [channelId]: "sent" }));
      } catch (err) {
        setSent(({ [d.key]: _, ...rest }) => rest);
        throw err;
      }
    });
  return (
    <Dialog title="Forward message" onClose={close}>
      <p className="forward-preview">{preview}</p>
      <input className="input" placeholder="Search people and channels" aria-label="Search people and channels" value={query} onChange={(e) => setQuery(e.target.value)} />
      <ErrorText>{error}</ErrorText>
      <ul className="pick-list rows">
        {list.map((d) => (
          <li key={d.key}>
            {d.dm ? <DmPicture channel={d.dm} size={34} /> : d.userId ? <Avatar user={s.users[d.userId]} size={34} /> : <Hash />}
            <span className="dm-text grow-1">
              <span>{d.userId ? d.label : d.label.slice(1)}</span>
              <small>{d.detail}</small>
            </span>
            <Button look={sent[d.key] ? "plain" : "primary"} busy={sent[d.key] === "sending"} disabled={!!sent[d.key]} aria-label={`Send to ${d.label}`} onClick={() => void send(d)}>
              {sent[d.key] === "sent" ? "Sent" : "Send"}
            </Button>
          </li>
        ))}
      </ul>
      {!list.length && <p className="muted">Nothing matches that.</p>}
    </Dialog>
  );
}

/** Starts a conversation, or adds people to a group. */
function NewDm({ group }: { group?: Channel }) {
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const [picked, setPicked] = useState<string[]>([]);
  const { busy, error, run } = useAction();
  const people = Object.values(users)
    .filter((u) => u.id !== me?.id && !u.disabled && !group?.memberIds?.includes(u.id))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  return (
    <Dialog title={group ? "Add people" : "New message"} onClose={close}>
      {group && people.length > 0 && <p className="muted">They'll be able to read earlier messages.</p>}
      {people.length ? (
        <div className="pick-list" role="group" aria-label="People">
          {people.map((u) => {
            const on = picked.includes(u.id);
            return (
              <button
                type="button"
                key={u.id}
                role="checkbox"
                aria-checked={on}
                className={on ? "person on" : "person"}
                onClick={() => setPicked(on ? picked.filter((x) => x !== u.id) : [...picked, u.id])}
              >
                <Avatar user={u} size={34} presence />
                <span className="dm-text">
                  <span>{u.displayName}</span>
                  <small>@{u.username}</small>
                </span>
                {on && <Check />}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="muted">{group ? "Everyone's already here." : "Nobody else has joined yet. Invite someone to your server first."}</p>
      )}
      <ErrorText>{error}</ErrorText>
      <footer className="dialog-foot">
        <Button onClick={close}>Cancel</Button>
        <Button
          look="primary"
          disabled={!picked.length}
          busy={busy}
          onClick={() =>
            run(async () => {
              if (group) await api("POST", `channels/${group.id}/members`, { userIds: picked });
              else await openDm(picked);
              close();
            })
          }
        >
          {group ? "Add" : picked.length > 1 ? "Start group" : "Message"}
        </Button>
      </footer>
    </Dialog>
  );
}
