import {
  ChevronDown,
  Hash,
  Headphones,
  HeadphoneOff,
  MessageCircle,
  Mic,
  MicOff,
  MonitorUp,
  PhoneOff,
  Plus,
  Settings,
  UserPlus,
  Users,
  Video,
  Volume2,
} from "lucide-react";
import { useState } from "react";
import { STATUSES, type Channel, type PresenceStatus, type Server, type VoiceState } from "../../../shared/protocol";
import { api } from "../api";
import { save } from "../platform";
import { send } from "../socket";
import {
  canManage,
  channelTitle,
  dmName,
  findChannel,
  friendRequests,
  isGroup,
  isUnread,
  mentionsIn,
  myRole,
  openFriends,
  openModal,
  selectChannel,
  selectServer,
  set,
  useStore,
} from "../store";
import { useVoice, voice } from "../voice";
import { Avatar, DmPicture, IconButton, ServerIcon, STATUS_LABEL, StatusDot, useDismiss } from "./kit";
import { EmojiText } from "./Emoji";

const Badge = ({ n }: { n: number }) => (n ? <span className="badge" aria-label={`${n} unread`}>{n > 99 ? "99+" : n}</span> : null);

export function Sidebar() {
  const serverId = useStore((s) => s.serverId);
  const server = useStore((s) => s.servers.find((x) => x.id === serverId));
  return (
    <div className="side">
      <Rail />
      <div className="sidebar">
        {server ? <ServerPane server={server} /> : <DmPane />}
        <VoiceBar />
        <MeBar />
      </div>
    </div>
  );
}

function Rail() {
  const state = useStore();
  return (
    <nav className="rail" aria-label="Servers">
      <button
        type="button"
        className={`rail-item home ${state.serverId === null ? "on" : ""}`}
        aria-label="Direct messages"
        title="Direct messages"
        onClick={() => selectServer(null)}
      >
        <MessageCircle />
        <Badge n={state.dms.reduce((n, c) => n + mentionsIn(c, state), friendRequests(state))} />
      </button>
      <hr />
      {state.servers.map((s) => {
        const text = s.channels.filter((c) => c.type === "text");
        return (
          <button
            type="button"
            key={s.id}
            className={`rail-item ${s.id === state.serverId ? "on" : ""} ${text.some((c) => isUnread(c, state)) ? "unread" : ""}`}
            aria-label={s.name}
            title={s.name}
            onClick={() => selectServer(s.id)}
          >
            <ServerIcon server={s} />
            <Badge n={text.reduce((n, c) => n + mentionsIn(c, state), 0)} />
          </button>
        );
      })}
      <button
        type="button"
        className="rail-item add"
        aria-label="Add a server"
        title="Add a server"
        onClick={() => openModal({ kind: "add-server" })}
      >
        <Plus />
      </button>
    </nav>
  );
}

function ServerPane({ server }: { server: Server }) {
  const [menu, setMenu] = useState(false);
  const ref = useDismiss(menu, () => setMenu(false));
  const manage = useStore((s) => canManage(server.id, s));
  const role = useStore((s) => myRole(server.id, s));
  const item = (label: string, run: () => void, danger = false) => (
    <button
      type="button"
      role="menuitem"
      className={danger ? "danger" : ""}
      onClick={() => {
        setMenu(false);
        run();
      }}
    >
      {label}
    </button>
  );
  return (
    <>
      <div className="side-head" ref={ref}>
        <button type="button" className="server-name" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <span>{server.name}</span>
          <ChevronDown />
        </button>
        {menu && (
          <div className="menu" role="menu">
            {manage && item("Invite people", () => openModal({ kind: "invite", serverId: server.id }))}
            {manage && item("Server settings", () => openModal({ kind: "server-settings", serverId: server.id }))}
            {manage && item("Create channel", () => openModal({ kind: "create-channel", serverId: server.id, type: "text" }))}
            {role === "owner" ? null : item(
              "Leave server",
              () =>
                openModal({
                  kind: "confirm",
                  title: `Leave ${server.name}?`,
                  body: "You'll need a new invite to come back.",
                  action: "Leave server",
                  run: () => api("POST", `servers/${server.id}/leave`, {}),
                }),
              true,
            )}
          </div>
        )}
      </div>
      <div className="side-scroll">
        {(["text", "voice"] as const).map((type) => (
          <section key={type} aria-label={type === "text" ? "Text channels" : "Voice channels"}>
            <h3>
              {type === "text" ? "Text" : "Voice"}
              {manage && (
                <IconButton
                  label={`Create ${type} channel`}
                  onClick={() => openModal({ kind: "create-channel", serverId: server.id, type })}
                >
                  <Plus />
                </IconButton>
              )}
            </h3>
            {server.channels
              .filter((c) => c.type === type)
              .map((c) => (
                <ChannelRow key={c.id} channel={c} manage={manage} />
              ))}
          </section>
        ))}
        {manage && server.members.length < 2 && (
          <button type="button" className="nudge" onClick={() => openModal({ kind: "invite", serverId: server.id })}>
            <UserPlus />
            <span>
              <strong>It's just you in here</strong>
              Send someone an invite link
            </span>
          </button>
        )}
      </div>
    </>
  );
}

