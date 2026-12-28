// Kim: a real browser that calls Olive with a made-up camera, and shares a made-up screen.
import { createRequire } from "node:module";
import { existsSync, readFileSync, rmSync } from "node:fs";
const { chromium } = createRequire(process.argv[2] + "/")("playwright-core");
while (!existsSync("/tmp/say.json")) await new Promise((r) => setTimeout(r, 500));
const who = JSON.parse(readFileSync("/tmp/say.json"));
await fetch("http://localhost:8787/api/dms", { method: "POST", headers: { authorization: `Bearer ${who.kim}`, "content-type": "application/json" }, body: JSON.stringify({ userIds: [who.olive] }) });
const b = await chromium.launch({ channel: "chrome", args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required", "--disable-background-timer-throttling"] });
const p = await (await b.newContext({ permissions: ["microphone", "camera"], viewport: { width: 1200, height: 800 } })).newPage();
p.on("pageerror", (e) => console.log("page error", e.message));
await p.addInitScript(() => {
  navigator.mediaDevices.getDisplayMedia = async () => {
    const c = document.createElement("canvas"); c.width = 1138; c.height = 640; const x = c.getContext("2d"); let n = 0;
    setInterval(() => { n++; x.fillStyle = "#16324f"; x.fillRect(0, 0, 1138, 640); x.fillStyle = "#ffd34d"; x.font = "bold 90px sans-serif"; x.fillText("KIM'S SCREEN", 60, 140); x.font = "60px monospace"; x.fillText("frame " + n, 60, 560); x.strokeStyle = "#fff"; x.lineWidth = 8; x.strokeRect(4, 4, 1130, 632); x.fillStyle = "#25d366"; x.fillRect((n * 12) % 1138, 280, 120, 120); }, 66);
    return c.captureStream(15);
  };
});
await p.goto("http://localhost:8787/app/");
await p.getByLabel("Username").fill("kim");
await p.getByLabel("Password").fill("correct horse");
await p.getByRole("button", { name: "Log in" }).click();
await p.waitForSelector(".composer, .friend-tabs, .dm");
await p.getByRole("button", { name: "Direct messages" }).first().click();
await p.locator(".dm", { hasText: "Olive" }).first().click();
console.log("ready");
const on = (f) => existsSync("/tmp/" + f) && (rmSync("/tmp/" + f), true);
const press = (n) => p.getByRole("button", { name: n }).first().click({ timeout: 9000 }).then(() => console.log("pressed", n), (e) => console.log("couldn't press", n, e.message.split("\n")[0]));
for (;;) {
  await new Promise((r) => setTimeout(r, 300));
  if (on("ring")) { await press(/^(Start|Join) call$/); await press("Turn camera on"); await press("Share your screen"); }
  if (on("stopscreen")) await press("Stop sharing");
  if (on("stopcamera")) await press("Turn camera off");
}
