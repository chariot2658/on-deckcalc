// Offline contract for the UI/Worker presets, selection limits and stable sample prefixes.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const E = require("../engine.js");
const S = require("../simulate.js");
const standard = E.searchBudget();
for (const invalid of [null, "", "constructor", "__proto__", "unknown", 3, ["precise"]]) {
  assert.equal(E.searchBudget(invalid), standard);
}
assert.ok(Object.isFrozen(standard));

const orders = (n, seeds = [1], from = 0) => S.sampleScores((_p, _perf, o, seed) => [o.join(""), seed], 1, [], seeds, n, from);
const all = orders(120);
assert.deepEqual(all.map(([o]) => o).sort(), S.ORDERS.map((o) => o.join("")).sort());
for (let i = 0; i < 120; i += 5) {
  for (let j = 0; j < 5; j++) assert.equal(new Set(all.slice(i, i + 5).map(([o]) => o[j])).size, 5);
}
assert.deepEqual(orders(5).concat(orders(15, [1], 5)), orders(15));
const luck = S.luckSeeds([11, 4], 30);
assert.deepEqual(orders(10, luck.slice(0, 10)).concat(orders(30, luck, 10)), orders(30, luck));
for (const [t, [o, seed]] of orders(30, luck).entries()) {
  assert.equal(o, all[t % 5][0], "preserve the original LUCK order on every seed");
  assert.equal(seed, luck[t]);
}

const songs = Array.from({ length: 12 }, (_, k) => ({
  members: [], snaps: [], score: 100, scoreRate: 1, accuracy: 1, chart: { scoreId: 100 + k, musicId: 1 + k },
}));
let scope, request, reply;
const engine = {
  ...E, plainDeck: (d) => d, roughSnapRate: () => 0, charts: () => songs.map((s) => s.chart),
  search(input) {
    request = input;
    return { results: [], songs: input.snapSkill ? songs.filter((s) => input.snapSkill.byScore.has(s.chart.scoreId)) : songs };
  },
  scoreScope(input, margin) {
    scope = { margin, ids: input.musicIds };
    const selected = songs.filter((s) => !input.musicIds || input.musicIds.includes(s.chart.musicId));
    return { pairs: [], scoreIds: selected.map((s) => s.chart.scoreId) };
  },
};
const ctx = vm.createContext({
  console, importScripts() {}, Engine: engine, Simulate: S,
  self: { postMessage(msg) { if (msg.type === "error") throw new Error(msg.message); reply = msg; } },
});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../worker.js"), "utf8"), ctx);
vm.runInContext("master = { events: new Map() }; replay = {}; engineInput = async (msg) => msg.input;", ctx);
const search = async (input) => {
  ctx.msg = { id: 3, input: { topK: 5, mode: "normal", compareSongs: true, event: {}, ...input } };
  await vm.runInContext("search(msg)", ctx);
  assert.equal(reply.type, "result");
};
(async () => {
  for (const [searchMode, measured, scoreMargin, overall, perSong, saved, chartMargin] of [
    ["fast", 3, 0.02, 6, 2, 3, 0.03],
    [undefined, 10, 0.05, 15, 4, 8, 0.10],
    ["standard", 10, 0.05, 15, 4, 8, 0.10],
    ["precise", 12, 1, 25, 8, 12, 0.20],
  ]) {
    await search({ searchMode, objective: "score" });
    assert.equal(scope.margin, scoreMargin);
    assert.equal(request.snapSkill.byScore.size, measured);
    assert.equal(reply.songs.length, 12);
    assert.equal(reply.songs.filter((d) => d.approx).length, 12 - measured);
    await search({ searchMode, objective: "score", musicIds: [12] });
    assert.deepEqual(scope.ids, [12], "never widen an explicit selection");
    assert.equal(reply.songs[0].chart.musicId, 12);
    await search({ searchMode, objective: "points" });
    assert.equal(request.topK, overall);
    assert.equal(request.songTopK, perSong);
    assert.equal(request.chartCandidateMargin, chartMargin);
    await search({ searchMode, objective: "items", musicIds: [12] });
    assert.equal(request.songTopK, overall);
    assert.equal(request.chartCandidateMargin, 1, "keep every difficulty for a small scope");
    await search({ searchMode, objective: "points", multi: { players: 5 } });
    assert.equal(request.topK, Math.max(saved, 5), "retain at least the requested number of results");
  }
  console.log("three search budgets, selected songs, candidate counts and balanced replay prefixes OK");
})().catch((e) => { console.error(e); process.exitCode = 1; });