function ChannelRow({ channel, manage }: { channel: Channel; manage: boolean }) {
  const selected = useStore((s) => s.channelId === channel.id);
  const unread = useStore((s) => channel.type === "text" && isUnread(channel, s));
  const mentions = useStore((s) => mentionsIn(channel, s));
  const allVoice = useStore((s) => s.voice);
  const people = channel.type === "voice" ? allVoice.filter((v) => v.channelId === channel.id) : [];
  return (
    <div className={`channel ${selected ? "on" : ""} ${unread ? "unread" : ""}`}>
      <div className="channel-line">
        <button
          type="button"
          className="channel-main"
          aria-current={selected ? "page" : undefined}
          onClick={() => {
            selectChannel(channel.id);
            if (channel.type === "voice") void voice.join(channel.id);
          }}
        >
          {channel.type === "voice" ? <Volume2 /> : <Hash />}
          <span>{channel.name}</span>
          <Badge n={mentions} />
        </button>
        {manage && (
          <IconButton label={`Edit ${channel.name}`} onClick={() => openModal({ kind: "edit-channel", channelId: channel.id })}>
            <Settings />
          </IconButton>
        )}
      </div>
      {people.map((v) => (
        <VoicePerson key={v.connId} v={v} />
      ))}
    </div>
  );
}

function VoicePerson({ v }: { v: VoiceState }) {
  const user = useStore((s) => s.users[v.userId]);
  const speaking = useVoice((s) => !!s.speaking[v.connId]);
  return (
    <button
      type="button"
      className={`voice-person ${speaking ? "speaking" : ""}`}
      onClick={() => openModal({ kind: "profile", userId: v.userId })}
    >
      <Avatar user={user} size={24} />
      <span>{user?.displayName}</span>
      {v.screen && <MonitorUp aria-label="Sharing their screen" />}
      {v.camera && <Video aria-label="Camera on" />}
      {v.deafened ? <HeadphoneOff aria-label="Deafened" /> : v.muted && <MicOff aria-label="Muted" />}
    </button>
  );
}

