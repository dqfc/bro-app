import { imageHostPut } from "../../worker/src/storage";
export default {
  async fetch(request: Request, env: any) {
    const log: string[] = [];
    console.error = (...a: unknown[]) => void log.push(a.join(" "));
    const size = Number(request.headers.get("content-length"));
    try {
      const r = await imageHostPut(env, "check.png", "image/png", request.body as any, size);
      const back = await fetch(r.url);
      return new Response(`ours: worked, thumb ${!!r.thumbUrl}, host ${new URL(r.url).host}, reads back ${back.status} ${back.headers.get("content-type")}, sent ${size}, got ${(await back.arrayBuffer()).byteLength}\n`);
    } catch (e: any) {
      return new Response(`ours: failed: ${e.message} refusal=${e.refusal}\n${log.join("\n")}\n`);
    }
  },
};
