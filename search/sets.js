// Immutable, song-independent member combinations. The caller owns the scratch arrays for each search.
(function (root, build) {
  if (typeof module !== "undefined" && module.exports) module.exports = build;
  else root.deckMemberSets = build;
})(typeof self !== "undefined" ? self : this, (function () {
  "use strict";

  function* combinations(n, k, start = 0, prefix = []) {
    if (prefix.length === k) {
      yield prefix;
      return;
    }
    for (let i = start; i <= n - (k - prefix.length); i++) yield* combinations(n, k, i + 1, prefix.concat([i]));
  }

  // Character order and card order both break ties. Reuse the five-index buffer only within the callback.
  function forEachSet(lists, visit) {
    const v = [0, 0, 0, 0, 0];
    for (const [a, b, c, d, e] of combinations(lists.length, 5)) {
      const A = lists[a], B = lists[b], C = lists[c], D = lists[d], E = lists[e];
      for (let i = 0; i < A.length; i++) {
        v[0] = A[i];
        for (let j = 0; j < B.length; j++) {
          v[1] = B[j];
          for (let k = 0; k < C.length; k++) {
            v[2] = C[k];
            for (let l = 0; l < D.length; l++) {
              v[3] = D[l];
              for (let p = 0; p < E.length; p++) {
                v[4] = E[p];
                visit(v);
              }
            }
          }
        }
      }
    }
  }

  const last = new WeakMap();
  const MAX_BYTES = 128 * 1024 * 1024;
  return function memberSets(master, charLists, ptOf, itOf, gOf, LT) {
    // Index-only data depend on these exact arrays, never on card identity or a subset of the charts.
    // Re-check them AFTER pruning on each request. Drop old buffers before allocating a different roster.
    const N = ptOf.length;
    const key = JSON.stringify([charLists, ptOf, itOf, gOf, Array.from(LT)]);
    if (last.get(master)?.key === key) return last.get(master).data;
    last.delete(master);

    // In the counting pass group equal bonuses within one character. The first representative
    // preserves bucket insertion order. The filling pass still enumerates every card in order.
    const copies = new Uint32Array(N);
    const classes = charLists.map((list) => {
      const first = new Map();
      for (const i of list) {
        const bonus = ptOf[i] * 1e7 + itOf[i];
        if (!first.has(bonus)) first.set(bonus, i);
        copies[first.get(bonus)]++;
      }
      return [...first.values()];
    });
    const bucketOf = new Map(); // pt * 1e7 + it -> bucket
    const bPt = [];
    const bIt = [];
    const bCount = [];
    let nSets = 0;
    forEachSet(classes, (vs) => {
      const pt = ptOf[vs[0]] + ptOf[vs[1]] + ptOf[vs[2]] + ptOf[vs[3]] + ptOf[vs[4]];
      const it = itOf[vs[0]] + itOf[vs[1]] + itOf[vs[2]] + itOf[vs[3]] + itOf[vs[4]];
      const key = pt * 1e7 + it;
      let b = bucketOf.get(key);
      if (b === undefined) {
        b = bPt.length;
        bucketOf.set(key, b);
        bPt.push(pt);
        bIt.push(it);
        bCount.push(0);
      }
      const count = copies[vs[0]] * copies[vs[1]] * copies[vs[2]] * copies[vs[3]] * copies[vs[4]];
      bCount[b] += count;
      nSets += count;
    });
    const B = bPt.length;
    const bStart = new Int32Array(B);
    const bEnd = new Int32Array(B);
    for (let b = 1; b < B; b++) bStart[b] = bStart[b - 1] + bCount[b - 1];
    bEnd.set(bStart);
    const setV = N > 256 ? new Uint16Array(nSets * 5) : new Uint8Array(nSets * 5);
    const setSU = new Int32Array(nSets);
    // With one bucket (including every score search), the set index already
    // is the tie order. Avoid storing another four bytes per set.
    const setEnum = B > 1 ? new Int32Array(nSets) : null;
    let nEnum = 0;
    forEachSet(charLists, (vs) => {
      let s;
      if (setEnum) {
        const pt = ptOf[vs[0]] + ptOf[vs[1]] + ptOf[vs[2]] + ptOf[vs[3]] + ptOf[vs[4]];
        const it = itOf[vs[0]] + itOf[vs[1]] + itOf[vs[2]] + itOf[vs[3]] + itOf[vs[4]];
        s = bEnd[bucketOf.get(pt * 1e7 + it)]++;
        setEnum[s] = nEnum++;
      } else s = bEnd[0]++;
      let lt = 0;
      for (let L = 0; L < 5; L++) {
        const r = vs[L] * N;
        const x = LT[r + vs[0]] + LT[r + vs[1]] + LT[r + vs[2]] + LT[r + vs[3]] + LT[r + vs[4]];
        if (x > lt) lt = x;
      }
      setSU[s] = lt + gOf[vs[0]] + gOf[vs[1]] + gOf[vs[2]] + gOf[vs[3]] + gOf[vs[4]];
      for (let i = 0; i < 5; i++) setV[s * 5 + i] = vs[i];
    });
    // Max over sets of max over leaders = max over leaders of max over sets.
    // Once the leader is fixed, each slot contributes independently. Descending k
    // prevents choosing two cards of one character. Include the zero leader term
    // used by setSU when any signed leader entries could make every sum negative.
    const bonuses = ptOf.map((pt, i) => pt * 1e7 + itOf[i]);
    const firstLeader = LT.some((v) => v < 0) ? -1 : 0;
    function bucketMax(fNo) {
      const max = new Float64Array(B).fill(-Infinity);
      for (let leader = firstLeader; leader < N; leader++) {
        const value = (i) => fNo[i] + gOf[i] + (leader < 0 ? 0 : LT[leader * N + i]);
        const dp = Array.from({ length: 6 }, () => new Map());
        if (leader < 0) dp[0].set(0, 0);
        else dp[1].set(bonuses[leader], value(leader));
        for (const list of charLists) {
          if (list.includes(leader)) continue;
          for (let k = 4; k >= 0; k--) {
            const next = dp[k + 1];
            for (const i of list) {
              const gain = value(i);
              for (const [bonus, power] of dp[k]) {
                const key = bonus + bonuses[i];
                const p = power + gain;
                if (p > (next.get(key) ?? -Infinity)) next.set(key, p);
              }
            }
          }
        }
        for (const [key, p] of dp[5]) {
          const b = bucketOf.get(key);
          if (p > max[b]) max[b] = p;
        }
      }
      return max;
    }
    const data = { bPt, bIt, B, bStart, bEnd, setV, setSU, setEnum, nSets, bucketMax };
    if (setV.byteLength + setSU.byteLength + (setEnum ? setEnum.byteLength : 0) <= MAX_BYTES) last.set(master, { key, data });
    return data;
  };
})());
