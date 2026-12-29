import type { Embed } from "../../shared/protocol";
import { HttpError } from "./util";

/** Seconds from the ways links say when to start: 90, 90s or 1h2m3s. */
function seconds(value: string | null): number {
  const [, h, m, s] = /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$/.exec(value ?? "") ?? [];
  return Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0);
}

/** The site's own player for a link to one of its videos, on our page around it. */
export function playerFor(link: string): { path: string; tall: boolean } | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  const path = (site: string, id: string, extra: Record<string, string | number>) => {
    const query = new URLSearchParams(Object.entries(extra).flatMap(([k, v]) => (v ? [[k, String(v)]] : [])));
    return `/api/player/${site}/${id}${query.size ? `?${query}` : ""}`;
  };
  if (host === "youtu.be" || host === "youtube.com" || host === "youtube-nocookie.com") {
    const id =
      host === "youtu.be"
        ? url.pathname.split("/")[1]
        : url.pathname === "/watch"
          ? url.searchParams.get("v")
          : /^\/(?:embed|shorts|live|v)\/([\w-]+)/.exec(url.pathname)?.[1];
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    const start = seconds(url.searchParams.get("t") ?? url.searchParams.get("start"));
    return { path: path("youtube", id, { start }), tall: url.pathname.startsWith("/shorts/") };
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    // Unlisted videos have a second part that has to be passed on.
    const [, id, hash] = /^\/(?:(?:video|channels\/[\w-]+|groups\/[\w-]+\/videos|showcase\/\d+\/video)\/)?(\d{5,12})(?:\/([\da-f]{6,20}))?\/?$/.exec(url.pathname) ?? [];
    if (!id) return null;
    const h = hash ?? /^[\da-f]{6,20}$/.exec(url.searchParams.get("h") ?? "")?.[0] ?? "";
    return { path: path("vimeo", id, { h, start: seconds(new URLSearchParams(url.hash.slice(1)).get("t")) }), tall: false };
  }
  return null;
}

/** Adds the player to a preview. Done as it's read, so older messages have it too. */
export function withPlayer(card: Embed): Embed {
  const player = card.url && !card.videoUrl ? playerFor(card.url) : null;
  if (!player) return card;
  const [videoWidth, videoHeight] = player.tall ? [720, 1280] : [1280, 720];
  return { ...card, playerUrl: player.path, videoWidth, videoHeight };
}

/**
 * A page that's only a player. YouTube wants to know which website its player
 * is on, and the desktop and phone apps aren't on one.
 */
export function playerPage(url: URL): Response {
  const [, site, id] = /^\/api\/player\/(youtube|vimeo)\/([\w-]{5,12})$/.exec(url.pathname) ?? [];
  if (!site || !id) throw new HttpError(404, "There's no player for that");
  const start = seconds(url.searchParams.get("start"));
  // Only opened by pressing play, so it can start right away.
  const query = new URLSearchParams({ autoplay: "1" });
  let src: string;
  if (site === "youtube") {
    query.set("playsinline", "1");
    query.set("rel", "0");
    if (start) query.set("start", String(start));
    src = `https://www.youtube-nocookie.com/embed/${id}?${query}`;
  } else {
    const h = url.searchParams.get("h") ?? "";
    if (/^[\da-f]{6,20}$/.test(h)) query.set("h", h);
    src = `https://player.vimeo.com/video/${id}?${query}${start ? `#t=${start}s` : ""}`;
  }
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Video</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>
<iframe src="${src.replace(/&/g, "&amp;")}" title="Video" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=3600",
      "referrer-policy": "strict-origin-when-cross-origin",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-src https://www.youtube-nocookie.com https://player.vimeo.com",
    },
  });
}
