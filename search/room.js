// Search helpers for multiplayer rooms. No state is shared between searches.
(function (root, api) {
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.deckRoom = api;
})(typeof self !== "undefined" ? self : this, (function () {
  "use strict";

  // One song's room ranks at all possible scores. The charts of a song share their room thresholds.
  function roomRanks(levels, thresholds) {
    // thresholds[j] is ordered by descending rank. Several ranks can need zero own score.
    const cuts = [...new Set(thresholds.flatMap((th) => th.map(([, req]) => req)))].sort((a, b) => a - b);
    const ranks = [-Infinity, ...cuts].map((score) => thresholds.map((th) => {
      for (const [r, req] of th) if (req <= score) return r;
      return -1;
    }));

    // The random-song payoff compares scores directly. A chosen chart compares the required share
    // (req / base) to a quantile. Keep the division in that case to preserve ties at rounding boundaries.
    function at(score, base) {
      let lo = 0;
      let hi = cuts.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const req = cuts[mid];
        if (base === undefined ? req <= score : req <= 0 || req / base <= score) lo = mid + 1;
        else hi = mid;
      }
      return ranks[lo];
    }

    function payoff(score, values, bound) {
      const row = at(score);
      let sum = 0;
      // Sum in opponent order, including repeated ranks, just like the direct calculation.
      for (let j = 0; j < row.length; j++) {
        let rank = row[j];
        if (rank < 0) {
          if (!bound) continue;
          const th = thresholds[j];
          rank = th[th.length - 1][0];
        }
        sum += levels[j][1] * values[rank];
      }
      return sum;
    }
    // First score at which the weighted room payoff can reach a candidate.
    // Check all steps so this does not rely on rewards increasing with rank.
    function minimum(values, floor) {
      if (floor <= 0) return 0;
      for (let i = 0; i < cuts.length; i++) {
        const row = ranks[i + 1];
        let sum = 0;
        for (let j = 0; j < row.length; j++) if (row[j] >= 0) sum += levels[j][1] * values[row[j]];
        if (sum >= floor) return cuts[i];
      }
      return Infinity;
    }
    return { at, payoff, minimum };
  }

  // For each pairing, sum positive rates by song group, with the total in the last entry.
  // Many lineups share exactly the same measured snap skill and support arrays for one snap even when
  // their other snaps differ. Cache those columns individually, rather than whole group x snap matrices.
  function weightedPairs(indices, groups, nGroups, weights, just) {
    const bySkill = new Map();
    return (measured, lo, hi) => {
      let bySupport = bySkill.get(measured);
      if (!bySupport) bySkill.set(measured, bySupport = new Map());
      let base = bySupport.get(lo);
      if (!base) {
        const sums = new Float64Array(nGroups + 1);
        for (let k = 0; k < indices.length; k++) {
          const i = indices[k];
          const x = measured ? measured[i] : 0;
          const r = lo ? x + lo[i] : x;
          if (r > 0) sums[groups[k]] += weights[k] * r;
        }
        for (let g = 0; g < nGroups; g++) sums[nGroups] += sums[g];
        bySupport.set(lo, base = { sums, raised: new Map() });
      }
      if (hi === lo) return base.sums;
      if (!base.raised.has(hi)) {
        // Keep the original summation order. A window raises the bound only if the gain is positive.
        let sums = base.sums;
        for (const k of just) {
          const i = indices[k];
          const x = measured ? measured[i] : 0;
          const r = lo ? x + lo[i] : x;
          const h = hi ? x + hi[i] : x;
          const d = Math.max(0, r, h) - Math.max(0, r);
          if (d > 0) {
            if (sums === base.sums) sums = sums.slice();
            sums[groups[k]] += weights[k] * d;
            sums[nGroups] += weights[k] * d;
          }
        }
        base.raised.set(hi, sums);
      }
      return base.raised.get(hi);
    };
  }

  return { roomRanks, weightedPairs };
})());
