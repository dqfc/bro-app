import { Crop as CropIcon, File as FileIcon, Plus, SendHorizontal, Smile, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MAX_ATTACHMENTS, MAX_MESSAGE_LENGTH, type Attachment, type Channel, type FavoriteGif } from "../../../shared/protocol";
import { ApiError, errorText, uploadFile, type Upload } from "../api";
import { canCrop, type Box } from "../crop";
import { emojiCode, searchEmoji } from "../emoji";
import { sizes } from "../images";
import { formatBytes } from "../media";
import { isTouch } from "../platform";
import { send, sendMessage } from "../socket";
import { canManage, channelMembers, set, setDraft, toast, useStore } from "../store";
import { Crop } from "./Crop";
import { EmojiView } from "./Emoji";
import { EmojiPicker } from "./EmojiPicker";
import { GifPicker } from "./GifPicker";
import { Avatar, IconButton, useDismiss } from "./kit";

interface Item {
  key: number;
  file: File;
  /** What was picked, so cropping again starts from the full picture. */
  original: File;
  box?: Box;
  preview: string | null;
  progress: number;
  done: Attachment | null;
  error: string | null;
  upload: Upload;
}

interface Suggestion {
  insert: string;
  label: string;
  detail: string;
  userId?: string;
  icon?: string;
}

let nextKey = 0;

