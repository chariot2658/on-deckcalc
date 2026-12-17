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
    }
    if (score >= 0) {
      const q = 0.996;
      const base = score / q;
      assert.deepEqual(table.at(q, base), th.map((rows) => rows.find(([, req]) => req <= 0 || req / base <= q)?.[0] ?? -1));
    }
    checked++;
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
