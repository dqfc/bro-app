import { describe, expect, it } from "vitest";
import { linksIn, preview, readPage } from "../src/previews";

const reply = (body: string, type: string, status = 200) => new Response(body, { status, headers: { "content-type": type } });
/** Pretends to be the web, and remembers what was asked for. */
function web(pages: Record<string, () => Response>) {
  const asked: string[] = [];
  const get = async (url: string) => {
    asked.push(url);
    return pages[url]?.() ?? reply("", "text/plain", 404);
  };
  return { asked, get };
}

describe("link previews", () => {
  it("finds the links worth looking at", () => {
    expect(linksIn("see https://a.example/x, (https://a.example/y_(z)) and [this](https://b.example/). https://a.example/x")).toEqual([
      "https://a.example/x",
      "https://a.example/y_(z)",
      "https://b.example/",
    ]);
    expect(linksIn("`https://a.example` ||https://b.example|| ```\nhttps://c.example\n``` ftp://d.example")).toEqual([]);
    expect(linksIn("https://a.example/1 https://a.example/2 https://a.example/3 https://a.example/4")).toHaveLength(3);
  });

  it("makes a card from a page's metadata", () => {
    const html = `<head><meta charset="utf-8"><title>ignored</title>
      <meta property="og:site_name" content="GitHub" /><meta content='GitHub - someone/some-repo' property='og:title'>
      <meta property="og:description" content="Fish &amp; chips &#8212; it&#x27;s &quot;good&quot;
        for you > most"><meta name="theme-color" content="#1e2327">
      <meta property="og:image" content="/card.png?a=1&amp;b=2"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="600">`;
    expect(readPage(html, "https://github.com/someone/some-repo")).toEqual({
      url: "https://github.com/someone/some-repo",
      site: "GitHub",
      title: "GitHub - someone/some-repo",
      description: `Fish & chips — it's "good" for you > most`,
      color: "#1e2327",
      imageUrl: "https://github.com/card.png?a=1&b=2",
      imageWidth: 1200,
      imageHeight: 600,
    });
  });

  it("makes do with less, and leaves out what isn't safe", () => {
    expect(readPage(`<title>A page</title><meta name=description content="About it"><meta property="og:image" content="javascript:alert(1)">`, "https://www.a.example/")).toEqual({
      url: "https://www.a.example/",
      site: "a.example",
      title: "A page",
      description: "About it",
    });
    expect(readPage("<title>Only a title</title>", "https://a.example/")).toBeNull();
    const long = readPage(`<meta property="og:title" content="t"><meta property="og:description" content="${"word ".repeat(200)}">`, "https://a.example/")!;
    expect(long.description!.length).toBeLessThanOrEqual(350);
    expect(long.description).toMatch(/word…$/);
  });

  it("tells pictures from pages", async () => {
    const { get } = web({
      "https://a.example/photo?id=1": () => reply("x", "image/jpeg"),
      "https://a.example/cat.png": () => reply("x", "image/png"),
      "https://a.example/file.pdf": () => reply("x", "application/pdf"),
      "https://a.example/gone": () => reply("<meta property='og:title' content='Not found'>", "text/html", 404),
    });
    expect(await preview("https://a.example/photo?id=1", get)).toEqual({ url: "https://a.example/photo?id=1", imageUrl: "https://a.example/photo?id=1" });
    // The apps already show these.
    expect(await preview("https://a.example/cat.png", get)).toBeNull();
    expect(await preview("https://a.example/file.pdf", get)).toBeNull();
    expect(await preview("https://a.example/gone", get)).toBeNull();
  });

  it("only looks at public addresses", async () => {
    const { get, asked } = web({});
    for (const link of ["http://localhost/", "http://127.0.0.1/", "http://[::1]/", "http://0x7f.1/", "https://router.local/", "https://a.example:8443/", "https://me:pw@a.example/"]) {
      expect(await preview(link, get)).toBeNull();
    }
    expect(asked).toEqual([]);
  });

  it("asks YouTube and X the way they like", async () => {
    const link = "https://youtu.be/abc";
    const video = { title: "A song", author_name: "A band", thumbnail_url: "https://i.ytimg.com/vi/abc/hqdefault.jpg", thumbnail_width: 480, thumbnail_height: 360 };
    const youtube = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(link)}`;
    const large = "https://i.ytimg.com/vi/abc/maxresdefault.jpg";
    const card = { url: link, site: "YouTube", title: "A song", description: "A band", color: "#ff0000" };
    const answer = () => reply(JSON.stringify(video), "application/json");
    expect(await preview(link, web({ [youtube]: answer, [large]: () => reply("", "image/jpeg") }).get)).toEqual({ ...card, imageUrl: large, imageWidth: 1280, imageHeight: 720 });
    expect(await preview(link, web({ [youtube]: answer }).get)).toEqual({ ...card, imageUrl: video.thumbnail_url, imageWidth: 480, imageHeight: 360 });

    const post = "https://x.com/jack/status/20";
    const html = `<blockquote><p lang="en">just setting up<br>my twttr &amp; <a href="#">more</a></p>&mdash; jack</blockquote>`;
    const x = web({
      [`https://publish.twitter.com/oembed?omit_script=1&url=${encodeURIComponent(post)}`]: () =>
        reply(JSON.stringify({ author_name: "jack", author_url: "https://twitter.com/jack", html }), "application/json"),
    });
    expect(await preview(post, x.get)).toEqual({ url: post, site: "X", title: "jack (@jack)", description: "just setting up my twttr & more" });
  });
});
