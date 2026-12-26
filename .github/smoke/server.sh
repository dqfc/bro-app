# Starts the backend with a small made-up server in it.
set -e
npm ci --no-audit --no-fund --silent
npm run build -w web >/dev/null
echo 'OWNER_SETUP_CODE=smoke-test-code' > worker/.dev.vars
(cd worker && nohup npx wrangler dev --port 8787 > "$RUNNER_TEMP/worker.log" 2>&1 &)
for i in $(seq 60); do curl -sf http://localhost:8787/api/auth/status && break; sleep 1; done
node .github/smoke/seed.mjs > "$RUNNER_TEMP/token"
