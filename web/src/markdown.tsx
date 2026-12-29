import { Fragment, useState, type ReactNode } from "react";
import { invitesIn } from "./invites";
import { onlyImage } from "./images";
import { ownFile, trimUrl } from "./links";
import { openExternal } from "./platform";
import { mediaUrl } from "./media";
import { findEmoji, get, openModal } from "./store";
import { EmojiView } from "./ui/Emoji";

/**
 * A small chat-flavoured markdown renderer. It builds React elements and never
 * HTML strings, so message text can't inject markup.
 */

const LINK = /https?:\/\/[^\s<>]+/g;

export function Link({ href, children }: { href: string; children: ReactNode }) {
  const file = ownFile(href);
  if (file) {
    return (
      <a
        className="mention"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          e.preventDefault();
          // Opens with your own access, whoever sent the link.
          void openExternal(mediaUrl(file.path)!);
        }}
      >
        {children === href ? file.name : children}
      </a>
    );
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        e.preventDefault();
        const [code] = invitesIn(href);
        if (code) openModal({ kind: "join", code });
        else void openExternal(href);
      }}
    >
      {children}
    </a>
  );
}

function Spoiler({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span
      className={open ? "spoiler open" : "spoiler"}
      role="button"
      tabIndex={0}
      aria-label={open ? undefined : "Spoiler, press to show"}
      onClick={() => setOpen(true)}
      onKeyDown={(e) => e.key === "Enter" && setOpen(true)}
    >
      <span aria-hidden={!open}>{children}</span>
    </span>
  );
}

function Mention({ name }: { name: string }) {
  const lower = name.toLowerCase();
  if (lower === "everyone") return <span className="mention">@everyone</span>;
  const user = Object.values(get().users).find((u) => u.username === lower);
  if (!user) return <>@{name}</>;
  return (
    <button
      type="button"
      className={user.id === get().me?.id ? "mention me" : "mention"}
      onClick={() => openModal({ kind: "profile", userId: user.id })}
    >
      @{user.displayName}
    </button>
  );
}

interface Rule {
  re: RegExp;
  /** Left as it is inside a link, which can't have another in it. */
  link?: true;
  render: (m: RegExpExecArray, key: number) => ReactNode;
}

