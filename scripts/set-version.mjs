// Sets the version the apps report, from a tag such as v1.2.3.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const version = (process.argv[2] ?? "").replace(/^v/, "");
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`"${process.argv[2]}" isn't a version such as v1.2.3`);
  process.exit(1);
}
const file = join(import.meta.dirname, "../desktop/package.json");
writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version }, null, 2)}\n`);
console.log(version);
