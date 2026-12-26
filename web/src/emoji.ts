import groups from "../../shared/data/emoji.json";
import { otherEmojis, serversHereFirst } from "./store";

/** Emoji and the words that find them. The phone apps read the same file. */
export const EMOJI = Object.fromEntries(groups.map((g) => [g.name, g.emoji as [emoji: string, words: string][]]));

export const QUICK = ["👍", "❤️", "😂", "🔥"];

export function searchEmoji(query: string, limit = 40): string[] {
  const q = query.toLowerCase().trim();
  const all = Object.values(EMOJI).flat();
  const starts = all.filter(([, w]) => w.split(" ").some((x) => x.startsWith(q)));
  const has = all.filter((e) => !starts.includes(e) && e[1].includes(q));
  const custom = new Set(
    [...serversHereFirst().flatMap((s) => s.emojis), ...otherEmojis()].filter((e) => e.name.includes(q)).map((e) => `:${e.name}:`),
  );
  return [...custom, ...[...starts, ...has].map(([e]) => e)].slice(0, limit);
}
