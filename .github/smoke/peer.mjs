// Someone else in the call: a real browser with a made-up microphone and camera.
import { createRequire } from "node:module";
const { chromium } = createRequire(process.argv[2] + "/")("playwright-core");
const b = await chromium.launch({ channel: "chrome", args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
const p = await (await b.newContext({ permissions: ["microphone", "camera"], viewport: { width: 1200, height: 800 } })).newPage();
p.on("pageerror", (e) => console.log("page error", e.message));
await p.addInitScript(() => { window.pcs = []; const R = RTCPeerConnection; window.RTCPeerConnection = class extends R { constructor(...a) { super(...a); window.pcs.push(this); } }; });
await p.goto("http://localhost:8787/app/");
await p.getByLabel("Username").fill("priya");
await p.getByLabel("Password").fill("correct horse");
await p.getByRole("button", { name: "Log in" }).click();
await p.getByRole("button", { name: "Bro app" }).first().click();
await p.getByRole("button", { name: /Kitchen/ }).first().click();
await p.getByRole("button", { name: /camera on/i }).first().click({ timeout: 15000 }).catch((e) => console.log("camera", e.message.split("\n")[0]));
console.log("peer joined");
for (let i = 0; i < 200; i++) {
  await new Promise((r) => setTimeout(r, 3000));
  const s = await p.evaluate(async () => Promise.all(window.pcs.filter((c) => c.connectionState !== "closed").map(async (c) => {
    const o = { state: c.connectionState };
    for (const r of (await c.getStats()).values()) {
      if (r.type === "inbound-rtp") o["got_" + r.kind] = r.packetsReceived;
      if (r.type === "outbound-rtp") o["sent_" + r.kind] = r.packetsSent;
      if (r.type === "remote-inbound-rtp") o["app_lost_" + r.kind] = r.packetsLost;
    }
    return o;
  })));
  if (s.length) console.log("call", JSON.stringify(s));
}
