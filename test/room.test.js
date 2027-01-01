// Check all real room score thresholds against a direct scan, including ties and repeated ranks.
const assert = require("node:assert/strict");
const path = require("node:path");
const E = require("../engine.js");
const { roomRanks, weightedPairs } = require("../search/room.js");
const root = path.join(__dirname, "../../moenotes-masterdata/hk-tw-mo");
const raw = Object.fromEntries(E.TABLES.map((name) => [name, require(path.join(root, name + ".json"))]));
const m = E.buildMaster(raw, "_traditionalChinese");
const values = [0, 0, 1.23, 3.56, 24.6, 78.9, 113.2, 567.8];
let checked = 0;

function check(levels, th) {
  const table = roomRanks(levels, th);
  const scores = new Set([0]);
  const steps = new Map();
  for (const rows of th) for (const [, req] of rows) {
    const step = Math.max(1, req) * Number.EPSILON;
    scores.add(req - step).add(req).add(req + step);
  }
  for (const score of scores) {
    const ranks = th.map((rows) => rows.find(([, req]) => req <= score)?.[0] ?? -1);
    assert.deepEqual(table.at(score), ranks);
    for (const bound of [false, true]) {
      let sum = 0;
      for (const [j, r] of ranks.entries()) {
        if (r < 0 && !bound) continue;
        sum += levels[j][1] * values[r < 0 ? th[j].at(-1)[0] : r];
      }
      assert.equal(table.payoff(score, values, bound), sum);
      if (!bound && score >= 0) steps.set(score, sum);
    }
    if (score >= 0) {
      const q = 0.996;
      const base = score / q;
      assert.deepEqual(table.at(q, base), th.map((rows) => rows.find(([, req]) => req <= 0 || req / base <= q)?.[0] ?? -1));
    }
    checked++;
  }
  const ordered = [...steps].sort((a, b) => a[0] - b[0]);
  for (const floor of new Set([0, Infinity, ...steps.values()])) {
    assert.equal(table.minimum(values, floor), ordered.find(([, value]) => value >= floor)?.[0] ?? Infinity);
  }
}

check([[0, 1]], [[[4, 80], [3, 20], [2, 10]]]); // no free bottom rank
for (const players of [1, 2, 3, 4, 5]) {
  const levels = E.opponentLevels({ players, auto: true });
  for (const mu of m.t.MasterLiveMusic) {
    const ranks = E.battleThresholds(m, mu._id);
    if (!ranks.length) continue;
    const th = levels.map(([others]) => ranks.map(([r, base]) =>
      [Math.max(2, r), Math.max(0, E.battleRequiredScore(base, players) - others)]).sort((a, b) => b[0] - a[0]));
    check(levels, th);
  }
}
assert.ok(checked > 1000);
console.log("room rank and payoff boundary checks", checked);

// A large top K keeps the incumbent floor disabled throughout this small
// search. Compare whole decks, including window gains and alternate charts,
// with the ordinary bounded search across multiple music groups.
const md = require("./music-data.js")(path.resolve(__dirname, "../.."));
// Public-room profiles project skill increments on demand. Check every
// shape and its lower-level measurements against independent eager tables.
{
  const battle = E.battleFromMusicData(md);
  const scores = new Set([...battle.byScore.keys()].filter((sid) => battle.byScore.get(sid).missions.includes(3)));
  assert.ok(scores.size);
  const ranks = [1, 2, 3, 4, 5];
  const base = E.battleRates(battle, ranks, 0.5);
  const prof = E.justProfile([[4, 0.2], [8, 0.15]]);
  const eager = E.battleRates(battle, ranks, 0.5, prof, scores);
  const lazy = E.battleRates(battle, ranks, 0.5, prof, scores, base);
  for (const sid of scores) {
    for (const table of ["apt", "aptSupport", "aptSupportJust"]) {
      for (const [key, gain] of eager[table].get(sid)) assert.deepEqual(lazy[table].get(sid).get(key), gain);
    }
    for (const key of battle.byScore.get(sid).aptLevels?.keys() || []) {
      for (const just of [false, true]) {
        assert.deepEqual(E.levelIncrement(battle, lazy, sid, key, just), E.levelIncrement(battle, eager, sid, key, just));
      }
    }
  }
  assert.equal(lazy.memo.size, 0);
}
const roster = require("../presets/my-roster.json");
const input = {
  master: m, event: m.events.get(9), mode: "normal", objective: "points", boosts: 10, cpValue: 1.75,
  members: roster.members.slice(0, 9), player: roster.player,
  snaps: [38, 54, 62, 63, 64, 32, 40, 46, 60].map((id, i) => ({ id, level: 50, rank: i % 6 })),
  perPowerByScore: E.perPowerFromMusicData(md), skillWeights: E.skillWeightsFromMusicData(md),
  battle: E.battleFromMusicData(md), musicIds: [100001, 100008, 100010, 100017, 100087],
  now: new Date("2026-12-19T12:30:00Z"), maxLevel: 27, difficulties: ["normal", "hard", "expert"],
  multi: { auto: true, players: 5, pickSong: true, justRate: 0.5 },
  compareSongs: true, replayPayoff: true, chartCandidateMargin: 1,
};
for (const accuracy of [{ perfectRate: 1, breaks: 0 }, { perfectRate: 0.98, breaks: 1 }]) {
  const early = [];
  const search = (k, onSongCandidates) => E.search({ ...input, accuracy, topK: k, songTopK: k, onSongCandidates });
  const all = search(1000), top = search(2, accuracy.breaks ? null : (ds) => early.push(...ds));
  assert.ok(all.stats.sets < 1000 && all.stats.groups > 1 && all.songs.length === 5);
  assert.ok(all.songCandidates.some((d) => d.justWindows?.length));
  assert.ok(top.stats.evaluated < all.stats.evaluated);
  assert.deepEqual(top.results, all.results.slice(0, 2));
  assert.deepEqual(top.songs, all.songs);
  if (!accuracy.breaks) {
    const full = E.search({ ...input, accuracy, topK: 1, songsOnly: true, songTopK: 2 });
    const combine = [0, 1].flatMap(index => E.search({ ...input, accuracy, topK: 1, songsOnly: true, songTopK: 2,
      songPart: { index, count: 2 } }).songCandidates);
    const ids = (ds, id) => ds.filter((d) => d.chart.musicId === id);
    for (const id of input.musicIds) assert.deepEqual(ids(combine, id).length, ids(full.songCandidates, id).length);
    for (const id of input.musicIds) assert.deepEqual(ids(combine, id), ids(full.songCandidates, id));
  }
  const counts = new Map();
  assert.deepEqual(top.songCandidates, all.songCandidates.filter(({ chart: { musicId } }) => {
    counts.set(musicId, (counts.get(musicId) || 0) + 1);
    return counts.get(musicId) <= 2;
  }));
  if (!accuracy.breaks) {
    assert.equal(early.length, top.songCandidates.length);
    for (const d of early) {
      const final = top.songCandidates.find((c) => c.chart.musicId === d.chart.musicId &&
        c.members.every((v, i) => d.members[i].id === v.id));
      assert.ok(final);
      if (d.chartCandidates) assert.deepEqual(d.chartCandidates, final.chartCandidates);
      else assert.ok(final.chartCandidates.includes(d));
    }
  }
}
console.log("private-room points, JUST profiles and full chart candidates OK");

