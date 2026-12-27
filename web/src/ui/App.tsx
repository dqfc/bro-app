import { useEffect, useState } from "react";
import { api, errorText, getToken } from "../api";
import { findChannel, isGroup, openModal, selectChannel, set, toast, totalMentions, useStore } from "../store";
import { useVoice, voice } from "../voice";
import { isAndroid, isTouch, load, save } from "../platform";
import { preloadSounds, startRinging, stopRinging } from "../sounds";
import { Auth, parseLink, type AuthLink } from "./Auth";
import { AudioOutput, IncomingCall } from "./Call";
import { Chat } from "./Chat";
import { GetApp } from "./GetApp";
import { MemberList, SidePanel } from "./Panels";
import { Modals } from "./Modals";
import { Sidebar } from "./Sidebar";
import { Logo } from "./Logo";
import { UpdatePrompt } from "./UpdatePrompt";

export function App() {
  const phase = useStore((s) => s.phase);
  const [offerApp, setOfferApp] = useState(() => isAndroid && !load("stayInBrowser", false));
  const [link, setLink] = useState<AuthLink | null>(() => parseLink(location.hash));

  useEffect(() => {
    const onHash = () => setLink(parseLink(location.hash));
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const clearLink = () => {
    history.replaceState(null, "", location.pathname + location.search);
    setLink(null);
  };

  // Links that act on whoever is signed in.
  useEffect(() => {
    if (!link) return;
    if (link.kind === "verify") {
      clearLink();
      api<{ email: string }>("POST", "auth/verify-email", { token: link.value }).then(
        ({ email }) => {
          set({ email });
          toast(`${email} is confirmed`);
        },
        (err) => toast(errorText(err), true),
      );
    } else if (phase === "ready" && link.kind === "invite") {
      clearLink();
      openModal({ kind: "join", code: link.value });
    } else if (phase === "ready" && link.kind === "channel") {
      clearLink();
      selectChannel(link.value);
    }
  }, [link, phase]);

  // Email links have something to do first, so they skip this.
  if (offerApp && link?.kind !== "reset" && link?.kind !== "verify") {
    return (
      <GetApp
        onContinue={() => {
          save("stayInBrowser", true);
          setOfferApp(false);
        }}
      />
    );
  }

  return (
    <>
      {phase === "ready" && link?.kind !== "reset" ? (
        <Shell />
      ) : getToken() && phase === "connecting" && link?.kind !== "reset" ? (
        <Splash />
      ) : (
        <Auth link={link} onDone={clearLink} />
      )}
      <UpdatePrompt />
      <Toast />
    </>
  );
}

function Splash() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(t);
  }, []);
  return (
    <main className="splash" aria-busy>
      <Logo size={72} />
      <p>{slow ? "Still connecting. Check your internet connection." : "Connecting"}</p>
    </main>
  );
}

function Shell() {
  const drawer = useStore((s) => s.drawer);
  const nothingOpen = useStore((s) => !s.channelId && s.serverId !== null);
  const showMembers = useStore((s) => s.showMembers);
  const sidePanel = useStore((s) => s.sidePanel);
  const online = useStore((s) => s.online);
  const mentions = useStore((s) => totalMentions(s));
  const ringing = useStore((s) => s.ringing);
  const hasMembers = useStore((s) => {
    if (s.serverId !== null) return true;
    const chat = s.channelId ? findChannel(s.channelId, s) : null;
    return !!chat && isGroup(chat);
  });

  useEffect(() => {
    document.title = mentions ? `(${mentions}) Bro app` : "Bro app";
  }, [mentions]);

  useEffect(preloadSounds, []);

  useEffect(() => {
    if (!ringing) return;
    startRinging();
    const giveUp = setTimeout(() => set({ ringing: null }), 45_000);
    return () => {
      stopRinging();
      clearTimeout(giveUp);
    };
  }, [ringing]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && e.code === "KeyM") {
        e.preventDefault();
        if (useVoice.getState().channelId) voice.toggleMute();
      } else if (mod && e.shiftKey && e.code === "KeyD") {
        e.preventDefault();
        if (useVoice.getState().channelId) voice.toggleDeafen();
      } else if (mod && !e.shiftKey && e.code === "KeyK") {
        e.preventDefault();
        set({ sidePanel: "search" });
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);

  return (
    <div className={`shell ${drawer || nothingOpen ? "drawer-open" : ""}`}>
      <Sidebar />
      <main className="main">
        {!online && (
          <div className="reconnecting" role="status">
            Reconnecting
          </div>
        )}
        <Chat />
      </main>
      {sidePanel ? <SidePanel kind={sidePanel} /> : showMembers && hasMembers && !isTouch && <MemberList />}
      <Modals />
      <IncomingCall />
      <AudioOutput />
    </div>
  );
}

function Toast() {
  const toast = useStore((s) => s.toast);
  return (
    <div className="toasts" aria-live="polite">
      {toast && (
        <div key={toast.id} className={toast.bad ? "toast bad" : "toast"}>
          {toast.text}
        </div>
      )}
    </div>
  );
}

