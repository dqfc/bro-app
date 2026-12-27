import type { User } from "../../shared/protocol";
import { getToken } from "./api";
import { load, save } from "./platform";

/** An account that's signed in on this device. */
export interface Account {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  token: string;
}

export const accounts = () => load<Account[]>("accounts", []);

/** Keeps the account in use on the list, with its latest name and picture. */
export function rememberAccount(me: User) {
  const token = getToken();
  if (!token) return;
  const now: Account = { id: me.id, username: me.username, displayName: me.displayName, avatarUrl: me.avatarUrl, token };
  const list = accounts();
  save("accounts", list.some((a) => a.id === me.id) ? list.map((a) => (a.id === me.id ? now : a)) : [...list, now]);
}

export function forgetAccount(token: string | null) {
  save("accounts", accounts().filter((a) => a.token !== token));
}
