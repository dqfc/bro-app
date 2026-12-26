import { useRef, type PointerEvent } from "react";

const FAR_ENOUGH = 56;
const FURTHEST = 80;

/** Runs `then` when something is dragged left by touch. The browser still handles scrolling up and down. */
export function useSwipe(on: boolean, then: () => void) {
  const drag = useRef<{ id: number; x: number; y: number; by: number | null } | null>(null);
  const settle = (el: HTMLElement) => {
    drag.current = null;
    el.classList.remove("swiping", "far");
    el.style.removeProperty("--swipe");
  };
  if (!on) return {};
  return {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      // These have their own uses for a sideways drag.
      if (e.pointerType !== "touch" || !e.isPrimary || (e.target as Element).closest("pre, audio, video, input, textarea, .menu, .emoji-picker")) return;
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, by: null };
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (d?.id !== e.pointerId) return;
      const dx = e.clientX - d.x;
      if (d.by === null) {
        const dy = Math.abs(e.clientY - d.y);
        if (Math.max(Math.abs(dx), dy) < 10) return;
        if (dx > 0 || dy > -dx) return void (drag.current = null);
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.classList.add("swiping");
      }
      d.by = Math.max(-FURTHEST, Math.min(0, dx));
      e.currentTarget.style.setProperty("--swipe", `${d.by}px`);
      e.currentTarget.classList.toggle("far", d.by <= -FAR_ENOUGH);
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (d?.id !== e.pointerId) return;
      settle(e.currentTarget);
      if ((d.by ?? 0) <= -FAR_ENOUGH) then();
    },
    onPointerCancel(e: PointerEvent<HTMLElement>) {
      if (drag.current?.id === e.pointerId) settle(e.currentTarget);
    },
  };
}
