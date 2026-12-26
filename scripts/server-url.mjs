// Prints the address the backend is deployed at, so the installed apps know
// where to connect. Set the repository variable BRO_URL to use your own domain.
const { BRO_URL, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID } = process.env;
const strict = process.argv.includes("--strict");

function giveUp(why) {
  console.error(`${why}\nThe apps will ask for the server address when they're first opened.`);
  process.exit(strict ? 1 : 0);
}

if (BRO_URL?.trim()) {
  console.log(new URL(BRO_URL.trim()).origin);
  process.exit();
}
if (!CLOUDFLARE_API_TOKEN || !CLOUDFLARE_ACCOUNT_ID) giveUp("No Cloudflare secrets are set.");

const res = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID.trim()}/workers/subdomain`,
  { headers: { authorization: `Bearer ${CLOUDFLARE_API_TOKEN.trim()}` } },
);
const body = await res.json().catch(() => null);
const subdomain = body?.result?.subdomain;
if (!subdomain) {
  const reason = body?.errors?.map((e) => e.message).join("; ") || `status ${res.status}`;
  giveUp(
    `Cloudflare didn't return a workers.dev address (${reason}).\n` +
      "Open Workers & Pages in the Cloudflare dashboard once to choose one, and check both Cloudflare secrets.",
  );
}
console.log(`https://bro-app.${subdomain}.workers.dev`);
