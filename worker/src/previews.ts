import { trimUrl, withoutHidden } from "../../shared/links";
import type { Embed } from "../../shared/protocol";
import { webImage } from "./embeds";

const MAX_LINKS = 3;
/** What's worth reading of a page. Everything a preview needs is near the top. */
const MAX_BYTES = 768 * 1024;
const TIMEOUT_MS = 7000;
/** Pictures the apps show by themselves when a link ends like this. */
const SHOWN_ALREADY = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;

const HEADERS = {
  "user-agent": "Mozilla/5.0 (compatible; BroAppBot/1.0; link previews)",
  accept: "text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.5",
  "accept-language": "en,*;q=0.5",
};

/** The links in a message that could have a preview, once each. */
export function linksIn(text: string): string[] {
  if (!text.includes("://")) return [];
  const found = new Set<string>();
  for (const [match] of withoutHidden(text).matchAll(/https?:\/\/[^\s<>\]|]+/gi)) found.add(trimUrl(match));
  return [...found].slice(0, MAX_LINKS);
}

/** Only ordinary public addresses. `except` is a host that's allowed anyway, for tests. */
function isPublic(url: URL, except?: string): boolean {
  if (url.host === except) return true;
  if (url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return host.includes(".") && !/^[\d.]+$|^\[|\.(local|internal|localhost|lan|home|arpa)\.?$/.test(host);
}

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", middot: "·", bull: "•",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", copy: "©", reg: "®", trade: "™",
};

function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{2,8}));/gi, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
  });
}

/** One tidy line, cut between words if it's long. */
function line(text: string | undefined, max: number): string | undefined {
  const tidy = decode(text ?? "").replace(/\s+/g, " ").trim();
  if (tidy.length <= max) return tidy || undefined;
  return `${tidy.slice(0, max - 1).replace(/\s+\S{0,20}$/, "").trimEnd()}…`;
}

/** Makes a card out of what a page says about itself. */
export function readPage(html: string, address: string): Embed | null {
  const said = new Map<string, string>();
  for (const [tag] of html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    const attrs: Record<string, string> = {};
    for (const [, name, a, b, c] of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) attrs[name!.toLowerCase()] ??= a ?? b ?? c ?? "";
    const name = (attrs.property ?? attrs.name ?? attrs.itemprop)?.toLowerCase();
    if (name && attrs.content?.trim() && !said.has(name)) said.set(name, attrs.content);
  }
  const first = (...names: string[]) => names.map((n) => said.get(n)).find((v) => v !== undefined);

  const title = line(first("og:title", "twitter:title") ?? /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1], 250);
  const description = line(first("og:description", "twitter:description", "description"), 350);
  let image: string | null = null;
  const picture = first("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src");
  if (picture) {
    try {
      // The apps only load pictures over https, which most places offer even when they don't say so.
      image = webImage(new URL(decode(picture).trim(), address).href.replace(/^http:/, "https:"));
    } catch {
      // No picture, then.
    }
  }
  if (!title || (!description && !image && !said.has("og:title"))) return null;

  const embed: Embed = { url: address, site: line(first("og:site_name"), 80) ?? new URL(address).hostname.replace(/^www\./, ""), title };
  if (description && description !== title) embed.description = description;
  const color = /^#([\da-f]{6}|[\da-f]{3})$/i.exec(first("theme-color")?.trim() ?? "")?.[1];
  if (color) embed.color = `#${color.length === 3 ? color.replace(/./g, "$&$&") : color}`.toLowerCase();
  if (image) {
    embed.imageUrl = image;
    const [width, height] = [first("og:image:width"), first("og:image:height")].map(Number);
    if (width! > 0 && height! > 0 && width! < 20_000 && height! < 20_000) {
      embed.imageWidth = Math.round(width!);
      embed.imageHeight = Math.round(height!);
    }
  }
  return embed;
}

