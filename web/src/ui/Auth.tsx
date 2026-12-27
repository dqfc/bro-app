import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api";
import { apiBase, isDesktop, setApiBase } from "../platform";
import { login } from "../socket";
import { Button, ErrorText, Field, useAction } from "./kit";
import { Logo } from "./Logo";

export type AuthLink = { kind: "invite" | "reset" | "verify" | "channel"; value: string };

/** Reads links such as /app/#/invite/abc. */
export function parseLink(hash: string): AuthLink | null {
  const m = /#\/(invite|reset|verify|channel)\/([\w-]+)/.exec(hash);
  return m ? { kind: m[1] as AuthLink["kind"], value: m[2]! } : null;
}
/** Accepts a whole invite link or just the code. */
export const inviteCode = (text: string) => parseLink(text)?.value ?? text.trim();

interface Status {
  needsSetup: boolean;
  setupReady: boolean;
  emailEnabled: boolean;
}
type Mode = "login" | "register" | "forgot";

function Card({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <main className="auth">
      <section className="auth-card">
        <Logo size={52} />
        <h1>{title}</h1>
        {intro && <p className="muted">{intro}</p>}
        {children}
      </section>
    </main>
  );
}

export function Auth({ link, onDone }: { link: AuthLink | null; onDone: () => void }) {
  const [base, setBase] = useState(apiBase());
  const [status, setStatus] = useState<Status | null>(null);
  const [mode, setMode] = useState<Mode>(link?.kind === "invite" ? "register" : "login");
  const loading = useAction();

  const check = () => loading.run(async () => setStatus(await api<Status>("GET", "auth/status")));
  useEffect(() => {
    if (base) void check();
  }, [base]);
  useEffect(() => {
    if (link?.kind === "invite") setMode("register");
  }, [link]);

  const done = (token: string) => {
    onDone();
    login(token);
  };

  if (!base) return <ServerAddress onSet={() => setBase(apiBase())} />;
  if (!status) {
    return (
      <Card title="Bro app" intro={loading.error ?? "Connecting"}>
        {loading.error && (
          <Button look="primary" onClick={check}>
            Try again
          </Button>
        )}
        {loading.error && isDesktop && <Button onClick={() => setBase("")}>Change server address</Button>}
      </Card>
    );
  }
  if (status.needsSetup) return <Setup ready={status.setupReady} onDone={done} />;
  if (link?.kind === "reset") return <Reset token={link.value} onDone={done} />;
  if (mode === "forgot") return <Forgot emailEnabled={status.emailEnabled} onBack={() => setMode("login")} />;
  if (mode === "register") {
    return <Register code={link?.kind === "invite" ? link.value : ""} onDone={done} onLogin={() => setMode("login")} />;
  }
  // Keep an invite, so it can offer the server once they're in.
  return <Login onDone={link?.kind === "invite" ? login : done} onRegister={() => setMode("register")} onForgot={() => setMode("forgot")} />;
}

export function useForm(submit: (data: Record<string, string>) => Promise<unknown>) {
  const action = useAction();
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void action.run(() => submit(data));
  };
  return { ...action, onSubmit };
}

export const Password = ({ label = "Password", name = "password", fresh = false }) => (
  <Field label={label} hint={fresh ? "At least 8 characters" : undefined}>
    <input
      className="input"
      name={name}
      type="password"
      required
      minLength={fresh ? 8 : 1}
      maxLength={200}
      autoComplete={fresh ? "new-password" : "current-password"}
    />
  </Field>
);
export const Username = () => (
  <Field label="Username">
    <input className="input" name="username" required maxLength={24} autoComplete="username" autoCapitalize="none" spellCheck={false} />
  </Field>
);
export const DisplayName = () => (
  <Field label="Display name" hint="What everyone sees. You can change it later.">
    <input className="input" name="displayName" maxLength={32} autoComplete="nickname" />
  </Field>
);

type Done = (token: string) => void;

function Login({ onDone, onRegister, onForgot }: { onDone: Done; onRegister: () => void; onForgot: () => void }) {
  const form = useForm(async (d) => onDone((await api<{ token: string }>("POST", "auth/login", d)).token));
  return (
    <Card title="Log in to Bro app">
      <form onSubmit={form.onSubmit}>
        <Username />
        <Password />
        <ErrorText>{form.error}</ErrorText>
        <Button type="submit" look="primary" busy={form.busy}>
          Log in
        </Button>
      </form>
      <div className="auth-links">
        <button type="button" className="link" onClick={onForgot}>
          Forgot password?
        </button>
        <button type="button" className="link" onClick={onRegister}>
          I have an invite
        </button>
      </div>
    </Card>
  );
}

