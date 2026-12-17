// Read-only loopback server for test/browser-smoke.js. Nested Workers in
// Edge load their own scripts and replay assets outside Playwright routes.
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const site = path.resolve(__dirname, "..");
const data = path.resolve(site, "../data");
const host = "127.0.0.1:8776";
const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm" };
const { manifest, sha256 } = require("./verify-data.js")();
// test/fetch-replay.js already merged the chart source into deck-data.json.
const localManifest = JSON.stringify({ engine: manifest.engine, deckData: manifest.deckData });
const server = http.createServer((req, res) => {
  const doc = req.url.split("?")[0].slice(1) || "index.html";
  const headers = { "Content-Type": mime[path.extname(doc)], "Cache-Control": "no-store" };
  if (!["GET", "HEAD"].includes(req.method) || req.headers.host !== host) {
    res.writeHead(400).end();
    return;
  }
  let file;
  if (/^(?:(?:core|search|ui)\/)?[\w-]+\.(?:html|css|js)$/.test(doc)) file = path.join(site, doc);
  if (/^music-data\/(?:music-data|gekisou-levels)\.json$/.test(doc)) file = path.join(data, path.basename(doc));
  const replay = /^music-data\/replay\/([\da-f]{64})\/(manifest\.json|deck-data\.json|engine\/ournotes_replay_wasm(?:_bg\.wasm|\.js))$/.exec(doc);
  if (replay && replay[1] === sha256) {
    if (replay[2] === "manifest.json") return res.writeHead(200, headers).end(localManifest);
    file = path.join(data, "replay", replay[2]);
  }
  if (!file || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, headers);
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
});
server.listen(8776, "127.0.0.1", () => console.log("http://" + host + "/"));
