import {
  Headphones,
  HeadphoneOff,
  Maximize,
  Mic,
  MicOff,
  MonitorUp,
  MonitorX,
  Phone,
  PhoneOff,
  Video,
  VideoOff,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Channel, VoiceState } from "../../../shared/protocol";
import { channelTitle, findChannel, selectChannel, set, useStore } from "../store";
import { canShareScreen, useVoice, voice } from "../voice";
import { Avatar, Button, IconButton } from "./kit";

function useStream<T extends HTMLMediaElement>(stream: MediaStream | undefined) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== (stream ?? null)) el.srcObject = stream ?? null;
    if (stream) el.play().catch(() => {});
  }, [stream]);
  return ref;
}

/** Plays everyone's audio, wherever you are in the app. */
export function AudioOutput() {
  const remote = useVoice((s) => s.remote);
  const deafened = useVoice((s) => s.deafened);
  const people = useStore((s) => s.voice);
  const prefs = useStore((s) => s.prefs);
  return (
    <div hidden>
      {Object.entries(remote).flatMap(([id, media]) => {
        const userId = people.find((v) => v.connId === id)?.userId ?? "";
        const volume = prefs.volumes[userId] ?? 1;
        return (["mic", "screen"] as const).flatMap((kind) =>
          media[kind]?.getAudioTracks().length
            ? [<Audio key={`${id}-${kind}`} stream={media[kind]} muted={deafened} volume={volume} speaker={prefs.speakerId} />]
            : [],
        );
      })}
    </div>
  );
}

function Audio({ stream, muted, volume, speaker }: { stream: MediaStream; muted: boolean; volume: number; speaker: string }) {
  const ref = useStream<HTMLAudioElement>(stream);
  useEffect(() => {
    if (ref.current) ref.current.volume = volume;
  }, [volume]);
  useEffect(() => {
    const el = ref.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    void el?.setSinkId?.(speaker).catch(() => {});
  }, [speaker]);
  return <audio ref={ref} autoPlay muted={muted} />;
}

export function CallView({ channel, full }: { channel: Channel; full: boolean }) {
  const everyone = useStore((s) => s.voice);
  const people = everyone.filter((v) => v.channelId === channel.id);
  const inCall = useVoice((s) => s.channelId === channel.id);
  const joining = useVoice((s) => s.joining);
  const [focus, setFocus] = useState<string | null>(null);

  const tiles = people.flatMap((v) => [
    ...(v.screen ? [{ key: `${v.connId}-screen`, v, kind: "screen" as const }] : []),
    { key: v.connId, v, kind: "person" as const },
  ]);
  const focused = inCall && tiles.find((t) => t.key === focus);
  const tile = (t: (typeof tiles)[number], big = false) => (
    <Tile key={t.key} v={t.v} kind={t.kind} live={inCall} big={big} onClick={() => setFocus(focus === t.key ? null : t.key)} />
  );

  return (
    <section className={`call ${full ? "full" : ""} ${focused ? "has-focus" : ""}`} aria-label="Call">
      {people.length === 0 && (
        <div className="empty">
          <Phone />
          <h2>Nobody's here yet</h2>
          <p>Join, and anyone in the server can hop in with you.</p>
        </div>
      )}
      {focused && <div className="stage">{tile(focused, true)}</div>}
      {people.length > 0 && <div className="tiles">{tiles.filter((t) => t !== focused).map((t) => tile(t))}</div>}
      {inCall ? (
        <Controls />
      ) : (
        <div className="controls">
          <Button look="primary" busy={joining} onClick={() => void voice.join(channel.id)}>
            <Phone /> {joining ? "Joining" : "Join call"}
          </Button>
        </div>
      )}
    </section>
  );
}

