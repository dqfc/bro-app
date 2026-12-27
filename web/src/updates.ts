// The desktop apps update themselves as they open. See desktop/src-tauri/src/updates.rs.
// This part is for when the app stays open for a long time.
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { isDesktop, load, save } from "./platform";
import { toast } from "./store";

const HOUR = 3600_000;

interface Updates {
  /** Whether this app can replace itself. */
  able: boolean;
  version: string | null;
  asking: boolean;
}

export const useUpdates = create<Updates>(() => ({ able: false, version: null, asking: false }));

async function find() {
  const version = await invoke<string | null>("find_update");
  useUpdates.setState({ version, asking: !!version });
  return version;
}

let started = false;

export async function watchForUpdates() {
  if (!isDesktop || started) return;
  started = true;
  if (!(await invoke<boolean>("can_update"))) return;
  useUpdates.setState({ able: true });
  setInterval(() => {
    if (Date.now() < load("updateLater", 0)) return;
    find().catch((err) => console.warn("Couldn't check for updates", err));
  }, 4 * HOUR);
}

/** From the settings, so it always says something. */
export async function checkForUpdates() {
  const version = await find().catch((err) => {
    console.warn("Couldn't check for updates", err);
    throw new Error("Couldn't check for updates");
  });
  if (!version) toast("You have the newest version");
}

export function updateLater() {
  save("updateLater", Date.now() + 12 * HOUR);
  useUpdates.setState({ asking: false });
}

export const restartToUpdate = () => invoke("restart_to_update");
