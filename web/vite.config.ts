import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { Marked } from "marked";
import { defineConfig, type Plugin } from "vite";

const API_DOC = resolve(import.meta.dirname, "../docs/API.md");

/** Renders docs/API.md into docs/index.html, so the docs have one source. */
function apiDocs(): Plugin {
  return {
    name: "api-docs",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        if (!html.includes("<!--api-docs-->")) return html;
        const toc: string[] = [];
        const slug = (s: string) => s.toLowerCase().replace(/[^\w]+/g, "-").replace(/^-|-$/g, "");
        const marked = new Marked({
          renderer: {
            heading({ tokens, depth }) {
              const text = this.parser.parseInline(tokens);
              const id = slug(text.replace(/<[^>]+>/g, ""));
              if (depth === 2) toc.push(`<li><a href="#${id}">${text}</a></li>`);
              return `<h${depth} id="${id}">${text}</h${depth}>\n`;
            },
            table(token) {
              const cell = (c: { tokens: any[] }, tag: string) => `<${tag}>${this.parser.parseInline(c.tokens)}</${tag}>`;
              const head = token.header.map((c) => cell(c, "th")).join("");
              const rows = token.rows.map((r) => `<tr>${r.map((c) => cell(c, "td")).join("")}</tr>`).join("");
              return `<div class="table"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
            },
          },
        });
        const body = marked.parse(readFileSync(API_DOC, "utf8"), { async: false });
        return html.replace("<!--api-docs-->", body).replace("<!--api-toc-->", toc.join(""));
      },
    },
    configureServer(server) {
      server.watcher.add(API_DOC);
    },
  };
}

export default defineConfig({
  plugins: [react(), apiDocs()],
  appType: "mpa",
  build: {
    target: ["chrome111", "safari16.4", "firefox114"],
    rollupOptions: {
      input: {
        landing: resolve(import.meta.dirname, "index.html"),
        app: resolve(import.meta.dirname, "app/index.html"),
        developers: resolve(import.meta.dirname, "developers/index.html"),
        authorize: resolve(import.meta.dirname, "oauth2/authorize/index.html"),
        docs: resolve(import.meta.dirname, "docs/index.html"),
        notFound: resolve(import.meta.dirname, "404.html"),
      },
    },
  },
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://127.0.0.1:8787", ws: true } },
  },
});
