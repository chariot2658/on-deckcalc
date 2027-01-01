// Read-only loopback server for test/browser-smoke.js. Nested Workers in
// Edge load their own scripts and replay assets outside Playwright routes.
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pageScripts, read } = require("./scripts.js");
const host = "127.0.0.1:8776";
const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm" };

// Build a snapshot before listening. A request can select a response, never a filesystem path.
const assets = new Map();
function add(name, body) {
  const headers = { "Content-Type": mime[path.extname(name)], "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" };
  assets.set("/" + name, { headers, body });
}
for (const name of ["index.html", "style.css", ...pageScripts, "worker.js", "simworker.js", "charts.js", "simulate.js"]) {
  add(name, read(name));
}
assets.set("/", assets.get("/index.html"));
const { manifest, sha256, musicData, engineJs, engineWasm, deckData } = require("./verify-data.js")();
add("music-data/music-data.json", musicData);
for (const name of ["combo-samples.json", "challenge-samples.json"]) {
  const file = path.resolve(__dirname, "../music-data", name);
  if (fs.existsSync(file)) add("music-data/" + name, fs.readFileSync(file));
}
const levels = path.resolve(__dirname, "../../data/gekisou-levels.json");
if (fs.existsSync(levels)) add("music-data/gekisou-levels.json", fs.readFileSync(levels));
const replay = "music-data/replay/" + sha256 + "/";
// test/fetch-replay.js already merged the chart source into deck-data.json.
add(replay + "manifest.json", JSON.stringify({ engine: manifest.engine, deckData: manifest.deckData }));
add(replay + manifest.engine.js.url, engineJs);
add(replay + manifest.engine.wasm.url, engineWasm);
add(replay + manifest.deckData.url, deckData);

function serve(req, res) {
  if (!["GET", "HEAD"].includes(req.method) || req.headers.host !== host) {
    return res.writeHead(400).end();
  }
  const asset = assets.get(req.url.split("?", 1)[0]);
  if (!asset) return res.writeHead(404).end();
  res.writeHead(200, asset.headers).end(req.method === "HEAD" ? undefined : asset.body);
}

module.exports = serve;
if (require.main === module) {
  http.createServer(serve).listen(8776, "127.0.0.1", () => console.log("http://" + host + "/"));
}
