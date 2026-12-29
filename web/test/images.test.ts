import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Embed } from "../../shared/protocol";
import type { LinkedImage } from "../src/images";

const BASE = "https://bro.example";
let imagesIn: (text: string, base?: string) => LinkedImage[];
let onlyImage: (text: string, base?: string) => string | null;
let picturesFrom: (previews: Embed[]) => LinkedImage[];
const links = (text: string) => imagesIn(text, BASE).map((i) => i.link);

beforeAll(async () => {
  // The module looks at the browser when it loads.
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  ({ imagesIn, onlyImage, picturesFrom } = await import("../src/images"));
});

describe("pictures from links", () => {
  it("finds links to pictures", () => {
    expect(links("look https://a.example/cat.png, and (https://a.example/dog.JPG?w=2)")).toEqual(["https://a.example/cat.png", "https://a.example/dog.JPG?w=2"]);
    expect(links("[my cat](https://a.example/cat.webp) https://a.example/cat.webp")).toEqual(["https://a.example/cat.webp"]);
  });

  it("leaves everything else alone", () => {
    expect(links("https://a.example/page https://a.example/?f=x.png http://a.example/cat.png https://cat.png https://a.example/x.svg")).toEqual([]);
    expect(links("`https://a.example/a.png` ||https://a.example/b.png||")).toEqual([]);
  });

  it("opens its own files by their path", () => {
    expect(imagesIn(`${BASE}/api/files/abc/my%20cat.gif`, BASE)[0]).toMatchObject({ url: "/api/files/abc/my%20cat.gif", name: "my cat.gif", type: "image/gif" });
  });

  it("finds KLIPY pages", () => {
    expect(imagesIn("https://klipy.com/gifs/hello-hi-662 https://klipy.com/developers", BASE)).toMatchObject([{ klipy: { kind: "gifs", slug: "hello-hi-662" } }]);
  });

  it("shows links that turned out to be pictures", () => {
    const url = "https://a.example/photo?id=1";
    expect(picturesFrom([{ url, imageUrl: url }, { url, title: "A page", imageUrl: url }, { imageUrl: url }])).toMatchObject([{ link: url, url }]);
  });

  it("finds videos", () => {
    expect(imagesIn("https://a.example/a.MP4?x=1 https://a.example/b.webm", BASE).map((v) => v.type)).toEqual(["video/mp4", "video/webm"]);
    const url = "https://a.example/watch?v=1";
    expect(picturesFrom([{ url, title: "Video", videoUrl: url }, { url, title: "A page", videoUrl: "https://a.example/v.mp4" }])).toMatchObject([{ link: url, type: "video/mp4" }]);
  });

  it("names messages that are only a picture", () => {
    expect(onlyImage(" https://static.klipy.com/ii/x/y.webp ", BASE)).toBe("GIF");
    expect(onlyImage("https://klipy.com/gifs/hello-hi-662", BASE)).toBe("GIF");
    expect(onlyImage("https://a.example/cat.png", BASE)).toBe("Picture");
    expect(onlyImage("https://a.example/cat.mp4", BASE)).toBe("Video");
    expect(onlyImage("my cat https://a.example/cat.png", BASE)).toBeNull();
  });
});