function Tile({ v, kind, live, big, onClick }: { v: VoiceState; kind: "screen" | "person"; live: boolean; big: boolean; onClick: () => void }) {
  const user = useStore((s) => s.users[v.userId]);
  const isMe = useStore((s) => s.connId === v.connId);
  const media = useVoice((s) => (isMe ? s.local : s.remote[v.connId]));
  const connected = useVoice((s) => isMe || !!s.connected[v.connId]);
  const speaking = useVoice((s) => !!s.speaking[v.connId]);
  const showVideo = kind === "screen" ? v.screen : v.camera;
  const stream = showVideo ? media?.[kind === "screen" ? "screen" : "camera"] : undefined;
  const ref = useStream<HTMLVideoElement>(stream);
  const name = `${user?.displayName ?? "Unknown"}${isMe ? " (you)" : ""}`;
  return (
    <div className={`tile ${kind} ${speaking && kind === "person" ? "speaking" : ""} ${big ? "big" : ""}`}>
      <button type="button" className="tile-hit" aria-label={big ? "Back to everyone" : `Focus on ${name}`} onClick={onClick}>
        {/* Sound comes from AudioOutput, so video is always silent. */}
        <video ref={ref} autoPlay playsInline muted hidden={!stream} className={isMe && kind === "person" ? "mirror" : ""} />
        {!stream && (kind === "screen" ? <span className="muted">{live ? "Loading screen" : "Join to watch"}</span> : <Avatar user={user} size={big ? 120 : 76} />)}
      </button>
      <span className="tile-name">
        {v.deafened ? <HeadphoneOff aria-label="Deafened" /> : v.muted && kind === "person" && <MicOff aria-label="Muted" />}
        {kind === "screen" ? `${name}: screen` : name}
        {live && !connected && <em>connecting</em>}
      </span>
      {stream && kind === "screen" && (
        <IconButton
          label="Full screen"
          className="tile-full"
          onClick={() => {
            const el = ref.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
            // iPhones only support full screen on the video element itself.
            if (el?.requestFullscreen) void el.requestFullscreen().catch(() => {});
            else el?.webkitEnterFullscreen?.();
          }}
        >
          <Maximize />
        </IconButton>
      )}
    </div>
  );
}

function Controls() {
  const { muted, deafened, local, pttHeld } = useVoice();
  const { inputMode, pttKey } = useStore((s) => s.prefs);
  const silent = muted || deafened;
  return (
    <div className="controls">
      <IconButton label={silent ? "Unmute" : "Mute"} aria-pressed={silent} onClick={() => voice.toggleMute()}>
        {silent ? <MicOff /> : <Mic />}
      </IconButton>
      <IconButton label={deafened ? "Undeafen" : "Deafen"} aria-pressed={deafened} onClick={() => voice.toggleDeafen()}>
        {deafened ? <HeadphoneOff /> : <Headphones />}
      </IconButton>
      <IconButton label={local.camera ? "Turn camera off" : "Turn camera on"} aria-pressed={!!local.camera} className="go" onClick={() => void voice.toggleCamera()}>
        {local.camera ? <Video /> : <VideoOff />}
      </IconButton>
      {canShareScreen() && (
        <IconButton label={local.screen ? "Stop sharing" : "Share your screen"} aria-pressed={!!local.screen} className="go" onClick={() => void voice.toggleScreen()}>
          {local.screen ? <MonitorX /> : <MonitorUp />}
        </IconButton>
      )}
      <IconButton label="Leave call" className="hangup" onClick={() => void voice.leave()}>
        <PhoneOff />
      </IconButton>
      {inputMode === "ptt" && !silent && <span className={pttHeld ? "ptt live" : "ptt"}>{pttHeld ? "Talking" : `Hold ${keyName(pttKey)} to talk`}</span>}
    </div>
  );
}

export const keyName = (code: string) =>
  code.replace(/^Key|^Digit/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace("Backquote", "`");

export function IncomingCall() {
  const ringing = useStore((s) => s.ringing);
  const from = useStore((s) => (s.ringing ? s.users[s.ringing.fromUserId] : undefined));
  const channel = useStore((s) => findChannel(s.ringing?.channelId ?? null, s));
  const title = useStore((s) => (channel ? channelTitle(channel, s) : ""));
  if (!ringing || !channel) return null;
  const group = (channel.memberIds?.length ?? 0) > 2;
  return (
    <div className="incoming" role="alertdialog" aria-label="Incoming call">
      <Avatar user={from} size={56} />
      <div>
        <strong>{from?.displayName ?? "Someone"}</strong>
        <span>{group ? `Calling ${title}` : "Is calling you"}</span>
      </div>
      <IconButton label="Decline" className="hangup" onClick={() => set({ ringing: null })}>
        <PhoneOff />
      </IconButton>
      <IconButton
        label="Answer"
        className="answer"
        onClick={() => {
          selectChannel(ringing.channelId);
          void voice.join(ringing.channelId);
        }}
      >
        <Phone />
      </IconButton>
    </div>
  );
}
