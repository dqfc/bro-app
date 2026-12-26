import { Unlink } from "lucide-react";
import { joinInvite, memberCount, showServer, useInvite } from "../invites";
import { openModal } from "../store";
import { Button, Dialog, ErrorText, Picture, useAction } from "./kit";

/** Shown under a message with an invite link in it. */
export function InviteCard({ code }: { code: string }) {
  const { info, joined, error } = useInvite(code);
  const join = useAction();
  return (
    <div className="invite-card">
      {info ? <Picture id={info.serverId} name={info.serverName} url={info.iconUrl} /> : <span className="pic none">{error && <Unlink aria-hidden />}</span>}
      <span className="dm-text">
        <span>{info?.serverName ?? (error ? "Invite not available" : "Loading invite")}</span>
        <small role={join.error ? "alert" : undefined}>{join.error ?? error ?? (info ? `Server invite, ${memberCount(info.memberCount)}` : "Server invite")}</small>
      </span>
      {info &&
        (joined ? (
          <Button onClick={() => showServer(info.serverId)}>Open</Button>
        ) : (
          <Button look="primary" busy={join.busy} onClick={() => join.run(() => joinInvite(code))}>
            Join
          </Button>
        ))}
    </div>
  );
}

/** Asks before joining, for when an invite link is opened. */
export function JoinServer({ code }: { code: string }) {
  const { info, joined, error } = useInvite(code);
  const join = useAction();
  const close = () => openModal(null);
  const members = info && memberCount(info.memberCount);
  return (
    <Dialog title={joined ? "You're already in this server" : "Join this server?"} onClose={close}>
      {info && (
        <div className="invite-card">
          <Picture id={info.serverId} name={info.serverName} url={info.iconUrl} />
          <span className="dm-text">
            <span>{info.serverName}</span>
            <small>{joined || !info.inviter ? members : `Invited by ${info.inviter}, ${members}`}</small>
          </span>
        </div>
      )}
      {!info && !error && <p className="muted">Loading invite</p>}
      <ErrorText>{join.error ?? error}</ErrorText>
      <footer className="dialog-foot">
        <Button onClick={close}>{info ? "Cancel" : "Close"}</Button>
        {info && (
          <Button
            look="primary"
            autoFocus
            busy={join.busy}
            onClick={async () => {
              if (joined) showServer(info.serverId);
              else if (!(await join.run(() => joinInvite(code)))) return;
              close();
            }}
          >
            {joined ? "Open server" : "Join server"}
          </Button>
        )}
      </footer>
    </Dialog>
  );
}
