import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const PORT = 8799;
const S3_PORT = 8798;

let worker: ChildProcess;
let s3: Server;
let state: string;

/** Just enough of S3 to store, range-read and delete objects. */
function fakeS3(): Server {
  const objects = new Map<string, Buffer>();
  return createServer((req, res) => {
    const key = req.url!;
    if (key === "/_keys") return void res.end(JSON.stringify([...objects.keys()]));
    if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256")) return void res.writeHead(403).end();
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

export async function setup() {
  s3 = fakeS3();
  await new Promise<void>((ok) => s3.listen(S3_PORT, "127.0.0.1", ok));
  state = mkdtempSync(join(tmpdir(), "bro-test-"));
  const vars = {
    OWNER_SETUP_CODE: "let-me-in",
    E2_ENDPOINT: `http://127.0.0.1:${S3_PORT}`,
    E2_REGION: "us-west-4",
    E2_BUCKET: "bro",
    E2_ACCESS_KEY_ID: "test",
    E2_SECRET_ACCESS_KEY: "test",
  };
  worker = spawn(
    "npx",
    ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--assets", "test/assets", "--persist-to", state].concat(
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
    const ok = await fetch(`http://127.0.0.1:${PORT}/api/auth/status`).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`The worker didn't start:\n${log}`);
}

export async function teardown() {
  if (worker?.pid) process.kill(-worker.pid, "SIGTERM");
  s3?.close();
  if (state) rmSync(state, { recursive: true, force: true });
}
