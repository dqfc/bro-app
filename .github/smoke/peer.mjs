// Kim, who calls Olive and hangs up when the test asks through files in /tmp.
import { existsSync, readFileSync, rmSync } from "node:fs";
while (!existsSync("/tmp/say.json")) await new Promise((r) => setTimeout(r, 500));
const who = JSON.parse(readFileSync("/tmp/say.json"));
const log = (...x) => console.log(new Date().toISOString().slice(11, 23), ...x);
const dm = await (await fetch("http://localhost:8787/api/dms", { method: "POST", headers: { authorization: `Bearer ${who.kim}`, "content-type": "application/json" }, body: JSON.stringify({ userIds: [who.olive] }) })).json();
const ws = new WebSocket("ws://localhost:8787/api/ws");
const send = (x) => ws.send(JSON.stringify(x));
ws.onopen = () => send({ op: "identify", token: who.kim, active: true });
ws.onclose = () => log("closed");
ws.onmessage = (e) => {
  if (e.data === "pong") return;
  const { t, d } = JSON.parse(e.data);
  if (["voice_state", "voice_leave"].includes(t)) log(t, d.userId === who.olive ? "OLIVE" : "kim", JSON.stringify(d));
  if (t === "call_ring") log("RINGS KIM");
  if (t === "message_update" || t === "message_create") log(t, d.content);
  if (t === "signal") log("signal", Object.keys(d.data).join());
};
setInterval(() => ws.send("ping"), 20000);
setInterval(() => {
  if (existsSync("/tmp/ring")) { rmSync("/tmp/ring"); log("calling"); send({ op: "voice_join", channelId: dm.id, muted: false, deafened: false }); }
  if (existsSync("/tmp/hang")) { rmSync("/tmp/hang"); log("hanging up"); send({ op: "voice_leave" }); }
}, 200);
