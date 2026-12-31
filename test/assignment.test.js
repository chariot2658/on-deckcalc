// Exhaustive oracle for the five-slot snap DP, including empty slots, tied rows and COMBO restrictions.
// This suite needs neither game data nor a replay engine.
const assert = require("node:assert/strict");
const { bestAssignment, bestAssignmentK, assignmentBoundK, snapStates } = require("../search/assignment.js");
let seed = 0x357519;
const rand = (n) => {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return Math.floor(n * seed / 2 ** 32);
};
let visited = 0;
const matrix = (n, f) => Array.from({ length: 5 }, (_, i) => Array.from({ length: n }, (_, j) => f(i, j)));

function enumerate(n, fn) {
  const pick = Array(5);
  function go(i, used) {
    if (i === 5) { visited++; fn(pick, used); return; }
    for (let j = -1; j < n; j++) {
      const bit = j < 0 ? 0 : 1 << j;
      if (used & bit) continue;
      pick[i] = j;
      go(i + 1, used | bit);
    }
  }
  go(0, 0);
}

const dominates = (a, b) => a.every((x, i) => x >= b[i]);
const summary = (front) => front.map((a) => a.join(",")).sort();
for (let t = 0; t < 60; t++) {
  const n = t % 10;
  const W = matrix(n, () => rand(23) - 8);
  const mk = matrix(n, () => t % 13 === 0 ? 0 : rand(2));
  const best = Array(6).fill(-Infinity);
  const constrained = Array(6).fill(-Infinity);
  const G = matrix(n, () => rand(8));
  const X = t % 3 === 0 ? null : matrix(n, () => rand(9) - 3);
  const pt = Array.from({ length: n }, () => t % 4 ? 0 : rand(3));
  const it = Array.from({ length: n }, () => t % 2 ? 0 : rand(5));
  const fixed = t % 3 === 1 && n ? {
    special: G[0].map((_, j) => j < 2),
    required: G[0].map((_, j) => j === 0),
    allowed: matrix(n, (i, j) => j > 1 || i === 2 || rand(2)),
  } : null;
  const score = (pick) => {
    const v = [0, 0, 0, 0];
    for (let i = 0; i < 5; i++) {
      const j = pick[i];
      if (j === -1) continue;
      v[0] += G[i][j];
      if (X) v[1] += X[i][j];
      v[2] += pt[j];
      v[3] += it[j];
    }
    return v;
  };
  let front = [];
  enumerate(n, (pick, used) => {
    let weight = 0, k = 0;
    for (let i = 0; i < 5; i++) if (pick[i] >= 0) {
      weight += W[i][pick[i]];
      k += mk[i][pick[i]];
    }
    best[k] = Math.max(best[k], weight);
    if (fixed && (!(used & 1) || pick.some((j, i) => j >= 0 && !fixed.allowed[i][j]))) return;
    constrained[k] = Math.max(constrained[k], weight);
    const v = score(pick);
    if (front.some((a) => dominates(a, v))) return;
    front = front.filter((a) => !dominates(v, a));
    front.push(v);
  });
  assert.equal(bestAssignment(W, n), Math.max(...best));
  for (const [k, value] of best.entries()) {
    assert.equal(bestAssignmentK(W, n, mk, k), value);
    assert.ok(assignmentBoundK(W, n, mk, k) >= value, "a feasible assignment exceeds the upper bound");
  }
  if (fixed) {
    assert.equal(bestAssignment(W, n, fixed), Math.max(...constrained));
    for (const [k, value] of constrained.entries()) {
      assert.equal(bestAssignmentK(W, n, mk, k, fixed), value);
      assert.ok(assignmentBoundK(W, n, mk, k, fixed) >= value);
    }
  }
  const cache = new WeakMap();
  const run = () => snapStates(G, pt, it, n, X, cache, null, fixed);
  const states = run();
  assert.deepEqual(run(), states, "cached front and tie order");
  const actual = states.map((st) => {
    const pick = Array(5).fill(-1);
    for (let p = st.pick; p; p = p.prev) {
      assert.equal(pick[p.i], -1);
      assert.ok(!pick.includes(p.j));
      if (fixed) assert.ok(fixed.allowed[p.i][p.j]);
      pick[p.i] = p.j;
    }
    if (fixed) assert.ok(pick.includes(0));
    assert.deepEqual(score(pick), [st.power, st.x, st.pt, st.it]);
    return score(pick);
  });
  assert.deepEqual(summary(actual), summary(front), "all and only non-dominated assignments remain");
}
// Check the exact representative for tied power and rate or item bonus. At most
// five columns means no column can be pruned by five better substitutes.
// Enumerate complete placements, first by final mask, then without using
// the last snap, then by ascending prior mask. No partial fronts or DP.
for (const items of [false, true]) for (let t = 0; t < 40; t++) {
  const n = 5, zero = Array(n).fill(0);
  const G = matrix(n, () => t ? rand(4) : 1);
  const bonuses = items ? zero.map(() => t ? rand(4) : 1) : zero;
  const X = items ? Array(5).fill(bonuses) : matrix(n, () => t ? rand(5) - 1 : 1);
  const special = zero.map((_, j) => t % 3 === 1 && (j === 0 || j === 4));
  const allowed = matrix(n, (i, j) => !special[j] || rand(2));
  const fixed = t % 3 === 1 ? { special, required: special, allowed } : null;
  const all = [];
  function place(j, mask, power, x, path) {
    if (j < 0) {
      if (!mask) all.push([power, x, path]);
      return;
    }
    if (!special[j]) place(j - 1, mask, power, x, path);
    for (let i = 4; i >= 0; i--) {
      if ((mask & (1 << i)) && allowed[i][j]) {
        place(j - 1, mask ^ (1 << i), power + G[i][j], x + X[i][j], path + i + j);
      }
    }
  }
  for (let mask = 0; mask < 32; mask++) place(n - 1, mask, 0, 0, "");
  all.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const expected = [];
  for (const a of all) if (!expected.length || a[1] > expected.at(-1)[1]) expected.push(a);
  const actual = snapStates(G, zero, bonuses, n, items ? null : X, null, null, fixed).map((st) => {
    let path = "";
    for (let p = st.pick; p; p = p.prev) path += String(p.i) + p.j;
    assert.equal(items ? st.x : st.it, 0);
    return [st.power, items ? st.it : st.x, path];
  });
  assert.deepEqual(actual, expected, "stable picks at ties, case " + t);
}

