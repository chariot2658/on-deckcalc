// The initial score bound must never reject a feasible snap assignment, even at an exact tie.
const assert = require("node:assert/strict");
const { chartBound, chartRefinement, roomBound, addBest, powerHead, powerBins, rankIndex, rankFactor, walk } = require("../search/score.js");
let seed = 568;
function rand(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor(seed / 4294967296 * n);
}

// (F + P) * rate can exceed F * rate + P * rate by one ULP. An
// exactly tied deck still gets to compete on power and enumeration order.
{
  const vs = [0, 1, 2, 3, 4], power = new Map(vs.map((v) => [v, [1]]));
  const low = new Map(vs.map((v) => [v, [0]])), win = vs.map(() => [0]);
  for (const windows of [null, { K: 0, hostOf: () => false }]) for (let i = 1; i <= 200; i++) {
    const F = 100000 + i, rate = 1 + i / 237;
    const refine = chartRefinement({
      snapCount: 1, share: 1, power, rates: () => low, windows, baseRate: () => rate,
      prepare: () => ({ vs, basePower: F, maxPower: F + 1, win }),
    });
    const tie = (F + 1) * rate;
    const state = refine.start(0);
    while (!refine.done(state)) refine.step(0, state, tie);
    assert.ok(refine.key(state) >= tie, "refinement must preserve a tie at " + i);
  }
}

// Sorted addition order matters when several subsets have the same bound.
{
  const inputs = [-Infinity, -1e50, -Number.MIN_VALUE, 0, 1 / 7, 1e-12, 1, 2 ** 53];
  const check = (values) => {
    if (values.length < 5) {
      for (const x of inputs) check([...values, x]);
      return;
    }
    const sorted = values.slice().sort((a, b) => b - a);
    let expected = 12.25;
    for (let k = 0; k <= 5; k++) {
      if (k) expected += sorted[k - 1];
      assert.equal(addBest(12.25, k, ...values), expected);
    }
  };
  check([]);
}

const cards = Array.from({ length: 10 }, (_, i) => ({ comboCount: ["a", "b", null, "alias", "c"][i % 5] }));
const keys = ["a", "b", "c"];
const aliases = new Map([...keys.map((x) => [x, x]), ["alias", "a"]]);
const sets = [];
function enumerate(first, ids) {
  if (ids.length === 5) return sets.push(ids);
  for (let i = first; i < cards.length; i++) enumerate(i + 1, [...ids, i]);
}
enumerate(0, []);
const setV = Uint8Array.from(sets.flat());
const counts = new Map();
const keyOf = (ids) => ids.map((i) => aliases.get(cards[i].comboCount)).filter(Boolean).sort().join(",");
for (const ids of sets) counts.set(keyOf(ids), [null, [0, 2].map((i) => ({ i, d: rand(45) - 22 }))]);
const parts = new Map(cards.map((card) => [card, Float64Array.from({ length: 8 }, () => rand(126) / 1000)]));
const chart = { r0: [0.83, 1, 2.43] };
const lookup = rankIndex(cards, setV, keys, aliases, counts);
const factor = rankFactor(cards, setV, lookup, chart, 1, 12.3, (v) => parts.get(v));
for (const [s, ids] of sets.entries()) {
  const sum = (base, i) => ids.reduce((acc, n) => acc + parts.get(cards[n])[4 + i], base);
  const num = counts.get(keyOf(ids))[1].reduce((acc, { i, d }) => acc + d / 100 * sum(chart.r0[i], i), 0);
  assert.equal(factor(s), 1 + num / sum(12.3, 3));
}
assert.equal(rankFactor(cards, setV, lookup, null)(0), 1);
assert.equal(rankIndex(cards, setV, Array(21), aliases, counts), null);
assert.equal(rankFactor(cards, setV, null, chart), null);
const many = [...keys, ...Array.from({ length: 17 }, (_, i) => "unused" + i)].reverse();
const large = rankIndex(cards, setV, many, aliases, counts);
sets.forEach((ids, s) => assert.equal(large(s), counts.get(keyOf(ids))));

