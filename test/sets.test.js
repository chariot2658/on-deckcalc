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