// Two weak required snaps share a single host, until another slot opens up.
{
  const weights = matrix(8, (i, j) => j < 6 ? 10 : -5);
  const mk = matrix(8, (i, j) => Number(j === 7));
  const required = weights[0].map((_, j) => j >= 6);
  const fixed = { required, special: required, allowed: matrix(8, (i, j) => j < 6 || i === 0) };
  assert.equal(bestAssignment(weights, 8, fixed), -Infinity);
  fixed.allowed[2][7] = true;
  assert.equal(bestAssignment(weights, 8, fixed), 20);
  assert.equal(bestAssignmentK(weights, 8, mk, 0, fixed), -Infinity);
  assert.equal(bestAssignmentK(weights, 8, mk, 1, fixed), 20);
  assert.ok(assignmentBoundK(weights, 8, mk, 1, fixed) >= 20);
}
// The unrestricted public-room path maintains fronts incrementally. A
// restriction with no marked columns runs the general layer-by-layer DP
// with exactly the same choices. Compare list order AND pick chains, not
// just the best value. Make some window profiles reachable in many ways.
for (let t = 0; t < 50; t++) {
  const n = 6 + rand(8);
  const G = matrix(n, () => t ? rand(6) : 1);
  const X = matrix(n, () => t ? (rand(6) - 2) / 7 : 1);
  const zero = Array(n).fill(0);
  const items = zero.map(() => t % 5 ? rand(4) : 0);
  const windows = matrix(n, (_, j) => j < 3 ? rand(3) : 0);
  const profiles = Array.from({ length: 7 }, (_, k) => ({ key: String(k) }));
  const rows = profiles.map(() => matrix(n, () => (rand(6) - 2) / 7));
  const jd = t % 3 === 1 ? null : {
    wins: (i, j) => windows[i][j],
    add: (p, w) => profiles[(p ? Number(p.key) : 0) + w],
    Xof: (p) => rows[Number(p.key)],
  };
  const run = (profile, fixed) => snapStates(G, zero, items, n, X, null, profile, fixed);
  const original = run(jd, { required: zero, special: zero });
  assert.deepEqual(run(jd), original, "public-room fronts and ties");
  if (jd) {
    const keep = (a) => a.prof && Number(a.prof.key) % 2 === 1;
    assert.deepEqual(run({ ...jd, reaches: keep }), original.filter(keep), "whole profiles only");
    assert.deepEqual(run({ ...jd, reaches: () => false }), []);
  }
}

// A required conversion snap may also be a JUST window. The fast two-phase
// path must not keep the higher-power state that skipped it.
{
  const G = matrix(6, (_, j) => j ? 10 : 1), X = matrix(6, () => 0);
  const zero = Array(6).fill(0), required = [256, 0, 0, 0, 0, 0];
  const fixed = { special: required, required, allowed: matrix(6, () => true) };
  const jd = {
    anyWin: [true], wins: (_, j) => !j, add: () => 1, Xof: () => X, hiOf: () => X,
    lin: () => ({ a: 1, b: 1, c: 1 }), value: (s) => 1 + s.power, floor: -Infinity,
  };
  const result = snapStates(G, zero, zero, 6, X, null, jd, fixed);
  assert.ok(result.length && result.every((s) => s.prof === 1));
  assert.equal(Math.max(...result.map(s => s.power)), 41);
  assert.equal(bestAssignment(G, 6, fixed), 41);
  const marks = matrix(6, () => 0);
  assert.equal(assignmentBoundK(G, 6, marks, 0, fixed), 41);
  assert.deepEqual(snapStates(G, zero, zero, 6, X, null, { ...jd, floor: 43 }, fixed), []);
}

const none = matrix(1, () => 0);
assert.deepEqual(snapStates(none, [0], [0], 1, null, null, null,
  { special: [true], required: [true], allowed: none }), [], "an unusable required snap makes a branch infeasible");
console.log(visited, "snap assignments: marked counts, admissible bounds, restrictions and Pareto fronts OK");
