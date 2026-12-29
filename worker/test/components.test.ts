import { describe, expect, it } from "vitest";
import { bareText, cardText, componentsOn, partsCard, readComponents } from "../src/components";
import { preview } from "../src/previews";

const layout = {
  type: 17,
  accent_color: 459779,
  components: [
    {
      type: 9,
      components: [{ type: 10, content: "**Sam <:vr:1486017088244941013>**\n-# [@sam](https://x.com/sam)\nHi @olive, see you \\- soon" }],
      accessory: { type: 11, media: { url: "https://pics.example/sam.jpg" }, description: "Sam's picture" },
    },
    { type: 12, items: [{ media: { url: "https://v.example/vid/1280x720/a.mp4?tag=1" } }, { media: { url: "https://pics.example/b.jpg" }, spoiler: true }, { media: { url: "javascript:alert(1)" } }] },
    { type: 14, divider: true, spacing: 1 },
    { type: 9, components: [{ type: 10, content: "Bio" }], accessory: { type: 2, style: 5, url: "https://x.com/follow", label: "Follow" } },
    { type: 1, components: [{ type: 2, style: 5, url: "https://x.com/a", label: "Open" }, { type: 2, style: 1, custom_id: "x", label: "Needs a bot" }] },
    { type: 99, content: "Something new" },
  ],
};
const page = (component: unknown) => `<head><script id="discord:component-embed" type="application/json">${JSON.stringify({ component })}</script></head>`;
const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });

describe("layouts in previews", () => {
  it("turns components into parts", () => {
    expect(readComponents(layout)).toEqual({
      color: "#070403",
      parts: [
        { type: "text", text: "**Sam <:vr:1486017088244941013>**\n-# [\\@sam](https://x.com/sam)\nHi \\@olive, see you \\- soon", thumbUrl: "https://pics.example/sam.jpg", thumbLabel: "Sam's picture" },
        { type: "media", items: [{ url: "https://v.example/vid/1280x720/a.mp4?tag=1", video: true, width: 1280, height: 720 }, { url: "https://pics.example/b.jpg", spoiler: true }] },
        { type: "divider", line: true },
        { type: "text", text: "Bio", button: { label: "Follow", url: "https://x.com/follow" } },
        { type: "buttons", buttons: [{ label: "Open", url: "https://x.com/a" }] },
      ],
    });
    expect(readComponents({ type: 17, components: [{ type: 14 }] })).toBeNull();
    expect(readComponents("nothing")).toBeNull();
    expect(componentsOn(`<script id="discord:component-embed">{broken</script>`)).toBeNull();
  });

  it("keeps a plain version for apps that don't know about parts", () => {
    expect(partsCard("https://x.com/sam/status/1", "X", readComponents(layout)!)).toMatchObject({
      url: "https://x.com/sam/status/1", site: "X", title: "Sam", description: "@sam\nHi @olive, see you - soon\nBio", color: "#070403", videoUrl: "https://v.example/vid/1280x720/a.mp4?tag=1", videoWidth: 1280, videoHeight: 720,
    });
    expect(bareText("### A\\. title\n-# [**3** people](https://a.example/)")).toBe("A. title\n3 people");
    expect(cardText("at <t:0:R> `@code` https://a.example/@b @c")).toBe("at Jan 1, 1970, 12:00 AM UTC `@code` https://a.example/@b \\@c");
  });

  it("gets cards for links to X", async () => {
    const asked: string[] = [];
    const get = async (url: string, init?: RequestInit) => {
      asked.push(url);
      if (url === "https://x.com.coolsite.cv/sam/status/1/es") {
        expect(new Headers(init?.headers).get("user-agent")).toMatch(/^BroAppBot.*Discordbot/);
        return html(page(layout));
      }
      if (url === "https://x.com.coolsite.cv/sam/status/2/photo/1") {
        const res = new Response("x", { headers: { "content-type": "image/jpeg" } });
        Object.defineProperty(res, "url", { value: "https://pics.example/b.jpg" });
        return res;
      }
      if (url === "https://x.com.coolsite.cv/sam/status/3") return html(page({ type: 17, components: [{ type: 10, content: "**Oops!**\n-# Couldn't load this embed." }] }));
      if (url.startsWith("https://publish.twitter.com/oembed")) {
        return Response.json({ author_name: "Sam", author_url: "https://twitter.com/sam", html: "<p>Hello</p>" });
      }
      return new Response("", { status: 404 });
    };
    expect(await preview("https://x.com/sam/status/1/es?s=20&t=abc", get)).toMatchObject({ url: "https://x.com/sam/status/1/es?s=20&t=abc", site: "X", parts: { length: 5 } });
    expect(await preview("https://mobile.twitter.com/sam/status/2/photo/1", get)).toMatchObject({ imageUrl: "https://pics.example/b.jpg", parts: [{ type: "media", items: [{ url: "https://pics.example/b.jpg" }] }] });
    // X's own, when the other one can't.
    expect(await preview("https://x.com/sam/status/3", get)).toEqual({ url: "https://x.com/sam/status/3", site: "X", title: "Sam (@sam)", description: "Hello" });
    expect(asked[0]).toBe("https://x.com.coolsite.cv/sam/status/1/es");
  });

  it("reads the layout of any other page", async () => {
    expect(await preview("https://a.example/post", async () => html(page(layout)))).toMatchObject({ site: "a.example", title: "Sam", parts: { length: 5 } });
  });
});
