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
  it("never lets HTML or script links through", () => {
    expect(html("<img src=x onerror=alert(1)>")).not.toContain("<img");
    expect(html("[x](javascript:alert(1))")).not.toContain("href");
    expect(html("[x](data:text/html,hi)")).not.toContain("href");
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
