const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// Shared by the Node data suite and the local browser test server.
module.exports = function verifyData() {
  // Several standalone tests deliberately skip WASM assertions when it isn't installed.
  // Never report a complete suite as passing in that case.
  const root = path.resolve(__dirname, "../..");
  const dir = path.join(root, "data/replay");
  const file = path.join(dir, "manifest.json");
  assert.ok(fs.existsSync(path.join(root, "moenotes-masterdata/hk-tw-mo")) &&
    fs.existsSync(path.join(root, "data/music-data.json")), "缺少測試資料。請參考 README，或先跑 node test/run.js --offline");
  const hint = "缺少完整回放資料。請先執行 node test/fetch-replay.js";
  assert.ok(fs.existsSync(file), hint);
  const pointer = JSON.parse(fs.readFileSync(path.join(root, "data/music-data.json"), "utf8")).replay;
  assert.ok(pointer?.sha256, hint);
  const read = (name, sha256) => {
    const filename = path.join(dir, name);
    assert.ok(fs.existsSync(filename), hint + " (" + name + ")");
    const bytes = fs.readFileSync(filename);
    if (sha256) assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256,
      name + " 與 music-data 版本不同。請重跑 node test/fetch-replay.js");
    return bytes;
  };
  const manifest = JSON.parse(read("manifest.json", pointer.sha256));
  for (const entry of [manifest.engine.js, manifest.engine.wasm]) read(entry.url, entry.sha256);
  // fetch-replay.js adds the notes locally. Its result has a different hash from the published deck file.
  const deck = JSON.parse(read(manifest.deckData.url, manifest.chartSource?.deckSha256 || manifest.deckData.sha256));
  const ids = new Set(deck.charts.map((chart) => chart.scoreId));
  if (pointer.charts) assert.equal(ids.size, pointer.charts, hint);
  for (const chart of manifest.chartSource?.charts || []) assert.ok(ids.has(chart.scoreId), hint + " (" + chart.scoreId + ")");
  return { manifest, sha256: pointer.sha256 };
};
