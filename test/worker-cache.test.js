// Exercise the worker with synthetic replays. Keep the real song release filter.
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { read } = require("./scripts.js");
const E = require("../engine.js");
const S = require("../simulate.js");
const musics = [
  { _id: 11, _expertID: 111, _liveScoreRankGroup: 1 },
  { _id: 12, _expertID: 112, _liveScoreRankGroup: 1, _startAt: "2026/10/02 00:00:00" },
];
const master = {
  events: new Map(), musics: new Map(musics.map((mu) => [mu._id, mu])),
  musicScores: new Map(musics.map((mu) => [mu._expertID, { _musicScoreLevel: 20 }])),
  t: { MasterLiveMusic: musics, MasterLiveScoreRank: [{ _group: 1, _liveScoreRank: 1, _requiredScore: 1 }] },
};
let reply, runs = 0, searches = 0, failPower, fails = 0;
const worker = vm.createContext({
  Engine: {
    ...E, buildMaster: () => master, plainDeck: (d) => d, deckJustBoost: () => [],
    comboScope: () => null, comboRankScope: () => null, battleRates: (_b, rank, justRate) => ({ rank, justRate }),
    scoreScope: () => ({ scoreIds: [], pairs: [] }),
    search(input) {
      searches++;
      const accuracy = input.accuracy.perfectRate;
      const results = [100, 105].map((p) => ({
        members: [{ id: p }], snaps: [], chart: { musicId: 11, scoreId: 111 }, accuracy, displayPower: p + input.player.flatBonus,
        estScore: 120 - p, // inverse order to catch mixed estimates on replay failure
      }));
      const other = { ...results[0], chart: { musicId: 12, scoreId: 112 }, displayPower: 90 };
      return { results, songs: [results[0], other], gekisou: { rank: 1, justRate: input.multi.justRate } };
    },
  },
  Simulate: {
    ...S, loadReplay: async () => ({}), performers: () => [],
    orderScores(_s, _id, power) {
      runs++;
      if (failPower === power) {
        fails++;
        return { scores: [NaN], mean: NaN };
      }
      return { scores: [power], mean: power };
    },
    rewardScores() { return { scores: [3], mean: 3 }; },
  },
  console: { warn() {} }, importScripts() {},
  self: { postMessage(m) {
    if (m.type === "error") throw new Error(m.message);
    if (m.type !== "progress") reply = structuredClone(m);
  } },
});
vm.runInContext(read("worker.js"), worker);
const init = () => worker.self.onmessage({ data: {
  type: "init", raw: {}, perPower: [[111, 1]],
  battle: { power: 1, byScore: new Map([[111, { luck: true, replaySeeds: [1, 2] }], [112, {}]]) },
  replay: {},
} });
const input = {
  mode: "normal", objective: "score", members: [], snaps: [], compareSongs: true,
  multi: { players: 5, pickSong: true, justRate: 0.3 }, topK: 2, player: { flatBonus: 0 },
  accuracy: { perfectRate: 1 }, searchMode: "precise",
};
async function main() {
  init();
  // Arena event payouts change even when the stage still uses the same
  // charts, regulation, and roster. The end instant is included.
  const event = { _startAt: "2026/10/01 06:00:00", _endAt: "2026/10/01 12:00:00" };
  master.events.set(4, event);
  const key = (now) => worker.resultKey({ input: { ...input, arena: { bandId: 1 } }, now, eventId: 4 });
  const start = +E.parseTime(event._startAt), end = +E.parseTime(event._endAt);
  assert.notEqual(key(start - 1), key(start));
  assert.equal(key(start), key(end));
  assert.notEqual(key(end), key(end + 1));
  let id = 0, eventId = 1, now = new Date(2026, 9, 1).getTime();
  const search = async (overrides = {}) => {
    await worker.search({ input: { ...input, ...overrides }, eventId, now, id: ++id });
    assert.equal(reply.id, id);
    return reply;
  };
  const first = await search();
  assert.equal(first.results[0].displayPower, 105);
  assert.deepEqual(first.songs[0], first.results[0], "per-song row must follow the winning replay, not the highest estimate");
  assert.equal(first.songs[1].displayPower, 90);
  assert.ok(!first.songs[1].sim, "a song outside the replay pool keeps its estimate");
  assert.equal(runs, 2);
  now += 1000;
  assert.equal((await search()).stats.cached, true);
  assert.equal(searches, 1);
  now = new Date(2026, 9, 2).getTime();
  assert.ok(!(await search()).stats.cached, "a newly released multiplayer-only song must invalidate the result");
  assert.equal(searches, 2);
  eventId = 2;
  assert.ok(!(await search()).stats.cached);
  assert.ok(!(await search({ accuracy: { perfectRate: 0.8 } })).stats.cached);
  assert.equal(runs, 2, "share raw samples across different accuracy and event assumptions");
  await search({ multi: { ...input.multi, justRate: 0.4 } });
  await search({ searchMode: "fast", musicIds: [11] });
  assert.equal(runs, 6, "Just and LUCK seed budgets change raw replays");

  failPower = 115;
  const bonus = { player: { flatBonus: 10 } };
  const failed = await search(bonus);
  assert.match(failed.scoreError, /111/);
  assert.equal(fails, 1);
  assert.ok([...failed.results, ...failed.songs].every((d) => !d.sim));
  assert.equal(failed.results[0].displayPower, 110);
  assert.equal(failed.songs[0].displayPower, 110);
  failPower = null;
  const fixed = await search(bonus);
  assert.ok(!fixed.stats.cached && !fixed.scoreError);
  assert.equal(fixed.results[0].displayPower, 115);
  assert.deepEqual(fixed.songs[0], fixed.results[0]);
  assert.equal(runs, 9, "retry only the missing candidate");
  assert.equal((await search(bonus)).stats.cached, true);
  assert.equal(vm.runInContext("searchResults.size", worker), 4);

  const job = { type: "orderScores", scoreId: 111, power: 17, perf: [], gekisou: null };
  const tasks = [job, { ...job, type: "rewardScores" }, job];
  const sims = await worker.replayTasks(tasks, { key: "", session: async () => ({}) });
  assert.deepEqual(Array.from(sims, (s) => s.mean), [17, 3, 17]);
  assert.equal(runs, 10, "deduplicate within a batch while isolating reward and order scores");
  init();
  assert.ok(!(await search(bonus)).stats.cached);
  assert.equal(runs, 12, "init clears results and samples");
  // M1 wins both songs on estimates, but the overall list keeps M1 on
  // song 11 only. M2's best song (12) must not displace M1 there by default.
  worker.Engine.search = () => {
    const row = (id, musicId, power, accuracy = 1) => ({
      members: [{ id }], snaps: [], chart: { musicId, scoreId: 100 + musicId },
      displayPower: power, accuracy, estScore: Math.floor(power * accuracy),
    });
    const best = row(1, 11, 400);
    return {
      results: [best, row(2, 12, 350)],
      songs: [{ ...best }, row(1, 12, 380, 0.98)],
      gekisou: { rank: 1, justRate: 0.3 },
    };
  };
  init();
  failPower = 380;
  const partial = await search();
  assert.match(partial.scoreError, /112/);
  assert.ok([...partial.songs, ...partial.results].every((d) => !d.sim), "a failed incumbent keeps all estimates");
  failPower = null;
  const ranked = await search();
  assert.equal(ranked.songs[1].sim.mean, 380);
  assert.equal(ranked.songs[1].members[0].id, 1);
  assert.deepEqual(ranked.results.map((d) => d.members[0].id), [1, 2], "the overall list remains distinct");
  assert.equal(runs, 16, "only three distinct replays plus one retry");

  // If M1's originally favoured chart underperforms, its better replay
  // belongs on the overall list too. M2 still occupies the second slot.
  init();
  worker.Simulate.orderScores = (_s, _id, power) => {
    const mean = power === 400 ? 330 : power;
    return { scores: [mean], mean };
  };
  const reversed = await search();
  assert.deepEqual(reversed.results.map((d) => d.members[0].id), [1, 2]);
  assert.deepEqual(reversed.results[0], reversed.songs[1]);
  assert.equal(reversed.songs[0].sim.mean, 330);

  await queueAndRetry();
  await chartCaches();
  console.log("search cache: clock/release, event, player, accuracy, Just, mode, partial failures, LRU and init OK");
}
async function queueAndRetry() {
  init();
  let loads = 0;
  worker.Simulate.loadReplay = async () => {
    if (!loads++) throw new Error("temporary failure");
    return { loaded: true };
  };
  const session = () => vm.runInContext("replaySession()", worker);
  await assert.rejects(session(), /temporary failure/);
  assert.ok((await session()).loaded);
  await session();
  assert.equal(loads, 2, "release failed loads and share the next successful one");

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const order = [];
  worker.search = worker.savedDecks = async ({ id }) => {
    order.push(id);
    if (id === 1) await gate;
    order.push(-id);
  };
  const tasks = ["saved", "search", "saved"].map((type, i) => worker.self.onmessage({ data: { type, id: i + 1 } }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, [1]);
  release();
  await Promise.all(tasks);
  assert.deepEqual(order, [1, -1, 2, -2, 3, -3]);
}

async function chartCaches() {
  init();
  const limit = vm.runInContext("CHART_CACHE_LIMIT", worker);
  const ids = Array.from({ length: limit + 3 }, (_, i) => 111 + i);
  const charts = vm.runInContext("battle.byScore", worker);
  for (const id of ids) charts.set(id, {});
  let scoreIds = [111], keys = ["a"];
  worker.Engine.comboScope = () => ({ scoreIds, keys, byMusic: new Map() });
  worker.Engine.comboRankScope = () => ({ scoreIds, keys, pool: [], players: 5 });
  worker.Engine.scoreScope = () => ({ scoreIds, pairs: [] });
  worker.Simulate.comboContext = () => ({ countRows: new Map() });
  const entry = () => ({ b: new Map(keys.map((k) => [k, 1])), timeline: { rows: new Map(keys.map((k) => [k, [1]])) } });
  worker.Simulate.comboBoosts = entry;
  worker.Simulate.comboRankChart = (_s, _ctx, id) => ({ tl: { ranges: [id] }, ranges: [] });
  let calls = 0;
  const pool = { run(tasks, finish) { calls++; tasks.forEach((_, i) => finish(i, entry())); } };
  await worker.comboBoostOf(input, 1, pool);
  assert.equal(calls, 0, "one chart should not start a pool");
  scoreIds = ids;
  keys = ["b"];
  const boosts = await worker.comboBoostOf(input, 2, pool);
  assert.equal(calls, 1);
  assert.equal(boosts.byScore.size, ids.length);
  assert.ok(ids.every((id) => boosts.byScore.get(id).b.has("b")));
  assert.ok(boosts.byScore.get(111).b.has("a") && boosts.byScore.get(111).timeline.rows.has("a"));
  const ranks = await worker.comboRankOf(input, 3);
  assert.ok(ids.every((id) => ranks.byScore.get(id).tl.ranges[0] === id));
  const measured = await worker.scoreInput(input, 4, true);
  assert.equal(measured.input.snapSkill.byScore.size, ids.length);
  for (const cache of ["comboShares", "comboRanks", "snapRates"]) assert.equal(vm.runInContext(cache + ".size", worker), limit);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
