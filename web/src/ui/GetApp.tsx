import { useState } from "react";
import { APK_URL } from "../platform";
import { Logo } from "./Logo";

/** What Android browsers see first, unless they've already said no. */
export function GetApp({ onContinue }: { onContinue: () => void }) {
  const [started, setStarted] = useState(false);
  return (
    <main className="auth">
      <div className="auth-card">
        <Logo size={60} />
        <h1>Bro app is better as an app</h1>
        <p className="muted">
          {started
            ? "When the download finishes, open the file to install it. If Android asks, allow installs from your browser."
            : "Get the Android app for calls that keep going in the background. It also downloads its own updates."}
        </p>
        <a className="btn primary" href={APK_URL} onClick={() => setStarted(true)}>
          {started ? "Download again" : "Get the app"}
        </a>
        <button className="btn plain" onClick={onContinue}>
          Continue in browser
        </button>
      </div>
    </main>
  );
}
