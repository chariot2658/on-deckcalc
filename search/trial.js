// Shared by the browser, workers and Node. engine.js supplies the dependencies.
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory;
  else root.createTrialSearch = factory;
})(typeof self !== "undefined" ? self : this, function (deps) {
  "use strict";
  const { targetsOf, matchesAny, DIFFS, parseTime, snapRowHolds, widenedJustRate } = deps;

  // ---------------------------------------------------------------------------------------------------------------
  // Trial Mission Helper (試煉輔助): the cards that help each kind of trial mission, a deck, and the charts to play.
  //
  // The Gekisou missions ask for a count in one range: its JUST count, Gekisou COMBO or LUCK pt. A deck's count is
  // estimated as the replay counts it (ournotes-deck live/full: apply_gekisou.rs, gekisou/*.rs) for an all-Perfect play
  // (full LIFE) at the player's Just rate on the Just notes. The browser has no note times, so a range's notes are spread
  // evenly over its span; LUCK pt take the lottery chain's long-run mean (luckChain), scaled to music-data's nominal LUCK
  // pt of the range. try-skip.test.js compares the estimates with the replay.

  const TRIAL_LIFE = 1000;
  // Points per lottery result NO LUCK, LUCKY, SUPER LUCKY, LUCKY RUSH (ournotes-deck BONUS_POINT_BY_RESULT).
  const LUCK_RESULT_POINTS = [0, 5, 10, 10];
  // The lottery table by LUCKY RUSHes in a row: 0, 1, 2, 3, 4 or more (LOT_TYPE_BY_RUSH, then CHANCE_LOW).
  const LUCK_LOT_TYPES = [0, 4, 3, 2, 1];
  // Gauge per note where music-data has no nominal LUCK pt (Perfect gives 7–9 on most notes).
  const LUCK_BASE_PER_NOTE = 7;
  const TRIAL_MISSION = { combo: 1, luck: 2, just: 3 };

  /**
   * The LUCK lottery chain when every LUCKY RUSH also gives `crit` LUCK pt (11002). States are the LUCKY RUSHes in a row
   * (0..4+); per state the result probabilities (MasterLiveGekisouLuckBonusLot) and the gauge a lottery takes
   * (gekisou_luck_gauge_max, _rush after a LUCKY RUSH). Returns {max (state 0's gauge), gauge (mean gauge per lottery),
   * rate (mean pt per gauge point), miss (share of NO LUCK), weights and probs per state, h (per state the pt beyond
   * rate × gauge from there on: the relative values), next(state, result), crit}.
   */
  function luckChain(m, crit) {
    const cache = m.luckChainCache || (m.luckChainCache = new Map());
    if (cache.has(crit)) return cache.get(crit);
    const setting = (k, d) => Number(((m.t.MasterLiveSettings || []).find((r) => r._key === k) || {})._value) || d;
    const max = setting("gekisou_luck_gauge_max", 140);
    const rushMax = setting("gekisou_luck_gauge_max_rush", 70);
    const lots = m.t.MasterLiveGekisouLuckBonusLot || [];
    const weights = LUCK_LOT_TYPES.map((type) => {
      const w = [0, 0, 0, 0];
      for (const r of lots) if (r._chanceLotType === type && r._lotResult >= 0 && r._lotResult < 4) w[r._lotResult] += r._weight;
      return w;
    });
    const probs = weights.map((w) => {
      const s = w[0] + w[1] + w[2] + w[3];
      return s > 0 ? w.map((x) => x / s) : [0.1, 0.26, 0.2, 0.44];
    });
    const gauge = [max, rushMax, rushMax, rushMax, rushMax];
    const next = (s, res) => (res === 3 ? Math.min(4, s + 1) : 0);
    const reward = probs.map((p) => p.reduce((a, q, res) => a + q * (LUCK_RESULT_POINTS[res] + (res === 3 ? crit : 0)), 0));
    let pi = [1, 0, 0, 0, 0];
    for (let it = 0; it < 300; it++) {
      const q = [0, 0, 0, 0, 0];
      pi.forEach((x, s) => probs[s].forEach((p, res) => (q[next(s, res)] += x * p)));
      pi = q;
    }
    const g = pi.reduce((a, x, s) => a + x * gauge[s], 0);
    const rate = pi.reduce((a, x, s) => a + x * reward[s], 0) / g;
    const miss = pi.reduce((a, x, s) => a + x * probs[s][0], 0);
    let h = [0, 0, 0, 0, 0];
    for (let it = 0; it < 300; it++) {
      const nh = h.map((_, s) => reward[s] - rate * gauge[s] + probs[s].reduce((a, p, res) => a + p * h[next(s, res)], 0));
      h = nh.map((x) => x - nh[0]);
    }
    const out = { max, gauge: g, rate, miss, weights, probs, h, next, crit };
    cache.set(crit, out);
    return out;
  }

  /** The result probabilities of a lottery drawn with `minimum` (11005: the others' weight shared out, as the replay). */
  function luckMinimumProbs(w, minimum) {
    let n = 0;
    let inc = 0;
    let exc = 0;
    w.forEach((x, res) => {
      if (res >= minimum) {
        n++;
        inc += x;
      } else exc += x;
    });
    if (!n) return null;
    const per = Math.trunc(exc / n);
    const total = inc + per * n;
    return w.map((x, res) => (res >= minimum ? (x + per) / total : 0));
  }

  /** The lottery result an 11005 row of value `v` guarantees at least (ournotes-deck minimum_result_of), 0 for none. */
  const luckMinimumOf = (v) => (v >= 2 && v <= 4 ? v - 1 : 0);

  /**
   * The facts of a Gekisou (support) skill row that a trial estimate reads, for an all-Perfect play (full LIFE) beside
   * member view `view`: null when a condition fails (LIFE, the member condition 5000) or is one it cannot read; else
   * {chance (4011), sec (seconds active from the range's start; Infinity: the whole range), at (the Gekisou combo it waits
   * for, 7005), lot (the lottery result it follows, 7000; -1: none), step (PERFECTs per trigger, 1030)}.
   */
  function trialRowFacts(m, r, view) {
    const f = { chance: 1, sec: Infinity, at: 0, lot: -1, step: 0 };
    let start = false;
    for (const g of [r._skillTriggerConditionGroup, r._skillConditionGroup]) {
      const sets = g > 0 ? m.conditionSets.get(g) || [] : [];
      if (!sets.length) continue;
      let held = null;
      for (const cs of sets) {
        const h = { chance: 1 };
        let ok = true;
        for (const cid of cs._conditionIds) {
          const c = m.skillConditions.get(cid);
          if (!c) continue;
          const v0 = (c._conditionValues || [])[0] || 0;
          const t = c._conditionType;
          if (t === 2001) ok = ok && (TRIAL_LIFE >= v0) === !!c._isPositive;
          else if (t === 5000) ok = ok && !!view && matchesAny(view, targetsOf(m, c._conditionTargetIDs)) === !!c._isPositive;
          else if (t === 4011) h.chance *= v0 / 100;
          else if (t === 7010) h.start = true;
          else if (t === 7005) h.at = v0;
          else if (t === 7000) h.lot = v0;
          else if (t === 1030) h.step = v0;
          else if (t !== 7020 && t !== 0) ok = false;
        }
        if (ok) {
          held = h;
          break;
        }
      }
      if (!held) return null;
      f.chance *= held.chance;
      if (held.start) start = true;
      if (held.at) f.at = held.at;
      if (held.lot !== undefined) f.lot = held.lot;
      if (held.step) f.step = held.step;
    }
    const d = r._activationTimeSecond || 0;
    if (start && r._skillTriggerType === 1 && d > 0 && d < 999) f.sec = d;
    return f;
  }

  // The effect types the estimates read: member Gekisou skills and snaps' Gekisou support skills.
  const TRIAL_FX = {
    just: new Set([13000, 13002, 13005, 4004]),
    combo: new Set([12000]),
    luck: new Set([11001, 11002, 11003, 11005]),
  };

  /** A row as an estimate's effect: {type, val, chance, sec, at, lot, step, xlim, unit, max}, or null. */
  function trialFx(m, r, view) {
    const f = trialRowFacts(m, r, view);
    if (!f) return null;
    const e = { type: r._skillEffectType, val: r._effectValue || 0, xlim: r._effectExecuteLimitCount || 0, ...f };
    if (e.type === 13002) {
      const cum = m.cumulative.get(r._skillCumulativeConditionID);
      e.unit = (cum && cum._conditionValues && cum._conditionValues[0]) || 1;
      e.max = (cum && cum._maxCumulativeCount) || 1;
    }
    return e;
  }

  const fxKey = (list) => list.map((e) => [e.type, e.val, e.chance, e.sec, e.at, e.lot, e.step, e.xlim].join(",")).join(";");

  /** The minimal member view the trial reads (member conditions, Gekisou skill) of card `c` at Gekisou skill `level`. */
  function trialView(m, c, level) {
    const ch = m.characters.get(c._characterID);
    const live = m.liveSkills.get(c._liveSkillID);
    const gk = m.gekisouSkills.get(c._gekisouSkillID);
    return {
      bandId: ch ? ch._bandID : 0, cardType: c._cardType, characterId: c._characterID, tags: c._bestMusicTagIDs || [],
      liveSkillCategories: live ? live._skillCategories || [] : [], gekisouSkillCategories: gk ? gk._skillCategories || [] : [],
      gekisouMissionType: gk ? gk._gekisouMissionType || 0 : 0, gekisouSkillId: c._gekisouSkillID || 0, gekisouSkillLevel: level,
    };
  }

  /** The effects a snap candidate (`gk`: its Gekisou support skills [id, level]) gives beside member candidate `mem`. */
  function trialSnapFx(m, goal, snap, mem) {
    if (!mem || !mem.view.gekisouSkillId || !snap.gk) return [];
    const cache = snap.fxCache || (snap.fxCache = new Map());
    const ck = goal + ":" + mem.id;
    if (cache.has(ck)) return cache.get(ck);
    const out = [];
    for (const [id, level] of snap.gk) {
      for (const r of m.gekisouSupportSkillEffects.get(id + ":" + level) || []) {
        if (!TRIAL_FX[goal].has(r._skillEffectType)) continue;
        const e = trialFx(m, r, mem.view);
        if (e) out.push(e);
      }
    }
    out.key = fxKey(out);
    cache.set(ck, out);
    return out;
  }

  /** The ranges of chart `sid` that play the goal's mission, as the estimates read them ({index, n, nj, sec, luck0}). */
  function trialRanges(battle, sid, goal) {
    const b = battle && battle.byScore && battle.byScore.get(sid);
    if (!b || !b.spans || !b.justRanges) return null;
    const out = [];
    (b.missions || []).forEach((ms, i) => {
      if (ms !== TRIAL_MISSION[goal]) return;
      const [nj, n] = b.justRanges[i] || [0, 0];
      const [a, z] = b.spans[i] || [0, 0];
      out.push({ index: i, n: n || 0, nj: nj || 0, sec: Math.max(0.001, (z - a) / 1000), luck0: b.luckRanges ? b.luckRanges[i] : null });
    });
    return out.length ? out : null;
  }

  /** The gain of the range's first lottery drawn at a minimum (11005 snaps: the highest that triggers applies, once). */
  function luckMinimumGain(ch, fx) {
    const mins = [];
    for (const e of fx) if (e.type === 11005 && luckMinimumOf(e.val) > 0) mins.push({ res: luckMinimumOf(e.val), c: e.chance });
    if (!mins.length) return 0;
    const value = (res) => LUCK_RESULT_POINTS[res] + (res === 3 ? ch.crit : 0) + ch.h[ch.next(0, res)];
    const plain = ch.probs[0].reduce((a, p, res) => a + p * value(res), 0);
    let gain = 0;
    let above = 0;
    for (let res = 3; res >= 1; res--) {
      const atLeast = 1 - mins.filter((x) => x.res >= res).reduce((a, x) => a * (1 - x.c), 1);
      const p = atLeast - above;
      above = atLeast;
      const q = p > 0 && luckMinimumProbs(ch.weights[0], res);
      if (q) gain += p * (q.reduce((a, x, r) => a + x * value(r), 0) - plain);
    }
    return gain;
  }

  /**
   * The estimated mission count of one range `rg` (trialRanges) for a deck of effects `fx` (trialFx): the Gekisou COMBO,
   * the JUST count at Just rate `justRate`, or the LUCK pt.
   */
  function trialRangeCount(m, goal, rg, fx, justRate) {
    const n = Math.max(1, Math.round(rg.n));
    const timeOf = (k) => ((k + 0.5) / n) * rg.sec;
    if (goal === "combo") {
      const ups = fx.filter((e) => e.type === 12000);
      let combo = 0;
      for (let k = 0; k < n; k++) {
        const t = timeOf(k);
        let s = 0;
        for (const e of ups) if (t < e.sec && combo >= e.at) s += e.val * e.chance;
        combo += Math.floor(1 + s);
      }
      return combo;
    }
    if (goal === "just") {
      const w = Math.min(1, rg.nj / n);
      const ups = fx.filter((e) => e.type === 13000 || e.type === 4004);
      const stacks = fx.filter((e) => e.type === 13002);
      const conv = fx.filter((e) => e.type === 13005 && e.step > 0).map((e) => ({ next: e.step, step: e.step, left: e.xlim || 1, chance: e.chance }));
      const bonus = (c) => stacks.reduce((a, e) => a + Math.min(Math.floor(c / e.unit), e.max) * e.val * e.chance, 0);
      // 13002 steps by the Just count before its own bonus (ournotes-deck recount.rs cum_base), the current Just included.
      const widened = new Map();
      let total = 0;
      let cum = 0;
      let perfect = 0;
      for (let k = 0; k < n; k++) {
        const t = timeOf(k);
        let per = 1;
        let F = 0;
        for (const e of ups) {
          if (t >= e.sec) continue;
          if (e.type === 13000) per += e.val * e.chance;
          else F += (e.val / 10000) * e.chance;
        }
        per = Math.floor(per);
        let wide = widened.get(F);
        if (wide === undefined) widened.set(F, (wide = widenedJustRate(justRate, F)));
        const j = w * wide;
        cum += j * per;
        total += j * (per + bonus(cum));
        perfect += 1 - j;
        for (const c of conv) {
          while (c.left > 0 && perfect >= c.next) {
            cum += c.chance * per;
            total += c.chance * (per + bonus(cum));
            c.left--;
            c.next += c.step;
          }
        }
      }
      return total;
    }
    let crit = 0;
    for (const e of fx) if (e.type === 11002 && e.lot === 3) crit += e.val * e.chance;
    const ch = luckChain(m, crit);
    const base = luckChain(m, 0);
    const g0 = rg.luck0 > 0 ? rg.luck0 / base.rate + base.gauge / 2 : LUCK_BASE_PER_NOTE * n;
    const b = g0 / n;
    const speed = fx.filter((e) => e.type === 11001);
    let G = 0;
    for (let k = 0; k < n; k++) {
      const t = timeOf(k);
      let g = 1;
      for (const e of speed) if (t < e.sec) g += (e.val / 10000) * e.chance;
      G += b * g;
    }
    for (const e of fx) if (e.type === 11003 && e.lot < 0) G += e.chance * (e.val / 10000) * ch.max;
    const lots = Math.max(0, G / ch.gauge - 0.5);
    const missed = 1 - Math.pow(1 - ch.miss, lots);
    for (const e of fx) if (e.type === 11003 && e.lot === 0) G += missed * e.chance * (e.val / 10000) * ch.max;
    return Math.max(0, ch.rate * (G - ch.gauge / 2) + luckMinimumGain(ch, fx));
  }

  /** A deck's effects: [{member, snap}] slot by slot (snaps act only beside a member with a Gekisou skill). */
  function trialDeckFx(m, goal, slots) {
    const fx = [];
    for (const sl of slots) {
      if (!sl.member) continue;
      fx.push(...(sl.member.fxBy ? sl.member.fxBy[goal] || [] : sl.member.fx));
      if (sl.snap) fx.push(...trialSnapFx(m, goal, sl.snap, sl.member));
    }
    return fx;
  }

  /** The estimated count of each range (index 0..2; null: another mission) and the best range's, `max`. */
  function trialDeckCount(m, goal, ranges, slots, justRate) {
    const fx = trialDeckFx(m, goal, slots);
    const out = [null, null, null];
    let max = 0;
    for (const rg of ranges) {
      const v = trialRangeCount(m, goal, rg, fx, justRate);
      out[rg.index] = v;
      if (v > max) max = v;
    }
    return { ranges: out, max };
  }

  /**
   * The best deck for chart ranges `ranges`: 5 members of distinct characters from `pool` (member candidates {id,
   * characterId, view, fx}) and snaps from `snapPool` (snap candidates {id, gk}) placed slot by slot. Every member set is
   * tried; its snaps go where their gains, each alone, add up best (a slot-mask DP), and the three best decks then swap
   * snaps one at a time while the whole deck's count rises (non-additive: windows widen together, minimums do not stack).
   */
  function trialBuildDeck(m, goal, ranges, pool, snapPool, justRate) {
    return trialBuildDeckBy((slots) => trialDeckCount(m, goal, ranges, slots, justRate).max, (sn, mem) => trialSnapFx(m, goal, sn, mem), pool, snapPool);
  }

  /**
   * trialBuildDeck for a deck value `count(slots)`; `snapFx(snap, member)` is what a snap does beside a member, and the
   * swaps also try `swapSnaps` (default: none beyond `snapPool`).
   */
  function trialBuildDeckBy(count, snapFx, pool, snapPool, swapSnaps) {
    const swapPool = swapSnaps ? [...snapPool, ...swapSnaps.filter((s) => !snapPool.includes(s))] : snapPool;
    const size = Math.min(5, new Set(pool.map((c) => c.characterId)).size);
    const sets = [];
    const pick = [];
    const chars = new Set();
    (function rec(i) {
      if (pick.length === size) {
        sets.push(pick.slice());
        return;
      }
      if (pool.length - i < size - pick.length) return;
      for (let k = i; k < pool.length; k++) {
        if (chars.has(pool[k].characterId)) continue;
        chars.add(pool[k].characterId);
        pick.push(pool[k]);
        rec(k + 1);
        pick.pop();
        chars.delete(pool[k].characterId);
      }
    })(0);
    const decks = [];
    for (const mems of sets) {
      const slots = mems.map((member) => ({ member, snap: null }));
      const base = count(slots);
      if (!snapPool.length) {
        decks.push({ slots, value: base });
        continue;
      }
      const gainCache = new Map();
      const gain = snapPool.map((sn) =>
        mems.map((mem, i) => {
          const fx = snapFx(sn, mem);
          if (!fx.length) return 0;
          const key = sn.id + "|" + fx.key;
          if (!gainCache.has(key)) {
            const trial = slots.map((sl, k) => (k === i ? { member: sl.member, snap: sn } : sl));
            gainCache.set(key, count(trial) - base);
          }
          return gainCache.get(key);
        }));
      // dp[mask]: the best summed gain with the slots of `mask` taken, over the snaps seen so far.
      let dp = new Map([[0, { v: 0, at: [] }]]);
      snapPool.forEach((sn, s) => {
        const nd = new Map(dp);
        for (const [mask, st] of dp) {
          for (let i = 0; i < mems.length; i++) {
            if (mask & (1 << i) || !(gain[s][i] > 0)) continue;
            const nm = mask | (1 << i);
            const v = st.v + gain[s][i];
            if (!nd.has(nm) || nd.get(nm).v < v) nd.set(nm, { v, at: [...st.at, [i, s]] });
          }
        }
        dp = nd;
      });
      let best = { v: 0, at: [] };
      for (const st of dp.values()) if (st.v > best.v) best = st;
      const assigned = slots.map((sl) => ({ ...sl }));
      for (const [i, s] of best.at) assigned[i].snap = snapPool[s];
      decks.push({ slots: assigned, value: best.at.length ? count(assigned) : base });
    }
    decks.sort((a, b) => b.value - a.value);
    for (const d of decks.slice(0, 3)) {
      for (let pass = 0; pass < 3; pass++) {
        let improved = false;
        for (let i = 0; i < d.slots.length; i++) {
          const used = new Set(d.slots.map((sl) => sl.snap && sl.snap.id));
          for (const sn of [null, ...swapPool]) {
            if (sn && used.has(sn.id)) continue;
            const trial = d.slots.map((sl, k) => (k === i ? { member: sl.member, snap: sn } : sl));
            const v = count(trial);
            if (v > d.value + 1e-9) {
              d.slots = trial;
              d.value = v;
              improved = true;
              used.clear();
              for (const sl of d.slots) if (sl.snap) used.add(sl.snap.id);
            }
          }
        }
        if (!improved) break;
      }
    }
    decks.sort((a, b) => b.value - a.value);
    return decks[0] || { slots: [], value: 0 };
  }

  /**
   * The estimated count per range of a deck on chart `scoreId` ({ranges, max}; null without the chart's ranges):
   * `members` [{id, gekisouSkillLevel}] and `snaps` [{id, rank} or null] slot by slot.
   */
  function trialEstimate(m, goal, battle, scoreId, members, snaps, justRate) {
    const ranges = trialRanges(battle, scoreId, goal);
    if (!ranges || !TRIAL_FX[goal]) return null;
    const slots = members.map((o, i) => {
      const c = m.memberCards.get(o.id);
      if (!c) return { member: null, snap: null };
      const maxLv = m.gekisouSkillMaxLevel.get(c._gekisouSkillID) || 1;
      const lv = Math.min(maxLv, Math.max(1, Math.floor(Number(o.gekisouSkillLevel) || 1)));
      const view = trialView(m, c, lv);
      const fx = [];
      for (const r of m.gekisouSkillEffects.get(c._gekisouSkillID + ":" + lv) || []) {
        if (!TRIAL_FX[goal].has(r._skillEffectType)) continue;
        const e = trialFx(m, r, view);
        if (e) fx.push(e);
      }
      const so = snaps && snaps[i];
      const s = so && m.snaps.get(so.id);
      const rk = s && m.supportRank.get(s._supportCardRankGroup + ":" + Math.min(5, Math.max(1, so.rank || 1)));
      const gk = rk
        ? [[s._gekisouSupportSkillId01, rk._gekisouSupportSkill01Level], [s._gekisouSupportSkillId02, rk._gekisouSupportSkill02Level]].filter(([id, l]) => id > 0 && l > 0)
        : null;
      return { member: { id: o.id, characterId: c._characterID, view, fx }, snap: gk ? { id: so.id, gk } : null };
    });
    return trialDeckCount(m, goal, ranges, slots, justRate == null ? 0.05 : justRate);
  }

  function rowConditions(m, e) {
    const out = [];
    for (const g of [e._skillTriggerConditionGroup, e._skillConditionGroup, e._skillReleaseConditionGroup]) {
      for (const cs of g > 0 ? m.conditionSets.get(g) || [] : []) {
        for (const cid of cs._conditionIds || []) {
          const c = m.skillConditions.get(cid);
          if (c) out.push(c);
        }
      }
    }
    return out;
  }

  function trialBandFlag(m, e) {
    const bandCond = rowConditions(m, e).find((c) => c._conditionType === 5000);
    if (!bandCond) return "any";
    return bandCond._isPositive ? "match" : "base";
  }

  function formatDuration(sec) {
    return !sec || sec >= 999 ? "全區間" : `區間開始 ${sec} 秒內`;
  }

  function conditionValue(m, r, type) {
    const c = rowConditions(m, r).find((x) => x._conditionType === type);
    return (c && c._conditionValues && c._conditionValues[0]) || 0;
  }

  const step1030 = (m, r) => conditionValue(m, r, 1030);

  // The least lottery result an 11005 row of value `val` guarantees, as the game names results.
  function luckTierLabel(val) {
    return ["", "LUCKY 以上", "SUPER LUCKY 以上", "LUCKY RUSH"][luckMinimumOf(val)] || `第 ${val} 階`;
  }

  function hasTargetJudgement(m, r, j) {
    return (targetsOf(m, r._skillTargetIDs) || []).some((t) => t._judgement === j);
  }

  // Orders the rows of one effect (band-matched or not, LIFE alternatives) for the description: the stronger first.
  function trialRowMetric(m, type, r) {
    const val = r._effectValue || 0;
    const dur = r._activationTimeSecond || 0;
    const time = !dur || dur >= 999 ? 1000 : Math.min(dur, 30) * 10;
    if (type === 13005) return (r._effectExecuteLimitCount || r._effectLimitCount || 1) * 1000 - step1030(m, r);
    if (type === 11005 || type === 11003) return val * 1000 + conditionValue(m, r, 4011);
    if (type === 12004) return (r._effectLimitCount || 0) * 10000 + (hasTargetJudgement(m, r, 2) ? 5000 : 0) + time;
    if (type === 12006) return (r._effectLimitCount || 0) * 10 + (hasTargetJudgement(m, r, 3) ? 1 : 0);
    if (type === 3003) return dur;
    if (type === 13000 || type === 12000 || type === 11001 || type === 4004) return val * 10000 + time;
    return val;
  }

  /** The description of a row ([text, score]: score orders cards where no estimate does). */
  function formatTrialRow(m, type, r, extraNotes, isSnap, lowVal) {
    const val = r._effectValue || 0;
    const lim = r._effectLimitCount || 0;
    const execLim = r._effectExecuteLimitCount || 0;
    const dur = r._activationTimeSecond || 0;
    const notes = [];
    const wrap = (head, score) => {
      for (const x of extraNotes || []) if (x) notes.push(x);
      return [head + (notes.length ? `（${notes.join("；")}）` : ""), score];
    };
    const valText = lowVal != null && lowVal !== val ? `+${lowVal}～+${val}` : `+${val}`;
    const pct = (v) => `${Math.round(v / 100)}%`;
    if (type === 13000) {
      notes.push(formatDuration(dur));
      if (lowVal != null && lowVal !== val) notes.push("LIFE 高時取高值");
      return wrap(`JUST 獲得量 ${valText}`, trialRowMetric(m, type, r));
    }
    if (type === 13002) {
      const cum = m.cumulative.get(r._skillCumulativeConditionID);
      const step = (cum && cum._conditionValues && cum._conditionValues[0]) || "?";
      const max = (cum && cum._maxCumulativeCount) || 1;
      notes.push(`最多 ${max} 次，之後每個 JUST +${val * max}`);
      return wrap(`每獲得 ${step} 個 JUST，JUST 獲得量 +${val}`, val * max * 1000);
    }
    if (type === 12000) {
      const at = conditionValue(m, r, 7005);
      if (at > 1) return wrap(`激奏 COMBO ${at} 以上時，激奏 COMBO 獲得量 ${valText}`, trialRowMetric(m, type, r));
      notes.push(at === 1 ? "LIFE 高時取高值" : formatDuration(dur));
      return wrap(`激奏 COMBO 獲得量 ${valText}`, trialRowMetric(m, type, r));
    }
    if (type === 11001) {
      notes.push(formatDuration(dur));
      return wrap(`LUCK 抽選量條累積 +${pct(val)}`, trialRowMetric(m, type, r));
    }
    if (type === 11002) return wrap(`LUCKY RUSH 中選時 LUCK pt ${valText}`, val * 100);
    if (type === 11003) {
      const chance = conditionValue(m, r, 4011);
      if (isSnap) {
        notes.push(`每區 ${execLim || 1} 次`);
        return wrap(`抽到 NO LUCK 時獲得 ${pct(val)} 抽選量條`, val);
      }
      notes.push("LIFE 700 以上的機率");
      return wrap(`LUCK 激奏開始時 ${chance}% 機率獲得 ${pct(val)} 抽選量條`, chance * 10);
    }
    if (type === 13005) {
      const step = step1030(m, r);
      notes.push(`每區最多 ${execLim || lim || 1} 次`);
      return wrap(`每 ${step || "?"} 個 PERFECT 轉 1 個 JUST`, trialRowMetric(m, type, r) * 10);
    }
    if (type === 4004) {
      notes.push(formatDuration(dur));
      return wrap(`JUST 判定範圍 +${pct(val)}`, trialRowMetric(m, type, r));
    }
    if (type === 12004) {
      notes.push(formatDuration(dur), `每區最多 ${lim || 1} 次`);
      // Scored as the MISSes it may catch over three ranges (a range lasting about 25 s), as 12006 value 3 is.
      const cover = !dur || dur >= 999 ? 1 : Math.min(1, dur / 25);
      return wrap(`激奏 COMBO 區間 ${hasTargetJudgement(m, r, 2) ? "BAD・MISS" : "MISS"} 不斷激奏 COMBO`, (lim || 1) * 3 * cover * 100);
    }
    if (type === 12006) {
      if (val === 3) {
        notes.push(`全場最多 ${lim || 1} 次`, "不斷 COMBO、不扣 LIFE");
        return wrap("BAD・MISS 轉 GOOD", (lim || 1) * 100);
      }
      const good = hasTargetJudgement(m, r, 3);
      notes.push(`最多 ${lim || 1} 次`);
      const head = isSnap && dur > 0 && dur < 999 ? `配對成員的演出技能發動後 ${dur} 秒內，` : "";
      return wrap(`${head}${good ? "GREAT・GOOD" : "GREAT"} 轉 PERFECT`, (lim || 1) * 10 + (good ? 5 : 0));
    }
    if (type === 11005) {
      const chance = conditionValue(m, r, 4011);
      return wrap(`LUCK 激奏開始時 ${chance}% 機率，第一次抽選至少 ${luckTierLabel(val || 2)}`, val * 5000 + chance);
    }
    if (type === 3001) {
      notes.push("每場 1 次", "可回復到 LIFE 上限的 2 倍");
      return wrap(`配對成員的演出技能發動時回復 LIFE +${val}`, val);
    }
    if (type === 3003) {
      // Two kinds: a last guard when LIFE falls to 100 or less (2003), and one after the first BAD or worse (1020).
      const low = conditionValue(m, r, 2003);
      if (low) return wrap(`LIFE ${low} 以下時 ${dur} 秒內 LIFE 不減少（1 次）`, dur);
      return wrap(`第一次出現 BAD 以下後 ${dur} 秒內 LIFE 不減少（1 次）`, dur * 20);
    }
    return [null, 0];
  }

  // Snaps that keep LIFE up: what the Gekisou goals' free snap slots take when a member's skill wants LIFE (2001).
  const TRIAL_LIFE_SNAPS = [["supportSkillEffects", (r) => r._skillEffectType === 3001 || (r._skillEffectType === 12006 && r._effectValue === 3)]];

  // Per goal: the member Gekisou effects that count (estimated goals), the snap rows that help, by table, and the snaps
  // for slots left over (only where they keep a member's LIFE condition).
  const TRIAL_SKILL_TYPES = {
    just: {
      member: (r) => r._skillEffectType === 13000 || r._skillEffectType === 13002,
      snaps: [["gekisouSupportSkillEffects", (r) => r._skillEffectType === 13005 || r._skillEffectType === 4004]],
      fallback: TRIAL_LIFE_SNAPS,
    },
    combo: {
      member: (r) => r._skillEffectType === 12000,
      snaps: [
        ["gekisouSupportSkillEffects", (r) => r._skillEffectType === 12004],
        ["supportSkillEffects", (r) => r._skillEffectType === 12006 && r._effectValue === 3],
      ],
      fallback: TRIAL_LIFE_SNAPS,
    },
    luck: {
      member: (r) => r._skillEffectType === 11001 || r._skillEffectType === 11002 || r._skillEffectType === 11003,
      snaps: [["gekisouSupportSkillEffects", (r) => r._skillEffectType === 11005 || r._skillEffectType === 11003]],
      fallback: TRIAL_LIFE_SNAPS,
    },
    life: {
      member: null,
      // Heals, BAD・MISS → GOOD (a GOOD costs no LIFE) and the guards.
      snaps: [["supportSkillEffects", (r) => r._skillEffectType === 3001 || r._skillEffectType === 3003 || (r._skillEffectType === 12006 && r._effectValue === 3)]],
      fallback: [],
    },
    judge: {
      member: null,
      // GOOD以下 missions (notesJudgement 3) count GOOD, BAD and MISS: only the rows turning GOOD into PERFECT help.
      snaps: (opts) => [["supportSkillEffects", (r) => r._skillEffectType === 12006 && r._effectValue === 5 && (opts.notesJudgement !== 3 || hasTargetJudgement(opts.master, r, 3))]],
      fallback: [],
    },
    fc: {
      member: null,
      snaps: [["supportSkillEffects", (r) => r._skillEffectType === 12006 && r._effectValue === 3]],
      fallback: [],
    },
  };

  function nonBandNote(m, type, baseRow, best) {
    if (type === 13005) {
      const bStep = step1030(m, baseRow);
      const mStep = step1030(m, best);
      const bCnt = baseRow._effectExecuteLimitCount || baseRow._effectLimitCount || 1;
      const mCnt = best._effectExecuteLimitCount || best._effectLimitCount || 1;
      if (bStep !== mStep) return `非同團每 ${bStep} 個`;
      if (bCnt !== mCnt) return `非同團最多 ${bCnt} 次`;
      return "";
    }
    if (type === 11005) return `非同團 ${luckTierLabel(baseRow._effectValue || 2)}`;
    if (type === 12004) {
      if (hasTargetJudgement(m, best, 2) && !hasTargetJudgement(m, baseRow, 2)) return "非同團僅 MISS";
      return `非同團 ${baseRow._effectLimitCount || 1} 次`;
    }
    if (type === 12006) {
      if ((baseRow._effectLimitCount || 1) !== (best._effectLimitCount || 1)) return `非同團 ${baseRow._effectLimitCount || 1} 次`;
      if (hasTargetJudgement(m, best, 3) && !hasTargetJudgement(m, baseRow, 3)) return "非同團僅 GREAT";
      return "";
    }
    if (type === 4004 || type === 11003) return `非同團 +${Math.round((baseRow._effectValue || 0) / 100)}%`;
    if (type === 3001) return `非同團 +${baseRow._effectValue || 0}`;
    if (type === 3003) return `非同團 ${baseRow._activationTimeSecond || 0} 秒`;
    return "";
  }

  function rowMatchBandIds(m, list) {
    const out = new Set();
    for (const r of list) {
      for (const c of rowConditions(m, r)) {
        if (c._conditionType !== 5000 || !c._isPositive) continue;
        for (const t of targetsOf(m, c._conditionTargetIDs) || []) {
          if (t._bandID > 0) out.add(t._bandID);
        }
      }
    }
    return [...out];
  }

  function collectSnapSlotEffects(m, tableName, skillId, level, rowPred) {
    const rows = (m[tableName].get(skillId + ":" + level) || []).filter(rowPred);
    const byType = new Map();
    for (const r of rows) {
      const k = r._skillEffectType === 12006 ? `12006:${r._effectValue || 0}` : String(r._skillEffectType);
      if (!byType.has(k)) byType.set(k, []);
      byType.get(k).push(r);
    }
    const items = [];
    for (const list of byType.values()) {
      const type = list[0]._skillEffectType;
      let best = list[0];
      let bestMetric = -Infinity;
      let baseRow = null;
      let matchRow = null;
      for (const r of list) {
        const flag = trialBandFlag(m, r);
        if (flag === "base") baseRow = r;
        else if (flag === "match") matchRow = r;
        const metric = trialRowMetric(m, type, r);
        if (metric >= bestMetric) {
          bestMetric = metric;
          best = r;
        }
      }
      const extra = [];
      if (matchRow && !baseRow) extra.push("需同團");
      else if (baseRow && matchRow && trialRowMetric(m, type, baseRow) !== trialRowMetric(m, type, matchRow) && best === matchRow) {
        extra.push(nonBandNote(m, type, baseRow, best));
      }
      const [desc, score] = formatTrialRow(m, type, best, extra, true, null);
      if (desc) items.push({ type, desc, score, matchBandIds: rowMatchBandIds(m, list) });
    }
    return items;
  }

  /** Snaps with rows `sources` ([[table, rowPred]]) accepts, best first; `gk` lists their Gekisou support skills. */
  function collectMatchingSnaps(m, ownedS, ownedOnly, sources, skipIds) {
    const out = [];
    for (const s of m.snaps.values()) {
      if (skipIds && skipIds.has(s._id)) continue;
      const own = ownedS.get(s._id);
      if (ownedOnly && !own) continue;
      const rank = own ? Math.min(5, Math.max(1, own.rank || 1)) : 5;
      const rk = m.supportRank.get(s._supportCardRankGroup + ":" + rank) || m.supportRank.get(s._supportCardRankGroup + ":1");
      if (!rk) continue;
      const gk = [[s._gekisouSupportSkillId01, rk._gekisouSupportSkill01Level], [s._gekisouSupportSkillId02, rk._gekisouSupportSkill02Level]]
        .filter(([sid, lv]) => sid > 0 && lv > 0);
      const sup = [[s._supportSkillId01, rk._supportSkill01Level], [s._supportSkillId02, rk._supportSkill02Level]].filter(([sid, lv]) => sid > 0 && lv > 0);
      const items = [];
      const rows = [];
      for (const [tableName, rowPred] of sources) {
        for (const [sid, lv] of tableName === "gekisouSupportSkillEffects" ? gk : sup) {
          items.push(...collectSnapSlotEffects(m, tableName, sid, lv, rowPred));
          rows.push(...(m[tableName].get(sid + ":" + lv) || []).filter(rowPred));
        }
      }
      if (!items.length) continue;
      const bands = [];
      const matchBandIds = [];
      for (const cid of s._characterIDs || []) {
        const ch = m.characters.get(cid);
        if (ch && !bands.includes(ch._bandID)) bands.push(ch._bandID);
      }
      for (const it of items) {
        for (const bid of it.matchBandIds || []) if (!matchBandIds.includes(bid)) matchBandIds.push(bid);
      }
      out.push({
        kind: "snap",
        id: s._id,
        rarity: s._rarity,
        cardType: s._cardType,
        assetId: s._assetID,
        bandIds: bands,
        matchBandIds,
        owned: !!own,
        level: own ? own.level : null,
        rank,
        gk,
        rows,
        effects: items.map((x) => x.desc),
        score: items.reduce((a, b) => a + b.score, 0),
      });
    }
    out.sort((a, b) => b.score - a.score || (b.owned ? 1 : 0) - (a.owned ? 1 : 0) || b.rarity - a.rarity || a.id - b.id);
    return out;
  }

  /** Optimal 1-to-1 pairing of up to 5 members and 5 snaps maximizing snap band matches. */
  function pairTrialSlots(members, snaps) {
    const n = Math.max(members.length, snaps.length);
    if (!n) return [];
    const padS = Array.from({ length: n }, (_, i) => snaps[i] || null);
    const used = new Array(n).fill(false);
    const cur = new Array(n);
    let bestScore = -1;
    let bestPerm = padS.slice();
    const pairScore = (mem, sn) => {
      if (!mem || !sn || !(sn.matchBandIds || []).includes(mem.bandId)) return 0;
      return (sn.filler ? 100 : 10000) + Math.min(99, (sn.score || 0) / 1000);
    };
    function dfs(i, acc) {
      if (i === n) {
        if (acc > bestScore) {
          bestScore = acc;
          bestPerm = cur.slice();
        }
        return;
      }
      for (let j = 0; j < n; j++) {
        if (used[j]) continue;
        used[j] = true;
        cur[i] = padS[j];
        dfs(i + 1, acc + pairScore(members[i], padS[j]));
        used[j] = false;
      }
    }
    dfs(0, 0);
    return Array.from({ length: n }, (_, i) => {
      const member = members[i] || null;
      const snap = bestPerm[i] || null;
      const bandMatched = !!(member && snap && (snap.matchBandIds || []).includes(member.bandId));
      return { member, snap, bandMatched };
    });
  }

  // Members without a skill for the goal that fill a slot, best first (owned, level, rarity), as trial cards.
  function trialFillers(m, ownedM, ownedOnly, skip, needGekisou) {
    const out = [];
    for (const c of m.memberCards.values()) {
      if (skip.has(c._id)) continue;
      const own = ownedM.get(c._id);
      if (ownedOnly && !own) continue;
      if (needGekisou && !(c._gekisouSkillID > 0)) continue;
      const maxLv = m.gekisouSkillMaxLevel.get(c._gekisouSkillID) || 1;
      const lv = own ? Math.min(maxLv, Math.max(1, Math.floor(Number(own.gekisouSkillLevel) || 1))) : maxLv;
      const ch = m.characters.get(c._characterID);
      out.push({
        kind: "member", id: c._id, characterId: c._characterID, bandId: ch ? ch._bandID : 0, rarity: c._rarity, cardType: c._cardType,
        assetId: c._assetID, owned: !!own, level: own ? own.level : null, skillLevel: lv, maxSkillLevel: maxLv, filler: true, score: 0,
        view: trialView(m, c, lv), fx: [],
      });
    }
    out.sort((a, b) => (b.owned ? 1 : 0) - (a.owned ? 1 : 0) || (b.level || 0) - (a.level || 0) || b.rarity - a.rarity || a.id - b.id);
    return out;
  }

  function fillerText(card, bandMatch, withSkills) {
    card.bandMatch = bandMatch;
    card.fillerLabel = bandMatch ? "同團搭配" : "自由位置";
    card.effects = [bandMatch
      ? "讓同一格的快照發動同團效果"
      : withSkills
        ? "不影響這個任務（可換成活動加成或高綜合力的卡；激奏任務要有激奏技能的卡，快照才會發動）"
        : "不影響這個任務（可換成活動加成或高綜合力的卡）"];
    return card;
  }

  /**
   * What the snaps of a LIFE, judgement or FULL COMBO deck do (`slots` [{member, snap}], each snap's rows acting as its
   * slot's member decides): heal (3001, once per live: every member's live skill fires once at the 5 skill events;
   * heals may go up to twice the LIFE), conv (BAD・MISS → GOOD, 12006 value 3, whole live), guard (3003 after the first
   * BAD or worse, seconds; overlapping, so the longest), lowGuard (3003 at LIFE 100 or less), windows (12006 value 5:
   * [{lim, sec, good}] after the member's live skill), tolerable (MISSes, 100 LIFE each, the deck absorbs and still
   * ends at LIFE `count`, if no heal is wasted at the cap) and value (what the goal's deck search maximizes).
   */
  function trialSnapValue(m, goal, slots, opts) {
    const out = { heal: 0, conv: 0, guard: 0, lowGuard: 0, windows: [] };
    for (const sl of slots) {
      if (!sl.snap || !sl.member) continue;
      for (const r of sl.snap.rows || []) {
        if (!snapRowHolds(m, sl.member.view, r)) continue;
        const t = r._skillEffectType;
        const v = r._effectValue || 0;
        const lim = r._effectLimitCount || 0;
        const sec = r._activationTimeSecond || 0;
        if (t === 3001) out.heal += v;
        else if (t === 12006 && v === 3) out.conv += lim;
        else if (t === 12006 && v === 5) out.windows.push({ lim, sec, good: hasTargetJudgement(m, r, 3) });
        else if (t === 3003) {
          if (conditionValue(m, r, 2003)) out.lowGuard = Math.max(out.lowGuard, sec);
          else out.guard = Math.max(out.guard, sec);
        }
      }
    }
    const need = Math.max(1, opts.count || TRIAL_LIFE);
    out.tolerable = Math.max(0, Math.floor((Math.min(2 * TRIAL_LIFE, TRIAL_LIFE + out.heal) - need) / 100)) + out.conv;
    if (goal === "life") out.value = out.tolerable * 1000 + out.guard * 10 + (need <= 100 ? out.lowGuard : 0);
    else if (goal === "judge") {
      // Few GREATs fall in a window, so a higher limit rarely matters: GOOD coverage first for GOOD以下.
      const good = opts.notesJudgement === 3;
      out.value = out.windows.reduce((a, w) => a + (good ? (w.good ? 100 + w.lim : 0) : 100 + w.lim + (w.good ? 1 : 0)), 0);
    } else out.value = out.conv;
    return out;
  }

  /**
   * Up to 5 snaps for a LIFE, judgement or FULL COMBO goal, paired with distinct characters.
   * Keep LIFE guards and judgement conversions in the search even when heals rank higher individually.
   */
  function trialSnapDeck(m, goal, cands, fillers, opts) {
    const goodOnly = goal === "judge" && opts.notesJudgement === 3;
    // For GOOD missions, the candidate rows already exclude GREAT-only conversions.
    const eligible = goodOnly
      ? cands.filter((sn) => fillers.some((f) => sn.rows.some((r) => snapRowHolds(m, f.view, r))))
      : cands;
    const top = eligible.slice(0, 10);
    if (goal === "life") {
      for (const sn of eligible.slice(10)) {
        if (sn.rows.some((r) => r._skillEffectType !== 3001)) top.push(sn);
      }
    }
    const k = Math.min(5, top.length);
    const matchers = top.map((sn) => {
      const rows = (sn.rows || []).filter((r) => rowConditions(m, r).some((c) => c._conditionType === 5000 && c._isPositive));
      return (v) => rows.some((r) => snapRowHolds(m, v, r));
    });
    let best = null;
    const pick = [];
    const evaluate = () => {
      const used = new Set();
      const slots = pick.map((j) => {
        const mem = fillers.find((f) => !used.has(f.characterId) && matchers[j](f.view));
        if (mem) used.add(mem.characterId);
        return { member: mem || null, snap: top[j], bandMatched: !!mem };
      });
      for (const sl of slots) {
        if (sl.member) continue;
        const f = fillers.find((x) => !used.has(x.characterId));
        if (f) {
          used.add(f.characterId);
          sl.member = f;
        }
      }
      // Several snaps may compete for the same band member. Leave the ineffective slots free.
      if (goodOnly) {
        for (const sl of slots) {
          if (!sl.member || !sl.snap.rows.some((r) => snapRowHolds(m, sl.member.view, r))) {
            sl.snap = null;
            sl.bandMatched = false;
          }
        }
      }
      const val = trialSnapValue(m, goal, slots, opts);
      if (!best || val.value > best.val.value) best = { slots, val };
    };
    (function rec(i) {
      if (pick.length === k) return evaluate();
      for (let j = i; j <= top.length - (k - pick.length); j++) {
        pick.push(j);
        rec(j + 1);
        pick.pop();
      }
    })(0);
    if (!best) best = { slots: [], val: trialSnapValue(m, goal, [], opts) };
    const used = new Set(best.slots.map((sl) => sl.member && sl.member.characterId));
    const slots = best.slots.map((sl) => ({ member: sl.member ? fillerText({ ...sl.member }, sl.bandMatched, false) : null, snap: sl.snap, bandMatched: sl.bandMatched }));
    for (const f of fillers) {
      if (slots.length >= 5) break;
      if (used.has(f.characterId)) continue;
      used.add(f.characterId);
      slots.push({ member: fillerText({ ...f }, false, false), snap: null, bandMatched: false });
    }
    return { slots, value: best.val };
  }

  /**
   * Lists helpful member cards, snaps, a deck of 5 slots, and charts for a Trial Mission goal: "just" | "combo" | "luck"
   * (a Gekisou range's count: the deck and the charts are ranked by its estimate, at `justRate` for JUST) | "life" |
   * "judge" (`notesJudgement` 3: GOOD以下, else GREAT以下) | "fc". `scoreId` asks for the deck of that chart (else the
   * chart with the highest estimate).
   */
  /**
   * The charts the trial helper's filters allow (opts: musicIds, else the songs out by `now`; bandId, difficulties,
   * minLevel, maxLevel, minNotes), each {mu, sid, diff, level, missions (the Gekisou range types), judgedNotes,
   * totalNotes, lengthSec}.
   */
  function trialChartBase(m, opts) {
    const now = opts.now || new Date();
    const minLv = opts.minLevel || 0;
    const maxLv = opts.maxLevel || 0;
    const minNotes = opts.minNotes || 0;
    const diffs = opts.difficulties && opts.difficulties.length ? opts.difficulties : null;
    const bandId = Number(opts.bandId) || 0;
    const allowedMusics = opts.musicIds ? new Set(opts.musicIds) : null;
    const battle = opts.battle;
    const chartNotes = opts.chartNotes;
    const lengths = opts.lengths;
    const out = [];
    for (const mu of m.musics.values()) {
      if (allowedMusics && !allowedMusics.has(mu._id)) continue;
      if (!allowedMusics && mu._startAt && parseTime(mu._startAt) > now) continue;
      if (bandId > 0 && !(mu._bandIDs || []).includes(bandId)) continue;
      const baseMissions = [mu._gekisouMission1 || 0, mu._gekisouMission2 || 0, mu._gekisouMission3 || 0];
      for (const [key, diff] of DIFFS) {
        if (diffs && !diffs.includes(diff)) continue;
        const sid = mu[key];
        const sc = m.musicScores.get(sid);
        if (!sc) continue;
        const lv = sc._musicScoreLevel;
        if (minLv && lv < minLv) continue;
        if (maxLv && lv > maxLv) continue;
        const n = chartNotes && chartNotes.get(sid);
        const judgedNotes = (n && n.judged) || sc._fullComboCount || null;
        if (minNotes && (judgedNotes == null || judgedNotes < minNotes)) continue;
        const b = battle && battle.byScore && battle.byScore.get(sid);
        out.push({
          mu, sid, diff, level: lv, missions: (b && b.missions) || baseMissions, judgedNotes,
          totalNotes: (n && n.total) || sc._fullComboCount || null, lengthSec: (lengths && lengths.get(sid)) || null,
        });
      }
    }
    return out;
  }

  /**
   * Member cards with a Gekisou skill row `pred` accepts, as trial candidates: `fxBy` per goal of `goals` the effects
   * the estimates read (`fx`: the first goal's), `gainGoal` the first goal one of its rows counts for.
   */
  function trialMemberCands(m, pred, goals, ownedM, ownedOnly) {
    const out = [];
    for (const c of m.memberCards.values()) {
      const own = ownedM.get(c._id);
      if (ownedOnly && !own) continue;
      const maxLv2 = m.gekisouSkillMaxLevel.get(c._gekisouSkillID) || 1;
      const lv = own ? Math.min(maxLv2, Math.max(1, Math.floor(Number(own.gekisouSkillLevel) || 1))) : maxLv2;
      const all = m.gekisouSkillEffects.get(c._gekisouSkillID + ":" + lv) || [];
      const rows = all.filter(pred);
      if (!rows.length) continue;
      const byType = new Map();
      for (const r of rows) {
        if (!byType.has(r._skillEffectType)) byType.set(r._skillEffectType, []);
        byType.get(r._skillEffectType).push(r);
      }
      const descs = [];
      let score = 0;
      for (const [type, list] of byType) {
        const sorted = list.slice().sort((a, b) => trialRowMetric(m, type, b) - trialRowMetric(m, type, a));
        const best = sorted[0];
        const low = sorted[sorted.length - 1];
        const [desc, s] = formatTrialRow(m, type, best, null, false, low !== best ? low._effectValue : null);
        if (desc) descs.push(desc);
        score += s;
      }
      if (!descs.length) continue;
      const view = trialView(m, c, lv);
      const fxBy = {};
      for (const g of goals) {
        fxBy[g] = [];
        for (const r of all) {
          if (!TRIAL_FX[g] || !TRIAL_FX[g].has(r._skillEffectType)) continue;
          const e = trialFx(m, r, view);
          if (e) fxBy[g].push(e);
        }
      }
      // A LIFE condition (2001): the skill is stronger (or more likely) while LIFE stays high.
      const lifeCond = all.some((r) => rowConditions(m, r).some((x) => x._conditionType === 2001));
      out.push({
        kind: "member", id: c._id, characterId: c._characterID, bandId: view.bandId, rarity: c._rarity, cardType: c._cardType,
        assetId: c._assetID, owned: !!own, level: own ? own.level : null, skillLevel: lv, maxSkillLevel: maxLv2,
        effects: descs, score, view, fx: fxBy[goals[0]], fxBy, lifeCond,
        gainGoal: goals.find((g) => TRIAL_SKILL_TYPES[g].member && rows.some(TRIAL_SKILL_TYPES[g].member)) || goals[0],
      });
    }
    return out;
  }

  // Plain output: no views, effects or caches.
  function trialPlain(c) {
    if (!c) return c;
    const { view, fx, fxBy, fxCache, mixCache, gk, rows, ...rest } = c;
    return rest;
  }

  function trialHelper(opts) {
    if (opts.goal === "mixed") return trialMixHelper(opts);
    const m = opts.master;
    const goal = TRIAL_SKILL_TYPES[opts.goal] ? opts.goal : "just";
    const spec = TRIAL_SKILL_TYPES[goal];
    const estimated = !!TRIAL_MISSION[goal];
    const ownedOnly = !!opts.ownedOnly;
    const justRate = opts.justRate == null ? 0.05 : Math.min(1, Math.max(0, opts.justRate));
    const ownedM = new Map((opts.members || []).map((x) => [x.id, x]));
    const ownedS = new Map((opts.snaps || []).map((x) => [x.id, x]));
    const snapSources = typeof spec.snaps === "function" ? spec.snaps({ ...opts, master: m }) : spec.snaps;

    // Charts first: the estimates need them.
    const battle = opts.battle;
    const chartsOut = [];
    const missionNeed = TRIAL_MISSION[goal] || 0;
    for (const x of trialChartBase(m, opts)) {
      const sections = missionNeed ? x.missions.filter((t) => t === missionNeed).length : 0;
      if (missionNeed && !sections) continue;
      let rangeMax = null;
      let rangeTotal = null;
      const ranges = estimated ? trialRanges(battle, x.sid, goal) : null;
      if (ranges) {
        const counts = ranges.map((r) => (goal === "just" ? r.nj : r.n));
        rangeTotal = counts.reduce((a, c) => a + c, 0);
        rangeMax = Math.max(...counts);
      }
      chartsOut.push({
        scoreId: x.sid, musicId: x.mu._id, bandIds: x.mu._bandIDs || [], difficulty: x.diff, level: x.level, sections,
        primary: estimated ? null : x.judgedNotes, rangeMax, rangeTotal, judgedNotes: x.judgedNotes,
        totalNotes: x.totalNotes, lengthSec: x.lengthSec, ranges, estimate: null,
      });
    }

    // Member cards with an effect the goal counts.
    const allMembers = spec.member ? trialMemberCands(m, spec.member, [goal], ownedM, ownedOnly) : [];
    for (const c of allMembers) delete c.gainGoal;
    const allSnaps = collectMatchingSnaps(m, ownedS, ownedOnly, snapSources, null);
    const fallbackSnaps = (skip) => collectMatchingSnaps(m, ownedS, ownedOnly, spec.fallback, skip).map((s) => ({ ...s, filler: true, fillerLabel: "保持 LIFE" }));
    let snapSummary = null;

    let slots = [];
    let deckChart = null;
    let coreMemberCount = 0;
    let coreSnapCount = 0;
    let rankedSnaps = [];
    if (estimated) {
      const usable = chartsOut.filter((c) => c.ranges);
      const proxyOf = (c) => Math.max(...c.ranges.map((r) => (goal === "just" ? r.nj : goal === "luck" && r.luck0 > 0 ? r.luck0 : r.n)));
      const neutral = (cands) => cands.map((member) => ({ member, snap: null }));
      const soloOn = (ranges) => {
        const base = trialDeckCount(m, goal, ranges, [], justRate).max;
        for (const c of allMembers) c.gain = trialDeckCount(m, goal, ranges, neutral([c]), justRate).max - base;
        allMembers.sort((a, b) => b.gain - a.gain || (b.owned ? 1 : 0) - (a.owned ? 1 : 0) || b.rarity - a.rarity || a.id - b.id);
      };
      const bestPerCharacter = (k) => {
        const out = [];
        const seen = new Set();
        for (const c of allMembers) {
          if (seen.has(c.characterId)) continue;
          seen.add(c.characterId);
          out.push(c);
          if (out.length === k) break;
        }
        return out;
      };
      const snapCands = goal === "combo" ? [] : allSnaps;
      // The snaps' gains beside `mems` (each alone, at its best slot), best first.
      const snapGains = (ranges, mems) => {
        const slots0 = neutral(mems);
        const base = trialDeckCount(m, goal, ranges, slots0, justRate).max;
        for (const s of snapCands) {
          s.gain = 0;
          for (let i = 0; i < slots0.length; i++) {
            const v = trialDeckCount(m, goal, ranges, slots0.map((sl, k) => (k === i ? { member: sl.member, snap: s } : sl)), justRate).max - base;
            if (v > s.gain) s.gain = v;
          }
        }
        snapCands.sort((a, b) => b.gain - a.gain || b.score - a.score || (b.owned ? 1 : 0) - (a.owned ? 1 : 0) || a.id - b.id);
      };
      const poolFor = (mems) => {
        // Members that only let a snap match its band: the best of each band the leading snaps match.
        const chars = new Set(mems.map((x) => x.characterId));
        const fill = trialFillers(m, ownedM, ownedOnly, new Set(allMembers.map((x) => x.id)), true).filter((x) => !chars.has(x.characterId));
        const want = new Set();
        for (const s of snapCands.slice(0, 6)) for (const bid of s.matchBandIds || []) want.add(bid);
        const extra = [];
        for (const bid of want) {
          const f = fill.find((x) => x.bandId === bid && !extra.includes(x));
          if (f && extra.length < 3) extra.push(f);
        }
        for (const f of fill) {
          if (mems.length + extra.length >= 5) break;
          if (!extra.includes(f) && !extra.some((x) => x.characterId === f.characterId)) extra.push(f);
        }
        return [...mems, ...extra];
      };
      if (usable.length) {
        // Rank the charts with a first deck built on the chart of the most notes, then build the deck on the best one.
        const proxy = usable.reduce((a, c) => (proxyOf(c) > proxyOf(a) ? c : a), usable[0]);
        soloOn(proxy.ranges);
        let refMembers = bestPerCharacter(5);
        if (snapCands.length) snapGains(proxy.ranges, refMembers);
        const ref = trialBuildDeck(m, goal, proxy.ranges, poolFor(refMembers), snapCands.slice(0, 5), justRate);
        for (const c of usable) c.estimate = trialDeckCount(m, goal, c.ranges, ref.slots, justRate);
        usable.sort((a, b) => b.estimate.max - a.estimate.max);
        deckChart = usable.find((c) => c.scoreId === opts.scoreId) || usable[0];
        // The search plays the ranges that may hold the chart's best count (within 80% of it with the first deck).
        const top = deckChart.estimate.max;
        const searchRanges = deckChart.ranges.filter((r) => !(top > 0) || deckChart.estimate.ranges[r.index] >= 0.8 * top);
        soloOn(searchRanges);
        refMembers = bestPerCharacter(7);
        if (snapCands.length) snapGains(searchRanges, refMembers.slice(0, 5));
        const deck = trialBuildDeck(m, goal, searchRanges, poolFor(refMembers), snapCands.slice(0, 6), justRate);
        slots = deck.slots.map((sl) => ({ ...sl }));
        if (snapCands.length) snapGains(deckChart.ranges, slots.map((sl) => sl.member));
      } else {
        allMembers.sort((a, b) => b.score - a.score || (b.owned ? 1 : 0) - (a.owned ? 1 : 0) || b.rarity - a.rarity || a.id - b.id);
        slots = bestPerCharacter(5).map((member) => ({ member, snap: null }));
      }
      coreMemberCount = slots.filter((sl) => sl.member && !sl.member.filler).length;
      if (goal === "combo") {
        // Snaps cannot raise the Gekisou COMBO of an all-Perfect play: they keep it through a MISS (or BAD).
        const members = slots.map((sl) => sl.member).filter((x) => x && !x.filler);
        const topSnaps = allSnaps.slice(0, 5);
        coreSnapCount = topSnaps.length;
        if (topSnaps.length < 5 && members.some((x) => x.lifeCond)) {
          for (const s of fallbackSnaps(new Set(topSnaps.map((x) => x.id)))) {
            topSnaps.push(s);
            if (topSnaps.length === 5) break;
          }
        }
        if (members.length < 5) {
          const chars = new Set(members.map((x) => x.characterId));
          const need = new Map();
          for (const s of topSnaps) for (const bid of s.matchBandIds || []) need.set(bid, (need.get(bid) || 0) + (s.filler ? 0.1 : 1));
          for (const mem of members) if (need.get(mem.bandId) > 0) need.set(mem.bandId, Math.max(0, need.get(mem.bandId) - 1));
          const fill = trialFillers(m, ownedM, ownedOnly, new Set(allMembers.map((x) => x.id)), true);
          while (members.length < 5) {
            let pick = null;
            for (const f of fill) {
              if (chars.has(f.characterId)) continue;
              if (!pick || (need.get(f.bandId) || 0) > (need.get(pick.bandId) || 0)) pick = f;
              if ((need.get(f.bandId) || 0) >= 1) break;
            }
            if (!pick) break;
            chars.add(pick.characterId);
            const match = (need.get(pick.bandId) || 0) > 0;
            if (match) need.set(pick.bandId, need.get(pick.bandId) - 1);
            members.push(fillerText(pick, match, true));
          }
        }
        slots = pairTrialSlots(members, topSnaps);
        rankedSnaps = topSnaps;
      } else {
        // Empty snap slots take the snaps that help beside the deck, then the ones keeping LIFE up when a member's skill
        // wants it (2001); any others stay free.
        const used = new Set(slots.map((sl) => sl.snap && sl.snap.id).filter(Boolean));
        const wantLife = slots.some((sl) => sl.member && sl.member.lifeCond);
        const rest = [
          ...snapCands.filter((s) => !used.has(s.id) && !(s.gain <= 0)),
          ...(wantLife ? fallbackSnaps(new Set([...used, ...snapCands.map((s) => s.id)])) : []),
        ];
        for (const sl of slots) {
          if (sl.snap) continue;
          const s = rest.shift();
          if (s) sl.snap = s;
        }
        for (const sl of slots) {
          if (sl.member && sl.member.filler) fillerText(sl.member, !!(sl.snap && (sl.snap.matchBandIds || []).includes(sl.member.bandId)), true);
          sl.bandMatched = !!(sl.member && sl.snap && (sl.snap.matchBandIds || []).includes(sl.member.bandId));
        }
        coreSnapCount = slots.filter((sl) => sl.snap && !sl.snap.filler).length;
        const inDeck = slots.map((sl) => sl.snap).filter(Boolean);
        rankedSnaps = [...inDeck.filter((x) => !x.filler).sort((a, b) => (b.gain || 0) - (a.gain || 0)), ...inDeck.filter((x) => x.filler)];
      }
      if (deckChart) {
        // Filling free slots can change the best chart. Always evaluate the lineup actually shown.
        for (const c of usable) {
          c.estimate = trialDeckCount(m, goal, c.ranges, slots, justRate);
          c.primary = Math.round(c.estimate.max);
        }
        if (deckChart.scoreId !== opts.scoreId) {
          deckChart = usable.reduce((best, c) => c.estimate.max > best.estimate.max ? c : best, deckChart);
        }
        // The members' and snaps' gains as listed: each alone on the deck's chart (snaps beside the deck's members).
        soloOn(deckChart.ranges);
        if (snapCands.length) snapGains(deckChart.ranges, slots.map((sl) => sl.member));
        for (const c of allMembers) c.score = c.gain;
        for (const s of snapCands) s.score = s.gain;
        if (snapCands.length) allSnaps.sort((a, b) => b.gain - a.gain || (b.owned ? 1 : 0) - (a.owned ? 1 : 0) || a.id - b.id);
      }
    } else {
      // LIFE, judgements and FULL COMBO: snaps only (member skills do nothing for them), each beside a member of its band.
      const deck = trialSnapDeck(m, goal, allSnaps, trialFillers(m, ownedM, ownedOnly, new Set(), false), opts);
      slots = deck.slots;
      snapSummary = deck.value;
      rankedSnaps = slots.map((sl) => sl.snap).filter(Boolean);
      coreSnapCount = rankedSnaps.length;
      // GREAT以下 on each chart: the player's non-Perfect notes less what the deck's windows (5 s after each member's
      // live skill, at most `lim` each) turn into PERFECT, with notes spread evenly. GOOD以下 needs the GOOD share,
      // which the settings do not give.
      if (goal === "judge" && opts.notesJudgement !== 3 && opts.perfectRate != null) {
        const miss = Math.min(1, Math.max(0, 1 - opts.perfectRate));
        for (const c of chartsOut) {
          if (!c.judgedNotes || !c.lengthSec) continue;
          const bad = c.judgedNotes * miss;
          const conv = snapSummary.windows.reduce((a, w) => a + Math.min(w.lim, (bad * Math.min(w.sec || 5, c.lengthSec)) / c.lengthSec), 0);
          c.estimate = Math.max(0, bad - conv);
        }
      }
    }

    chartsOut.sort((a, b) => {
      if (missionNeed) {
        const ap = a.primary != null ? a.primary : -1;
        const bp = b.primary != null ? b.primary : -1;
        if (bp !== ap) return bp - ap;
        const am = a.rangeMax != null ? a.rangeMax : -1;
        const bm = b.rangeMax != null ? b.rangeMax : -1;
        if (bm !== am) return bm - am;
        return a.level - b.level || a.musicId - b.musicId;
      }
      const ap = a.primary != null ? a.primary : 1e9;
      const bp = b.primary != null ? b.primary : 1e9;
      if (ap !== bp) return ap - bp;
      const at = a.totalNotes != null ? a.totalNotes : 1e9;
      const bt = b.totalNotes != null ? b.totalNotes : 1e9;
      return at - bt || a.level - b.level || a.musicId - b.musicId;
    });
    const plain = trialPlain;
    for (const c of chartsOut) delete c.ranges;
    const outSlots = slots.map((sl) => ({ member: plain(sl.member), snap: plain(sl.snap), bandMatched: !!sl.bandMatched }));
    return {
      goal,
      justRate,
      topMembers: outSlots.map((sl) => sl.member).filter(Boolean),
      allMembers: allMembers.map(plain),
      topSnaps: rankedSnaps.map(plain),
      allSnaps: allSnaps.map(plain),
      slots: outSlots,
      coreMemberCount,
      coreSnapCount,
      deckChart: deckChart ? { scoreId: deckChart.scoreId, musicId: deckChart.musicId, difficulty: deckChart.difficulty, level: deckChart.level, estimate: deckChart.estimate } : null,
      snapSummary,
      charts: chartsOut,
    };
  }

  // The Gekisou goals a mixed chart counts in one live: its JUST, COMBO and LUCK ranges.
  const TRIAL_GEKISOU_GOALS = ["just", "combo", "luck"];

  /**
   * Per Gekisou goal the mission levels ([{level, isEx, count}], by count) of event `eventId`, else of the latest event
   * that has them (`eventId` in the result: the event read, 0 for none).
   */
  function trialLevels(m, eventId) {
    const rows = (m.t.MasterTryMission || []).filter((r) => r._tryType >= 6 && r._tryType <= 8);
    let id = rows.some((r) => r._eventId === eventId) ? eventId : 0;
    if (!id) for (const r of rows) if (r._eventId > id) id = r._eventId;
    const out = { eventId: id };
    for (const g of TRIAL_GEKISOU_GOALS) {
      out[g] = id ? trialMissions(m, { _id: id }, g).map((x) => ({ level: x.level, isEx: x.isEx, count: x.count })).sort((a, b) => a.count - b.count) : [];
    }
    return out;
  }

  /** The mission levels of `levels` that a count `c` clears (rounded, as the UI shows it), plus the way to the next. */
  function trialLevelValue(levels, c) {
    if (!levels || !levels.length) return Math.log1p(Math.max(0, c));
    const shown = Math.round(c);
    let k = 0;
    while (k < levels.length && shown >= levels[k].count) k++;
    if (k === levels.length) return k;
    const lo = k ? levels[k - 1].count : 0;
    return k + Math.min(0.999, Math.max(0, c - lo) / Math.max(1, levels[k].count - lo));
  }

  /**
   * A mixed deck's value from its count per goal (`counts`): first the targets (a count per goal) it meets, then the way
   * to them, then the mission levels it clears, summed over the three goals.
   */
  function trialMixValue(counts, levels, targets) {
    let met = 0;
    let way = 0;
    let lv = 0;
    for (const g of TRIAL_GEKISOU_GOALS) {
      const c = counts[g] || 0;
      const want = targets && targets[g];
      if (want > 0) {
        if (Math.round(c) >= want) met++;
        way += Math.min(1, c / want);
      }
      lv += trialLevelValue(levels && levels[g], c);
    }
    return met * 1000 + way * 100 + lv;
  }

  /**
   * trialHelper's "mixed" goal: the charts whose three ranges play JUST, COMBO and LUCK, where one live counts for the
   * three Gekisou missions, and one deck for the three, ranked by trialMixValue (`targets`: per goal the mission level to
   * reach first; levels from event `eventId`, see trialLevels). The member pool takes each goal's three best (each alone,
   * distinct characters) and band fillers, snaps the JUST and LUCK ones (trialBuildDeckBy); free snap slots take the
   * snaps keeping the Gekisou COMBO through a MISS (nothing to an all-Perfect play), then LIFE ones if a member wants them.
   * Charts' and the deck's `estimate`: {value, byGoal: {just, combo, luck}: trialDeckCount's {ranges, max}}.
   */
  function trialMixHelper(opts) {
    const m = opts.master;
    const goals = TRIAL_GEKISOU_GOALS;
    const ownedOnly = !!opts.ownedOnly;
    const justRate = opts.justRate == null ? 0.05 : Math.min(1, Math.max(0, opts.justRate));
    const ownedM = new Map((opts.members || []).map((x) => [x.id, x]));
    const ownedS = new Map((opts.snaps || []).map((x) => [x.id, x]));
    const battle = opts.battle;
    const levels = trialLevels(m, Number(opts.eventId) || 0);
    const targets = {};
    for (const g of goals) {
      const want = Number(opts.targets && opts.targets[g]) || 0;
      const row = levels[g].find((x) => x.level === want);
      if (row) targets[g] = row.count;
    }

    const chartsOut = [];
    for (const x of trialChartBase(m, opts)) {
      if (!goals.every((g) => x.missions.includes(TRIAL_MISSION[g]))) continue;
      const ranges = {};
      for (const g of goals) ranges[g] = trialRanges(battle, x.sid, g);
      chartsOut.push({
        scoreId: x.sid, musicId: x.mu._id, bandIds: x.mu._bandIDs || [], difficulty: x.diff, level: x.level, sections: 3,
        primary: null, rangeMax: null, rangeTotal: null, judgedNotes: x.judgedNotes, totalNotes: x.totalNotes,
        lengthSec: x.lengthSec, ranges: goals.every((g) => ranges[g]) ? ranges : null, estimate: null,
      });
    }

    const allMembers = trialMemberCands(m, (r) => goals.some((g) => TRIAL_SKILL_TYPES[g].member(r)), goals, ownedM, ownedOnly);
    const justSnap = TRIAL_SKILL_TYPES.just.snaps[0][1];
    const luckSnap = TRIAL_SKILL_TYPES.luck.snaps[0][1];
    const allSnaps = collectMatchingSnaps(m, ownedS, ownedOnly, [["gekisouSupportSkillEffects", (r) => justSnap(r) || luckSnap(r)]], null);
    for (const s of allSnaps) s.gainGoal = s.rows.some(justSnap) ? "just" : "luck";

    const estimateOf = (ranges, slots) => {
      const byGoal = {};
      const counts = {};
      for (const g of goals) {
        byGoal[g] = trialDeckCount(m, g, ranges[g], slots, justRate);
        counts[g] = byGoal[g].max;
      }
      return { value: trialMixValue(counts, levels, targets), byGoal };
    };
    const neutral = (cands) => cands.map((member) => ({ member, snap: null }));
    const mixSnapFx = (sn, mem) => {
      const cache = sn.mixCache || (sn.mixCache = new Map());
      if (cache.has(mem.id)) return cache.get(mem.id);
      const j = trialSnapFx(m, "just", sn, mem);
      const l = trialSnapFx(m, "luck", sn, mem);
      const out = [...j, ...l];
      out.key = (j.key || "") + "#" + (l.key || "");
      cache.set(mem.id, out);
      return out;
    };
    // Each member alone: `gain` in its own goal's count, `valueGain` in the deck value.
    const soloOn = (ranges) => {
      const base = estimateOf(ranges, []);
      for (const c of allMembers) {
        const e = estimateOf(ranges, neutral([c]));
        c.gain = e.byGoal[c.gainGoal].max - base.byGoal[c.gainGoal].max;
        c.valueGain = e.value - base.value;
      }
      allMembers.sort((a, b) => b.valueGain - a.valueGain || b.gain - a.gain || (b.owned ? 1 : 0) - (a.owned ? 1 : 0) || b.rarity - a.rarity || a.id - b.id);
    };
    // The snaps beside `mems` (each alone, at its best slot): `gain` in the deck value, `countGain` in its goal's count.
    const snapGains = (ranges, mems) => {
      const slots0 = neutral(mems);
      const base = estimateOf(ranges, slots0);
      for (const s of allSnaps) {
        s.gain = 0;
        s.countGain = 0;
        for (let i = 0; i < slots0.length; i++) {
          const e = estimateOf(ranges, slots0.map((sl, k) => (k === i ? { member: sl.member, snap: s } : sl)));
          s.gain = Math.max(s.gain, e.value - base.value);
          s.countGain = Math.max(s.countGain, e.byGoal[s.gainGoal].max - base.byGoal[s.gainGoal].max);
        }
      }
      allSnaps.sort((a, b) => b.gain - a.gain || b.countGain - a.countGain || b.score - a.score || (b.owned ? 1 : 0) - (a.owned ? 1 : 0) || a.id - b.id);
    };
    const firstOfEach = (list, k) => {
      const out = [];
      const seen = new Set();
      for (const c of list) {
        if (seen.has(c.characterId)) continue;
        seen.add(c.characterId);
        out.push(c);
        if (out.length === k) break;
      }
      return out;
    };
    let fillers = null;
    const build = (ranges) => {
      soloOn(ranges);
      const pool = [];
      // At 0% JUST a member can gain nothing alone yet benefit from
      // PERFECT → JUST snaps. A single-goal roster still needs five slots.
      for (const g of goals) pool.push(...firstOfEach(allMembers.filter((c) => c.gainGoal === g).sort((a, b) => b.gain - a.gain), 3));
      const chars = new Set(pool.map((x) => x.characterId));
      for (const c of allMembers) {
        if (chars.size >= 5) break;
        if (chars.has(c.characterId)) continue;
        pool.push(c);
        chars.add(c.characterId);
      }
      snapGains(ranges, firstOfEach(allMembers.filter((c) => pool.includes(c)), 5));
      const snapPool = allSnaps.slice(0, 6);
      // Members that only let a snap match its band (the best of each band the leading snaps match), then any to make 5.
      if (!fillers) fillers = trialFillers(m, ownedM, ownedOnly, new Set(allMembers.map((x) => x.id)), true);
      const fill = fillers.filter((x) => !chars.has(x.characterId));
      const want = new Set();
      for (const s of snapPool) for (const bid of s.matchBandIds || []) want.add(bid);
      const extra = [];
      for (const bid of want) {
        const f = fill.find((x) => x.bandId === bid && !chars.has(x.characterId));
        if (f && extra.length < 3) {
          extra.push(f);
          chars.add(f.characterId);
        }
      }
      for (const f of fill) {
        if (chars.size >= 5) break;
        if (chars.has(f.characterId)) continue;
        extra.push(f);
        chars.add(f.characterId);
      }
      // Swaps try every snap: once one goal is past its last level, a snap of another goal may still add one.
      return trialBuildDeckBy((slots) => estimateOf(ranges, slots).value, mixSnapFx, [...pool, ...extra], snapPool, allSnaps);
    };

    let slots = [];
    let deckChart = null;
    const usable = chartsOut.filter((c) => c.ranges);
    const pinned = usable.find((c) => c.scoreId === opts.scoreId);
    const compare = (a, b) => b.estimate.value - a.estimate.value || a.level - b.level || a.musicId - b.musicId;
    const rankCharts = (lineup) => {
      for (const c of usable) c.estimate = estimateOf(c.ranges, lineup);
      usable.sort(compare);
      return pinned || usable[0];
    };
    if (usable.length) {
      // Evaluate every shortlisted team on every allowed chart. The chart that generated
      // the team need not be its best one. Keep the first team too, even if rebuilding loses.
      const initial = pinned || rankCharts([]);
      let best = build(initial.ranges).slots;
      let bestValue = rankCharts(best).estimate.value;
      if (!pinned) {
        const shortlist = usable.slice(0, 3);
        for (const c of shortlist) {
          if (c === initial) continue;
          const team = build(c.ranges).slots;
          const value = rankCharts(team).estimate.value;
          if (value > bestValue) {
            best = team;
            bestValue = value;
          }
        }
      }
      slots = best.map((sl) => ({ ...sl }));
      deckChart = rankCharts(slots);
      snapGains(deckChart.ranges, slots.map((sl) => sl.member));
      soloOn(deckChart.ranges);
    } else {
      allMembers.sort((a, b) => b.score - a.score || (b.owned ? 1 : 0) - (a.owned ? 1 : 0) || b.rarity - a.rarity || a.id - b.id);
      slots = firstOfEach(allMembers, 5).map((member) => ({ member, snap: null }));
    }
    const coreMemberCount = slots.filter((sl) => sl.member && !sl.member.filler).length;

    // Free snap slots: snaps that still help beside the deck, then the ones keeping the Gekisou COMBO (each on a member
    // of its band where one is free), then LIFE ones when a member's skill wants LIFE (2001).
    const used = new Set(slots.map((sl) => sl.snap && sl.snap.id).filter(Boolean));
    const rest = allSnaps.filter((s) => !used.has(s.id) && (!deckChart || s.gain > 0));
    const skip = new Set([...used, ...rest.map((s) => s.id)]);
    const keepCombo = collectMatchingSnaps(m, ownedS, ownedOnly, TRIAL_SKILL_TYPES.combo.snaps, skip).map((s) => ({ ...s, filler: true, fillerLabel: "保住激奏 COMBO" }));
    for (const s of keepCombo) skip.add(s.id);
    rest.push(...keepCombo);
    if (slots.some((sl) => sl.member && sl.member.lifeCond)) {
      rest.push(...collectMatchingSnaps(m, ownedS, ownedOnly, TRIAL_LIFE_SNAPS, skip).map((s) => ({ ...s, filler: true, fillerLabel: "保持 LIFE" })));
    }
    for (const s of rest) {
      const free = slots.filter((sl) => sl.member && !sl.snap);
      if (!free.length) break;
      (free.find((sl) => (s.matchBandIds || []).includes(sl.member.bandId)) || free[0]).snap = s;
    }
    for (const sl of slots) {
      sl.bandMatched = !!(sl.member && sl.snap && (sl.snap.matchBandIds || []).includes(sl.member.bandId));
      if (sl.member && sl.member.filler) fillerText(sl.member, sl.bandMatched, true);
    }
    if (usable.length) {
      const finalChart = rankCharts(slots);
      if (finalChart !== deckChart) {
        deckChart = finalChart;
        snapGains(deckChart.ranges, slots.map((sl) => sl.member));
        soloOn(deckChart.ranges);
      }
    }
    const coreSnapCount = slots.filter((sl) => sl.snap && !sl.snap.filler).length;
    const inDeck = slots.map((sl) => sl.snap).filter(Boolean);
    const rankedSnaps = [...inDeck.filter((x) => !x.filler).sort((a, b) => (b.gain || 0) - (a.gain || 0)), ...inDeck.filter((x) => x.filler)];
    // As listed: each member's and snap's gain in its own goal's count on the deck's chart.
    if (deckChart) {
      for (const c of allMembers) c.score = c.gain;
      for (const s of allSnaps) s.score = s.countGain;
    }

    for (const c of chartsOut) if (c.estimate) c.primary = c.estimate.value;
    chartsOut.sort((a, b) => {
      const ap = a.primary != null ? a.primary : -1;
      const bp = b.primary != null ? b.primary : -1;
      return bp - ap || a.level - b.level || a.musicId - b.musicId;
    });
    for (const c of chartsOut) delete c.ranges;
    const outSlots = slots.map((sl) => ({ member: trialPlain(sl.member), snap: trialPlain(sl.snap), bandMatched: !!sl.bandMatched }));
    return {
      goal: "mixed",
      justRate,
      levels,
      targets,
      topMembers: outSlots.map((sl) => sl.member).filter(Boolean),
      allMembers: allMembers.map(trialPlain),
      topSnaps: rankedSnaps.map(trialPlain),
      allSnaps: allSnaps.map(trialPlain),
      slots: outSlots,
      coreMemberCount,
      coreSnapCount,
      deckChart: deckChart ? { scoreId: deckChart.scoreId, musicId: deckChart.musicId, difficulty: deckChart.difficulty, level: deckChart.level, estimate: deckChart.estimate } : null,
      snapSummary: null,
      charts: chartsOut,
    };
  }

  const TRIAL_TYPE_BY_GOAL = { life: 2, judge: 3, fc: 4, just: 6, combo: 7, luck: 8 };

  /** Trial Mission rows of `event` for `goal`, with chart filter constraints parsed from masterdata. */
  function trialMissions(m, event, goal) {
    const tryType = TRIAL_TYPE_BY_GOAL[goal];
    if (!tryType || !event || !m.t.MasterTryMission) return [];
    return m.t.MasterTryMission
      .filter((r) => r._eventId === event._id && r._tryType === tryType)
      .slice()
      .sort((a, b) => a._level - b._level)
      .map((r) => ({
        id: r._id,
        level: r._level,
        isEx: !!r._isEx,
        tryType: r._tryType,
        count: r._achievementCount,
        minLevel: r._musicLevel || 0,
        difficulties: r._useMusicDifficulty ? DIFFS.slice(r._musicDifficulty).map(([, d]) => d) : null,
        bandId: r._bandId || 0,
        tryMusicOnly: !!r._isTryMusicOnly,
        minNotes: r._tryType === 4 && r._descriptionTextId === "TryMission_Description_LiveClearMaxCombo" ? r._achievementCount : 0,
        notesJudgement: r._notesJudgement || 0,
        isFullCombo: r._tryType === 4 && r._descriptionTextId !== "TryMission_Description_LiveClearMaxCombo",
      }));
  }

  return { trialHelper, trialMissions, trialLevels, trialMixValue, trialEstimate, trialSnapValue, trialRanges, trialRangeCount, luckChain };
});
