// Writes the backend's secrets to a file for `wrangler deploy --secrets-file`,
// leaving out any that aren't set.
import { writeFileSync } from "node:fs";

const NAMES = {
  OWNER_SETUP_CODE: true,
  FREEIMAGE_API_KEY: false,
  GIFYU_API_KEY: false,
  E2_ENDPOINT: true,
  E2_REGION: true,
  E2_BUCKET: true,
  E2_ACCESS_KEY_ID: true,
  E2_SECRET_ACCESS_KEY: true,
  TURN_KEY_ID: true,
  TURN_KEY_API_TOKEN: true,
  SMTP_SERVER: true,
  SMTP_EMAIL: true,
  SMTP_PASSWORD: true,
  METERED_DOMAIN: false,
  METERED_API_KEY: false,
  VAPID_PUBLIC_KEY: false,
  VAPID_PRIVATE_KEY: false,
  FIREBASE_SERVICE_ACCOUNT_JSON: false,
};

const secrets = {};
for (const [name, expected] of Object.entries(NAMES)) {
  const value = process.env[name]?.trim();
  if (value) secrets[name] = value;
  else console.log(`${expected ? "::warning::" : ""}${name} isn't set`);
}
if (!secrets.OWNER_SETUP_CODE) {
  console.log("::error::OWNER_SETUP_CODE is needed to create the first account");
  process.exit(1);
}
writeFileSync(process.argv[2], JSON.stringify(secrets), { mode: 0o600 });
console.log(`${Object.keys(secrets).length} secrets ready`);
