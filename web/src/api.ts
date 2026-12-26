import type { Attachment } from "../../shared/protocol";
import { IMAGE_HOST_TYPES, MAX_UPLOAD_BYTES } from "../../shared/protocol";
import { apiBase, load, save } from "./platform";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

let token = load<string | null>("token", null);
export const getToken = () => token;
export function setToken(next: string | null) {
  token = next;
  save("token", next);
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/api/${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Can't reach Bro app. Check your connection.");
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string; code?: string }) | null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data?.code);
  return data as T;
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong");

async function mediaSize(file: File): Promise<{ w: number; h: number } | null> {
  const url = URL.createObjectURL(file);
  try {
    if (file.type.startsWith("image/")) {
      const img = new Image();
      img.src = url;
      await img.decode();
      return { w: img.naturalWidth, h: img.naturalHeight };
    }
    if (file.type.startsWith("video/")) {
      const video = document.createElement("video");
      video.preload = "metadata";
      return await new Promise((ok) => {
        const done = () => ok(video.videoWidth ? { w: video.videoWidth, h: video.videoHeight } : null);
        video.onloadedmetadata = done;
        video.onerror = () => ok(null);
        setTimeout(done, 3000);
        video.src = url;
      });
    }
  } catch {
    // Unreadable media still uploads; it just won't have a size hint.
  } finally {
    URL.revokeObjectURL(url);
  }
  return null;
}

export interface Upload {
  promise: Promise<Attachment>;
  cancel: () => void;
}

export function uploadFile(file: File, onProgress: (fraction: number) => void = () => {}): Upload {
  let xhr: XMLHttpRequest | null = null;
  let cancelled = false;

  const send = (params: URLSearchParams) =>
    new Promise<Attachment>((ok, no) => {
      if (cancelled) return no(new ApiError(0, "Cancelled", "cancelled"));
      xhr = new XMLHttpRequest();
      xhr.open("POST", `${apiBase()}/api/upload?${params}`);
      xhr.setRequestHeader("authorization", `Bearer ${token}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onerror = () => no(new ApiError(0, "The upload was interrupted"));
      xhr.onabort = () => no(new ApiError(0, "Cancelled", "cancelled"));
      xhr.onload = () => {
        let data: (Attachment & { error?: string; code?: string }) | null = null;
        try {
          data = JSON.parse(xhr!.responseText);
        } catch {
          // Falls through to the generic error below.
        }
        if (xhr!.status === 200 && data) ok(data);
        else no(new ApiError(xhr!.status, data?.error ?? "The upload failed", data?.code));
      };
      xhr.send(file);
    });

  const promise = (async () => {
    if (!file.size) throw new ApiError(400, "That file is empty");
    if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, "Files can be up to 50 MB");
    const size = await mediaSize(file);
    const params = new URLSearchParams({ name: file.name || "file", type: file.type });
    if (size) {
      params.set("w", String(size.w));
      params.set("h", String(size.h));
    }
    try {
      return await send(params);
    } catch (err) {
      // If the image host is having a bad day, keep the image in our own storage.
      const retry = err instanceof ApiError && err.code === "image_host_failed" && IMAGE_HOST_TYPES.includes(file.type);
      if (!retry) throw err;
      params.set("store", "e2");
      return send(params);
    }
  })();
  return {
    promise,
    cancel: () => {
      cancelled = true;
      xhr?.abort();
    },
  };
}
