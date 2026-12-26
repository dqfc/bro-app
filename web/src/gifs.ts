import type { FavoriteGif } from "../../shared/protocol";
import { api, ApiError } from "./api";
import { load, save } from "./platform";
import { get } from "./store";

/** What a KLIPY page shows. */
export interface GifMedia {
  src: string;
  previewUrl: string;
  width: number | null;
  height: number | null;
  /** The same thing as a video, in every format there is. Far smaller, but some browsers can't play them. */
  videos: string[];
  previewVideos: string[];
}

export interface FoundGif extends GifMedia {
  /** Its page on KLIPY, which is what gets sent. */
  url: string;
  slug: string;
  title: string;
}

interface KlipyFile {
  url: string;
  width?: number;
  height?: number;
}

interface KlipyReply {
  result: boolean;
  data?: { data: { slug?: string; title?: string; file?: Record<string, Record<string, KlipyFile>> }[]; has_next?: boolean };
}

/** KLIPY asks for requests to come straight from people's own devices, so these don't go through the backend. */
async function klipy(path: string, init?: RequestInit): Promise<KlipyReply> {
  const res = await fetch(`https://api.klipy.com/api/v1/${encodeURIComponent(get().klipyKey ?? "")}/${path}`, init).catch(() => {
    throw new ApiError(0, "Can't reach KLIPY. Check your connection.");
  });
  if (res.status === 429) throw new ApiError(429, "KLIPY has had too many searches this hour. Try again later.");
  const reply = (await res.json().catch(() => null)) as KlipyReply | null;
  if (!res.ok || !reply?.result) throw new ApiError(res.status, "KLIPY couldn't load any GIFs. Try again later.");
  return reply;
}

export async function findGifs(query: string, page: number, signal: AbortSignal): Promise<{ gifs: FoundGif[]; more: boolean }> {
  const params = new URLSearchParams({ page: String(page), per_page: "24" });
  if (query) params.set("q", query);
  const reply = await klipy(`gifs/${query ? "search" : "trending"}?${params}`, { signal });
  return { gifs: read(reply, "gifs"), more: !!reply.data?.has_next };
}

function read(reply: KlipyReply, kind: string): FoundGif[] {
  return (reply.data?.data ?? []).flatMap((item) => {
    const full = item.file?.md?.webp ?? item.file?.hd?.webp ?? item.file?.md?.gif;
    if (!item.slug || !full) return [];
    const small = item.file?.sm?.webp ?? item.file?.sm?.gif ?? full;
    // Stickers are see-through, which videos aren't.
    const videos = (size: string) => (kind === "gifs" ? [item.file?.[size]?.webm?.url, item.file?.[size]?.mp4?.url].filter((u) => u !== undefined) : []);
    return {
      url: `https://klipy.com/${kind}/${item.slug}`,
      slug: item.slug,
      title: item.title || "GIF",
      src: full.url,
      previewUrl: small.url,
      width: full.width ?? null,
      height: full.height ?? null,
      videos: videos("md"),
      previewVideos: videos("sm"),
    };
  });
}

// KLIPY limits how often it can be asked, so what a link leads to is kept.
let known: Record<string, GifMedia> = load("klipy-media", {});
const asking = new Map<string, Promise<GifMedia>>();

function remember(key: string, { src, previewUrl, width, height, videos, previewVideos }: GifMedia): GifMedia {
  const media = { src, previewUrl, width, height, videos, previewVideos };
  known = Object.fromEntries([...Object.entries(known).filter(([k]) => k !== key), [key, media] as const].slice(-300));
  save("klipy-media", known);
  return media;
}

/** The picture on a KLIPY page. */
export function lookUp({ kind, slug }: { kind: string; slug: string }): GifMedia | Promise<GifMedia> {
  const key = `${kind}/${slug}`;
  if (known[key]) return known[key];
  const running = asking.get(key);
  if (running) return running;
  const answer = klipy(`${kind}/items?slugs=${slug}`).then((reply) => {
    const [found] = read(reply, kind);
    if (!found) throw new ApiError(404, "That GIF is gone");
    return remember(key, found);
  });
  asking.set(key, answer);
  // Not finding one is final, but anything else is worth another try later.
  answer.catch((err) => !(err instanceof ApiError && err.status === 404) && asking.delete(key));
  return answer;
}

/** Tells KLIPY which GIF was used, which it bases its results on. Nothing about who sent it. */
export function shared(gif: FoundGif, query: string) {
  remember(`gifs/${gif.slug}`, gif);
  klipy(`gifs/share/${encodeURIComponent(gif.slug)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ q: query }),
  }).catch((err) => console.warn("Couldn't tell KLIPY about that GIF", err));
}

/** The one every device can play, for keeping. */
export const toKeep = (videos: string[]) => videos.at(-1) ?? null;

export const isKlipy = (url: string) => /^https:\/\/(?:[\w-]+\.)*klipy\.com\//i.test(url);

export const saveGif = (gif: FavoriteGif) =>
  api("PUT", "gifs", { url: gif.url, previewUrl: gif.previewUrl, videoUrl: gif.videoUrl, width: gif.width, height: gif.height });
export const forgetGif = (url: string) => api("POST", "gifs/remove", { url });
