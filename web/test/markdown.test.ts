import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

let html: (s: string) => string;
let plain: (s: string) => string;

beforeAll(async () => {
  // The module looks at the browser when it loads.
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal("location", { origin: "https://bro.test", hash: "" });
  const m = await import("../src/markdown");
  html = (s) => renderToStaticMarkup(createElement(m.Markdown, { text: s }));
  plain = m.plain;
});

describe("markdown", () => {
  it("formats text", () => {
    expect(html("**b** *i* ~~s~~ `c`")).toMatch(/<strong>b<\/strong>.*<em>i<\/em>.*<(s|del)>s<\/(s|del)>.*<code>c<\/code>/);
    expect(html("snake_case_name")).not.toContain("<em>");
    expect(html("`**raw**`")).toContain("<code>**raw**</code>");
  });
  it("understands small text, emoji from Discord and formatted links", () => {
    expect(html("-# one\n-# two\nthree")).toMatch(/<p class="small">one\ntwo<\/p><p>three<\/p>/);
    expect(html("[**12** likes](https://a.example/)")).toMatch(/<a href="https:\/\/a.example\/"[^>]*><strong>12<\/strong> likes<\/a>/);
    expect(html("[see https://b.example/ @olive](https://a.example/)").match(/<a /g)).toHaveLength(1);
    expect(html("<:lk:1486030091124342885> 5")).toContain('src="https://cdn.discordapp.com/emojis/1486030091124342885.webp?size=48"');
    expect(html("<:x:1\" onerror=\"a>")).not.toContain("<img");
    expect(html("U\\.S\\. \\@olive")).toContain("U.S. @olive");
    expect(plain("-# <:lk:1486030091124342885> small")).toBe("small");
  });
  it("never lets HTML or script links through", () => {
    expect(html("<img src=x onerror=alert(1)>")).not.toContain("<img");
    expect(html("[x](javascript:alert(1))")).not.toContain("href");
    expect(html("[x](data:text/html,hi)")).not.toContain("href");
  });
  it("shows links to its own files as their names", () => {
    const own = html("see https://bro.test/api/files/a-1/my%20song.mp3?t=x");
    expect(own).toContain('class="mention"');
    expect(own).toContain(">my song.mp3</a>");
    expect(html("https://other.test/api/files/a-1/x.mp3")).toContain(">https://other.test/api/files/a-1/x.mp3</a>");
  });
  it("links addresses without trailing punctuation", () => {
    expect(html("see https://example.com/a.")).toContain('href="https://example.com/a"');
  });
  it("makes lists, quotes and code blocks", () => {
    expect(html("- a\n- b")).toMatch(/<ul>.*a.*b.*<\/ul>/);
    expect(html("> hi")).toContain("<blockquote>");
    expect(html("```js\n1 < 2\n```")).toContain("1 &lt; 2");
  });
  it("stays fast on hostile input", () => {
    const start = performance.now();
    for (const s of ["*", "_", "`", "||", "[", "👍", "> "]) html(s.repeat(2000));
    expect(performance.now() - start).toBeLessThan(1500);
  });
  it("hides spoilers in previews", () => {
    expect(plain("the ||butler|| did it")).not.toContain("butler");
  });
});

describe("invites", () => {
  it("finds links to this server only", async () => {
    const { invitesIn } = await import("../src/invites");
    const link = "https://bro.test/app/#/invite/";
    expect(invitesIn(`Join ${link}ab-C_1! or [here](${link}two), ${link}two`)).toEqual(["ab-C_1", "two"]);
    expect(invitesIn(`\`${link}code\` ||${link}secret|| https://else.test/app/#/invite/x`)).toEqual([]);
  });
});
