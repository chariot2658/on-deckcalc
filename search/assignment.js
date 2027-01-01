// Five-slot snap assignment and admissible bounds, independent of master data.
(function (root, api) {
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.deckAssignment = api;
})(typeof self !== "undefined" ? self : this, (function () {
  "use strict";

  // Recompute the weakest of the five only when the list changes. Retain
  // the first minimum to preserve the order of sums in the profile bounds.
  function topColumns(row, n, marks = null, marked = 0, allowed = null) {
    const top = [];
    let lo = 0;
    for (let j = 0; j < n; j++) {
      if ((marks && marks[j] !== marked) || (allowed && !allowed[j])) continue;
      if (top.length < 5) {
        if (top.length && row[j] < row[top[lo]]) lo = top.length;
        top.push(j);
      } else if (row[j] > row[top[lo]]) {
        top[lo] = j;
        lo = 0;
        for (let t = 1; t < 5; t++) if (row[top[t]] < row[top[lo]]) lo = t;
      }
    }
    return top;
  }

  // Keep nondominated (power, x) pairs for score or item bonuses. Keep each
  // mask sorted by decreasing power and increasing x. Insert a state directly,
  // so dominated placements need neither a state nor a pick node.
  function pairStates(G, X, columns, ok, fixed, states) {
    for (const j of columns) {
      let slots = 0;
      for (let i = 0; i < 5; i++) if (ok[i][j]) slots |= 1 << i;
      const required = fixed && fixed.required[j];
      if (!slots && !required) continue;
      // A destination only reads smaller masks, still from the previous snap.
      // Visit the largest slot bit first so source masks run in ascending
      // order. Old states and then earlier sources keep exact ties.
      for (let mask = 31; mask >= 0; mask--) {
        const dst = states[mask];
        if (required) dst.length = 0;
        let bits = slots & mask;
        while (bits) {
          const i = 31 - Math.clz32(bits);
          const bit = 1 << i;
          bits ^= bit;
          const src = states[mask ^ bit];
          for (let t = 0; t < src.length; t++) {
            const st = src[t];
            const power = st.power + G[i][j];
            const x = st.x + X[i][j];
            let p = 0;
            while (p < dst.length && dst[p].power > power) p++;
            if (p && dst[p - 1].x >= x) continue;
            if (p < dst.length && dst[p].power === power && dst[p].x >= x) continue;
            let end = p;
            while (end < dst.length && dst[end].x <= x) end++;
            const value = { pt: 0, it: 0, x, power, pick: { i, j, prev: st.pick }, prof: null };
            if (p === dst.length) dst.push(value);
            else if (end === p + 1) dst[p] = value;
            else dst.splice(p, end - p, value);
          }
        }
      }
    }
    return states;
  }

  /**
   * DP over snaps assigning each to at most one of the five slots. Keeps, per filled-slot mask, the states that no
   * other matches or beats in point bonus, item bonus, pair rate and snap power. Returns the final states kept the
   * same way. A snap that five others match or beat on a slot (in bonuses, and in power and pair rate there) does not
   * go to that slot: one of those five is always free to take its place. `X` (or null): X[slot][snap] = the snap's pair rate with that
   * slot's member (the score objective: its snap skills' and Gekisou support skills' score per unit of power on the
   * chart; points on a random song: supportMeans); a state's `x` sums them.
   * `jd` (or null): a deck's Just windows. jd.wins(i, j): the windows snap j gives on slot i ({key, list}, or null);
   * jd.add(prof, w): the Just profile with them added; jd.Xof(prof, only): X at a profile (the entries of snaps `only`
   * at least, or all); jd.lo and jd.hi: per slot the least
   * and most a snap's X can be at any profile. Snaps with windows are placed first, so a state's `prof` is final when
   * the others come (their X is the profile's; a window snap's own is X's). States merge only within one profile (a
   * window raises most gains but lowers JUST時機支援's); a window snap is never left out of a slot it gives windows on,
   * nor leaves another out. With jd.value and jd.bound (score searches) the profiles are played one by one (twoPhase
   * below): jd.anyWin[j] marks the snaps with Just windows at all, and jd.slotCache holds the other snaps' slots per
   * profile. Without X (points) the profiles share the other snaps' DP (shared below).
   */
  // An optional COMBO branch fixes which conversion snaps must be used. They
  // are separate from JUST-window snaps, and go in the ordinary DP below.
  function snapStates(G, snapPoint, snapItem, nSnaps, X, slotCache = null, jd = null, fixed = null) {
    // Per slot, the snaps that may go there (rates Xr, with lo and hi in place of them when given). Snaps that
    // `skip(i, j)` marks are kept and do not count among the five. G and X rows are immutable within a search. The
    // same member/profile appears in many sets: compute its eligible snaps once (in `cache`, for one skip rule),
    // retaining snap-index tie order. Dynamic effectiveG rows are weak keys and can be collected.
    const slotOks = (Xr, lo, hi, skip, cache) => G.map((g, i) => {
      const x = Xr ? Xr[i] : null;
      const l = lo ? lo[i] : x;
      const h = hi ? hi[i] : x;
      const ck = h || g;
      // A full-live Bad/Miss protection branch fixes one row per member throughout
      // this search. COMBO Great budgets instead vary with the rest of the lineup.
      const cacheable = (!fixed || fixed.stable) && cache;
      let byX = cacheable && cache.get(g);
      if (byX && byX.has(ck)) return byX.get(ck);
      const ok = new Uint8Array(nSnaps);
      // Profile lookups can be expensive. Partition the eligible columns
      // once, before comparing ordinary snaps against each other.
      const ordinary = [];
      for (let j = 0; j < nSnaps; j++) {
        if (fixed && fixed.special[j]) ok[j] = fixed.allowed[i][j];
        else if (skip && skip(i, j)) ok[j] = 1;
        else ordinary.push(j);
      }
      for (const j of ordinary) {
        const power = g[j], pt = snapPoint[j], it = snapItem[j];
        let n = 0;
        for (let t = 0; t < ordinary.length; t++) {
          const k = ordinary[t];
          if (k === j || g[k] < power || snapPoint[k] < pt || snapItem[k] < it || (x && l[k] < h[j])) continue;
          // For equivalent columns, the earlier one wins. The reverse
          // rate comparison also covers the interval case (lo/hi).
          if (k > j && g[k] === power && snapPoint[k] === pt && snapItem[k] === it && (!x || l[j] >= h[k])) continue;
          if (++n === 5) break;
        }
        if (n < 5) ok[j] = 1;
      }
      if (cacheable) {
        if (!byX) cache.set(g, byX = new WeakMap());
        byX.set(ck, ok);
      }
      return ok;
    });
    const slotOk = jd
      ? slotOks(X, jd.lo, jd.hi, (i, j) => !!jd.wins(i, j), null)
      : slotOks(X, null, null, null, slotCache);
    const useful = [];
    for (let j = 0; j < nSnaps; j++) {
      if (slotOk.some((ok) => ok[j])) useful.push(j);
      else if (fixed && fixed.required[j]) return [];
    }
    const winAny = jd ? useful.filter((j) => [0, 1, 2, 3, 4].some((i) => slotOk[i][j] && jd.wins(i, j))) : [];
    if (winAny.length) useful.splice(0, useful.length, ...winAny, ...useful.filter((j) => !winAny.includes(j)));
    // Pareto front in (pt, it, x, power): what the callers rank states by is monotone in all four, and a dominated
    // partial state stays dominated whatever snaps are added to it. Ties keep the earlier state. Without bonuses (the
    // score objective) the front is in (x, power) alone: one sweep down the power order.
    const noPoints = snapPoint.every((p) => p === 0);
    const flat = noPoints && snapItem.every((p) => p === 0);
    const front1 = (list) => {
      if (list.length < 2) return list;
      // With no skill dimension or point bonuses only (power, items) remain. Stable sort keeps the first tie.
      if (!X && noPoints) {
        // Most partial JUST assignments in a profile have the same
        // bonus. Skip sorting whenever one state wins on both axes.
        let best = list[0], maxItem = best.it;
        for (let i = 1; i < list.length; i++) {
          const st = list[i];
          if (st.it > maxItem) maxItem = st.it;
          if (st.power > best.power || (st.power === best.power && st.it > best.it)) best = st;
        }
        if (best.it === maxItem) return [best];
        list.sort((a, b) => b.power - a.power || b.it - a.it);
        const out = [];
        for (const st of list) if (!out.length || st.it > out[out.length - 1].it) out.push(st);
        return out;
      }
      list.sort(flat ? (a, b) => b.power - a.power || b.x - a.x : (a, b) => b.power - a.power || b.pt - a.pt || b.it - a.it || b.x - a.x);
      const kept = [];
      if (flat) {
        let x = -Infinity;
        for (const st of list) {
          if (st.x > x) {
            kept.push(st);
            x = st.x;
          }
        }
        return kept;
      }
      for (const st of list) if (!kept.some((k) => k.pt >= st.pt && k.it >= st.it && k.x >= st.x)) kept.push(st);
      return kept;
    };
    const front = (list) => {
      if (!winAny.length || list.every((st) => !st.prof)) return front1(list);
      const by = new Map();
      for (const st of list) {
        const k = st.prof ? st.prof.key : "";
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(st);
      }
      const out = [];
      for (const l of by.values()) out.push(...front1(l));
      return out;
    };
    const empty = () => {
      const s = [[{ pt: 0, it: 0, x: 0, power: 0, pick: null, prof: null }]];
      for (let mask = 1; mask < 32; mask++) s.push([]);
      return s;
    };
    // The states after snap j may go on a free slot of any of `states`.
    const rest = useful.slice(winAny.length);
    const step = (states, j, blocked = 0) => {
      const required = fixed && fixed.required[j];
      const next = states.map((b) => required ? [] : b.slice());
      const isWin = winAny.includes(j);
      for (let mask = 0; mask < 32; mask++) {
        if (blocked & (1 << mask)) continue;
        for (const st of states[mask]) {
          // A window snap adds its own X; any other snap the X of the state's (final) profile.
          const Xs = X && !isWin && st.prof ? jd.Xof(st.prof, rest) : X;
          for (let i = 0; i < 5; i++) {
            if (mask & (1 << i) || !slotOk[i][j]) continue;
            const w = isWin ? jd.wins(i, j) : null;
            next[mask | (1 << i)].push({
              pt: st.pt + snapPoint[j], it: st.it + snapItem[j], x: X ? st.x + Xs[i][j] : 0, power: st.power + G[i][j], pick: { i, j, prev: st.pick },
              prof: w ? jd.add(st.prof, w) : st.prof,
            });
          }
        }
      }
      return next.map((b, mask) => (required || b.length > states[mask].length ? front(b) : b));
    };
    // Item bonuses are independent of the slot. Use the same two-axis
    // frontier as score searches for all non-window snaps.
    function itemStates() {
      const states = pairStates(G, Array(5).fill(snapItem), rest, slotOk, fixed, empty());
      for (const row of states) for (const st of row) {
        st.it = st.x;
        st.x = 0;
      }
      return states;
    }
    if (jd && jd.value && X && jd.hiOf && flat && winAny.length) return twoPhase();
    if (jd && !X && winAny.length) return shared();
    if (!X && noPoints && !winAny.length) return front1([].concat(...itemStates()));
    if (flat && X && !winAny.length) return front1([].concat(...pairStates(G, X, rest, slotOk, fixed, empty())));
    if (X && !jd?.value && noPoints && !fixed) return roomStates();
    let states = empty();
    for (const j of useful) states = step(states, j);
    return front([].concat(...states));

    // After the window columns, the profile is fixed. For each set of
    // free slots, allow the best possible item bonus on the rest.
    function liveProfiles(states) {
      const items = slotOk.map((ok) => rest.map((j) => ok[j] ? snapItem[j] : 0));
      const bonus = assignmentByMask(items, rest.length);
      jd.prepare?.(rest, slotOk, winAny);
      const live = new Set();
      for (let mask = 0; mask < 32; mask++) {
        if (!states[mask].length || (jd.reachesMask && !jd.reachesMask(mask))) continue;
        for (const a of states[mask]) {
          if (live.has(a.prof)) continue;
          if (jd.reaches(a, mask, bonus[31 ^ mask])) live.add(a.prof);
        }
      }
      // Drop whole profiles only. The original ordering and dominance
      // comparisons within every surviving profile are unchanged.
      return live;
    }

    // Each profile has its own Pareto front after the last window snap.
    // Keep them separate instead of regrouping and sorting all the states
    // on every column. Map insertion order is the first encounter order in
    // step. As in pairStates, visit destination masks downwards (so sources
    // still belong to the previous column) and source masks upwards.
    function roomStates() {
      let states = empty();
      for (const j of winAny) states = step(states, j);
      const live = winAny.length && jd.reaches ? liveProfiles(states) : null;
      if (live && !live.size) return [];
      const rows = new Map();
      const byMask = states.map((list) => {
        const by = new Map();
        for (const st of list) {
          const prof = st.prof;
          if (live && !live.has(prof)) continue;
          if (!rows.has(prof)) rows.set(prof, prof ? jd.Xof(prof, rest) : X);
          if (!by.has(prof)) by.set(prof, []);
          by.get(prof).push(st);
        }
        return by;
      });
      for (const j of rest) {
        let slots = 0;
        for (let i = 0; i < 5; i++) if (slotOk[i][j]) slots |= 1 << i;
        for (let mask = 31; mask > 0; mask--) {
          const dst = byMask[mask];
          let bits = mask & slots;
          while (bits) {
            const i = 31 - Math.clz32(bits);
            const bit = 1 << i;
            bits ^= bit;
            for (const [prof, src] of byMask[mask ^ bit]) {
              let list = dst.get(prof);
              if (!list) dst.set(prof, list = []);
              const gain = rows.get(prof)[i][j];
              for (const st of src) {
                const power = st.power + G[i][j], it = st.it + snapItem[j], x = st.x + gain;
                insert(list, power, it, x, st, i, j);
              }
            }
          }
        }
      }
      const all = [];
      for (const by of byMask) for (const list of by.values()) all.push(...list);
      return front(all);
    }

    // Descending (power, item, gain), keeping the first exact tie. Only
    // states before the insertion point can dominate the new state.
    function insert(list, power, it, x, st, i, j) {
      let p = 0;
      while (p < list.length) {
        const a = list[p];
        if (a.power < power || (a.power === power && a.it < it)) break;
        if (a.it >= it && a.x >= x) return;
        if (a.power === power && a.it === it) break;
        p++;
      }
      const next = { pt: 0, it, x, power, prof: st.prof, pick: { i, j, prev: st.pick } };
      if (p === list.length) {
        list.push(next);
        return;
      }
      // Carry the displaced entry until the first dominated one. After
      // that the write cursor never overtakes the read cursor.
      let displaced = list[p];
      list[p] = next;
      let n = p + 1;
      while (displaced.it > it || displaced.x > x) {
        if (n === list.length) {
          list.push(displaced);
          return;
        }
        const old = list[n];
        list[n++] = displaced;
        displaced = old;
      }
      for (let k = n; k < list.length; k++) {
        const a = list[k];
        if (a.it > it || a.x > x) list[n++] = a;
      }
      if (n < list.length) list.length = n;
    }

    // Without pair rates in the DP (points) the other snaps add the same at every profile, so their DP runs once, from
    // the empty deck: per free-slot mask the front over its subsets completes each window state. Placing them on each
    // profile's states instead pushed ~40000 states per member set on the user's roster (~655 window states, ~108
    // profiles).
    function shared() {
      let s1 = empty();
      // With exactly one window per eligible slot, a mask fixes the
      // number of windows and the profile records that same count.
      const byMask = jd.windowCounts && winAny.every((j) =>
        slotOk.every((ok, i) => !ok[j] || jd.wins(i, j)?.list?.length === 1));
      let blocked = 0, keep = -1;
      if (byMask) {
        const max = 31 - Math.clz32(jd.windowCounts);
        keep = 0;
        for (let mask = 0; mask < 32; mask++) {
          let n = 0;
          for (let bits = mask; bits; bits &= bits - 1) n++;
          if (n >= max) blocked |= 1 << mask;
          if (jd.windowCounts & (1 << n)) keep |= 1 << mask;
        }
      }
      for (const j of winAny) s1 = step(s1, j, blocked);
      // A profile can be reached by several placements. Only remove it
      // when none uses a feasible window count. Keep first-encounter ties.
      let live;
      if (!byMask && jd.windowCounts && jd.windowCounts !== 63) {
        live = new Set();
        for (const list of s1) for (const a of list) {
          if (live.has(a.prof)) continue;
          let n = 0;
          for (let p = a.pick; p; p = p.prev) if (jd.wins(p.i, p.j)) n++;
          if (jd.windowCounts & (1 << n)) live.add(a.prof);
        }
      }
      let s2 = noPoints ? itemStates() : empty();
      if (!noPoints) for (const j of rest) s2 = step(s2, j);
      const sub = [];
      for (let F = 0; F < 32; F++) {
        const list = [];
        for (let m = F; ; m = (m - 1) & F) {
          list.push(...s2[m]);
          if (!m) break;
        }
        sub.push(front1(list));
      }
      const out = [];
      for (let m1 = 0; m1 < 32; m1++) {
        if (!(keep & (1 << m1))) continue;
        for (const a of s1[m1]) {
          if (live && !live.has(a.prof)) continue;
          for (const b of sub[31 & ~m1]) out.push({ pt: a.pt + b.pt, it: a.it + b.it, x: 0, power: a.power + b.power, a, b, prof: a.prof });
        }
      }
      // The kept states' picks: b's snaps placed after a's, as step does.
      return front(out).map(({ pt, it, x, power, a, b, prof }) => {
        const tail = [];
        for (let p = b.pick; p; p = p.prev) tail.push(p);
        let pick = a.pick;
        for (let t = tail.length - 1; t >= 0; t--) pick = { i: tail[t].i, j: tail[t].j, prev: pick };
        return { pt, it, x, power, pick, prof };
      });
    }

    // Score searches (no bonuses) with jd.value and jd.lin: the window snaps first (states per slot mask, a front per
    // profile; `n` counts the windows given), then per profile the other snaps at its X (jd.Xof) in a DP of their own,
    // whose fronts per free-slot mask complete every window state. A deck of profile prof, snap power P and pair rate x
    // scores at most c (a + P)(b + x) ({a, b, c} = jd.lin(prof)), so at most c (k (a + P) + (b + x) / k)^2 / 4 for
    // any k > 0 (AM-GM), whose largest value over the free slots is one assignment DP on k G + X / k. Profiles go in
    // the order of that bound at the rates of the strongest profile n windows can make (jd.hiOf(n)) and stop once it is
    // below the best deck so far (jd.value(state)) or jd.floor (the k-th deck the caller has: a set that cannot reach it
    // returns no state); a profile is also skipped when the bound at its own rates is.
    // Returns the fronts of the profiles played. Without the bounds, ~400 profiles per member set each priced every
    // pairing at its profile; bounding power and rates apart left them ~10% above the best (different snaps maximise
    // each), so most were played.
    function twoPhase() {
      // Per slot mask, per profile (null: none), its front; a snap's new states go after the old ones of their mask and
      // profile, in the order of the states they extend.
      const s1 = [];
      for (let mask = 0; mask < 32; mask++) s1.push(new Map());
      s1[0].set(null, [{ pt: 0, it: 0, x: 0, n: 0, power: 0, pick: null, prof: null }]);
      for (const j of winAny) {
        const added = new Array(32).fill(null);
        for (let mask = 0; mask < 32; mask++) {
          for (const list of s1[mask].values()) {
            for (const st of list) {
              for (let i = 0; i < 5; i++) {
                if (mask & (1 << i) || !slotOk[i][j]) continue;
                const w = jd.wins(i, j);
                const prof = w ? jd.add(st.prof, w) : st.prof;
                const to = mask | (1 << i);
                const byP = added[to] || (added[to] = new Map());
                let l = byP.get(prof);
                if (!l) byP.set(prof, (l = []));
                l.push({ pt: 0, it: 0, x: st.x + X[i][j], n: st.n + (w ? 1 : 0), power: st.power + G[i][j], pick: { i, j, prev: st.pick }, prof });
              }
            }
          }
        }
        const required = fixed && fixed.required[j];
        for (let mask = 0; mask < 32; mask++) {
          // Only the new layer contains this window snap.
          if (required) s1[mask].clear();
          if (!added[mask]) continue;
          for (const [prof, l] of added[mask]) {
            const old = s1[mask].get(prof);
            s1[mask].set(prof, front1(old ? old.concat(l) : l));
          }
        }
      }
      // With a fixed profile we can reconsider every non-window snap at
      // its exact pair rate, including those pruned by the interval test.
      const inRest = new Uint8Array(nSnaps).fill(1);
      for (const j of winAny) inRest[j] = 0;
      const rest = [];
      for (let j = 0; j < nSnaps; j++) if (inRest[j]) rest.push(j);
      // Per mask of the slots taken, the most the other snaps (distinct, each slot taking one of its five largest) can
      // add on the free ones in rows Xr (power: G); a slot may stay empty.
      const remOf = (Xr) => {
        const use = new Set();
        for (let i = 0; i < 5; i++) {
          for (const j of topColumns(Xr[i], nSnaps, inRest, 1)) use.add(j);
        }
        const best = new Float64Array(32).fill(-Infinity);
        best[0] = 0;
        for (const j of use) {
          for (let mask = 31; mask >= 0; mask--) {
            if (best[mask] === -Infinity) continue;
            for (let i = 0; i < 5; i++) {
              const bit = 1 << i;
              if (!(mask & bit)) best[mask | bit] = Math.max(best[mask | bit], best[mask] + Xr[i][j]);
            }
          }
        }
        const rem = new Float64Array(32);
        for (let mask = 0; mask < 32; mask++) {
          const free = 31 ^ mask;
          for (let m2 = free; ; m2 = (m2 - 1) & free) {
            rem[mask] = Math.max(rem[mask], best[m2]);
            if (!m2) break;
          }
        }
        return rem;
      };
      const remG = remOf(G);
      // Per rates rows Xr: their remOf, and per balance k (quantised: AM-GM holds at every k) remOf of k G + Xr / k.
      const rems = new Map();
      const remsOf = (Xr) => {
        if (!rems.has(Xr)) rems.set(Xr, { x: remOf(Xr), byK: new Map() });
        return rems.get(Xr);
      };
      const lins = new Map();
      const linOf = (prof) => {
        if (!lins.has(prof)) lins.set(prof, jd.lin(prof));
        return lins.get(prof);
      };
      // The bound of window states of profile prof with snap power at most power and window pair rates at most xw, on
      // slot masks `masks` (a bit per mask) with rates Xr: each remainder at its largest over the masks.
      const bound = (prof, power, xw, masks, Xr) => {
        const { a, b, c } = linOf(prof);
        const r = remsOf(Xr);
        let rg = -Infinity;
        let rx = -Infinity;
        for (let mask = 0; mask < 32; mask++) {
          if (!((masks >>> mask) & 1)) continue;
          rg = Math.max(rg, remG[mask]);
          rx = Math.max(rx, r.x[mask]);
        }
        const A = a + power;
        const B = b + xw;
        // ln k in steps of 0.1: at most 0.25% above the bound at the best k.
        const k = Math.exp(Math.round(5 * Math.log((B + rx) / (A + rg))) / 10);
        if (!(k > 0) || !Number.isFinite(k)) return c * (A + rg) * (B + rx);
        if (!r.byK.has(k)) r.byK.set(k, remOf(G.map((g, i) => g.map((x, j) => k * x + Xr[i][j] / k))));
        const rk = r.byK.get(k);
        let rz = -Infinity;
        for (let mask = 0; mask < 32; mask++) if ((masks >>> mask) & 1) rz = Math.max(rz, rk[mask]);
        const z = k * A + B / k + rz;
        const ub = Math.min(c * (A + rg) * (B + rx), (c * z * z) / 4);
        return ub + Math.abs(ub) * 1e-9;
      };
      // Window state st's pair rate with rates Xr (its window snaps' at the larger of X and Xr), and its bound.
      const xwOf = (st, Xr) => {
        let xw = 0;
        for (let p = st.pick; p; p = p.prev) xw += Math.max(X[p.i][p.j], Xr[p.i][p.j]);
        return xw;
      };
      const boundAt = (prof, st, mask, Xr) => bound(prof, st.power, xwOf(st, Xr), 1 << mask, Xr);
      // Per profile its states, and per number of windows n their largest power and pair rate at jd.hiOf(n) and their
      // masks: a bound on all of them at once (`ub`), before the states' own.
      const groups = new Map();
      s1.forEach((byP, mask) => byP.forEach((b) => b.forEach((st) => {
        let gr = groups.get(st.prof);
        if (!gr) groups.set(st.prof, (gr = { prof: st.prof, items: [], byN: new Map(), ub: -Infinity }));
        gr.items.push([st, mask]);
        const n = st.n || 0;
        let e = gr.byN.get(n);
        if (!e) gr.byN.set(n, (e = { Xr: n ? jd.hiOf(n) : X, power: -Infinity, xw: -Infinity, masks: 0 }));
        e.power = Math.max(e.power, st.power);
        e.xw = Math.max(e.xw, xwOf(st, e.Xr));
        e.masks |= 1 << mask;
      })));
      for (const gr of groups.values()) for (const e of gr.byN.values()) gr.ub = Math.max(gr.ub, bound(gr.prof, e.power, e.xw, e.masks, e.Xr));
      const out = [];
      let best = jd.floor;
      for (const gr of [...groups.values()].sort((a, b) => b.ub - a.ub)) {
        if (gr.ub < best) break;
        if (gr.items.every(([st, mask]) => boundAt(gr.prof, st, mask, gr.byN.get(st.n || 0).Xr) < best)) continue;
        const Xp = gr.prof ? jd.Xof(gr.prof) : X;
        if (gr.prof && gr.items.every(([st, mask]) => boundAt(gr.prof, st, mask, Xp) < best)) continue;
        const ok = slotOks(Xp, null, null, (i, j) => jd.anyWin[j], jd.slotCache);
        const s2 = pairStates(G, Xp, rest, ok, fixed, empty());
        // Per free-slot mask, the front of the states on any of its subsets.
        const sub = new Map();
        const subOf = (mask) => {
          if (!sub.has(mask)) {
            const l = [];
            for (let m2 = mask; ; m2 = (m2 - 1) & mask) {
              l.push(...s2[m2]);
              if (!m2) break;
            }
            sub.set(mask, front1(l));
          }
          return sub.get(mask);
        };
        const comb = [];
        for (const [st, mask] of gr.items) {
          for (const t of subOf(31 ^ mask)) comb.push({ pt: 0, it: 0, x: st.x + t.x, power: st.power + t.power, a: st.pick, b: t.pick });
        }
        for (const c of front1(comb)) {
          let pick = c.a;
          for (let p = c.b; p; p = p.prev) pick = { i: p.i, j: p.j, prev: pick };
          const st = { pt: 0, it: 0, x: c.x, power: c.power, pick, prof: gr.prof };
          best = Math.max(best, jd.value(st));
          out.push(st);
        }
      }
      return out;
    }
  }

  /**
   * The most that distinct snaps add to five slots, W[slot][snap] each (a slot may stay empty): a DP over filled-slot
   * masks, the snap DP without its states. Bounds use it.
   */
  function bestAssignment(W, nSnaps, fixed = null) {
    if (fixed) return bestAssignmentK(W, nSnaps, null, 0, fixed);
    return assignmentByMask(W, nSnaps)[31];
  }

  // Each mask lists the slots available, not required. Initial zeroes
  // allow any subset to stay empty, including when all weights are negative.
  function assignmentByMask(W, nSnaps) {
    // A slot takes one of its five largest weights (snapStates' argument), so only those snaps enter the DP.
    const use = new Uint8Array(nSnaps);
    for (let i = 0; i < 5; i++) {
      for (const j of topColumns(W[i], nSnaps)) use[j] = 1;
    }
    const best = new Float64Array(32);
    for (let j = 0; j < nSnaps; j++) {
      if (!use[j]) continue;
      for (let mask = 31; mask >= 0; mask--) {
        const b = best[mask];
        for (let free = 31 ^ mask; free; free &= free - 1) {
          const bit = free & -free;
          const i = 31 - Math.clz32(bit);
          const x = b + W[i][j];
          if (x > best[mask | bit]) best[mask | bit] = x;
        }
      }
    }
    return best;
  }

  /**
   * bestAssignment with exactly `k` slots holding a snap that `mk[i][j]` (1 or 0) marks (a Just window), -Infinity
   * when none can. A slot takes one of its five largest weights among the marked snaps or among the others.
   */
  function bestAssignmentK(W, nSnaps, mk, k, fixed = null) {
    // A required snap can be far below a slot's five largest weights. Always
    // include it, even if no slot accepts it (the result must then be -Infinity).
    const use = fixed ? Uint8Array.from(fixed.required, Boolean) : new Uint8Array(nSnaps);
    for (let i = 0; i < 5; i++) {
      // At k = 0 or 5 only one class can appear in a feasible assignment.
      const first = k === 5 ? 1 : 0;
      const last = mk && k ? 1 : 0;
      for (let marked = first; marked <= last; marked++) {
        for (const j of topColumns(W[i], nSnaps, mk && mk[i], marked, fixed && fixed.allowed[i])) use[j] = 1;
      }
    }
    const S = k + 1;
    const best = new Float64Array(32 * S).fill(-Infinity);
    best[0] = 0;
    for (let j = 0; j < nSnaps; j++) {
      if (!use[j]) continue;
      for (let mask = 31; mask >= 0; mask--) {
        for (let n = 0; n < S; n++) {
          const b = best[mask * S + n];
          if (b === -Infinity) continue;
          // Descending masks consume the previous layer before a new value
          // reaches this mask. Do not carry a state that skipped a required snap.
          if (fixed && fixed.required[j]) best[mask * S + n] = -Infinity;
          for (let free = 31 ^ mask; free; free &= free - 1) {
            const bit = free & -free;
            const i = 31 - Math.clz32(bit);
            if (fixed && !fixed.allowed[i][j]) continue;
            const n2 = mk ? n + mk[i][j] : 0;
            if (n2 > k) continue;
            const x = b + W[i][j];
            const at = (mask | bit) * S + n2;
            if (x > best[at]) best[at] = x;
          }
        }
      }
    }
    let a = -Infinity;
    for (let mask = 0; mask < 32; mask++) if (best[mask * S + k] > a) a = best[mask * S + k];
    return a;
  }

  /**
   * At least bestAssignmentK(W, nSnaps, mk, k), without its DP: each slot at its largest weight among the marked
   * snaps or the others (or empty), the k slots gaining most from a marked one taking it; snaps may repeat.
   */
  function assignmentBoundK(W, nSnaps, mk, k, fixed = null) {
    // In any feasible assignment the first required snap occupies one eligible
    // slot. Even if we ignore collisions it costs at least its smallest loss
    // against the best snap in the same window class. Ignore further requirements.
    const forced = fixed ? fixed.required.findIndex(Boolean) : -1;
    let loss = forced < 0 ? 0 : Infinity;
    let a = 0;
    const gain = [];
    for (let i = 0; i < 5; i++) {
      let on = -Infinity;
      let off = 0;
      for (let j = 0; j < nSnaps; j++) {
        if (mk[i][j]) on = Math.max(on, W[i][j]);
        else off = Math.max(off, W[i][j]);
      }
      if (forced >= 0 && fixed.allowed[i][forced]) {
        const marked = mk[i][forced];
        if (marked ? k > 0 : k < 5) loss = Math.min(loss, (marked ? on : off) - W[i][forced]);
      }
      a += off;
      if (on > -Infinity) gain.push(on - off);
    }
    if (gain.length < k) return -Infinity;
    gain.sort((x, y) => y - x);
    for (let t = 0; t < k; t++) a += gain[t];
    return a - loss;
  }

  // A slot can always take one of its five best choices in its class:
  // the four other slots can block at most four of them. Slots without
  // a window may also stay empty, including when every weight is negative.
  // Weights occupy [0,5) for ordinary snaps and [5,10) for windows.
  // The next ten entries hold the corresponding snap indices (-1 for empty).
  // When updating a row, fixed holds the rankings outside columns.
  function rankChoices(power, rate, scale, marks, row = null, columns = null, fixed = null) {
    row ||= new Float64Array(20);
    if (fixed) row.set(fixed);
    else {
      row.fill(0, 0, 5);
      row.fill(-Infinity, 5, 10);
      row.fill(-1, 10);
    }
    const count = columns ? columns.length : power.length;
    for (let t = 0; t < count; t++) {
      const j = columns ? columns[t] : t;
      const w = scale * power[j] + rate[j];
      const start = marks && marks[j] ? 5 : 0;
      let at = start + 4;
      if (w <= row[at]) continue;
      while (at > start && w > row[at - 1]) {
        row[at] = row[at - 1];
        row[at + 10] = row[at + 9];
        at--;
      }
      row[at] = w;
      row[at + 10] = j;
    }
    return row;
  }

  // Return max(floor, best distinct sum) for exactly k window slots.
  // suffix[6*i+n] allows reuse of a snap in slots i..4 with n windows.
  // Descending weights let the walk skip a whole class once it falls
  // below the incumbent even with that optimistic completion.
  function rankedSolver(nSnaps) {
    const used = new Uint8Array(nSnaps);
    const suffix = new Float64Array(36).fill(-Infinity);
    suffix[30] = 0;
    let rows, best;
    function walk(i, left, sum) {
      if (i === 5) {
        if (sum > best) best = sum;
        return;
      }
      const row = rows[i];
      for (let mark = 0; mark <= (left ? 1 : 0); mark++) {
        const rest = suffix[6 * (i + 1) + left - mark];
        for (let t = mark * 5; t < mark * 5 + 5; t++) {
          const next = sum + row[t];
          if (next + rest <= best) break;
          const j = row[t + 10];
          if (j < 0) {
            walk(i + 1, left - mark, next);
            break;
          }
          if (used[j]) continue;
          used[j] = 1;
          walk(i + 1, left - mark, next);
          used[j] = 0;
        }
      }
    }
    return (choices, k, floor = -Infinity) => {
      rows = choices;
      best = floor;
      for (let i = 4; i >= 0; i--) {
        const o = 6 * i;
        suffix[o] = rows[i][0] + suffix[o + 6];
        for (let n = 1; n <= Math.min(k, 5 - i); n++) {
          suffix[o + n] = Math.max(rows[i][0] + suffix[o + n + 6], rows[i][5] + suffix[o + n + 5]);
        }
      }
      if (suffix[k] > best) walk(0, k, 0);
      return best;
    };
  }

  // Each member has three nonnegative ceilings (other, COMBO, JUST).
  // Update backwards so each slot contributes once. Missing categories
  // can optimistically take zero. Only states with a + b <= 5 are read.
  function quotaGains(rows, cards, offset, dp) {
    dp[0] = 0;
    for (let i = 0; i < 5; i++) {
      const row = 3 * cards[offset + i];
      const other = rows[row], combo = rows[row + 1], just = rows[row + 2];
      for (let a = i + 1; a >= 0; a--) for (let b = i + 1 - a; b >= 0; b--) {
        const ix = 6 * a + b;
        dp[ix] = Math.max(a + b <= i ? dp[ix] + other : 0,
          a ? dp[ix - 6] + just : 0, b ? dp[ix - 1] + combo : 0);
      }
    }
  }

  return {
    snapStates, bestAssignment, assignmentByMask, bestAssignmentK, assignmentBoundK, rankChoices, rankedSolver, quotaGains,
  };
})());
