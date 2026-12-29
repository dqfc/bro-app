import { Download, Maximize, Minimize, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

const clock = (s: number) => {
  const whole = Math.floor(s || 0);
  const [h, m, sec] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, String(whole % 60).padStart(2, "0")];
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

interface Props {
  src?: string;
  name: string;
  /** Where to save it from. */
  file?: string;
  style?: CSSProperties;
  /** What to show before it plays. */
  poster?: string;
  onSize?: (width: number, height: number) => void;
  onError: () => void;
}

/**
 * A video with a progress bar that's always there to drag. The browser's own
 * controls hide it in small videos.
 */
export function VideoPlayer({ src, name, file, style, poster, onSize, onError }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [loaded, setLoaded] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [full, setFull] = useState(false);
  /** Whether it was playing when dragging began. */
  const dragging = useRef<boolean | null>(null);
  const measuring = useRef(false);

  // Smoother than the browser's own updates, which come four times a second.
  useEffect(() => {
    if (!playing) return;
    let frame = requestAnimationFrame(function tick() {
      if (ref.current && dragging.current === null) setTime(ref.current.currentTime);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  useEffect(() => {
    const change = () => setFull(!!wrap.current && document.fullscreenElement === wrap.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);

  const toggle = () => {
    const v = ref.current!;
    if (v.paused) void v.play().catch(() => {});
    else v.pause();
  };
  const seek = (to: number) => {
    const at = Math.max(0, Math.min(length, to));
    ref.current!.currentTime = at;
    setTime(at);
  };
  const grab = () => {
    if (dragging.current !== null) return;
    dragging.current = !ref.current!.paused;
    ref.current!.pause();
  };
  const release = () => {
    const resume = dragging.current;
    dragging.current = null;
    if (resume) void ref.current?.play().catch(() => {});
  };
  const fullscreen = () => {
    // iPhones can only fill the screen with the video itself.
    const v = ref.current as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (wrap.current?.requestFullscreen) void wrap.current.requestFullscreen().catch(() => {});
    else v.webkitEnterFullscreen?.();
  };
  const onKey = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
    if (by) seek(ref.current!.currentTime + by);
    else if (e.key === " ") toggle();
    else return;
    e.preventDefault();
  };
  const progress = () => {
    const { buffered, currentTime } = ref.current!;
    for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= currentTime + 0.1 && buffered.end(i) >= currentTime) setLoaded(buffered.end(i));
  };

  const silent = muted || !volume;
  const part = (n: number) => `${length ? Math.min(100, (n / length) * 100) : 0}%`;
  return (
    <div ref={wrap} className={`media video-player ${playing ? "playing" : ""}`} style={style} role="group" aria-label={`Video: ${name}`}>
      <video
        ref={ref}
        src={src}
        poster={poster}
        preload="metadata"
        playsInline
        onClick={toggle}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => dragging.current === null && !measuring.current && setTime(e.currentTarget.currentTime)}
        onProgress={progress}
        onLoadedMetadata={(e) => {
          const { videoWidth, videoHeight } = e.currentTarget;
          if (videoWidth && videoHeight) onSize?.(videoWidth, videoHeight);
          // Recordings made in a browser don't say how long they are until you reach the end.
          if (e.currentTarget.duration !== Infinity) return;
          measuring.current = true;
          e.currentTarget.currentTime = 1e9;
        }}
        onDurationChange={(e) => {
          const { duration } = e.currentTarget;
          if (!Number.isFinite(duration)) return;
          setLength(duration);
          if (!measuring.current) return;
          measuring.current = false;
          e.currentTarget.currentTime = 0;
        }}
        onVolumeChange={(e) => {
          setMuted(e.currentTarget.muted);
          setVolume(e.currentTarget.volume);
        }}
        onError={onError}
      />
      {!playing && dragging.current === null && time === 0 && (
        <button type="button" className="video-start" onClick={toggle} aria-label="Play video">
          <Play fill="currentColor" />
        </button>
      )}
      <div className="video-bar">
        <input
          type="range"
          className="scrub"
          min={0}
          max={length || 1}
          step="any"
          value={Math.min(time, length || 1)}
          disabled={!length}
          style={{ "--at": part(time), "--loaded": part(loaded) } as CSSProperties}
          aria-label="Progress"
          aria-valuetext={`${clock(time)} of ${clock(length)}`}
          onPointerDown={grab}
          onPointerUp={release}
          onPointerCancel={release}
          onChange={(e) => seek(Number(e.target.value))}
          onKeyDown={onKey}
        />
        <div className="video-buttons">
          <button type="button" onClick={toggle} aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause" : "Play"}>
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </button>
          <span>
            {clock(time)} / {clock(length)}
          </span>
          <input
            type="range"
            className="scrub volume"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            style={{ "--at": `${muted ? 0 : volume * 100}%`, "--loaded": "0%" } as CSSProperties}
            aria-label="Volume"
            onChange={(e) => {
              ref.current!.muted = false;
              ref.current!.volume = Number(e.target.value);
            }}
          />
          <button
            type="button"
            onClick={() => {
              const v = ref.current!;
              if (silent && !v.volume) v.volume = 1;
              v.muted = !silent;
            }}
            aria-label={silent ? "Unmute" : "Mute"}
            title={silent ? "Unmute" : "Mute"}
          >
            {silent ? <VolumeX /> : <Volume2 />}
          </button>
          {file && (
            <a href={file} download={name} target="_blank" rel="noopener noreferrer" aria-label={`Download ${name}`} title="Download">
              <Download />
            </a>
          )}
          <button type="button" onClick={fullscreen} aria-label={full ? "Leave full screen" : "Full screen"} title={full ? "Leave full screen" : "Full screen"}>
            {full ? <Minimize /> : <Maximize />}
          </button>
        </div>
      </div>
    </div>
  );
}
