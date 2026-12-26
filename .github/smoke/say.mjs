import { readFileSync } from "node:fs";
const { token, channel } = JSON.parse(readFileSync("/tmp/say.json", "utf8"));
const r = await fetch(`http://localhost:8787/api/channels/${channel}/messages`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ content: process.argv[2] }) });
console.log(r.status);
