// Stands in for the iPhone's broadcast extension, which simulators can't run.
import { connect } from "node:net";
const w = 640, h = 1386, head = Buffer.alloc(16);
[0x42524f31, w, h, 1].forEach((n, i) => head.writeUInt32BE(n, i * 4));
let step = 0;
const attempt = () => {
  const c = connect(47613, "127.0.0.1");
  let timer;
  c.on("connect", () => { console.log("sharing"); timer = setInterval(() => {
    const f = Buffer.alloc((w * h * 3) / 2, 90); step++;
    for (let y = 0; y < h; y++) f.fill((y + step * 20) % 256, y * w, y * w + w);
    c.write(Buffer.concat([head, f]));
  }, 200); });
  c.on("error", () => {}); c.on("close", () => { if (timer) { clearInterval(timer); console.log("stopped"); return; } setTimeout(attempt, 1000); });
};
attempt();
