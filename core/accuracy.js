// Shared by the browser, workers and Node. engine.js supplies the dependencies.
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory;
  else root.createAccuracy = factory;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---------------------------------------------------------------------------------------------------------------
  // Play accuracy

  // Score of a run of k consecutive notes, for each k up to n. Each note has unit weight and uses the combo before it.
  function comboRunScores(m, n) {
    const scores = new Float64Array(n + 1);
    let k = 0;
    for (let c = 0; c < n; c++) {
      while (k < m.comboBonus.length && m.comboBonus[k][0] <= c) k++;
      scores[c + 1] = scores[c] + 1 + Math.min(k ? m.comboBonus[k - 1][1] : 0, 1);
    }
    return scores;
  }

  // Perfect rate counts every judged note. Miss/Bad already lose the note and break combo.
  // Of the remaining notes, treat the other non-Perfect judgements as Great.
  function greatChance(n, accuracy) {
    const lost = Math.max(0, Math.min(1, 1 - (accuracy?.perfectRate ?? 1)));
    if (!n) return lost;
    const b = Math.max(0, accuracy?.breaks || 0);
    return b >= n ? 0 : Math.max(0, (n * lost - b) / (n - b));
  }

  // E[min(X, cap)] for X ~ Binomial(n, p). Only probabilities below the cap are needed.
  function cappedGreats(n, p, cap) {
    if (n <= cap || !p) return n * p;
    if (p >= 1) return cap;
    let prob = (1 - p) ** n, mean = cap;
    for (let k = 0; k < cap; k++) {
      mean -= (cap - k) * prob;
      prob *= (n - k) * p / ((k + 1) * (1 - p));
    }
    return Math.min(n * p, Math.max(0, mean));
  }

  // Expected fraction of Greats caught during the paired member's five-second skill.
  // Average over positions, weighting by their estimated note counts.
  function convertedFraction(positions, p, cap) {
    let converted = 0, total = 0;
    for (const n of positions) {
      total += n * p;
      converted += cappedGreats(n, p, cap);
    }
    return total > 0 ? converted / total : 0;
  }

  // A Great can only consume one counter. A is the number of notes that can
  // spend the COMBO budget before B, the five-second window. Average over how
  // much of that budget is left, after reserving the first L Greats in B.
  function extraGreats(a, b, p, h, l) {
    if (!h || !p || b <= l) return 0;
    if (p >= 1) return Math.min(Math.max(0, h - a), b - l);
    const regular = cappedGreats(b, p, l);
    if (!a) return Math.max(0, cappedGreats(b, p, h + l) - regular);
    if (!l) return Math.max(0, cappedGreats(a + b, p, h) - cappedGreats(a, p, h));
    let prob = (1 - p) ** a, sum = 0;
    for (let k = 0; k < h && k <= a; k++) {
      sum += prob * (cappedGreats(b, p, h + l - k) - regular);
      prob *= (a - k) * p / ((k + 1) * (1 - p));
    }
    return Math.max(0, sum);
  }

  // A live-skill extension keeps the score bonus but does not extend the
  // five-second Great converter. A and C spend the same COMBO budget before
  // and after that window B. Total COMBO uses are independent of whether C
  // or the uncovered part of B is processed first. Subtract the uses in A+B.
  function tailGreats(a, b, c, p, h, l) {
    if (!c || !p || !h) return 0;
    if (!l) return extraGreats(a + b, c, p, h, 0);
    const gained = extraGreats(a, c, p, h, 0) + extraGreats(a + c, b, p, h, l) - extraGreats(a, b, p, h, l);
    return Math.min(c * p, Math.max(0, gained));
  }

  // The replay measures the extension as one AP gain across all positions.
  // Split it by the estimated note density remaining in each COMBO range.
  // Elsewhere use the score weight of the original five-second windows.
  function extensionWindows(b, ranges, seconds, base, mean) {
    const parts = [];
    let outside = mean * seconds;
    for (const { i, n, rate, slots } of ranges) {
      const [start, end] = b.spans[i];
      for (const [k, t] of b.events) {
        const from = Math.max(start, t + 5000);
        const ms = Math.min(end, t + 5000 + seconds * 1000) - from;
        if (ms <= 0) continue;
        const slot = slots.find((s) => s.k === k);
        const before = slot?.before || 0, count = slot?.count || 0;
        const tail = Math.round((n - before - count) * ms / (end - from));
        if (!tail) continue;
        outside -= (slot ? slot.w[base] : mean) * ms / 5000;
        parts.push({ before, count, tail, same: slot?.same, weight: rate * tail / n });
      }
    }
    const total = Math.max(0, outside) + parts.reduce((sum, s) => sum + s.weight, 0);
    for (const s of parts) s.weight /= total;
    return parts;
  }

  // Only count a matching conditional row once. The same-band variant can
  // also catch Good, but it is not a second Great converter.
  function conversionRows(m, s, combo) {
    const skills = combo ? s.gekisouSupportSkills : s.supportSkills;
    const table = combo ? m.gekisouSupportSkillEffects : m.supportSkillEffects;
    return (skills || []).flatMap(([id, lv]) => (table.get(id + ":" + lv) || []).filter((e) => {
      if (e._skillEffectType !== 12006 || e._effectValue !== 5 || e._activationTimeSecond !== (combo ? 0 : 5) ||
          !e._skillTargetIDs.some((t) => m.skillTargets.get(t)?._judgement === 4)) return false;
      const groups = m.conditionSets.get(e._skillTriggerConditionGroup);
      return groups?.length && groups.every((g) => g._conditionIds.every((id) => {
        const c = m.skillConditions.get(id);
        return combo ? c?._conditionType === 7020 && c._isPositive &&
          c._conditionTargetIDs.some((t) => m.skillTargets.get(t)?._gekisouMissionType === 1) : c?._conditionType === 4010;
      }));
    }));
  }

  // The replay assigns JUST before drawing Greats from the remaining Perfects.
  // A JUST scores 230% (MasterLiveJudgementParameter), so the full-JUST minus
  // all-Perfect score is 130% of the eligible notes' Perfect score. Weight by
  // score, not by count: several note types cannot receive a JUST.
  function justExposure(battle, bt, sid) {
    const b = battle.byScore.get(sid);
    if (!bt.justRate || !b?.missions.includes(3)) return null;
    const ranks = bt.ranks || [bt.rank];
    const ranges = [];
    b.missions.forEach((mission, i) => {
      if (mission !== 3) return;
      let full = 0, perfect = 0;
      for (const seed of b.seeds) {
        full += seed.ranges[i][0];
        perfect += seed.ranges[i][1];
      }
      if (!(full > perfect && perfect > 0)) return;
      const eligible = Math.min(perfect, (full - perfect) / 1.3);
      const mult = 1 + ranks.reduce((s, r) => s + b.percents[i][r - 1], 0) / (100 * ranks.length);
      const base = eligible * mult / (battle.power * b.seeds.length);
      const w = battle.kinds.map((_, q) => {
        let x = 0;
        for (const seed of b.seeds) for (const row of seed.rangeWeights?.[q] || []) x += row?.[i] || 0;
        return x * mult * eligible / (full * 5 * b.seeds.length);
      });
      ranges.push({ i, base, w, fraction: eligible / (perfect + bt.justRate * (full - perfect)) });
    });
    return ranges.length ? ranges : null;
  }

  // COMBO ranges have no JUSTs. The unbroken range combo gives its judgement
  // count; the five-second score weights estimate the split within the range.
  function comboRanges(battle, bt, sid, base) {
    const b = battle.byScore.get(sid);
    if (!b?.events || !b.spans) return [];
    // Music data and describeChart list performance slots by index. Keep k
    // for the weight lookup, but spend the shared COMBO budget in time order.
    const events = [...b.events].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const ranges = [];
    b.missions.forEach((mission, i) => {
      const n = b.justRanges?.[i]?.[1];
      if (mission !== 1 || !n) return;
      const ranks = bt.ranks || [bt.rank];
      const mult = 1 + ranks.reduce((s, r) => s + b.percents[i][r - 1], 0) / (100 * ranks.length);
      const rate = mult * b.seeds.reduce((s, x) => s + x.ranges[i][0], 0) / (battle.power * b.seeds.length);
      if (!(rate > 0)) return;
      const [start, end] = b.spans[i];
      let used = 0;
      const slots = [];
      for (const [k, t] of events) {
        if (t < start || t + 5000 > end) continue;
        const w = battle.kinds.map((_, q) => mult * b.seeds.reduce((s, x) =>
          s + (x.rangeWeights?.[q]?.[k]?.[i] || 0), 0) / b.seeds.length);
        const count = Math.min(n - used, Math.round(n * w[base] / rate));
        if (!count) continue;
        const before = Math.min(n - count, Math.max(used, Math.round(n * (t - start) / (end - start))));
        slots.push({ k, count, before, same: start === t, w });
        used = before + count;
      }
      ranges.push({ i, n, rate, slots });
    });
    return ranges;
  }

  // Rates per unit power before the common Great discount. At equal start
  // times Gekisou consumes first. A later live skill gets first refusal, so
  // spared COMBO charges can still be used after its five seconds.
  function comboRates(ranges, p, base, onlyPerfect, kinds) {
    const cache = new Map();
    const scale = 1 / (1 - 0.2 * p);
    return (h, l, regularShare = 0) => {
      const key = h + ":" + l + (h ? "" : ":" + regularShare);
      if (cache.has(key)) return cache.get(key);
      let total = 0, notes = 0;
      const live = new Float64Array(kinds.length);
      const gk = [0, 0, 0];
      for (const { i, n, rate, slots } of ranges) {
        const perNote = scale * 0.2 * rate / n;
        gk[i] = scale * 0.2 * cappedGreats(n, p, h) / n;
        total += rate * gk[i];
        for (const { count, before, same, w } of slots) {
          // Average each member over the five performance positions.
          let caught;
          if (h) {
            caught = extraGreats(before, count, p, h, l);
            const a = same ? 0 : n - count;
            const overlap = extraGreats(a, count, p, h, 0) - extraGreats(a, count, p, h, l);
            notes -= perNote * overlap / 5;
          } else {
            // Replace the chart-wide fraction inside these windows with the
            // same note counts used to price the overlap.
            caught = cappedGreats(count, p, l);
            notes += (perNote * caught - scale * 0.2 * w[base] * p * regularShare) / 5;
            caught -= count * p * regularShare;
          }
          for (let q = 0; q < w.length; q++) {
            live[q] += scale * (onlyPerfect.has(q) ? 1 : 0.2) * w[q] * caught / (5 * count);
          }
        }
      }
      const out = { total, notes, live, gk };
      cache.set(key, out);
      return out;
    };
  }

  // The unconditional five-second score skill measures how much of the chart each
  // performance position covers. Conversion windows currently have this duration.
  function windowKind(kinds) {
    return kinds.find((k) => k.effectType === 2000 && k.activationTimeSecond === 5 &&
      !k.skillConditionGroup && !k.skillTargetIds?.length);
  }

  // Expected mean number of score-up steps over a five-second skill. Of the
  // first j notes, X are raw Greats. Only max(0, X - h) fail to advance the
  // ramp. The current note uses the steps earned BEFORE it was judged.
  function rampSteps(n, p, h, every, limit, discount = 0.2 * p) {
    if (!n) return 0;
    const prob = new Float64Array(n + 1);
    prob[0] = 1;
    let sum = 0;
    for (let j = 0; j < n; j++) {
      for (let x = j; x >= 0; x--) {
        const hits = j - Math.max(0, x - h);
        const steps = Math.min(limit, Math.floor(hits / every));
        sum += prob[x] * steps * (x < h ? 1 : 1 - discount);
        prob[x + 1] += p * prob[x];
        prob[x] *= 1 - p;
      }
    }
    return sum / n;
  }

  // Greats before the paired member's window may have spent some or all
  // of the conversion budget. Only the positive remaining counts matter.
  function rampExtra(slot, h, every, limit) {
    const { count, before, p, plain } = slot;
    if (!h || !p) return 0;
    if (p === 1) return rampSteps(count, p, Math.max(0, h - before), every, limit) - plain;
    let prob = (1 - p) ** before, x = 0;
    for (let k = 0; k < h && k <= before; k++) {
      x += prob * (rampSteps(count, p, h - k, every, limit) - plain);
      prob *= (before - k) * p / ((k + 1) * (1 - p));
    }
    return Math.max(0, x);
  }

  // Per-position score weights at the assumed rank and JUST rate. In a
  // JUST range the share of eligible judgements and their score share differ.
  function rampWindows(battle, bt, sid, counts, ranges, base, p, w) {
    const b = bt && battle.byScore.get(sid);
    const total = counts.reduce((a, x) => a + x, 0);
    if (!total || !p) return [];
    const slots = [];
    counts.forEach((n, k) => {
      const combo = ranges.flatMap((r) => r.slots).find((s) => s.k === k);
      if (combo) {
        slots.push({ count: combo.count, before: combo.before, p, discount: 0.2 * p, weight: combo.w[base] / 5, combo: true });
        return;
      }
      if (!n) return;
      let weight = w * n / total, just = 0, protectedScore = 0;
      if (b?.seeds[0].weights?.[base]) {
        const ranks = bt.ranks || [bt.rank];
        weight = 0;
        for (const seed of b.seeds) {
          weight += seed.weights[base]?.[k] || 0;
          seed.ranges.forEach(([full, perfect], i) => {
            const part = seed.rangeWeights?.[base]?.[k]?.[i];
            if (!part || !full) return;
            const rank = ranks.reduce((s, r) => s + b.percents[i][r - 1], 0) / ranks.length;
            const mult = 1 + rank / 100;
            const current = (perfect + bt.justRate * (full - perfect)) / full;
            weight += part * (mult * current - 1 - b.percents[i][0] / 100);
            if (b.missions[i] !== 3) return;
            const [eligible, notes] = b.justRanges[i];
            if (notes) just += part * mult * current * bt.justRate * eligible / notes;
            protectedScore += part * mult * bt.justRate * (full - perfect) / full * (2.3 / 1.3);
          });
        }
        if (!(weight > 0)) return;
        just = Math.min(1, just / weight);
        protectedScore = Math.min(1, protectedScore / weight);
        weight /= 5 * b.seeds.length;
      }
      slots.push({ count: n, before: 0, p: p * (1 - just), discount: 0.2 * p * (1 - protectedScore), weight });
    });
    return slots;
  }

  function rampRates(slots, p, e, ramp) {
    const every = ramp.n, limit = Math.min(ramp.max, e._maxEffectValue > 0 ? e._maxEffectValue / e._effectValue : Infinity);
    const factor = e._effectValue / 10000;
    const loss = new Float64Array(slots.length), upper = new Float64Array(slots.length);
    const active = slots.map((list, i) => {
      const combo = [];
      const keep = 1 - 0.2 * p[i];
      for (const slot of list) {
        const ap = rampSteps(slot.count, 0, 0, every, limit);
        const plain = rampSteps(slot.count, slot.p, 0, every, limit, slot.discount);
        // The common Great multiplier already discounts the AP ramp.
        loss[i] += slot.weight * factor * (ap - plain / keep);
        if (slot.combo) {
          upper[i] += slot.weight * factor * (ap - plain) / keep;
          combo.push({ ...slot, plain });
        }
      }
      return combo;
    });
    const cache = new Map();
    const extra = (i, h) => {
      if (!cache.has(h)) cache.set(h, new Float64Array(slots.length).fill(NaN));
      const a = cache.get(h);
      if (Number.isNaN(a[i])) a[i] = active[i].reduce((sum, s) =>
        sum + s.weight * factor * rampExtra(s, h, every, limit), 0) / (1 - 0.2 * p[i]);
      return a[i];
    };
    return { loss, upper, extra };
  }

  // Pairing effects are added to rates before playShares applies the common Great discount.
  // An ordinary skill loses 20% on Great. A Perfect/Just-only skill loses its entire gain,
  // so subtract the remaining 80%. A conversion restores both the note and the active skill.
  function greatModel(m, accuracy, sw, windows, charts, snaps,
    { termsOf, holds, battle, bt, members, increment, segmentMean, rampOf, extensionOf }) {
    if (!sw || !windows?.size || !(accuracy?.perfectRate < 1)) return null;
    const base = windowKind(sw.kinds);
    if (!base) return null;
    const onlyPerfect = new Set(sw.kinds.filter((k) => k.effectType === 2004 &&
      k.skillTargetIds?.some((t) => m.skillTargets.get(t)?._judgement === 5) &&
      !k.skillTargetIds.some((t) => m.skillTargets.get(t)?._judgement === 4)).map((k) => k.id));
    const effects = snaps.map((s) => conversionRows(m, s, false));
    const bySkill = new Map(), byCard = new Map(), byLimit = new Map();
    const p = charts.map((c) => greatChance(m.musicScores.get(c.scoreId)?._fullComboCount, accuracy));
    const just = charts.map((c, i) => bt && p[i] ? justExposure(battle, bt, c.scoreId) : null);
    const ranges = charts.map((c, i) => bt && p[i] ? comboRanges(battle, bt, c.scoreId, base.id) : []);
    const rates = ranges.map((list, i) => list.length ? comboRates(list, p[i], base.id, onlyPerfect, sw.kinds) : null);
    let slots;
    const shapes = new Map();
    const ramps = snaps.map((s) => s.supportSkills.flatMap(([id, lv]) => {
      const rows = m.supportSkillEffects.get(id + ":" + lv) || [];
      return rows.flatMap((e) => {
        const ramp = e._skillEffectType === 2001 && e._activationTimeSecond === 5 && rampOf?.(m, e);
        if (!ramp) return [];
        const key = [ramp.n, ramp.max, e._effectValue, e._maxEffectValue].join(":");
        if (!slots) slots = charts.map((c, i) => rampWindows(battle, bt, c.scoreId, windows.get(c.scoreId) || [],
          ranges[i], base.id, p[i], sw.byScore.get(c.scoreId)?.[base.id] || 0));
        if (!shapes.has(key)) shapes.set(key, rampRates(slots, p, e, ramp));
        return [{ e, shape: shapes.get(key) }];
      });
    }));
    const rampSnaps = ramps.flatMap((rows, j) => rows.length ? [j] : []);
    const extensionSnaps = extensionOf ? snaps.flatMap((s, j) => s.supportSkills.some(([id, lv]) =>
      m.supportSkillEffects.get(id + ":" + lv)?.some((e) => e._skillEffectType === 15000)) ? [j] : []) : [];
    const combo = rates.some(Boolean) ? snaps.map((s) => conversionRows(m, s, true)) : [];
    const special = combo.flatMap((rows, j) => rows.length ? [j] : []);
    // The same pair adjustment is used in assignment, final scoring and replay.
    // Only charge an extension loss if its AP gain was included in the search.
    const extensions = new Map(), tails = new Map();
    function extensionRates(ext, terms, cap) {
      const key = ext.key + "|" + cap;
      if (extensions.has(key)) return extensions.get(key);
      const loss = new Float64Array(charts.length), upper = new Float64Array(charts.length);
      const parts = [], unprotected = [];
      charts.forEach(({ scoreId }, i) => {
        const w = sw.byScore.get(scoreId);
        if (!w || !p[i]) return;
        let live = 0, perfect = 0;
        for (const [q, f] of terms) {
          live += f * w[q];
          if (onlyPerfect.has(q)) perfect += f * w[q];
        }
        const seconds = ext.secondsAt(scoreId);
        const ap = ext.measured ? ext.measured(scoreId) : live * seconds / 5;
        if (!(ap > 0)) return;
        const restricted = live > 0 ? perfect / live : 0;
        const scale = ap * p[i] / (1 - 0.2 * p[i]);
        const recover = scale * (0.2 + 0.8 * restricted);
        const justShare = just[i] && w[base.id] > 0 ? Math.min(1, 2.3 * bt.justRate *
          just[i].reduce((sum, r) => sum + r.w[base.id], 0) / w[base.id]) : 0;
        loss[i] = scale * 0.8 * restricted - recover * justShare;
        if (!special.length || !ranges[i].length) return;
        if (!tails.has(seconds)) tails.set(seconds, []);
        const rows = tails.get(seconds);
        if (!rows[i]) rows[i] = extensionWindows(battle.byScore.get(scoreId), ranges[i], seconds, base.id, w[base.id]);
        parts[i] = rows[i];
        unprotected[i] = 1 - justShare;
        upper[i] = recover;
      });
      const cache = new Map();
      const extra = (i, h) => {
        if (!upper[i]) return 0;
        if (!cache.has(h)) cache.set(h, []);
        const byChart = cache.get(h);
        if (byChart[i] == null) {
          let share = 0;
          for (const s of parts[i]) {
            const caught = tailGreats(s.before, s.count, s.tail, p[i], h, s.same ? 0 : cap);
            share += s.weight * caught / (s.tail * p[i]);
          }
          byChart[i] = upper[i] * Math.min(unprotected[i], share);
        }
        return byChart[i];
      };
      const result = { loss, upper, extra };
      extensions.set(key, result);
      return result;
    }
    const dot = (terms, r) => {
      let sum = r.notes;
      for (const [q, f] of terms) sum += f * r.live[q];
      return sum;
    };
    // A restored judgement also recovers the ordinary Great discount on
    // member Gekisou gains. Use the measured gain in that COMBO range only.
    const sources = new Map();
    const source = (v) => {
      if (sources.has(v)) return sources.get(v);
      const terms = termsOf(m, v, sw.kinds);
      const caps = effects.map((rows) => {
        const e = v.liveSkillId && rows.find((r) => holds(m, v, r));
        return e ? e._effectLimitCount || Infinity : 0;
      });
      const paired = [];
      if (v.liveSkillId) {
        for (const j of rampSnaps) paired[j] = ramps[j].find((z) => holds(m, v, z.e))?.shape;
        for (const j of extensionSnaps) {
          const ext = extensionOf(v, snaps[j]);
          if (ext) paired[j] = extensionRates(ext, terms, caps[j]);
        }
      }
      const maxExtra = new Float64Array(charts.length);
      if (special.length) for (const shape of new Set(paired)) {
        if (shape) shape.upper.forEach((x, i) => { maxExtra[i] = Math.max(maxExtra[i], x); });
      }
      const result = { terms, caps, paired, maxExtra,
        gk: charts.map((c, i) => (just[i] || (special.length && rates[i])) && increment(v, c.scoreId)),
      };
      sources.set(v, result);
      return result;
    };
    const contribution = (v, r, i) => {
      const x = v.gk[i];
      let y = dot(v.terms, r);
      if (x) for (let k = 0; k < 3; k++) y += r.gk[k] * x.factor * x.g.ranges[k];
      return y;
    };
    // Member-set bounds and the first assignment pass can give each converter
    // a range to itself, with the five strongest skill gains.
    // Only actual formations share the budget and subtract the overlap.
    const ceilings = new Map();
    const ceiling = (h) => {
      if (!ceilings.has(h)) {
        const all = members.map(source);
        ceilings.set(h, Float64Array.from(rates, (rate, i) => {
          if (!rate) return 0;
          const r = rate(h, 0);
          const top = all.map((v) => Math.max(0, contribution(v, r, i)) + v.maxExtra[i]).sort((a, b) => b - a);
          return r.total + top.slice(0, 5).reduce((a, b) => a + b, 0);
        }));
      }
      return ceilings.get(h);
    };
    const fractions = new Map();
    const of = (v) => {
      if (byCard.has(v)) return byCard.get(v);
      const key = v.liveSkillId + ":" + v.liveSkillLevel;
      if (!bySkill.has(key)) {
        const { terms } = source(v);
        const loss = new Float64Array(charts.length), recover = new Float64Array(charts.length);
        const exposed = new Array(charts.length);
        charts.forEach((c, i) => {
          const w = sw.byScore.get(c.scoreId);
          if (!w || !p[i]) return;
          const scale = p[i] / (1 - 0.2 * p[i]);
          let live = 0, perfect = 0;
          for (const [q, f] of terms) {
            live += f * w[q];
            if (onlyPerfect.has(q)) perfect += f * w[q];
          }
          loss[i] = scale * 0.8 * perfect;
          recover[i] = scale * 0.2 * (w[base.id] + live) + loss[i];
          if (just[i]) exposed[i] = just[i].map((r) => {
            let skill = 0, restricted = 0;
            for (const [q, f] of terms) {
              skill += f * r.w[q];
              if (onlyPerfect.has(q)) restricted += f * r.w[q];
            }
            // Split the chart base equally across the five slots. Converters
            // can only restore the unprotected portion of their own window.
            const protect = scale * 0.2 * (r.base / 5 + skill) * 2.3;
            const catchable = scale * (0.2 * (r.w[base.id] + skill) + 0.8 * restricted);
            loss[i] -= bt.justRate * (protect + scale * 0.8 * restricted * 2.3);
            recover[i] -= bt.justRate * 2.3 * catchable;
            // At a wider window the skill rate already includes the uplift
            // from 100% to 230%; only the original Perfect loss remains.
            return { protect: protect + scale * 0.8 * restricted, catchable };
          });
        });
        bySkill.set(key, { loss, recover, terms, exposed });
      }
      const { loss, recover, terms, exposed } = bySkill.get(key);
      const { caps, paired, gk } = source(v);
      const budgets = combo.map((rows) => v.gekisouSkillId && rows.find((r) => holds(m, v, r))?._effectLimitCount || 0);
      const gains = caps.map((cap, j) => {
        const h = budgets[j] || 0;
        if (!cap) return h ? ceiling(h) : null;
        if (!fractions.has(cap)) fractions.set(cap, charts.map((c, i) =>
          convertedFraction(windows.get(c.scoreId) || [], p[i], cap)));
        const id = key + "|" + cap + "|" + h;
        if (!byLimit.has(id)) byLimit.set(id, Float64Array.from(fractions.get(cap), (x, i) =>
          x * recover[i] + (rates[i] ? dot(terms, rates[i](0, cap, x)) : 0) + (h ? ceiling(h)[i] : 0)));
        return byLimit.get(id);
      });
      const out = { loss, gains, caps, budgets, terms, gk, exposed, paired };
      byCard.set(v, out);
      return out;
    };
    const adjustment = (order, js, i) => {
      if (!rates[i]) return 0;
      let h = 0, upper = 0;
      for (let k = 0; k < order.length; k++) {
        const b = of(order[k]).budgets[js[k]];
        if (b) { h += b; upper += ceiling(b)[i]; }
      }
      if (!h) return 0;
      let x = rates[i](h, 0).total - upper;
      for (let k = 0; k < order.length; k++) {
        const v = of(order[k]);
        x += contribution(v, rates[i](h, v.caps[js[k]] || 0), i);
        if (v.paired[js[k]]) x += v.paired[js[k]].extra(i, h);
      }
      return x;
    };
    // Once the COMBO budget is fixed, the remaining cost of overlap is
    // additive per slot. Split the team-wide gain between the required snaps,
    // so empty slots also get their share of converted live-skill scores.
    function* branches(order, idx, weight) {
      const slots = order.map(of);
      const marked = snaps.map((_, j) => special.includes(j));
      const choices = special.map((j) => [0, ...new Set(slots.map((v) => v.budgets[j]).filter(Boolean))]);
      const selected = new Array(snaps.length).fill(0);
      function* visit(k, h, count) {
        if (count > 5) return;
        if (k < special.length) {
          for (const cap of choices[k]) {
            selected[special[k]] = cap;
            yield* visit(k + 1, h + cap, count + (cap ? 1 : 0));
          }
          return;
        }
        const allowed = slots.map((v) => marked.map((mark, j) => !mark || v.budgets[j] === selected[j]));
        const fixed = { special: marked, required: selected.slice(), allowed };
        if (!h) {
          yield { fixed, delta: null };
          return;
        }
        const delta = slots.map(() => new Float64Array(snaps.length));
        idx.forEach((i, t) => {
          const rate = rates[i];
          if (!rate) return;
          const full = rate(h, 0);
          const all = slots.map((v) => dot(v.terms, full));
          const share = (full.total + slots.reduce((x, v) => x + contribution(v, full, i), 0)) / count;
          const w = weight(t);
          slots.forEach((v, s) => {
            for (let j = 0; j < snaps.length; j++) {
              const l = v.caps[j];
              if (l) delta[s][j] += w * (dot(v.terms, rate(h, l)) - all[s]);
              if (v.paired[j]) delta[s][j] += w * v.paired[j].extra(i, h);
              if (selected[j]) delta[s][j] += w * (share - ceiling(selected[j])[i]);
            }
          });
        });
        yield { fixed, delta };
      }
      yield* visit(0, 0, 0);
    }
    const rateAt = (b, i, range) => {
      const seg = b?.prof && b.justRanges.get(charts[i].scoreId)?.[range]?.[3];
      return seg ? segmentMean(seg) : bt.justRate;
    };
    const loss = (v, i, b) => {
      const slot = of(v);
      let value = slot.loss[i];
      if (!just[i]) return value;
      const g = slot.gk[i];
      for (let k = 0; k < just[i].length; k++) {
        const r = just[i][k], j = rateAt(b, i, r.i);
        value -= (j - bt.justRate) * slot.exposed[i][k].protect;
        if (g) value -= 0.2 * p[i] / (1 - 0.2 * p[i]) * 2.3 * j * r.fraction * g.factor * g.g.ranges[r.i];
      }
      return value;
    };
    // A JUST window can only reduce a Great converter's remaining gain.
    // Keep its original value for bounds, then settle the chosen profile.
    const profileLoss = new WeakMap();
    const fewer = (v, j, b) => {
      if (!b?.prof) return null;
      const slot = of(v), cap = slot.caps[j];
      if (!cap) return null;
      // Shared teams can try the same skill, cap and JUST profile thousands
      // of times. The original gain array already identifies that pairing.
      let rows = profileLoss.get(b);
      if (!rows) profileLoss.set(b, rows = new Map());
      const key = slot.gains[j];
      if (!rows.has(key)) {
        const f = fractions.get(cap);
        const row = new Float64Array(charts.length);
        just.forEach((ranges, i) => {
          if (!ranges) return;
          let x = 0;
          for (let k = 0; k < ranges.length; k++) {
            x += (rateAt(b, i, ranges[k].i) - bt.justRate) * slot.exposed[i][k].catchable;
          }
          row[i] = x * f[i];
        });
        rows.set(key, row);
      }
      return rows.get(key);
    };
    return {
      hasPairs: effects.some((rows) => rows.length) || special.length > 0,
      pairLoss: rampSnaps.length || extensionSnaps.length ? (v, j) => of(v).paired[j]?.loss : null,
      loss, fewer, gain: (v, j) => of(v).gains[j],
      combo: special.length ? { special, adjustment, branches, active: (i) => !!rates[i] } : null,
    };
  }

  /**
   * Score share kept when the combo breaks (Miss or Bad) at judged note i of n, for every i: the sum of the two
   * surviving runs divided by the unbroken score. Despite using equal note weights, this is within 1.3% of the
   * simulation on 夢現妄想世界 EXPERT.
   */
  function comboBreakFactors(m, n) {
    if (m.breakFactors.has(n)) return m.breakFactors.get(n);
    const F = comboRunScores(m, n);
    const g = new Float64Array(n);
    for (let i = 0; i < n; i++) g[i] = (F[i] + F[n - i - 1]) / F[n];
    m.breakFactors.set(n, g);
    return g;
  }

  /**
   * Score shares a play on chart `scoreId` keeps, as weighted outcomes [share, weight]: accuracy {perfectRate (0..1),
   * breaks (combo breaks per live)}. Surviving non-Perfect notes are Great (80%). Break positions are uniform
   * distinct judged notes: enumerated for one break, sampled (fixed seed) for more. A fraction of a break mixes
   * the two neighbouring counts. A whole-live conversion (breakLimit) turns the earliest
   * Bad/Miss notes into Good for half score. They neither reset combo nor become Great.
   */
  function playShares(m, scoreId, accuracy, breakLimit = 0) {
    const sc = m.musicScores.get(scoreId);
    const n = sc ? sc._fullComboCount : 0;
    const great = 1 - 0.2 * greatChance(n, accuracy);
    const b = accuracy ? Math.min(n, Math.max(0, accuracy.breaks || 0)) : 0;
    if (!b) return [[great, 1]];
    const limit = Math.max(0, Math.floor(breakLimit) || 0);
    const k = Math.floor(b);
    const frac = b - k;
    let seed = 12345;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const F = b > 1 ? comboRunScores(m, n) : null;
    const of = (breaks, weight) => {
      if (!weight) return [];
      if (breaks === 0) return [[great, weight]];
      // All covered: every position is equally likely to be one of these Good notes.
      // Keep the exact mean; note placement within a full combo is not sampled here.
      if (limit >= breaks) return [[great - (great - 0.5) * breaks / n, weight]];
      if (breaks === n) return [[limit ? 0.5 * F[limit] / F[n] : 0, weight]];
      if (breaks === 1) return Array.from(comboBreakFactors(m, n), (x) => [great * x, weight / n]);
      const N = 2000;
      return Array.from({ length: N }, () => {
        // Floyd's algorithm samples a uniform set of breaks without replacement.
        const misses = new Set();
        for (let j = n - breaks; j < n; j++) {
          const note = Math.floor(rnd() * (j + 1));
          misses.add(misses.has(note) ? j : note);
        }
        let sum = 0;
        let start = 0, count = 0, protectedWeight = 0;
        for (const note of [...misses].sort((a, b) => a - b)) {
          if (count++ < limit) {
            protectedWeight += F[note + 1] - F[note];
            continue;
          }
          sum += F[note - start];
          start = note + 1;
        }
        sum += F[n - start];
        const share = great * (sum / F[n]);
        return [limit ? share - (great - 0.5) * protectedWeight / F[n] : share, weight / N];
      });
    };
    return of(k, 1 - frac).concat(of(k + 1, frac));
  }

  /** Expected score share of a play on chart `scoreId` (the mean of playShares). */
  function accuracyFactor(m, scoreId, accuracy, breakLimit = 0) {
    return playShares(m, scoreId, accuracy, breakLimit).reduce((a, [x, w]) => a + x * w, 0);
  }

  /** K equal-weight quantiles (ascending) of playShares, for rank chances in the search. */
  function shareQuantiles(m, scoreId, accuracy, K = 64, breakLimit = 0) {
    return quantilesOf(playShares(m, scoreId, accuracy, breakLimit), K);
  }

  // Sort only after computing the mean in its original summation order.
  function quantilesOf(out, K = 64) {
    out.sort((a, b) => a[0] - b[0]);
    const q = new Float64Array(K);
    let acc = 0;
    let i = 0;
    for (let k = 0; k < K; k++) {
      const target = (k + 0.5) / K;
      while (i < out.length - 1 && acc + out[i][1] < target) acc += out[i++][1];
      q[k] = out[i][0];
    }
    return q;
  }

  /** The share of quantiles `q` (ascending) at least `t`. */
  function survive(q, t) {
    let a = 0;
    let b = q.length;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (q[mid] < t) a = mid + 1;
      else b = mid;
    }
    return (q.length - a) / q.length;
  }

  return { comboBreakFactors, playShares, accuracyFactor, shareQuantiles, quantilesOf, survive, windowKind, greatModel, greatChance, convertedFraction, extraGreats, tailGreats, rampSteps };
});
