import { CornerUpLeft, CornerUpRight, Download, ExternalLink, EyeOff, File as FileIcon, Image as ImageIcon, LogIn, MoreHorizontal, Pencil, Phone, Pin, Play, SmilePlus, UserMinus, UserPlus } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Attachment, Channel, Embed, EmbedMedia, EmbedPart, Message } from "../../../shared/protocol";
import { api } from "../api";
import { isKlipy, lookUp, toKeep, type GifMedia } from "../gifs";
import { imagesIn, isPicture, picturesFrom, sizes, type LinkedImage } from "../images";
import { invitesIn } from "../invites";
import { Markdown, inline, Link, plain } from "../markdown";
import { formatBytes, mediaUrl } from "../media";
import { apiBase, openExternal } from "../platform";
import { canManage, openModal, selectChannel, set, useStore, type PendingMessage } from "../store";
import { Components, runMenuCommand, useMenuCommands } from "./Apps";
import { EmojiView } from "./Emoji";
import { EmojiPicker } from "./EmojiPicker";
import { FavoriteButton } from "./GifPicker";
import { InviteCard } from "./Invite";
import { GifVideo } from "./GifVideo";
import { useSwipe } from "./swipe";
import { VideoPlayer } from "./VideoPlayer";
import { attempt, Avatar, copy, IconButton, Picture, useDismiss } from "./kit";

const EVENTS = { join: LogIn, pin: Pin, add: UserPlus, name: Pencil, icon: ImageIcon, remove: UserMinus, call: Phone };

const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const FULL = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" });
const SHORT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function When({ at, short }: { at: number; short?: boolean }) {
  return (
    <time dateTime={new Date(at).toISOString()} title={FULL.format(at)}>
      {(short ? SHORT : TIME).format(at)}
    </time>
  );
}

const Tag = ({ children }: { children: string }) => <span className="tag">{children}</span>;

export function Author({ message }: { message: Message }) {
  const user = useStore((s) => s.users[message.authorId]);
  if (message.webhook) {
    return (
      <span className="author">
        {message.webhook.name} <Tag>Webhook</Tag>
      </span>
    );
  }
  return (
    <button type="button" className="author" onClick={() => openModal({ kind: "profile", userId: message.authorId })}>
      {user?.displayName ?? "Unknown"} {user?.isBot && <Tag>Bot</Tag>}
    </button>
  );
}

export function AuthorPicture({ message, size = 40 }: { message: Message; size?: number }) {
  const user = useStore((s) => s.users[message.authorId]);
  if (message.webhook) {
    return (
      <span className="avatar" style={{ "--size": `${size}px` } as React.CSSProperties}>
        <Picture id={message.webhook.name} name={message.webhook.name} url={message.webhook.avatarUrl} />
      </span>
    );
  }
  return <Avatar user={user} size={size} />;
}

