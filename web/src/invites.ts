import { useEffect, useState } from "react";
import type { InviteInfo } from "../../shared/protocol";
import { api, ApiError, errorText } from "./api";
import { apiBase } from "./platform";
import { selectServer, useStore } from "./store";

const INVITE = /https?:\/\/([^/\s<>]+)\/app\/?#\/invite\/([\w-]+)/gi;

/** The codes of any invites to this Bro app in a message, once each. */
export function invitesIn(text: string, base = apiBase()): string[] {
  if (!base || !text.includes("#/invite/")) return [];
  const { host } = new URL(base);
  // Links inside code and spoilers are left alone.
  const visible = text.replace(/```[\s\S]*?```|`[^`\n]+`|\|\|[\s\S]+?\|\|/g, " ");
  const codes = [...visible.matchAll(INVITE)].filter((m) => m[1]!.toLowerCase() === host).map((m) => m[2]!);
  return [...new Set(codes)].slice(0, 3);
}

// Kept for a minute, so scrolling past a card doesn't ask again.
const known = new Map<string, { at: number; info: Promise<InviteInfo> }>();

function describe(code: string): Promise<InviteInfo> {
  const found = known.get(code);
  if (found && Date.now() - found.at < 60_000) return found.info;
  const info = api<InviteInfo>("GET", `invites/${encodeURIComponent(code)}`);
  known.set(code, { at: Date.now(), info });
  info.catch((err) => {
    // Being offline is worth another try. An expired invite isn't.
    if (!(err instanceof ApiError && err.status === 404)) known.delete(code);
  });
  return info;
}

export function useInvite(code: string) {
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    describe(code).then(
      (found) => current && setInfo(found),
      (err) => current && setError(errorText(err)),
    );
    return () => void (current = false);
  }, [code]);
  // A server you're in is always up to date, so prefer that.
  const mine = useStore((s) => s.servers.find((x) => x.id === info?.serverId));
  return { info: info && mine ? { ...info, serverName: mine.name, iconUrl: mine.iconUrl, memberCount: mine.members.length } : info, joined: !!mine, error };
}

/** Joins and opens the server. Opens it straight away if you're already in it. */
export async function joinInvite(code: string) {
  const { serverId } = await api<{ serverId: string }>("POST", `invites/${encodeURIComponent(code)}/join`, {});
  showServer(serverId);
}

/** A new server arrives over the socket a moment after the reply. */
export function showServer(id: string) {
  waitFor(
    () => useStore.getState().servers.some((x) => x.id === id),
    () => selectServer(id),
  );
}

export function waitFor(ready: () => boolean, then: () => void) {
  if (ready()) return then();
  const stop = useStore.subscribe(() => {
    if (!ready()) return;
    stop();
    then();
  });
  setTimeout(stop, 10_000);
}

export const memberCount = (n: number) => (n === 1 ? "1 member" : `${n} members`);