const RULES: Rule[] = [
  { re: /\\([!-/:-@[-`{-~])/g, render: (m) => m[1] },
  { re: /`([^`\n]+)`/g, render: (m, k) => <code key={k}>{m[1]}</code> },
  {
    // Emoji from Discord, which come with their number.
    re: /<(a?):(\w{2,32}):(\d{15,22})>/g,
    render: (m, k) => (
      <img key={k} className="custom-emoji" src={`https://cdn.discordapp.com/emojis/${m[3]}.webp?size=48${m[1] ? "&animated=true" : ""}`} alt={`:${m[2]}:`} loading="lazy" referrerPolicy="no-referrer" draggable={false} />
    ),
  },
  {
    link: true,
    re: /\[([^\]\n]+)\]\((https?:\/\/[^\s<>()]+)\)/g,
    render: (m, k) => (
      <Link key={k} href={m[2]!}>
        {m[1] === m[2] ? m[1] : inline(m[1]!, true)}
      </Link>
    ),
  },
  {
    link: true,
    re: LINK,
    render: (m, k) => {
      const url = trimUrl(m[0]);
      return (
        <Fragment key={k}>
          <Link href={url}>{url}</Link>
          {m[0].slice(url.length)}
        </Fragment>
      );
    },
  },
  { re: /\|\|([\s\S]+?)\|\|/g, render: (m, k) => <Spoiler key={k}>{inline(m[1]!)}</Spoiler> },
  { re: /\*\*([\s\S]+?)\*\*(?!\*)/g, render: (m, k) => <strong key={k}>{inline(m[1]!)}</strong> },
  { re: /__([\s\S]+?)__(?!_)/g, render: (m, k) => <u key={k}>{inline(m[1]!)}</u> },
  { re: /~~([\s\S]+?)~~/g, render: (m, k) => <s key={k}>{inline(m[1]!)}</s> },
  { re: /\*(?=\S)([^*\n]*?[^*\s])\*/g, render: (m, k) => <em key={k}>{inline(m[1]!)}</em> },
  { re: /(?<!\w)_(?=\S)([^_\n]*?[^_\s])_(?!\w)/g, render: (m, k) => <em key={k}>{inline(m[1]!)}</em> },
  { re: /:[a-z0-9_]{2,32}:/gi, render: (m, k) => <EmojiView key={k} emoji={m[0]} /> },
  { link: true, re: /(?<![\w@])@([a-z0-9_]{2,24})\b/gi, render: (m, k) => <Mention key={k} name={m[1]!} /> },
];

export function inline(text: string, linked = false): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  while (at < text.length) {
    // Take whichever rule matches earliest. Ties go to the first rule listed.
    let best: { m: RegExpExecArray; rule: Rule } | null = null;
    for (const rule of RULES) {
      if (linked && rule.link) continue;
      rule.re.lastIndex = at;
      const m = rule.re.exec(text);
      if (m && (!best || m.index < best.m.index)) best = { m, rule };
    }
    if (!best) break;
    if (best.m.index > at) out.push(text.slice(at, best.m.index));
    at = best.m.index + best.m[0].length;
    out.push(best.rule.render(best.m, out.length));
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export type Block =
  | { t: "code"; lang: string; text: string }
  | { t: "heading"; level: number; text: string }
  | { t: "small"; text: string }
  | { t: "quote"; text: string }
  | { t: "list"; ordered: boolean; start: number; items: string[] }
  | { t: "text"; text: string };

export function parseBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  const push = (text: string) => {
    let para: string[] = [];
    const flush = () => {
      const joined = para.join("\n").replace(/^\n+|\n+$/g, "");
      if (joined) blocks.push({ t: "text", text: joined });
      para = [];
    };
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const heading = /^(#{1,3}) (.+)/.exec(line);
      if (heading) {
        flush();
        blocks.push({ t: "heading", level: heading[1]!.length, text: heading[2]! });
        continue;
      }
      if (/^-# ./.test(line)) {
        flush();
        const small: string[] = [];
        while (i < lines.length && /^-# ./.test(lines[i]!)) small.push(lines[i++]!.slice(3));
        i--;
        blocks.push({ t: "small", text: small.join("\n") });
        continue;
      }
      if (/^> ?/.test(line) && (line.startsWith("> ") || line === ">")) {
        flush();
        const quote: string[] = [];
        while (i < lines.length && /^>( |$)/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^> ?/, ""));
        i--;
        blocks.push({ t: "quote", text: quote.join("\n") });
        continue;
      }
      const item = /^\s{0,3}(?:([-*])|(\d{1,9})\.) (.+)/.exec(line);
      if (item) {
        flush();
        const ordered = !!item[2];
        const re = ordered ? /^\s{0,3}\d{1,9}\. (.+)/ : /^\s{0,3}[-*] (.+)/;
        const items: string[] = [];
        let m: RegExpExecArray | null;
        while (i < lines.length && (m = re.exec(lines[i]!))) {
          items.push(m[1]!);
          i++;
        }
        i--;
        blocks.push({ t: "list", ordered, start: Number(item[2]) || 1, items });
        continue;
      }
      para.push(line);
    }
    flush();
  };

  let at = 0;
  for (const m of source.matchAll(/```(?:([\w+#-]*)\n)?([\s\S]*?)```/g)) {
    if (!m[2]!.trim()) continue;
    push(source.slice(at, m.index));
    blocks.push({ t: "code", lang: m[1] ?? "", text: m[2]!.replace(/\n$/, "") });
    at = m.index + m[0].length;
  }
  push(source.slice(at));
  return blocks;
}

const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0f\s]+$/u;

export function Markdown({ text }: { text: string }) {
  const rest = text.replace(/:(\w{2,32}):/g, (whole, name: string) => (findEmoji(name) ? "" : whole));
  if (text.length <= 300 && rest.length <= 60 && (EMOJI_ONLY.test(rest) || (!rest && text))) return <div className="md jumbo">{inline(text)}</div>;
  return (
    <div className="md">
      {parseBlocks(text).map((b, i) => {
        switch (b.t) {
          case "code":
            return (
              <pre key={i}>
                <code>{b.text}</code>
              </pre>
            );
          case "heading":
            return (
              <p key={i} className={`h h${b.level}`}>
                {inline(b.text)}
              </p>
            );
          case "small":
            return (
              <p key={i} className="small">
                {inline(b.text)}
              </p>
            );
          case "quote":
            return <blockquote key={i}>{inline(b.text)}</blockquote>;
          case "list": {
            const items = b.items.map((x, n) => <li key={n}>{inline(x)}</li>);
            return b.ordered ? (
              <ol key={i} start={b.start}>
                {items}
              </ol>
            ) : (
              <ul key={i}>{items}</ul>
            );
          }
          case "text":
            return <p key={i}>{inline(b.text)}</p>;
        }
      })}
    </div>
  );
}

/** One-line plain text for previews. */
export const plain = (text: string) =>
  onlyImage(text) ??
  text
    .replace(/```[\w+#-]*\n?|```/g, "")
    .replace(/\|\|[\s\S]+?\|\|/g, "[spoiler]")
    .replace(/<a?:\w{2,32}:\d{15,22}>/g, "")
    .replace(/\[([^\]\n]+)\]\(https?:[^)]+\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?![\w*])/g, "$1$2")
    .replace(/^\s*(?:-#|[-*]|#{1,3}|>)\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
