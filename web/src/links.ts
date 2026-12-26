import { apiBase } from "./platform";

export function trimUrl(url: string): string {
  // Leave trailing punctuation outside the link, but keep balanced brackets.
  let out = url.replace(/[.,!?;:'"]+$/, "");
  while (out.endsWith(")") && out.split("(").length < out.split(")").length) out = out.slice(0, -1).replace(/[.,!?;:'"]+$/, "");
  return out;
}

/** A link to a file on this Bro app. */
export function ownFile(href: string, base = apiBase()): { path: string; name: string } | null {
  const m = /^(https?:\/\/[^/]+)(\/api\/files\/[\w-]+\/([^?#/]+))/i.exec(href);
  if (!m || m[1]!.toLowerCase() !== base.toLowerCase()) return null;
  try {
    return { path: m[2]!, name: decodeURIComponent(m[3]!) };
  } catch {
    return { path: m[2]!, name: m[3]! };
  }
}
