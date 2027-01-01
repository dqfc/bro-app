import { useRef, useState, type ReactNode } from "react";
import { api, uploadFile } from "../api";
import { canCrop } from "../crop";
import { Crop } from "./Crop";
import { Button, ErrorText, useAction } from "./kit";

export const PICTURES = "image/png,image/jpeg,image/gif,image/webp";

/** Uploads a picture and saves it as an avatar, banner or server icon. */
export function ImagePicker({
  current,
  path,
  field,
  hasImage,
  what = "picture",
  onSaved,
}: {
  current: ReactNode;
  path: string;
  field: "avatarFileId" | "bannerFileId" | "iconFileId";
  hasImage: boolean;
  what?: string;
  /** Gets the reply, for pages that don't hear about changes over the socket. */
  onSaved?: (reply: unknown) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useAction();
  const banner = field === "bannerFileId";
  const [cropping, setCropping] = useState<File | null>(null);
  const save = (file: File) =>
    run(async () => {
      const uploaded = await uploadFile(file).promise;
      onSaved?.(await api("PATCH", path, { [field]: uploaded.id }));
    });
  return (
    <div className={banner ? "image-picker stacked" : "image-picker"}>
      {current}
      <div>
        <Button busy={busy} onClick={() => input.current!.click()}>
          {busy ? "Uploading" : hasImage || !banner ? `Change ${what}` : `Add ${what}`}
        </Button>
        {hasImage && (
          <Button disabled={busy} aria-label={`Remove ${what}`} onClick={() => run(async () => onSaved?.(await api("PATCH", path, { [field]: null })))}>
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
          // Animated GIFs are left alone so they keep moving.
          if (canCrop(file)) setCropping(file);
          else void save(file);
        }}
      />
      {cropping && (
        <Crop
          file={cropping}
          width={banner ? 960 : 256}
          height={banner ? 320 : 256}
          onClose={() => setCropping(null)}
          onDone={(file) => {
            setCropping(null);
            void save(file);
          }}
        />
      )}
    </div>
  );
}
