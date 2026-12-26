import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { centred, cut, drag, move, WHOLE, type Box } from "../crop";
import { Button, Dialog, ErrorText, useAction } from "./kit";

const CORNERS = [
  { name: "Top left corner", left: true, top: true },
  { name: "Top right corner", left: false, top: true },
  { name: "Bottom left corner", left: true, top: false },
  { name: "Bottom right corner", left: false, top: false },
];
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** Picks part of a picture. With `width` and `height`, the box keeps that shape and the result is that size. `fit` only limits the size. */
export function Crop({
  file,
  start,
  width,
  height,
  fit,
  onDone,
  onClose,
}: {
  file: File;
  start?: Box;
  width?: number;
  height?: number;
  fit?: number;
  onDone: (file: File, box: Box) => void;
  onClose: () => void;
}) {
  const [url, setUrl] = useState<string>();
  const [box, setBox] = useState<Box | null>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const picture = useRef<HTMLImageElement>(null);
  const from = useRef<{ x: number; y: number; box: Box } | null>(null);
  const { busy, error, run } = useAction();
  const [unreadable, setUnreadable] = useState(false);

  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);

  const change = (corner: (typeof CORNERS)[number] | null, b: Box, dx: number, dy: number) => {
    // Corners stay far enough apart to grab.
    const min = Math.min(1, 44 / picture.current!.clientWidth);
    return corner ? drag(b, corner.left, corner.top, dx, dy, ratio, min) : move(b, dx, dy);
  };

  const handles = (corner: (typeof CORNERS)[number] | null) => ({
    tabIndex: 0,
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      from.current = { x: e.clientX, y: e.clientY, box: box! };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const s = from.current;
      if (!s || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const { clientWidth, clientHeight } = picture.current!;
      setBox(change(corner, s.box, (e.clientX - s.x) / clientWidth, (e.clientY - s.y) / clientHeight));
    },
    onPointerUp: () => (from.current = null),
    onPointerCancel: () => (from.current = null),
    onKeyDown: (e: KeyboardEvent) => {
      const step = ARROWS[e.key];
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      const by = e.shiftKey ? 0.1 : 0.01;
      setBox(change(corner, box!, step[0] * by, step[1] * by));
    },
  });

  const percent = (n: number) => `${n * 100}%`;
  const style = box && { left: percent(box.x), top: percent(box.y), width: percent(box.w), height: percent(box.h) };
  // Outside any dialog it was opened from, whose styles would apply to it.
  return createPortal(
    <Dialog title="Crop picture" onClose={onClose}>
      <div className="crop-area">
        <div className="crop">
          {url && (
            <img
              ref={picture}
              src={url}
              alt=""
              draggable={false}
              onError={() => setUnreadable(true)}
              onLoad={(e) => {
                const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                const shape = width && height ? ((width / height) * h) / w : null;
                setRatio(shape);
                setBox(start ?? centred(shape));
              }}
            />
          )}
          {box && (
            <div className="crop-box" style={style!} role="group" aria-label="Part to keep. Move it with the arrow keys." {...handles(null)}>
              {CORNERS.map((c) => (
                <span key={c.name} role="button" aria-label={c.name} className={`${c.left ? "left" : "right"} ${c.top ? "top" : "bottom"}`} {...handles(c)} />
              ))}
            </div>
          )}
        </div>
      </div>
      <ErrorText>{unreadable ? "That picture couldn't be opened" : error}</ErrorText>
      <footer className="dialog-foot">
        {!ratio && (
          <Button disabled={!box || busy} onClick={() => setBox(WHOLE)}>
            Whole picture
          </Button>
        )}
        <Button look="primary" busy={busy} disabled={!box} onClick={() => run(async () => onDone(await cut(file, box!, width ?? fit, height ?? fit), box!))}>
          Use picture
        </Button>
      </footer>
    </Dialog>,
    document.body,
  );
}
