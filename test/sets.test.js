// Compare the production buffers and fixed-leader DP with a direct enumeration
// that never groups equal bonuses or drops dominated cards.
const assert = require("node:assert/strict");
const memberSets = require("../search/sets.js");
const master = {};
let seed = 421;
const rand = (n) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n);
for (let test = 0; test < 40; test++) {
  let n = 0;
  const chars = Array.from({ length: 5 + rand(4) }, () => Array.from({ length: 1 + rand(3) }, () => n++));
  const array = (limit) => Array.from({ length: n }, () => rand(limit));
  const pt = array(3), it = array(2), g = array(900), f = array(9000);
  if (test % 4 === 0) { pt.fill(0); it.fill(0); }
  const lt = Int32Array.from({ length: n * n }, () => rand(500) - (test % 2 ? 400 : 0));
  const build = () => memberSets(master, chars, pt, it, g, lt);
  const data = build();
  assert.equal(build(), data);
  const groups = new Map();
  let index = 0;
  function chooseCharacters(start, selected) {
    if (selected.length === 5) return enumerate(selected, []);
    for (let j = start; j < chars.length; j++) chooseCharacters(j + 1, [...selected, chars[j]]);
  }
  function enumerate(selected, ids) {
    if (ids.length < 5) {
      for (const id of selected[ids.length]) enumerate(selected, [...ids, id]);
      return;
    }
    const sum = (fn) => ids.reduce((s, i) => s + fn(i), 0);
    const key = [sum((i) => pt[i]), sum((i) => it[i])].join(",");
    if (!groups.has(key)) groups.set(key, []);
    const bound = Math.max(0, ...ids.map((l) => sum((i) => lt[l * n + i]))) + sum((i) => g[i]);
    groups.get(key).push({ ids, bound, power: bound + sum((i) => f[i]), index: index++ });
  }
  chooseCharacters(0, []);
  assert.equal(index, data.nSets);
  assert.equal(groups.size, data.B);
  assert.equal(data.setEnum === null, data.B === 1);
  const max = data.bucketMax(f);
  let b = 0, s = 0;
  for (const [key, sets] of groups) {
    assert.equal([data.bPt[b], data.bIt[b]].join(","), key);
    assert.equal(data.bStart[b], s);
    assert.equal(max[b], Math.max(...sets.map((x) => x.power)));
    for (const x of sets) {
      assert.equal(data.setEnum ? data.setEnum[s] : s, x.index);
      assert.equal(data.setSU[s], x.bound);
      assert.deepEqual(Array.from(data.setV.subarray(5 * s, 5 * s + 5)), x.ids);
      s++;
    }
    assert.equal(data.bEnd[b++], s);
  }
  lt[0]++;
  assert.notEqual(build(), data);
}
console.log("40 seeded rosters: exact bucket maxima, stable ordering and cache invalidation OK");

// Compare the large payoff path to the flat buffers checked above. Mix
// repeated bonuses, uneven list lengths and non-contiguous equal bonuses.
{
  let n = 0;
  const chars = Array.from({ length: 14 }, (_, i) => Array.from({ length: 3 + i % 3 }, () => n++));
  const pt = Array.from({ length: n }, (_, i) => i % 4 === 2 ? 1000 : 0);
  const it = Array.from({ length: n }, (_, i) => i % 4 === 1 ? 500 : 0);
  const g = Array.from({ length: n }, () => rand(10000));
  const lt = Int32Array.from({ length: n * n }, () => rand(800) - 300);
  const flat = memberSets(master, chars, pt, it, g, lt);
  const lazy = memberSets(master, chars, pt, it, g, lt, true);
  assert.ok(lazy.nSets > 1000000 && lazy.useBucketDP);
  assert.equal(lazy.setV, undefined, "no roster-wide buffers before a bucket is visited");
  for (const key of ["bStart", "bEnd", "bPt", "bIt", "nSets"]) assert.deepEqual(lazy[key], flat[key]);
  for (let b = flat.B - 1; b >= 0; b--) {
    const row = lazy.bucket(b);
    assert.equal(lazy.bucket(b), row);
    const lo = flat.bStart[b], hi = flat.bEnd[b];
    assert.equal(row.offset, lo);
    assert.deepEqual(row.setV, flat.setV.subarray(lo * 5, hi * 5));
    assert.deepEqual(row.setSU, flat.setSU.subarray(lo, hi));
    assert.deepEqual(row.setEnum, flat.setEnum.subarray(lo, hi));
  }
  assert.notEqual(memberSets(master, chars, pt, it, g, lt, true), lazy);
  const partial = memberSets(master, chars, pt, it, g, lt, true);
  const hiF = g.map(() => rand(700));
  const b = flat.bStart.findIndex((s, i) => flat.bEnd[i] - s > 60000);
  const power = (row, i) => row.setSU[i] + Array.from(row.setV.subarray(i * 5, i * 5 + 5)).reduce((p, v) => p + hiF[v], 0);
  let previous = [];
  for (const min of [44000, 37000, 0]) {
    const row = partial.bucket(b, hiF, min);
    const ids = [...row.setEnum.subarray(0, row.size)];
    assert.deepEqual(ids.slice(0, previous.length), previous, "existing ids remain valid on expansion");
    const wanted = [];
    for (let i = flat.bStart[b]; i < flat.bEnd[b]; i++) if (power(flat, i) >= min) wanted.push(flat.setEnum[i]);
    assert.equal(ids.length, wanted.length);
    ids.slice().sort((a, b) => a - b).forEach((id, i) => assert.equal(id, wanted[i]));
    assert.equal(partial.bucket(b), row);
    previous = ids;
  }
  console.log("deferred payoff buckets match all", flat.nSets, "flat sets in reverse bucket order");
}
