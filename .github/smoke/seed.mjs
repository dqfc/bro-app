const call = async (m, p, b, t) => {
  const r = await fetch(`http://localhost:8787/api/${p}`, { method: m, headers: { ...(b ? { "content-type": "application/json" } : {}), ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined });
  const d = await r.json(); if (!r.ok) throw new Error(p + JSON.stringify(d)); return d;
};
const password = "correct horse";
const o = (await call("POST", "auth/setup", { code: "smoke-test-code", username: "olive", displayName: "Olive", password })).token;
let [s] = await call("GET", "servers", 0, o);
const { code } = await call("POST", `servers/${s.id}/invites`, {}, o);
const p = (await call("POST", "auth/register", { invite: code, username: "priya", displayName: "Priya", password })).token;
await call("POST", `servers/${s.id}/channels`, { name: "Kitchen", type: "voice" }, o);
s = await call("GET", `servers/${s.id}`, 0, o);
const id = s.channels.find((c) => c.type === "text").id;
for (let i = 1; i <= 70; i++) await call("POST", `channels/${id}/messages`, { content: `Message number ${i}` }, i % 3 ? p : o).catch(async () => new Promise((r) => setTimeout(r, 1500)));
const m = await call("POST", `channels/${id}/messages`, { content: "# Packing list\n- **Sleeping bags**\n- ||the *good* coffee||\n> bring `cards`, @olive\nhttps://example.com" }, p);
await call("PUT", `channels/${id}/messages/${m.id}/reactions/${encodeURIComponent("🔥")}`, {}, o);
await call("POST", `channels/${id}/messages`, { content: "Found them", replyTo: m.id }, p);
await call("POST", "friends", { username: "olive" }, p);
console.log(o);
