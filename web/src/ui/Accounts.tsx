import { Check, Plus } from "lucide-react";
import { useState } from "react";
import { accounts } from "../accounts";
import { api } from "../api";
import { login } from "../socket";
import { openModal, useStore } from "../store";
import { DisplayName, Password, useForm, Username } from "./Auth";
import { Avatar, Button, Dialog, ErrorText } from "./kit";

const close = () => openModal(null);

export function Accounts() {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  return (
    <Dialog title="Switch account" onClose={close}>
      <div>
        {accounts().map((a) => (
          <button type="button" className="person" key={a.id} aria-current={a.id === me?.id} onClick={() => (a.id === me?.id ? close() : login(a.token))}>
            <Avatar user={users[a.id]} size={38} />
            <span className="dm-text">
              <span>{a.displayName}</span>
              <small>@{a.username}</small>
            </span>
            {a.id === me?.id && <Check aria-label="In use" />}
          </button>
        ))}
      </div>
      <Button onClick={() => openModal({ kind: "add-account" })}>
        <Plus aria-hidden /> Add an account
      </Button>
      <p className="muted">You stay logged in to all of these on this device. Notifications come from the one you're using.</p>
    </Dialog>
  );
}

export function AddAccount() {
  const [create, setCreate] = useState(true);
  const form = useForm(async (d) => login((await api<{ token: string }>("POST", create ? "auth/register" : "auth/login", d)).token));
  return (
    <Dialog title="Add an account" onClose={() => openModal({ kind: "accounts" })}>
      <div className="friend-tabs" role="tablist" aria-label="Which kind of account">
        <button type="button" role="tab" aria-selected={create} onClick={() => setCreate(true)}>
          Create new
        </button>
        <button type="button" role="tab" aria-selected={!create} onClick={() => setCreate(false)}>
          Log in
        </button>
      </div>
      <form key={String(create)} onSubmit={form.onSubmit}>
        <Username />
        {create && <DisplayName />}
        <Password fresh={create} />
        <ErrorText>{form.error}</ErrorText>
        <Button type="submit" look="primary" busy={form.busy}>
          {create ? "Create account" : "Log in"}
        </Button>
      </form>
    </Dialog>
  );
}
