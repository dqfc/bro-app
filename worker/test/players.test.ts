import { describe, expect, it } from "vitest";
import { playerFor, playerPage, withPlayer } from "../src/players";
import { HttpError } from "../src/util";

const path = (link: string) => playerFor(link)?.path ?? null;
const page = (path: string) => playerPage(new URL(path, "https://bro.example"));

describe("YouTube and Vimeo players", () => {
  it("finds the video in a link", () => {
    const id = "dQw4w9WgXcQ";
    for (const link of [`youtu.be/${id}?si=x`, `www.youtube.com/watch?v=${id}&list=y`, `m.youtube.com/live/${id}`, `music.youtube.com/watch?v=${id}`, `www.youtube.com/embed/${id}`]) {
      expect(path(`https://${link}`)).toBe(`/api/player/youtube/${id}`);
    }
    expect(playerFor(`https://youtube.com/shorts/${id}`)).toEqual({ path: `/api/player/youtube/${id}`, tall: true });
    expect(path(`https://youtu.be/${id}?t=1m30s`)).toBe(`/api/player/youtube/${id}?start=90`);
    expect(path(`https://youtu.be/${id}?t=42`)).toBe(`/api/player/youtube/${id}?start=42`);
    expect(path("https://vimeo.com/76979871")).toBe("/api/player/vimeo/76979871");
    expect(path("https://vimeo.com/76979871/8272103f6e#t=30s")).toBe("/api/player/vimeo/76979871?h=8272103f6e&start=30");
    expect(path("https://player.vimeo.com/video/76979871?h=8272103f6e")).toBe("/api/player/vimeo/76979871?h=8272103f6e");
  });

  it("leaves other links alone", () => {
    for (const link of ["https://www.youtube.com/@someone", "https://www.youtube.com/watch?v=short", "https://youtube.com.a.example/watch?v=dQw4w9WgXcQ", "https://vimeo.com/features", "nothing"]) {
      expect(playerFor(link)).toBeNull();
    }
    expect(withPlayer({ url: "https://a.example/", title: "A page" })).toEqual({ url: "https://a.example/", title: "A page" });
  });

  it("adds the player to a preview", () => {
    expect(withPlayer({ url: "https://youtu.be/dQw4w9WgXcQ", title: "A song" })).toMatchObject({ playerUrl: "/api/player/youtube/dQw4w9WgXcQ", videoWidth: 1280, videoHeight: 720 });
  });

  it("only makes pages for those two sites", async () => {
    const html = await page("/api/player/youtube/dQw4w9WgXcQ?start=90").text();
    expect(html).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&amp;playsinline=1&amp;rel=0&amp;start=90"');
    expect(await page("/api/player/vimeo/76979871?h=8272103f6e&start=30").text()).toContain('src="https://player.vimeo.com/video/76979871?autoplay=1&amp;h=8272103f6e#t=30s"');
    expect(await page('/api/player/vimeo/76979871?h="><script>').text()).not.toContain("<script>");
    for (const bad of ["/api/player/other/dQw4w9WgXcQ", "/api/player/youtube/", '/api/player/youtube/"onload=x']) expect(() => page(bad)).toThrow(HttpError);
  });
});
