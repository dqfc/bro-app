import "@fontsource-variable/figtree";
import "@fontsource-variable/bricolage-grotesque";
import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import "./developers.css";
import type { User } from "../../../shared/protocol";
import { accounts, rememberAccount } from "../accounts";
import { api, ApiError, errorText, getToken, setToken } from "../api";
import { get, set, useStore } from "../store";
import { Button, Dialog, ErrorText, Field, useAction } from "../ui/kit";
import { Logo } from "../ui/Logo";

/** What the pages outside the app share: the look, signing in and small messages. */

export function start(page: ReactNode) {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const applyTheme = () => {
    const { theme } = get().prefs;
    document.documentElement.dataset.theme = theme === "system" ? (dark.matches ? "dark" : "light") : theme;
  };
  applyTheme();
  dark.addEventListener("change", applyTheme);
  createRoot(document.getElementById("root")!).render(
    <>
      <SignedIn>{page}</SignedIn>
      <Toast />
    </>,
  );
}

function Toast() {
  const toast = useStore((s) => s.toast);
  return (
    <div className="toasts" aria-live="polite">
      {toast && (
        <div key={toast.id} className={toast.bad ? "toast bad" : "toast"}>
          {toast.text}
        </div>
      )}
    </div>
  );
}

/** Uses whoever is signed in to the app on this device, or asks. */
function SignedIn({ children }: { children: ReactNode }) {
  const me = useStore((s) => s.me);
  const [state, setState] = useState<"loading" | "out" | string>("loading");

  const load = async () => {
    if (!getToken()) return setState("out");
    setState("loading");
    try {
      const [user, users] = await Promise.all([api<User>("GET", "me"), api<User[]>("GET", "users")]);
      rememberAccount(user);
      set({ me: user, users: Object.fromEntries(users.map((u) => [u.id, u])) });
    } catch (err) {
      setState(err instanceof ApiError && err.status === 401 ? "out" : errorText(err));
    }
  };
  useEffect(() => void load(), []);

  if (me) return children;
  if (state === "loading") {
    return (
      <main className="splash" aria-busy>
        <Logo size={72} />
        <p>Loading</p>
      </main>
    );
  }
  if (state !== "out") {
    return (
      <main className="splash">
        <p role="alert">{state}</p>
        <Button onClick={() => void load()}>Try again</Button>
      </main>
    );
  }
  return <SignIn onDone={load} />;
}

function SignIn({ onDone }: { onDone: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  return (
    <main className="auth">
      <section className="auth-card">
        <Logo size={52} />
        <h1>Log in to Bro app</h1>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const d = Object.fromEntries(new FormData(e.currentTarget));
            void run(async () => {
              setToken((await api<{ token: string }>("POST", "auth/login", d)).token);
              await onDone();
            });
          }}
        >
          <Field label="Username">
            <input className="input" name="username" required autoFocus autoCapitalize="none" spellCheck={false} autoComplete="username" />
          </Field>
          <Field label="Password">
            <input className="input" name="password" type="password" required autoComplete="current-password" />
          </Field>
          <ErrorText>{error}</ErrorText>
          <Button type="submit" look="primary" busy={busy}>
            Log in
          </Button>
        </form>
      </section>
    </main>
  );
}

/** Other accounts signed in on this device, and a way to add one. */
export function SwitchAccount() {
  const me = useStore((s) => s.me)!;
  const others = accounts().filter((a) => a.id !== me.id);
  const pick = (token: string | null) => {
    setToken(token);
    location.reload();
  };
  return (
    <select className="input slim" aria-label="Account" value={me.id} onChange={(e) => pick(others.find((a) => a.id === e.target.value)?.token ?? null)}>
      <option value={me.id}>@{me.username}</option>
      {others.map((a) => (
        <option key={a.id} value={a.id}>
          @{a.username}
        </option>
      ))}
      <option value="">Another account</option>
    </select>
  );
}

export interface Question {
  title: string;
  body: string;
  action: string;
  run: () => Promise<unknown>;
}
export function Ask({ question, onClose }: { question: Question; onClose: () => void }) {
  const { busy, error, run } = useAction();
  return (
    <Dialog title={question.title} onClose={onClose}>
      <p>{question.body}</p>
      <ErrorText>{error}</ErrorText>
      <footer className="dialog-foot">
        <Button onClick={onClose}>Cancel</Button>
        <Button look="danger" busy={busy} autoFocus onClick={async () => (await run(question.run)) && onClose()}>
          {question.action}
        </Button>
      </footer>
    </Dialog>
  );
}
