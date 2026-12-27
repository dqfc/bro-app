import { apiBase } from "./platform";

export { trimUrl } from "../../shared/links";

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
