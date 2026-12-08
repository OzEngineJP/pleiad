// 組まずにサイトを配る（検査・撮影用）。ページは build-site.mjs の renderPage でその場で作るので、
// 書き換えた正本がそのまま見える。文書（/docs/）とダウンロードのリンクの焼き込みはしない。
//
//     node site/tools/site-server.mjs [--port 8799]
//
// 画面の撮影（Playwright）は、サーバーを立てずに routeSite() を page.route に渡して使える。
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXTRA_FILES, PAGES, renderPage } from "./build-site.mjs";

const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
};

/** 公開先のパス（/・/en/plus/ など）に当たる中身。無ければ null */
export function siteFile(pathname) {
  const p = decodeURIComponent(pathname.split("?")[0]);
  for (const { src, path: at } of PAGES) {
    for (const lang of ["ja", "en"]) {
      const url = (lang === "en" ? "/en/" : "/") + at;
      if (p !== url && p !== `${url}index.html`) continue;
      const dict = lang === "en" ? JSON.parse(fs.readFileSync(path.join(SITE, "locales", "en.json"), "utf8")) : null;
      const html = renderPage(fs.readFileSync(path.join(SITE, src), "utf8"), lang, dict, { page: at });
      return { body: Buffer.from(html), type: TYPES[".html"] };
    }
  }
  const rel = p.replace(/^\/+/, "");
  const extra = EXTRA_FILES[rel];
  let file = extra ?? path.join(SITE, rel);
  if (!file.startsWith(SITE) && !extra) return null;
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!fs.existsSync(file)) return null;
  return { body: fs.readFileSync(file), type: TYPES[path.extname(file)] ?? "application/octet-stream" };
}

/** Playwright の page.route に渡す。origin の下を siteFile で返し、ほか（three の CDN など）は通す */
export function routeSite(origin) {
  return async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.continue();
    const hit = siteFile(url.pathname);
    if (!hit) return route.fulfill({ status: 404, body: "not found" });
    return route.fulfill({ status: 200, contentType: hit.type, body: hit.body });
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf("--port");
  const port = Number(i > 0 ? process.argv[i + 1] : 8799);
  http
    .createServer((req, res) => {
      const hit = siteFile(new URL(req.url, "http://x").pathname);
      if (!hit) {
        res.writeHead(404).end("not found");
        return;
      }
      // 動画は範囲の要求（Range）に答える（シークと再生の開始に要る）
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
      if (range) {
        const size = hit.body.length;
        const start = range[1] ? Number(range[1]) : size - Number(range[2]);
        const end = range[1] && range[2] ? Number(range[2]) : size - 1;
        res.writeHead(206, {
          "content-type": hit.type,
          "content-range": `bytes ${start}-${end}/${size}`,
          "accept-ranges": "bytes",
          "content-length": end - start + 1,
        });
        res.end(hit.body.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, { "content-type": hit.type, "accept-ranges": "bytes", "cache-control": "no-store" });
      res.end(hit.body);
    })
    .listen(port, () => console.log(`http://localhost:${port}/`));
}