export function Composer({ channel, title }: { channel: Channel; title: string }) {
  const channelId = channel.id;
  const text = useStore((s) => s.drafts[channelId] ?? "");
  const replying = useStore((s) => s.replyingTo[channelId]);
  const replyName = useStore((s) => replying && (replying.webhook?.name ?? s.users[replying.authorId]?.displayName));
  const [items, setItems] = useState<Item[]>([]);
  const [cropping, setCropping] = useState<Item | null>(null);
  const [emoji, setEmoji] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [caret, setCaret] = useState(0);
  const [choice, setChoice] = useState(0);
  const [dismissed, setDismissed] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const emojiRef = useDismiss(emoji, () => setEmoji(false));
  const [gifs, setGifs] = useState(false);
  const gifRef = useDismiss(gifs, () => setGifs(false));
  const canFindGifs = useStore((s) => !!s.klipyKey);
  const lastTyping = useRef(0);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const setText = (next: string) => setDraft(channelId, next.slice(0, MAX_MESSAGE_LENGTH + 500));

  useLayoutEffect(() => {
    const el = area.current!;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  useEffect(() => {
    if (!isTouch) area.current?.focus();
    return () => {
      for (const i of itemsRef.current) {
        i.upload.cancel();
        if (i.preview) URL.revokeObjectURL(i.preview);
      }
    };
  }, []);

  // -------------------------------------------------------------- uploads

  const addFiles = (files: Iterable<File>) => {
    const list = [...files];
    const room = MAX_ATTACHMENTS - itemsRef.current.length;
    if (list.length > room) toast(`Up to ${MAX_ATTACHMENTS} files per message`, true);
    const added = list.slice(0, room).map((file) => start(file, file));
    setItems((all) => [...all, ...added]);
    area.current?.focus();
  };

  const start = (file: File, original: File, box?: Box): Item => {
    const key = nextKey++;
    const patch = (p: Partial<Item>) => setItems((all) => all.map((i) => (i.key === key ? { ...i, ...p } : i)));
    const upload = uploadFile(file, (progress) => patch({ progress }));
    upload.promise.then(
      (done) => patch({ done, progress: 1 }),
      (err) => !(err instanceof ApiError && err.code === "cancelled") && patch({ error: errorText(err) }),
    );
    const preview = /^image\/(?!svg)/.test(file.type) ? URL.createObjectURL(file) : null;
    return { key, file, original, box, preview, progress: 0, done: null, error: null, upload };
  };

  /** Swaps a picture for its cropped version, which uploads in its place. */
  const crop = (item: Item, file: File, box: Box) => {
    setCropping(null);
    item.upload.cancel();
    if (item.preview) URL.revokeObjectURL(item.preview);
    const next = start(file, item.original, box);
    setItems((all) => all.map((i) => (i.key === item.key ? next : i)));
  };

  const removeItem = (item: Item) => {
    item.upload.cancel();
    if (item.preview) URL.revokeObjectURL(item.preview);
    setItems((all) => all.filter((i) => i.key !== item.key));
  };

  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => hasFiles(e) && (depth++, setDragging(true));
    const leave = (e: DragEvent) => hasFiles(e) && --depth <= 0 && ((depth = 0), setDragging(false));
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (!document.querySelector("dialog[open]")) addFiles(e.dataTransfer!.files);
    };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragenter", enter);
      removeEventListener("dragleave", leave);
      removeEventListener("dragover", over);
      removeEventListener("drop", drop);
    };
  }, []);

  // ---------------------------------------------------------- suggestions

  const users = useStore((s) => s.users);
  const { word, suggestions } = useMemo((): { word: string; suggestions: Suggestion[] } => {
    const none = { word: "", suggestions: [] as Suggestion[] };
    const before = text.slice(0, caret);
    const command = /^\/([\w-]*)$/.exec(before);
    const members = channelMembers(channel);
    if (command) {
      const list = members.flatMap((id) => {
        const bot = users[id];
        if (!bot?.isBot) return [];
        return bot.commands
          .filter((c) => c.name.startsWith(command[1]!.toLowerCase()))
          .map((c) => ({
            // Says whose it is when two bots have the same one.
            insert: c.options && members.some((m) => m !== id && users[m]?.commands.some((x) => x.options && x.name === c.name)) ? `/${c.name}@${bot.username} ` : `/${c.name} `, label: `/${c.name} ${c.usage}`.trim(), detail: c.description || bot.displayName,
            userId: id,
          }));
      });
      return { word: before, suggestions: list.slice(0, 8) };
    }
    const mention = /(?:^|\s)@(\w*)$/.exec(before);
    if (mention) {
      const q = mention[1]!.toLowerCase();
      const list: Suggestion[] = members
        .map((id) => users[id])
        .filter((u) => u && !u.disabled && (u.username.startsWith(q) || u.displayName.toLowerCase().startsWith(q)))
        .map((u) => ({ insert: `@${u!.username} `, label: u!.displayName, detail: `@${u!.username}`, userId: u!.id }));
      if ("everyone".startsWith(q) && (!channel.serverId || canManage(channel.serverId))) {
        list.push({ insert: "@everyone ", label: "@everyone", detail: "Notify everybody here", icon: "📣" });
      }
      return { word: `@${mention[1]}`, suggestions: list.slice(0, 8) };
    }
    const colon = /(?:^|\s):([\w+-]{2,})$/.exec(before);
    if (colon) {
      return {
        word: `:${colon[1]}`,
        suggestions: searchEmoji(colon[1]!, 6).map((e) => ({ insert: `${e} `, label: emojiCode(e), detail: "", icon: e })),
      };
    }
    return none;
  }, [text, caret, users, channel]);
  const suggesting = suggestions.length > 0 && dismissed !== text;
  const picked = Math.min(choice, suggestions.length - 1);

  const replaceWord = (insert: string) => {
    const start = caret - word.length;
    const next = text.slice(0, start) + insert + text.slice(caret);
    setText(next);
    setChoice(0);
    requestAnimationFrame(() => {
      const at = start + insert.length;
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
      setCaret(at);
    });
  };

  const insertAtCaret = (s: string) => {
    const el = area.current!;
    const start = el.selectionStart;
    setText(text.slice(0, start) + s + text.slice(el.selectionEnd));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + s.length, start + s.length);
    });
  };

  // -------------------------------------------------------------- sending

  const uploading = items.some((i) => !i.done && !i.error);
  const tooLong = text.trim().length > MAX_MESSAGE_LENGTH;
  const ready = !uploading && !tooLong && (text.trim() || items.some((i) => i.done));

  const submit = () => {
    if (uploading) return toast("Wait for your files to finish uploading");
    if (tooLong) return toast(`Messages can be up to ${MAX_MESSAGE_LENGTH} characters`, true);
    if (!ready) return;
    void sendMessage(channelId, text.trim(), items.flatMap((i) => i.done ?? []), replying?.id ?? null);
    for (const i of items) if (i.preview) URL.revokeObjectURL(i.preview);
    setItems([]);
    setText("");
    cancelReply();
    lastTyping.current = 0;
    area.current?.focus();
  };
  /** GIFs go straight away, leaving whatever's in the box for later. */
  const sendGif = (gif: FavoriteGif) => {
    setGifs(false);
    if (gif.width && gif.height && !sizes.has(gif.url)) sizes.set(gif.url, { width: gif.width, height: gif.height });
    void sendMessage(channelId, gif.url, [], replying?.id ?? null);
    cancelReply();
  };
  const cancelReply = () => set((s) => ({ replyingTo: { ...s.replyingTo, [channelId]: undefined } }));

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (suggesting) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = suggestions.length;
        return setChoice((picked + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        return replaceWord(suggestions[picked]!.insert);
      }
      if (e.key === "Escape") return setDismissed(text);
    }
    if (e.key === "Escape" && replying) return cancelReply();
    // On phones Enter makes a new line, as people expect there.
    if (e.key === "Enter" && !e.shiftKey && !isTouch) {
      e.preventDefault();
      submit();
    }
  };

  const onChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
    setCaret(e.target.selectionStart);
    setChoice(0);
    if (e.target.value && Date.now() - lastTyping.current > 4000) {
      lastTyping.current = Date.now();
      send({ op: "typing", channelId });
    }
  };

  return (
    <div className="composer">
      {dragging && <div className="drop-here">Drop files to add them</div>}
      {suggesting && (
        <div className="suggestions" role="listbox" aria-label="Suggestions">
          {suggestions.map((s, i) => (
            <button
              type="button"
              role="option"
              aria-selected={i === picked}
              key={s.insert + s.detail}
              className={i === picked ? "on" : ""}
              onMouseEnter={() => setChoice(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                replaceWord(s.insert);
              }}
            >
              {s.userId ? <Avatar user={users[s.userId]} size={24} /> : <span className="suggest-icon">{s.icon && <EmojiView emoji={s.icon} />}</span>}
              {(s.label !== s.icon || s.icon.startsWith(":")) && <strong>{s.label}</strong>}
              <small>{s.detail}</small>
            </button>
          ))}
        </div>
      )}
      {replying && (
        <div className="replying">
          <span>
            Replying to <strong>{replyName ?? "Unknown"}</strong>
          </span>
          <IconButton label="Cancel reply" onClick={cancelReply}>
            <X />
          </IconButton>
        </div>
      )}
      {items.length > 0 && (
        <ul className="uploads">
          {items.map((i) => (
            <li key={i.key} className={i.error ? "bad" : ""}>
              {i.preview ? <img src={i.preview} alt="" /> : <FileIcon aria-hidden />}
              <span>
                <strong>{i.file.name}</strong>
                <small>{i.error ?? formatBytes(i.file.size)}</small>
              </span>
              {canCrop(i.original) && (
                <IconButton label={`Crop ${i.file.name}`} onClick={() => setCropping(i)}>
                  <CropIcon />
                </IconButton>
              )}
              <IconButton label={`Remove ${i.file.name}`} onClick={() => removeItem(i)}>
                <X />
              </IconButton>
              {!i.done && !i.error && <progress value={i.progress} max={1} aria-label="Uploading" />}
            </li>
          ))}
        </ul>
      )}
      {cropping && (
        <Crop
          file={cropping.original}
          start={cropping.box}
          onClose={() => setCropping(null)}
          onDone={(file, box) => crop(cropping, file, box)}
        />
      )}
      <div className="composer-row">
        <IconButton label="Add files" onClick={() => picker.current!.click()}>
          <Plus />
        </IconButton>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <textarea
          ref={area}
          rows={1}
          value={text}
          placeholder={`Message ${channel.type === "dm" ? title : `#${title}`}`}
          aria-label={`Message ${title}`}
          onChange={onChange}
          onKeyDown={onKeyDown}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onPaste={(e) => {
            if (!e.clipboardData.files.length) return;
            e.preventDefault();
            addFiles(e.clipboardData.files);
          }}
        />
        {canFindGifs && (
          <div className="emoji-anchor" ref={gifRef}>
            <IconButton label="GIFs" aria-expanded={gifs} onClick={() => setGifs(!gifs)}>
              <span className="gif-icon">GIF</span>
            </IconButton>
            {gifs && <GifPicker onPick={sendGif} />}
          </div>
        )}
        <div className="emoji-anchor" ref={emojiRef}>
          <IconButton label="Emoji" aria-expanded={emoji} onClick={() => setEmoji(!emoji)}>
            <Smile />
          </IconButton>
          {emoji && (
            <EmojiPicker
              onPick={(e) => {
                insertAtCaret(e);
                setEmoji(false);
              }}
            />
          )}
        </div>
        <IconButton label="Send" className="send" disabled={!ready} onClick={submit}>
          <SendHorizontal />
        </IconButton>
      </div>
      <TypingLine channelId={channelId} tooLong={tooLong ? text.trim().length - MAX_MESSAGE_LENGTH : 0} />
    </div>
  );
}

function TypingLine({ channelId, tooLong }: { channelId: string; tooLong: number }) {
  const typing = useStore((s) => s.typing[channelId]);
  const users = useStore((s) => s.users);
  const names = Object.keys(typing ?? {}).map((id) => users[id]?.displayName ?? "Someone");
  const who =
    names.length === 0 ? "" : names.length === 1 ? `${names[0]} is typing` : names.length < 4 ? `${names.join(", ")} are typing` : "Several people are typing";
  return (
    <div className="typing" aria-live="polite">
      {tooLong ? <span className="error">{tooLong} characters over the limit</span> : who}
    </div>
  );
}
