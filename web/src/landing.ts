import "./site";

const REPO = "dqfc/bro-app";
interface Release {
  tag_name: string;
  assets: { name: string; browser_download_url: string; size: number }[];
}

const ua = navigator.userAgent;
const os = /Android/.test(ua)
  ? "android"
  : /iPhone|iPad/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1)
    ? "ios"
    : /Windows/.test(ua)
      ? "windows"
      : /Mac/.test(ua)
        ? "mac"
        : /Linux|X11/.test(ua)
          ? "linux"
          : "";

const NAMES: Record<string, string> = { windows: "Windows", mac: "macOS", linux: "Linux", android: "Android" };
const list = document.querySelector("#download ul")!;
const mine = list.querySelector(`[data-os="${os}"]`);
if (mine) {
  mine.classList.add("mine");
  list.prepend(mine);
}
const suggested = document.querySelector<HTMLAnchorElement>("#suggested")!;
if (NAMES[os]) suggested.textContent = `Download for ${NAMES[os]}`;

const links = document.querySelectorAll<HTMLAnchorElement>("a[data-file]");

async function fillLinks() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`);
  if (res.status === 404) {
    // Nothing published yet.
    document.querySelector("#release-note")!.textContent =
      "The installable apps are still being built. Until they're ready, Bro app works fully in your browser.";
    for (const a of links) a.remove();
    return;
  }
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
  const release = (await res.json()) as Release;
  for (const a of links) {
    const asset = release.assets.find((x) => x.name === a.dataset.file);
    if (!asset) {
      a.remove();
      continue;
    }
    a.href = asset.browser_download_url;
    a.append(Object.assign(document.createElement("small"), { textContent: `${Math.ceil(asset.size / 1e6)} MB` }));
  }
  const first = mine?.querySelector<HTMLAnchorElement>("a[data-file]");
  if (first && NAMES[os]) suggested.href = first.href;
}

fillLinks().catch(() => {
  // GitHub limits how often it answers, but these addresses always work.
  for (const a of links) a.href = `https://github.com/${REPO}/releases/latest/download/${a.dataset.file}`;
});
