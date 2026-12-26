import { useRef, type ReactNode } from "react";
import { api, uploadFile } from "../api";
import { Button, ErrorText, useAction } from "./kit";

export const PICTURES = "image/png,image/jpeg,image/gif,image/webp";

/** Uploads a picture and saves it as an avatar, banner or server icon. */
export function ImagePicker({
  current,
  path,
  field,
  hasImage,
  what = "picture",
}: {
  current: ReactNode;
  path: string;
  field: "avatarFileId" | "bannerFileId" | "iconFileId";
  hasImage: boolean;
  what?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useAction();
  const banner = field === "bannerFileId";
  return (
    <div className={banner ? "image-picker stacked" : "image-picker"}>
      {current}
      <div>
        <Button busy={busy} onClick={() => input.current!.click()}>
          {busy ? "Uploading" : hasImage || !banner ? `Change ${what}` : `Add ${what}`}
        </Button>
        {hasImage && (
          <Button disabled={busy} aria-label={`Remove ${what}`} onClick={() => run(() => api("PATCH", path, { [field]: null }))}>
            Remove
          </Button>
        )}
        <ErrorText>{error}</ErrorText>
      </div>
      <input
        ref={input}
        type="file"
        accept={PICTURES}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          void run(async () => {
            const small = await (banner ? resize(file, 960, 320) : resize(file, 256, 256));
            const uploaded = await uploadFile(small).promise;
            await api("PATCH", path, { [field]: uploaded.id });
          });
        }}
      />
    </div>
  );
}

/** Crops a picture to this size, or fits it inside. Animated GIFs are left alone so they keep moving. */
export async function resize(file: File, width: number, height: number, crop = true): Promise<File> {
  if (file.type === "image/gif") return file;
  const bitmap = await createImageBitmap(file);
  const ratios = [width / bitmap.width, height / bitmap.height] as const;
  const scale = crop ? Math.max(...ratios) : Math.min(1, ...ratios);
  const [w, h] = [bitmap.width * scale, bitmap.height * scale];
  const canvas = document.createElement("canvas");
  canvas.width = crop ? width : Math.max(1, Math.round(w));
  canvas.height = crop ? height : Math.max(1, Math.round(h));
  const c = canvas.getContext("2d")!;
  c.imageSmoothingQuality = "high";
  c.drawImage(bitmap, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  const type = file.type === "image/jpeg" ? "image/jpeg" : "image/png";
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, 0.9));
  return blob ? new File([blob], type === "image/jpeg" ? "picture.jpg" : "picture.png", { type }) : file;
}
