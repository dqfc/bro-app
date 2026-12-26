import { useRef, type ReactNode } from "react";
import { api, uploadFile } from "../api";
import { Button, ErrorText, useAction } from "./kit";

/** Uploads a picture and saves it as an avatar or server icon. */
export function ImagePicker({ current, path, field, hasImage }: { current: ReactNode; path: string; field: "avatarFileId" | "iconFileId"; hasImage: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useAction();
  return (
    <div className="image-picker">
      {current}
      <div>
        <Button busy={busy} onClick={() => input.current!.click()}>
          {busy ? "Uploading" : "Change picture"}
        </Button>
        {hasImage && (
          <Button disabled={busy} onClick={() => run(() => api("PATCH", path, { [field]: null }))}>
            Remove
          </Button>
        )}
        <ErrorText>{error}</ErrorText>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          void run(async () => {
            const small = await shrink(file);
            const uploaded = await uploadFile(small).promise;
            await api("PATCH", path, { [field]: uploaded.id });
          });
        }}
      />
    </div>
  );
}

/** Crops to a 256px square. Animated GIFs are left alone so they keep moving. */
async function shrink(file: File): Promise<File> {
  if (file.type === "image/gif") return file;
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const c = canvas.getContext("2d")!;
  c.imageSmoothingQuality = "high";
  c.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
  const type = file.type === "image/jpeg" ? "image/jpeg" : "image/png";
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, 0.9));
  return blob ? new File([blob], type === "image/jpeg" ? "picture.jpg" : "picture.png", { type }) : file;
}
