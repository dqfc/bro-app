import "@fontsource-variable/figtree";
import "@fontsource-variable/bricolage-grotesque";
import "./site.css";

// Fill in this server's own address, and give each example a copy button.
for (const pre of document.querySelectorAll<HTMLPreElement>(".prose pre")) {
  const code = pre.querySelector("code")!;
  code.textContent = code.textContent!.replaceAll("wss://YOUR-BRO-APP", `wss://${location.host}`).replaceAll("https://YOUR-BRO-APP", location.origin);
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Copy";
  button.onclick = () =>
    navigator.clipboard.writeText(code.textContent!).then(
      () => {
        button.textContent = "Copied";
        setTimeout(() => (button.textContent = "Copy"), 1500);
      },
      () => (button.textContent = "Couldn't copy"),
    );
  const wrap = document.createElement("div");
  wrap.className = "example";
  pre.replaceWith(wrap);
  wrap.append(pre, button);
}
