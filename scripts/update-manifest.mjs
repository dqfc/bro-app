// Writes the file the desktop apps read to find a new version.
// Usage: update-manifest.mjs v1.2.3 FOLDER
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [tag, folder] = process.argv.slice(2);
const files = {
  "windows-x86_64": "BroApp-Windows.exe",
  "darwin-aarch64": "BroApp-macOS.app.tar.gz",
  "darwin-x86_64": "BroApp-macOS.app.tar.gz",
  "linux-x86_64": "BroApp-Linux.AppImage",
};
const platforms = {};
for (const [platform, name] of Object.entries(files)) {
  readFileSync(join(folder, name)); // Stops here if it's missing.
  platforms[platform] = {
    signature: readFileSync(join(folder, `${name}.sig`), "utf8").trim(),
    url: `https://github.com/dqfc/bro-app/releases/download/${tag}/${name}`,
  };
}
console.log(JSON.stringify({ version: tag.replace(/^v/, ""), pub_date: new Date().toISOString(), platforms }, null, 2));
