import groups from "../../shared/data/emoji.json";
import { load, save } from "./platform";
import { otherEmojis, serversHereFirst } from "./store";

/** [emoji, its codes, words that find it], then for a skin tone, the plain emoji and which tone from 1 to 5. The phone apps read the same file. */
const GROUPS = groups as { name: string; emoji: string[][] }[];
const ALL = GROUPS.flatMap((g) => g.emoji);
const code = new Map(ALL.map(([emoji, codes]) => [emoji!, `:${codes!.split(" ")[0]}:`]));
const toned = new Map(ALL.flatMap(([emoji, , , plain, tone]) => (plain ? [[plain + tone, emoji!] as const] : [])));

export const QUICK = ["👍", "❤️", "😂", "🔥"];
export const TONES = [0, 1, 2, 3, 4, 5].map((t) => toned.get(`👋${t}`) ?? "👋");
export const savedTone = () => load("emojiTone", 0);
export const saveTone = (tone: number) => save("emojiTone", tone);

/** Every emoji, in the skin tone you use. */
export const emojiGroups = (tone: number) =>
  GROUPS.map((g) => ({ name: g.name, emoji: g.emoji.flatMap(([emoji, , , plain]) => (plain ? [] : [toned.get(emoji! + tone) ?? emoji!])) }));

/** An emoji's code, such as :flag_cw:. Custom emoji are already codes. */
export const emojiCode = (emoji: string) => code.get(emoji) ?? emoji;

/** Exact codes come first, then codes and words that start with it, then anything containing it. */
export function searchEmoji(query: string, limit = 80, tone = savedTone()): string[] {
  const q = query.toLowerCase().trim().replace(/^:|:$/g, "");
  const ranks: string[][] = [[], [], [], [], [], []];
  for (const [emoji, codes, words, plain] of ALL as [string, string, string, string?][]) {
    const names = codes.split(" ");
    const starts = names.some((n) => n.startsWith(q));
    let rank = -1;
    if (names.includes(q)) rank = 0;
    else if (plain) rank = starts ? 5 : -1;
    else if (codes.startsWith(q)) rank = 1;
    else if (starts) rank = 2;
    else if (words.split(" ").some((w) => w.startsWith(q))) rank = 3;
    else if (words.includes(q) || codes.includes(q)) rank = 4;
    ranks[rank]?.push(plain ? emoji : (toned.get(emoji + tone) ?? emoji));
  }
  const custom = [...serversHereFirst().flatMap((s) => s.emojis), ...otherEmojis()].filter((e) => e.name.includes(q)).map((e) => `:${e.name}:`);
  return [...new Set([...custom, ...ranks.flat()])].slice(0, limit);
}
