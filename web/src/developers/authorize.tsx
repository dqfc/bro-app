import { Check, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { SCOPES, type AuthorizeInfo } from "../../../shared/protocol";
import { api, errorText } from "../api";
import { useStore } from "../store";
import { Button, ErrorText, Field, Picture, Toggle, useAction } from "../ui/kit";
import { start, SwitchAccount } from "./shell";

/** /oauth2/authorize, where someone decides what an app may do. */

const params = Object.fromEntries(new URLSearchParams(location.search));

function Authorize() {
  const me = useStore((s) => s.me)!;
  const [info, setInfo] = useState<AuthorizeInfo | null>(null);
  const [problem, setProblem] = useState("");
  const [serverId, setServerId] = useState(params.server_id ?? "");
  const [channelId, setChannelId] = useState("");
  const [admin, setAdmin] = useState(true);
  const [added, setAdded] = useState(false);
  const { busy, error, run } = useAction();

  const send = (found: AuthorizeInfo) =>
    run(async () => {
      const { location: next } = await api<{ location: string | null }>("POST", "oauth2/authorize", {
        ...params,
        serverId,
        channelId,
        role: found.role === "admin" && admin ? "admin" : "member",
      });
      if (next) location.assign(next);
      else setAdded(true);
    });

  useEffect(() => {
    api<AuthorizeInfo>("GET", `oauth2/authorize?${new URLSearchParams(params)}`).then(
      (found) => {
        setInfo(found);
        if (params.prompt === "none" && found.known) void send(found);
      },
      (err) => setProblem(errorText(err)),
    );
  }, []);

  if (problem) {
    return (
      <Card>
        <h1>This link doesn't work</h1>
        <p role="alert">{problem}</p>
      </Card>
    );
  }
  if (!info) {
    return (
      <Card>
        <p className="muted">Loading</p>
      </Card>
    );
  }

  const { app, scopes } = info;
  const bot = scopes.includes("bot");
  const webhook = scopes.includes("webhook");
  const server = info.servers.find((s) => s.id === serverId);
  const ready = (!bot && !webhook) || (server && (!webhook || channelId));
  const cancel = () => {
    if (!info.redirectUri) return location.assign("/app/");
    const back = new URL(info.redirectUri);
    back.searchParams.set("error", "access_denied");
    if (params.state) back.searchParams.set("state", params.state);
    location.assign(back.href);
  };

  if (added) {
    return (
      <Card>
        <Picture id={app.id} name={app.name} url={app.iconUrl} className="app-icon" />
        <h1>
          {app.name} is in {server?.name}
        </h1>
        <Button look="primary" onClick={() => location.assign("/app/")}>
          Open Bro app
        </Button>
      </Card>
    );
  }

  return (
    <Card>
      <Picture id={app.id} name={app.name} url={app.iconUrl} className="app-icon" />
      <div>
        <h1>{app.name}</h1>
        <p className="muted">{bot && scopes.length === 1 ? "wants to join a server" : "wants access to your account"}</p>
      </div>
      {app.description && <p>{app.description}</p>}
      <div className="signed-in">
        <span>Logged in as {me.displayName}</span>
        <SwitchAccount />
      </div>
      <section>
        <h2>This lets it</h2>
        <ul className="scopes">
          {scopes.map((s) => (
            <li key={s}>
              <Check aria-hidden /> {SCOPES[s]}
            </li>
          ))}
        </ul>
      </section>
      {(bot || webhook) &&
        (info.servers.length ? (
          <Field label="Server" hint="Servers where you're an admin">
            <select
              className="input"
              value={serverId}
              onChange={(e) => {
                setServerId(e.target.value);
                setChannelId("");
              }}
            >
              <option value="" disabled>
                Pick a server
              </option>
              {info.servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {bot && s.hasBot ? " (already added)" : ""}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <p role="alert">You need to be an admin of a server to add this.</p>
        ))}
      {webhook && server && (
        <Field label="Channel">
          <select className="input" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
            <option value="" disabled>
              Pick a channel
            </option>
            {server.channels.map((c) => (
              <option key={c.id} value={c.id}>
                #{c.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {bot && info.role === "admin" && server &&
        (server.canMakeAdmin ? (
          <Toggle label="Make it an admin" hint="It asked for this. Admins can manage channels, members and messages." checked={admin} onChange={setAdmin} />
        ) : (
          <p className="muted">It asked to be an admin. Only the server's owner can allow that, so it joins as a member.</p>
        ))}
      <ErrorText>{error}</ErrorText>
      <div className="two">
        <Button onClick={cancel}>Cancel</Button>
        <Button look="primary" busy={busy} disabled={!ready} onClick={() => void send(info)}>
          Authorize
        </Button>
      </div>
      <div className="fine-print">
        {info.redirectUri && (
          <p>
            Afterwards you'll go to <strong>{new URL(info.redirectUri).host || info.redirectUri}</strong>
          </p>
        )}
        <p>
          <TriangleAlert aria-hidden /> Only continue if you trust this app. It can never see your password.
        </p>
        {(app.termsUrl || app.privacyUrl) && (
          <p>
            {app.termsUrl && (
              <a href={app.termsUrl} target="_blank" rel="noopener noreferrer">
                Terms of service
              </a>
            )}{" "}
            {app.privacyUrl && (
              <a href={app.privacyUrl} target="_blank" rel="noopener noreferrer">
                Privacy policy
              </a>
            )}
          </p>
        )}
      </div>
    </Card>
  );
}

const Card = ({ children }: { children: React.ReactNode }) => (
  <main className="auth">
    <section className="auth-card consent">{children}</section>
  </main>
);

start(<Authorize />);
