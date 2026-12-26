import { AwsClient } from "aws4fetch";
import type { Env } from "./env";
import { HttpError, b64url } from "./util";

export const hasE2 = (env: Env) =>
  !!(env.E2_ENDPOINT && env.E2_BUCKET && env.E2_ACCESS_KEY_ID && env.E2_SECRET_ACCESS_KEY);

/** Accepts the endpoint with or without https:// and a trailing slash. */
export function e2ObjectUrl(env: Env, key: string): string {
  const endpoint = env.E2_ENDPOINT!.trim().replace(/\/+$/, "");
  const host = endpoint.replace(/^https?:\/\//, "");
  // Plain http is only for the fake storage server the tests run.
  const scheme = /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(endpoint) ? "http" : "https";
  return `${scheme}://${host}/${env.E2_BUCKET!.trim()}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

function client(env: Env): AwsClient {
  if (!hasE2(env)) throw new HttpError(503, "File storage isn't set up yet");
  return new AwsClient({
    accessKeyId: env.E2_ACCESS_KEY_ID!.trim(),
    secretAccessKey: env.E2_SECRET_ACCESS_KEY!.trim(),
    region: env.E2_REGION?.trim() || "us-east-1",
    service: "s3",
    retries: 0,
  });
}

/** Streams a body of known length to e2 without buffering it. */
export async function e2Put(
  env: Env,
  key: string,
  body: ReadableStream<Uint8Array>,
  size: number,
  type: string,
): Promise<void> {
  const signed = await client(env).sign(e2ObjectUrl(env, key), {
    method: "PUT",
    headers: { "content-type": type },
  });
  const fixed = new FixedLengthStream(size);
  const piping = body.pipeTo(fixed.writable);
  // Observed here so a failed pipe can't become an unhandled rejection.
  piping.catch(() => {});
  const res = await fetch(signed.url, { method: "PUT", headers: signed.headers, body: fixed.readable });
  if (!res.ok) {
    console.error("e2 upload failed", res.status, (await res.text()).slice(0, 500));
    throw new HttpError(502, "File storage rejected the upload");
  }
  await piping;
  await res.body?.cancel();
}

export async function e2Get(env: Env, key: string, range: string | null): Promise<Response> {
  const headers: Record<string, string> = {};
  if (range) headers.range = range;
  const signed = await client(env).sign(e2ObjectUrl(env, key), { method: "GET", headers });
  return fetch(signed);
}

export async function e2Delete(env: Env, key: string): Promise<boolean> {
  const signed = await client(env).sign(e2ObjectUrl(env, key), { method: "DELETE" });
  const res = await fetch(signed);
  await res.body?.cancel();
  return res.ok || res.status === 404;
}

export interface HostedImage {
  url: string;
  thumbUrl: string | null;
}

export class ImageHostError extends HttpError {
  /** What the host said, if it turned the app away instead of having trouble with one image. */
  constructor(readonly refusal: string | null) {
    super(502, "The image host rejected the upload", "image_host_failed");
  }
}

/** Both run the same software, so they take the same requests. */
export function imageHost(env: Env): { name: string; endpoint: string; key: string } | null {
  if (env.GIFYU_API_KEY) return { name: "Gifyu", endpoint: "https://gifyu.com/api/1/upload", key: env.GIFYU_API_KEY.trim() };
  if (env.FREEIMAGE_API_KEY) return { name: "freeimage.host", endpoint: "https://freeimage.host/api/1/upload", key: env.FREEIMAGE_API_KEY.trim() };
  return null;
}

/** Streams an image to the image host as multipart form data. */
export async function imageHostPut(
  host: { name: string; endpoint: string; key: string },
  name: string,
  type: string,
  body: ReadableStream<Uint8Array>,
  size: number,
): Promise<HostedImage> {
  const boundary = "bro" + b64url(crypto.getRandomValues(new Uint8Array(18)));
  const enc = new TextEncoder();
  const safeName = name.replace(/[^\w.\- ]+/g, "_").slice(-80) || "image";
  const field = (k: string, v: string) =>
    `--${boundary}\r\ncontent-disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  const head = enc.encode(
    field("key", host.key) +
      field("action", "upload") +
      field("format", "json") +
      `--${boundary}\r\ncontent-disposition: form-data; name="source"; filename="${safeName}"\r\n` +
      `content-type: ${type}\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);

  const fixed = new FixedLengthStream(head.length + size + tail.length);
  const pump = (async () => {
    let writer = fixed.writable.getWriter();
    await writer.write(head);
    writer.releaseLock();
    await body.pipeTo(fixed.writable, { preventClose: true });
    writer = fixed.writable.getWriter();
    await writer.write(tail);
    await writer.close();
  })();
  pump.catch(() => {});

  const res = await fetch(host.endpoint, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: fixed.readable,
    // freeimage.host answers people it has banned with a redirect to a huge file.
    redirect: "manual",
  });
  const text = await res.text();
  let parsed: { error?: { code?: number; message?: string }; image?: { url?: string; medium?: { url?: string }; thumb?: { url?: string } } } = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    // Handled below: a non-JSON reply has no image url.
  }
  const url = parsed.image?.url;
  if (!res.ok || !url || !/^https:\/\//.test(url)) {
    console.error(`${host.name} upload failed`, res.status, text.slice(0, 300));
    // 100 is a bad key and 103 is a ban. A redirect lands on a page that isn't JSON.
    const { code, message } = parsed.error ?? {};
    const refused = code === 100 || code === 103 || (res.status >= 300 && res.status < 400);
    throw new ImageHostError(refused ? (message ?? "No reason given").slice(0, 200) : null);
  }
  const thumb = parsed.image?.medium?.url ?? null;
  return { url, thumbUrl: thumb && /^https:\/\//.test(thumb) ? thumb : null };
}

/** Types that are safe to show inline from our own origin. */
const INLINE = /^(image\/(png|jpeg|gif|webp|bmp|avif|heic|heif)|video\/[\w.+-]+|audio\/[\w.+-]+)$/;

export function fileHeaders(type: string, name: string, download: boolean): Headers {
  const inline = !download && INLINE.test(type);
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16));
  return new Headers({
    // Anything that isn't plain media is sent as a download, so an uploaded
    // HTML or SVG file can never run on the app's own origin.
    "content-type": inline ? type : "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    "content-security-policy": "default-src 'none'; sandbox",
    "x-content-type-options": "nosniff",
    "cache-control": "private, max-age=604800, immutable",
    "accept-ranges": "bytes",
    "cross-origin-resource-policy": "cross-origin",
  });
}
