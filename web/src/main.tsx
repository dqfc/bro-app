import "@fontsource-variable/figtree";
import "@fontsource-variable/bricolage-grotesque";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { getToken } from "./api";
import { isAndroidApp, isDesktop, isInstalled, openExternal } from "./platform";
import { connect } from "./socket";
import { get, selectChannel, set, useStore, type Prefs } from "./store";
import { App } from "./ui/App";

const dark = matchMedia("(prefers-color-scheme: dark)");
function applyTheme({ theme }: Prefs) {
  const mode = theme === "system" ? (dark.matches ? "dark" : "light") : theme;
  document.documentElement.dataset.theme = mode;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", mode === "dark" ? "#131416" : "#e6e8ea");
}
applyTheme(get().prefs);
dark.addEventListener("change", () => applyTheme(get().prefs));
useStore.subscribe((s, old) => s.prefs.theme !== old.prefs.theme && applyTheme(s.prefs));

if (!isInstalled && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch((err) => console.warn("No service worker", err));
  // Sent when someone taps a notification while the app is already open.
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent<{ channelId?: string }>) => {
    if (e.data?.channelId) selectChannel(e.data.channelId);
  });
}

if (isAndroidApp) {
  // Back closes whatever is on top before it leaves the app.
  void import("@capacitor/app").then(({ App: Native }) =>
    Native.addListener("backButton", () => {
      const s = get();
      if (s.modal) set({ modal: null });
      else if (s.sidePanel) set({ sidePanel: null });
      else if (!s.drawer && s.phase === "ready") set({ drawer: true });
      else void Native.minimizeApp();
    }),
  );
}

if (isDesktop) {
  // Tauri ignores new-window links, so hand them to the real browser.
  document.addEventListener("click", (e) => {
    const a = (e.target as Element).closest?.<HTMLAnchorElement>('a[target="_blank"]');
    if (!a || e.defaultPrevented) return;
    e.preventDefault();
    void openExternal(a.href);
  });
}

if (getToken()) connect();
createRoot(document.getElementById("root")!).render(<App />);
