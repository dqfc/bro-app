import { ArrowDown, AtSign, Hash, Menu, MessageCircle, Phone, Pin, Search, UserPlus, Users, Volume2 } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Channel, Message } from "../../../shared/protocol";
import { errorText } from "../api";
import { isTouch, save } from "../platform";
import { deliver, discard, loadAround, loadLatest, loadNewer, loadOlder, markRead } from "../socket";
import { channelTitle, findChannel, isGroup, openModal, set, toast, useStore } from "../store";
import { useVoice, voice } from "../voice";
import { isWatching } from "../notifications";
import { CallView } from "./Call";
import { Composer } from "./Composer";
import { Friends } from "./Friends";
import { EmojiText } from "./Emoji";
import { Avatar, DmPicture, IconButton } from "./kit";
import { MessageRow, PendingRow } from "./MessageRow";

export function Chat() {
  const channelId = useStore((s) => s.channelId);
  const channel = useStore((s) => findChannel(channelId, s));
  const inDms = useStore((s) => s.serverId === null);
  if (!channel) {
    if (inDms) return <Friends />;
    return (
      <div className="empty">
        <MessageCircle />
        <h2>Pick a conversation</h2>
        <p>Choose a channel or a person on the left.</p>
      </div>
    );
  }
  return <ChannelView key={channel.id} channel={channel} />;
}

function ChannelView({ channel }: { channel: Channel }) {
  const title = useStore((s) => channelTitle(channel, s));
  const person = useStore((s) => {
    const others = channel.type === "dm" && !isGroup(channel) ? (channel.memberIds ?? []).filter((id) => id !== s.me?.id) : [];
    return others.length === 1 ? s.users[others[0]!] : undefined;
  });
  const voicePeople = useStore((s) => s.voice.filter((v) => v.channelId === channel.id).length);
  const inThisCall = useVoice((s) => s.channelId === channel.id);
  const sidePanel = useStore((s) => s.sidePanel);
  const showMembers = useStore((s) => s.showMembers);
  const isVoice = channel.type === "voice";
  const Icon = isVoice ? Volume2 : channel.type === "dm" ? AtSign : Hash;
  const panel = (kind: "pins" | "search") => set({ sidePanel: sidePanel === kind ? null : kind });

  return (
    <div className="channel-view">
      <header className="top">
        <IconButton label="Show channels" className="only-narrow" onClick={() => set({ drawer: true })}>
          <Menu />
        </IconButton>
        {person ? (
          <button type="button" className="top-person" onClick={() => openModal({ kind: "profile", userId: person.id })}>
            <Avatar user={person} size={34} presence />
            <span className="dm-text">
              <h1>{title}</h1>
              {person.statusText && (
                <small>
                  <EmojiText text={person.statusText} />
                </small>
              )}
            </span>
          </button>
        ) : isGroup(channel) ? (
          <button type="button" className="top-person" title="Edit group" onClick={() => openModal({ kind: "edit-channel", channelId: channel.id })}>
            <DmPicture channel={channel} size={34} />
            <span className="dm-text">
              <h1>{title}</h1>
              <small>{channel.memberIds!.length === 1 ? "1 person" : `${channel.memberIds!.length} people`}</small>
            </span>
          </button>
        ) : (
          <>
            <Icon className="top-icon" aria-hidden />
            <h1>{title}</h1>
          </>
        )}
        {channel.topic && (
          <p className="topic" title={channel.topic}>
            <EmojiText text={channel.topic} />
          </p>
        )}
        <div className="top-actions">
          {channel.type === "dm" && !inThisCall && (
            <IconButton label={voicePeople ? "Join call" : "Start call"} onClick={() => void voice.join(channel.id)}>
              <Phone />
            </IconButton>
          )}
          {isGroup(channel) && (
            <IconButton label="Add people" onClick={() => openModal({ kind: "add-people", channelId: channel.id })}>
              <UserPlus />
            </IconButton>
          )}
          {!isVoice && (
            <IconButton label="Pinned messages" aria-pressed={sidePanel === "pins"} onClick={() => panel("pins")}>
              <Pin />
            </IconButton>
          )}
          <IconButton label="Search messages" aria-pressed={sidePanel === "search"} onClick={() => panel("search")}>
            <Search />
          </IconButton>
          {(channel.serverId || isGroup(channel)) && !isTouch && (
            <IconButton
              label="People"
              aria-pressed={showMembers && !sidePanel}
              onClick={() => {
                const next = sidePanel ? true : !showMembers;
                save("showMembers", next);
                set({ showMembers: next, sidePanel: null });
              }}
            >
              <Users />
            </IconButton>
          )}
        </div>
      </header>
      {(isVoice || inThisCall || voicePeople > 0) && channel.type !== "text" && <CallView channel={channel} full={isVoice} />}
      {!isVoice && (
        <>
          <Messages channel={channel} title={title} />
          <Composer channel={channel} title={title} />
        </>
      )}
    </div>
  );
}

const DAY = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** Messages close together from one author share a single header. */
function startsGroup(prev: Message | undefined, m: Message) {
  return (
    !prev ||
    prev.authorId !== m.authorId ||
    prev.webhook?.name !== m.webhook?.name ||
    !!prev.system ||
    m.createdAt - prev.createdAt > 5 * 60_000 ||
    !!m.replyTo ||
    m.replyDeleted
  );
}

