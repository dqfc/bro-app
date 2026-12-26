/** A part of a picture, in fractions of its width and height. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const WHOLE: Box = { x: 0, y: 0, w: 1, h: 1 };

const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);

/** The largest centred box. `ratio` is the box's width over its height, both as fractions. */
export function centred(ratio: number | null): Box {
  if (!ratio) return WHOLE;
  const w = Math.min(1, ratio);
  const h = Math.min(1, 1 / ratio);
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

export const move = (b: Box, dx: number, dy: number): Box => ({ ...b, x: clamp(b.x + dx, 0, 1 - b.w), y: clamp(b.y + dy, 0, 1 - b.h) });

/** Drags one corner by this much. The opposite corner stays where it is. */
export function drag(b: Box, left: boolean, top: boolean, dx: number, dy: number, ratio: number | null, min: number): Box {
  const roomW = left ? b.x + b.w : 1 - b.x;
  const roomH = top ? b.y + b.h : 1 - b.y;
  let w = clamp(b.w + (left ? -dx : dx), Math.min(min, roomW), roomW);
  let h = clamp(b.h + (top ? -dy : dy), Math.min(min, roomH), roomH);
  if (ratio) {
    w = Math.min(Math.max(w, h * ratio), roomW, roomH * ratio);
    h = w / ratio;
  }
  return { x: left ? b.x + b.w - w : b.x, y: top ? b.y + b.h - h : b.y, w, h };
}

/** Animated GIFs would stop moving, and SVGs have no pixels to cut. */
export const canCrop = (file: File) => /^image\/(png|jpeg|webp|bmp|avif)$/.test(file.type);

const NAMES: Record<string, string> = { "image/jpeg": "jpg", "image/webp": "webp", "image/png": "png" };

/** Cuts the box out of a picture, and shrinks it to fit `width` and `height`. */
export async function cut(file: File, box: Box, width = 8192, height = 8192): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const w = Math.max(1, Math.round(bitmap.width * box.w));
  const h = Math.max(1, Math.round(bitmap.height * box.h));
  // Safari can't draw more than about 16 million pixels.
  const scale = Math.min(1, width / w, height / h, Math.sqrt(16e6 / (w * h)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const c = canvas.getContext("2d")!;
  c.imageSmoothingQuality = "high";
  c.drawImage(bitmap, bitmap.width * box.x, bitmap.height * box.y, w, h, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const type = file.type === "image/jpeg" || file.type === "image/webp" ? file.type : "image/png";
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, 0.92));
  if (!blob) throw new Error("That picture couldn't be cropped");
  // Browsers that can't write WebP give a PNG instead.
  return new File([blob], `${file.name.replace(/\.\w+$/, "") || "picture"}.${NAMES[blob.type] ?? "png"}`, { type: blob.type });
}
