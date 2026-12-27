import { useEffect } from "react";
import { restartToUpdate, updateLater, useUpdates, watchForUpdates } from "../updates";
import { useVoice } from "../voice";
import { Button } from "./kit";

/** Offers a new version of the desktop app. It waits for calls to end, since updating closes the app. */
export function UpdatePrompt() {
  const { version, asking } = useUpdates();
  const inCall = useVoice((s) => s.channelId !== null);
  useEffect(() => void watchForUpdates(), []);
  if (!version || !asking || inCall) return null;
  return (
    <section className="update" aria-label="Update">
      <p>
        <strong>Bro app {version} is ready</strong>
        <span className="muted">It installs when the app restarts.</span>
      </p>
      <Button onClick={updateLater}>Later</Button>
      <Button look="primary" onClick={() => void restartToUpdate()}>
        Restart
      </Button>
    </section>
  );
}
