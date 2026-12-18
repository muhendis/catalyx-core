// Serves the built web app (core/web/dist) for ui-local.sh: static files, and index.html for every other
// path (the app is a single page). Listens on 127.0.0.1 only, inside the Playwright container.
//   node ui-local-server.mjs <dist-dir> <port>
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(process.argv[2] ?? "dist");
const port = Number(process.argv[3] ?? 4173);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  if (path === "/healthz") return res.writeHead(200, { "content-type": "text/plain" }).end("ok");
  const file = join(root, normalize(path));
  const send = (body, type) => res.writeHead(200, { "content-type": type, "cache-control": "no-store" }).end(body);
  try {
    if (!file.startsWith(root) || !extname(file)) throw new Error("not a file");
    send(await readFile(file), TYPES[extname(file)] ?? "application/octet-stream");
  } catch {
    // A missing asset is a real 404 (the walk reports it); any other path is the app.
    if (extname(path)) return res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    send(await readFile(join(root, "index.html")), TYPES[".html"]);
  }
}).listen(port, "127.0.0.1", () => console.log(`ui-local: serving ${root} on http://127.0.0.1:${port}`));
