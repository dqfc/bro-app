// Tries each service with the saved secrets, so a wrong one shows up in the
// deploy instead of the first time someone sends a file. Leaves nothing behind.
import { readFileSync } from "node:fs";
import tls from "node:tls";
import { createSign } from "node:crypto";
import { AwsClient } from "aws4fetch";

const s = { ...JSON.parse(readFileSync(process.argv[2], "utf8")), GOOGLE_SERVICES_JSON: process.env.GOOGLE_SERVICES_JSON };

// A service that doesn't answer must not hold up the deploy. The image host is slow but working.
const LIMIT = 45_000;
const tooSlow = () => new Promise((_, no) => setTimeout(no, LIMIT, new Error("it didn't answer in 45 seconds")));

/** Runs `check` if every named secret is set. */
async function service(name, needs, check) {
  const missing = needs.filter((n) => !s[n]);
  if (missing.length === needs.length) return console.log(`${name}: not set up`);
  if (missing.length) return console.log(`::warning::${name} won't work: ${missing.join(" and ")} isn't set`);
  try {
    await Promise.race([check(), tooSlow()]);
    console.log(`${name}: working`);
  } catch (err) {
    console.log(`::warning::${name} won't work: ${String(err.message).replace(/\s+/g, " ").slice(0, 300)}`);
  }
}

await Promise.all([
  service("File storage", ["E2_ENDPOINT", "E2_REGION", "E2_BUCKET", "E2_ACCESS_KEY_ID", "E2_SECRET_ACCESS_KEY"], async () => {
    const aws = new AwsClient({ accessKeyId: s.E2_ACCESS_KEY_ID, secretAccessKey: s.E2_SECRET_ACCESS_KEY, region: s.E2_REGION, service: "s3", retries: 0 });
    const host = s.E2_ENDPOINT.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    // Send, read and delete a tiny file, the way the app does. A key that can only read passes a listing.
    const url = `https://${host}/${s.E2_BUCKET}/check/${crypto.randomUUID()}`;
    const body = "Bro app storage check";
    const step = async (method, options) => {
      const res = await aws.fetch(url, { method, ...options });
      const text = await res.text();
      if (!res.ok) throw new Error(`${method} got ${res.status} ${/<Message>([^<]*)/.exec(text)?.[1] ?? ""}`);
      return text;
    };
    await step("PUT", { body, headers: { "content-type": "audio/mpeg" } });
    try {
      if ((await step("GET")) !== body) throw new Error("the file came back different");
    } finally {
      await step("DELETE");
    }
  }),

  service("Images", ["IMGFLY_API_KEY"], async () => {
    const form = new FormData();
    form.set("key", s.IMGFLY_API_KEY);
    form.set("action", "upload");
    form.set("format", "json");
    form.set("expiration", "PT5M");
    form.set("source", new File([readFileSync("web/public/icon-192.png")], "check.png", { type: "image/png" }));
    const res = await fetch("https://imgfly.me/api/1/upload", { method: "POST", body: form, redirect: "manual" });
    const text = await res.text();
    if (!res.ok) throw new Error(`imgfly.me returned ${res.status} ${text.slice(0, 200)}`);
    const image = await fetch(JSON.parse(text).image.url);
    if (!image.ok) throw new Error(`the image came back as ${image.status}`);
  }),

  service("GIFs", ["KLIPY_API_KEY"], async () => {
    const res = await fetch(`https://api.klipy.com/api/v1/${encodeURIComponent(s.KLIPY_API_KEY)}/gifs/trending?per_page=8`);
    const reply = await res.json().catch(() => null);
    if (!reply?.result) throw new Error(`KLIPY returned ${res.status} ${reply?.errors?.message ?? ""}`);
    const file = reply.data.data.find((g) => g.file)?.file.md;
    if (!file?.webp?.url) throw new Error("KLIPY sent GIFs in a form the app doesn't expect");
  }),

  service("Android notifications", ["FIREBASE_SERVICE_ACCOUNT_JSON", "GOOGLE_SERVICES_JSON"], async () => {
    const read = (name) => {
      try {
        return JSON.parse(s[name]);
      } catch {
        throw new Error(`${name} isn't a whole JSON file`);
      }
    };
    const account = read("FIREBASE_SERVICE_ACCOUNT_JSON");
    const app = read("GOOGLE_SERVICES_JSON");
    if (!account.private_key || !account.client_email) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON isn't a service account's key");
    if (account.project_id !== app.project_info?.project_id) throw new Error("the two files are from different Firebase projects");
    if (!app.client?.some((c) => c.client_info?.android_client_info?.package_name === "app.bro.client")) {
      throw new Error("GOOGLE_SERVICES_JSON isn't for the app app.bro.client");
    }
    const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 600,
    };
    const unsigned = `${part({ typ: "JWT", alg: "RS256" })}.${part(claims)}`;
    const assertion = `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(account.private_key, "base64url")}`;
    const login = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    });
    if (!login.ok) throw new Error(`Google refused the service account: ${login.status}`);
    // Only a test, to a phone that doesn't exist. Google minding the phone means everything before it is right.
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${(await login.json()).access_token}`, "content-type": "application/json" },
      body: JSON.stringify({ validate_only: true, message: { token: "not-a-phone", data: { title: "Test" } } }),
    });
    const { error } = await res.json();
    if (res.status !== 400 || !/token/i.test(error?.message ?? "")) throw new Error(`Firebase returned ${res.status} ${error?.status ?? ""}`);
  }),

  service("Call relay", ["TURN_KEY_ID", "TURN_KEY_API_TOKEN"], async () => {
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${s.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.TURN_KEY_API_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ ttl: 60 }),
    });
    if (!res.ok) throw new Error(`Cloudflare returned ${res.status}`);
  }),

  service("Email", ["SMTP_SERVER", "SMTP_EMAIL", "SMTP_PASSWORD"], async () => {
    const [host, port] = s.SMTP_SERVER.replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "").split(":");
    if (port && port !== "465") return console.log("Email: only port 465 is checked here");
    await new Promise((ok, no) => {
      const socket = tls.connect({ host, port: 465, servername: host });
      socket.setTimeout(15_000, () => socket.destroy(new Error(`${host} didn't answer`)));
      const say = [
        "EHLO bro-app",
        "AUTH LOGIN",
        Buffer.from(s.SMTP_EMAIL).toString("base64"),
        Buffer.from(s.SMTP_PASSWORD).toString("base64"),
      ];
      let buffer = "";
      socket.on("error", no).on("data", (d) => {
        buffer += d;
        if (!/^\d{3} .*\r\n$/m.test(buffer)) return;
        const reply = buffer.trim().split("\r\n").at(-1);
        buffer = "";
        if (/^[45]/.test(reply)) no(new Error(reply)), socket.destroy();
        else if (say.length) socket.write(`${say.shift()}\r\n`);
        else socket.end("QUIT\r\n"), ok();
      });
    });
  }),
]);

// Drops any connection that is still waiting.
process.exit(0);