function DmPane() {
  const state = useStore();
  return (
    <>
      <div className="side-head">
        <span className="server-name">Direct messages</span>
        <IconButton label="New message" onClick={() => openModal({ kind: "new-dm" })}>
          <Plus />
        </IconButton>
      </div>
      <div className="side-scroll">
        <button
          type="button"
          className={`dm friends-btn ${state.channelId ? "" : "on"}`}
          aria-current={state.channelId ? undefined : "page"}
          onClick={openFriends}
        >
          <Users />
          <span className="dm-text">Friends</span>
          <Badge n={friendRequests(state)} />
        </button>
        {!state.dms.length && (
          <button type="button" className="nudge" onClick={() => openModal({ kind: "new-dm" })}>
            <MessageCircle />
            <span>
              <strong>No conversations yet</strong>
              Message one person, or start a group
            </span>
          </button>
        )}
        {state.dms.map((c) => {
          const others = (c.memberIds ?? []).filter((id) => id !== state.me?.id);
          const inCall = state.voice.some((v) => v.channelId === c.id);
          return (
            <button
              type="button"
              key={c.id}
              className={`dm ${c.id === state.channelId ? "on" : ""} ${isUnread(c, state) ? "unread" : ""}`}
              onClick={() => selectChannel(c.id)}
            >
              <DmPicture channel={c} size={34} presence />
              <span className="dm-text">
                <span>{dmName(c, state)}</span>
                <small>
                  {inCall
                    ? "In a call"
                    : isGroup(c)
                      ? `${others.length + 1} ${others.length ? "people" : "person"}`
                      : <EmojiText text={state.users[others[0] ?? ""]?.statusText ?? ""} />}
                </small>
              </span>
              <Badge n={mentionsIn(c, state)} />
            </button>
          );
        })}
      </div>
    </>
  );
}

function VoiceBar() {
  const { channelId, joining, connected } = useVoice();
  const channel = useStore((s) => findChannel(channelId, s));
  const title = useStore((s) => (channel ? channelTitle(channel, s) : ""));
  const others = useStore((s) => s.voice.filter((v) => v.channelId === channelId && v.userId !== s.me?.id).length);
  if (!channelId && !joining) return null;
  const waiting = joining || Object.values(connected).filter(Boolean).length < others;
  return (
    <div className="voice-bar">
      <button type="button" onClick={() => channelId && selectChannel(channelId)}>
        <strong className={waiting ? "waiting" : ""}>{joining ? "Joining" : waiting ? "Connecting" : "In call"}</strong>
        <span>{title}</span>
      </button>
      <IconButton label="Leave call" className="hangup" onClick={() => void voice.leave()}>
        <PhoneOff />
      </IconButton>
    </div>
  );
}

function MeBar() {
  const me = useStore((s) => s.me);
  const status = useStore((s) => s.myStatus);
  const { muted, deafened, channelId } = useVoice();
  const [menu, setMenu] = useState(false);
  const ref = useDismiss(menu, () => setMenu(false));
  const choose = (next: PresenceStatus) => {
    save("status", next);
    set({ myStatus: next });
    send({ op: "status", status: next });
    setMenu(false);
  };
  return (
    <div className="me-bar" ref={ref}>
      {menu && (
        <div className="menu up" role="menu">
          {STATUSES.map((x) => (
            <button type="button" role="menuitemradio" aria-checked={x === status} key={x} onClick={() => choose(x)}>
              <StatusDot status={x} /> {STATUS_LABEL[x]}
            </button>
          ))}
          <button type="button" role="menuitem" onClick={() => (setMenu(false), openModal({ kind: "accounts" }))}>
            <Users aria-hidden /> Switch account
          </button>
        </div>
      )}
      <button type="button" className="me-btn" aria-haspopup="menu" aria-expanded={menu} title="Status and accounts" onClick={() => setMenu(!menu)}>
        <span className="avatar-wrap">
          <Avatar user={me ?? undefined} size={34} />
          <StatusDot status={status} />
        </span>
        <span className="me-text">
          <strong>{me?.displayName}</strong>
          <small>{me?.statusText ? <EmojiText text={me.statusText} /> : STATUS_LABEL[status]}</small>
        </span>
      </button>
      {channelId && (
        <>
          <IconButton label={muted || deafened ? "Unmute" : "Mute"} aria-pressed={muted || deafened} onClick={() => voice.toggleMute()}>
            {muted || deafened ? <MicOff /> : <Mic />}
          </IconButton>
          <IconButton label={deafened ? "Undeafen" : "Deafen"} aria-pressed={deafened} onClick={() => voice.toggleDeafen()}>
            {deafened ? <HeadphoneOff /> : <Headphones />}
          </IconButton>
        </>
      )}
      <IconButton label="Settings" onClick={() => openModal({ kind: "settings" })}>
        <Settings />
      </IconButton>
    </div>
  );
}
