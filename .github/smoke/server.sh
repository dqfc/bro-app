# Starts the backend with a small made-up server in it.
set -e
npm ci --no-audit --no-fund --silent
npm run build -w web >/dev/null
printf 'OWNER_SETUP_CODE=smoke-test-code\nE2_ENDPOINT=http://127.0.0.1:8897\nE2_REGION=us-west-4\nE2_BUCKET=bro\nE2_ACCESS_KEY_ID=t\nE2_SECRET_ACCESS_KEY=t\n' > worker/.dev.vars
(nohup node .github/smoke/s3.mjs > "$RUNNER_TEMP/s3.log" 2>&1 &)
(cd worker && nohup npx wrangler dev --port 8787 > "$RUNNER_TEMP/worker.log" 2>&1 &)
for i in $(seq 60); do curl -sf http://localhost:8787/api/auth/status && break; sleep 1; done
node .github/smoke/seed.mjs > "$RUNNER_TEMP/token" 2> "$RUNNER_TEMP/seed.log" || { cat "$RUNNER_TEMP/seed.log"; exit 1; }
