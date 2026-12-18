// Load the script lists shipped to browsers, with classic-script globals and no Node require.
const assert = require("node:assert/strict");
const { read, pageScripts } = require("./scripts.js");
const path = require("node:path");
const vm = require("node:vm");
const api = Object.keys(require("../engine.js")).sort();
function browser(extra = {}) {
  const c = vm.createContext({ console, URL, structuredClone, location: { href: "http://localhost:8765/" }, ...extra });
  c.self = c;
  c.importScripts = (...names) => {
    for (const name of names) {
      if (name === "engine.js") {
        assert.equal(typeof c.deckScore?.walk, "function", "load search/score.js before the engine");
        assert.equal(typeof c.deckGekisou?.battleRates, "function", "load core/gekisou.js before the engine");
      }
      vm.runInContext(read(name), c, { filename: name });
    }
  };
  return c;
}
for (const name of ["worker.js", "simworker.js"]) {
  const c = browser();
  c.importScripts(name);
  assert.deepEqual(Object.keys(c.Engine).sort(), api);
  assert.equal(typeof c.onmessage, "function");
}

const elements = new Map();
function select(id) {
  if (!elements.has(id)) elements.set(id, {
    isConnected: true, addEventListener() {}, querySelector: select, querySelectorAll: () => [],
  });
  return elements.get(id);
}
const page = browser({ document: select("document"), navigator: {} });
page.window = page;
for (const name of pageScripts) {
  if (name === "app.js") {
    const script = read(name).replace(/loadAll\(false\);\s*\}\)\(\);\s*$/, "Object.assign(self, { state, renderTrial, startWorker }); })();");
    vm.runInContext(script, page, { filename: name });
  } else page.importScripts(name);
}
assert.deepEqual(Object.keys(page.Engine).sort(), api);
const { state, Engine } = page;
const root = path.resolve(__dirname, "../..");
const raw = Object.fromEntries(Engine.TABLES.map((t) => [t, require(path.join(root, "moenotes-masterdata/hk-tw-mo", t + ".json"))]));
const md = require("./music-data.js")(root);
state.master = Engine.buildMaster(raw, "_traditionalChinese");
state.settings.eventId = 8;
state.trial.goal = "mixed";
state.trial.mixTargets = { just: 11, combo: 15, luck: 11 };
state.roster = { members: {}, snaps: {} };
state.replay = {};
state.perPower = Engine.perPowerFromMusicData(md);
state.lengths = Engine.chartLengthsFromMusicData(md);
state.battle = Engine.battleFromMusicData(md);
state.chartNotes = Engine.chartNotesFromMusicData(md);
const ids = new Set();
page.Worker = class {
  postMessage(msg) {
    if (msg.type === "init") return this.onmessage({ data: { type: "ready" } });
    assert.equal(msg.type, "trialReplay");
    assert.equal(msg.members.length, 5);
    assert.equal(msg.snaps.length, 5);
    assert.deepEqual({ ...msg.targets }, { just: 170, combo: 650, luck: 570 });
    ids.add(msg.scoreId);
    this.onmessage({ data: { type: "trialReplay", id: msg.id, hits: ids.size * 32, total: 128 } });
  }
};
page.startWorker(raw, "_traditionalChinese");
page.renderTrial();
assert.match(select("#tab-trial").innerHTML, /比較這隊的達標率/);
select("#trialReplay").onclick().then(() => {
  assert.equal(ids.size, 3);
  assert.match(select("#trialReplayResult").innerHTML, /75\.0%.*50\.0%.*25\.0%/s);
  console.log("browser script order, Worker imports and trial replay comparison OK");
}).catch((err) => { console.error(err); process.exitCode = 1; });
