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
  return function memberSets(master, charLists, ptOf, itOf, gOf, LT, payoff = false) {
    // Index-only data depend on these exact arrays, never on card identity or a subset of the charts.
    // Re-check them AFTER pruning on each request. Drop old buffers before allocating a different roster.
    const N = ptOf.length;
    const key = JSON.stringify([charLists, ptOf, itOf, gOf, Array.from(LT), payoff]);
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
    for (let b = 0; b < B; b++) bEnd[b] = bStart[b] + bCount[b];
    const bonuses = ptOf.map((pt, i) => pt * 1e7 + itOf[i]);
    const allocate = (count, offset) => ({
      offset,
      setV: N > 256 ? new Uint16Array(count * 5) : new Uint8Array(count * 5),
      setSU: new Int32Array(count),
      setEnum: B > 1 ? new Int32Array(count) : null,
    });
    function upper(vs) {
      let lt = 0;
      for (let L = 0; L < 5; L++) {
        const r = vs[L] * N;
        const x = LT[r + vs[0]] + LT[r + vs[1]] + LT[r + vs[2]] + LT[r + vs[3]] + LT[r + vs[4]];
        if (x > lt) lt = x;
      }
      return lt + gOf[vs[0]] + gOf[vs[1]] + gOf[vs[2]] + gOf[vs[3]] + gOf[vs[4]];
    }
    function write({ setV, setSU, setEnum }, s, vs, rank, su = upper(vs)) {
      if (setEnum) setEnum[s] = rank;
      setSU[s] = su;
      for (let i = 0; i < 5; i++) setV[s * 5 + i] = vs[i];
    }
    // Max over sets of max over leaders = max over leaders of max over sets.
    // Once the leader is fixed, each slot contributes independently. Descending k
    // prevents choosing two cards of one character. Include the zero leader term
    // used by setSU when any signed leader entries could make every sum negative.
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
    const useBucketDP = nSets > 100000 && nSets > N * N * B * 3;
    const data = { bPt, bIt, B, bStart, bEnd, nSets, bucketMax, useBucketDP };
    // Payoff searches can reject entire bonus buckets using bucketMax. Keep
    // global set ids for the caches, but materialize only the buckets visited.
    // These buffers belong to this search and never enter the master cache.
    if (payoff && useBucketDP && B > 1 && nSets > 1000000) {
      // Index triples once per character suffix, preserving their nested
      // enumeration order. The first two slots determine exactly which
      // suffix bonus a bucket needs. Keep the original rank even for
      // triples in other buckets, since it breaks ties across buckets.
      const suffixes = new Map();
      const blocks = [];
      const prefixes = new Map();
      const shapes = new Map();
      let rank = 0;
      const size = charLists.length;
      for (const [a, b, c, d, e] of combinations(size, 5)) {
        const key = (c * size + d) * size + e;
        let tail = suffixes.get(key);
        if (!tail) {
          tail = { byBonus: new Map(), count: 0 };
          for (const x of charLists[c]) for (const y of charLists[d]) for (const z of charLists[e]) {
            const bonus = bonuses[x] + bonuses[y] + bonuses[z];
            let row = tail.byBonus.get(bonus);
            if (!row) tail.byBonus.set(bonus, row = []);
            row.push(x, y, z, tail.count++);
          }
          const shape = [...tail.byBonus.keys()].sort().join(",");
          if (!shapes.has(shape)) shapes.set(shape, shapes.size);
          tail.shape = shapes.get(shape);
          suffixes.set(key, tail);
        }
        const pair = a * size + b;
        let prefix = prefixes.get(pair);
        if (!prefix) {
          prefix = { cards: [], byTail: [] };
          for (const x of charLists[a]) for (const y of charLists[b]) {
            prefix.cards.push({ x, y, bonus: bonuses[x] + bonuses[y] });
          }
          prefixes.set(pair, prefix);
        }
        const pairs = prefix.byTail[tail.shape] ||= { bucket: -1, indices: [] };
        blocks.push({ prefix, tail, rank, pairs });
        rank += charLists[a].length * charLists[b].length * tail.count;
      }
      const loaded = [];
      // highF is constant for a search. Discard sets that cannot reach
      // this power even with each member's best music bonus. If another
      // song lowers the floor, append only the newly reachable interval.
      // Previously issued indices and original enumeration ties survive.
      let high;
      data.bucket = (b, highF = null, floor = -Infinity) => {
        const old = loaded[b];
        if (old && (!highF || floor >= old.floor)) return old;
        if (highF && !high) high = highF.map((f, i) => {
          let best = 0;
          for (let l = 0; l < N; l++) best = Math.max(best, LT[l * N + i]);
          return f + gOf[i] + best;
        });
        const limit = old ? old.floor : Infinity;
        const partial = highF && floor > -Infinity;
        let out = old || allocate(partial ? Math.min(512, bCount[b]) : bCount[b], bStart[b]);
        const target = bPt[b] * 1e7 + bIt[b];
        const vs = [0, 0, 0, 0, 0];
        let s = old ? old.size : 0;
        for (const block of blocks) {
          // Suffixes with the same available bonuses accept the very
          // same prefix indices. Preserve their original card order.
          const { tail, prefix, pairs } = block;
          if (pairs.bucket !== b) {
            pairs.bucket = b;
            pairs.indices.length = 0;
            for (let i = 0; i < prefix.cards.length; i++) {
              if (tail.byBonus.has(target - prefix.cards[i].bonus)) pairs.indices.push(i);
            }
          }
          for (const i of pairs.indices) {
            const { x, y, bonus } = prefix.cards[i];
            const row = tail.byBonus.get(target - bonus);
            const start = block.rank + i * tail.count;
            const left = partial ? floor - high[x] - high[y] : -Infinity;
            vs[0] = x;
            vs[1] = y;
            for (let t = 0; t < row.length; t += 4) {
              if (partial && high[row[t]] + high[row[t + 1]] + high[row[t + 2]] < left) continue;
              vs[2] = row[t];
              vs[3] = row[t + 1];
              vs[4] = row[t + 2];
              const su = upper(vs);
              if (highF) {
                const p = su + highF[x] + highF[y] + highF[vs[2]] + highF[vs[3]] + highF[vs[4]];
                if (p < floor || p >= limit) continue;
              }
              if (s === out.setSU.length) {
                const grown = allocate(Math.min(bCount[b], s * 2), bStart[b]);
                grown.setV.set(out.setV);
                grown.setSU.set(out.setSU);
                grown.setEnum.set(out.setEnum);
                out = grown;
              }
              write(out, s++, vs, start + row[t + 3], su);
            }
          }
        }
        out.size = s;
        out.floor = floor;
        loaded[b] = out;
        return out;
      };
      return data;
    }
    const flat = allocate(nSets, 0);
    const next = bStart.slice();
    let rank = 0;
    forEachSet(charLists, (vs) => {
      const b = B === 1 ? 0 : bucketOf.get(bonuses[vs[0]] + bonuses[vs[1]] + bonuses[vs[2]] + bonuses[vs[3]] + bonuses[vs[4]]);
      write(flat, next[b]++, vs, rank++);
    });
    Object.assign(data, flat);
    if (flat.setV.byteLength + flat.setSU.byteLength + (flat.setEnum?.byteLength || 0) <= MAX_BYTES) last.set(master, { key, data });
    return data;
  };
})());
