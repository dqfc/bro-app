import type { Embed, EmbedPart } from "../../shared/protocol";
import { webImage, webLink } from "./embeds";

/**
 * Some websites describe a whole layout for chat apps, in the form Discord
 * came up with: texts, pictures, buttons and lines inside a frame. This turns
 * one into the parts of a preview.
 */

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => !!v && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown): Loose[] => (Array.isArray(v) ? v.filter(isObject) : []);

const MAX_PARTS = 40;
const MAX_TEXT = 8000;
const IS_VIDEO = /\.(mp4|m4v|mov|webm)$/i;

/** Names in a card are someone's on that website, and never people here. Times are written out. */
export function cardText(text: string): string {
  return text
    .replace(/<t:(-?\d{1,12})(?::[a-zA-Z])?>/g, (whole, at: string) => {
      const date = new Date(Number(at) * 1000);
      return Number.isNaN(date.getTime()) ? whole : `${date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`;
    })
    .replace(/https?:\/\/[^\s<>)]+|\\.|`[^`\n]+`|@/g, (found) => (found === "@" ? "\\@" : found));
}

/** The words alone, for places that can't show the formatting. */
export const bareText = (text: string) =>
  text
    .replace(/<a?:\w{2,32}:\d{15,22}>/g, "")
    .replace(/\[([^\]\n]+)\]\(https?:[^)\s]+\)/g, "$1")
    .replace(/^(?:-#|#{1,3}|>) /gm, "")
    .replace(/\\([!-/:-@[-`{-~])|\*\*|__|~~|`/g, "$1")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .trim();

function media(raw: unknown): { url: string; video?: true; label?: string; spoiler?: true; width?: number; height?: number } | null {
  if (!isObject(raw)) return null;
  const file = isObject(raw.media) ? raw.media : isObject(raw.file) ? raw.file : raw;
  const url = webImage(file.url);
  if (!url) return null;
  const path = new URL(url).pathname;
  const video = IS_VIDEO.test(path) || String(file.content_type ?? "").startsWith("video/");
  // X puts the size of a video in its address.
  const [, w, h] = /\/(\d{2,5})x(\d{2,5})\//.exec(path) ?? [];
  const [width, height] = [Number(file.width ?? w), Number(file.height ?? h)];
  return {
    url,
    ...(video && { video: true as const }),
    ...(typeof raw.description === "string" && raw.description.trim() && { label: raw.description.trim().slice(0, 300) }),
    ...(raw.spoiler === true && { spoiler: true as const }),
    ...(width > 0 && height > 0 && width < 20_000 && height < 20_000 && { width: Math.round(width), height: Math.round(height) }),
  };
}

function button(raw: unknown): { label: string; url: string } | null {
  if (!isObject(raw) || raw.type !== 2) return null;
  const url = webLink(raw.url);
  // Buttons that aren't links need a bot to answer them.
  return url ? { label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim().slice(0, 80) : "Open", url } : null;
}

export function readComponents(root: unknown): { parts: EmbedPart[]; color?: string } | null {
  const parts: EmbedPart[] = [];
  let color: string | undefined;
  let room = MAX_TEXT;
  const words = (raw: Loose) => {
    if (typeof raw.content !== "string") return "";
    const text = cardText(raw.content.trim()).slice(0, room);
    room -= text.length;
    return text;
  };
  const add = (raw: Loose, depth: number) => {
    if (parts.length >= MAX_PARTS || depth > 3) return;
    switch (raw.type) {
      case 17: {
        const accent = raw.accent_color;
        if (typeof accent === "number" && Number.isInteger(accent) && accent >= 0 && accent <= 0xffffff) color ??= `#${accent.toString(16).padStart(6, "0")}`;
        for (const c of list(raw.components)) add(c, depth + 1);
        return;
      }
      case 9: {
        const text = list(raw.components).filter((c) => c.type === 10).map(words).filter(Boolean).join("\n");
        const side = isObject(raw.accessory) ? raw.accessory : {};
        const thumb = side.type === 11 ? media(side) : null;
        const press = button(side);
        if (!text && !thumb && !press) return;
        parts.push({
          type: "text",
          text,
          ...(thumb && !thumb.video && { thumbUrl: thumb.url, ...(thumb.label && { thumbLabel: thumb.label }) }),
          ...(press && { button: press }),
        });
        return;
      }
      case 10: {
        const text = words(raw);
        if (text) parts.push({ type: "text", text });
        return;
      }
      case 12:
      case 13: {
        const items = (raw.type === 12 ? list(raw.items) : [raw]).slice(0, 10).flatMap((i) => media(i) ?? []);
        if (items.length) parts.push({ type: "media", items });
        return;
      }
      case 14:
        parts.push({ type: "divider", line: raw.divider !== false });
        return;
      case 1: {
        const buttons = list(raw.components).slice(0, 5).flatMap((b) => button(b) ?? []);
        if (buttons.length) parts.push({ type: "buttons", buttons });
        return;
      }
    }
  };
  for (const c of Array.isArray(root) ? list(root) : isObject(root) ? [root] : []) add(c, 0);
  return parts.some((p) => p.type !== "divider") ? { parts, ...(color && { color }) } : null;
}

/** A card from parts, with a plainer one alongside for apps that don't know about them. */
export function partsCard(link: string, site: string, found: { parts: EmbedPart[]; color?: string }): Embed {
  const [title, ...more] = found.parts.flatMap((p) => (p.type === "text" ? bareText(p.text).split("\n") : [])).filter(Boolean);
  const files = found.parts.flatMap((p) => (p.type === "media" ? p.items.filter((i) => !i.spoiler) : []));
  const picture = files.find((f) => !f.video);
  const video = files.find((f) => f.video);
  const description = more.join("\n").slice(0, 500);
  return {
    url: link,
    site,
    title: (title ?? (video ? "Video" : "Picture")).slice(0, 250),
    ...(description && { description }),
    ...(found.color && { color: found.color }),
    ...(picture && { imageUrl: picture.url }),
    ...(video && { videoUrl: video.url, ...(video.width && { videoWidth: video.width, videoHeight: video.height }) }),
    parts: found.parts,
  };
}

/** The layout a page has, if any. */
export function componentsOn(html: string): ReturnType<typeof readComponents> {
  const script = /<script\b[^>]*\bid=["']?discord:component-embed\b[^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  if (!script) return null;
  try {
    const said: unknown = JSON.parse(script);
    return isObject(said) ? readComponents(said.component ?? said.components) : null;
  } catch {
    return null;
  }
}
