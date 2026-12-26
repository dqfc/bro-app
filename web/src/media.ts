import { apiBase } from "./platform";
import { get } from "./store";

/** Our own file links need the server address and a ticket. Others pass through. */
export function mediaUrl(url: string | null | undefined, download = false): string | undefined {
  if (!url) return undefined;
  if (!url.startsWith("/api/")) return url;
  return `${apiBase()}${url}?t=${encodeURIComponent(get().fileTicket)}${download ? "&download=1" : ""}`;
}

export function formatBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(0)} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}
