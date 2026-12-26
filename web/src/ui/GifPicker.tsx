import { Star } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FavoriteGif } from "../../../shared/protocol";
import { errorText } from "../api";
import { findGifs, forgetGif, isKlipy, saveGif, shared, toKeep, type FoundGif } from "../gifs";
import { mediaUrl } from "../media";
import { ownFile } from "../links";
import { isTouch } from "../platform";
import { useStore } from "../store";
import { GifVideo } from "./GifVideo";
import { attempt, IconButton } from "./kit";

export function GifPicker({ onPick }: { onPick: (gif: FavoriteGif) => void }) {
  const [tab, setTab] = useState<"KLIPY" | "Favorites">("KLIPY");
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState({ q: "", page: 1 });
  const [found, setFound] = useState<FoundGif[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();
  const favorites = useStore((s) => s.gifs);

  // Waits for a pause in the typing.
  useEffect(() => {
    const q = query.trim();
    const wait = setTimeout(() => setAsked((a) => (a.q === q ? a : { q, page: 1 })), 400);
    return () => clearTimeout(wait);
  }, [query]);

  useEffect(() => {
    const stop = new AbortController();
    setBusy(true);
    setError(undefined);
    if (asked.page === 1) setFound([]);
    findGifs(asked.q, asked.page, stop.signal)
      .then((got) => {
        if (stop.signal.aborted) return;
        setFound((old) => [...old, ...got.gifs.filter((g) => !old.some((o) => o.slug === g.slug))]);
        setMore(got.more);
      })
      .catch((err) => {
        if (stop.signal.aborted) return;
        setMore(false);
        setError(errorText(err));
      })
      .finally(() => !stop.signal.aborted && setBusy(false));
    return () => stop.abort();
  }, [asked]);

  const fromKlipy = favorites.filter((g) => isKlipy(g.url));
  const others = favorites.filter((g) => !isKlipy(g.url));
  return (
    <div className="emoji-picker gif-picker" role="dialog" aria-label="GIFs">
      <input
        className="input"
        placeholder="Search KLIPY"
        aria-label="Search KLIPY"
        value={query}
        autoFocus={!isTouch}
        onChange={(e) => {
          setQuery(e.target.value);
          setTab("KLIPY");
        }}
      />
      <div className="friend-tabs" role="tablist" aria-label="GIFs">
        {(["KLIPY", "Favorites"] as const).map((t) => (
          <button type="button" role="tab" key={t} aria-selected={t === tab} onClick={() => setTab(t)}>
            {t === "KLIPY" ? (asked.q ? "Results" : "Trending") : t}
          </button>
        ))}
      </div>
      <div
        className="emoji-scroll"
        key={tab + asked.q}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (tab === "KLIPY" && more && !busy && el.scrollHeight - el.scrollTop - el.clientHeight < 300) {
            setBusy(true);
            setAsked((a) => ({ ...a, page: a.page + 1 }));
          }
        }}
      >
        {tab === "KLIPY" ? (
          <>
            <Columns
              gifs={found.map((g) => ({ ...g, videoUrl: toKeep(g.previewVideos) }))}
              onPick={(gif) => {
                shared(gif, asked.q);
                onPick(gif);
              }}
            />
            {error ? <p className="error">{error}</p> : busy ? <p className="muted">Loading</p> : !found.length && <p className="muted">No GIFs found</p>}
          </>
        ) : favorites.length ? (
          <>
            {fromKlipy.length > 0 && others.length > 0 && <h4>From KLIPY</h4>}
            <Columns gifs={fromKlipy} onPick={onPick} />
            {fromKlipy.length > 0 && others.length > 0 && <h4>Other GIFs</h4>}
            <Columns gifs={others} onPick={onPick} />
          </>
        ) : (
          <p className="muted">No favorites yet. Press the star on any GIF to keep it here.</p>
        )}
      </div>
    </div>
  );
}

/** Two columns, each GIF going under the shorter one. */
function Columns<T extends FavoriteGif & { title?: string; previewVideos?: string[] }>({ gifs, onPick }: { gifs: T[]; onPick: (gif: T) => void }) {
  const columns: T[][] = [[], []];
  const heights = [0, 0];
  for (const gif of gifs) {
    const i = heights[0]! <= heights[1]! ? 0 : 1;
    columns[i]!.push(gif);
    heights[i]! += shape(gif);
  }
  return (
    <div className="gif-columns">
      {columns.map((list, i) => (
        <div key={i}>
          {list.map((gif) => (
            <div className="gif" key={gif.url} style={{ aspectRatio: 1 / shape(gif) }}>
              <button type="button" aria-label={`Send ${gif.title ?? "GIF"}`} onClick={() => onPick(gif)}>
                <GifVideo videos={gif.previewVideos ?? (gif.videoUrl ? [gif.videoUrl] : [])}>
                  <img src={showable(gif.previewUrl ?? gif.url)} alt="" loading="lazy" />
                </GifVideo>
              </button>
              <FavoriteButton gif={gif} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const shape = (g: FavoriteGif) => (g.width && g.height ? Math.min(2.5, Math.max(0.4, g.height / g.width)) : 0.75);
const showable = (url: string) => mediaUrl(ownFile(url)?.path ?? url);

export function FavoriteButton({ gif }: { gif: FavoriteGif }) {
  const on = useStore((s) => s.gifs.some((g) => g.url === gif.url));
  const busy = useRef(false);
  return (
    <IconButton
      label={on ? "Remove from favorites" : "Add to favorites"}
      aria-pressed={on}
      className="favorite"
      onClick={() => {
        if (busy.current) return;
        busy.current = true;
        void attempt(on ? forgetGif(gif.url) : saveGif(gif)).finally(() => (busy.current = false));
      }}
    >
      <Star fill={on ? "currentColor" : "none"} />
    </IconButton>
  );
}
