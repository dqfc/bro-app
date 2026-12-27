/** Leaves trailing punctuation outside a link, but keeps balanced brackets. */
export function trimUrl(url: string): string {
  let out = url.replace(/[.,!?;:'"]+$/, "");
  while (out.endsWith(")") && out.split("(").length < out.split(")").length) out = out.slice(0, -1).replace(/[.,!?;:'"]+$/, "");
  return out;
}

/** Text without code and spoilers, whose links are left alone. */
export const withoutHidden = (text: string) => text.replace(/```[\s\S]*?```|`[^`\n]+`|\|\|[\s\S]+?\|\|/g, " ");
