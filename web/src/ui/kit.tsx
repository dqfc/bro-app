import { X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { Channel, PresenceStatus, Server, User } from "../../../shared/protocol";
import { errorText } from "../api";
import { mediaUrl } from "../media";
import { dmName, isGroup, toast, useStore } from "../store";

const HUES = [32, 352, 268, 214, 176, 142, 20, 300];
function hue(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length]!;
}
const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => [...w][0] ?? "")
    .join("")
    .toUpperCase();

export function Picture({ id, name, url, className = "" }: { id: string; name: string; url?: string | null; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  const src = mediaUrl(url);
  if (src && broken !== src) {
    return <img className={`pic ${className}`} src={src} alt="" draggable={false} onError={() => setBroken(src)} />;
  }
  return (
    <span className={`pic letters ${className}`} style={{ "--hue": hue(id) } as React.CSSProperties} aria-hidden>
      {initials(name)}
    </span>
  );
}

export function Avatar({ user, size = 40, presence = false }: { user: User | undefined; size?: number; presence?: boolean }) {
  const status = useStore((s) => (user && presence ? (s.presence[user.id] ?? "offline") : null));
  return (
    <span className="avatar" style={{ "--size": `${size}px` } as React.CSSProperties}>
      <Picture id={user?.id ?? "?"} name={user?.displayName ?? "?"} url={user?.avatarUrl} />
      {status && <StatusDot status={status} />}
    </span>
  );
}

/** A group's picture, or the first other person's if it has none. */
export function DmPicture({ channel, size = 40, presence = false }: { channel: Channel; size?: number; presence?: boolean }) {
  const others = (channel.memberIds ?? []).filter((id) => id !== useStore.getState().me?.id);
  const first = useStore((s) => s.users[others[0] ?? ""]);
  const name = useStore((s) => dmName(channel, s));
  if (!channel.iconUrl) return <Avatar user={first} size={size} presence={presence && !isGroup(channel)} />;
  return (
    <span className="avatar" style={{ "--size": `${size}px` } as React.CSSProperties}>
      <Picture id={channel.id} name={name} url={channel.iconUrl} />
    </span>
  );
}

export const STATUS_LABEL: Record<PresenceStatus | "offline", string> = {
  online: "Online",
  idle: "Away",
  dnd: "Do not disturb",
  bro: "Bro",
  offline: "Offline",
};
export const StatusDot = ({ status }: { status: PresenceStatus | "offline" }) => (
  <span className={`dot ${status}`} role="img" aria-label={STATUS_LABEL[status]} />
);

export const ServerIcon = ({ server }: { server: Server }) => <Picture id={server.id} name={server.name} url={server.iconUrl} />;

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { look?: "primary" | "plain" | "danger"; busy?: boolean };
export function Button({ look = "plain", busy, className = "", children, ...rest }: ButtonProps) {
  return (
    <button type="button" {...rest} disabled={rest.disabled || busy} className={`btn ${look} ${className}`} aria-busy={busy}>
      {children}
    </button>
  );
}

export function IconButton({ label, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" aria-label={label} title={label} {...rest} className={`icon-btn ${className}`} />;
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className="toggle-row">
      <label htmlFor={id}>
        {label}
        {hint && <span className="hint">{hint}</span>}
      </label>
      <input id={id} type="checkbox" role="switch" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </div>
  );
}

/** Runs an action, tracking progress and showing any error. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      if (alive.current) setError(errorText(err));
      return false;
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return { busy, error, run };
}

/** For one-off buttons with nowhere to put an error. */
export const attempt = (promise: Promise<unknown>) => promise.catch((err) => toast(errorText(err), true));

export const ErrorText = ({ children }: { children: ReactNode }) => (children ? <p className="error" role="alert">{children}</p> : null);

/** With a className, the content brings its own heading and close button. */
export function Dialog({ title, onClose, wide, bare, className, children }: { title: string; onClose: () => void; wide?: boolean; bare?: boolean; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog ${wide ? "wide" : ""} ${bare ? "bare" : ""} ${className ?? ""}`}
      aria-label={title}
      onCancel={(e) => {
        // Dialogs opened from this one, and file pickers, send this too.
        if (e.target !== ref.current) return;
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
    >
      <div className="dialog-body">
        {!bare && !className && (
          <header className="dialog-head">
            <h2>{title}</h2>
            <IconButton label="Close" onClick={onClose}>
              <X />
            </IconButton>
          </header>
        )}
        {children}
      </div>
    </dialog>
  );
}

export function copy(text: string, what = "Copied") {
  navigator.clipboard.writeText(text).then(
    () => toast(what),
    () => toast("Couldn't copy that. Select it and copy it yourself.", true),
  );
}

/** Closes a floating panel on outside press or Escape. */
export function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && latest.current();
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      latest.current();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return ref;
}