/** Reads up to the end of a page's head, or as much as is reasonable. */
async function readHead(res: Response): Promise<string> {
  const type = res.headers.get("content-type") ?? "";
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const latin = new TextDecoder("latin1");
  let tail = "";
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    const text = latin.decode(value);
    if (/<\/head>|<body[\s>]/i.test(tail + text)) break;
    tail = text.slice(-8);
  }
  await reader.cancel().catch(() => {});
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(latin.decode(all.subarray(0, 4096)))?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(all);
  } catch {
    return new TextDecoder().decode(all);
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** YouTube and X tend to turn away programs that read their pages, but both have an address just for this. */
async function ask(url: URL, link: string, get: Fetch): Promise<Embed | null> {
  const host = url.hostname.toLowerCase().replace(/^(www|m|music|mobile)\./, "");
  const about = async (address: string) => {
    const res = await get(`${address}&url=${encodeURIComponent(link)}`, { headers: { accept: "application/json" } });
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  };
  const say = (value: unknown, max: number) => (typeof value === "string" ? line(value, max) : undefined);

  if (host === "youtu.be" || host === "youtube.com") {
    const video = await about("https://www.youtube.com/oembed?format=json");
    const title = say(video?.title, 250);
    if (!title) return null;
    const embed: Embed = { url: link, site: "YouTube", title, color: "#ff0000" };
    const by = say(video!.author_name, 100);
    if (by) embed.description = by;
    const small = webImage(video!.thumbnail_url);
    // The picture it gives has black bars, and there's usually a better one.
    const large = small?.replace(/\/hqdefault\.jpg.*$/, "/maxresdefault.jpg");
    if (large && large !== small && (await get(large, { method: "HEAD" }).catch(() => null))?.ok) {
      Object.assign(embed, { imageUrl: large, imageWidth: 1280, imageHeight: 720 });
    } else if (small) {
      Object.assign(embed, { imageUrl: small, imageWidth: Number(video!.thumbnail_width) || 480, imageHeight: Number(video!.thumbnail_height) || 360 });
    }
    return embed;
  }
  if ((host === "x.com" || host === "twitter.com") && /\/status\/\d+/.test(url.pathname)) {
    const post = await about("https://publish.twitter.com/oembed?omit_script=1");
    const title = say(post?.author_name, 100);
    const words = typeof post?.html === "string" ? /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(post.html)?.[1] : undefined;
    if (!title) return null;
    const handle = /\/(\w+)$/.exec(String(post!.author_url))?.[1];
    const embed: Embed = { url: link, site: "X", title: handle ? `${title} (@${handle})` : title };
    const text = line(words?.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, ""), 500);
    if (text) embed.description = text;
    return embed;
  }
  return null;
}

/** What to show under a link: a card about the page, the picture it leads to, or nothing. */
export async function preview(link: string, fetcher: Fetch = fetch, except?: string): Promise<Embed | null> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (!isPublic(url, except)) return null;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const get: Fetch = (address, init) => fetcher(address, { ...init, signal, headers: { ...HEADERS, ...(init?.headers as object) } });
  try {
    const known = await ask(url, link, get).catch(() => null);
    if (known) return known;
    const res = await get(link);
    const type = res.headers.get("content-type")?.toLowerCase() ?? "";
    if (res.ok && res.body && /^(text\/html|application\/xhtml)/.test(type)) {
      const card = readPage(await readHead(res), res.url || link);
      return card && { ...card, url: link };
    }
    await res.body?.cancel();
    const isPicture = res.ok && /^image\/(png|jpeg|gif|webp|avif|bmp)\b/.test(type);
    if (!isPicture || !(link.startsWith("https://") || except === url.host) || SHOWN_ALREADY.test(url.pathname)) return null;
    return { url: link, imageUrl: link };
  } catch (err) {
    console.log("No preview:", err instanceof Error ? err.message : err);
    return null;
  }
}
