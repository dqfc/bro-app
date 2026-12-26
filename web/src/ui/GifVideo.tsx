import { useEffect, useRef, useState, type ReactNode } from "react";

interface Props {
  /** The same video in different formats, best first. */
  videos: string[];
  label?: string;
  className?: string;
  onClick?: () => void;
  /** The picture to show if there's no video that plays here. */
  children: ReactNode;
}

/** A GIF as a silent video that repeats. It only loads and plays while it's on screen. */
export function GifVideo({ videos, label, className, onClick, children }: Props) {
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLVideoElement>(null);
  const none = failed || !videos.length;

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return video.pause();
        // Being paused again before it starts is fine. Anything else means it can't play.
        video.play().catch((err: unknown) => (err as DOMException).name !== "AbortError" && setFailed(true));
      },
      { rootMargin: "120px" },
    );
    watch.observe(video);
    return () => watch.disconnect();
  }, [none]);

  if (none) return children;
  return (
    <video ref={ref} className={className} muted loop playsInline disablePictureInPicture preload="none" role="img" aria-label={label} aria-hidden={!label} onClick={onClick}>
      {videos.map((src, i) => (
        <source key={src} src={src} type={src.endsWith(".webm") ? "video/webm" : "video/mp4"} onError={i === videos.length - 1 ? () => setFailed(true) : undefined} />
      ))}
    </video>
  );
}
