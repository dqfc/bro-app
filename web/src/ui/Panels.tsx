import { Crown, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Channel, Message, User } from "../../../shared/protocol";
import { api, errorText } from "../api";
import { plain } from "../markdown";
import { channelTitle, findChannel, isGroup, openModal, selectChannel, set, useStore } from "../store";
import { Avatar, IconButton } from "./kit";
import { EmojiText } from "./Emoji";
import { Author, AuthorPicture, When } from "./MessageRow";

/** Marks who made a group. */
export const GroupCrown = ({ channel, userId }: { channel: Channel | null; userId: string }) =>
  channel?.ownerId === userId ? <Crown className="crown" role="img" aria-label="Group owner" /> : null;

/** Everyone in the server or group chat that's open. */
export function MemberList() {
  const server = useStore((s) => s.servers.find((x) => x.id === s.serverId));
  const chat = useStore((s) => (s.serverId === null && s.channelId ? findChannel(s.channelId, s) : null));
  const users = useStore((s) => s.users);
  const presence = useStore((s) => s.presence);
  const members = server?.members ?? (chat && isGroup(chat) ? (chat.memberIds ?? []).map((userId) => ({ userId, role: "member" })) : null);
  if (!members) return null;
  const people = members
    .flatMap((m) => (users[m.userId] ? [{ user: users[m.userId]!, role: m.role }] : []))
    .sort((a, b) => a.user.displayName.localeCompare(b.user.displayName));
  const group = (label: string, list: typeof people) =>
    list.length > 0 && (
      <section>
        <h3>
          {label} ({list.length})
        </h3>
        {list.map(({ user, role }) => (
          <Person key={user.id} user={user} note={role === "owner" ? "Owner" : role === "admin" ? "Admin" : ""} dim={!presence[user.id]} mark={<GroupCrown channel={chat} userId={user.id} />} />
        ))}
      </section>
    );
  return (
    <aside className="panel members" aria-label="People">
      {group("Here now", people.filter((p) => presence[p.user.id]))}
      {group("Offline", people.filter((p) => !presence[p.user.id]))}
    </aside>
  );
}

function Person({ user, note, dim, mark }: { user: User; note: string; dim: boolean; mark: ReactNode }) {
  return (
    <button type="button" className={dim ? "person dim" : "person"} onClick={() => openModal({ kind: "profile", userId: user.id })}>
      <Avatar user={user} size={34} presence />
      <span className="dm-text">
        <span>
          {user.displayName} {mark} {user.isBot ? <span className="tag">Bot</span> : note && <span className="tag soft">{note}</span>}
        </span>
        <small><EmojiText text={user.statusText} /></small>
      </span>
    </button>
  );
}

export function SidePanel({ kind }: { kind: "pins" | "search" }) {
  return (
    <aside className="panel wide-panel" aria-label={kind === "pins" ? "Pinned messages" : "Search"}>
      <header>
        <h2>{kind === "pins" ? "Pinned messages" : "Search"}</h2>
        <IconButton label="Close" onClick={() => set({ sidePanel: null })}>
          <X />
        </IconButton>
      </header>
      {kind === "pins" ? <Pins /> : <SearchBox />}
    </aside>
  );
}

function Pins() {
  const channelId = useStore((s) => s.channelId);
  // Reload whenever a visible message's pin changes.
  const version = useStore((s) => s.messages[channelId ?? ""]?.items.filter((m) => m.pinned).map((m) => m.id).join());
  const [items, setItems] = useState<Message[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api<Message[]>("GET", `channels/${channelId}/pins`).then(
      (d) => live && setItems(d),
      (err) => live && setError(errorText(err)),
    );
    return () => void (live = false);
  }, [channelId, version]);
  if (error) return <p className="muted pad">{error}</p>;
  if (!items) return <p className="muted pad">Loading</p>;
  if (!items.length) return <p className="muted pad">Nothing pinned here yet. Pin a message from its menu to keep it handy.</p>;
  return <Results items={items} />;
}

function SearchBox() {
  const serverId = useStore((s) => s.serverId);
  const [q, setQ] = useState("");
  const [here, setHere] = useState(false);
  const channelId = useStore((s) => s.channelId);
  const [items, setItems] = useState<Message[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setError("");
    if (!q.trim()) return setItems(null);
    let live = true;
    const params = new URLSearchParams({ q });
    if (here && channelId) params.set("channelId", channelId);
    else if (serverId) params.set("serverId", serverId);
    const t = setTimeout(() => {
      api<Message[]>("GET", `search?${params}`).then(
        (d) => live && setItems(d),
        (err) => live && setError(errorText(err)),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, here, channelId, serverId]);
  return (
    <>
      <div className="search-box">
        <input className="input" type="search" placeholder="Search messages" aria-label="Search messages" autoFocus value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="check">
          <input type="checkbox" checked={here} onChange={(e) => setHere(e.target.checked)} /> Only this conversation
        </label>
      </div>
      {error && <p className="error pad">{error}</p>}
      {items && !items.length && <p className="muted pad">No messages match "{q.trim()}".</p>}
      {items && items.length > 0 && <Results items={items} />}
    </>
  );
}

function Results({ items }: { items: Message[] }) {
  return (
    <div className="results">
      {items.map((m) => (
        <Result key={m.id} message={m} />
      ))}
    </div>
  );
}

function Result({ message: m }: { message: Message }) {
  const channel = useStore((s) => findChannel(m.channelId, s));
  const title = useStore((s) => (channel ? channelTitle(channel, s) : ""));
  const text = plain(m.content) || (m.attachments[0]?.name ?? m.embeds[0]?.title ?? "");
  return (
    <div className="result">
      <AuthorPicture message={m} size={32} />
      <div>
        <header>
          <Author message={m} />
          <When at={m.createdAt} short />
        </header>
        <button type="button" onClick={() => selectChannel(m.channelId, m.id)}>
          <span className="clamp">{text}</span>
          <small>{channel?.type === "dm" ? title : `#${title}`}</small>
        </button>
      </div>
    </div>
  );
}
