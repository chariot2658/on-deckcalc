const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const { test } = require("node:test");
const source = fs.readFileSync(require.resolve("../data.js"), "utf8");

function fixture(status, failRefresh = false) {
  const base = "https://example.org/music-data/";
  const music = base + "music-data.json";
  const levels = base + "gekisou-levels.json";
  const pointer = (version) => ({ replay: { manifestUrl: "replay/" + version + "/manifest.json" } });
  const files = new Map([[music, Response.json(pointer("old"))], [levels, Response.json("old")]]);
  const requests = [];
  const self = { location: { href: "https://example.org/" } };
  vm.runInNewContext(source, {
    self, URL, localStorage: { getItem: () => Date.now(), setItem() {} },
    caches: {
      open: async () => ({ match: (url) => files.get(url)?.clone(), put: (url, res) => files.set(url, res) }),
      delete: () => files.clear(),
    },
    async fetch(url, options) {
      if (options.method === "HEAD") {
        if (url === music || url.includes("/new/")) return { ok: true, status: 200 };
        if (!status) throw Error("offline");
        return { status };
      }
      requests.push(url);
      if (failRefresh) throw Error("offline");
      return Response.json(url.startsWith(music) ? pointer("new") : "new");
    },
  });
  return { load: self.Data.loadMusicData, requests, music, levels };
}

test("retired replay refreshes both files once and saves them under stable keys", async () => {
  const { load, requests, music, levels } = fixture(404);
  for (let i = 0; i < 2; i++) {
    const md = await load(false);
    assert.equal(md.replay.manifestUrl, "replay/new/manifest.json");
    assert.equal(md.gekisouLevels, "new");
  }
  assert.deepEqual(requests.map(url => url.split("?t=")[0]), [music, levels]);
  assert.ok(requests.every(url => url.includes("?t=")));
});

test("working replay or network errors preserve cached data", async () => {
  for (const status of [200, 503, null, 404]) {
    const { load, requests } = fixture(status, true);
    const md = await load(false);
    assert.equal(md.replay.manifestUrl, "replay/old/manifest.json");
    assert.equal(md.gekisouLevels, "old");
    assert.equal(requests.length, status === 404 ? 1 : 0);
  }
});

test("manual update bypasses stale responses even when the manifest is still missing", async () => {
  const { load, requests } = fixture(404);
  assert.equal((await load(true)).gekisouLevels, "new");
  assert.equal(requests.length, 2);
  assert.ok(requests.every(url => url.includes("?t=")));
});
