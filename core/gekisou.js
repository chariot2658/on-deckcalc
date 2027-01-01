// Multiplayer rates, support skill interactions and judgement windows.
// No search state. Both the page and the workers use the same formulas as Node.
(function (root, build) {
  if (typeof module !== "undefined" && module.exports) module.exports = build(require("./power.js"));
  else root.deckGekisou = build(root.deckPowerModel);
})(typeof self !== "undefined" ? self : this, function (power) {
  "use strict";
  const { targetsOf, matchesAny, snapRowHolds, songBandHolds, luckGaugeOf } = power;

  // ---------------------------------------------------------------------------------------------------------------
  // Multiplayer lives with Gekisou
  //
  // A multiplayer (激奏) live plays the chart's three fevers as Gekisou ranges: Just judgements inside Just-count
  // ranges (230% of a note's score), the Gekisou combo and luck rushes, and at each range's end a rank bonus of a share
  // of the range's score, by the player's rank in the room for the range's mission. The room's rank compares the summed
  // Gekisou scores with the battle thresholds; the score saved as the high score (and shown big on the result screen)
  // has no Gekisou at all. Gekisou skills (member cards) and Gekisou support skills (snaps) only act here.

  /**
   * Gekisou-on chart data from music-data.json, as nnnotes measured it (theoretical best play: Just inside Just-count
   * ranges, Perfect elsewhere; rank 1 in every range). Format /2 gives the expectation over the lotteries' nominal
   * probabilities, each value an Estimate [center, radius] (the centers are kept), and the replay seeds apart; /1 gave
   * the results on the first published seeds, which `seeds` still reads (a cached copy):
   * {power, kinds, shapes: "gekisouSkillId:level" -> aptitude shape of member Gekisou skills (measured at level 5),
   *  supportShapes: "gekisouSupportSkillId:level" -> aptitude shape of snaps' Gekisou support skills (level 5),
   *  shapeList: [{id, source ("member" | "support"), mission, skill: [id, level]}] (a skill of each shape),
   *  byScore: scoreId -> {seeds: [{seed, score, scorePerfect, ranges: [[rangeScore, rangeScorePerfect, rankBonus, rankBonusPerfect]],
   *  weights, rangeWeights}] (/2: one entry, the expectation), replaySeeds (the seeds to replay it on), percents: rank bonus % per range at ranks 1..5, missions (the song's range missions: 1 COMBO,
   *  2 LUCK, 3 JUST), luck (whether a range is a LUCK one, whose lottery draws from the live's seed), apt: shape -> {tail, tailPerfect, ranges: [[rangeScore, rangeScorePerfect]]}
   *  (seed means of the increments), aptSupport: "shape:match" -> the same for a support shape, paired with a member
   *  that is (1) or is not (0) a target of its member condition (5000), justRanges: per range [Just notes, notes] of the
   *  Just play (0 Just notes outside the Just-count ranges), luckRanges: per range the nominal LUCK pt (null: unknown),
   *  spans: per range [start, end] ms}}.
   * Plain data (structured-cloneable).
   */
  function battleFromMusicData(md) {
    const dk = md && md.deck;
    const out = {
      power: (dk && dk.model && dk.model.power) || 0, kinds: (dk && dk.kinds) || [], shapes: new Map(), supportShapes: new Map(), shapeList: [],
      byScore: new Map(),
    };
    if (!out.power) return out;
    const supportIds = new Set();
    for (const sh of (dk.gekisouAptitude && dk.gekisouAptitude.shapes) || []) {
      const to = sh.source === "member" ? out.shapes : sh.source === "support" ? out.supportShapes : null;
      if (!to) continue;
      if (sh.source === "support") supportIds.add(sh.id);
      for (const s of sh.skills) to.set(s.id + ":" + s.level, sh.id);
      // What Simulate.measureBattleChart plays for the shape: its first skill, at the level measured.
      if (sh.skills.length) out.shapeList.push({ id: sh.id, source: sh.source, mission: sh.mission, skill: [sh.skills[0].id, sh.skills[0].level] });
    }
    // The lower levels' own increments (gekisou-levels.json, tools/build-music-data.py: measured as music-data measures
    // the highest ones), when built with this music-data; their shapes get ids after music-data's.
    const lv = gekisouLevelsOf(md);
    const base = Math.max(-1, ...((dk.gekisouAptitude && dk.gekisouAptitude.shapes) || []).map((sh) => sh.id)) + 1;
    if (lv) {
      lv.shapes.forEach((sh, k) => {
        const to = sh.source === "member" ? out.shapes : sh.source === "support" ? out.supportShapes : null;
        if (sh.source === "support") supportIds.add(base + k);
        if (to) for (const [id, level] of sh.skills) if (!to.has(id + ":" + level)) to.set(id + ":" + level, base + k);
      });
    }
    let withApt = 0;
    let withLevels = 0;
    const inc = (v) => ({ tail: v.tail[0], tailPerfect: v.tailPerfect[0], ranges: v.ranges.map((r) => [r.rangeScore[0], r.rangeScorePerfect[0]]) });
    const est = (x) => (Array.isArray(x) ? x[0] : x);
    const rows = (a, depth) => a && a.map((x) => (x === null ? null : depth > 1 ? rows(x, depth - 1) : est(x)));
    for (const s of md.songs || []) {
      for (const c of s.charts || []) {
        const d = c.deck;
        const e = d && d.expectation;
        const seeds = !d ? null : e ? [{
          seed: (d.replaySeeds && d.replaySeeds[0]) || 0,
          score: est(e.score),
          scorePerfect: est(e.scorePerfect),
          ranges: e.ranges.map((r) => ({ rangeScore: est(r.rangeScore), rangeScorePerfect: est(r.rangeScorePerfect), rankBonus: est(r.rankBonus), rankBonusPerfect: est(r.rankBonusPerfect), justCount: r.justCount, maxCombo: r.maxCombo, luckPoints: est(r.luckPoints) })),
          weights: rows(e.weights, 2),
          rangeWeights: rows(e.rangeWeights, 3),
        }] : d.seeds;
        if (!d || d.unplayable || !seeds || !seeds.length || !d.ranges || d.ranges.length !== 3) continue;
        const apt = new Map();
        const aptSupport = new Map();
        for (const v of (d.gekisouAptitude && d.gekisouAptitude.variants) || []) {
          // A song-band support skill has no member condition. Its single variant uses match 0.
          if (!supportIds.has(v.shape)) apt.set(v.shape, inc(v));
          else aptSupport.set(v.shape + ":" + (v.bandMatch ? 1 : 0), inc(v));
        }
        // Keyed as apt (member) and aptSupport ("shape:match") are.
        const rowsLv = lv && lv.charts[c.scoreId];
        const aptLevels = rowsLv ? new Map() : null;
        for (const [shape, match, tail, tailPerfect, a, aP, b, bP, x, xP] of rowsLv || []) {
          aptLevels.set(supportIds.has(base + shape) ? base + shape + ":" + (match > 0 ? 1 : 0) : base + shape, { tail, tailPerfect, ranges: [[a, aP], [b, bP], [x, xP]] });
        }
        if (d.gekisouAptitude) {
          withApt++;
          if (aptLevels) withLevels++;
        }
        out.byScore.set(c.scoreId, {
          seeds: seeds.map((x) => ({
            seed: x.seed || 0,
            score: x.score,
            scorePerfect: x.scorePerfect,
            ranges: x.ranges.map((r, i) => [r.rangeScore, r.rangeScorePerfect, r.rankBonus, r.rankBonusPerfect ?? Math.trunc((r.rangeScorePerfect * d.ranges[i].rankBonusPercent) / 100)]),
            weights: x.weights,
            rangeWeights: x.rangeWeights,
          })),
          replaySeeds: d.replaySeeds || seeds.map((x) => x.seed || 0),
          percents: d.ranges.map((r) => r.rankBonusPercents),
          missions: (s.gekisouMissions || []).slice(),
          luck: (s.gekisouMissions || []).includes(2),
          apt,
          aptSupport,
          aptLevels,
          justRanges: seeds[0].ranges.map((r) => [r.justCount || 0, r.maxCombo || 0]),
          luckRanges: seeds[0].ranges.map((r) => (r.luckPoints == null ? null : est(r.luckPoints))),
          spans: d.ranges.map((r) => [r.startMs || 0, r.endMs || 0]),
          events: d.events,
        });
      }
    }
    // Every measured chart has the lower levels too: the worker then measures no level factor for a level they cover.
    out.levelsMeasured = !!lv && withApt > 0 && withLevels === withApt;
    return out;
  }

  /**
   * music-data's attached gekisou-levels.json (Data.loadMusicData) when it was built with that music-data (the same
   * masterdata, chart release and power), else null.
   */
  function gekisouLevelsOf(md) {
    const lv = md && md.gekisouLevels;
    const p = (md && md.provenance) || {};
    const b = (lv && lv.basedOn) || {};
    const power = md && md.deck && md.deck.model && md.deck.model.power;
    if (!lv || lv.format !== "deckcalc.gekisou-levels/1" || !p.master || !p.catalog) return null;
    return b.master === p.master.version && b.catalog === p.catalog.sha256 && lv.power === power ? lv : null;
  }

  /**
   * Per chart, the no-skill score per unit of power with Gekisou at `rank` (1..5, every range) and `justRate` (share of
   * the Just-count ranges' Just notes judged Just, the rest Perfect), and the live skill weights at that rank
   * (music-data `ranks`: the rank bonus changes by (p(r) - p(1)) / 100 of each range's score). The Just rate
   * interpolates linearly between the Perfect and the Just play, which is approximate; skill weights were measured on
   * the Just play, so each range's part of them (rangeWeights) is scaled by the range's score at the Just rate over the
   * Just play's. `apt` (scoreId -> shape -> {tail, ranges}) holds the member Gekisou skills' measured increments
   * per unit of power, `aptSupport` (scoreId -> "shape:match" -> increment) the snaps' Gekisou support skills'.
   * For the support skills that add up per Just (gekisouSupportJustStack), `aptSupportJust` (scoreId -> "shape:match" ->
   * {tail, ranges}) keeps the Just play's increments at the rank and `justRanges` (scoreId -> [[Just notes, notes, range
   * score at the Just rate over the Just play's, the range's justSegments with windows or null]]) what scales them.
   * `rank` may be a list of ranks (gekisouRanks with multi.auto): every rate above is linear in the ranges' bonus
   * percents, so the mean over those ranks is the rate at their mean percents (`rank` is then null and `ranks` the list).
   * `prof` (justProfile, or null): a deck's Just windows. Each JUST range then plays at its mean Just rate over time
   * (justTimeline; the part of the score difference outside the ranges at the ranges' mean, weighted by their
   * difference), and the per-Just stacks count the Justs as they come (justRanges' fourth entry: justSegments).
   * `only` (a Set of scoreIds, or null): the charts to compute.
   * `baseRates` (optional): the same battle and rank without a profile. The
   * internal search uses read-only .get views for the inner skill maps then.
   */
  function battleRates(battle, rank, justRate, prof = null, only = null, baseRates = null) {
    const ranks = Array.isArray(rank) ? rank.map((x) => Math.min(5, Math.max(1, Math.round(x)))) : null;
    const r = ranks ? null : Math.min(5, Math.max(1, Math.round(rank || 1)));
    const pctOf = (row) => (ranks ? ranks.reduce((a, x) => a + row[x - 1], 0) / ranks.length : row[r - 1]);
    const j = Math.min(1, Math.max(0, justRate ?? 1));
    const timeline = prof ? justTimeline(prof, j) : null;
    const P = battle.power;
    const nk = battle.kinds.length;
    const perPower = new Map();
    const weights = new Map();
    const apt = new Map();
    const aptSupport = new Map();
    const aptSupportJust = new Map();
    const justRanges = new Map();
    const levelRates = new Map();
    for (const [sid, b] of battle.byScore) {
      if (only && !only.has(sid)) continue;
      const p = b.percents.map((row) => [row[0], pctOf(row)]);
      let base = 0;
      const w = new Float64Array(nk);
      // Each range's score at Just rate j over the Just play's (seed means): a Just note scores more than a Perfect one.
      const rs = [0, 0, 0];
      const rsP = [0, 0, 0];
      for (const s of b.seeds) {
        s.ranges.forEach(([x, xP], i) => {
          rs[i] += x;
          rsP[i] += xP;
        });
      }
      // Per range the Just rate (with windows, the JUST ranges' mean over time), and outside the ranges their mean.
      const segs = timeline && timeline.length && b.spans
        ? b.missions.map((ms, i) => (ms === 3 && b.spans[i] ? justSegments(timeline, j, b.spans[i][1] - b.spans[i][0]) : null))
        : null;
      const jr = [0, 1, 2].map((i) => (segs && segs[i] ? segmentMean(segs[i]) : j));
      let jt = j;
      if (segs) {
        let dd = 0;
        let dj = 0;
        rs.forEach((x, i) => {
          dd += x - rsP[i];
          dj += jr[i] * (x - rsP[i]);
        });
        if (dd > 0) jt = dj / dd;
      }
      const js = rs.map((x, i) => (x > 0 ? (rsP[i] + jr[i] * (x - rsP[i])) / x : 1));
      for (const s of b.seeds) {
        let sc = s.score;
        let sp = s.scorePerfect;
        // The measured rank-1 bonus, replaced at another rank by the range's score × its percent, truncated as the game
        // does when the score is one play's (an integer); an expectation's truncation is not the expected truncation.
        const bonus = (x, pct) => (Number.isInteger(x) ? Math.trunc((x * pct) / 100) : (x * pct) / 100);
        const d = [0, 0, 0];
        s.ranges.forEach(([rs, rsP, rb, rbP], i) => {
          if (p[i][1] !== p[i][0]) {
            sc += bonus(rs, p[i][1]) - rb;
            sp += bonus(rsP, p[i][1]) - rbP;
          }
          if (segs) d[i] = rs - rsP + (p[i][1] !== p[i][0] ? bonus(rs, p[i][1]) - bonus(rsP, p[i][1]) : rb - rbP);
        });
        if (!segs) base += sp + j * (sc - sp);
        else base += sp + jr[0] * d[0] + jr[1] * d[1] + jr[2] * d[2] + jt * (sc - sp - d[0] - d[1] - d[2]);
        (s.weights || []).forEach((row, q) => {
          if (!row || q >= nk) return;
          const rw = s.rangeWeights && s.rangeWeights[q];
          for (let k = 0; k < 5; k++) {
            w[q] += row[k] || 0;
            if (rw && rw[k]) for (let i = 0; i < 3; i++) w[q] += ((p[i][1] - p[i][0]) / 100 - (1 + p[i][1] / 100) * (1 - js[i])) * (rw[k][i] || 0);
          }
        });
      }
      perPower.set(sid, base / b.seeds.length / P);
      for (let q = 0; q < nk; q++) w[q] /= 5 * b.seeds.length;
      weights.set(sid, w);
      const at = (a) => ({
        tail: (a.tailPerfect + jt * (a.tail - a.tailPerfect)) / P,
        ranges: a.ranges.map(([rs, rsP], i) => ((rsP + jr[i] * (rs - rsP)) * (1 + p[i][1] / 100)) / P),
      });
      // The Just play's increments at the rank (what the per-Just stacks scale).
      const atJust = (a) => ({ tail: a.tail / P, ranges: a.ranges.map(([y], i) => (y * (1 + p[i][1] / 100)) / P) });
      const support = (a) => {
        const x = at(a);
        return x.tail + x.ranges.reduce((s, y) => s + y, 0);
      };
      // A public-room search can use hundreds of window profiles across
      // hundreds of charts. The search already caches final member and
      // pairing rates. Project just the requested skills here and share
      // the Just-play increments, which depend on rank but not the windows.
      if (baseRates) {
        apt.set(sid, { get(key) { const a = b.apt.get(key); return a && at(a); } });
        aptSupport.set(sid, { get(key) { const a = b.aptSupport?.get(key); return a && support(a); } });
        aptSupportJust.set(sid, baseRates.aptSupportJust.get(sid));
      } else {
        const g = new Map();
        for (const [shape, a] of b.apt) g.set(shape, at(a));
        apt.set(sid, g);
        const gs = new Map();
        const gj = new Map();
        for (const [key, a] of b.aptSupport || []) {
          gs.set(key, support(a));
          gj.set(key, atJust(a));
        }
        aptSupport.set(sid, gs);
        aptSupportJust.set(sid, gj);
      }
      // The lower levels' increments are many and few decks hold them: levelIncrement converts them when asked.
      if (b.aptLevels) levelRates.set(sid, { at, atJust, transient: !!baseRates });
      if (b.justRanges) justRanges.set(sid, b.justRanges.map(([J, n], i) => [J, n, js[i], segs ? segs[i] : null]));
    }
    return { rank: r, ranks, justRate: j, prof, perPower, weights, apt, aptSupport, aptSupportJust, justRanges, levelRates, memo: new Map() };
  }

  /**
   * A lower level's own increment on chart `scoreId` at bt's rank and Just rate, as bt.apt holds the highest levels'
   * ({tail, ranges} per unit of power; with `just` the Just play's at the rank, as bt.aptSupportJust), or null when the
   * data has none for the chart (gekisou-levels.json absent, or a chart measured apart such as 激奏舞台's). `key`:
   * battle.shapes' id of a member skill's level, or "shape:match" of a support skill's.
   */
  function levelIncrement(battle, bt, scoreId, key, just = false) {
    const b = battle.byScore.get(scoreId);
    const raw = b && b.aptLevels && b.aptLevels.get(key);
    const f = raw && bt.levelRates && bt.levelRates.get(scoreId);
    if (!f) return null;
    if (f.transient) return just ? f.atJust(raw) : f.at(raw);
    const k = (just ? "lvJust|" : "lv|") + scoreId + "|" + key;
    if (!bt.memo.has(k)) bt.memo.set(k, just ? f.atJust(raw) : f.at(raw));
    return bt.memo.get(k);
  }

  /**
   * A member's Gekisou skill on chart `scoreId` as {g: increment ({tail, ranges} per unit of power at bt's rank and Just
   * rate), factor}: at a lower level its own measured increment (factor 1) when the data has it, else nnnotes' measured
   * increment of the shape at the top level times `levels` ("skillId:level" -> factor, Simulate.gekisouLevelFactors).
   * null when neither was measured on the chart or a lower level has no factor.
   */
  function memberGekisouInc(m, battle, bt, v, scoreId, levels) {
    if (!v.gekisouSkillId) return null;
    const id = v.gekisouSkillId;
    const top = m.gekisouSkillMaxLevel.get(id) || 1;
    if (v.gekisouSkillLevel < top) {
      const own = battle.shapes.get(id + ":" + v.gekisouSkillLevel);
      const g = own !== undefined ? levelIncrement(battle, bt, scoreId, own) : null;
      if (g) return { g, factor: 1 };
    }
    const factor = v.gekisouSkillLevel >= top ? 1 : (levels && levels.get(id + ":" + v.gekisouSkillLevel)) || 0;
    const shape = battle.shapes.get(id + ":" + top);
    const g = factor && shape !== undefined && bt.apt.get(scoreId) && bt.apt.get(scoreId).get(shape);
    return g ? { g, factor } : null;
  }

  /**
   * Expected score per unit of power a member's Gekisou skill adds on chart `scoreId`: the measured increment of its
   * shape alone, at its level (memberGekisouInc: a lower level's own when gekisou-levels.json has it, else the top
   * level's times `levels`' factor, as a lower level's trigger conditions or activation time differ). 0 when it was not
   * measured on the chart. Skills of one deck are added up, which is approximate (the simulation plays them all).
   */
  function gekisouSkillRate(m, battle, bt, v, scoreId, levels) {
    const x = memberGekisouInc(m, battle, bt, v, scoreId, levels);
    return x ? x.factor * (x.g.tail + x.g.ranges.reduce((a, y) => a + y, 0)) : 0;
  }

  /**
   * Whether member `v` is a target of the member condition (5000) of Gekisou support skill `id` at `level`: the first
   * one among its effect rows, as music-data's support shapes were measured (bandMatch). false without one.
   */
  function gekisouSupportMatch(m, v, id, level) {
    for (const e of m.gekisouSupportSkillEffects.get(id + ":" + level) || []) {
      for (const g of [e._skillTriggerConditionGroup, e._skillConditionGroup, e._skillReleaseConditionGroup]) {
        for (const cs of g > 0 ? m.conditionSets.get(g) || [] : []) {
          for (const cid of cs._conditionIds) {
            const c = m.skillConditions.get(cid);
            if (c && c._conditionType === 5000) return matchesAny(v, targetsOf(m, c._conditionTargetIDs));
          }
        }
      }
    }
    return false;
  }

  // Score-up effects whose gain is proportional to the effect value (2001 with a cap in the same proportion).
  const LINEAR_SUPPORT_EFFECTS = new Set([2000, 2001]);

  /**
   * The gain of Gekisou support skill `id` at `level` over its top level, when the two differ only in values and caps
   * that every effect row scales by one ratio, all of them score-ups (LUCKY RUSH 分數UP, the COMBO range's cumulative
   * score-up); else null, for Simulate.gekisouSupportLevelFactors to measure.
   */
  const levelRatios = new WeakMap(); // master -> "id:level" -> ratio
  function gekisouSupportLevelRatio(m, id, level) {
    if (!levelRatios.has(m)) levelRatios.set(m, new Map());
    const memo = levelRatios.get(m);
    const k = id + ":" + level;
    if (!memo.has(k)) memo.set(k, levelRatioOf(m, id, level));
    return memo.get(k);
  }
  function levelRatioOf(m, id, level) {
    const top = m.gekisouSupportSkillMaxLevel.get(id) || 1;
    const a = m.gekisouSupportSkillEffects.get(id + ":" + level) || [];
    const b = m.gekisouSupportSkillEffects.get(id + ":" + top) || [];
    if (!a.length || a.length !== b.length) return null;
    const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    let ratio = null;
    for (let i = 0; i < a.length; i++) {
      const { _id: i1, _level: l1, _effectValue: v1, _maxEffectValue: c1, ...ra } = a[i];
      const { _id: i2, _level: l2, _effectValue: v2, _maxEffectValue: c2, ...rb } = b[i];
      if (!same(ra, rb) || !LINEAR_SUPPORT_EFFECTS.has(ra._skillEffectType) || !(v2 > 0)) return null;
      const r = v1 / v2;
      if ((ratio !== null && Math.abs(r - ratio) > 1e-9) || (c1 || c2 ? !(c2 > 0) || Math.abs(c1 / c2 - r) > 1e-9 : false)) return null;
      ratio = r;
    }
    return ratio;
  }

  /**
   * A Gekisou support skill that adds a score-up per Just up to a cap (the Just-count range's cumulative score-up): the
   * effect row of `id` at `level` for a member that is (`match` 1) or is not a target of its member condition, as
   * {value, cap, per (Justs per step), steps (most steps)}; null for any other skill.
   */
  function gekisouSupportJustStack(m, id, level, match, scoreId) {
    const rows = m.gekisouSupportSkillEffects.get(id + ":" + level) || [];
    let out = null;
    for (const e of rows) {
      const cum = m.cumulative.get(e._skillCumulativeConditionID);
      const perJust = cum && cum._skillCumulativeConditionType === 1000 &&
        (cum._conditionTargetIDs || []).some((t) => m.skillTargets.get(t) && m.skillTargets.get(t)._judgement === 6);
      if (e._skillEffectType !== 2001 || !perJust || !(e._maxEffectValue > 0)) return null;
      let holds = true;
      for (const cs of m.conditionSets.get(e._skillConditionGroup) || []) {
        for (const cid of cs._conditionIds) {
          const c = m.skillConditions.get(cid);
          if (c && c._conditionType === 5000 && !!c._isPositive !== !!match) holds = false;
          if (c && c._conditionType === 4013 && !songBandHolds(m, c, scoreId)) holds = false;
        }
      }
      if (holds) {
        out = { value: e._effectValue, cap: e._maxEffectValue, per: (cum._conditionValues && cum._conditionValues[0]) || 1, steps: cum._maxCumulativeCount || Infinity };
      }
    }
    return out;
  }

  /**
   * The mean score-up (in 1/10000) over a range of `n` notes, `J` of them Just notes in the Just play spread evenly, at
   * Just rate `j` (the simulation judges every 1/j-th Just note Just, as Simulate.gekisouRequest), of a stack `st`
   * (gekisouSupportJustStack) counting the Justs judged so far, the current note's included. `j` may be justSegments
   * instead (Just windows): each Just note adds the rate at its share of the range's time, and is judged Just when the
   * sum passes a whole number.
   */
  // justStackShare at Just rate 1, which every Just profile's support gains divide by.
  const allJustShares = new Map();
  function justStackShareAll(J, n, st) {
    const k = J + "|" + n + "|" + st.value + "|" + st.cap + "|" + st.per + "|" + st.steps;
    if (!allJustShares.has(k)) allJustShares.set(k, justStackShare(J, n, 1, st));
    return allJustShares.get(k);
  }
  function justStackShare(J, n, j, st) {
    if (!(J > 0) || !(n > 0)) return 0;
    const segs = typeof j === "number" ? null : j;
    let sum = 0;
    let k = 0;
    let justs = 0;
    let acc = 0;
    let si = 0;
    for (let i = 1; i <= n; i++) {
      if (Math.floor((i * J) / n) > Math.floor(((i - 1) * J) / n)) {
        k++;
        if (segs) {
          const u = (i - 0.5) / n;
          while (si < segs.length - 1 && u >= segs[si][0]) si++;
          const before = acc;
          acc += segs[si][1];
          if (Math.floor(acc + 1e-9) > Math.floor(before + 1e-9)) justs++;
        } else if (Math.floor(k * j) > Math.floor((k - 1) * j)) justs++;
      }
      sum += Math.min(st.cap, st.value * Math.min(st.steps, Math.floor(justs / st.per)));
    }
    return sum / n;
  }

  /**
   * What the Gekisou support skills of snap `s` add paired with member `v` on chart `scoreId`, per unit of power, as
   * [[mission, gain, kind (gekisouSupportKind: what other members' Gekisou skills raise), match]] (one per skill):
   * the measured increment of the skill's shape (beside a Gekisou skill that does nothing) for whether `v` meets its
   * member condition: at its level when gekisou-levels.json measured it on the chart, else nnnotes' at the top level
   * times the level's factor: gekisouSupportLevelRatio, else `levels` ("skillId:level:match" -> factor,
   * Simulate.gekisouSupportLevelFactors; 0 without one). A score-up per Just up to a cap (gekisouSupportJustStack)
   * depends on the Just rate and the cap, not in proportion: each range's increment of the Just play (the level's own,
   * else the top level's) is scaled by the modelled stack (justStackShare) at the Just rate and level over the stack the
   * increment was measured with on the Just play, and by the range's score (Just notes score more); from the top level
   * this is within a few % of the simulation (13% low at worst, at Just rate 20%). Nothing when the member has no Gekisou
   * skill: the client builds support skills only beside one. Pairings are added up, which is approximate: the
   * simulation plays them together with the members' Gekisou skills (a member's LUCK gauge skill brings more of the
   * rushes that LUCKY RUSH 分數UP acts in, a COMBO count-up skill stacks the COMBO range's score-up sooner: the search
   * adds luckGaugeBoost's and comboCountBoost's share).
   */
  function gekisouSupportTerms(m, battle, bt, v, s, scoreId, levels) {
    const out = [];
    if (!bt.aptSupport || !bt.aptSupport.has(scoreId)) return out;
    for (const term of supportPlan(m, battle, v, s, levels)) {
      const x = supportGain(battle, bt, scoreId, term);
      if (x) out.push([term.mission, x, term.kind, term.match]);
    }
    return out;
  }

  // Resolve master rows, conditions and fallback factors once per pairing. Different skills sharing a measured
  // shape may have different caps, member conditions, lower-level measurements or fallback factors.
  function supportPlan(m, battle, v, s, levels) {
    const out = [];
    if (!v.gekisouSkillId) return out;
    for (const [id, level] of s.gekisouSupportSkills || []) {
      const top = m.gekisouSupportSkillMaxLevel.get(id) || 1;
      const shape = battle.supportShapes.get(id + ":" + top);
      const row = m.gekisouSupportSkills.get(id);
      if (shape === undefined || !row) continue;
      const match = gekisouSupportMatch(m, v, id, top) ? 1 : 0;
      const ownShape = level < top ? battle.supportShapes.get(id + ":" + level) : undefined;
      // Song-band conditions cannot be resolved once for the whole pairing.
      const stackAt = (lv) => {
        const rows = m.gekisouSupportSkillEffects.get(id + ":" + lv) || [];
        const bySong = rows.some(e => m.conditionSets.get(e._skillConditionGroup)?.some(cs =>
          cs._conditionIds.some(cid => m.skillConditions.get(cid)?._conditionType === 4013)));
        return bySong ? sid => gekisouSupportJustStack(m, id, lv, match, sid)
          : gekisouSupportJustStack(m, id, lv, match);
      };
      const stack = stackAt(Math.min(level, top));
      out.push({
        // JSON.stringify(plan) is the search cache key and omits functions.
        songSkill: typeof stack === "function" ? [id, level] : undefined,
        mission: row._gekisouMissionType, kind: gekisouSupportKind(m, id), match,
        key: shape + ":" + match, ownKey: ownShape !== undefined ? ownShape + ":" + match : null,
        factor: level >= top ? 1 : gekisouSupportLevelRatio(m, id, level) ?? (levels && levels.get(id + ":" + level + ":" + match)) ?? 0,
        stack, topStack: stack && level < top ? stackAt(top) : stack,
      });
    }
    return out;
  }

  function supportGain(battle, bt, scoreId, term) {
    const g = bt.aptSupport && bt.aptSupport.get(scoreId);
    if (!g) return 0;
    const { key, ownKey } = term;
    const stack = typeof term.stack === "function" ? term.stack(scoreId) : term.stack;
    const gj = stack && bt.aptSupportJust && bt.aptSupportJust.get(scoreId);
    if (gj) {
      const own = ownKey && levelIncrement(battle, bt, scoreId, ownKey, true);
      const a = own || gj.get(key);
      const jr = bt.justRanges.get(scoreId);
      if (!a || !jr) return 0;
      const st1 = own ? stack : typeof term.topStack === "function" ? term.topStack(scoreId) : term.topStack;
      let x = 0;
      let x1 = 0;
      for (let i = 0; i < a.ranges.length; i++) {
        const y = a.ranges[i];
        x1 += y;
        if (!y || !st1) continue;
        const [J, n, sj, seg] = jr[i];
        const f1 = justStackShareAll(J, n, st1);
        if (f1 > 0) x += (y * sj * justStackShare(J, n, seg || bt.justRate, stack)) / f1;
      }
      return x1 > 0 ? x + (a.tail * x) / x1 : 0;
    }
    const own = ownKey && levelIncrement(battle, bt, scoreId, ownKey);
    if (own) return own.tail + own.ranges.reduce((s, y) => s + y, 0);
    const gain = g.get(key);
    return term.factor && gain ? term.factor * gain : 0;
  }

  /** The sum of gekisouSupportTerms. */
  function gekisouSupportRate(m, battle, bt, v, s, scoreId, levels) {
    return gekisouSupportTerms(m, battle, bt, v, s, scoreId, levels).reduce((a, [, x]) => a + x, 0);
  }

  // Just windows. A note is judged Just within ±2 ms of its time (MasterLiveJudgementTiming; Perfect ±50 ms), so the
  // player's Just rate is an input (multi.justRate). Gekisou support skills of effect 4004 widen the Just window by `f`
  // times its base half-width when a JUST range starts, for 2–5 s (levels 1–4) or while the range plays (level 5). The
  // replay judges notes as it is told, so a window only changes how many Justs the player hits: with a timing error
  // spread like a centred normal one, a player hitting Just at rate j0 hits it at erf((1 + F) erfinv(j0)) with the
  // window 1 + F times as wide (about (1 + F) j0 at low rates). That is an assumption about the player.

  /** erf(x), within 1.2e-7 (Numerical Recipes' erfc). */
  function erf(x) {
    const z = Math.abs(x);
    const t = 1 / (1 + 0.5 * z);
    const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
      t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
    return x >= 0 ? 1 - r : r - 1;
  }

  /** The inverse of erf on (-1, 1): Winitzki's approximation, then Newton steps. */
  function erfinv(y) {
    const a = 0.147;
    const l = Math.log(1 - y * y);
    const b = 2 / (Math.PI * a) + l / 2;
    let x = Math.sign(y) * Math.sqrt(Math.sqrt(b * b - l / a) - b);
    for (let i = 0; i < 3; i++) x -= (erf(x) - y) / ((2 / Math.sqrt(Math.PI)) * Math.exp(-x * x));
    return x;
  }

  /** The Just rate of a player who hits Just at rate `j0` when the Just window is 1 + F times as wide (see above). */
  function widenedJustRate(j0, F) {
    if (!(F > 0) || !(j0 > 0)) return j0;
    if (j0 >= 1) return 1;
    return Math.min(1, Math.max(j0, erf((1 + F) * erfinv(j0))));
  }

  /**
   * The Just windows of Gekisou support skill `id` at `level`: {rows: [{f (the window's widening: the effect value /
   * 10000 of its base half-width), sec (seconds from a JUST range's start; Infinity: while the range plays), e (the effect
   * row, whose member conditions decide whether it acts)}], unknown: [effect rows of type 4004 that are not such a window
   * (another trigger, target or condition), which skillGaps lists]}.
   */
  function justWindowRows(m, id, level) {
    const cache = m.justWindowCache || (m.justWindowCache = new Map());
    const key = id + ":" + level;
    if (cache.has(key)) return cache.get(key);
    const out = { rows: [], unknown: [] };
    for (const e of m.gekisouSupportSkillEffects.get(key) || []) {
      if (e._skillEffectType !== 4004) continue;
      const sets = m.conditionSets.get(e._skillTriggerConditionGroup) || [];
      const c = sets.length === 1 && sets[0]._conditionIds.length === 1 ? m.skillConditions.get(sets[0]._conditionIds[0]) : null;
      const range = c && (c._conditionTargetIDs || []).length === 1 && m.skillTargets.get(c._conditionTargetIDs[0]);
      const target = m.skillTargets.get((e._skillTargetIDs || [])[0]);
      // Only member conditions (5000) may hold the row back.
      const memberOnly = (m.conditionSets.get(e._skillConditionGroup) || []).every((cs) =>
        cs._conditionIds.every((cid) => (m.skillConditions.get(cid) || {})._conditionType === 5000));
      let sec = null;
      if (c && c._isPositive && range && range._gekisouMissionType === 3 && !(e._skillReleaseConditionGroup > 0)) {
        if (c._conditionType === 7010 && e._skillTriggerType === 1 && e._activationTimeSecond > 0) sec = e._activationTimeSecond;
        else if (c._conditionType === 7020 && e._skillTriggerType === 2 && !(e._activationTimeSecond > 0)) sec = Infinity;
      }
      // The first target sets the lowest judgement widened (ournotes-deck RELAX_TARGET_JUDGEMENTS): Just only.
      if (sec !== null && target && target._judgement === 6 && memberOnly && e._effectValue > 0) out.rows.push({ f: e._effectValue / 10000, sec, e });
      else out.unknown.push(e);
    }
    cache.set(key, out);
    return out;
  }

  /**
   * The Just windows snap view `s` gives beside member view `v` ([{f, sec}], justWindowRows): none beside a member
   * without a Gekisou skill, as the client builds support skills only beside one.
   */
  function justWindowsOf(m, v, s) {
    const out = [];
    if (!v || !v.gekisouSkillId || !s) return out;
    for (const [id, level] of s.gekisouSupportSkills || []) {
      for (const w of justWindowRows(m, id, level).rows) if (snapRowHolds(m, v, w.e)) out.push({ f: w.f, sec: w.sec });
    }
    return out;
  }

  /**
   * A deck's Just windows ([{f, sec}] or [[sec, f]]) as one profile, or null without any: {key, wins: [[sec, f]], longest
   * first}. Every window starts with the range, so a profile is all that the Just rates depend on.
   */
  function justProfile(wins) {
    if (!wins || !wins.length) return null;
    const ws = wins.map((w) => (Array.isArray(w) ? w.slice() : [w.sec, w.f])).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    return { key: ws.map(([sec, f]) => sec + ":" + f).join(","), wins: ws };
  }

  /** The Just profile of a deck: member views and snap views (or null) slot by slot. */
  function deckJustProfile(m, members, snaps) {
    const wins = [];
    members.forEach((v, i) => wins.push(...justWindowsOf(m, v, snaps[i])));
    return justProfile(wins);
  }

  /**
   * The Just rate through each JUST range of a deck of Just profile `prof` (justProfile) for a player of Just rate `j0`:
   * [[untilMs, rate]] by the time since the range started (increasing untilMs; a window lasting while the range plays
   * ends at 1e9), j0 after the last. Empty without windows. Simulate.gekisouRequest takes it as `justBoost`.
   */
  function justTimeline(prof, j0) {
    const out = [];
    if (!prof) return out;
    for (const cut of [...new Set(prof.wins.map(([sec]) => sec))].sort((a, b) => a - b)) {
      let F = 0;
      for (const [sec, f] of prof.wins) if (sec >= cut) F += f;
      out.push([Number.isFinite(cut) ? cut * 1000 : 1e9, widenedJustRate(j0, F)]);
    }
    return out;
  }

  /**
   * Simulate.gekisouRequest's justBoost for a search's deck (its `justWindows`) and a player of Just rate `j0`: [] without
   * windows.
   */
  function deckJustBoost(deck, j0) {
    const ws = (deck && deck.justWindows) || [];
    return justTimeline(justProfile(ws.map((w) => [w.sec === null ? Infinity : w.sec, w.f])), j0);
  }

  /**
   * A justTimeline over a range of `span` ms as [[end, rate]] by the share of the range's time (notes spread evenly):
   * increasing ends, the last 1.
   */
  function justSegments(timeline, j0, span) {
    const out = [];
    for (const [until, r] of timeline) {
      const e = span > 0 ? Math.min(1, until / span) : 1;
      out.push([e, r]);
      if (e >= 1) return out;
    }
    out.push([1, j0]);
    return out;
  }

  /** The mean rate of justSegments. */
  function segmentMean(segs) {
    let a = 0;
    let prev = 0;
    for (const [e, r] of segs) {
      a += (e - prev) * r;
      prev = e;
    }
    return a;
  }

  /**
   * Approximate share the deck's gauge skills add to RUSH support gains, using music-data's per-chart expectations.
   * A pure gauge skill's own score gain is the extra RUSH exposure times the game's native RUSH score bonus. A
   * reference RUSH support gain / its effect value gives the original exposure. Their ratio estimates the extra
   * share, including this rank's range bonuses. Native and support activation frames differ, so this remains an
   * estimate; final deck comparisons use replay. Taking the largest single avoids adding overlapping gauge gains.
   * Lower levels use their own expected gain when gekisou-levels.json measured it on the chart, else the LIFE
   * probability ratio (11003) or the top-level exposure (11001). The latter approximates the shorter activation window.
   * Single-seed member level factors are too noisy to scale RUSH interactions.
   */
  function luckGaugeBoost(m, battle, bt, members, scoreId) {
    const b = battle && battle.byScore.get(scoreId);
    if (!b || !b.luck) return 0;
    const scaleKey = "luck-scale|" + scoreId;
    if (!bt.memo.has(scaleKey)) {
      const native = Number(m.t.MasterLiveSettings.find((r) => r._key === "gekisou_luck_rush_score_bonus_percent")?._value) / 100;
      let scale = 0;
      if (native > 0) for (const [id] of m.gekisouSupportSkills) {
        if (gekisouSupportKind(m, id) !== "rush") continue;
        const top = m.gekisouSupportSkillMaxLevel.get(id) || 1;
        const shape = battle.supportShapes.get(id + ":" + top);
        const gain = bt.aptSupport.get(scoreId)?.get(shape + ":0");
        if (!(gain > 0)) continue;
        let value = 0;
        for (const e of m.gekisouSupportSkillEffects.get(id + ":" + top) || []) {
          const conditions = (m.conditionSets.get(e._skillConditionGroup) || []).flatMap((cs) => cs._conditionIds.map((cid) => m.skillConditions.get(cid)));
          if (!conditions.some((c) => c && c._conditionType === 5000 && c._isPositive)) value += e._effectValue / 10000;
        }
        if (value > 0) { scale = value / native / gain; break; }
      }
      bt.memo.set(scaleKey, scale);
    }
    const scale = bt.memo.get(scaleKey);
    if (!scale) return 0;
    let best = 0;
    for (const v of members) {
      if (!v.luckGauge) continue;
      const id = v.gekisouSkillId, level = v.gekisouSkillLevel;
      const top = m.gekisouSkillMaxLevel.get(id) || 1;
      const effects = m.gekisouSkillEffects.get(id + ":" + top) || [];
      // Only a pure gauge gain can be attributed to RUSH exposure.
      if (!effects.length || effects.some((e) => e._skillEffectType !== 11001 && e._skillEffectType !== 11003)) continue;
      const own = level < top ? battle.shapes.get(id + ":" + level) : undefined;
      const g = own !== undefined ? levelIncrement(battle, bt, scoreId, own) : null;
      const factor = g || level >= top ? 1 : v.luckGauge / luckGaugeOf(m, id, top);
      const a = g || bt.apt.get(scoreId)?.get(battle.shapes.get(id + ":" + top));
      if (a) best = Math.max(best, factor * (a.tail + a.ranges.reduce((s, x) => s + x, 0)) * scale);
    }
    return best;
  }

  /** A song's Gekisou range type from its range missions: 1 all COMBO, 2 all LUCK, 3 all JUST, 0 mixed; null without. */
  function gekisouSongType(missions) {
    if (!missions || !missions.length) return null;
    return missions.every((x) => x === missions[0]) ? missions[0] : 0;
  }

  /**
   * What raises Gekisou support skill `id`'s gain beyond music-data's (measured beside a member whose own Gekisou skill
   * does nothing): "rush" for a LUCKY RUSH 分數UP (LUCK mission, score-ups only; a member's LUCK gauge skill), "combo"
   * for a score-up stacking per Gekisou combo (COMBO mission, cumulative condition 7001; a member's COMBO count-up
   * skill), else null.
   */
  function gekisouSupportKind(m, id) {
    const row = m.gekisouSupportSkills.get(id);
    const top = m.gekisouSupportSkillMaxLevel.get(id) || 1;
    const rows = m.gekisouSupportSkillEffects.get(id + ":" + top) || [];
    if (!row || !rows.length) return null;
    if (row._gekisouMissionType === 2 && rows.every((e) => e._skillEffectType === 2000)) return "rush";
    const perCombo = (e) => {
      const cum = m.cumulative.get(e._skillCumulativeConditionID);
      return e._skillEffectType === 2001 && !!cum && cum._skillCumulativeConditionType === 7001;
    };
    if (row._gekisouMissionType === 1 && rows.every(perCombo)) return "combo";
    return null;
  }

  /**
   * A member's COMBO count-up Gekisou skill (effect 12000: more Gekisou combo per note while it acts) as
   * "skillId:level", or null. The Gekisou combo is the player's, so it stacks every COMBO-stacking support skill of the
   * deck (gekisouSupportKind "combo") sooner: by 30–190% of their gain (measured 2026-10-07, by skill, level and chart;
   * Simulate.comboBoosts measures it per chart).
   */
  // ---------------------------------------------------------------------------------------------------------------
  // Range ranks by mission pt

  // A COMBO range's mission pt (its BEST PERFORMER points, which rank the room's players in it) is the replay's Gekisou
  // combo of the range plus 8: the 1st place's deck of results/IMG_0177–0182 (2026-11-08) simulates 935/1015/1487, the
  // screen shows 943/1023/1495. Only the offset of the display: the rank compares pt with pt.
  const MISSION_PT_OFFSET = 8;

  /**
   * The Gekisou combo count-up the rows add to note i of frame f (rows started at `starts`). A timed row acts from its
   * start to start + duration; a note exactly at the end still gets it when its frame's time is that end and it is not
   * the frame's last note. The replay ends the effect in that frame and recounts the frame's judgements with the end's
   * command after all but the last of them (2026-11-17: 924 such notes, every one as the replay).
   */
  function comboActive(rows, starts, f, i) {
    const t = f.notes[i].time, last = i === f.notes.length - 1;
    let active = 0;
    for (let k = 0; k < rows.length; k++) {
      if (t < starts[k]) continue;
      const end = starts[k] + rows[k].duration;
      if (!rows[k].duration || t < end || (t === end && f.time === end && !last)) active += rows[k].value;
    }
    return active;
  }

  /**
   * The final Gekisou combo of each COMBO range of a timeline (Simulate.comboRankTimeline, aligned with tl.ranges) with
   * the COMBO count-up skills `keys` (comboCountOf keys, one per member: a key twice for two members of it). Rows act
   * as comboTimelineGain plays them. Equal to the replay's (275 sets of every card's COMBO count-up skills at random
   * levels on 11 charts; exact since the edge rule of comboActive, 2026-11-17).
   */
  function comboRangeCounts(tl, keys) {
    const rows = keys.flatMap((k) => tl.rows.get(k) || []);
    return tl.ranges.map((r) => {
      const starts = new Float64Array(rows.length).fill(Infinity);
      let count = 0;
      let n = 0;
      for (const f of r.frames) {
        const before = count;
        let added = 0;
        for (let k = 0; k < rows.length; k++) {
          const row = rows[k];
          if (starts[k] === Infinity && before >= row.threshold) {
            starts[k] = row.backdate ? (row.threshold > 0 && n ? r.notes[n - 1].time : r.start) : f.time;
            if (row.backdate && row.threshold > 0 && n) added += row.value;
          }
        }
        count += added;
        for (let i = 0; i < f.notes.length; i++) {
          count += 1 + comboActive(rows, starts, f, i);
          n++;
        }
      }
      return count;
    });
  }

  /** The chance of ranks 1..players when each other player's mission pt beats one's with chance q, independently. */
  function rankChances(players, q) {
    const n = Math.max(0, players - 1);
    const out = new Float64Array(n + 1);
    let c = 1;
    for (let k = 0; k <= n; k++) {
      out[k] = c * Math.pow(q, k) * Math.pow(1 - q, n - k);
      c = (c * (n - k)) / (k + 1);
    }
    return out;
  }

  /**
   * The chance another player's mission pt beats `own` when the others' are uniform between `lo` (no COMBO count-up
   * skill) and `hi` (the strongest deck of every card): the assumption the UI states (the user chose it 2026-11-08).
   */
  function aboveChance(own, lo, hi) {
    if (!(hi > lo)) return own >= hi ? 0 : 1;
    return Math.min(1, Math.max(0, (hi - own) / (hi - lo)));
  }

  /** A range's expected bonus percent: row[rank - 1] over the rank chances of `players` players at chance q. */
  function expectedPercent(row, players, q) {
    const p = rankChances(players, q);
    let x = 0;
    for (let k = 0; k < p.length; k++) x += p[k] * row[k];
    return x;
  }

  // Timeline counts use integer increments. Alias skills only when their compiled conditions, durations and
  // increments agree on every chart. Multiplicity is preserved, including two members of the same class.
  function comboAliases(members, timelines) {
    const byRows = new Map();
    const aliases = new Map();
    for (const { comboCount: key } of members) {
      if (!key || aliases.has(key)) continue;
      const rows = JSON.stringify(timelines.map((tl) => tl && tl.rows.get(key)));
      if (!byRows.has(rows)) byRows.set(rows, key);
      aliases.set(key, byRows.get(rows));
    }
    return aliases;
  }

  /**
   * The share the COMBO count-up skills `keys` of a deck add to its COMBO-stacking support gains on a chart, for a
   * member that does (`match` 1) or does not meet the support skill's member condition. Singles retain the replay
   * measurement; combinations use the chart's count/score timeline, including thresholds, duration and ramp caps.
   * The bound `s` is independent of the owned skills; it is never used to combine their gains.
   */
  const comboTimelineCache = new WeakMap();
  function comboBoostPair(cb, keys) {
    if (keys.length < 2) return (keys.length && cb.b.get(keys[0])) || [0, 0];
    const tl = cb.timeline;
    if (!tl.base.some((x) => x > 0)) return [0, 0];
    const gains = comboTimelineGain(tl, keys);
    for (let i = 0; i < 2; i++) gains[i] = tl.base[i] > 0 ? Math.max(0, gains[i] / tl.base[i] - 1) : 0;
    return gains;
  }
  function comboCountBoost(cb, keys, match) {
    if (!keys.length) return 0;
    if (keys.length === 1) return (cb.b.get(keys[0]) || [0, 0])[match];
    const tl = cb.timeline;
    if (!(tl.base[match] > 0)) return 0;
    if (!comboTimelineCache.has(tl)) comboTimelineCache.set(tl, new Map());
    const cache = comboTimelineCache.get(tl), key = keys.slice().sort().join(",");
    if (!cache.has(key)) cache.set(key, comboBoostPair(cb, keys));
    return cache.get(key)[match];
  }

  // Full-Perfect COMBO timeline. Counts are shared by the deck; gated rows read the previous play frame.
  // A lone threshold backdates its bonus to the last judgement; an AND condition (GK18/19's LIFE) does not.
  // Score COMBO reads the previous 40 ms score frame. Per-note score flooring is left to the full replay.
  function comboTimelineGain(tl, keys, match) {
    const rows = keys.flatMap((k) => tl.rows.get(k) || []);
    const gains = [0, 0];
    for (const r of tl.ranges) {
      const starts = new Float64Array(rows.length).fill(Infinity);
      const counts = new Float64Array(r.notes.length);
      const steps = [];
      let count = 0, n = 0, lastSupportCount = 0;
      for (const f of r.frames) {
        // All threshold conditions read the same state before this frame's count recalculation.
        const before = count;
        let added = 0;
        for (let k = 0; k < rows.length; k++) {
          const row = rows[k];
          if (starts[k] === Infinity && before >= row.threshold) {
            starts[k] = row.backdate ? (row.threshold > 0 && n ? r.notes[n - 1].time : r.start) : f.time;
            if (row.backdate && row.threshold > 0 && n) added += row.value;
          }
        }
        // The support ramp reads before the recount, even when a member's gate opens in this frame.
        if (before !== lastSupportCount) { steps.push([f.time, before]); lastSupportCount = before; }
        if (added) { count += added; counts[n - 1] = count; }
        for (let i = 0; i < f.notes.length; i++) {
          count += 1 + comboActive(rows, starts, f, i);
          counts[n++] = count;
        }
      }
      let p = 0, q = 0;
      for (const note of r.notes) {
        while (p < r.notes.length && r.notes[p].time <= note.cutoff) p++;
        while (q < steps.length && steps[q][0] <= note.time) q++;
        const c = p ? counts[p - 1] : 0;
        let factor = 1;
        for (const [threshold, value] of tl.combo) { if (threshold > c) break; factor = value; }
        for (let i = 0; i < 2; i++) {
          const sup = tl.support[i], count = q ? steps[q - 1][1] : 0;
          gains[i] += note.weight * factor * Math.min(sup.max, Math.floor(count / sup.unit) * sup.value);
        }
      }
    }
    return match === undefined ? gains : gains[match];
  }

  return {
    battleFromMusicData, gekisouLevelsOf, battleRates, levelIncrement, memberGekisouInc, gekisouSkillRate,
    gekisouSupportMatch, gekisouSupportLevelRatio, gekisouSupportJustStack, justStackShare,
    gekisouSupportTerms, supportPlan, supportGain, gekisouSupportRate, gekisouSupportKind,
    widenedJustRate, justWindowRows, justWindowsOf, justProfile, deckJustProfile, justTimeline,
    deckJustBoost, justSegments, segmentMean, luckGaugeBoost, gekisouSongType,
    MISSION_PT_OFFSET, comboRangeCounts, rankChances, aboveChance, expectedPercent,
    comboAliases, comboCountBoost, comboBoostPair, comboTimelineGain,
  };
});
