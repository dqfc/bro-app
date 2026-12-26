import { freeimagePut } from "../../worker/src/storage";
export default {
  async fetch(request: Request, env: any) {
    const log: string[] = [];
    console.error = (...a: unknown[]) => void log.push(a.join(" "));
    const size = Number(request.headers.get("content-length"));
    const [a, b] = request.body!.tee();
    const ours = await freeimagePut(env, "check.png", "image/png", a as any, size).then((r) => "worked " + r.url, (e) => "failed: " + e.message);
    const form = new FormData();
    form.set("key", env.FREEIMAGE_API_KEY.trim()); form.set("action", "upload"); form.set("format", "json");
    form.set("source", new File([await new Response(b).arrayBuffer()], "check.png", { type: "image/png" }));
    const res = await fetch("https://freeimage.host/api/1/upload", { method: "POST", body: form, headers: { "user-agent": "BroApp/1.0" } });
    return new Response(`ours: ${ours}\n${log.join("\n")}\nplain form: ${res.status} ${(await res.text()).slice(0, 300)}\n`);
  },
};
