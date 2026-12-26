import { IMAGE_HOST_TYPES, MAX_UPLOAD_BYTES } from "../../shared/protocol";
import type { Env } from "./env";
import { HttpError, json, secureUrl } from "./util";
import { e2Get, e2Put, fileHeaders, hasE2, imageHostPut } from "./storage";

export { Hub } from "./hub";

// Clients authenticate with a bearer token, never cookies, so any origin may
// call the API. The desktop and mobile apps run on their own origins.
const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, range",
  "access-control-expose-headers": "content-length, content-range, content-disposition",
  "access-control-max-age": "86400",
};

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const secure = secureUrl(request.url);
    if (secure) return Response.redirect(secure, 308);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    let res: Response;
    try {
      res = await route(request, url, env);
    } catch (err) {
      if (err instanceof HttpError) {
        res = json({ error: err.message, code: err.code }, err.status);
      } else {
        console.error(err);
        res = json({ error: "Something went wrong on the server" }, 500);
      }
    }
    if (res.status === 101) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
    return out;
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, url: URL, env: Env): Promise<Response> {
  // One hub holds everything. It's far more than five people need, and it
  // keeps every message, call and presence change in order.
  const hub = env.HUB.get(env.HUB.idFromName("main"));
  if (url.pathname === "/api/upload" && request.method === "POST") return upload(request, url, env, hub);
  const file = /^\/api\/files\/([\w-]+)(?:\/|$)/.exec(url.pathname);
  if (file && (request.method === "GET" || request.method === "HEAD")) return download(request, url, env, hub, file[1]!);
  return hub.fetch(request);
}

type HubStub = ReturnType<Env["HUB"]["get"]>;

const positiveInt = (v: string | null) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 100_000 ? n : null;
};

async function upload(request: Request, url: URL, env: Env, hub: HubStub): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^(Bearer|Bot) /, "");
  const size = Number(request.headers.get("content-length"));
  if (!request.body || !Number.isInteger(size) || size <= 0) throw new HttpError(400, "That file is empty");
  if (size > MAX_UPLOAD_BYTES) throw new HttpError(413, "Files can be up to 50 MB");

  const name = (url.searchParams.get("name") ?? "file").replace(/[/\\\u0000-\u001f]/g, "_").slice(0, 200) || "file";
  const rawType = (url.searchParams.get("type") ?? "").toLowerCase();
  const type = /^[a-z]+\/[\w.+-]+$/.test(rawType) ? rawType : "application/octet-stream";
  const forImageHost =
    !!env.IMGFLY_API_KEY && IMAGE_HOST_TYPES.includes(type) && url.searchParams.get("store") !== "e2";
  if (!forImageHost && !hasE2(env)) throw new HttpError(503, "File storage isn't set up yet");

  const begun = await hub.beginUpload(token, {
    name,
    type,
    size,
    width: positiveInt(url.searchParams.get("w")),
    height: positiveInt(url.searchParams.get("h")),
    // The image host is slow, so images are sent from e2 and moved once they've been used.
    store: hasE2(env) ? "e2" : "image_host",
    moveToHost: forImageHost,
  });
  if ("error" in begun) throw new HttpError(begun.status, begun.error);

  try {
    if (!begun.key) {
      const hosted = await imageHostPut(env, name, type, request.body, size);
      return json(await hub.finishUpload(begun.id, hosted.url, hosted.thumbUrl));
    }
    await e2Put(env, begun.key, request.body, size, type);
    return json(await hub.finishUpload(begun.id, null, null));
  } catch (err) {
    await hub.abortUpload(begun.id);
    throw err;
  }
}

async function download(request: Request, url: URL, env: Env, hub: HubStub, id: string): Promise<Response> {
  const file = await hub.authorizeFile(id, url.searchParams.get("t") ?? "");
  if (!file) throw new HttpError(404, "That file doesn't exist, or you can't open it");
  if (file.movedTo) {
    return new Response(null, { status: 302, headers: { location: file.movedTo, "cache-control": "private, max-age=86400" } });
  }
  const headers = fileHeaders(file.type, file.name, url.searchParams.has("download"));
  if (request.method === "HEAD") {
    headers.set("content-length", String(file.size));
    return new Response(null, { headers });
  }
  const upstream = await e2Get(env, file.key, request.headers.get("range"));
  if (!upstream.ok) {
    await upstream.body?.cancel();
    if (upstream.status === 416) return new Response(null, { status: 416, headers });
    console.error("e2 download failed", upstream.status);
    throw new HttpError(502, "Couldn't load that file from storage");
  }
  for (const h of ["content-length", "content-range", "etag"]) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