// One formation across songs must use the same leader and distinct snaps.
// The unbounded search retains every set, bypassing the joint bonus and
// prefix bounds. Include both endpoints of the JUST rate as well.
for (const [objective, justRate] of [["items", 0.5], ["points", 0.5], ["points", 0], ["items", 1]]) {
  const run = (topK, roomPart) => E.search({ ...input, objective, topK, roomPart, multi: { ...input.multi, pickSong: false, justRate } });
  const all = run(1000), top = run(2);
  assert.ok(all.random && all.stats.sets < 1000 && all.stats.groups > 1);
  assert.ok(all.results.length > top.results.length && top.results.length === 2);
  assert.deepEqual(top.results, all.results.slice(0, 2));
  assert.deepEqual(top.perSong, all.perSong.slice(0, 2));
  assert.deepEqual(top.songs, all.songs);
  if (justRate === 0.5) {
    const parts = [2, 1, 0].map((index) => run(1, { index, count: 3 }));
    parts.sort((a, b) => b.roomBest.sum - a.roomBest.sum || a.roomBest.e - b.roomBest.e);
    assert.deepEqual(parts[0].results, all.results.slice(0, 1));
    assert.deepEqual(parts[0].perSong, all.perSong.slice(0, 1));
    assert.deepEqual(parts[0].songs, all.songs);
    if (objective === "points") {
      // With no pruning, each set beyond the common prefix has one owner.
      const seen = new Map();
      const key = (d) => d.members.map((v) => v.id).sort().join(",");
      for (const index of [0, 1, 2]) {
        for (const d of run(1000, { index, count: 3 }).results) seen.set(key(d), (seen.get(key(d)) || 0) + 1);
      }
      assert.ok(all.results.length > 8);
      assert.deepEqual(new Set(seen.keys()), new Set(all.results.map(key)));
      assert.equal([...seen.values()].filter((n) => n === 3).length, 8);
      assert.ok([...seen.values()].every((n) => n === 1 || n === 3));
    }
  }
}
console.log("public-room points and items, shared formations and alternate charts OK");

// Compare with the former dense matrix calculation, reducing all groups before applying JUST deltas.
// A missing support array represents zero, including when one profile has a rate and the other does not.
const indices = [3, 1, 5, 2, 4];
const groups = [2, 0, 2, 1, 0];
const weights = [0.999, 1, 0.8, 0.96, 0.7];
const just = [0, 1, 4];
const column = weightedPairs(indices, groups, 3, weights, just);
const rates = [null, ...Array.from({ length: 6 }, (_, j) =>
  Float64Array.from({ length: 6 }, (_, i) => ((i * 127 + j * 43) % 13 - 5) / 97))];
for (const x of rates) for (const lo of rates) for (const hi of rates) {
  const pair = (a, i) => Math.max(0, (x?.[i] || 0) + (a?.[i] || 0));
  const expected = new Float64Array(4);
  indices.forEach((i, k) => { expected[groups[k]] += weights[k] * pair(lo, i); });
  expected[3] = expected[0] + expected[1] + expected[2];
  const base = column(x, lo, lo);
  assert.deepEqual(base, expected);
  for (const k of just) {
    const i = indices[k];
    const extra = weights[k] * Math.max(0, pair(hi, i) - pair(lo, i));
    expected[groups[k]] += extra;
    expected[3] += extra;
  }
  const result = column(x, lo, hi);
  assert.deepEqual(result, expected);
  assert.equal(result, column(x, lo, hi));
  assert.equal(base, column(x, lo, lo));
}
console.log("weighted pairing rates, missing skills, negative gains and JUST windows OK");
