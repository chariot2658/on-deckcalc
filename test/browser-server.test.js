// Exercise the same handler used by Edge without opening a port in CI.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const { mock } = require("node:test");
const serve = require("./browser-server.js");
const { pageScripts } = require("./scripts.js");

function request(url, method = "GET", host = "127.0.0.1:8776") {
  const res = {
    writeHead(status, headers) { this.status = status; this.headers = headers; return this; },
    end(body) { this.body = body; },
  };
  serve({ url, method, headers: { host } }, res);
  return res;
}

function get(url, type) {
  const { status, headers, body } = request(url);
  assert.equal(status, 200, url);
  assert.equal(headers["Content-Type"], type, url);
  assert.equal(headers["Content-Length"], Buffer.byteLength(body), url);
  assert.ok(body.length > 0, url);
  return body;
}

const samples = ["combo-samples.json", "challenge-samples.json"].filter((name) =>
  fs.existsSync(require("node:path").resolve(__dirname, "../music-data", name)));
// Registration is complete. Neither valid nor rejected requests may consult the filesystem.
for (const name of ["existsSync", "readFileSync", "createReadStream"]) {
  mock.method(fs, name, () => assert.fail("request handler called fs." + name));
}
try {
  assert.equal(get("/", "text/html"), get("/index.html?reload=1", "text/html"));
  get("/style.css", "text/css");
  for (const name of samples) assert.ok(JSON.parse(get("/music-data/" + name, "application/json")).replay);
  for (const script of [...pageScripts, "worker.js", "simworker.js", "charts.js", "simulate.js"]) {
    get("/" + script, "text/javascript");
  }
  const pointer = JSON.parse(get("/music-data/music-data.json", "application/json")).replay;
  const base = "/music-data/replay/" + pointer.sha256 + "/";
  const manifest = JSON.parse(get("/music-data/" + pointer.manifestUrl, "application/json"));
  assert.equal(manifest.chartSource, undefined);
  get(base + manifest.deckData.url, "application/json");
  get(base + manifest.engine.js.url, "text/javascript");
  const wasm = get(base + manifest.engine.wasm.url, "application/wasm");
  assert.equal(createHash("sha256").update(wasm).digest("hex"), manifest.engine.wasm.sha256);
  const head = request(base + manifest.engine.wasm.url, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers["Content-Length"], wasm.length);
  assert.equal(head.body, undefined);

  for (const url of ["/presets/my-roster.json", "/test/browser-server.js", "/.git/config", "/ui/../app.js",
    "/%2e%2e/app.js", "//app.js", "/app.js/extra", base + "engine/build-info.json",
    "/music-data/replay/" + "0".repeat(64) + "/manifest.json"]) {
    assert.equal(request(url).status, 404, url);
  }
  assert.equal(request("/index.html", "POST").status, 400);
  assert.equal(request("/", "GET", "example.invalid").status, 400);
} finally {
  mock.restoreAll();
}
console.log("browser server: only registered assets, no request-time filesystem access");
