import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createNetServer, type Server as NetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

// Each suite has servers of its own, so they can run at the same time.
const PORTS: Record<string, number> = { main: 8799, apps: 8779 };
let PORT = PORTS.main!;
let S3_PORT = PORT - 1;

let worker: ChildProcess;
let s3: Server;
let state: string;
let mail: NetServer;

/** Accepts mail over plain SMTP. Read it back from the storage server's /_mail. */
const inbox: string[] = [];
function fakeSmtp(): NetServer {
  return createNetServer((socket) => {
    let data = "";
    let inBody = false;
    let login = 0;
    socket.on("error", () => {});
    socket.write("220 test ESMTP\r\n");
    socket.on("data", (chunk) => {
      data += chunk.toString();
      for (;;) {
        if (inBody) {
          const end = data.indexOf("\r\n.\r\n");
          if (end < 0) return;
          inbox.push(data.slice(0, end));
          data = data.slice(end + 5);
          inBody = false;
          socket.write("250 OK\r\n");
          continue;
        }
        const end = data.indexOf("\r\n");
        if (end < 0) return;
        const line = data.slice(0, end);
        data = data.slice(end + 2);
        if (login === 1) socket.write("334 UGFzc3dvcmQ6\r\n"), login++;
        else if (login === 2) socket.write(atob(line) === "hunter2" ? "235 OK\r\n" : "535 No\r\n"), login++;
        else if (line.startsWith("EHLO")) socket.write("250-test\r\n250 AUTH LOGIN\r\n");
        else if (line === "AUTH LOGIN") socket.write("334 VXNlcm5hbWU6\r\n"), login++;
        else if (line === "DATA") socket.write("354 Go\r\n"), (inBody = true);
        else if (line === "QUIT") socket.end("221 Bye\r\n");
        else socket.write("250 OK\r\n");
      }
    });
  });
}

/** Takes an image the way imgfly.me does. */
const hosted = new Map<string, Buffer>();
function fakeImageHost(req: IncomingMessage, res: ServerResponse) {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", async () => {
    const headers = { "content-type": req.headers["content-type"]! };
    const form = await new Response(Buffer.concat(chunks), { headers }).formData();
    const refuse = (message: string) =>
      res.writeHead(400).end(JSON.stringify({ status_code: 400, error: { message, code: 100 } }));
    if (form.get("key") !== "image-key") return refuse("Invalid API key.");
    const path = `/hosted/${hosted.size}.png`;
    hosted.set(path, Buffer.from(await (form.get("source") as File).arrayBuffer()));
    res.end(JSON.stringify({ status_code: 200, image: { url: `http://127.0.0.1:${S3_PORT}${path}` } }));
  });
}

/** Just enough of S3 to store, range-read and delete objects. */
function fakeS3(): Server {
  const objects = new Map<string, Buffer>();
  return createServer((req, res) => {
    const { pathname: key, searchParams: query } = new URL(req.url!, "http://x");
    if (key === "/_mail") return void res.end(JSON.stringify(inbox));
    if (key === "/_keys") return void res.end(JSON.stringify([...objects.keys()]));
    if (key === "/a-page") {
      const page = '<head><meta property="og:title" content="A page"><meta property="og:description" content="About it"></head>';
      return void res.writeHead(200, { "content-type": "text/html" }).end(page);
    }
    if (key === "/a-picture") return void res.writeHead(200, { "content-type": "image/png" }).end("x");
    if (key === "/api/1/upload") return fakeImageHost(req, res);
    if (key.startsWith("/hosted/")) return void res.end(hosted.get(key));
    const signed = req.headers.authorization?.startsWith("AWS4-HMAC-SHA256") || query.has("X-Amz-Signature");
    if (!signed) return void res.writeHead(403).end();
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        objects.set(key, Buffer.concat(chunks));
        res.end();
      });
    } else if (req.method === "DELETE") {
      objects.delete(key);
      res.writeHead(204).end();
    } else {
      const data = objects.get(key);
      if (!data) return void res.writeHead(404).end();
      for (const name of ["content-type", "content-disposition"]) {
        const value = query.get(`response-${name}`);
        if (value) res.setHeader(name, value);
      }
      const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
      if (!range) return void res.writeHead(200, { "content-length": data.length }).end(data);
      const start = Number(range[1]);
      const end = range[2] ? Number(range[2]) : data.length - 1;
      const part = data.subarray(start, end + 1);
      res
        .writeHead(206, { "content-length": part.length, "content-range": `bytes ${start}-${end}/${data.length}` })
        .end(part);
    }
  });
}

export async function setup(project: TestProject) {
  PORT = PORTS[project.name]!;
  S3_PORT = PORT - 1;
  s3 = fakeS3();
  await new Promise<void>((ok) => s3.listen(S3_PORT, "127.0.0.1", ok));
  mail = fakeSmtp();
  await new Promise<void>((ok) => mail.listen(PORT - 2, "127.0.0.1", ok));
  state = mkdtempSync(join(tmpdir(), "bro-test-"));
  const vars = {
    OWNER_SETUP_CODE: "let-me-in",
    SMTP_SERVER: `127.0.0.1:${PORT - 2}`,
    SMTP_EMAIL: "bro@example.com",
    SMTP_PASSWORD: "hunter2",
    E2_ENDPOINT: `http://127.0.0.1:${S3_PORT}`,
    E2_REGION: "us-west-4",
    E2_BUCKET: "bro",
    E2_ACCESS_KEY_ID: "test",
    E2_SECRET_ACCESS_KEY: "test",
    IMGFLY_API_KEY: "image-key",
    KLIPY_API_KEY: "gif-key",
    IMAGE_HOST_ORIGIN: `http://127.0.0.1:${S3_PORT}`,
  };
  worker = spawn(
    "npx",
    ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--inspector-port", String(PORT - 3), "--assets", "test/assets", "--persist-to", state].concat(
      Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]),
    ),
    // Its own process group, so teardown stops wrangler and everything it started.
    { cwd: join(import.meta.dirname, ".."), detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" } },
  );
  let log = "";
  worker.stdout!.on("data", (d) => (log += d));
  worker.stderr!.on("data", (d) => (log += d));
  if (process.env.WORKER_LOG) worker.stdout!.pipe(process.stdout), worker.stderr!.pipe(process.stderr);
  for (let i = 0; i < 120; i++) {
    // No use waiting for one that has stopped.
    if (worker.exitCode !== null) break;
    const ok = await fetch(`http://127.0.0.1:${PORT}/api/auth/status`).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`The worker didn't start:\n${log}`);
}

export async function teardown() {
  if (worker?.pid) process.kill(-worker.pid, "SIGTERM");
  s3?.close();
  mail?.close();
  if (state) rmSync(state, { recursive: true, force: true });
}
