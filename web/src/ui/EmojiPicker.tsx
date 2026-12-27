import { useState } from "react";
import { emojiCode, emojiGroups, QUICK, savedTone, saveTone, searchEmoji, TONES } from "../emoji";
import { isTouch, load, save } from "../platform";
import { findEmoji, otherEmojis, serversHereFirst, useStore } from "../store";
import { EmojiView } from "./Emoji";

export function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [query, setQuery] = useState("");
  const [tone, setTone] = useState(savedTone);
  const [recent] = useState(() => load<string[]>("emoji", QUICK).filter((e) => !e.startsWith(":") || findEmoji(e.slice(1, -1))));
  const servers = useStore((s) => s.servers);
  const custom = serversHereFirst().filter((s) => servers.includes(s) && s.emojis.length);
  const others = otherEmojis();
  const pick = (e: string) => {
    save("emoji", [e, ...recent.filter((x) => x !== e)].slice(0, 16));
    onPick(e);
  };
  const grid = (items: string[]) => (
    <div className="emoji-grid">
      {items.map((e) => (
        <button type="button" key={e} title={emojiCode(e)} onClick={() => pick(e)}>
          <EmojiView emoji={e} />
        </button>
      ))}
    </div>
  );
  const found = query ? searchEmoji(query, 80, tone) : [];
  return (
    <div className="emoji-picker" role="dialog" aria-label="Emoji">
      <input
        className="input"
        placeholder="Search emoji"
        aria-label="Search emoji"
        value={query}
        autoFocus={!isTouch}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && found[0] && pick(found[0])}
      />
      <div className="emoji-tones" role="group" aria-label="Skin tone">
        {TONES.map((e, i) => (
          <button type="button" key={e} title={i ? `Skin tone ${i}` : "No skin tone"} aria-pressed={i === tone} onClick={() => (saveTone(i), setTone(i))}>
            {e}
          </button>
        ))}
      </div>
      <div className="emoji-scroll">
        {query ? (
          found.length ? grid(found) : <p className="muted">No emoji found</p>
        ) : (
          <>
            <h4>Recent</h4>
            {grid(recent)}
            {custom.map((s) => (
              <section key={s.id}>
                <h4>{s.name}</h4>
                {grid(s.emojis.map((e) => `:${e.name}:`))}
              </section>
            ))}
            {others.length > 0 && (
              <section>
                <h4>Other servers</h4>
                {grid(others.map((e) => `:${e.name}:`))}
              </section>
            )}
            {emojiGroups(tone).map(({ name, emoji }) => (
              <section key={name}>
                <h4>{name}</h4>
                {grid(emoji)}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
