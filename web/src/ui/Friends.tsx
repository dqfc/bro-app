import { Check, Menu, MessageCircle, UserMinus, Users, X } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import type { Friend, User } from "../../../shared/protocol";
import { addFriend, openDm, removeFriend } from "../socket";
import { friendRequests, openModal, set, toast, useStore } from "../store";
import { attempt, Avatar, Button, ErrorText, Field, IconButton, STATUS_LABEL, useAction } from "./kit";
import { EmojiText } from "./Emoji";

const TABS = ["Online", "All Friends", "Send Request"] as const;

/** What the direct messages area shows when no conversation is open. */
export function Friends() {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Online");
  const friends = useStore((s) => s.friends);
  const users = useStore((s) => s.users);
  const presence = useStore((s) => s.presence);
  const requests = useStore((s) => friendRequests(s));

  const people = (state: Friend["state"]) =>
    friends
      .flatMap((f) => (f.state === state && users[f.userId] ? [users[f.userId]!] : []))
      .filter((u) => !u.disabled || state === "friend")
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const all = people("friend");
  const online = all.filter((u) => presence[u.id]);
  const incoming = people("incoming");
  const outgoing = people("outgoing");
  const shown = tab === "Online" ? online : all;

  return (
    <div className="channel-view">
      <header className="top">
        <IconButton label={requests ? "Show conversations, new friend request" : "Show conversations"} className="only-narrow" onClick={() => set({ drawer: true })}>
          <Menu />
        </IconButton>
        <Users className="top-icon" aria-hidden />
        <h1>Friends</h1>
      </header>
      <div className="friends">
        <div className="friend-tabs" role="tablist" aria-label="Friends">
          {TABS.map((t) => (
            <button type="button" role="tab" key={t} aria-selected={t === tab} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
        {tab === "Send Request" && <SendRequest />}
        {incoming.length > 0 && (
          <Group title={incoming.length === 1 ? "Friend request" : "Friend requests"}>
            {incoming.map((u) => (
              <Row key={u.id} user={u} note={`@${u.username}`}>
                <IconButton label={`Decline ${u.displayName}`} className="answer-no" onClick={() => attempt(removeFriend(u.id))}>
                  <X />
                </IconButton>
                <IconButton label={`Accept ${u.displayName}`} className="answer-yes" onClick={() => attempt(addFriend({ userId: u.id }))}>
                  <Check />
                </IconButton>
              </Row>
            ))}
          </Group>
        )}
        {tab === "Send Request" ? (
          outgoing.length > 0 && (
            <Group title="Waiting for an answer">
              {outgoing.map((u) => (
                <Row key={u.id} user={u} note={`@${u.username}`}>
                  <Button onClick={() => attempt(removeFriend(u.id))}>Cancel request</Button>
                </Row>
              ))}
            </Group>
          )
        ) : shown.length > 0 ? (
          <Group title={incoming.length ? tab : null}>
            {shown.map((u) => (
              <Row key={u.id} user={u} note={u.statusText ? <EmojiText text={u.statusText} /> : STATUS_LABEL[presence[u.id] ?? "offline"]} presence>
                {!u.disabled && (
                  <IconButton label={`Message ${u.displayName}`} onClick={() => attempt(openDm([u.id]))}>
                    <MessageCircle />
                  </IconButton>
                )}
                {tab === "All Friends" && (
                  <IconButton
                    label={`Remove ${u.displayName}`}
                    onClick={() =>
                      openModal({
                        kind: "confirm",
                        title: `Remove ${u.displayName}?`,
                        body: "You can still message each other, and you can send another request later.",
                        action: "Remove friend",
                        run: () => removeFriend(u.id),
                      })
                    }
                  >
                    <UserMinus />
                  </IconButton>
                )}
              </Row>
            ))}
          </Group>
        ) : !all.length && incoming.length ? null : (
          <div className="empty">
            <Users />
            <h2>{all.length ? "Nobody's online" : "No friends yet"}</h2>
            <p>{all.length ? "Your friends show up here when they're around." : "Send someone a request to get started."}</p>
            {!all.length && (
              <Button look="primary" onClick={() => setTab("Send Request")}>
                Send Request
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Group({ title, children }: { title: string | null; children: ReactNode }) {
  return (
    <section>
      {title && <h2>{title}</h2>}
      {children}
    </section>
  );
}

function Row({ user, note, presence, children }: { user: User; note: ReactNode; presence?: boolean; children: ReactNode }) {
  return (
    <div className="friend">
      <button type="button" className="person" onClick={() => openModal({ kind: "profile", userId: user.id })}>
        <Avatar user={user} size={38} presence={presence} />
        <span className="dm-text">
          <span>{user.displayName}</span>
          <small>{note}</small>
        </span>
      </button>
      {children}
    </div>
  );
}

function SendRequest() {
  const [name, setName] = useState("");
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const friend = await addFriend({ username: name });
      const who = useStore.getState().users[friend.userId]?.displayName ?? name;
      toast(friend.state === "friend" ? `You and ${who} are now friends` : `Request sent to ${who}`);
      setName("");
    });
  };
  return (
    <form onSubmit={submit}>
      <Field label="Their username">
        <span className="input-row">
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={25}
            autoFocus
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <Button type="submit" look="primary" busy={busy}>
            Send Request
          </Button>
        </span>
      </Field>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}