export const MessageRow = memo(function MessageRow({ message: m, channel, head }: { message: Message; channel: Channel; head: boolean }) {
  const me = useStore((s) => s.me);
  const manage = useStore((s) => canManage(channel.serverId, s));
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<"emoji" | "menu" | null>(null);
  const ref = useDismiss(open !== null, () => setOpen(null));
  const mine = m.authorId === me?.id;
  const Event = m.system && EVENTS[m.system];
  const canEdit = mine && !m.system && !m.forwarded;
  const forward = () => openModal({ kind: "forward", message: m });
  const path = `channels/${m.channelId}/messages/${m.id}`;
  const linked = useLinkedImages(m.system ? "" : m.content, m.previews);
  const commands = useMenuCommands(open === "menu" ? m.channelId : null, "message");
  const canPin = !m.system && !m.onlyYou && (manage || !channel.serverId);

  const react = (emoji: string) => {
    setOpen(null);
    const on = m.reactions.find((r) => r.emoji === emoji)?.userIds.includes(me!.id);
    void attempt(api(on ? "DELETE" : "PUT", `${path}/reactions/${encodeURIComponent(emoji)}`, on ? undefined : {}));
  };
  const remove = (e?: React.MouseEvent) => {
    setOpen(null);
    // Shift skips the question.
    if (e?.shiftKey) return void attempt(api("DELETE", path));
    openModal({
      kind: "confirm",
      title: "Delete this message?",
      body: m.attachments.some((a) => !a.url.startsWith("/api/"))
        ? "It'll be gone for everyone here. The image itself may stay on the image host for anyone who has its link."
        : "It'll be gone for everyone.",
      action: "Delete message",
      run: () => api("DELETE", path),
    });
  };
  const reply = () => {
    set((s) => ({ replyingTo: { ...s.replyingTo, [m.channelId]: m } }));
    document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
  };

  const swipe = useSwipe(!m.system && !m.onlyYou && !editing, reply);

  return (
    <article
      data-id={m.id}
      className={`msg ${head ? "head" : ""} ${m.system ? "system" : ""} ${me && m.mentions.includes(me.id) ? "pinged" : ""} ${open ? "open" : ""}`}
      {...swipe}
      onContextMenu={(e) => {
        // Long press on a phone opens the actions. Text and links keep theirs.
        if (!matchMedia("(pointer: coarse)").matches || (e.target as Element).closest("a, img, video")) return;
        e.preventDefault();
        setOpen("menu");
      }}
    >
      <CornerUpLeft className="swipe-hint" aria-hidden />
      {!m.system && (m.replyTo || m.replyDeleted) && <ReplyLine message={m} />}
      <div className="gutter">{Event ? <Event aria-hidden /> : head ? <AuthorPicture message={m} /> : <When at={m.createdAt} />}</div>
      <div className="msg-main">
        {m.system && (
          <p>
            <Author message={m} />{" "}
            {m.system === "pin" && m.replyTo ? (
              <>
                pinned{" "}
                <button type="button" className="link" onClick={() => selectChannel(m.channelId, m.replyTo!.id)}>
                  a message
                </button>
              </>
            ) : (
              m.content
            )}{" "}
            <When at={m.createdAt} />
          </p>
        )}
        {head && !m.system && (
          <header>
            <Author message={m} />
            <When at={m.createdAt} />
            {m.pinned && <Pin className="pinned" aria-label="Pinned" />}
          </header>
        )}
        {m.forwarded && <ForwardedFrom from={m.forwarded} />}
        {m.usedBy && <UsedBy by={m.usedBy} />}
        {editing ? (
          <EditBox message={m} path={path} onDone={() => setEditing(false)} />
        ) : (
          m.content &&
          !linked.alone &&
          !m.system && (
            <div className="content">
              <Markdown text={m.content} />
              {m.editedAt && (
                <span className="edited" title={FULL.format(m.editedAt)}>
                  edited
                </span>
              )}
            </div>
          )
        )}
        {linked.view}
        {invitesIn(m.content).map((code) => (
          <InviteCard key={code} code={code} />
        ))}
        <Attachments items={m.attachments} />
        {[...m.embeds, ...m.previews.filter((e) => !isPicture(e))].map((e, i) => (
          <EmbedCard key={i} embed={e} />
        ))}
        {!!m.components?.length && <Components message={m} />}
        {m.onlyYou && (
          <p className="only-you">
            <EyeOff aria-hidden /> Only you can see this.{" "}
            <button type="button" className="link" onClick={() => void attempt(api("DELETE", path))}>
              Dismiss
            </button>
          </p>
        )}
        {m.reactions.length > 0 && (
          <div className="reactions">
            {m.reactions.map((r) => (
              <ReactionPill key={r.emoji} emoji={r.emoji} userIds={r.userIds} mine={r.userIds.includes(me?.id ?? "")} onClick={() => react(r.emoji)} />
            ))}
          </div>
        )}
      </div>
      <div className="msg-actions" ref={ref}>
        <IconButton label="Add reaction" aria-expanded={open === "emoji"} onClick={() => setOpen(open === "emoji" ? null : "emoji")}>
          <SmilePlus />
        </IconButton>
        {!m.onlyYou && (
          <IconButton label="Reply" onClick={reply}>
            <CornerUpLeft />
          </IconButton>
        )}
        {!m.system && !m.onlyYou && (
          <IconButton label="Forward" onClick={forward}>
            <CornerUpRight />
          </IconButton>
        )}
        {canEdit && (
          <IconButton label="Edit" onClick={() => setEditing(true)}>
            <Pencil />
          </IconButton>
        )}
        <IconButton label="More" aria-expanded={open === "menu"} onClick={() => setOpen(open === "menu" ? null : "menu")}>
          <MoreHorizontal />
        </IconButton>
        {open === "emoji" && <EmojiPicker onPick={react} />}
        {open === "menu" && (
          <div className="menu right" role="menu" onClick={(e) => (e.target as Element).closest("button") && setOpen(null)}>
            {!m.onlyYou && (
              <button type="button" role="menuitem" onClick={reply}>
                Reply
              </button>
            )}
            {!m.system && !m.onlyYou && (
              <button type="button" role="menuitem" onClick={forward}>
                Forward
              </button>
            )}
            {m.content && (
              <button type="button" role="menuitem" onClick={() => copy(m.content, "Message copied")}>
                Copy text
              </button>
            )}
            {canEdit && (
              <button type="button" role="menuitem" onClick={() => setEditing(true)}>
                Edit
              </button>
            )}
            {canPin && (
              <button type="button" role="menuitem" onClick={() => void attempt(api(m.pinned ? "DELETE" : "PUT", `${path}/pin`, m.pinned ? undefined : {}))}>
                {m.pinned ? "Unpin" : "Pin"}
              </button>
            )}
            <button type="button" role="menuitem" onClick={() => copy(String(m.id), "Message ID copied")}>
              Copy ID
            </button>
            {!m.system &&
              commands.map((c) => (
                <button type="button" role="menuitem" key={c.bot.id + c.command.name} onClick={() => void attempt(runMenuCommand(m.channelId, c, m.id))}>
                  {c.command.name} <small className="muted">{c.bot.displayName}</small>
                </button>
              ))}
            {(mine || manage) && (
              <button type="button" role="menuitem" className="danger" onClick={remove}>
                Delete
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
});

function ReactionPill({ emoji, userIds, mine, onClick }: { emoji: string; userIds: string[]; mine: boolean; onClick: () => void }) {
  const users = useStore((s) => s.users);
  const names = userIds.map((id) => users[id]?.displayName ?? "Unknown").join(", ");
  return (
    <button type="button" className={mine ? "reaction on" : "reaction"} aria-pressed={mine} title={names} aria-label={`${emoji}, ${names}`} onClick={onClick}>
      <span>
        <EmojiView emoji={emoji} />
      </span>{" "}
      {userIds.length}
    </button>
  );
}

function UsedBy({ by }: { by: NonNullable<Message["usedBy"]> }) {
  const name = useStore((s) => s.users[by.userId]?.displayName);
  return (
    <p className="forwarded">
      {name ?? "Someone"} used {by.name}
    </p>
  );
}

function ForwardedFrom({ from }: { from: NonNullable<Message["forwarded"]> }) {
  const known = useStore((s) => (from.authorId ? s.users[from.authorId]?.displayName : undefined));
  return (
    <p className="forwarded">
      <CornerUpRight aria-hidden /> Forwarded from {known ?? from.name}
    </p>
  );
}

function ReplyLine({ message }: { message: Message }) {
  const r = message.replyTo;
  const user = useStore((s) => (r ? s.users[r.authorId] : undefined));
  if (!r) return <div className="reply-line gone">Original message was deleted</div>;
  return (
    <button type="button" className="reply-line" onClick={() => selectChannel(message.channelId, r.id)}>
      <strong>{r.webhookName ?? user?.displayName ?? "Unknown"}</strong>
      <span>{plain(r.content) || (r.hasAttachments ? "Sent a file" : "Sent a message")}</span>
    </button>
  );
}

function EditBox({ message, path, onDone }: { message: Message; path: string; onDone: () => void }) {
  const [text, setText] = useState(message.content);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const save = () => {
    const next = text.trim();
    if (next === message.content) return onDone();
    if (!next && !message.attachments.length) return;
    void attempt(api("PATCH", path, { content: next }).then(onDone));
  };
  return (
    <div className="edit-box">
      <textarea
        ref={ref}
        className="input grow"
        value={text}
        aria-label="Edit message"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onDone();
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            save();
          }
        }}
      />
      <div>
        <button type="button" className="link" onClick={save}>
          Save
        </button>
        <button type="button" className="link" onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Reserves the right space before media loads, so the chat doesn't jump. */
function box(a: { width: number | null; height: number | null }, maxW = 420, maxH = 340): React.CSSProperties {
  if (!a.width || !a.height) return { maxWidth: maxW, maxHeight: maxH };
  const scale = Math.min(1, maxW / a.width, maxH / a.height);
  return { width: Math.round(a.width * scale), aspectRatio: `${a.width} / ${a.height}` };
}

function Attachments({ items }: { items: Attachment[] }) {
  if (!items.length) return null;
  return (
    <div className="attachments">
      {items.map((a) => (
        <AttachmentView key={a.id} a={a} />
      ))}
    </div>
  );
}

/** Pictures a message links to. If that's all it says, the link itself is hidden. */
function useLinkedImages(text: string, previews?: Embed[]) {
  const [broken, setBroken] = useState<string[]>([]);
  const images = useMemo(() => [...imagesIn(text), ...picturesFrom(previews ?? [])], [text, previews]).filter((i) => !broken.includes(i.link));
  return {
    alone: images.length === 1 && text.trim() === images[0]!.link,
    view: images.length > 0 && (
      <div className="attachments">
        {images.map((i) => (
          <LinkedPicture key={i.link} image={i} onBroken={() => setBroken((all) => [...all, i.link])} />
        ))}
      </div>
    ),
  };
}

function LinkedPicture({ image, onBroken }: { image: LinkedImage; onBroken: () => void }) {
  const [gif, setGif] = useState(() => {
    const known = image.klipy && lookUp(image.klipy);
    return known && "src" in known ? known : null;
  });
  useEffect(() => {
    if (!image.klipy || gif) return;
    let here = true;
    Promise.resolve(lookUp(image.klipy)).then(
      (found) => here && setGif(found),
      () => here && onBroken(),
    );
    return () => void (here = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (image.klipy && !gif) return <div className="media" style={{ width: 260, height: 180 }} />;
  const a = gif ? { ...image, url: gif.src, width: gif.width, height: gif.height } : image;
  return <AttachmentView a={a} link={image.link} gif={gif} onBroken={onBroken} />;
}

interface AttachmentProps {
  a: Attachment;
  /** The link it came from, if it wasn't attached. */
  link?: string;
  /** What KLIPY has for it. */
  gif?: GifMedia | null;
  onBroken?: () => void;
}

function AttachmentView({ a, link, gif: media, onBroken }: AttachmentProps) {
  const [broken, setBroken] = useState(false);
  const [size, setSize] = useState(() => sizes.get(a.url));
  const src = mediaUrl(a.url);
  if (!broken && /^image\/(?!svg)/.test(a.type)) {
    const sized = a.width && a.height ? a : { ...a, width: size?.width ?? null, height: size?.height ?? null };
    const gif = a.type === "image/gif" || isKlipy(a.url);
    return (
      <div className="media-wrap">
        <button
          type="button"
          className="media"
          // A stand-in size until it loads, so the chat moves as little as possible.
          style={sized.width ? box(sized) : { width: 260, height: 180 }}
          onClick={() => openModal({ kind: "image", src: src!, name: a.name, videos: media?.videos })}
        >
          <GifVideo videos={media?.videos ?? []} label={a.name}>
            <img
              src={a.type === "image/gif" ? src : (mediaUrl(a.thumbUrl) ?? src)}
              alt={a.name}
              loading="lazy"
              referrerPolicy="no-referrer"
              onLoad={(e) => {
                if (sized.width) return;
                const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
                sizes.set(a.url, { width, height });
                setSize({ width, height });
              }}
              onError={() => (onBroken ? onBroken() : setBroken(true))}
            />
          </GifVideo>
        </button>
        {gif && <FavoriteButton gif={{ url: link ?? apiBase() + a.url, previewUrl: media?.previewUrl ?? null, videoUrl: toKeep(media?.previewVideos ?? []), width: sized.width ?? null, height: sized.height ?? null }} />}
      </div>
    );
  }
  if (!broken && a.type.startsWith("video/")) {
    // How big a linked one is only turns out once it has loaded.
    const style = !link ? box(a) : size ? box({ ...a, ...size }) : { width: 340, aspectRatio: "16 / 9" };
    const learn = (width: number, height: number) => {
      sizes.set(a.url, { width, height });
      setSize({ width, height });
    };
    return <VideoPlayer src={src} name={a.name} file={mediaUrl(a.url, true)} style={style} onSize={link ? learn : undefined} onError={() => (onBroken ? onBroken() : setBroken(true))} />;
  }
  return (
    <div className="file">
      <FileIcon aria-hidden />
      <span className="file-text">
        <strong>{a.name}</strong>
        <small>
          {formatBytes(a.size)}
          {broken && a.type.startsWith("video/") && ". This format can't play here, but you can download it."}
        </small>
      </span>
      <a className="icon-btn" href={mediaUrl(a.url, true)} download={a.name} target="_blank" rel="noopener noreferrer" aria-label={`Download ${a.name}`} title="Download">
        <Download />
      </a>
      {!broken && a.type.startsWith("audio/") && <audio src={src} controls preload="none" onError={() => setBroken(true)} />}
    </div>
  );
}

/** A picture or video in a gallery. Alone, it keeps its own shape. */
function GalleryItem({ item, alone }: { item: EmbedMedia; alone: boolean }) {
  const [hidden, setHidden] = useState(!!item.spoiler);
  const [broken, setBroken] = useState(false);
  const [size, setSize] = useState(() => (item.width && item.height ? { width: item.width, height: item.height } : sizes.get(item.url)));
  const style = !alone ? undefined : size ? box(size, 460) : { width: 460, aspectRatio: "16 / 9" };
  if (hidden) {
    return (
      <button type="button" className="gallery-item hidden" style={style} onClick={() => setHidden(false)}>
        Spoiler
      </button>
    );
  }
  if (broken) {
    return (
      <div className="gallery-item hidden" style={style}>
        <Link href={item.url}>{item.label ?? (item.video ? "Open video" : "Open picture")}</Link>
      </div>
    );
  }
  const learn = (width: number, height: number) => {
    sizes.set(item.url, { width, height });
    setSize({ width, height });
  };
  const name = item.label ?? (item.video ? "Video" : "Picture");
  if (item.video) return <VideoPlayer src={item.url} name={name} file={item.url} style={style} onSize={learn} onError={() => setBroken(true)} />;
  return (
    <button type="button" className="gallery-item" style={style} onClick={() => openModal({ kind: "image", src: item.url, name })}>
      <img src={item.url} alt={item.label ?? ""} loading="lazy" referrerPolicy="no-referrer" onLoad={(e) => learn(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} onError={() => setBroken(true)} />
    </button>
  );
}

const LinkButton = ({ label, url }: { label: string; url: string }) => (
  <button type="button" className="btn plain" onClick={() => void openExternal(url)}>
    {label}
    <ExternalLink aria-hidden />
  </button>
);

function Part({ part: p }: { part: EmbedPart }) {
  const [broken, setBroken] = useState(false);
  switch (p.type) {
    case "text":
      return (
        <div className="part">
          {p.text && <Markdown text={p.text} />}
          {p.thumbUrl && !broken && (
            <button type="button" className="part-thumb" onClick={() => openModal({ kind: "image", src: p.thumbUrl!, name: p.thumbLabel ?? "Picture" })} aria-label={p.thumbLabel ?? "Open picture"}>
              <img src={p.thumbUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
            </button>
          )}
          {p.button && <LinkButton {...p.button} />}
        </div>
      );
    case "media":
      return (
        <div className={p.items.length > 1 ? "gallery" : "gallery one"}>
          {p.items.map((item, i) => (
            <GalleryItem key={i} item={item} alone={p.items.length === 1} />
          ))}
        </div>
      );
    case "buttons":
      return (
        <div className="part-buttons">
          {p.buttons.map((b, i) => (
            <LinkButton key={i} {...b} />
          ))}
        </div>
      );
    case "divider":
      return p.line ? <hr /> : <div />;
    default:
      return null;
  }
}

function EmbedCard({ embed: e }: { embed: Embed }) {
  const [broken, setBroken] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [noVideo, setNoVideo] = useState(false);
  const [size, setSize] = useState(e.videoWidth && e.videoHeight ? { width: e.videoWidth, height: e.videoHeight } : null);
  const shape = size ?? (e.imageWidth && e.imageHeight ? { width: e.imageWidth, height: e.imageHeight } : { width: 1280, height: 720 });
  const video = !!e.videoUrl && !noVideo;
  if (e.parts) {
    return (
      <div className="embed parts" style={e.color ? ({ "--bar": e.color } as React.CSSProperties) : undefined}>
        {e.parts.map((p, i) => (
          <Part key={i} part={p} />
        ))}
      </div>
    );
  }
  return (
    <div className="embed" style={e.color ? ({ "--bar": e.color } as React.CSSProperties) : undefined}>
      {e.site && <small>{e.site}</small>}
      {e.title && <strong className="embed-title">{e.url ? <Link href={e.url}>{e.title}</Link> : e.title}</strong>}
      {e.description && <Markdown text={e.description} />}
      {e.fields && (
        <dl>
          {e.fields.map((f, i) => (
            <div key={i} className={f.inline ? "inline" : ""}>
              <dt>{f.name}</dt>
              <dd>{inline(f.value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {video && (
        <VideoPlayer
          src={e.videoUrl}
          name={e.title ?? "Video"}
          file={e.videoUrl}
          poster={e.imageUrl}
          style={box(shape)}
          onSize={(width, height) => setSize({ width, height })}
          onError={() => setNoVideo(true)}
        />
      )}
      {e.playerUrl &&
        (playing ? (
          <iframe
            className="player"
            src={apiBase() + e.playerUrl}
            title={e.title ?? "Video"}
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            allowFullScreen
            style={box(shape)}
          />
        ) : (
          <button type="button" className="player" style={box(shape)} onClick={() => setPlaying(true)} aria-label={`Play ${e.title ?? "video"}`}>
            {e.imageUrl && !broken && <img src={e.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />}
            <span className="video-start">
              <Play fill="currentColor" />
            </span>
          </button>
        ))}
      {!video && !e.playerUrl && e.imageUrl && !broken && (
        <img src={e.imageUrl} width={e.imageWidth} height={e.imageHeight} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      )}
      {e.footer && <small>{e.footer}</small>}
    </div>
  );
}

export function PendingRow({ message: p, onRetry, onDiscard }: { message: PendingMessage; onRetry: () => void; onDiscard: () => void }) {
  const me = useStore((s) => s.me);
  const linked = useLinkedImages(p.content);
  return (
    <article className={`msg head pending ${p.error ? "failed" : ""}`}>
      <div className="gutter">
        <Avatar user={me ?? undefined} size={40} />
      </div>
      <div className="msg-main">
        <header>
          <span className="author">{me?.displayName}</span>
          <span className="sending">{p.error ? "" : "Sending"}</span>
        </header>
        {p.content && !linked.alone && (
          <div className="content">
            <Markdown text={p.content} />
          </div>
        )}
        {linked.view}
        <Attachments items={p.attachments} />
        {p.error && (
          <p className="error" role="alert">
            {p.error}{" "}
            <button type="button" className="link" onClick={onRetry}>
              Try again
            </button>{" "}
            <button type="button" className="link" onClick={onDiscard}>
              Discard
            </button>
          </p>
        )}
      </div>
    </article>
  );
}