let checked = 0, withRequired = 0;
for (let t = 0; t < 40; t++) {
  const n = t % 7;
  const row = (fn) => Float64Array.from({ length: n }, (_, j) => fn(j));
  const table = (fn) => new Map(cards.map((v) => [v, row(fn)]));
  const powers = table(() => rand(300));
  const masks = new Map(cards.map((v) => [v, rand(4)]));
  const wins = new Map(cards.map((v) => [v, new Set(Array.from(row((j) => j)).filter(() => rand(3) === 0))]));
  const skill = Float64Array.from(cards, () => rand(100) / 50);
  const gains = Array.from({ length: 4 }, () => Array.from({ length: 6 }, () => table(() => (rand(200) - 50) / 100)));
  const windows = t % 3 ? {
    K: 5, hostOf: (v) => wins.get(v), dp: Array.from({ length: 6 }, (_, k) => [k / 100]),
    ds: (v, k) => [masks.get(v) * k / 50],
  } : null;
  const scale = 0.001 + rand(100) / 10000;
  const opts = {
    cards, setV, power: (v) => powers.get(v), scale, share: 0.98, rate: 12.3, skill,
    pairs: (type, k) => gains[type][k], windows, boostMask: (v) => masks.get(v), factor,
  };
  const maxSnap = cards.map((v) => Math.max(0, ...powers.get(v)));
  const bound = chartBound({ ...opts, maxSnap });
  const one = { ...opts, basePower: Float64Array.from(cards, () => rand(300)) };
  const two = {
    ...opts, rate: 9.7, share: 0.57, scale: scale * 1.3, windows: null,
    basePower: Float64Array.from(cards, () => rand(500)),
  };
  const caps = sets.map((_, s) => [factor(s), 1.2]);
  const room = roomBound([one, two], (s) => caps[s]);
  const fixedRank = roomBound([one, two], null);
  // A static combo protector can only occupy a non-window slot. Exclude
  // ineligible hosts (including marked pairs) independently in the oracle.
  const reserved = { index: 0, allowed: cards.map((v, i) => !!n && i % 4 === 0 && !(windows && wins.get(v).has(0))) };
  const forced = n ? chartBound({ ...opts, maxSnap, reserved }) : null;
  const jointForced = n ? roomBound([{ ...one, reserved }, { ...two, reserved }], (s) => caps[s]) : null;
  // Reuse the exhaustive assignments below to check each intermediate
  // bound, not just the initial heap key. Exercise the fixed support too.
  const refine = chartRefinement({
    snapCount: n, power: powers, share: opts.share,
    rates: (type, k = 0) => gains[type][k],
    baseRate: (vs) => vs.reduce((x, v) => x + skill[cards.indexOf(v)], opts.rate),
    windows: windows && {
      K: windows.K, hostOf: (v) => wins.get(v).size > 0,
      setAt: (vs, k) => ({ d: [vs.reduce((x, v) => x + windows.ds(v, k)[0], windows.dp[k][0])], prof: k }),
    },
    prepare: (input) => input,
  });
  function lowestKey(input) {
    const state = refine.start(input);
    let key = refine.key(state);
    while (!refine.done(state)) {
      refine.step(input, state, -Infinity);
      key = Math.min(key, refine.key(state));
    }
    return key;
  }
  for (let s = 0; s < sets.length; s += 29) {
    const ids = sets[s];
    const type = ids.reduce((a, i) => a | masks.get(cards[i]), 0);
    const F = 1000 + rand(1000);
    const upper = bound(s, F);
    const binPower = ids.reduce((p, id) => p + maxSnap[id], F);
    assert.ok(bound.bin(binPower) * factor(s) >= upper, "whole-bin limit must cover each initial bound");
    const input = {
      vs: ids.map(i => cards[i]), basePower: F, maxPower: binPower, boost: type,
      win: ids.map(i => row(j => Number(wins.get(cards[i]).has(j)))),
    };
    const refined = lowestKey(input);
    const required = n && lowestKey({ ...input, fixed: {
      required: Array.from({ length: n }, (_, j) => j === 0),
      allowed: ids.map(i => row(j => Number(j !== 0 || reserved.allowed[i]))),
    } });
    if (n && !ids.some(i => reserved.allowed[i])) assert.equal(required, -Infinity);
    const joint = room(s, F), fixed = fixedRank(s, F);
    const f1 = n && forced(s, F), f2 = n && jointForced(s, F);
    if (n) {
      assert.ok(f1 <= upper && f2 <= joint);
      assert.ok(forced.bin(binPower) * factor(s) >= f1);
      if (!ids.some((j) => reserved.allowed[j])) assert.ok(f1 === -Infinity && f2 === -Infinity);
    }
    const first = ids.reduce((x, id) => x + one.basePower[id], 0);
    const second = ids.reduce((x, id) => x + two.basePower[id], 0);
    const pick = [];
    function assign(slot, used, p, k) {
      if (slot === 5) {
        let rate = 12.3 + (k ? windows.dp[k][0] : 0);
        let other = two.rate;
        ids.forEach((i, j) => {
          const v = cards[i];
          other += skill[i] + (pick[j] < 0 ? 0 : gains[type][0].get(v)[pick[j]]);
          rate += skill[i] + (k ? windows.ds(v, k)[0] : 0);
          if (pick[j] >= 0) rate += gains[type][k].get(v)[pick[j]];
        });
        assert.ok(upper >= p * rate * 0.98 * factor(s));
        assert.ok(refined >= p * rate * opts.share - 1e-9);
        const a = (p + first) * rate * one.share, b = (p + second) * other * two.share;
        assert.ok(joint >= a * factor(s) + b * 1.2);
        assert.ok(fixed >= a + b);
        if ((used & 1) && reserved.allowed[ids[pick.indexOf(0)]]) {
          assert.ok(f1 >= p * rate * 0.98 * factor(s));
          assert.ok(required >= p * rate * opts.share - 1e-9);
          assert.ok(f2 >= a * factor(s) + b * 1.2);
          withRequired++;
        }
        checked++;
        return;
      }
      pick[slot] = -1;
      assign(slot + 1, used, p, k);
      const card = cards[ids[slot]];
      for (let j = 0; j < n; j++) {
        if (used & (1 << j)) continue;
        pick[slot] = j;
        assign(slot + 1, used | (1 << j), p + powers.get(card)[j], k + (windows && wins.get(card).has(j) ? 1 : 0));
      }
    }
    assign(0, 0, F, 0);
  }
}
assert.ok(withRequired > 5000);
console.log("required non-window snap bounded", withRequired);
// Use an independent sorted queue so the test exercises only the walker's ordering and cutoffs.
class Queue {
  constructor(before) { this.before = before; this.a = []; }
  get size() { return this.a.length; }
  top() { return this.a[0]; }
  pop() { return this.a.shift(); }
  push(x) {
    let pos = this.a.length;
    while (pos && this.before(x, this.a[pos - 1])) pos--;
    this.a.splice(pos, 0, x);
  }
}
for (const n of [0, 1, 64, 65, 193]) {
  for (const tied of [false, true]) {
    // Two non-empty bins separated by an empty bin, with either implicit or reversed enumeration order.
    const order = Int32Array.from({ length: 2 * n }, (_, i) => i);
    for (const original of [order.slice().reverse(), null]) {
      const scores = order.map((s) => tied ? 20 : rand(20) + (s < n ? 0 : 5));
      const bins = { order, start: [0, n, n, 2 * n], max: [20, -Infinity, 25] };
      const sorted = [...order].sort((a, b) => scores[b] - scores[a] || (original ? original[a] - original[b] : a - b));
      const expected = sorted.filter((s) => sorted.length < 7 || scores[s] >= scores[sorted[6]]);
      for (const initial of [null, (s) => tied ? 20 : scores[s] + s % 8]) {
        const got = [];
        const threshold = () => got.length < 7 ? -Infinity : scores[got[6]];
        const refine = {
          start: (s) => ({ score: scores[s], remaining: s % 3 }),
          done: (r) => !r.remaining,
          key: (r) => r.score + r.remaining,
          step: (s, r) => r.remaining--,
        };
        walk(Queue, bins, original, 1, initial, (s) => scores[s] + 4, refine, threshold, (s) => got.push(s));
        assert.deepEqual(got, expected);
      }
    }
  }
}
// Two different charts can reuse one partially filled counting sort. Force
// the second walk below the prepared bins and verify every index and tie.
{
  const n = 80000;
  const powers = new Int32Array(n), order = new Int32Array(n).fill(-1);
  const enumeration = Int32Array.from({ length: n }, (_, s) => n - 1 - s);
  const bins = powerBins(powers, order, (s) => (s * 271) % 32768, 32767);
  assert.equal(bins.hi, 32767);
  assert.ok(bins.low > 0 && order[0] === -1);
  const sorted = Array.from({ length: n }, (_, s) => s).sort((a, b) => powers[b] - powers[a] || b - a);
  for (const floor of [32760, 0, 32760]) {
    const got = [];
    const upper = (s) => powers[s];
    walk(Queue, bins, enumeration, 1, upper, upper, null, () => floor, (s) => got.push(s));
    assert.deepEqual(got, sorted.filter((s) => powers[s] >= floor));
    if (floor === 0) assert.equal(bins.low, 0);
    else if (bins.low) assert.equal(order[0], -1);
  }
  const stable = sorted.sort((a, b) => (powers[a] >> 3) - (powers[b] >> 3) || a - b);
  assert.deepEqual([...order], stable);
  // Reuse buffers with different scales and identical powers.
  const equal = powerBins(powers, order, () => 4096, 4096);
  assert.equal(equal.max[2048], 4096);
  assert.ok(order.every((s, i) => s === i));
}
// A coarse list shared by multiple music types. The first chart stops
// early, the next walks into the deferred range while blocks from above
// that range are still on the heap. All indices and ties must survive.
{
  const n = 200000;
  const powers = new Int32Array(n), order = new Int32Array(n).fill(-1);
  const upper = (s) => (s * 271) % 32768;
  const head = powerHead(powers, upper, 32767);
  assert.ok(head && head.ids.length >= 65536 && head.ids.length < n / 2);
  const ids = Array.from({ length: n }, (_, s) => s);
  assert.deepEqual([...head.ids], ids.filter((s) => upper(s) >= head.cut));
  // Different bin widths for the global and the group pass.
  const power = (s) => upper(s) - (s % 5) * 3;
  const bins = powerBins(powers, order, power, 131071, head);
  assert.equal(bins.hi, 32767);
  const cut = bins.low * 32;
  const score = (s) => power(s) - (s % 7 ? 14000 : 0);
  for (const floor of [32000, cut - 80, cut]) {
    const got = [];
    walk(Queue, bins, null, 1, score, score, null, () => floor, (s) => got.push(s));
    const expected = ids.filter((s) => score(s) >= floor).sort((a, b) => score(b) - score(a) || a - b);
    assert.deepEqual(got, expected);
    if (floor === 32000) assert.ok(bins.low > 0);
    else assert.equal(bins.low, 0);
  }
  assert.deepEqual([...order], ids.slice().sort((a, b) => Math.max(0, power(a) >> 5) - Math.max(0, power(b) >> 5)));
  assert.deepEqual([...powers], ids.map(power));
  // No listed set high enough, or too many ties for a useful partition.
  assert.equal(powerBins(powers, order, (s) => upper(s) >> 2, 8191, head).hi, 8191);
  assert.equal(powerHead(powers, () => 999, 999), null);
}
console.log("rank factors", sets.length, "snap assignments bounded", checked, "score walk order OK");
