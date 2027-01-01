// Single-chart and shared-team score bounds. Keep the hot path on the five indices of a member set.
(function (root, create) {
  if (typeof module !== "undefined" && module.exports) module.exports = create(require("./assignment.js"));
  else root.deckScore = create(root.deckAssignment);
})(typeof self !== "undefined" ? self : this, function (assignment) {
  "use strict";
  const { assignmentBoundK, bestAssignmentK, bestAssignment } = assignment;

  // Every feasible multiset has already been played on the COMBO timeline. A base-six digit per
  // skill counts its occurrences in five slots. For more skills use the caller's general lookup.
  function rankIndex(cards, setV, keys, aliases, counts) {
    if (keys.length > 20) return null;
    const digits = new Map(keys.map((k, i) => [k, 6 ** i]));
    const code = Float64Array.from(cards, (v) => digits.get(aliases.get(v.comboCount)) || 0);
    const rows = new Map();
    for (const [key, byChart] of counts) {
      let id = 0;
      if (key) for (const k of key.split(",")) id += digits.get(k);
      rows.set(id, byChart);
    }
    return (s) => {
      const o = 5 * s;
      return rows.get(code[setV[o]] + code[setV[o + 1]] + code[setV[o + 2]] + code[setV[o + 3]] + code[setV[o + 4]]);
    };
  }

  function rankFactor(cards, setV, lookup, chart, ci, perPower, partsOf) {
    if (!chart) return () => 1;
    if (!lookup) return null;
    const parts = [0, 1, 2, 3].map((i) => Float64Array.from(cards, (v) => partsOf(v)[ci * 4 + i]));
    return (s) => {
      const o = 5 * s;
      const a = setV[o], b = setV[o + 1], c = setV[o + 2], d = setV[o + 3], e = setV[o + 4];
      const ranges = lookup(s)[ci];
      // Match the order of the per-member additions in the general rank calculation.
      const p = parts[3];
      const den = perPower + p[a] + p[b] + p[c] + p[d] + p[e];
      let num = 0;
      for (let j = 0; j < ranges.length; j++) {
        const row = ranges[j];
        if (!row.d) continue;
        const x = parts[row.i];
        num += (row.d / 100) * (chart.r0[row.i] + x[a] + x[b] + x[c] + x[d] + x[e]);
      }
      return den > 0 ? Math.max(0, 1 + num / den) : 1;
    };
  }

  // At any positive scale L, power * rate <= (L * power + rate)^2 / (4 * L).
  // For k windows each slot may take its best pairing separately. A window must be counted
  // in precisely k slots, so add the k largest gains from switching to a window. Ignoring
  // collisions between slots is optimistic. The exact assignment and score are still evaluated later.
  function pairingRows({ cards, power, scale, rate, skill, pairs, windows, reserved, index = 0 }) {
    const n = cards.length;
    const K = windows ? windows.K : 0;
    const profiles = [];
    const prepare = (type) => {
      const lo = pairs(type, 0);
      const levels = [];
      for (let k = 0; k <= K; k++) {
        const hi = k ? pairs(type, k) : lo;
        const off = new Float64Array(n);
        const diff = new Float64Array(n);
        const loss = reserved ? new Float64Array(n) : null;
        for (let i = 0; i < n; i++) {
          const v = cards[i];
          const g = power(v), x = lo.get(v), y = hi.get(v);
          const win = windows && windows.hostOf(v);
          let best = 0;
          let on = -Infinity;
          for (let j = 0; j < g.length; j++) {
            const val = scale * g[j] + Math.max(0, x[j], y[j]);
            if (win && win.has(j)) on = Math.max(on, val);
            else best = Math.max(best, val);
          }
          off[i] = best + skill[i] + (k ? windows.ds(v, k)[index] : 0);
          diff[i] = on - best;
          // A reserved non-window snap occupies one eligible slot. The least
          // loss across all five is optimistic even if that slot took a window
          // in the unconstrained bound. A later DP enforces the exact assignment.
          if (loss) {
            const j = reserved.index;
            const forced = scale * g[j] + Math.max(0, x[j], y[j]);
            loss[i] = reserved.allowed[i] ? Math.max(0, best - forced) : Infinity;
          }
        }
        levels.push({ base: rate + (k ? windows.dp[k][index] : 0), off, diff, loss });
      }
      return levels;
    };
    return (type) => profiles[type] || (profiles[type] = prepare(type));
  }

  // Add the k largest of five in descending order, including at a tie.
  // Merge two sorted pairs, then insert e, without reordering any sums.
  function addBest(z, k, a, b, c, d, e) {
    if (!k) return z;
    if (k === 1) return z + Math.max(a, b, c, d, e);
    const ab = Math.max(a, b), cd = Math.max(c, d);
    const x = Math.min(a, b), y = Math.min(c, d);
    const first = Math.max(ab, cd), last = Math.min(x, y);
    const u = Math.min(ab, cd), v = Math.max(x, y);
    const second = Math.max(u, v), third = Math.min(u, v);
    z += Math.max(first, e);
    z += Math.max(second, Math.min(first, e));
    if (k >= 3) z += Math.max(third, Math.min(second, e));
    if (k >= 4) z += Math.max(last, Math.min(third, e));
    if (k === 5) z += Math.min(last, e);
    return z;
  }

  function bestRate(setV) {
    return (s, levels) => {
      const o = 5 * s;
      const a = setV[o], b = setV[o + 1], c = setV[o + 2], d = setV[o + 3], e = setV[o + 4];
      let best = -Infinity;
      for (let k = 0; k < levels.length; k++) {
        const { base, off, diff, loss } = levels[k];
        let z = base + off[a] + off[b] + off[c] + off[d] + off[e];
        if (loss) {
          if (k === 5) continue;
          z -= Math.min(loss[a], loss[b], loss[c], loss[d], loss[e]);
        }
        if (k) z = addBest(z, k, diff[a], diff[b], diff[c], diff[d], diff[e]);
        if (z > best) best = z;
      }
      return best;
    };
  }

  function maskOf({ cards, setV, boostMask }) {
    const mask = Uint8Array.from(cards, boostMask);
    return (s) => {
      const o = 5 * s;
      return mask[setV[o]] | mask[setV[o + 1]] | mask[setV[o + 2]] | mask[setV[o + 3]] | mask[setV[o + 4]];
    };
  }

  function chartBound(options) {
    const { setV, scale, share, factor, maxSnap } = options;
    const typeOf = maskOf(options), rows = pairingRows(options), best = bestRate(setV);
    const bound = (s, f) => {
      const z = scale * f + best(s, rows(typeOf(s)));
      if (z === -Infinity) return -Infinity;
      // Allow for floating-point regrouping at a tie.
      return share * (z * z / (4 * scale)) * (factor ? factor(s) : 1) * (1 + 1e-9);
    };
    if (maxSnap) {
      // Bin power already gives each member its strongest snap. Subtract
      // that allowance from each joint rate/power term. For every k, take
      // the best k window slots and 5-k other slots (collisions allowed).
      // This bounds every set in the bin before reading any of its cards.
      const top = (values, n) => values.sort((a, b) => b - a).slice(0, n).reduce((a, b) => a + b, 0);
      let extra = -Infinity;
      for (let type = 0; type < 4; type++) {
        rows(type).forEach(({ base, off, diff, loss }, k) => {
          if (loss && k === 5) return;
          const a = Array.from(off, (x, i) => x - scale * maxSnap[i]);
          const b = k ? a.map((x, i) => x + diff[i]) : [];
          // Subtract only the smallest loss because the set bound above
          // permits the reserved slot and a window slot to coincide.
          const requiredLoss = loss ? Math.min(...loss) : 0;
          extra = Math.max(extra, base + top(a, 5 - k) + top(b, k) - requiredLoss);
        });
      }
      bound.bin = (power) => {
        const z = scale * power + extra;
        if (z === -Infinity) return -Infinity;
        return share * (z * z / (4 * scale)) * (1 + 2e-9);
      };
    }
    return bound;
  }

  // Refine one chart's bound with distinct snaps. For member power F, snap
  // power P and paired skill rate X, (F+P)(c+X) <= Fc + cP + (F+Pmax)X.
  // Each step handles one possible count of JUST-window snaps. At a fixed
  // count both power and skill gains are linear in the assignment.
  function chartRefinement({ snapCount, share, power, rates, windows, baseRate, prepare }) {
    // Only the numeric bounds and window profiles go into the heap. The
    // matrix belongs to this chart and never escapes an assignment call.
    const weights = Array.from({ length: 5 }, () => new Float64Array(snapCount));
    function fillWeights(vs, low, high, powerFactor, rateFactor) {
      for (let i = 0; i < vs.length; i++) {
        const v = vs[i], g = power.get(v), x = low.get(v), y = high.get(v);
        const row = weights[i];
        for (let j = 0; j < snapCount; j++) row[j] = powerFactor * g[j] + rateFactor * Math.max(0, x[j], y[j]);
      }
    }

    // Equivalent score formulas can round in opposite directions at a tie.
    const padded = (x) => Number.isFinite(x) ? x + Math.abs(x) * 1e-9 : x;
    function start(s) {
      const { vs, basePower, maxPower, boost, win, fixed } = prepare(s);
      const low = rates(boost);
      const base = baseRate(vs);
      const hosts = windows ? Math.min(windows.K, vs.filter(v => windows.hostOf(v)).length) : 0;
      const candidates = [];
      for (let count = 0; count <= hosts; count++) {
        const level = count ? windows.setAt(vs, count) : null;
        const rate = level ? base + level.d[0] : base;
        const profile = level && level.prof;
        let bound = Infinity;
        if (windows) {
          fillWeights(vs, low, profile ? rates(boost, profile) : low, rate, maxPower);
          bound = padded(share * (basePower * rate + assignmentBoundK(weights, snapCount, win, count, fixed)));
          if (bound === -Infinity) continue;
        }
        candidates.push({ count, rate, profile, bound });
      }
      candidates.sort((a, b) => b.bound - a.bound);
      return { candidates, i: 0, out: -Infinity };
    }

    function step(s, state, threshold) {
      const { count, rate, profile, bound } = state.candidates[state.i++];
      const floor = Math.max(state.out, threshold);
      if (bound < floor) return;
      const { vs, basePower, maxPower, boost, win, fixed } = prepare(s);
      const low = rates(boost), high = profile ? rates(boost, profile) : low;
      const assign = () => windows ? bestAssignmentK(weights, snapCount, win, count, fixed)
        : bestAssignment(weights, snapCount, fixed);
      fillWeights(vs, low, high, rate, maxPower);
      const linear = padded(basePower * rate + assign());
      if (linear === -Infinity || share * linear < floor) return;

      // For any k > 0, 4k(F+P)(c+X) <= (k(F+P)+c+X)^2. Choose k near
      // the deck's rate/power ratio, then maximise the inner sum exactly.
      let maxGain = 0;
      for (const v of vs) {
        const x = low.get(v), y = high.get(v);
        let best = 0;
        for (let j = 0; j < snapCount; j++) best = Math.max(best, x[j], y[j]);
        maxGain += best;
      }
      const k = (rate + maxGain) / maxPower;
      if (!(k > 0) || !Number.isFinite(k)) {
        state.out = Math.max(state.out, share * linear);
        return;
      }
      fillWeights(vs, low, high, k, 1);
      const base = k * basePower + rate;
      if (windows) {
        const cheap = base + assignmentBoundK(weights, snapCount, win, count, fixed);
        if (share * Math.min(linear, cheap * cheap / (4 * k) * (1 + 1e-9)) < floor) return;
      }
      const z = base + assign();
      const product = z * z / (4 * k);
      state.out = Math.max(state.out, share * Math.min(linear, padded(product)));
    }

    const done = (r) => r.i >= r.candidates.length;
    const key = (r) => done(r) ? r.out : Math.max(r.out, r.candidates[r.i].bound);
    return { start, step, key, done };
  }

  // A saved team keeps its five members, window hosts and leader across songs. For each k,
  // view the per-chart bounds before squaring as a vector. Its squared norm bounds the sum
  // of scores. The triangle inequality lets us add the norms of the leader term and five
  // slot vectors, allocating 1/5 of the chart base to each slot. Precompute those norms per
  // COMBO lineup and boost type. A song without JUST uses the same row for either host state.
  function roomBound(charts, capsOf) {
    const { cards, setV } = charts[0];
    const n = cards.length, K = Math.max(...charts.map((c) => c.windows ? c.windows.K : 0));
    const typeOf = maskOf(charts[0]), rows = charts.map(pairingRows), best = bestRate(setV);
    const cache = new Map();
    const prepare = (caps, type) => {
      const levels = Array.from({ length: K + 1 }, () => ({
        base: 0, off: new Float64Array(n), diff: new Float64Array(n), loss: charts[0].reserved ? new Float64Array(n) : null,
      }));
      let leader = 0;
      for (let i = 0; i < charts.length; i++) {
        const { share, scale, basePower } = charts[i];
        const weight = share * (caps ? caps[i] : 1) / (4 * scale);
        leader += weight * scale * scale;
        const byK = rows[i](type);
        for (let k = 0; k <= K; k++) {
          const row = byK[k] || byK[0];
          const { off, diff, loss } = levels[k];
          for (let j = 0; j < n; j++) {
            const x = scale * basePower[j] + row.base / 5 + row.off[j];
            off[j] += weight * x * x;
            // The reserved slot stays the same on every chart. First form
            // its vector norm, then compare it with the best ordinary norm.
            if (loss) {
              const forced = x - row.loss[j];
              if (forced === -Infinity) loss[j] = Infinity;
              else loss[j] += weight * forced * forced;
            }
            if (!k) continue;
            const y = byK[k] ? x + row.diff[j] : x;
            if (y === -Infinity) diff[j] = -Infinity;
            else diff[j] += weight * y * y;
          }
        }
      }
      for (const { off, diff, loss } of levels) for (let j = 0; j < n; j++) {
        off[j] = Math.sqrt(off[j]);
        if (loss && loss[j] !== Infinity) loss[j] = Math.max(0, off[j] - Math.sqrt(loss[j]));
        if (diff[j] !== -Infinity) diff[j] = Math.sqrt(diff[j]) - off[j];
      }
      return { leader: Math.sqrt(leader), levels };
    };
    return (s, leaderPower) => {
      const caps = capsOf ? capsOf(s) : null;
      if (!cache.has(caps)) cache.set(caps, []);
      const byType = cache.get(caps), type = typeOf(s);
      const terms = byType[type] || (byType[type] = prepare(caps, type));
      const z = terms.leader * leaderPower + best(s, terms.levels);
      return z === -Infinity ? -Infinity : z * z * (1 + 1e-9);
    };
  }

  const binShift = (limit) => Math.max(0, Math.ceil(Math.log2(Math.max(0, limit) + 1)) - 12);

  // Across many music types, make one list of sets whose optimistic power
  // could reach the top bins. Each slot may use its best bonus on *any* song.
  // Keep the original set order so that completing a sort cannot move a block
  // already on the heap. The size target affects only when we fall back.
  function powerHead(powers, upper, limit) {
    const n = powers.length, shift = binShift(limit);
    const counts = new Int32Array(4096);
    for (let s = 0; s < n; s++) {
      const p = upper(s);
      powers[s] = p;
      counts[Math.max(0, p >> shift)]++;
    }
    let b = counts.length, size = 0;
    const keep = Math.max(65536, n >>> 4);
    while (b && size < keep) size += counts[--b];
    if (!b || size >= n / 2) return null;
    const cut = b * 2 ** shift;
    const ids = new Int32Array(size);
    for (let s = 0, t = 0; s < n; s++) if (powers[s] >= cut) ids[t++] = s;
    return { ids, cut };
  }

  // Integer power bounds for one music type/tag group. Count and record the
  // exact maximum in one pass. Only scatter the highest bins into search
  // order up front. If a chart needs a lower bin, complete the same stable
  // counting sort once for the rest of the group. No bin is discarded.
  function powerBins(powers, order, powerAt, maxPower, head = null) {
    const n = powers.length, count = 4096;
    const shift = binShift(maxPower);
    // Round up to a whole bin. No unlisted set can reach this bin, and
    // recomputing the lower bins later leaves the top of 'order' unchanged.
    const floor = head ? Math.ceil(head.cut / (2 ** shift)) : 0;
    const cut = floor ? floor * 2 ** shift : -Infinity;
    const length = head ? head.ids.length : n;
    const start = new Int32Array(count + 1);
    const max = new Float64Array(count).fill(-Infinity);
    let hi = -Infinity, pending = n;
    for (let i = 0; i < length; i++) {
      const s = head ? head.ids[i] : i;
      const p = powerAt(s);
      powers[s] = p;
      if (p < cut) continue;
      const b = Math.max(0, p >> shift);
      start[b + 1]++;
      if (p > max[b]) max[b] = p;
      if (p > hi) hi = p;
      pending--;
    }
    if (head) {
      // The exact maximum is also used to scale the pair bound.
      if (hi === -Infinity) return powerBins(powers, order, powerAt, maxPower);
      start[floor] = pending;
      max[floor - 1] = cut - 1;
    }
    for (let b = 0; b < count; b++) start[b + 1] += start[b];
    const fill = start.slice(0, count);
    let low = head ? floor : count;
    const keep = Math.max(65536, n >>> 3);
    if (!head) {
      while (low && n - start[low] < keep) low--;
    }
    const scatter = low ? low * 2 ** shift : -Infinity;
    for (let i = 0; i < length; i++) {
      const s = head ? head.ids[i] : i;
      const p = powers[s];
      if (p >= scatter) order[fill[Math.max(0, p >> shift)]++] = s;
    }
    return {
      start, max, order, hi, low,
      complete() {
        if (!this.low) return;
        if (head) {
          const all = powerBins(powers, order, powerAt, maxPower);
          all.complete();
          start.set(all.start);
          max.set(all.max);
        } else {
          for (let s = 0; s < n; s++) {
            const p = powers[s];
            if (p < scatter) order[fill[Math.max(0, p >> shift)]++] = s;
          }
        }
        this.low = 0;
      },
    };
  }

  // Visit in descending bound order, breaking ties in the original enumeration order.
  function walk(Heap, bins, setEnum, rMax, initial, upper, refine, threshold, visit) {
    const { start, max, order } = bins;
    const sets = new Heap((x, y) => x.key > y.key || (x.key === y.key && x.e < y.e));
    // A loose global rate can admit millions of sets before any exact deck supplies a floor. Keep
    // one heap entry per block until the block can win. Recomputing its cheap bounds at that point
    // preserves both the global order and the enumeration tiebreak without retaining every entry.
    const block = 64;
    const expand = (from, to, th) => {
      for (let i = from; i < to; i++) {
        const s = order[i];
        const key = initial ? initial(s) : upper(s);
        if (key >= th) sets.push({ key, s, e: setEnum ? setEnum[s] : s, coarse: !!initial });
      }
    };
    let b = max.length - 1;
    for (;;) {
      while (b >= 0) {
        if (start[b] === start[b + 1]) {
          b--;
          continue;
        }
        let key = max[b] * rMax;
        if (initial?.bin) key = Math.min(key, initial.bin(max[b]));
        if (key < threshold() || (sets.size && key < sets.top().key)) break;
        if (b < bins.low) {
          bins.complete();
          continue; // A pending range may have split into several precise bins.
        }
        const th = threshold();
        if (!initial || start[b + 1] - start[b] <= block) expand(start[b], start[b + 1], th);
        else for (let from = start[b]; from < start[b + 1]; from += block) {
          const to = Math.min(from + block, start[b + 1]);
          let high = -Infinity, e = Infinity;
          for (let i = from; i < to; i++) {
            const s = order[i];
            const k = initial(s);
            const rank = setEnum ? setEnum[s] : s;
            if (k > high || (k === high && rank < e)) {
              high = k;
              e = rank;
            }
          }
          if (high >= th) sets.push({ key: high, e, from, to });
        }
        b--;
      }
      if (!sets.size) break;
      const x = sets.pop();
      if (x.key < threshold()) break;
      if (x.to !== undefined) {
        expand(x.from, x.to, threshold());
        continue;
      }
      if (x.coarse) {
        const key = Math.min(x.key, upper(x.s));
        if (key >= threshold()) sets.push({ key, s: x.s, e: x.e });
        continue;
      }
      if (refine && !x.refined) {
        const r = x.r || refine.start(x.s);
        if (!refine.done(r)) refine.step(x.s, r, threshold());
        const key = Math.min(x.key, refine.key(r));
        if (key >= threshold()) sets.push({ key, s: x.s, e: x.e, r, refined: refine.done(r) });
        continue;
      }
      visit(x.s);
    }
  }

  return { rankIndex, rankFactor, addBest, pairingRows, bestRate, chartBound, chartRefinement, roomBound, powerHead, powerBins, walk };
});