function Register({ code, onDone, onLogin }: { code: string; onDone: Done; onLogin: () => void }) {
  const [invite, setInvite] = useState<{ serverName: string; inviter: string | null } | null>(null);
  const lookup = useAction();
  useEffect(() => {
    if (code) void lookup.run(async () => setInvite(await api("GET", `invites/${encodeURIComponent(code)}`)));
  }, [code]);
  const form = useForm(async (d) =>
    onDone((await api<{ token: string }>("POST", "auth/register", { ...d, invite: code || inviteCode(d.invite ?? "") })).token),
  );
  const intro = invite
    ? `${invite.inviter ?? "Someone"} invited you to ${invite.serverName}.`
    : code
      ? lookup.error
      : "You need an invite to join. Ask whoever runs your server for one.";
  return (
    <Card title="Join Bro app" intro={intro}>
      <form onSubmit={form.onSubmit}>
        {!code && (
          <Field label="Invite link or code">
            <input className="input" name="invite" required autoComplete="off" />
          </Field>
        )}
        <Username />
        <DisplayName />
        <Password fresh />
        <ErrorText>{form.error}</ErrorText>
        <Button type="submit" look="primary" busy={form.busy}>
          Create account
        </Button>
      </form>
      <div className="auth-links">
        <button type="button" className="link" onClick={onLogin}>
          I already have an account
        </button>
      </div>
    </Card>
  );
}

function Setup({ ready, onDone }: { ready: boolean; onDone: Done }) {
  const form = useForm(async (d) => onDone((await api<{ token: string }>("POST", "auth/setup", d)).token));
  if (!ready) {
    return (
      <Card
        title="Almost there"
        intro="Add OWNER_SETUP_CODE to your GitHub secrets, run the Deploy workflow again, then reload this page."
      >
        {null}
      </Card>
    );
  }
  return (
    <Card title="Set up Bro app" intro="This creates the owner account. Everyone else joins with an invite from you.">
      <form onSubmit={form.onSubmit}>
        <Field label="Setup code" hint="The OWNER_SETUP_CODE you saved in GitHub">
          <input className="input" name="code" type="password" required autoComplete="off" />
        </Field>
        <Username />
        <DisplayName />
        <Password fresh />
        <ErrorText>{form.error}</ErrorText>
        <Button type="submit" look="primary" busy={form.busy}>
          Create owner account
        </Button>
      </form>
    </Card>
  );
}

function Forgot({ emailEnabled, onBack }: { emailEnabled: boolean; onBack: () => void }) {
  const [sent, setSent] = useState(false);
  const form = useForm(async (d) => {
    await api("POST", "auth/forgot", d);
    setSent(true);
  });
  const intro = !emailEnabled
    ? "Ask the app owner for a reset link. They can make one in Settings, under People."
    : sent
      ? "If that account has a confirmed email, a reset link is on its way. No email on your account? Ask the app owner for a link."
      : "We'll email a reset link to the address on your account.";
  return (
    <Card title={sent ? "Check your email" : "Reset your password"} intro={intro}>
      {emailEnabled && !sent && (
        <form onSubmit={form.onSubmit}>
          <Field label="Username or email">
            <input className="input" name="account" required autoComplete="username" autoCapitalize="none" spellCheck={false} />
          </Field>
          <ErrorText>{form.error}</ErrorText>
          <Button type="submit" look="primary" busy={form.busy}>
            Send reset link
          </Button>
        </form>
      )}
      <div className="auth-links">
        <button type="button" className="link" onClick={onBack}>
          Back to log in
        </button>
      </div>
    </Card>
  );
}

function Reset({ token, onDone }: { token: string; onDone: Done }) {
  const form = useForm(async (d) => onDone((await api<{ token: string }>("POST", "auth/reset", { ...d, token })).token));
  return (
    <Card title="Choose a new password" intro="You'll be logged out on your other devices.">
      <form onSubmit={form.onSubmit}>
        <Password label="New password" fresh />
        <ErrorText>{form.error}</ErrorText>
        <Button type="submit" look="primary" busy={form.busy}>
          Save and log in
        </Button>
      </form>
    </Card>
  );
}

function ServerAddress({ onSet }: { onSet: () => void }) {
  const form = useForm(async (d) => {
    try {
      setApiBase(d.address ?? "");
    } catch {
      throw new Error("That doesn't look like a web address");
    }
    onSet();
  });
  return (
    <Card title="Connect to your server" intro="Enter the address of your Bro app website.">
      <form onSubmit={form.onSubmit}>
        <Field label="Address">
          <input className="input" name="address" required placeholder="bro-app.yourname.workers.dev" inputMode="url" autoCapitalize="none" spellCheck={false} />
        </Field>
        <ErrorText>{form.error}</ErrorText>
        <Button type="submit" look="primary">
          Connect
        </Button>
      </form>
    </Card>
  );
}
