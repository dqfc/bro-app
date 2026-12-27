import groups from "../../shared/data/emoji.json";

let codes: Map<string, string> | undefined;

/** The emoji for a code such as "flag_cw", without its colons. */
function find(code: string): string | undefined {
  codes ??= new Map(groups.flatMap((g) => g.emoji).flatMap(([emoji, names]) => names!.split(" ").map((n) => [n, emoji!] as const)));
  return codes.get(code);
}

/** Turns codes such as :flag_cw: into emoji. Code blocks, links and codes in `custom` are left alone. */
export function withEmoji(text: string, custom: (code: string) => boolean): string {
  if (!text.includes(":")) return text;
  return text.replace(/```[\s\S]*?```|`[^`\n]*`|https?:\/\/\S+|:([a-z0-9_+-]+)(?=:)/gi, (all: string, code: string | undefined, at: number) => {
    if (code === undefined) return all;
    // So a time like 10:100:20 stays as it is.
    if (/^\d+$/.test(code) && (/\w/.test(text[at - 1] ?? "") || /\w/.test(text[at + all.length + 1] ?? ""))) return all;
    const name = code.toLowerCase();
    const emoji = custom(name) ? undefined : find(name);
    return emoji ? emoji + "\0" : all;
  }).replace(/\0:/g, "");
}