function Messages({ channel, title }: { channel: Channel; title: string }) {
  const list = useStore((s) => s.messages[channel.id]);
  const pending = useStore((s) => s.pending[channel.id]);
  const jumpTo = useStore((s) => s.jumpTo);
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  /** First and last ids plus height from the last render, to hold position. */
  const before = useRef<{ first?: number; last?: number; height: number }>({ height: 0 });
  /** The size when the position was last settled. */
  const size = useRef({ view: 0, all: 0 });
  const [away, setAway] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Where you'd read up to when you opened the channel. The marker stays put.
  const [newFrom] = useState(() => {
    const s = useStore.getState();
    const read = s.reads[channel.id]?.lastReadId ?? 0;
    return channel.lastMessageId > read ? read : null;
  });

  const load = (run: () => Promise<unknown>) => {
    setFailed(null);
    run().catch((err) => setFailed(errorText(err)));
  };

  useEffect(() => {
    if (jumpTo && !list?.items.some((m) => m.id === jumpTo)) load(() => loadAround(channel.id, jumpTo));
    else if (!list) load(() => loadLatest(channel.id));
  }, [list === undefined, jumpTo]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !list) return;
    const first = list.items[0]?.id;
    const last = list.items.at(-1)?.id;
    const old = before.current;
    if (old.first !== undefined && first !== undefined && first < old.first && last === old.last) {
      // Older messages were added on top, so shift down by their height.
      el.scrollTop += el.scrollHeight - old.height;
    } else if (atBottom.current && !jumpTo) {
      el.scrollTop = el.scrollHeight;
    }
    before.current = { first, last, height: el.scrollHeight };
  }, [list, pending]);

  useEffect(() => {
    if (!jumpTo || !list) return;
    const row = box.current?.querySelector(`[data-id="${jumpTo}"]`);
    if (!row) return;
    atBottom.current = false;
    row.scrollIntoView({ block: "center" });
    row.classList.add("flash");
    const t = setTimeout(() => {
      row.classList.remove("flash");
      set({ jumpTo: null });
    }, 1600);
    return () => clearTimeout(t);
  }, [jumpTo, list]);

  // Images and the on-screen keyboard change the height after layout.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const stick = new ResizeObserver(() => {
      if (atBottom.current) el.scrollTop = el.scrollHeight;
      before.current.height = el.scrollHeight;
      size.current = { view: el.clientHeight, all: el.scrollHeight };
    });
    stick.observe(el);
    if (el.firstElementChild) stick.observe(el.firstElementChild);
    return () => stick.disconnect();
  }, [!!list]);

  useEffect(() => {
    if (list && isWatching(channel.id)) markRead(channel.id);
  }, [!!list]);

  const onScroll = () => {
    const el = box.current!;
    // Something opened or grew, such as a call. That isn't you scrolling up, and the observer above is about to catch up.
    if (atBottom.current && (el.clientHeight !== size.current.view || el.scrollHeight !== size.current.all)) return;
    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = fromBottom < 60 && !list?.hasAfter;
    setAway(fromBottom > 600 || !!list?.hasAfter);
    if (el.scrollTop < 400 && list?.hasBefore) load(() => loadOlder(channel.id));
    if (fromBottom < 400 && list?.hasAfter) load(() => loadNewer(channel.id));
  };

  const toLatest = () => {
    atBottom.current = true;
    set({ jumpTo: null });
    if (list?.hasAfter) load(() => loadLatest(channel.id));
    else box.current!.scrollTop = box.current!.scrollHeight;
  };

  return (
    <div className="messages-wrap">
      <div className="messages" ref={box} onScroll={onScroll} role="log" aria-label={`Messages in ${title}`} tabIndex={-1}>
        {failed && !list && (
          <div className="empty">
            <p>{failed}</p>
            <button type="button" className="btn plain" onClick={() => load(() => loadLatest(channel.id))}>
              Try again
            </button>
          </div>
        )}
        {list && (
          <div className="messages-inner">
            {!list.hasBefore && (
              <div className="beginning">
                <h2>{channel.type === "dm" ? title : `#${title}`}</h2>
                <p>{channel.type === "dm" ? "This is the start of your conversation." : "This is the start of the channel."}</p>
              </div>
            )}
            {list.items.map((m, i) => {
              const prev = list.items[i - 1];
              const newDay = !prev || !sameDay(prev.createdAt, m.createdAt);
              const isNew = newFrom !== null && m.id > newFrom && (!prev || prev.id <= newFrom) && i > 0;
              return (
                <Fragment key={m.id}>
                  {newDay && (
                    <div className="day">
                      <span>{DAY.format(m.createdAt)}</span>
                    </div>
                  )}
                  {isNew && (
                    <div className="day new">
                      <span>New</span>
                    </div>
                  )}
                  <MessageRow message={m} channel={channel} head={newDay || isNew || startsGroup(prev, m)} />
                </Fragment>
              );
            })}
            {pending?.map((p) => (
              <PendingRow
                key={p.nonce}
                message={p}
                onRetry={() => void deliver(channel.id, p.nonce)}
                onDiscard={() => {
                  discard(channel.id, p.nonce);
                  toast("Message discarded");
                }}
              />
            ))}
          </div>
        )}
      </div>
      {away && (
        <button type="button" className="to-latest" onClick={toLatest}>
          <ArrowDown /> Latest messages
        </button>
      )}
    </div>
  );
}
