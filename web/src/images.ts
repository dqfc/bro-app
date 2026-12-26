import type { Attachment } from "../../shared/protocol";
import { ownFile, trimUrl } from "./links";
import { apiBase } from "./platform";

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
};

/** How big linked pictures turned out to be, for the next time they're shown. */
export const sizes = new Map<string, { width: number; height: number }>();

export interface LinkedImage extends Attachment {
  /** The link as it was written. */
  link: string;
  /** Set for a KLIPY page, whose picture has to be looked up. */
  klipy?: { kind: string; slug: string };
}

/** The pictures a message links to, once each. */
export function imagesIn(text: string, base = apiBase()): LinkedImage[] {
  if (!text.includes("://")) return [];
  // Links inside code and spoilers are left alone.
  const visible = text.replace(/```[\s\S]*?```|`[^`\n]+`|\|\|[\s\S]+?\|\|/g, " ");
  const found = new Map<string, LinkedImage>();
  for (const [match] of visible.matchAll(/https?:\/\/[^\s<>()\]]+/gi)) {
    const link = trimUrl(match);
    const own = ownFile(link, base);
    if (!own && !link.toLowerCase().startsWith("https://")) continue;
    const [, kind, slug] = /^https:\/\/(?:www\.)?klipy\.com\/(gifs|stickers)\/([\w-]+)\/?(?:[?#].*)?$/i.exec(link) ?? [];
    if (kind && slug && !found.has(link)) {
      const klipy = { kind: kind.toLowerCase(), slug };
      found.set(link, { link, klipy, id: link, name: slug.replace(/-/g, " "), type: "image/webp", size: 0, width: null, height: null, url: link, thumbUrl: null } as LinkedImage);
      continue;
    }
    const path = own?.path ?? /^[^?#]*/.exec(link)![0];
    const type = TYPES[/^https?:\/\/[^/]+\/.*\.(\w+)$|^\/.*\.(\w+)$/i.exec(path)?.slice(1).find(Boolean)?.toLowerCase() ?? ""];
    if (!type || found.has(link)) continue;
    let name = own?.name ?? path.split("/").pop()!;
    try {
      name = decodeURIComponent(name);
    } catch {
      // Shown as it is.
    }
    found.set(link, { link, id: link, name, type, size: 0, width: null, height: null, url: own?.path ?? link, thumbUrl: null } as LinkedImage);
  }
  return [...found.values()].slice(0, 5);
}

/** What to call a message that's only a link to a picture. */
export function onlyImage(text: string, base = apiBase()): string | null {
  const [image, ...rest] = imagesIn(text, base);
  if (!image || rest.length || image.link !== text.trim()) return null;
  return image.type === "image/gif" || image.klipy || /^https:\/\/[\w-]+\.klipy\.com\//i.test(image.link) ? "GIF" : "Picture";
}
