// The desktop apps ship only the app itself, at the root, without
// the landing page and docs.
import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";

const web = join(import.meta.dirname, "../web");
const from = join(web, "dist");
const to = join(web, "dist-native");

rmSync(to, { recursive: true, force: true });
cpSync(join(from, "assets"), join(to, "assets"), { recursive: true });
cpSync(join(from, "app/index.html"), join(to, "index.html"));
cpSync(join(from, "icon.svg"), join(to, "icon.svg"));
cpSync(join(web, "../desktop/launcher.html"), join(to, "launcher.html"));
