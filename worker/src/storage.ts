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

export async function e2Get(env: Env, key: string): Promise<Response> {
  return fetch(await client(env).sign(e2ObjectUrl(env, key), { method: "GET" }));
}

const HALF_DAY = 12 * 60 * 60_000;

/** How a file is handed over. Anything that isn't plain media is saved instead of opened, so an uploaded page can't run. */
export function handover(type: string, name: string, download: boolean): { type: string; disposition: string } {
  const inline = !download && INLINE.test(type);
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16));
  return {
    type: inline ? type : "application/octet-stream",
    disposition: `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encoded}`,
  };
}

/** A link that opens a stored file straight from e2, for at least the next 12 hours. */
export async function e2Link(env: Env, key: string, type: string, name: string, download: boolean): Promise<string> {
  const as = handover(type, name, download);
  const url = new URL(e2ObjectUrl(env, key));
  url.searchParams.set("X-Amz-Expires", String((2 * HALF_DAY) / 1000));
  url.searchParams.set("response-content-type", as.type);
  url.searchParams.set("response-content-disposition", as.disposition);
  url.searchParams.set("response-cache-control", "private, max-age=604800, immutable");
  // Signed as of the last half day, so the link stays the same and browsers can cache the file.
  const at = new Date(Math.floor(Date.now() / HALF_DAY) * HALF_DAY);
  const datetime = at.toISOString().replace(/[-:]|\.\d{3}/g, "");
  return (await client(env).sign(url, { method: "GET", aws: { signQuery: true, datetime } })).url;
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

export const IMAGE_HOST = "imgfly.me";

/** Streams an image to the image host as multipart form data. It can take several seconds to answer. */
export async function imageHostPut(
  env: Env,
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
    field("key", env.IMGFLY_API_KEY!.trim()) +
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

  const origin = env.IMAGE_HOST_ORIGIN ?? `https://${IMAGE_HOST}`;
  const res = await fetch(`${origin}/api/1/upload`, {
    signal: AbortSignal.timeout(90_000),
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: fixed.readable,
    // A redirect means it was turned away, so there's nothing to follow.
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
  const usable = (u: string) => u.startsWith("https://") || u.startsWith(`${origin}/`);
  if (!res.ok || !url || !usable(url)) {
    console.error(`${IMAGE_HOST} upload failed`, res.status, text.slice(0, 300));
    // 100 is a bad key and 103 is a ban. A redirect lands on a page that isn't JSON.
    const { code, message } = parsed.error ?? {};
    const refused = code === 100 || code === 103 || (res.status >= 300 && res.status < 400);
    throw new ImageHostError(refused ? (message ?? "No reason given").slice(0, 200) : null);
  }
  const thumb = parsed.image?.medium?.url ?? null;
  return { url, thumbUrl: thumb && usable(thumb) ? thumb : null };
}

/** Types that open in the browser. The rest are saved. */
const INLINE = /^(image\/(png|jpeg|gif|webp|bmp|avif|heic|heif)|video\/[\w.+-]+|audio\/[\w.+-]+)$/;
