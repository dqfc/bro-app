// Checks that the key and password for signing updates work, and that they go
// with the public key in the app. If they didn't, no app would accept an update.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const { pubkey } = JSON.parse(readFileSync(join(root, "desktop/src-tauri/tauri.conf.json"), "utf8")).plugins.updater;

// Both files hold a comment, then two bytes, the key's ID and the rest.
const keyId = (file) => Buffer.from(Buffer.from(file, "base64").toString().split("\n")[1], "base64").subarray(2, 10).toString("hex");

const folder = mkdtempSync(join(tmpdir(), "bro-"));
try {
  const file = join(folder, "test.txt");
  writeFileSync(file, "test");
  execFileSync(process.execPath, [join(root, "node_modules/@tauri-apps/cli/tauri.js"), "signer", "sign", file], { stdio: ["ignore", "ignore", "inherit"] });
  if (keyId(readFileSync(`${file}.sig`, "utf8")) !== keyId(pubkey)) {
    throw new Error("TAURI_SIGNING_PRIVATE_KEY doesn't go with the public key in tauri.conf.json");
  }
  console.log("Updates can be signed");
} catch (error) {
  console.log(`::error::${error.status === undefined ? error.message : "TAURI_SIGNING_PRIVATE_KEY or its password doesn't work"}`);
  process.exitCode = 1;
} finally {
  rmSync(folder, { recursive: true });
}
