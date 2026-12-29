import type { Attachment, Embed } from "../../shared/protocol";
import { trimUrl, withoutHidden } from "../../shared/links";
import { ownFile } from "./links";
import { apiBase } from "./platform";

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

/** How big linked pictures and videos turned out to be, for the next time they're shown. */
export const sizes = new Map<string, { width: number; height: number }>();

export interface LinkedImage extends Attachment {
  /** The link as it was written. */
  link: string;
  /** Set for a KLIPY page, whose picture has to be looked up. */
  klipy?: { kind: string; slug: string };
}

/** The pictures and videos a message links to, once each. */
export function imagesIn(text: string, base = apiBase()): LinkedImage[] {
  if (!text.includes("://")) return [];
  const found = new Map<string, LinkedImage>();
  for (const [match] of withoutHidden(text).matchAll(/https?:\/\/[^\s<>()\]]+/gi)) {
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

/** A link that turned out to be a picture or a video, though it doesn't look like one. */
export const isPicture = (e: Embed) => !!e.url && (e.url === e.videoUrl || e.url === e.imageUrl) && (!e.title || !!e.videoUrl) && !e.description && !e.fields && !e.footer;

export const picturesFrom = (previews: Embed[]) =>
  previews.filter(isPicture).map((e) => ({ link: e.url, id: e.url, name: e.videoUrl ? "Video.mp4" : "Picture", type: e.videoUrl ? "video/mp4" : "image/webp", size: 0, width: null, height: null, url: e.url, thumbUrl: null }) as LinkedImage);

/** What to call a message that's only a link to a picture or video. */
export function onlyImage(text: string, base = apiBase()): string | null {
  const [image, ...rest] = imagesIn(text, base);
  if (!image || rest.length || image.link !== text.trim()) return null;
  if (image.type.startsWith("video/")) return "Video";
  return image.type === "image/gif" || image.klipy || /^https:\/\/[\w-]+\.klipy\.com\//i.test(image.link) ? "GIF" : "Picture";
}
