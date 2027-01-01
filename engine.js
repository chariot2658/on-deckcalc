/*
 * BanG Dream! Our Notes event deck calculator: the calculation core.
 *
 * Deck power follows ournotes-deck (github.com/empty-sekai/ournotes-deck), which ports the game client's own
 * arithmetic: per-slot terms floored to whole points in binary32, summed over the five slots. Event points and items
 * follow the client formulas there as well:
 *   points = (10000 + pointBonus) * boostRate * value(rank) / 10000
 *   items  = count(rank) * (10000 + itemBonus) * boostRate / 10000
 * The live score is estimated as power * (no-skill score per unit of power of the chart, from nnnotes'
 * music-data.json, plus the members' expected live skill gain) * a play accuracy factor.
 *
 * Runs in the browser (window.Engine) and in Node (module.exports) for tests.
 */
(function (root) {
  "use strict";

  const {
    BP, LEADER_SLOT, TABLES, buildMaster, memberView, snapView, plainDeck, memberLimits, snapLimit,
    eventEffects, eventHasChallenge, eventHasTry, eventSpecialSongs, cardEventBonus, targetsOf, matchesAny, snapRowHolds,
    accumulate, leaderBonuses, pctOf, memberBase, slotF, slotG, deckPower, makeContext, luckGaugeOf, comboCountOf,
  } = typeof module !== "undefined" && module.exports ? require("./core/power.js") : root.deckPowerModel;

  const {
    battleFromMusicData, gekisouLevelsOf, battleRates, levelIncrement, memberGekisouInc, gekisouSkillRate,
    gekisouSupportMatch, gekisouSupportLevelRatio, gekisouSupportJustStack, justStackShare,
    gekisouSupportTerms, supportPlan, supportGain, gekisouSupportRate, gekisouSupportKind,
    widenedJustRate, justWindowRows, justWindowsOf, justProfile, deckJustProfile, justTimeline,
    deckJustBoost, justSegments, segmentMean, luckGaugeBoost, gekisouSongType,
    MISSION_PT_OFFSET, comboRangeCounts, rankChances, aboveChance, expectedPercent,
    comboAliases, comboCountBoost, comboBoostPair, comboTimelineGain,
  } = typeof module !== "undefined" && module.exports ? require("./core/gekisou.js") : root.deckGekisou;

  const RANK_NAMES = { 1: "E", 2: "D", 3: "C", 4: "B", 5: "A", 6: "S", 7: "SS" };

  const f32 = Math.fround;

  // Scores, ranks, event points

  /** A song's power view; `musicType` (激奏舞台's daily song type, 99 = every type) replaces the song's own. */
  function musicView(m, musicId, musicType) {
    const mu = m.musics.get(musicId);
    if (!mu) return null;
    return { id: mu._id, musicType: musicType || mu._musicType, tags: mu._bestMusicTagIDs || [], typeBonusRate: 0, tagBonusRate: 0 };
  }

  const DIFFS = [["_easyID", "easy"], ["_normalID", "normal"], ["_hardID", "hard"], ["_expertID", "expert"]];

  /** Score-rank thresholds (rank -> required score) of a song. */
  function rankThresholds(m, musicId) {
    const mu = m.musics.get(musicId);
    const out = [];
    for (const r of m.t.MasterLiveScoreRank) if (r._group === mu._liveScoreRankGroup) out.push([r._liveScoreRank, r._requiredScore]);
    return out.sort((a, b) => a[1] - b[1]);
  }

  /** Multiplayer (激奏) rank thresholds of a song: rank -> _battleLiveRequiredScore, the base for 5 players. */
  function battleThresholds(m, musicId) {
    const mu = m.musics.get(musicId);
    const out = [];
    for (const r of m.t.MasterLiveScoreRank) if (r._group === mu._liveScoreRankGroup) out.push([r._liveScoreRank, r._battleLiveRequiredScore]);
    return out.sort((a, b) => a[1] - b[1]);
  }

  /**
   * Room total score a multiplayer rank needs with `players` connected players: trunc(sqrt(5 / n) * base * n)
   * (ournotes-deck event.rs battle_required_score). The room's rank, not the player's own, sets the event payoff.
   */
  function battleRequiredScore(base, players) {
    if (players < 1) return Infinity;
    return Math.trunc(Math.sqrt(5 / players) * base * players);
  }

  // A public room's opponents are not known when the deck is chosen (multi.auto): the others' average score is taken
  // log-uniform over OPPONENT_RANGE, in OPPONENT_LEVELS equally likely levels (each level's geometric midpoint), and the
  // rank in every Gekisou range uniform over the room's ranks. Measured with every card owned (2026-10-12, true rank
  // uniform 1–5, the others' average 1–20M): saved decks chosen this way lost 0.6% on average against the best candidate
  // for the true others' average (1.6% at worst), decks chosen for one fixed guess 0.9–5.0% (2.0–9.8% at worst); picking
  // among five candidates, the decks for 2–8M were those for 1–20M.
  const OPPONENT_RANGE = [1e6, 2e7];
  const OPPONENT_LEVELS = 10;

  /** The others' total score in a room: [[total, weight]] (multi.auto: OPPONENT_LEVELS levels, else othersScore). */
  function opponentLevels(multi) {
    if (!multi) return [[0, 1]];
    if (!multi.auto) return [[multi.othersScore || 0, 1]];
    const [a, b] = OPPONENT_RANGE;
    const n = Math.max(0, (multi.players || 1) - 1);
    return Array.from({ length: OPPONENT_LEVELS }, (_, i) => [n * a * Math.pow(b / a, (i + 0.5) / OPPONENT_LEVELS), 1 / OPPONENT_LEVELS]);
  }

  /** The Gekisou rank a search assumes: multi.gekisouRank (at most the room size), or with multi.auto every rank of the room. */
  function gekisouRanks(multi) {
    const n = Math.min(5, Math.max(1, (multi && multi.players) || 1));
    if (multi && multi.auto) return Array.from({ length: n }, (_, i) => i + 1);
    return Math.min((multi && multi.gekisouRank) || 1, n);
  }

  /** A search's `gekisou`: {rank, justRate}, or with averaged ranks {rank: null, ranks, justRate}. */
  function gekisouOut(bt) {
    return bt.ranks ? { rank: null, ranks: bt.ranks, justRate: bt.justRate } : { rank: bt.rank, justRate: bt.justRate };
  }

  /** A cache key of battleRates' (or a search's `gekisou`) rank and Just rate. */
  function gekisouKey(gk) {
    return (gk.ranks ? "r" + gk.ranks.join("") : gk.rank) + ":" + gk.justRate;
  }

  /**
   * Playable charts: {scoreId, musicId, difficulty, level, perPower, thresholds, battle, lengthSec}. perPower is the no-skill score per
   * unit of power (music-data.json offSeeds, Gekisou off, every note Perfect); charts without it are skipped.
   */
  function charts(m, perPowerByScore, opts) {
    const now = opts.now || new Date();
    const out = [];
    const allowed = opts.musicIds ? new Set(opts.musicIds) : null;
    for (const mu of m.t.MasterLiveMusic) {
      if (allowed && !allowed.has(mu._id)) continue;
      if (!allowed && mu._startAt && parseTime(mu._startAt) > now) continue;
      const th = rankThresholds(m, mu._id);
      if (th.length === 0) continue;
      const battle = battleThresholds(m, mu._id);
      for (const [key, diff] of DIFFS) {
        const sid = mu[key];
        const sc = m.musicScores.get(sid);
        if (!sc) continue;
        if (opts.maxLevel && sc._musicScoreLevel > opts.maxLevel) continue;
        if (opts.difficulties && !opts.difficulties.includes(diff)) continue;
        const per = perPowerByScore.get(sid);
        if (!per) continue;
        const lengthSec = (opts.lengthByScore && opts.lengthByScore.get(sid)) || null;
        out.push({ scoreId: sid, musicId: mu._id, difficulty: diff, level: sc._musicScoreLevel, perPower: per, thresholds: th, battle, lengthSec });
      }
    }
    return out;
  }

  function parseTime(s) {
    // "2026/09/30 15:00:00" or "2026-01-01 0:00:00", server local time; treated as local.
    const x = String(s).replace(/-/g, "/");
    const d = new Date(x);
    return isNaN(d) ? new Date(0) : d;
  }

  function scoreRankOf(thresholds, score) {
    let rank = 0;
    // Use the last qualifying row, including ties after an opponent's
    // contribution has reduced several thresholds to zero.
    for (const row of thresholds) if (row[1] <= score) rank = row[0];
    return rank;
  }

  /**
   * Continuous rank-reach metric of `score` against song `thresholds`:
   * below max rank -> `rank + score / nextThreshold` (strictly in [rank, rank + 1));
   * at max rank -> `rank + 1 + (curThreshold > 0 ? score / curThreshold : 0)`.
   */
  function rankProgress(thresholds, score) {
    const r = scoreRankOf(thresholds, score);
    const next = thresholds.find(([rk]) => rk > r);
    if (next && next[1] > 0) return r + score / next[1];
    const cur = thresholds.find(([rk]) => rk === r);
    return r + 1 + (cur && cur[1] > 0 ? score / cur[1] : 0);
  }

  /**
   * Event payoff tables: rank -> points value and item count, for normal or challenge lives, and for normal lives the
   * challenge points (CP) earned per unit of boost rate (no card bonus applies to them).
   */
  function payoff(m, event, mode) {
    const pointRows = mode === "challenge" ? m.t.MasterChallengeLiveEventPoint : m.t.MasterLiveEventPoint;
    const itemRows = mode === "challenge" ? m.t.MasterChallengeLiveEventReward : m.t.MasterLiveEventReward;
    const pg = mode === "challenge" ? event._challengeLiveEventPointGroup : event._liveEventPointGroup;
    const ig = mode === "challenge" ? event._challengeLiveEventRewardGroup : event._liveEventRewardGroup;
    const points = new Map();
    for (const r of pointRows) if (r._group === pg && !points.has(r._scoreRank)) points.set(r._scoreRank, r._value);
    const items = new Map();
    for (const r of itemRows)
      if (r._eventGroup === ig && r._resourceId === event._eventItemId && !items.has(r._scoreRank)) items.set(r._scoreRank, r._resourceCount);
    const cp = new Map();
    if (mode === "normal" && eventHasChallenge(event)) {
      for (const r of m.t.MasterLiveChallengePoint) if (!cp.has(r._scoreRank)) cp.set(r._scoreRank, r._value);
    }
    return { points, items, cp };
  }

  /** Boost rate: normal lives by live boosts used, challenge lives by challenge points used. */
  function boostRate(m, mode, count) {
    if (mode === "challenge") {
      if (count < 201) return 1;
      const r = m.t.MasterChallengeMusicBoostBonus.find((x) => x._consumedChallengePointCount === count);
      return r ? r._eventPointRate : 1;
    }
    if (count < 1) return 1;
    const r = m.t.MasterLiveMusicBoostBonus.find((x) => x._consumedLiveBoostCount === count);
    return r ? r._eventPointRate : 1;
  }

  const eventPoints = (bonus, rate, value) => Math.trunc(((bonus + BP) * rate * value) / BP);
  const eventItems = (count, bonus, rate) => Math.trunc((count * (bonus + BP) * rate) / BP);

  // ---------------------------------------------------------------------------------------------------------------
  // Search
  //
  // Deck power = F(members, leader, song) + G(members, snaps), both sums of per-slot whole points. For every member set
  // (distinct characters) the best leader gives F exactly; the snap assignment is a small DP over filled-slot masks.
  // Sets are ranked by an upper bound of the objective and evaluated exactly until the bound falls below the k-th
  // best deck found.
  // ---------------------------------------------------------------------------------------------------------------

  const {
    snapStates, bestAssignment, assignmentByMask, bestAssignmentK, assignmentBoundK, rankChoices, rankedSolver, quotaGains,
  } = typeof module !== "undefined" && module.exports ? require("./search/assignment.js") : root.deckAssignment;

  // Live skills

  /**
   * Live skill weights from nnnotes music-data.json `deck`: {kinds, byScore: scoreId -> Float64Array per kind}. One
   * effect of kind q at factor f at performance position k adds P * f * weights[q][k] (offSeeds: Gekisou off, every
   * note Perfect). The client shuffles the performance order uniformly at the start of every live, so a member's
   * expected gain uses the mean over the five positions; positions the chart never fires weigh 0. `noteRate`:
   * scoreId -> judged notes per second from the first note to the last judged one (roughSnapRate's score-up ramps).
   */
  function skillWeightsFromMusicData(md) {
    const kinds = (md && md.deck && md.deck.kinds) || [];
    const byScore = new Map();
    const noteRate = new Map();
    const windows = new Map();
    const power = md?.deck?.model?.power;
    const base = windowKind(kinds);
    for (const s of (md && md.songs) || []) {
      for (const c of s.charts || []) {
        const span = (c.lastJudgedNoteMs - c.firstNoteMs) / 1000;
        if (c.notes && c.notes.judged > 0 && span > 0) noteRate.set(c.scoreId, c.notes.judged / span);
        const off = c.deck && c.deck.offSeeds && c.deck.offSeeds[0];
        if (!off || !off.weights) continue;
        // Five-second note counts are not published. Approximate from each position's
        // share of the unskilled chart score, including rests and unused positions.
        if (base && off.weights[base.id] && power && off.score && c.notes?.judged) {
          windows.set(c.scoreId, off.weights[base.id].map((x) => Math.round((x || 0) * power / off.score * c.notes.judged)));
        }
        const w = new Float64Array(kinds.length);
        off.weights.forEach((row, q) => {
          if (row) w[q] = row.reduce((a, b) => a + (b || 0), 0) / 5;
        });
        byScore.set(c.scoreId, w);
      }
    }
    return { kinds, byScore, noteRate, windows };
  }

  /** The factor the game's applier makes of an effect value (music-data.json `deck` documentation). */
  function skillFactor(type, value) {
    if (type === 2000) return Math.floor(f32(f32(value / 10000) * 1e5)) / 1e5;
    if (type === 2005) return Math.floor(f32(f32(value / -10000) * 1e5)) / 1e5;
    return f32(value / 10000);
  }

  /** The music-data kind of a MasterLiveSkillEffect row, or null (cumulative conditions and unknown shapes). */
  function skillKindOf(kinds, e) {
    if (e._skillCumulativeConditionID) return null;
    const ids = e._skillTargetIDs || [];
    return (
      kinds.find(
        (k) =>
          k.effectType === e._skillEffectType &&
          k.activationTimeSecond === e._activationTimeSecond &&
          (k.skillTargetIds || []).length === ids.length &&
          (k.skillTargetIds || []).every((x, i) => x === ids[i]) &&
          k.skillConditionGroup === e._skillConditionGroup &&
          k.skillReleaseConditionGroup === e._skillReleaseConditionGroup &&
          k.effectLimitCount === e._effectLimitCount &&
          k.effectExecuteLimitCount === e._effectExecuteLimitCount &&
          k.effectExecuteLimitResetConditionGroup === e._effectExecuteLimitResetConditionGroup,
      ) || null
    );
  }

  /** Score-up terms [kind id, factor] of a member's live skill at its level; rows of no kind add nothing. */
  function liveSkillTerms(m, v, kinds) {
    const out = [];
    for (const e of m.liveSkillEffects.get(v.liveSkillId + ":" + v.liveSkillLevel) || []) {
      const k = skillKindOf(kinds, e);
      if (k) out.push([k.id, skillFactor(e._skillEffectType, e._effectValue)]);
    }
    return out;
  }

  /** Expected live skill score per unit of power of `members` on chart `scoreId` (0 without weights). */
  function liveSkillRate(m, members, scoreId, skillWeights) {
    const w = skillWeights && skillWeights.byScore.get(scoreId);
    if (!w) return 0;
    let r = 0;
    for (const v of members) for (const [q, f] of liveSkillTerms(m, v, skillWeights.kinds)) r += f * w[q];
    return r;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Snap skills
  //
  // A snap's skills act for the member it is paired with: 15000 extends that member's running live skills (by 0.25–5
  // s, often double when the member is in the snap's band), 2000–2005 add score. What a pairing adds at a performance
  // position does not depend on the other slots (as for live skills, see Simulate.orderScores), so the replay measures
  // each kind of pairing once per chart (Simulate.snapSkillRates) and the search adds the pairs' rates.

  // Effect types that can change the score of an all-Perfect play. Heal (3001), guard (3003) and Great to Perfect
  // (12006) cannot.
  const SNAP_SCORE_EFFECTS = new Set([2000, 2001, 2002, 2003, 2004, 2005, 15000]);
  // Condition types that do not read the paired member: its own live skill starting (4010, 5020), song band (4013), never in a solo
  // live (8000) and the life (2000–2004). 5000 reads the paired member and is evaluated here.
  const PAIR_FREE_CONDITIONS = new Set([4010, 4013, 5020, 8000, 2000, 2001, 2002, 2003, 2004]);

  /**
   * What decides the score a snap `s` adds paired with member `v` (views): the member's live skill and level, the
   * snap's skills, and per effect row whether its member conditions (5000) hold. Another member condition makes the
   * key name the member card. null when the snap's skills cannot change the score.
   */
  function snapSkillKey(m, v, s) {
    const rows = [];
    for (const [id, level] of s.supportSkills || []) {
      for (const e of m.supportSkillEffects.get(id + ":" + level) || []) if (SNAP_SCORE_EFFECTS.has(e._skillEffectType)) rows.push(e);
    }
    if (!rows.length || (rows.every((e) => e._skillEffectType === 15000) && !v.liveSkillId)) return null;
    let perCard = false;
    // Whether the conditions of `groups` hold for v; other member conditions make the key per card.
    const holds = (groups) => {
      let hit = true;
      for (const g of groups) {
        for (const cs of g > 0 ? m.conditionSets.get(g) || [] : []) {
          for (const cid of cs._conditionIds) {
            const c = m.skillConditions.get(cid);
            if (!c || c._conditionType === 0 || PAIR_FREE_CONDITIONS.has(c._conditionType)) continue;
            if (c._conditionType === 5000) {
              if (matchesAny(v, targetsOf(m, c._conditionTargetIDs)) !== c._isPositive) hit = false;
            } else perCard = true;
          }
        }
      }
      return hit;
    };
    const mask = rows.map((e) => (holds([e._skillConditionGroup, e._skillTriggerConditionGroup, e._skillReleaseConditionGroup]) ? "1" : "0")).join("");
    // A live skill condition reading its member would also tell members of one live skill apart.
    for (const e of m.liveSkillEffects.get(v.liveSkillId + ":" + v.liveSkillLevel) || []) {
      for (const g of [e._skillConditionGroup, e._skillReleaseConditionGroup]) {
        for (const cs of g > 0 ? m.conditionSets.get(g) || [] : []) {
          for (const cid of cs._conditionIds) {
            const c = m.skillConditions.get(cid);
            if (c && c._conditionType !== 0 && !PAIR_FREE_CONDITIONS.has(c._conditionType)) perCard = true;
          }
        }
      }
    }
    const skills = s.supportSkills.map((x) => x.join(":")).join(",");
    return `${perCard ? "c" + v.id + ":" + v.liveSkillLevel : v.liveSkillId + ":" + v.liveSkillLevel}|${skills}|${mask}`;
  }

  // Different skill ids/levels can have identical effects (e.g. 4 Lv5 and 5 Lv4).
  // Keep card-specific conditions and unfamiliar skills on their original keys.
  // Preserve row order, categories, targets and all effect fields except the ids/level.
  function replayLiveClass(m, v) {
    const rows = m.liveSkillEffects.get(v.liveSkillId + ":" + v.liveSkillLevel);
    if (!rows?.length || rows.some((e) => e._skillEffectType !== 2000 && e._skillEffectType !== 2004)) return null;
    return JSON.stringify([m.liveSkills.get(v.liveSkillId)?._skillCategories,
      rows.map(({ _id, _liveSkillID, _level, ...effect }) => effect)]);
  }

  /**
   * Pairings that score alike (equivalent live skills and the same effect rows acting) share a class: the effect
   * rows of the snap's skills, without their ids. A condition group of member conditions (5000) alone is decided here
   * (as the replay does: any condition set whose conditions all hold) and becomes T or F, a row whose condition or
   * trigger group is F never acting; a group without member conditions stays by id, and one mixing them keeps the
   * pairing's own key. null as for snapSkillKey.
   */
  function snapSkillClass(m, v, s, key = snapSkillKey(m, v, s), live = replayLiveClass(m, v)) {
    if (!key) return null;
    // true/false: a member condition group that holds or not; "keep": no member condition; null: mixed.
    const decide = (g) => {
      if (!(g > 0)) return "keep";
      let member = false;
      let other = false;
      let any = false;
      for (const cs of m.conditionSets.get(g) || []) {
        let all = true;
        let items = 0;
        for (const cid of cs._conditionIds) {
          const c = m.skillConditions.get(cid);
          if (!c || c._conditionType === 0) continue;
          items++;
          if (c._conditionType !== 5000) {
            other = true;
            continue;
          }
          member = true;
          if (matchesAny(v, targetsOf(m, c._conditionTargetIDs)) !== c._isPositive) all = false;
        }
        if (items && all) any = true;
      }
      if (!member) return "keep";
      return other ? null : any;
    };
    const rows = [];
    for (const [id, level] of s.supportSkills || []) {
      for (const e of m.supportSkillEffects.get(id + ":" + level) || []) {
        if (!SNAP_SCORE_EFFECTS.has(e._skillEffectType)) continue;
        const { _id, _supportSkillID, _level, ...rest } = e;
        let acts = true;
        for (const f of ["_skillConditionGroup", "_skillTriggerConditionGroup", "_skillReleaseConditionGroup"]) {
          const d = decide(e[f]);
          if (d === null) return key;
          if (d === "keep") continue;
          if (!d && f !== "_skillReleaseConditionGroup") acts = false;
          // A satisfied member condition has the same effect as no condition.
          // A satisfied release condition, however, would end the skill.
          rest[f] = d && f === "_skillConditionGroup" ? 0 : d ? "T" : "F";
        }
        if (acts) rows.push(JSON.stringify(rest));
      }
    }
    const member = live && !key.startsWith("c") ? live : key.slice(0, key.indexOf("|"));
    return member + "|" + rows.sort().join(";");
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Skill coverage
  //
  // Every card's skills in every region are covered (test/coverage.test.js). A new card may bring a skill the model
  // leaves out; skillGaps finds it, so that the UI says so instead of scoring the card low without a word.

  // What leaderBonuses reads: effect types (accumulate), formation condition types (formationCondition) and cumulative
  // count types (cumulativeCount).
  const LEADER_EFFECTS = new Set([1000, 1001, 1002, 1003, 1500, 1501, 1502, 1503]);
  const LEADER_CONDITIONS = new Set([0, 3000, 3001, 4012]);
  const LEADER_CUMULATIVE = new Set([3000, 3001, 3002, 3003, 3004, 3005]);
  // Effect types that cannot change the score of an all-Perfect play (heal, guard, Great to Perfect).
  const NO_SCORE_EFFECTS = new Set([3001, 3003, 12006]);
  // Condition types the simulation holds false in every live (ournotes-deck conditions.rs).
  const NEVER_CONDITIONS = new Set([8000]);

  /**
   * The skills of master card `id` (`kind` "member" or "snap"), at every level, that the calculator leaves out, as
   * [{part, skillId, effectType, why}]: part "leader" (why "unknown": an effect, condition or cumulative type power
   * does not read), "live" (a live skill row of no music-data kind: "unmeasured"), "gekisou" (a Gekisou skill
   * music-data has not measured: "unmeasured"), "snap" (a snap skill row: "rough", a score-up the points search's
   * estimate (roughSnapRate: 15000 and score-up ramps) leaves out but the score objective measures; "never", a
   * condition the simulation holds false; "unknown", an effect type of no known kind) and "gekisouSupport" (a Gekisou
   * support skill music-data has not measured: "unmeasured"; a Just window row, effect 4004, of a form justWindowRows
   * does not read: "unknown"). `data` {skillWeights, battle}: the parts they cover are skipped without them.
   */
  function skillGaps(m, kind, id, data = {}) {
    const out = [];
    const seen = new Set();
    const add = (part, skillId, effectType, why) => {
      const k = [part, skillId, effectType, why].join(":");
      if (!seen.has(k)) {
        seen.add(k);
        out.push({ part, skillId, effectType, why });
      }
    };
    const rowsOf = (map, skillId) => {
      const rows = [];
      if (skillId) for (const [k, rs] of map) if (k.slice(0, k.indexOf(":")) === String(skillId)) rows.push(...rs);
      return rows;
    };
    const conditionTypes = (groups) => {
      const types = [];
      for (const g of groups) {
        for (const cs of g > 0 ? m.conditionSets.get(g) || [] : []) {
          for (const cid of cs._conditionIds) {
            const c = m.skillConditions.get(cid);
            if (c) types.push(c._conditionType);
          }
        }
      }
      return types;
    };
    const { skillWeights, battle } = data;
    if (kind === "member") {
      const c = m.memberCards.get(id);
      if (!c) return out;
      for (const e of rowsOf(m.leaderEffects, c._leaderSkillID)) {
        const cum = e._skillCumulativeConditionID > 0 ? m.cumulative.get(e._skillCumulativeConditionID) : null;
        if (
          !LEADER_EFFECTS.has(e._skillEffectType) ||
          conditionTypes([e._skillConditionGroup]).some((t) => !LEADER_CONDITIONS.has(t)) ||
          ((e._skillEffectType & ~3) === 1500 && (!cum || !LEADER_CUMULATIVE.has(cum._skillCumulativeConditionType)))
        ) add("leader", c._leaderSkillID, e._skillEffectType, "unknown");
      }
      if (skillWeights && skillWeights.kinds.length) {
        for (const e of rowsOf(m.liveSkillEffects, c._liveSkillID)) {
          if (!NO_SCORE_EFFECTS.has(e._skillEffectType) && !skillKindOf(skillWeights.kinds, e)) add("live", c._liveSkillID, e._skillEffectType, "unmeasured");
        }
      }
      if (c._gekisouSkillID && battle && battle.power) {
        const top = m.gekisouSkillMaxLevel.get(c._gekisouSkillID) || 1;
        if (!battle.shapes.has(c._gekisouSkillID + ":" + top)) add("gekisou", c._gekisouSkillID, null, "unmeasured");
      }
      return out;
    }
    const s = m.snaps.get(id);
    if (!s) return out;
    for (const skillId of [s._supportSkillId01, s._supportSkillId02]) {
      for (const e of rowsOf(m.supportSkillEffects, skillId)) {
        const t = e._skillEffectType;
        if (NO_SCORE_EFFECTS.has(t)) continue;
        if (!SNAP_SCORE_EFFECTS.has(t)) add("snap", skillId, t, "unknown");
        else if (conditionTypes([e._skillTriggerConditionGroup, e._skillConditionGroup]).some((x) => NEVER_CONDITIONS.has(x))) add("snap", skillId, t, "never");
        else if (t !== 15000 && !snapRampOf(m, e)) add("snap", skillId, t, "rough");
      }
    }
    if (battle && battle.power) {
      for (const skillId of [s._gekisouSupportSkillId01, s._gekisouSupportSkillId02]) {
        if (!skillId) continue;
        const top = m.gekisouSupportSkillMaxLevel.get(skillId) || 1;
        if (!battle.supportShapes.has(skillId + ":" + top)) add("gekisouSupport", skillId, null, "unmeasured");
        for (let lv = 1; lv <= top; lv++) if (justWindowRows(m, skillId, lv).unknown.length) add("gekisouSupport", skillId, 4004, "unknown");
      }
    }
    return out;
  }
  const createAccuracy = typeof module !== "undefined" && module.exports ? require("./core/accuracy.js") : root.createAccuracy;
  const { comboBreakFactors, playShares, accuracyFactor, shareQuantiles, quantilesOf, survive, windowKind, greatModel } = createAccuracy();

  function pickToSnaps(pick) {
    const snaps = [null, null, null, null, null];
    for (let p = pick; p; p = p.prev) snaps[p.i] = p.j;
    return snaps;
  }

  /** Binary heap; `before(x, y)` puts x nearer the top. */
  class Heap {
    constructor(before) {
      this.a = [];
      this.before = before;
    }
    get size() {
      return this.a.length;
    }
    top() {
      return this.a[0];
    }
    push(x) {
      const a = this.a;
      let i = a.length;
      a.push(x);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!this.before(x, a[p])) break;
        a[i] = a[p];
        i = p;
      }
      a[i] = x;
    }
    pop() {
      const a = this.a;
      const out = a[0];
      const last = a.pop();
      if (a.length) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= a.length) break;
          if (c + 1 < a.length && this.before(a[c + 1], a[c])) c++;
          if (!this.before(a[c], last)) break;
          a[i] = a[c];
          i = c;
        }
        a[i] = last;
      }
      return out;
    }
  }

  const searchBudget = typeof module !== "undefined" && module.exports ? require("./search/budget.js") : root.deckSearchBudget;
  const memberSets = typeof module !== "undefined" && module.exports ? require("./search/sets.js") : root.deckMemberSets;
  const { roomRanks, weightedPairs } = typeof module !== "undefined" && module.exports ? require("./search/room.js") : root.deckRoom;
  const scoreBounds = typeof module !== "undefined" && module.exports ? require("./search/score.js") : root.deckScore;

  /** Whether a leader skill's percentages depend on the member alone (no conditions, no cumulative counts). */
  function simpleLeader(m, v) {
    return (m.leaderEffects.get(v.leaderSkillId + ":" + v.leaderSkillLevel) || []).every(
      (e) => e._skillConditionGroup <= 0 && (e._skillEffectType & ~3) !== 1500,
    );
  }

  /** Leader percentage (BP per stat) `leader` gives `v` when simple. */
  function simpleLeaderPct(m, leader, v) {
    const acc = [0, 0, 0];
    for (const e of m.leaderEffects.get(leader.leaderSkillId + ":" + leader.leaderSkillLevel) || []) {
      const ts = targetsOf(m, e._skillTargetIDs);
      if (!ts || matchesAny(v, ts)) accumulate(e._skillEffectType, e._effectValue, acc);
    }
    return acc;
  }

  /** The seconds snap `s` extends member `v`'s live skill by (15000 rows whose member conditions `v` meets). */
  function snapExtension(m, v, s, scoreId) {
    let ext = 0;
    for (const [id, level] of (s && s.supportSkills) || []) {
      for (const e of m.supportSkillEffects.get(id + ":" + level) || []) {
        if (e._skillEffectType === 15000 && snapRowHolds(m, v, e, scoreId)) ext += e._effectValue / 1000;
      }
    }
    return ext;
  }

  /**
   * A snap skill row roughSnapRate estimates as a score-up ramp, as {n, max}, or null: a score-up (2001) started by the
   * paired member's live skill (trigger 4010), of its effect value per n Perfect or Just notes judged while it runs
   * (cumulative condition 1000), at most `max` times and at most its max effect value (snap 76's skill 74, 2026-10-28).
   */
  function snapRampOf(m, e) {
    if (e._skillEffectType !== 2001 || e._skillReleaseConditionGroup > 0 || e._effectLimitCount || e._effectExecuteLimitCount) return null;
    const sets = e._skillTriggerConditionGroup > 0 ? m.conditionSets.get(e._skillTriggerConditionGroup) || [] : [];
    const typeOf = (cid) => (m.skillConditions.get(cid) || {})._conditionType;
    if (!sets.length || !sets.every((cs) => cs._conditionIds.every((cid) => typeOf(cid) === 4010))) return null;
    for (const cs of e._skillConditionGroup > 0 ? m.conditionSets.get(e._skillConditionGroup) || [] : []) {
      if (!cs._conditionIds.every((cid) => typeOf(cid) === 5000)) return null;
    }
    const cum = m.cumulative.get(e._skillCumulativeConditionID);
    const n = cum && (cum._conditionValues || [])[0];
    const judgements = cum ? (cum._conditionTargetIDs || []).map((t) => (m.skillTargets.get(t) || {})._judgement) : [];
    if (!cum || cum._skillCumulativeConditionType !== 1000 || !(n > 0) || !judgements.includes(5) || !judgements.includes(6)) return null;
    return { n, max: cum._maxCumulativeCount || Infinity };
  }

  /** Snap `s`'s score-up ramp rows (snapRampOf) whose member conditions member `v` meets. */
  function snapRamps(m, v, s) {
    const out = [];
    for (const [id, level] of (s && s.supportSkills) || []) {
      for (const e of m.supportSkillEffects.get(id + ":" + level) || []) if (snapRampOf(m, e) && snapRowHolds(m, v, e)) out.push(e);
    }
    return out;
  }

  /**
   * A rough snap skill score per unit of power of a deck (member and snap views, slot by slot) on chart `scoreId`:
   * each snap's live skill extension (15000) over the live skill's own 5 s, times the member's live skill rate, plus its
   * score-up ramps (snapRampOf): the mean factor over a run at the chart's mean note rate, times the weight of a plain
   * score-up of that length (a kind of music-data). The extension is 8% below the replay's rates on the charts checked
   * (spread ±15%); the ramps are 0.79–1.19 of the replay on charts of 5 notes per second or more and up to 2.3 times
   * it on sparse easy charts (2026-10-29), where skill windows are denser than the chart. It picks which songs the
   * score objective measures, and it is what snap skills add in the points search, which has no measured rates.
   */
  function roughSnapRate(m, members, snaps, scoreId, skillWeights) {
    let r = 0;
    const w = skillWeights && skillWeights.byScore.get(scoreId);
    const rate = skillWeights && skillWeights.noteRate && skillWeights.noteRate.get(scoreId);
    members.forEach((v, i) => {
      const ext = snapExtension(m, v, snaps[i], scoreId);
      if (ext) r += (liveSkillRate(m, [v], scoreId, skillWeights) * ext) / 5;
      if (!w || !rate || !v.liveSkillId) return;
      for (const e of snapRamps(m, v, snaps[i])) {
        const k = skillWeights.kinds.find((k) =>
          k.effectType === 2000 && k.activationTimeSecond === e._activationTimeSecond && !(k.skillTargetIds || []).length && !k.skillConditionGroup &&
          !k.skillReleaseConditionGroup && !k.effectLimitCount && !k.effectExecuteLimitCount && !k.effectExecuteLimitResetConditionGroup);
        if (!k) continue;
        // The j-th note of the run scores at floor(j / n) steps (the notes judged before it).
        const { n, max } = snapRampOf(m, e);
        const notes = rate * e._activationTimeSecond;
        const step = (j) => Math.min(e._effectValue * Math.min(Math.floor(j / n), max), e._maxEffectValue > 0 ? e._maxEffectValue : Infinity) / 10000;
        let sum = 0;
        for (let j = 0; j < Math.floor(notes); j++) sum += step(j);
        sum += (notes - Math.floor(notes)) * step(Math.floor(notes));
        r += (sum / notes) * w[k.id];
      }
    });
    return r;
  }

  /**
   * The live a search plays (input as for search): the multiplayer room (normal lives only); with Gekisou, its rates
   * at the assumed rank and Just rate (battleRates); the live skill weights; `skillRateOf(v, scoreId)`, a member's live
   * (and Gekisou) skill score per unit of power; and the playable charts (a challenge live's songs, else musicIds).
   */
  function liveSetup(input) {
    const m = input.master;
    const mode = input.mode || "normal";
    const event = input.event;
    const multi = mode === "normal" && input.multi && input.multi.players >= 1 ? input.multi : null;
    // A multiplayer live scores with Gekisou (battleRates): the chart rates, live skill weights and Gekisou skills at
    // the rank assumed in every range (at most the room size; multi.auto: the mean over the room's ranks) and the Just rate.
    const battle = multi && input.battle && input.battle.power ? input.battle : null;
    const bt = battle ? battleRates(battle, gekisouRanks(multi), multi.justRate) : null;
    const sw = bt
      ? { kinds: battle.kinds, byScore: bt.weights, noteRate: input.skillWeights && input.skillWeights.noteRate }
      : input.skillWeights && input.skillWeights.kinds.length ? input.skillWeights : null;
    const terms = new Map();
    const skillRateOf = (v, scoreId) => {
      if (!terms.has(v)) terms.set(v, sw ? liveSkillTerms(m, v, sw.kinds) : []);
      const w = sw && sw.byScore.get(scoreId);
      let r = 0;
      if (w) for (const [q, f] of terms.get(v)) r += f * w[q];
      if (bt) r += gekisouSkillRate(m, battle, bt, v, scoreId, input.gekisouLevels);
      return r;
    };
    const special = eventSpecialSongs(m, event, mode);
    const musicIds = special
      ? special.map((r) => r.musicId).filter((id) => !input.musicIds || input.musicIds.includes(id))
      : input.musicIds || null;
    const chartList = charts(m, bt ? bt.perPower : input.perPowerByScore, {
      maxLevel: input.maxLevel,
      difficulties: input.difficulties,
      musicIds,
      now: input.now,
      lengthByScore: input.lengthByScore,
    });
    return { multi, battle, bt, sw, skillRateOf, chartList };
  }

  /**
   * What a score-objective search plays, for Simulate.snapSkillRates to measure first: per song, the charts whose
   * score per unit of power with the roster's five best skills is within `margin` of the song's best chart (a lower
   * difficulty seldom scores more). Arena and challenge rewards consider every allowed chart, since lower difficulties
   * can score more after mission overrides or clear the same rank in less time. The scope also includes
   * one owned member and snap of every class of pairings (snapSkillClass), with the
   * keys (snapSkillKey) of the class. Returns {scoreIds, pairs: [{key, keys, memberKey (bare replay class), member,
   * snap}]} (member and snap as owned).
   */
  function scoreScope(input, margin = 0.05) {
    const m = input.master;
    const { skillRateOf, chartList } = liveSetup(input);
    const members = input.members.map((o) => [o, memberView(m, o, input.player || {})]).filter((x) => x[1]);
    const snaps = input.snaps.map((o) => [o, snapView(m, o)]).filter((x) => x[1]);
    const top = (c) => {
      const r = members.map(([, v]) => skillRateOf(v, c.scoreId)).sort((a, b) => b - a);
      return c.perPower + r.slice(0, 5).reduce((a, b) => a + b, 0);
    };
    const scoreIds = [];
    if (input.arena || ((input.mode === "challenge" || input.mode === "try") && input.objective !== "score")) {
      for (const c of chartList) scoreIds.push(c.scoreId);
    } else {
      const bySong = new Map();
      for (const c of chartList) {
        if (!bySong.has(c.musicId)) bySong.set(c.musicId, []);
        bySong.get(c.musicId).push([c, top(c)]);
      }
      for (const list of bySong.values()) {
        const best = Math.max(...list.map((x) => x[1]));
        for (const [c, r] of list) if (r >= (1 - margin) * best) scoreIds.push(c.scoreId);
      }
    }
    const pairs = new Map(); // class -> pair
    const bare = new Map(); // equivalent live effects -> first member key, kept short for helper messages
    for (const [mo, v] of members) {
      const live = replayLiveClass(m, v);
      for (const [so, s] of snaps) {
        const key = snapSkillKey(m, v, s);
        if (!key) continue;
        const cls = snapSkillClass(m, v, s, key, live);
        if (!pairs.has(cls)) {
          let memberKey = key.slice(0, key.indexOf("|"));
          if (live && !key.startsWith("c")) {
            if (!bare.has(live)) bare.set(live, memberKey);
            memberKey = bare.get(live);
          }
          pairs.set(cls, { key, keys: [], memberKey, member: mo, snap: so });
        }
        const p = pairs.get(cls);
        if (!p.keys.includes(key)) p.keys.push(key);
      }
    }
    return { scoreIds, pairs: [...pairs.values()] };
  }

  /**
   * What Simulate.comboBoosts measures before a multiplayer search (input as for search): the owned members' COMBO
   * count-up skills (comboCountOf keys), and every allowed chart with a COMBO range, with the support skill and idle
   * Gekisou skill to measure them with. null when there is nothing to measure.
   */
  function comboScope(input) {
    const m = input.master;
    const { bt, battle, chartList } = liveSetup(input);
    if (!bt || !battle.supportShapes || !battle.supportShapes.size) return null;
    const keys = new Set();
    for (const o of input.members) {
      const v = memberView(m, o, input.player || {});
      if (v && v.comboCount) keys.add(v.comboCount);
    }
    const support = [...m.gekisouSupportSkills.keys()].find((id) => gekisouSupportKind(m, id) === "combo");
    // A Gekisou skill that adds no score: a JUST count-up (mission points only).
    const idle = m.t.MasterGekisouSkill.find((g) => {
      const rows = m.gekisouSkillEffects.get(g._id + ":1") || [];
      return rows.length > 0 && rows.every((e) => e._skillEffectType === 13000);
    });
    if (!keys.size || !support || !idle) return null;
    const scoreIds = [];
    for (const c of chartList) {
      const b = battle.byScore.get(c.scoreId);
      if (!b || !(b.missions || []).includes(1)) continue;
      scoreIds.push(c.scoreId);
    }
    if (!scoreIds.length) return null;
    return {
      keys: [...keys].sort(),
      scoreIds,
      byMusic: new Map(), // Keep the transport shape; timelines must never be borrowed from another difficulty.
      support,
      idle: idle._id,
    };
  }

  /**
   * What Simulate.comboRankChart measures before a public-room search (multi.auto; input as for search) to rank its
   * COMBO ranges by mission pt: every allowed chart with a COMBO range, the owned members' COMBO count-up skills
   * (comboCountOf keys), and `pool`, every card an opponent may play ([{id, character, key}] at its top Gekisou level:
   * every member card of the master, an arena league's band only), with comboScope's support and idle skills that
   * Simulate.comboContext takes. null when there is nothing to rank.
   */
  function comboRankScope(input) {
    const m = input.master;
    const { multi, bt, battle, chartList } = liveSetup(input);
    if (!bt || !multi || !multi.auto) return null;
    const scoreIds = chartList.filter((c) => {
      const b = battle.byScore.get(c.scoreId);
      return b && (b.missions || []).includes(1);
    }).map((c) => c.scoreId);
    if (!scoreIds.length) return null;
    const support = [...m.gekisouSupportSkills.keys()].find((id) => gekisouSupportKind(m, id) === "combo");
    const idle = m.t.MasterGekisouSkill.find((g) => {
      const rows = m.gekisouSkillEffects.get(g._id + ":1") || [];
      return rows.length > 0 && rows.every((e) => e._skillEffectType === 13000);
    });
    if (!support || !idle) return null;
    const band = input.arena ? input.arena.bandId : 0;
    const pool = [];
    for (const c of m.memberCards.values()) {
      const ch = m.characters.get(c._characterID);
      if (band && (!ch || ch._bandID !== band)) continue;
      const id = c._gekisouSkillID;
      const key = id ? comboCountOf(m, id, m.gekisouSkillMaxLevel.get(id) || 1) : null;
      if (key) pool.push({ id: c._id, character: c._characterID, key });
    }
    const keys = new Set();
    for (const o of input.members) {
      const v = memberView(m, o, input.player || {});
      if (v && v.comboCount) keys.add(v.comboCount);
    }
    return { scoreIds, pool, keys: [...keys].sort(), support, idle: idle._id, players: Math.min(5, Math.max(1, multi.players || 1)) };
  }

  /**
   * Finds the best decks for one event mode, or with objective "score" the decks of the highest expected score: no
   * event points, items or CP (boosts, cpValue and perMinute are ignored); a challenge live keeps the event's parameter
   * bonus and plays its challenge songs; a normal live needs no `event` (null); a multiplayer live scores with Gekisou
   * (a random song: the mean over the songs, randomScoreSearch). The score is the expected one over performance orders.
   * input: {master, event, mode: "normal"|"challenge", members: [owned], snaps: [owned], player, perPowerByScore,
   *         skillWeights (skillWeightsFromMusicData: adds the members' expected live skill score),
   *         snapSkill ({byScore: scoreId -> Map(snapSkillKey -> score per unit of power)}, Simulate.snapSkillRates: the
   *         score objective adds the snap skills and plays only the charts measured; points and items take them in place
   *         of roughSnapRate's estimate, also playing only the charts measured), maxLevel, difficulties, accuracy ({perfectRate, breaks}: see playShares; null plays all Perfect; with
   *         combo breaks the score varies, and decks are ranked by their expected payoff over the ranks they may reach),
   *         boosts, objective: "points"|"items"|"score", topK, musicIds, fixed: {memberIds, excludeMemberIds},
   *         cpValue: event points one challenge point is worth (normal lives; 0 ignores the CP they earn),
   *         compareSongs: also return `songs`, the best deck of every song, lengthByScore: scoreId -> seconds,
   *         songTopK: also return up to this many `songCandidates` per song (same full-roster pruning scope),
   *         songsOnly: with compareSongs, skip the separate overall ranking for a chosen song search,
   *         chartCandidateMargin: attach nearby `chartCandidates` to random perSong and songCandidates for replay,
   *         multi: {players, othersScore, gekisouRank, justRate, pickSong} for a multiplayer (激奏) normal live: the rank is the
   *         room's, reached when the player's score plus othersScore (the other players' total) meets the battle
   *         threshold; with `battle` (battleFromMusicData) the player's score is the Gekisou score at gekisouRank in
   *         every range (default 1, at most players) and justRate (default 1), members' Gekisou skills included
   *         (gekisouLevels: level factors, see gekisouSkillRate; comboBoost: {byScore, byMusic} -> Simulate.comboBoosts
   *         entries, the COMBO count-up shares, see comboCountBoost); the song is drawn at random (public rooms: decks by
   *         the mean over the songs, musicIds narrowing them, see randomSongSearch and randomScoreSearch) unless pickSong
   *         (a private room choosing its song),
   *         perMinute: {overhead} to choose the chart and rank paying the most per minute (song length + overhead
   *         seconds) instead of per live; a deck's `score` is then per minute and `minutes` is one live's duration}
   */
  const createProtectedSearch = typeof module !== "undefined" && module.exports ? require("./search/protection.js") : root.createProtectedSearch;
  const search = createProtectedSearch({ solve: searchLineups, searchRoster, snapRowHolds });

  // Bonus maps are keyed by card view identity. Results from searches with different
  // break limits must all be usable with the single context returned to the caller.
  function rosterViews(input, mode) {
    const m = input.master;
    const player = input.player || {};
    const exclude = new Set((input.excludeMemberIds || []).map(Number));
    const members = input.members.filter((o) => !exclude.has(Number(o.id))).map((o) => memberView(m, o, player)).filter(Boolean);
    // One copy per snap ID, including across break-protection branches.
    const byId = new Map();
    for (const o of input.snaps) {
      const s = snapView(m, o);
      if (s && !byId.has(s.id)) byId.set(s.id, s);
    }
    const snaps = [...byId.values()];
    const ctx = makeContext(m, player, input.event?._id, members, snaps, mode);
    return { members, snaps, ctx };
  }

  function searchRoster(input) {
    const { members, snaps, ctx } = rosterViews(input, input.mode || "normal");
    // Keep the challenge parameter bonus but ignore reward bonuses in score mode.
    if (input.objective === "score") for (const b of [...ctx.memberBonus.values(), ...ctx.snapBonus.values()]) b.point = b.item = 0;
    return { members, snaps, ctx };
  }

  function searchLineups(input, { members, snaps, ctx }, protection = null) {
    const t0 = Date.now();
    const m = input.master;
    const event = input.event;
    const mode = input.mode || "normal";
    const scoreMode = input.objective === "score";
    const topK = input.topK || 5;
    const songTopK = input.songTopK || 1;
    const searchK = input.compareSongs ? Math.max(topK, songTopK) : topK;
    const accuracy = input.accuracy || null;
    // A room whose others are unknown (multi.auto): the payoff is the expected one over opponentLevels.
    const oppLevels = !scoreMode && mode === "normal" && input.multi && input.multi.players >= 1 && input.multi.auto ? opponentLevels(input.multi) : null;
    // The expected score is linear in the play share, so the score mode needs only its mean.
    const stochastic = !scoreMode && (!!(accuracy && accuracy.breaks > 0) || !!oppLevels);
    const unprotectedShare = new Map();
    const sharesOf = new Map(); // scoreId -> {mean, max, q}
    const shares = (c) => {
      let v = sharesOf.get(c.scoreId);
      if (!v) {
        const out = playShares(m, c.scoreId, accuracy, protection?.limit);
        v = {
          mean: out.reduce((a, [x, w]) => a + x * w, 0),
          max: Math.max(...out.map(([x]) => x)),
          q: stochastic ? quantilesOf(out) : null,
        };
        // One play share (no combo breaks): every quantile is the same.
        v.det = !!v.q && v.q[0] === v.q[v.q.length - 1];
        sharesOf.set(c.scoreId, v);
      }
      return v;
    };
    const restrict = protection?.restrict(snaps);
    const snapSlotCache = new WeakMap();
    const pay = scoreMode ? { points: new Map(), items: new Map(), cp: new Map() } : payoff(m, event, mode);
    const rate = scoreMode ? 1 : boostRate(m, mode, input.boosts || 0);
    const W = input.objective === "items" ? { point: 1, item: 1e6 } : { point: 1e6, item: 1 };
    const cpValue = mode === "normal" && eventHasChallenge(event) ? input.cpValue || 0 : 0;
    const cpOf = (rank) => (pay.cp.get(rank) || 0) * rate;
    const { multi, battle, bt, sw, skillRateOf: liveRateOf, chartList: playable } = liveSetup(input);
    // Own score each rank needs on a chart: solo thresholds, or in a room what the others' scores leave (E counts as D).
    const ownThresholds = (c, others = multi ? multi.othersScore || 0 : 0) =>
      multi
        ? c.battle.map(([r, base]) => [Math.max(r, 2), Math.max(0, battleRequiredScore(base, multi.players) - others)])
        : c.thresholds;
    const scoreOf = (points, items, rank) => (points + cpOf(rank) * cpValue) * W.point + items * W.item;
    // A public room draws its song at random: no song to choose, per minute or otherwise. Decks are ranked by the mean
    // over the songs (randomSongSearch; the score objective: randomScoreSearch), musicIds narrowing them (the songs of
    // one Gekisou range type, for a deck saved for them).
    const randomSong = !!(multi && !multi.pickSong);
    const perMinute = input.perMinute && !randomSong && !scoreMode ? { overhead: Math.max(0, input.perMinute.overhead || 0) } : null;
    const minutesOf = (c) => ((c.lengthSec || 0) + (perMinute ? perMinute.overhead : 0)) / 60;
    // Snap skill rates (score objective; Simulate.snapSkillRates): {byScore: scoreId -> Map(snapSkillKey -> score per
    // unit of power)}. Only the measured charts are played.
    const snapSkill = scoreMode && input.snapSkill ? input.snapSkill : null;
    // Snaps' Gekisou support skills (a live with Gekisou): music-data's measured gain of each pairing on each chart
    // (gekisouSupportTerms). Points' snap skills are roughSnapRate's estimate (`roughSnaps`, off with
    // input.roughSnapSkills false), or with input.snapSkill the measured rates in its place (`measuredPts`: the worker
    // measures a challenge live's charts, where the estimate ran 1.37× the replay on 怪物 EXPERT and showed an S deck as
    // SS, 2026-11-07). With any of them, a snap adds score depending on its member and the chart (`pairX`; `pairPts` in
    // points).
    const gkSup = !!(bt && battle.supportShapes && battle.supportShapes.size);
    const measuredPts = !scoreMode && input.snapSkill ? input.snapSkill : null;
    const roughSnaps = !scoreMode && (!!measuredPts || (!!sw && input.roughSnapSkills !== false));
    const pairPts = !scoreMode && (gkSup || roughSnaps);
    // The score objective plays one chart per group with pair rates; without measured snap skill rates, the charts
    // scoreScope would measure (a random song: one chart per song).
    const scope = scoreMode && gkSup && !snapSkill
      ? new Set(scoreScope(input, input.chartCandidateMargin ?? (randomSong ? 0 : undefined)).scoreIds) : null;
    const measured = snapSkill || measuredPts;
    const chartList = measured ? playable.filter((c) => measured.byScore.has(c.scoreId)) : scope ? playable.filter((c) => scope.has(c.scoreId)) : playable;
    if (chartList.length === 0) return { error: "no-charts", results: [] };

    const great = greatModel(m, accuracy, sw, input.skillWeights?.windows, chartList, scoreMode || roughSnaps ? snaps : [], {
      termsOf: liveSkillTerms, holds: snapRowHolds, battle, bt, members, segmentMean,
      // Charge lost ramp steps (and restore them on conversion) only when
      // the corresponding all-Perfect snap skill is included in this search.
      rampOf: snapSkill || roughSnaps ? snapRampOf : null,
      // The current extension snaps also heal or convert Greats, neither of
      // which changes the measured AP gain. Only the live skill is extended.
      extensionOf: snapSkill || roughSnaps ? (v, s) => {
        const seconds = snapExtension(m, v, s);
        if (!seconds) return null;
        const key = snapSkillKey(m, v, s);
        return { secondsAt: (sid) => snapExtension(m, v, s, sid), key, measured: measured && ((sid) => measured.byScore.get(sid)?.get(key)) };
      } : null,
      increment: (v, sid) => memberGekisouInc(m, battle, bt, v, sid, input.gekisouLevels),
    });
    const pairLoss = great?.pairLoss;
    const conversions = great?.combo;
    const slack = (x) => x - Math.abs(x) * 1e-9;
    const fewerGreats = (order, pick, ci, prof) => {
      if (!great || !prof || !jw.isJust[ci]) return 0;
      const b = jw.btOf(prof);
      let x = 0;
      for (let p = pick; p; p = p.prev) x += great.fewer(order[p.i], p.j, b)?.[ci] || 0;
      return x;
    };
    const correctPairs = (order, pick, idx, out, prof) => {
      if (great && prof) {
        const b = jw.btOf(prof), rows = [];
        for (let p = pick; p; p = p.prev) {
          const row = great.fewer(order[p.i], p.j, b);
          if (row) rows.push(row);
        }
        if (rows.length) for (let k = 0; k < idx.length; k++) {
          let x = 0;
          for (const row of rows) x += row[idx[k]];
          out[k] -= x;
        }
      }
      if (!conversions) return;
      const js = pickToSnaps(pick);
      if (!js.some((j) => conversions.special.includes(j))) return;
      for (let k = 0; k < idx.length; k++) out[k] += conversions.adjustment(order, js, idx[k]);
    };
    const pairX = !!snapSkill || gkSup || roughSnaps || !!great?.hasPairs || !!pairLoss;

    // Charts grouped by the song features that change deck power; with pair rates in the score objective, which
    // depend on the chart, one chart per group.
    const specialByMusic = new Map((eventSpecialSongs(m, event, mode) || []).map((r) => [r.musicId, r.musicType]));
    const groups = new Map();
    for (const c of chartList) {
      const mv = musicView(m, c.musicId, input.arena && input.arena.musicType);
      const overrideType = specialByMusic.get(c.musicId);
      if (overrideType) mv.musicType = overrideType;
      const musicKey = mv.musicType + "|" + mv.tags.join(",");
      const key = musicKey + (scoreMode && pairX ? "|" + c.scoreId : "");
      if (!groups.has(key)) groups.set(key, { music: mv, musicKey, charts: [] });
      groups.get(key).charts.push(c);
    }

    // Live skill (and Gekisou skill) score per unit of power of a member on a chart, and with pair rates the snaps'
    // rates paired with it (per snap, aligned with `snaps`): snap skills and Gekisou support skills.
    const chartIdx = new Map(chartList.map((c, i) => [c, i]));
    const skillRateOf = (v, c) => liveRateOf(v, c.scoreId) - (great ? great.loss(v, chartIdx.get(c)) : 0);
    // Range ranks by mission pt (input.comboRank: per chart comboRankChart's {tl, ranges: [{i, lo, hi}]}; a public room's
    // unknown others, multi.auto; the score objective). A COMBO range ranks the room by mission pt, the player's Gekisou
    // combo there (comboRangeCounts), which only the members' COMBO count-up skills raise; the others' pt is taken
    // uniform between no such skill (lo) and the strongest deck of every card (hi), each other player independently. A
    // member set's expected bonus percent of each COMBO range (expectedPercent) then replaces the mean over the room's
    // ranks the rates were built at (bt). Every rate is linear in a range's percent, so the deck's score moves by
    // (pi - pibar) / 100 of its range score, the range's share of the chart's no-skill play and of the members' skills (a
    // Gekisou skill's measured range parts, a live skill's as the chart's notes'; the pairs' as the members'): per chart
    // a factor K on the deck's score (`at(vs, ci)`), at most `cap[ci]` (every COMBO range at rank 1). Decks carry
    // `comboRank` (per COMBO range its pt, the chance of each rank and the percent) and `comboRankScore`.
    const mrank = (() => {
      const cr = scoreMode && (randomSong || pairX) && bt && multi.auto && input.comboRank && input.comboRank.byScore ? input.comboRank : null;
      if (!cr) return null;
      const n = Math.min(5, Math.max(1, multi.players || 1));
      const ranks = gekisouRanks(multi);
      const P = battle.power;
      const j = bt.justRate;
      const charts = chartList.map((c) => {
        const e = cr.byScore.get(c.scoreId);
        const b = battle.byScore.get(c.scoreId);
        if (!e || !b || !e.ranges.length) return null;
        const pbar = b.percents.map((row) => ranks.reduce((a, x) => a + row[x - 1], 0) / ranks.length);
        // The no-skill range scores per unit of power, without the bonus.
        const r0 = [0, 0, 0];
        for (const sd of b.seeds) sd.ranges.forEach(([x, xP], i) => (r0[i] += (xP + j * (x - xP)) / P / b.seeds.length));
        return { e, pbar, r0, rows: b.percents };
      });
      if (!charts.some(Boolean)) return null;
      const aliases = comboAliases(members, charts.map((x) => x && x.e.tl));
      const keysOf = (vs) => vs.map((v) => aliases.get(v.comboCount)).filter(Boolean).sort();
      // Per COMBO count-up key list: per chart its COMBO ranges' combo and the change of their expected percents.
      const byKeys = new Map();
      const countsOf = (vs) => {
        const keys = keysOf(vs);
        const key = keys.join(",");
        if (!byKeys.has(key)) {
          byKeys.set(key, charts.map((x) => {
            if (!x) return null;
            const cnt = comboRangeCounts(x.e.tl, keys);
            return x.e.ranges.map((r, t) => {
              const q = aboveChance(cnt[t], r.lo, r.hi);
              return { i: r.i, count: cnt[t], q, d: expectedPercent(x.rows[r.i], n, q) - x.pbar[r.i] };
            });
          }));
        }
        return byKeys.get(key);
      };
      // A member's range parts on each chart (index 4 ci + range) without the bonus, and its whole skill (4 ci + 3).
      const parts = new Map();
      const partsOf = (v) => {
        if (!parts.has(v)) {
          const a = new Float64Array(chartList.length * 4);
          charts.forEach((x, k) => {
            if (!x) return;
            const c = chartList[k];
            const all = liveRateOf(v, c.scoreId);
            const gk = gekisouSkillRate(m, battle, bt, v, c.scoreId, input.gekisouLevels);
            for (let i = 0; i < 3; i++) a[k * 4 + i] = c.perPower > 0 ? ((all - gk) * x.r0[i]) / c.perPower : 0;
            if (gk > 0) {
              // gekisouSkillRate's increment: a lower level's own, or the top level's times its factor.
              const { g, factor } = memberGekisouInc(m, battle, bt, v, c.scoreId, input.gekisouLevels);
              for (let i = 0; i < 3; i++) a[k * 4 + i] += (factor * g.ranges[i]) / (1 + x.pbar[i] / 100);
            }
            a[k * 4 + 3] = all;
          });
          parts.set(v, a);
        }
        return parts.get(v);
      };
      const factor = (counts, ps, k) => {
        const x = charts[k];
        if (!x) return 1;
        const cs = counts[k];
        let num = 0;
        let den = chartList[k].perPower;
        for (const a of ps) den += a[k * 4 + 3];
        for (const { i, d } of cs) {
          if (!d) continue;
          let r = x.r0[i];
          for (const a of ps) r += a[k * 4 + i];
          num += (d / 100) * r;
        }
        return den > 0 ? Math.max(0, 1 + num / den) : 1;
      };
      const at = (vs, k) => charts[k] ? factor(countsOf(vs), vs.map(partsOf), k) : 1;
      const all = (vs, indices) => {
        const counts = countsOf(vs);
        const ps = vs.map(partsOf);
        const out = new Float64Array(indices.length);
        for (let i = 0; i < indices.length; i++) out[i] = factor(counts, ps, indices[i]);
        return out;
      };
      // K's bound on each chart: the ranges' raw scores times (1 + pibar / 100) add up to at most the deck's score, so
      // K - 1 is at most the largest (pi - pibar) / (100 + pibar) of a COMBO range, pi at the most combo any five owned
      // members of different characters reach there (combos only grow with more count-up rows; every feasible multiset
      // of the owned keys, at most 462).
      const owned = new Map(); // key -> Set of characters
      for (const v of members) {
        if (!v.comboCount) continue;
        const key = aliases.get(v.comboCount);
        if (!owned.has(key)) owned.set(key, new Set());
        owned.get(key).add(v.characterId);
      }
      const ks = [...owned.keys()].sort();
      const feasible = (pick) => {
        const used = new Set();
        const go = (t) => {
          if (t === pick.length) return true;
          for (const ch of owned.get(pick[t])) {
            if (used.has(ch)) continue;
            used.add(ch);
            if (go(t + 1)) return true;
            used.delete(ch);
          }
          return false;
        };
        return go(0);
      };
      const best = charts.map((x) => (x ? x.e.ranges.map(() => -Infinity) : null));
      const visitPick = (pick) => {
        countsOf(pick.map((k) => ({ comboCount: k }))).forEach((cs, k) => {
          if (cs) cs.forEach((r, t) => (best[k][t] = Math.max(best[k][t], r.count)));
        });
      };
      const multisets = (from, pick) => {
        if (pick.length && !feasible(pick)) return;
        if (pick.length < 5) for (let a = from; a < ks.length; a++) multisets(a, pick.concat([ks[a]]));
        visitPick(pick);
      };
      multisets(0, []);
      const cap = Float64Array.from(charts, (x, k) => {
        if (!x) return 1;
        let c = 1;
        x.e.ranges.forEach((r, t) => {
          const q = aboveChance(best[k][t], r.lo, r.hi);
          c = Math.max(c, 1 + Math.max(0, expectedPercent(x.rows[r.i], n, q) - x.pbar[r.i]) / (100 + x.pbar[r.i]));
        });
        return c;
      });
      // A deck's COMBO ranges on chart k.
      const describe = (vs, k) => {
        const x = charts[k];
        if (!x) return null;
        return countsOf(vs)[k].map(({ i, count, q }) => ({
          range: i, pt: count + MISSION_PT_OFFSET, lo: x.e.ranges.find((r) => r.i === i).lo + MISSION_PT_OFFSET,
          hi: x.e.ranges.find((r) => r.i === i).hi + MISSION_PT_OFFSET, above: q, chances: Array.from(rankChances(n, q)),
          percent: expectedPercent(x.rows[i], n, q), meanPercent: x.pbar[i],
        }));
      };
      // A score-objective deck (deckOf) on chart c with members `order`: its score times K.
      const apply = (deck, order, c) => {
        const k = chartIdx.get(c);
        if (!charts[k]) return;
        const K = at(order, k);
        deck.comboRank = describe(order, k);
        deck.comboRankFactor = K;
        // What the simulation takes (Simulate.gekisouPlay's `rank`).
        deck.rankModel = { players: n, ranges: charts[k].e.ranges.map(({ i, lo, hi }) => ({ i, lo, hi })) };
        deck.comboRankScore = Math.floor(deck.estScore * (K - 1));
        deck.estScore = Math.floor(deck.estScore * K);
        deck.score *= K;
      };
      let index;
      const lookup = () => {
        if (index === undefined) index = scoreBounds.rankIndex(allCand, setV, ks, aliases, byKeys);
        return index;
      };
      const indexed = (ci) => scoreBounds.rankFactor(allCand, setV, lookup(), charts[ci], ci, chartList[ci].perPower, partsOf);
      // With COMBO counts fixed, K before clamping is a ratio of two sums. Each slot takes
      // one fifth of the chart base. Its ratio equals K for five copies of that slot with
      // the same counts, so the largest of these ratios bounds their weighted average.
      const slotsOf = () => allCand.map((v) => Array(5).fill(partsOf(v)));
      const positive = (slots, i) => slots.every(([p]) => chartList[i].perPower + 5 * p[4 * i + 3] > 0);
      const slotCap = (slots, counts, i) => {
        let high = 0;
        for (const slot of slots) high = Math.max(high, factor(counts, slot, i));
        return high;
      };
      // A mixed chart rarely earns the maximum COMBO bonus on its whole
      // score. Check every feasible lineup once, before scanning its bins.
      const chartCap = (i) => {
        if (!charts[i]) return 1;
        const slots = slotsOf();
        if (!positive(slots, i)) return cap[i];
        let high = 1;
        for (const counts of byKeys.values()) high = Math.max(high, slotCap(slots, counts, i));
        return Math.min(cap[i], high * (1 + 1e-9));
      };
      const roomCaps = (indices) => {
        const read = lookup();
        if (!read) return null;
        const slots = slotsOf();
        if (indices.some((i) => charts[i] && !positive(slots, i))) return null;
        const cache = new Map();
        return (s) => {
          const counts = read(s);
          if (!cache.has(counts)) cache.set(counts, Float64Array.from(indices, (i) => charts[i] ? slotCap(slots, counts, i) : 1));
          return cache.get(counts);
        };
      };
      return { at, all, cap, apply, indexed, roomCaps, chartCap };
    })();
    // Just windows (justWindowsOf): a snap of effect 4004 beside a member with a Gekisou skill raises the deck's Just rate
    // in the JUST ranges, so a deck plays everything Gekisou at its Just profile (justProfile, battleRates with it): the
    // chart's rate and its members' skills (`jw.delta`, added to the deck's pair rate) and its pairs (supOf at the
    // profile). The snap DP carries the profile in its states (snapStates' `jd`). Bounds play every deck at the strongest
    // profile five snaps make (`jw.top(5)`), where gains only rise, and also without windows, as JUST時機支援's gains fall.
    function justWindows(active) {
      // At Just rate 0 or 1 (or none: battleRates takes 1) a window changes nothing (widenedJustRate).
      if (!bt || !(multi.justRate > 0 && multi.justRate < 1)) return { on: false };
      const isWin = snaps.map((s) => (s.gekisouSupportSkills || []).some(([id, lv]) => justWindowRows(m, id, lv).rows.length > 0));
      const justIdx = [];
      for (const c of active) if (battle.byScore.get(c.scoreId)?.missions.includes(3)) justIdx.push(chartIdx.get(c));
      if (!isWin.some(Boolean) || !justIdx.length) return { on: false };
      const isJust = new Uint8Array(chartList.length);
      for (const i of justIdx) isJust[i] = 1;
      // A profile changes only the charts with a JUST range: battleRates at it covers those.
      const only = new Set(justIdx.map((i) => chartList[i].scoreId));
      const bts = new Map(); // profile key -> battleRates
      const btOf = (prof) => {
        if (!prof) return bt;
        if (!bts.has(prof.key)) bts.set(prof.key, battleRates(battle, gekisouRanks(multi), multi.justRate, prof, only,
          !scoreMode ? bt : null));
        return bts.get(prof.key);
      };
      // One object per profile key, so that caches can key on it.
      const profs = new Map();
      const canon = (p) => {
        if (!p) return null;
        if (!profs.has(p.key)) profs.set(p.key, p);
        return profs.get(p.key);
      };
      const added = new Map(); // "profile key+windows key" -> profile
      const addedBy = new Map(); // profile (or null) -> windows -> profile
      const add = (prof, w) => {
        let byW = addedBy.get(prof);
        if (!byW) addedBy.set(prof, (byW = new Map()));
        let p = byW.get(w);
        if (p === undefined) {
          const k = (prof ? prof.key : "") + "+" + w.key;
          if (!added.has(k)) added.set(k, canon(justProfile([...(prof ? prof.wins : []), ...w.list])));
          byW.set(w, (p = added.get(k)));
        }
        return p;
      };
      // The windows snap j gives beside member v ({key, list: [[sec, f]]}), or null.
      const winCache = new Map();
      const wins = (v, j) => {
        if (!isWin[j]) return null;
        if (!winCache.has(v)) winCache.set(v, new Array(snaps.length));
        const row = winCache.get(v);
        if (row[j] === undefined) {
          const list = justWindowsOf(m, v, snaps[j]).map((w) => [w.sec, w.f]);
          row[j] = list.length ? { key: list.map(([sec, f]) => sec + ":" + f).join(","), list } : null;
        }
        return row[j];
      };
      // Member v's live and Gekisou skill rates per chart of chartList at profile prof (none: liveSetup's).
      const terms = new Map();
      const skills = new Map(); // profile key -> member view -> rates
      const skillAt = (prof, v) => {
        const key = prof ? prof.key : "";
        if (!skills.has(key)) skills.set(key, new Map());
        const byV = skills.get(key);
        if (!byV.has(v)) {
          if (!terms.has(v)) terms.set(v, liveSkillTerms(m, v, battle.kinds));
          const rate = (b, c) => {
            const w = b.weights.get(c.scoreId);
            let r = 0;
            if (w) for (const [q, f] of terms.get(v)) r += f * w[q];
            return r + gekisouSkillRate(m, battle, b, v, c.scoreId, input.gekisouLevels) - (great ? great.loss(v, chartIdx.get(c), b) : 0);
          };
          if (prof) {
            const a = Float64Array.from(skillAt(null, v));
            const b = btOf(prof);
            for (const i of justIdx) a[i] = rate(b, chartList[i]);
            byV.set(v, a);
          } else byV.set(v, Float64Array.from(chartList, (c) => rate(bt, c)));
        }
        return byV.get(v);
      };
      // What members vs gain on chart i of chartList at profile prof in the chart's rate and their skills. Per profile
      // object (they are canonical), the chart's gain per chart (NaN until needed) and each member's.
      const gains = new WeakMap();
      const deltaAt = (prof, vs, i) => {
        if (!prof || !isJust[i]) return 0;
        let e = gains.get(prof);
        if (!e) gains.set(prof, (e = { chart: new Float64Array(chartList.length).fill(NaN), byV: new Map() }));
        let d = e.chart[i];
        if (d !== d) d = e.chart[i] = btOf(prof).perPower.get(chartList[i].scoreId) - chartList[i].perPower;
        for (const v of vs) {
          let a = e.byV.get(v);
          if (!a) {
            const t = skillAt(prof, v);
            const z = skillAt(null, v);
            a = new Float64Array(chartList.length);
            for (const j of justIdx) a[j] = t[j] - z[j];
            e.byV.set(v, a);
          }
          d += a[i];
        }
        return d;
      };
      // The same per chart of chartList.
      const delta = (prof, vs) => {
        const out = new Float64Array(chartList.length);
        if (!prof) return out;
        const b = btOf(prof);
        for (const i of justIdx) out[i] = b.perPower.get(chartList[i].scoreId) - chartList[i].perPower;
        for (const v of vs) {
          const a = skillAt(prof, v);
          const z = skillAt(null, v);
          for (const i of justIdx) out[i] += a[i] - z[i];
        }
        return out;
      };
      // The strongest profile k window snaps make beside the members `vs` (k = 1..5; 0: null): at every time of a range,
      // the k largest widenings of the snaps acting then (each snap's strongest beside any of vs).
      const tops = new WeakMap(); // member list -> k -> profile
      const topsBy = new Map(); // member ids -> k -> profile
      const viewIds = new Map();
      const top = (vs, k) => {
        if (!(k > 0)) return null;
        if (!tops.has(vs)) {
          const ids = vs.map((v) => {
            if (!viewIds.has(v)) viewIds.set(v, viewIds.size);
            return viewIds.get(v);
          });
          const key = ids.sort((a, b) => a - b).join(",");
          if (!topsBy.has(key)) topsBy.set(key, new Map());
          tops.set(vs, topsBy.get(key));
        }
        if (tops.get(vs).has(k)) return tops.get(vs).get(k);
        const per = []; // per window snap: [[sec, f]] summed over its windows, the strongest member's
        for (let j = 0; j < snaps.length; j++) {
          if (!isWin[j]) continue;
          let best = null;
          let bestF = 0;
          for (const v of vs) {
            const w = wins(v, j);
            const f = w ? w.list.reduce((a, [, x]) => a + x, 0) : 0;
            if (w && f > bestF) {
              best = w.list;
              bestF = f;
            }
          }
          if (best) per.push(best);
        }
        const cuts = [...new Set(per.flat().map(([sec]) => sec))].sort((a, b) => b - a);
        const list = [];
        let prev = 0;
        for (const cut of cuts) {
          const at = per.map((ws) => ws.reduce((a, [sec, f]) => a + (sec >= cut ? f : 0), 0)).sort((a, b) => b - a);
          const F = at.slice(0, k).reduce((a, b) => a + b, 0);
          if (F > prev) list.push([cut, F - prev]);
          prev = Math.max(prev, F);
        }
        const p = canon(justProfile(list));
        tops.get(vs).set(k, p);
        return p;
      };
      // Per snap, 1 when it gives member v windows.
      const winRows = new Map();
      const winRow = (v) => {
        if (!winRows.has(v)) winRows.set(v, Uint8Array.from(snaps, (_, j) => (wins(v, j) ? 1 : 0)));
        return winRows.get(v);
      };
      return { on: true, isWin, justIdx, isJust, btOf, add, wins, winRow, skillAt, delta, deltaAt, top };
    }
    let jw = justWindows(chartList);
    // Gekisou interactions the pairs miss (gekisouSupportTerms measured each support skill beside a member whose own
    // Gekisou skill does nothing): a member's LUCK gauge skill brings more rushes, which every LUCKY RUSH 分數UP of the
    // deck acts in (luckGaugeBoost), and a member's COMBO count-up skill makes every COMBO-stacking support skill of the
    // deck stack sooner (comboBoost). A deck's boost profile `g` (boostOf; null without any) gives, per chart of
    // chartList, the share each kind of support gain grows by: `rush`, and `combo` by member match. Bounds and card
    // pruning use the largest, `gMax` (each chart's largest gauge gain and COMBO saturation).
    const comboData = gkSup && input.comboBoost ? input.comboBoost : null;
    const comboOf = (c) => (comboData ? comboData.byScore.get(c.scoreId) || (comboData.byMusic && comboData.byMusic.get(c.musicId)) || null : null);
    const comboCharts = chartList.map(comboOf);
    const comboIds = comboData ? comboAliases(members, comboCharts.map((cb) => cb && cb.timeline)) : null;
    const boosts = new Map(); // profile key -> profile
    // A rush skill does not depend on the COMBO lineup, or vice versa. Share the corresponding immutable
    // arrays even when the other half of the boost profile differs.
    const rushByGauge = new Map();
    const comboByCount = new Map();
    const rushValues = new Map();
    const comboValues = new Map();
    // Only the numeric gains on playable charts affect a pairing. In particular several gauges can have the
    // same maximum, and COMBO ramps can reach the same cap from different lineups.
    const intern = (pool, rows) => {
      const key = JSON.stringify(rows.map((a) => Array.from(a)));
      if (!pool.has(key)) pool.set(key, { id: pool.size, rows });
      return pool.get(key);
    };
    const lineups = new Map();
    const boostOf = (vs) => {
      if (!gkSup) return null;
      const gauges = new Set();
      const keys = [];
      for (const v of vs) {
        if (v.luckGauge) gauges.add(v.gekisouSkillId + ":" + v.gekisouSkillLevel);
        if (comboData && v.comboCount) keys.push(v.comboCount);
      }
      if (!gauges.size && !keys.length) return null;
      // A single skill uses its own replay measurement, even when the timeline rows coincide.
      if (keys.length > 1) for (let i = 0; i < keys.length; i++) keys[i] = comboIds.get(keys[i]);
      keys.sort();
      const gaugeKey = [...gauges].sort().join(",");
      const comboKey = keys.join(",");
      const lineup = gaugeKey + "|" + comboKey;
      if (!lineups.has(lineup)) {
        if (!rushByGauge.has(gaugeKey)) rushByGauge.set(gaugeKey,
          intern(rushValues, [Float64Array.from(chartList, (c) => luckGaugeBoost(m, battle, bt, vs, c.scoreId))]));
        if (!comboByCount.has(comboKey)) {
          // This map already caches both match cases across the entire
          // chart list. Avoid an additional per-chart cache for each team.
          const rows = [new Float64Array(comboCharts.length), new Float64Array(comboCharts.length)];
          if (keys.length) comboCharts.forEach((cb, i) => {
            if (!cb) return;
            const pair = comboBoostPair(cb, keys);
            rows[0][i] = pair[0];
            rows[1][i] = pair[1];
          });
          comboByCount.set(comboKey, intern(comboValues, rows));
        }
        const rush = rushByGauge.get(gaugeKey), combo = comboByCount.get(comboKey);
        const key = rush.id + "|" + combo.id;
        if (!boosts.has(key)) boosts.set(key, { key, rush: rush.rows[0], combo: combo.rows });
        lineups.set(lineup, boosts.get(key));
      }
      return lineups.get(lineup);
    };
    const gMax = gkSup
      ? {
          key: "max",
          rush: Float64Array.from(chartList, (c) => luckGaugeBoost(m, battle, bt, members, c.scoreId)),
          combo: [0, 1].map((match) => Float64Array.from(comboCharts, (cb) => (cb && members.some((v) => v.comboCount) ? cb.s[match] : 0))),
        }
      : null;
    // A lineup without any gauge (or COMBO) skill cannot increase that part of the support gain.
    const emptyBoost = new Float64Array(chartList.length);
    const ceilings = gMax && scoreMode ? [
      null,
      { key: "maxRush", rush: gMax.rush, combo: [emptyBoost, emptyBoost] },
      { key: "maxCombo", rush: emptyBoost, combo: gMax.combo },
      gMax,
    ] : null;
    // A larger single-skill gain does not prove dominance beside other COMBO skills: gates can open earlier. Ranked by
    // mission pt (mrank), a COMBO count-up skill also moves the deck's rank in the COMBO ranges.
    const comboAsGood = (b, a) => (!comboData && !mrank) || !a.comboCount || a.comboCount === b.comboCount;
    // Gauge gains depend on the chart, not just the LIFE skill's activation chance.
    const gaugeAsGood = (b, a) => {
      const x = boostOf([b])?.rush, y = boostOf([a])?.rush;
      return !y || y.every((v, i) => (x ? x[i] : 0) >= v);
    };
    // Gekisou support gain of snap j beside member v on each chart of chartList (Float64Array), or null, in a deck of
    // boost profile g and Just profile prof. Members that meet the same member conditions share it.
    const supKeys = new Map(); // member view -> cache key per snap
    const plans = new Map(); // equal term lists share their gains, even across different snap ids
    // Just and boost profiles are one object per key (jw, boostOf), so the caches key on them.
    const supCache = new Map(); // key -> {all, rush, combo: [by match] (the parts a profile raises, or null), by: boost profile -> gains} or null
    const supAt = new Map(); // Just profile -> key -> the same at it
    const supportEntry = (v, j, prof) => {
      if (!supKeys.has(v)) {
        supKeys.set(v, snaps.map((s) => {
          const plan = supportPlan(m, battle, v, s, input.gekisouSupportLevels);
          if (!plan.length) return null;
          const key = JSON.stringify(plan);
          if (!plans.has(key)) plans.set(key, plan);
          return plans.get(key);
        }));
      }
      const key0 = supKeys.get(v)[j];
      if (!key0) return null;
      let cache = supCache;
      if (prof) {
        cache = supAt.get(prof);
        if (!cache) supAt.set(prof, (cache = new Map()));
      }
      if (!cache.has(key0)) {
        const nC = chartList.length;
        const all = new Float64Array(nC);
        const parts = {};
        for (const t of key0) if (t.kind) parts[t.kind === "rush" ? "rush" : "combo" + t.match] = new Float64Array(nC);
        const b = prof ? jw.btOf(prof) : bt;
        // A Just profile changes only charts with a JUST range: the others copy the gains without one.
        const e0 = prof ? supportEntry(v, j, null) : null;
        chartList.forEach((c, i) => {
          if (prof && !jw.isJust[i]) {
            if (e0) {
              all[i] = e0.all[i];
              if (e0.rush) parts.rush[i] = e0.rush[i];
              if (e0.combo[0]) parts.combo0[i] = e0.combo[0][i];
              if (e0.combo[1]) parts.combo1[i] = e0.combo[1][i];
            }
            return;
          }
          for (const term of key0) {
            const x = supportGain(battle, b, c.scoreId, term);
            all[i] += x;
            if (term.kind === "rush") parts.rush[i] += x;
            if (term.kind === "combo") parts[term.match ? "combo1" : "combo0"][i] += x;
          }
        });
        const some = (a) => (a && a.some((x) => x !== 0) ? a : null);
        // A profile can leave a skill unchanged. Only reuse the boosted rows when every component matches.
        const same = (a, z) => a === z || (a && z && jw.justIdx.every((i) => a[i] === z[i]));
        const rush = some(parts.rush), combo = [some(parts.combo0), some(parts.combo1)];
        if (e0 && same(all, e0.all) && same(rush, e0.rush) && same(combo[0], e0.combo[0]) && same(combo[1], e0.combo[1])) cache.set(key0, e0);
        else cache.set(key0, some(all) ? { all, rush, combo, by: new Map() } : null);
      }
      return cache.get(key0);
    };
    const boostedGain = (e, g, i) => e.all[i] + (e.rush ? g.rush[i] * e.rush[i] : 0) +
      (e.combo[0] ? g.combo[0][i] * e.combo[0][i] : 0) + (e.combo[1] ? g.combo[1][i] * e.combo[1][i] : 0);
    const pairGainAt = (e, b, g, i) => (e ? (g ? boostedGain(e, g, i) : e.all[i]) : 0) + (b ? b[i] : 0);
    const supOf = (v, j, g = null, prof = null) => {
      const e = supportEntry(v, j, prof);
      if (!e || !g || !(e.rush || e.combo[0] || e.combo[1])) return e ? e.all : null;
      const key = !e.rush ? g.combo : e.combo[0] || e.combo[1] ? g : g.rush;
      let a = e.by.get(key);
      if (!a) {
        // The shared team plays every chart many times before the next
        // lineup. Reuse its support vector without retaining past lineups.
        if (randomSong && !scoreMode) e.by.clear();
        a = new Float64Array(e.all.length);
        for (let i = 0; i < a.length; i++) a[i] = boostedGain(e, g, i);
        e.by.set(key, a);
      }
      return a;
    };
    // Rough snap skill gain (roughSnapRate) of snap j beside member v on each chart of chartList, or null; members of
    // one live skill and level that get the same extension and score-up ramp rows share it. With measuredPts, the
    // measured rate of the pairing's snapSkillKey instead.
    const roughKeys = new Map(); // member view -> cache key per snap
    const roughCache = new Map();
    const roughOf = (v, j) => {
      if (!roughSnaps) return null;
      if (!roughKeys.has(v)) roughKeys.set(v, snaps.map((s) => {
        if (measuredPts) {
          const k = snapSkillKey(m, v, s);
          return k ? "=" + k : null;
        }
        // Equal total extensions can apply to different songs. Keep their skill IDs in the cache key.
        const ext = v.liveSkillId ? snapExtension(m, v, s) : 0;
        const ramps = v.liveSkillId ? snapRamps(m, v, s).map((e) => e._id).join(",") : "";
        return ext || ramps ? v.liveSkillId + ":" + v.liveSkillLevel + "|" + ext + "|" + (ext ? s.supportSkills.join(";") : "") + "|" + ramps : null;
      }));
      const key = roughKeys.get(v)[j];
      if (!key) return null;
      if (!roughCache.has(key)) {
        const a = measuredPts
          ? Float64Array.from(chartList, (c) => measuredPts.byScore.get(c.scoreId).get(key.slice(1)) || 0)
          : Float64Array.from(chartList, (c) => roughSnapRate(m, [v], [snaps[j]], c.scoreId, sw));
        roughCache.set(key, a.some((x) => x !== 0) ? a : null);
      }
      return roughCache.get(key);
    };
    // Points: a pairing's whole gain (Gekisou support skills and rough snap skills) in a deck of boost profile g, or null.
    // Boost and Just profiles are one object per key (boostOf, jw), so the cache keys on them.
    const pairCache = new Map(); // member view -> boost profile (or null) -> Just profile (or null) -> per snap
    // Different members/profiles often resolve to the same two immutable source arrays. Share their sum as well,
    // instead of retaining another whole-chart array for every view/profile/snap combination.
    const combinedPairs = new Map(); // support array -> rough-skill array -> combined rates
    const lossOffsets = new Map();
    const combine = (a, b) => {
      if (!a || !b) return a || b;
      if (!combinedPairs.has(a)) combinedPairs.set(a, new Map());
      const byGain = combinedPairs.get(a);
      if (!byGain.has(b)) {
        const sum = new Float64Array(a.length);
        for (let i = 0; i < sum.length; i++) sum[i] = a[i] + b[i];
        byGain.set(b, sum);
      }
      return byGain.get(b);
    };
    const regularPair = (v, j) => {
      let b = roughOf(v, j);
      const loss = pairLoss && pairLoss(v, j);
      if (loss) {
        if (!lossOffsets.has(loss)) lossOffsets.set(loss, loss.map((x) => -x));
        b = combine(b, lossOffsets.get(loss));
      }
      return great ? combine(b, great.gain(v, j)) : b;
    };
    const pairRow = (v, g, prof) => {
      let byG = pairCache.get(v);
      if (!byG) pairCache.set(v, (byG = new Map()));
      let byP = byG.get(g);
      if (!byP) byG.set(g, (byP = new Map()));
      let row = byP.get(prof);
      if (!row) byP.set(prof, (row = new Array(snaps.length)));
      return row;
    };
    const pairOf = (v, j, g = null, prof = null) => {
      const row = pairRow(v, g, prof);
      if (row[j] === undefined) {
        const a = gkSup ? supOf(v, j, g, prof) : null;
        row[j] = combine(a, regularPair(v, j));
      }
      return row[j];
    };
    // Measured snap skill rates of member v per chart of chartList (per snap), or null without them.
    const snapX = new Map();
    const snapKeys = new Map();
    const snapXOf = (v) => {
      if (!snapSkill) return null;
      if (!snapX.has(v)) {
        const keys = snaps.map((s) => snapSkillKey(m, v, s));
        snapKeys.set(v, keys);
        snapX.set(v, chartList.map((c) => {
          const rates = snapSkill.byScore.get(c.scoreId);
          return Float64Array.from(keys, (k) => (k ? rates.get(k) || 0 : 0));
        }));
      }
      return snapX.get(v);
    };
    const supportOf = (v, j, g, prof = null) => (pairPts || great?.hasPairs || pairLoss ? pairOf(v, j, g, prof) : gkSup ? supOf(v, j, g, prof) : null);
    // Score searches revisit a member/profile on many single-chart groups. The support arrays already cover every
    // chart: retain their references once, rather than repeating the nested support-cache lookups for every chart.
    // Do not cache all combined chart/snap rows here; those stay local to each group to bound memory use.
    const supportSources = new Map();
    const sourcesOf = (v, g, prof = null) => {
      const key = (g ? g.key : "") + (prof ? "#" + prof.key : "");
      if (!supportSources.has(key)) supportSources.set(key, new Map());
      const byV = supportSources.get(key);
      if (!byV.has(v)) byV.set(v, snaps.map((_, j) => supportOf(v, j, g, prof)));
      return byV.get(v);
    };
    // Member v's pair rates (per snap) on the charts of chartList at indices idx, in a deck of boost profile g and Just
    // profile prof.
    const snapRatesOf = (v, idx, g = null, prof = null) => {
      const xs = snapXOf(v);
      const sources = scoreMode ? sourcesOf(v, g, prof) : null;
      const out = idx.map(() => new Float64Array(snaps.length));
      for (let j = 0; j < snaps.length; j++) {
        const sup = sources ? sources[j] : supportOf(v, j, g, prof);
        for (let k = 0; k < idx.length; k++) {
          const i = idx[k];
          const x = xs ? xs[i][j] : 0;
          out[k][j] = sup ? x + sup[i] : x;
        }
      }
      return out;
    };
    // Member v's best pairing (at least 0) on each chart of chartList, in a deck of boost profile g: bounds. With a Just
    // profile, at whichever is larger, no windows or the profile (for every profile it bounds). `only` (or null): the
    // snaps to take.
    const bestPairs = new Map(); // profile key -> member view -> Float64Array
    const bestPairOf = (v, g = null, prof = null, only = null, sub = null) => {
      const cache = prof && sub ? sub.cache : bestPairs;
      const gk = (g ? g.key : "") + (prof ? "#" + prof.key : "") + (only ? "|" + only.key : "");
      if (!cache.has(gk)) cache.set(gk, new Map());
      const byV = cache.get(gk);
      if (!byV.has(v)) {
        // A profile changes only the JUST charts: the others keep the best pairing without one. With `sub` ({key, idx}),
        // only the charts at idx are computed at the profile (the others hold the pairing without it).
        const out = prof ? Float64Array.from(bestPairOf(v, g, null, only)) : new Float64Array(chartList.length);
        const idx = prof ? (sub ? sub.idx : jw.justIdx) : null;
        const xs = snapXOf(v);
        const sources = scoreMode ? sourcesOf(v, g, prof) : null;
        // A shared lineup can have a unique boost. Only its maximum
        // survives this loop, so don't cache every boosted chart vector.
        const direct = randomSong && !scoreMode && gkSup && g && g !== gMax;
        for (let j = 0; j < snaps.length; j++) {
          if (only && !only.has(j)) continue;
          const sup = direct ? regularPair(v, j) : sources ? sources[j] : supportOf(v, j, g, prof);
          const entry = direct ? supportEntry(v, j, prof) : null;
          const n = idx ? idx.length : out.length;
          for (let t = 0; t < n; t++) {
            const i = idx ? idx[t] : t;
            const x = xs ? xs[i][j] : 0;
            const r = direct ? pairGainAt(entry, sup, g, i) : sup ? x + sup[i] : x;
            if (r > out[i]) out[i] = r;
          }
        }
        byV.set(v, out);
      }
      return byV.get(v);
    };

    // Candidate member cards: per character, drop a card another card beats in every respect that feeds the deck: event
    // bonuses, every stat, skills on every chart (live, Gekisou, and the snap skills paired with it, with no boost
    // profile and the largest: a gain is linear in it), the LUCK gauge and COMBO count-up it brings, and the same card
    // type, tags and skill categories (song bonus, snap type link, leader targets), song bonus rates and leader skill.
    // Keep every remaining card, ordered by its estimated contribution.
    const statBase = new Map(members.map((v) => [v, memberBase(m, v, ctx).map((b, i) => b + pctOf(b, v.bandItemPct[i]))]));
    const baseSum = new Map(members.map((v) => [v, statBase.get(v).reduce((a, b) => a + b, 0)]));
    const skillsOf = new Map(members.map((v) => [v, Float64Array.from(chartList, (c) => skillRateOf(v, c))]));
    const everyChart = chartList.map((_, i) => i);
    // Dominance compares only cards of the same character. Most pairs
    // fail the type/skill checks before needing any chart-by-snap rows.
    const pruningRates = (g, prof = null) => {
      const rows = new Map();
      return (v) => {
        if (!rows.has(v)) rows.set(v, snapRatesOf(v, everyChart, g, prof));
        return rows.get(v);
      };
    };
    const snapsOf = pairX ? pruningRates(gMax) : null;
    const snapsOf0 = pairX && gMax ? pruningRates(null) : null;
    // With Just windows, skills and pairs also at the strongest profile (they are linear in the ranges' Just rates, or
    // rise with them), and only a card with a Gekisou skill takes a window.
    const topM = jw.on ? jw.top(members, 5) : null;
    const skillsOfTop = topM ? new Map(members.map((v) => [v, jw.skillAt(topM, v)])) : null;
    const snapsOfTop = topM && pairX ? pruningRates(gMax, topM) : null;
    const sameList = (x, y) => x.length === y.length && x.every((e) => y.includes(e));
    const leaderAsGood = (b, a) =>
      !isUsefulLeader(a) || (a.leaderSkillId === b.leaderSkillId && b.leaderSkillLevel >= a.leaderSkillLevel);
    const skillAsGood = (b, a) => {
      // A COMBO snap's pairing ceiling is the same for every member, but
      // the actual recovery depends on skill gains inside each COMBO span.
      if (conversions && (a.liveSkillId !== b.liveSkillId || a.liveSkillLevel !== b.liveSkillLevel ||
          a.gekisouSkillId !== b.gekisouSkillId || a.gekisouSkillLevel !== b.gekisouSkillLevel)) return false;
      if (topM && a.gekisouSkillId && !b.gekisouSkillId) return false;
      for (const of of [skillsOf, skillsOfTop]) {
        if (!of) continue;
        const kb = of.get(b), ka = of.get(a);
        for (let i = 0; i < kb.length; i++) if (kb[i] < ka[i]) return false;
      }
      for (const of of [snapsOf, snapsOf0, snapsOfTop]) {
        if (!of) continue;
        const xb = of(b), xa = of(a);
        for (let i = 0; i < xb.length; i++) for (let j = 0; j < xb[i].length; j++) if (xb[i][j] < xa[i][j]) return false;
      }
      return true;
    };
    const dominates = (b, a) => {
      if (b.cardType !== a.cardType || !sameList(b.tags, a.tags) || !sameList(b.liveSkillCategories, a.liveSkillCategories) ||
        !sameList(b.gekisouSkillCategories, a.gekisouSkillCategories) || b.gekisouMissionType !== a.gekisouMissionType) return false;
      if (b.musicTypeRate < a.musicTypeRate || b.musicTagRate < a.musicTagRate || !leaderAsGood(b, a) || !skillAsGood(b, a)) return false;
      if ((gMax && !gaugeAsGood(b, a)) || !comboAsGood(b, a)) return false;
      const ea = ctx.memberBonus.get(a), eb = ctx.memberBonus.get(b);
      const sa = statBase.get(a), sb = statBase.get(b);
      if (eb.point < ea.point || eb.item < ea.item || sb.some((x, i) => x < sa[i])) return false;
      const gt = eb.point > ea.point || eb.item > ea.item || sb.some((x, i) => x > sa[i]) ||
        b.musicTypeRate > a.musicTypeRate || b.musicTagRate > a.musicTagRate || b.leaderSkillLevel > a.leaderSkillLevel ||
        (!!gMax && !gaugeAsGood(a, b)) || ((!!comboData || !!mrank) && !!b.comboCount && !a.comboCount);
      return gt || !leaderAsGood(a, b) || !skillAsGood(a, b) || b.id < a.id;
    };
    const byChar = new Map();
    for (const v of members) {
      if (!byChar.has(v.characterId)) byChar.set(v.characterId, []);
      byChar.get(v.characterId).push(v);
    }
    // The score objective orders a character's cards by what they add to a deck's score on their best chart: their
    // stats at the chart's score per unit of power, and their skills over a deck of their own stats.
    const scoreKey = (v) => {
      let best = 0;
      chartList.forEach((c, i) => {
        const x = snapsOf ? Math.max(0, ...snapsOf(v)[i]) : 0;
        best = Math.max(best, baseSum.get(v) * (c.perPower + 5 * (skillsOf.get(v)[i] + x)));
      });
      return best;
    };
    const candidates = [];
    for (const list of byChar.values()) {
      const kept = list.filter((a) => !list.some((b) => b !== a && dominates(b, a)));
      const bonusOf = (v) => ctx.memberBonus.get(v).point * W.point + ctx.memberBonus.get(v).item * W.item;
      if (scoreMode) {
        const key = new Map(kept.map((v) => [v, scoreKey(v)]));
        kept.sort((a, b) => key.get(b) - key.get(a));
      } else kept.sort((a, b) => bonusOf(b) - bonusOf(a) || baseSum.get(b) - baseSum.get(a));
      candidates.push(kept);
    }
    function isUsefulLeader(v) {
      return (m.leaderEffects.get(v.leaderSkillId + ":" + v.leaderSkillLevel) || []).some((e) => e._effectValue > 0);
    }
    if (candidates.length < 5) return { error: "not-enough-characters", results: [] };
    const allCand = candidates.flat();

    // Snap parts (independent of the song).
    const snapPoint = snaps.map((s) => ctx.snapBonus.get(s).point);
    const snapItem = snaps.map((s) => ctx.snapBonus.get(s).item);
    const topSum = (arr, k) => [...arr].sort((a, b) => b - a).slice(0, k).reduce((a, b) => a + Math.max(0, b), 0);
    const maxSnapPoint = topSum(snapPoint, 5);
    const maxSnapItem = topSum(snapItem, 5);
    const Gm = new Map();
    const bestG = new Map();
    const snapPowerOrder = new Map();
    for (const v of allCand) {
      const row = snaps.map((s) => slotG(m, v, s, ctx));
      Gm.set(v, row);
      bestG.set(v, row.length ? Math.max(0, ...row) : 0);
      if (scoreMode && pairX) snapPowerOrder.set(v, row.map((_, j) => j).sort((a, b) => row[b] - row[a]));
    }
    // Leader terms for simple leaders: leaderTerm.get(L).get(v) = whole points L's skill adds to v's slot.
    const leaders = allCand.filter((v) => simpleLeader(m, v));
    const leaderTerm = new Map();
    for (const L of leaders) {
      const row = new Map();
      for (const v of allCand) {
        const pct = simpleLeaderPct(m, L, v);
        const b = memberBase(m, v, ctx);
        row.set(v, pctOf(b[0], pct[0]) + pctOf(b[1], pct[1]) + pctOf(b[2], pct[2]));
      }
      leaderTerm.set(L, row);
    }

    // Leader terms by candidate index: LT[L * N + v] = whole points L adds to v's slot; for a leader that is not simple,
    // an upper bound (every condition met, cumulative counts at their cap, negative effects dropped).
    const N = allCand.length;
    const LT = new Int32Array(N * N);
    const simpleAt = allCand.map((L) => leaderTerm.has(L));
    allCand.forEach((L, li) => {
      const row = leaderTerm.get(L);
      const effects = row ? null : m.leaderEffects.get(L.leaderSkillId + ":" + L.leaderSkillLevel) || [];
      allCand.forEach((v, vi) => {
        if (row) {
          LT[li * N + vi] = row.get(v);
          return;
        }
        const acc = [0, 0, 0];
        for (const e of effects) {
          let n = 1;
          const cum = (e._skillEffectType & ~3) === 1500 && m.cumulative.get(e._skillCumulativeConditionID);
          if (cum) n = Math.max(1, cum._maxCumulativeCount < 1 ? 5 : Math.min(5, cum._maxCumulativeCount));
          const ts = targetsOf(m, e._skillTargetIDs);
          if (!ts || matchesAny(v, ts)) accumulate(e._skillEffectType, Math.max(0, e._effectValue) * n, acc);
        }
        const b = memberBase(m, v, ctx);
        LT[li * N + vi] = pctOf(b[0], acc[0]) + pctOf(b[1], acc[1]) + pctOf(b[2], acc[2]);
      });
    });
    const ptOf = allCand.map((v) => ctx.memberBonus.get(v).point);
    const itOf = allCand.map((v) => ctx.memberBonus.get(v).item);
    const gOf = allCand.map((v) => bestG.get(v));

    // Member sets (song independent): characters choose 5, one candidate card each. They are stored flat (`setV`: five
    // candidate indices each) and grouped by their (point bonus, item bonus) pair into buckets [bStart, bEnd). `setSU`
    // is the song-independent part of a power bound: the best snap per slot plus the best leader term bound.
    const charLists = candidates.map((l) => l.map((v) => allCand.indexOf(v)));
    const setsData = memberSets(m, charLists, ptOf, itOf, gOf, LT, !scoreMode);
    const { bPt, bIt, B, bStart, bEnd, setV, setSU, setEnum, nSets, bucketMax, useBucketDP } = setsData;
    const bucketData = (b, highF, min) => setsData.bucket ? setsData.bucket(b, highF, min) : setsData;
    // Sets are numbered in bucket order; within a bucket, in enumeration order.
    const setOf = (s) => {
      const b = bucketIdx(s);
      const { setV, offset } = bucketData(b);
      const vs = [];
      let g = 0;
      for (let i = 0; i < 5; i++) {
        const v = setV[(s - offset) * 5 + i];
        vs.push(allCand[v]);
        g += gOf[v];
      }
      return { vs, pt: bPt[b], it: bIt[b], g };
    };
    const bucketIdx = (s) => {
      let a = 0;
      let b = B - 1;
      while (a < b) {
        const mid = (a + b + 1) >> 1;
        if (bStart[mid] <= s) a = mid;
        else b = mid - 1;
      }
      return a;
    };
    // A weak bound can let millions of sets through. Eviction only causes
    // a fresh computation from the same members, never a different result.
    const maxCachedSets = 65536;
    const boostBySet = new Map(); // independent of the song and leader
    const setBoost = (s, vs) => {
      if (!gkSup) return null;
      if (!boostBySet.has(s)) {
        if (boostBySet.size >= maxCachedSets) boostBySet.clear();
        boostBySet.set(s, boostOf(vs));
      }
      return boostBySet.get(s);
    };

    /**
     * Visits sets in descending upper bound `ubOf(s, T)` (ties in enumeration order) while that bound reaches
     * `threshold()` (which only rises). Exact bounds are computed only for sets a bucket bound can't rule out: `T`'s
     * payoff is a step function of power (it changes only at the table's power breakpoints), so a bucket splits into
     * levels between breakpoints, each bounded by its lowest power and the bucket's pt/it; `powBound` places sets.
     */
    function bestFirst(T, bMax, powBound, ubOf, threshold, visit, accepts) {
      const ps = new Set();
      if (T.mix) for (const sub of mixSubs(T)) for (const n of sub.need.values()) ps.add(n.power);
      for (const n of T.need.values()) ps.add(n.power);
      if (T.frontier) for (const kept of T.frontier.values()) for (const o of kept) ps.add(o.power);
      const P = Float64Array.from(ps).sort();
      const levelOf = (p) => {
        let a = 0;
        let b = P.length;
        while (a < b) {
          const mid = (a + b) >> 1;
          if (P[mid] <= p) a = mid + 1;
          else b = mid;
        }
        return a; // p in [P[a - 1], P[a])
      };
      const levelUb = (b, k) => choose(T, k > 0 ? P[k - 1] : -Infinity, bPt[b] + maxSnapPoint, bIt[b] + maxSnapItem).sc;
      const buckets = new Heap((x, y) => x.key > y.key || (x.key === y.key && x.b < y.b));
      for (let b = 0; b < B; b++) {
        if (bEnd[b] === bStart[b]) continue;
        const k = levelOf(bMax[b]);
        buckets.push({ key: levelUb(b, k), b, k });
      }
      const sets = new Heap((x, y) => x.key > y.key || (x.key === y.key && x.e < y.e));
      for (;;) {
        while (buckets.size && buckets.top().key >= threshold() && (!sets.size || buckets.top().key >= sets.top().key)) {
          const { b, k } = buckets.pop();
          const lo = k > 0 ? P[k - 1] : -Infinity;
          const hi = k < P.length ? P[k] : Infinity;
          const th = threshold();
          const data = highSlot && bEnd[b] - bStart[b] > 10000
            ? bucketData(b, highSlot, lo - Math.abs(lo) * 0.04) : bucketData(b);
          const end = data.size === undefined ? bEnd[b] : bStart[b] + data.size;
          for (let s = bStart[b]; s < end; s++) {
            const p = powBound(s, data);
            if (p < lo || p >= hi) continue;
            if (accepts && th > -Infinity && !accepts(s, data, p, th, b)) continue;
            const key = ubOf(s, T);
            if (key >= th) sets.push({ key, s, e: data.setEnum ? data.setEnum[s - data.offset] : s });
          }
          if (k > 0) buckets.push({ key: levelUb(b, k - 1), b, k: k - 1 });
        }
        if (!sets.size) break;
        const x = sets.pop();
        if (x.key < threshold()) break;
        visit(x.s);
      }
    }

    // At a fixed scale k, bound power * rate by (k * power + rate)^2 / (4k).
    // Both room searches relax snap uniqueness here. Group-local windows
    // use their own index, while member skills always use the global one.
    function roomPairRows(c, ci, index, scale, windows, pairs) {
      return scoreBounds.pairingRows({
        cards: allCand, power: (v) => Gm.get(v), scale, rate: c.perPower,
        skill: allCand.map((v) => skillsOf.get(v)[ci]), windows, index,
        pairs: (_, k) => pairs(k ? windows.prof[k] : null),
      })(0);
    }

    // Per rank, the chart needing the least power among `list`; rankFor(power) is the best rank that power reaches.
    // `skill` (aligned with `list`, or null) adds the deck's live skill score per unit of power to each chart's.
    // `optimistic` takes each chart's best play share instead of its mean: a bound on the expected payoff. With combo
    // breaks, a mean table also lists the candidate charts for the expected payoff (`cands`): per rank the three
    // needing the least power, or per minute the frontier charts; `allCands` lists every chart, so that choose bounds the
    // expected payoff of any deck whose power and chart rates are at most the table's (expBound).
    function rankTable(list, skill, optimistic, allCands = false) {
      const rateP = new Map(list.map((c, i) => [c, c.perPower + (skill ? skill[i] : 0)]));
      const rate = new Map(list.map((c) => [c, rateP.get(c) * (optimistic ? shares(c).max : shares(c).mean)]));
      // Score mode: the chart of the highest expected score per unit of power (the same for every power).
      if (scoreMode) {
        let best = list[0];
        for (const c of list) if (rate.get(c) > rate.get(best)) best = c;
        return { need: new Map(), rankList: [], rankFor: () => 0, frontier: null, rate, cands: null, best, charts: list };
      }
      if (oppLevels) return mixTable(list, rateP, rate, optimistic);
      const { need, rankList, rankFor } = stepTable(list, rate, ownThresholds);
      // Per minute: per rank, the charts not beaten by one needing no more power and taking no longer, by power.
      let frontier = null;
      if (perMinute) {
        frontier = new Map();
        for (const r of rankList) {
          const opts = [];
          for (const c of list) {
            const th = ownThresholds(c).find((x) => x[0] === r);
            if (th && c.lengthSec) opts.push({ power: Math.ceil(th[1] / rate.get(c)), chart: c, min: minutesOf(c) });
          }
          opts.sort((a, b) => a.power - b.power || a.min - b.min || a.chart.level - b.chart.level);
          const kept = [];
          for (const o of opts) if (!kept.length || o.min < kept[kept.length - 1].min) kept.push(o);
          frontier.set(r, kept);
        }
      }
      let cands = null;
      if (stochastic && !optimistic) {
        const picked = new Set();
        if (allCands) for (const c of list) picked.add(c);
        else if (frontier) for (const kept of frontier.values()) for (const o of kept) picked.add(o.chart);
        else {
          for (const r of rankList) {
            const needOf = (c) => {
              const th = ownThresholds(c).find((x) => x[0] === r);
              return th ? th[1] / rate.get(c) : Infinity;
            };
            list.slice().sort((a, b) => needOf(a) - needOf(b)).slice(0, 3).forEach((c) => picked.add(c));
          }
        }
        cands = [...picked].map((c) => candOf(c, rateP, [[multi ? multi.othersScore || 0 : 0, 1]]));
      }
      return { need, rankList, rankFor, frontier, rate, cands };
    }
    // Per rank the chart of `list` needing the least power at chart rates `rate` and thresholds `thOf(c)`.
    function stepTable(list, rate, thOf) {
      // Ties (in a room, often ranks the others' scores reach alone) go solo to the easier chart, in a room to the
      // higher own score, which leaves the room more margin.
      const tie = (c, cur) => (multi ? rate.get(c) > rate.get(cur.chart) : c.level < cur.chart.level);
      const need = new Map();
      for (const c of list) {
        for (const [r, req] of thOf(c)) {
          const p = Math.ceil(req / rate.get(c));
          const cur = need.get(r);
          if (!cur || p < cur.power || (p === cur.power && tie(c, cur))) need.set(r, { power: p, chart: c });
        }
      }
      const rankList = [...need.keys()].sort((a, b) => b - a);
      const rankFor = (power) => {
        for (const r of rankList) if (need.get(r).power <= power) return r;
        return rankList[rankList.length - 1];
      };
      return { need, rankList, rankFor };
    }
    // A candidate chart for chooseExpected: per level of the others' total ([[others, weight]]), [rank, power reaching
    // it at share 1], highest rank first.
    function candOf(c, rateP, levels) {
      return {
        chart: c,
        levels: levels.map(([others, w]) => [w, ownThresholds(c, others).map(([r, req]) => [r, req / rateP.get(c)]).sort((a, b) => b[0] - a[0])]),
        q: shares(c).q,
        mean: shares(c).mean,
        min: perMinute ? minutesOf(c) : 0,
      };
    }
    // The others unknown (oppLevels): per chart and level, [rank, own score needed], highest rank first (cached).
    const levelTh = new Map();
    const levelThresholds = (c) => {
      let a = levelTh.get(c);
      if (!a) {
        a = oppLevels.map(([others]) => ownThresholds(c, others).slice().sort((x, y) => y[0] - x[0]));
        levelTh.set(c, a);
      }
      return a;
    };
    const rooms = new Map();
    const roomBest = oppLevels && new Int32Array(oppLevels.length);
    const roomOf = (c) => {
      if (!rooms.has(c.musicId)) rooms.set(c.musicId, roomRanks(oppLevels, levelThresholds(c)));
      return rooms.get(c.musicId);
    };
    // A chosen song must reach the incumbent on ONE chart. The ordinary
    // optimistic table may pick a different chart at every opponent level.
    // Relax both the bonus and the target (roundoff in the weighted sum).
    const targets = new Map();
    function roomTarget(c, s, floor) {
      const pb = s.pt + maxSnapPoint, ib = s.it + maxSnapItem;
      const key = c.musicId + "/" + pb + "/" + ib;
      let entry = targets.get(key);
      if (!entry || entry.floor !== floor) {
        const values = [];
        for (const [r] of levelThresholds(c)[0]) {
          values[r] = scoreOf(eventPoints(pb, rate, pay.points.get(r) || 0), eventItems(pay.items.get(r) || 0, ib, rate), r);
        }
        entry = { floor, need: roomOf(c).minimum(values, slack(floor)) };
        targets.set(key, entry);
      }
      return entry.need;
    }
    // An optimistic table (`opt`) bounds the expected payoff by each level on its own chart, at the best play share
    // (choose); per level the step table at its thresholds (mixSubs, built when needed) gives the power breakpoints
    // between which that bound is constant. A mean table holds the `cands` (with their rate `rp`) that give the
    // expected payoff on one chart (chooseExpected): per level and rank the three charts needing the least power.
    function mixTable(list, rateP, rate, optimistic) {
      const base = { mix: true, list, need: new Map(), rankList: [], rankFor: null, frontier: null, rate };
      if (optimistic) return { ...base, opt: true, cands: null };
      let picked = list;
      if (list.length > 3 && list.every((c) => c.musicId === list[0].musicId)) {
        // The general path below would have one entry in bySong and return that chart for every rank.
        let best = list[0];
        for (const c of list) if (rate.get(c) > rate.get(best)) best = c;
        picked = [best];
      } else if (list.length > 3) {
        // A song's charts share its thresholds, so of each song only the chart of the highest rate can need the least.
        const bySong = new Map();
        for (const c of list) {
          const cur = bySong.get(c.musicId);
          if (!cur || rate.get(c) > rate.get(cur)) bySong.set(c.musicId, c);
        }
        const top = new Map(); // level * 64 + rank -> [[need, chart]] (at most 3, ascending)
        for (const c of bySong.values()) {
          const rc = rate.get(c);
          levelThresholds(c).forEach((th, j) => {
            for (const [r, req] of th) {
              const key = j * 64 + r;
              const need = req / rc;
              let t = top.get(key);
              if (!t) top.set(key, (t = []));
              if (t.length < 3 || need < t[t.length - 1][0]) {
                t.push([need, c]);
                t.sort((x, y) => x[0] - y[0]);
                if (t.length > 3) t.pop();
              }
            }
          });
        }
        const set = new Set();
        for (const t of top.values()) for (const [, c] of t) set.add(c);
        picked = [...set];
      }
      const cands = picked.map((c) => ({ chart: c, rp: rateP.get(c), q: shares(c).q, mean: shares(c).mean, min: perMinute ? minutesOf(c) : 0 }));
      return { ...base, cands };
    }
    // An optimistic mix table's step tables per level ({w, need, rankList, rankFor}), built once.
    const mixSubs = (t) => t.subs || (t.subs = oppLevels.map(([, w], j) => ({ w, ...stepTable(t.list, t.rate, (c) => levelThresholds(c)[j]) })));
    // A mix table's weighted payoff with `vals` (payoff by rank) at `power`, each level on its own chart (a bound).
    const mixVal = (rt, vals, power) => mixSubs(rt).reduce((a, s) => a + s.w * vals[s.rankFor(power)], 0);
    // Rank and chart a deck of `power` with bonuses pb/ib plays: the best rank (per live), or the best rank and chart
    // pair per minute. Monotone in power and bonuses, so it also gives the upper bounds. `x`: the deck's snap skill
    // score per unit of power (score objective).
    function choose(rt, power, pb, ib, x = 0) {
      if (rt.best) {
        // Score mode: the expected score, and the score rank it reaches on the chart (needPower: that rank's power).
        const c = rt.best;
        const r = rt.rate.get(c) + x * shares(c).mean;
        const sc = power * r;
        const rank = scoreRankOf(c.thresholds, sc);
        const th = c.thresholds.find((t) => t[0] === rank);
        return { rank, chart: c, needPower: th ? Math.ceil(th[1] / r) : 0, points: 0, items: 0, sc, x };
      }
      if (rt.cands) return chooseExpected(rt, power, pb, ib);
      if (rt.mix) {
        // A bound: each level of the others' total on its own chart (the step tables' arithmetic; powers are whole).
        // Look up all levels together. Keep the original opponent order and the
        // last chart's fallback rank when no chart reaches a threshold.
        const ranks = roomBest;
        ranks.fill(-1);
        for (const c of rt.list) {
          const row = roomOf(c).at(power * rt.rate.get(c));
          for (let j = 0; j < ranks.length; j++) if (row[j] > ranks[j]) ranks[j] = row[j];
        }
        const last = levelThresholds(rt.list[rt.list.length - 1]);
        let sc = 0;
        for (let j = 0; j < oppLevels.length; j++) {
          const r = ranks[j] < 0 ? last[j][last[j].length - 1][0] : ranks[j];
          sc += oppLevels[j][1] * scoreOf(eventPoints(pb, rate, pay.points.get(r) || 0), eventItems(pay.items.get(r) || 0, ib, rate), r);
        }
        return { sc };
      }
      const at = (r, chart, needPower, min) => {
        const points = eventPoints(pb, rate, pay.points.get(r) || 0);
        const items = eventItems(pay.items.get(r) || 0, ib, rate);
        const sc = scoreOf(points, items, r);
        return { rank: r, chart, needPower, points, items, sc: min ? sc / min : sc };
      };
      if (rt.frontier) {
        let best = null;
        for (const r of rt.rankList) {
          let o = null;
          for (const x of rt.frontier.get(r)) {
            if (x.power > power) break;
            o = x;
          }
          if (!o) continue;
          const v = at(r, o.chart, o.power, o.min);
          if (!best || v.sc > best.sc) best = v;
        }
        if (best) return best;
      }
      const r = rt.rankFor(power);
      const n = rt.need.get(r);
      return at(r, n.chart, n.power, rt.frontier && n.chart.lengthSec ? minutesOf(n.chart) : 0);
    }
    // With combo breaks or the others unknown: per candidate chart, the chance of each rank over the play's shares (and
    // the levels of the others' total), and the expected payoff (per minute: over the chart's minutes). `rank` is the
    // median rank and `chance` the chance of reaching it; `needPower` the power reaching it at the mean share (with one
    // level of the others' total).
    function chooseExpected(rt, power, pb, ib) {
      let best = null;
      for (const cd of rt.cands) {
        const byRank = new Map();
        if (cd.rp !== undefined && shares(cd.chart).det && power * cd.rp >= 0) {
          const row = roomOf(cd.chart).at(cd.q[0], power * cd.rp);
          for (let j = 0; j < row.length; j++) {
            const r = row[j];
            if (r >= 0) byRank.set(r, (byRank.get(r) || 0) + oppLevels[j][1]);
          }
        } else if (cd.rp !== undefined) {
          // The others unknown: the levels' thresholds (levelThresholds) at the candidate's rate.
          const th = levelThresholds(cd.chart);
          const s0 = power * cd.rp;
          for (let j = 0; j < th.length; j++) {
            const w = oppLevels[j][1];
            let above = 0;
            for (const [r, req] of th[j]) {
              const P = Math.max(above, req <= 0 ? 1 : survive(cd.q, req / s0));
              if (P > above) byRank.set(r, (byRank.get(r) || 0) + w * (P - above));
              above = P;
            }
          }
        } else {
          for (const [w, xs] of cd.levels) {
            let above = 0;
            for (const [r, x] of xs) {
              const P = Math.max(above, x <= 0 ? 1 : survive(cd.q, x / power));
              if (P > above) byRank.set(r, (byRank.get(r) || 0) + w * (P - above));
              above = P;
            }
          }
        }
        const dist = [...byRank].sort((a, b) => b[0] - a[0]);
        let sc = 0;
        let points = 0;
        let items = 0;
        let cp = 0;
        let acc = 0;
        let median = null;
        for (const [r, p] of dist) {
          const pt = eventPoints(pb, rate, pay.points.get(r) || 0);
          const it = eventItems(pay.items.get(r) || 0, ib, rate);
          sc += p * scoreOf(pt, it, r);
          points += p * pt;
          items += p * it;
          cp += p * cpOf(r);
          acc += p;
          if (!median && acc >= 0.5 - 1e-9) median = { rank: r, chance: acc };
        }
        if (!median) median = dist.length ? { rank: dist[dist.length - 1][0], chance: acc } : { rank: 0, chance: 0 };
        if (cd.min) sc /= cd.min;
        if (!best || sc > best.sc) {
          const x = cd.levels && cd.levels.length === 1 ? (cd.levels[0][1].find(([r]) => r === median.rank) || [0, 0])[1] : null;
          best = {
            rank: median.rank, chance: median.chance, dist, chart: cd.chart, needPower: x === null ? null : Math.ceil(x / cd.mean),
            points, items, cp, sc,
          };
        }
      }
      return best;
    }
    const upperBound = (s, bf, rt) => choose(rt, bf.f + s.g, s.pt + maxSnapPoint, s.it + maxSnapItem).sc;
    // Whether set s (best leader bf, bound table `bound`) can enter a full top list whose last deck is `kd`: its bound
    // must reach kd's payoff, and pass it unless it has more power (ties go to power). With combo breaks (one level of
    // the others' total) it must also reach it in expectation over the play's shares on some chart of `list`, at the
    // set's bound skill rates `sk` (the optimistic table plays every chart at its best share: with 2 breaks 6% above the
    // mean, which let half the sets of event 3 through for nothing).
    const canEnter = (s, bf, bound, list, sk, kd) => {
      let ub = upperBound(s, bf, bound);
      if (ub >= kd.score && stochastic && !oppLevels) ub = Math.min(ub, upperBound(s, bf, rankTable(list, sk, false, true)));
      return ub > kd.score || (ub === kd.score && bf.f + s.g > kd.power);
    };

    // Points with pair gains (pairOf: Gekisou support skills, rough snap skills): a snap assignment's gains differ by chart,
    // so each assignment the snap DP keeps plays a rank table of its own (pairTable). The DP ranks a pairing by its gain
    // averaged over the charts (`supportMeans`): a random song keeps the assignments no other beats in that mean, power and bonuses (few
    // sets are evaluated there); a chosen song, which evaluates many sets, adds the mean to the snap power at `w` power
    // per unit of gain (`effectiveG`: a deck of power P on a chart of rate r scores P * (r + x), so P / r with the set's
    // power bound and mean rate), which keeps the DP as small as without support skills. Either may drop an assignment
    // that would have won on the chart that sets the rank, so this is approximate (in the cases checked, the top deck
    // of a random song lost up to 0.7% of its payoff with effectiveG and none with the means). The score objective plays
    // one chart per group and keeps (power, gain) pairs exactly. `px`: {list (charts), idx (their chartList indices),
    // skill (the set's skill rates on them, or null), rate (their mean no-skill plus skill rate)}.
    const pairsOn = (list, idx, skill) => {
      let r = 0;
      list.forEach((c, i) => (r += c.perPower + (skill ? skill[i] : 0)));
      return { list, idx, skill, rate: r / list.length };
    };
    // `only` (or null): the snaps whose entries the caller reads; the others may be NaN (not computed yet). The snap DP
    // reads few of them at each of its many Just profiles.
    const supportMeanCache = new WeakMap(); // chart indices -> profile -> member -> {row (entries fixed once computed), all}
    const supportMeans = (members, idx, prof = null, only = null) => {
      const g = boostOf(members);
      let byG = supportMeanCache.get(idx);
      if (!byG) supportMeanCache.set(idx, byG = new Map());
      const key = (g ? g.key : "") + (prof ? "#" + prof.key : "");
      let byV = byG.get(key);
      if (!byV) byG.set(key, byV = new Map());
      return members.map((v) => {
        let e = byV.get(v);
        if (!e) byV.set(v, e = { row: new Float64Array(snaps.length).fill(NaN), all: false });
        if (e.all) return e.row;
        for (const j of only || snaps.keys()) {
          if (!Number.isNaN(e.row[j])) continue;
          let x = 0;
          if (gkSup && randomSong) {
            const a = supOf(v, j, g, prof), b = regularPair(v, j);
            if (a && b) {
              for (let i = 0; i < idx.length; i++) x += a[idx[i]] + b[idx[i]];
            } else {
              const r = a || b;
              if (r) for (let i = 0; i < idx.length; i++) x += r[idx[i]];
            }
          } else if (gkSup) {
            const entry = supportEntry(v, j, prof);
            const b = regularPair(v, j);
            for (const ci of idx) x += pairGainAt(entry, b, g, ci);
          } else {
            const sup = pairOf(v, j, g, prof);
            if (sup) for (const ci of idx) x += sup[ci];
          }
          e.row[j] = x / idx.length;
        }
        if (!only) e.all = true;
        return e.row;
      });
    };
    const effectiveG = (members, G, idx, w) => supportMeans(members, idx).map((row, i) => row.map((x, j) => G[i][j] + w * x));
    const pickPower = (G, pick) => {
      let g = 0;
      for (let p = pick; p; p = p.prev) g += G[p.i][p.j];
      return g;
    };
    // The pair gains of the snaps `pick` (snapStates) gives `members` (slot by slot), on each chart of idx; with a Just
    // profile at it, plus what it gives the members (`d`, jw.delta). `g`: the members' boost profile.
    const pairSum = (members, pick, idx, prof = null, d = prof ? jw.delta(prof, members) : null, g = boostOf(members)) => {
      const out = new Float64Array(idx.length);
      for (let p = pick; p; p = p.prev) {
        // A single song needs only a few indices. Shared teams reuse the
        // current support vector across many picks, adding regular gains here.
        if (gkSup) {
          const v = members[p.i];
          const b = regularPair(v, p.j);
          if (!randomSong) {
            const e = supportEntry(v, p.j, prof);
            for (let k = 0; k < idx.length; k++) out[k] += pairGainAt(e, b, g, idx[k]);
            continue;
          }
          const sup = supOf(v, p.j, g, prof);
          if (sup && b) {
            for (let k = 0; k < idx.length; k++) out[k] += sup[idx[k]] + b[idx[k]];
          } else {
            const a = sup || b;
            if (a) for (let k = 0; k < idx.length; k++) out[k] += a[idx[k]];
          }
          continue;
        }
        const sup = pairOf(members[p.i], p.j, g, prof);
        if (sup) for (let c = 0; c < idx.length; c++) out[c] += sup[idx[c]];
      }
      if (d) for (let c = 0; c < idx.length; c++) out[c] += d[idx[c]];
      correctPairs(members, pick, idx, out, prof);
      return out;
    };
    // `x`: pairSum's result when computed already (added to).
    const pairTable = (px, members, pick, prof = null, x = pairSum(members, pick, px.idx, prof)) => {
      if (px.skill) for (let c = 0; c < x.length; c++) x[c] += px.skill[c];
      return rankTable(px.list, x, false);
    };
    // The snap DP's states for `order` worth a rank table of their own (pairTable), as {st, p (snap power), x
    // (pairSum)}. The payoff rises with power, bonuses and the pair gain on each chart, so a state another matches or
    // beats in all of them is never better; it is dropped when that other also has more power or comes first, the ties
    // evaluate keeps. With Just windows the DP keeps a front per profile, ~490 states per set on the user's roster, of
    // which this keeps ~33.
    const pairFront = (states, G, order, px, basePower) => {
      const g = boostOf(order);
      const ds = new Map(); // profile -> what it gives the members on px's charts (as jw.delta)
      const L = [];
      for (let n = 0; n < states.length; n++) {
        const st = states[n], p = pickPower(G, st.pick);
        if (px.need && basePower + p < px.minPower) continue;
        const x = pairSum(order, st.pick, px.idx, st.prof, null, g);
        if (st.prof) {
          if (!ds.has(st.prof)) ds.set(st.prof, Float64Array.from(px.idx, (i) => jw.deltaAt(st.prof, order, i)));
          const d = ds.get(st.prof);
          for (let c = 0; c < x.length; c++) x[c] += d[c];
        }
        if (px.need && !px.list.some((c, i) =>
          (basePower + p) * (c.perPower + (x[i] + px.skill[i])) * shares(c).max >= px.need[i])) continue;
        L.push({ st, n, p, x });
      }
      L.sort((a, b) => b.p - a.p || a.n - b.n);
      const kept = [];
      for (const a of L) {
        const beaten = kept.some((k) => k.st.pt >= a.st.pt && k.st.it >= a.st.it && (k.p > a.p || k.n < a.n) && k.x.every((v, c) => v >= a.x[c]));
        if (!beaten) kept.push(a);
      }
      return kept.sort((a, b) => a.n - b.n);
    };
    // The gain per unit of power of a deck's pairs on chart c from `of` (supOf: Gekisou support skills; roughOf), at
    // Just profile prof.
    const deckSupport = (members, snapObjs, c, of, prof = null) => {
      const ci = chartIdx.get(c);
      const g = boostOf(members);
      let x = 0;
      members.forEach((v, i) => {
        const j = snapObjs[i] ? snaps.indexOf(snapObjs[i]) : -1;
        const sup = j >= 0 ? of(v, j, g, prof) : null;
        // Fixed formations on an alternate difficulty need the measured
        // snap rate too. The assignment search adds this in snapRatesOf.
        const measured = of === pairOf && snapSkill && j >= 0 ? snapXOf(v)[ci][j] : 0;
        x += measured + (sup ? sup[ci] : 0);
        if (great && prof && (of === great.gain || of === pairOf)) x -= great.fewer(v, j, jw.btOf(prof))?.[ci] || 0;
      });
      if (conversions && (of === great.gain || of === pairOf)) {
        x += conversions.adjustment(members, snapObjs.map((s) => snaps.indexOf(s)), ci);
      }
      return x;
    };
    // The snap DP's Just windows (snapStates' jd) for members `order`, slot by slot, or null. `Xof(prof)`: X at a profile
    // (score objective; null in points, whose pairTable plays the pairs at the deck's profile); `lohi`: [lo, hi] (jd);
    // `play` (score objective, or null): {value, lin, floor} (jd).
    const winSlotCache = new WeakMap();
    const justDP = (order, Xof, lohi, play = null) => {
      if (!jw.on || !order.some((v) => v.gekisouSkillId)) return null;
      const cache = new Map();
      const his = new Map();
      const jd = {
        wins: (i, j) => jw.wins(order[i], j),
        add: jw.add,
        // A second conversion pass can admit more snaps than the first one.
        // Refill missing entries when the DP changes the eligible list.
        Xof: Xof ? (prof, only = null) => {
          let e = cache.get(prof);
          if (!e || (e.only && e.only !== only)) cache.set(prof, e = { only, rows: Xof(prof, only) });
          return e.rows;
        } : null,
        lo: lohi ? lohi[0] : null,
        hi: lohi ? lohi[1] : null,
        anyWin: jw.isWin,
        slotCache: winSlotCache,
        value: play ? play.value : null,
        lin: play ? play.lin : null,
        floor: play && play.floor !== undefined ? play.floor : -Infinity,
        // Per slot and snap, the larger of X and X at the strongest profile n of these members' windows make.
        hiOf: play && Xof ? (n) => {
          if (!his.has(n)) his.set(n, loHi(jd.Xof(null), jd.Xof(jw.top(order, n)))[1]);
          return his.get(n);
        } : null,
      };
      return jd;
    };
    // The Just profile of members `order` with snap views `snapObjs` (slot by slot), or null.
    const deckProf = (order, snapObjs) => {
      let p = null;
      if (!jw.on) return p;
      order.forEach((v, i) => {
        const j = snapObjs[i] ? snaps.indexOf(snapObjs[i]) : -1;
        const w = j >= 0 ? jw.wins(v, j) : null;
        if (w) p = jw.add(p, w);
      });
      return p;
    };
    // Per slot, the least and most of rows X and Y, snap by snap (justDP's lohi).
    const loHi = (X, Y) => [X.map((r, i) => r.map((x, j) => Math.min(x, Y[i][j]))), X.map((r, i) => r.map((x, j) => Math.max(x, Y[i][j])))];

    // The first pass uses independent conversion ceilings. If one survives,
    // rerun with each attainable shared budget: a snap that appeared to be
    // dominated by two overlapping converters can win after settlement.
    const assignments = (order, G, X, jd, idx, weight, random = false) => {
      const solve = (g, x, profile, fixed) => snapStates(g, snapPoint, snapItem, snaps.length, x, snapSlotCache, profile,
        restrict ? restrict(order, fixed) : fixed);
      const first = solve(G, X, jd, null);
      if (!conversions || !idx.some(conversions.active)) return first;
      const usesCombo = (st) => {
        for (let p = st.pick; p; p = p.prev) if (conversions.special.includes(p.j)) return true;
        return false;
      };
      if (!first.some(usesCombo)) return first;
      // Multi-song means already approximate the per-chart frontier. Crossing
      // every COMBO subset with every JUST profile is expensive; keep the
      // optimistic converter candidates plus a pass without converters. Both
      // are settled at the actual shared budget on each individual chart.
      if (random && jd && idx.length > 1) {
        const { fixed } = conversions.branches(order, idx, weight).next().value;
        return solve(G, X, jd, fixed).concat(first.filter(usesCombo));
      }
      const out = [];
      for (const { fixed, delta } of conversions.branches(order, idx, weight)) {
        const adjusted = new WeakMap();
        const add = (rows) => {
          if (!delta || !rows) return rows;
          if (!adjusted.has(rows)) adjusted.set(rows, rows.map((r, i) => r.map((x, j) => x + delta[i][j])));
          return adjusted.get(rows);
        };
        const profile = jd && X && delta ? {
          ...jd, lo: add(jd.lo), hi: add(jd.hi),
          Xof: (prof, only) => add(jd.Xof(prof, only)),
          hiOf: jd.hiOf ? (n) => add(jd.hiOf(n)) : null,
        } : jd;
        const states = solve(X ? G : add(G), add(X), profile, fixed);
        for (const st of states) out.push(st);
      }
      return out;
    };

    // The exact best deck of a member set: leader from bestF, snaps from the slot-mask DP. `Xm` (score objective, or
    // null): the deck's boost profile (and Just profile) -> member view -> pair rates per snap on rt's chart. `px`
    // (points with Gekisou support, or null): see pairTable. `floor`: with Just windows in the score objective, null when
    // the set cannot reach it (twoPhase).
    function evaluate(s, bf, rt, music, Xm, px, floor = -Infinity) {
      evaluated++;
      const order = s.vs.slice();
      [order[bf.leader], order[LEADER_SLOT]] = [order[LEADER_SLOT], order[bf.leader]];
      const G = order.map((v) => Gm.get(v));
      const g = Xm ? boostOf(order) : null;
      const xm = Xm ? Xm(g) : null;
      const X = xm ? order.map((v) => xm.get(v)) : null;
      const Gd = px ? effectiveG(order, G, px.idx, (bf.f + s.g) / px.rate) : G;
      const xAt = (prof) => {
        const x = Xm(g, prof);
        return order.map((v) => x.get(v));
      };
      const ci = Xm ? chartIdx.get(rt.best) : -1;
      const deltas = new Map();
      const dOf = (prof) => {
        if (!prof) return 0;
        if (!deltas.has(prof)) deltas.set(prof, jw.deltaAt(prof, order, ci));
        return deltas.get(prof);
      };
      // choose's score: (F + P) (rate + share x).
      const sh = Xm ? shares(rt.best).mean : 0;
      const play = Xm ? {
        value: (st) => choose(rt, bf.f + st.power, s.pt, s.it, st.x + dOf(st.prof) - fewerGreats(order, st.pick, ci, st.prof)).sc,
        lin: (prof) => ({ a: bf.f, b: rt.rate.get(rt.best) / sh + dOf(prof), c: sh }),
        floor,
      } : null;
      // Windows change only JUST charts: a deck playing none carries no profile.
      const onJust = jw.on && (Xm ? jw.isJust[ci] : px ? px.idx.some((i) => jw.isJust[i]) : false);
      const jd = onJust ? justDP(order, Xm ? xAt : null, Xm ? loHi(X, xAt(jw.top(allCand, 5))) : null, play) : null;
      if (jd && px?.windowCounts && !conversions && !restrict) jd.windowCounts = px.windowCounts;
      let best = null;
      const states = assignments(order, Gd, X, jd, px ? px.idx : [ci], () => px ? (bf.f + s.g) / (px.rate * px.idx.length) : 1);
      for (const { st, p, x } of px && jd ? pairFront(states, G, order, px, bf.f) : states.map((st) => ({ st }))) {
        const power = bf.f + (px ? (p !== undefined ? p : pickPower(G, st.pick)) : st.power);
        const pb = s.pt + st.pt;
        const ib = s.it + st.it;
        const t = px ? pairTable(px, order, st.pick, st.prof, x) : rt;
        const v = choose(t, power, pb, ib, Xm ? st.x + dOf(st.prof) - fewerGreats(order, st.pick, ci, st.prof) : 0);
        if (!best || v.sc > best.sc || (v.sc === best.sc && power > best.power)) best = { ...v, power, pb, ib, st, t, prof: st.prof };
      }
      if (!best) return null;
      const snapObjs = pickToSnaps(best.st.pick).map((j) => (j === null ? null : snaps[j]));
      return deckOf(order, snapObjs, best, best.t, music);
    }
    // The deck of members `order` (leader in LEADER_SLOT) and `snapObjs` playing `best` (a `choose` result with the
    // deck's power, pb and ib) on table rt.
    function deckOf(order, snapObjs, best, rt, music) {
      const deck = {
        members: order,
        snaps: snapObjs,
        power: best.power,
        displayPower: Math.floor(best.power),
        rank: best.rank,
        rankName: RANK_NAMES[best.rank] || String(best.rank),
        chart: best.chart,
        needPower: best.needPower,
        needDisplayPower: Math.ceil(best.needPower),
        pointBonus: best.pb,
        itemBonus: best.ib,
        points: Math.round(best.points),
        items: Math.round(best.items),
        cp: best.cp === undefined ? cpOf(best.rank) : Math.round(best.cp),
        cpPoints: (best.cp === undefined ? cpOf(best.rank) : best.cp) * cpValue,
        score: best.sc,
        music,
      };
      if (protection?.limit) deck.breakLimit = protection.actual(order, snapObjs);
      if (best.dist) {
        deck.expectedPoints = best.points;
        deck.rankChance = best.chance;
        deck.rankDist = best.dist.map(([r, p]) => ({ rank: r, rankName: RANK_NAMES[r] || String(r), p }));
      }
      // Pair rates (score objective): their score per unit of power, with the play's share.
      const snapRate = (best.x || 0) * shares(best.chart).mean;
      // Next rank: on any chart of the table per live, on the same chart per minute.
      if (scoreMode) {
        const nx = best.chart.thresholds.filter(([r]) => r > best.rank).sort((a, b) => a[0] - b[0])[0];
        if (nx) {
          deck.nextRank = nx[0];
          deck.nextRankName = RANK_NAMES[nx[0]];
          deck.nextNeedDisplayPower = Math.ceil(nx[1] / (rt.rate.get(best.chart) + snapRate));
        }
      }
      const nextRank = rt.rankList.slice().reverse().find((r) => r > best.rank);
      if (nextRank) {
        let need = rt.need.get(nextRank).power;
        if (perMinute) {
          const th = ownThresholds(best.chart).find((x) => x[0] === nextRank);
          need = th ? Math.ceil(th[1] / rt.rate.get(best.chart)) : null;
        }
        if (need !== null) {
          deck.nextRank = nextRank;
          deck.nextRankName = RANK_NAMES[nextRank];
          deck.nextNeedDisplayPower = Math.ceil(need);
        }
      }
      if (perMinute) deck.minutes = minutesOf(best.chart);
      deck.scoreRate = rt.rate.get(best.chart) + snapRate;
      deck.accuracy = shares(best.chart).mean;
      deck.estScore = Math.floor(best.power * deck.scoreRate);
      deck.baseScore = Math.floor(best.power * deck.chart.perPower * deck.accuracy);
      // Just windows: what they add to the chart's rate and the members' skills (`justScore`; the pairs' share is in
      // theirs), and the Just rate they give in the chart's JUST ranges.
      const prof = best.prof || null;
      const dj = prof ? jw.deltaAt(prof, order, chartIdx.get(best.chart)) : 0;
      if (prof) {
        deck.justWindows = prof.wins.map(([sec, f]) => ({ sec: Number.isFinite(sec) ? sec : null, f }));
        const jr = jw.btOf(prof).justRanges.get(best.chart.scoreId) || [];
        let n = 0;
        let jsum = 0;
        jr.forEach(([J, , , seg]) => {
          if (!seg || !(J > 0)) return;
          n += J;
          jsum += J * segmentMean(seg);
        });
        if (n > 0) deck.justRate = jsum / n;
        deck.justScore = Math.floor(best.power * dj * deck.accuracy);
      }
      // Snaps' Gekisou support skills apart from their (non-Gekisou) snap skills; in points they are in rt's rates.
      const sup = gkSup ? deckSupport(order, snapObjs, best.chart, supOf, prof) : 0;
      if (best.x) deck.snapScore = Math.floor(best.power * Math.max(0, best.x - sup - dj) * deck.accuracy);
      if (roughSnaps) {
        deck.snapScore = Math.floor(best.power * deckSupport(order, snapObjs, best.chart, roughOf) * deck.accuracy);
        deck.snapRough = !measuredPts;
      }
      if (gkSup) deck.gekisouSupportScore = Math.floor(best.power * sup * deck.accuracy);
      if (bt) {
        // Without the windows' share, which justScore holds.
        const g = order.reduce((a, v) => a + gekisouSkillRate(m, battle, bt, v, best.chart.scoreId, input.gekisouLevels), 0);
        deck.gekisouScore = Math.floor(best.power * g * deck.accuracy);
      }
      if (great && deck.accuracy > 0) {
        const ci = chartIdx.get(best.chart);
        const snapLoss = pairLoss ? deckSupport(order, snapObjs, best.chart, pairLoss) : 0;
        const lost = snapLoss + order.reduce((a, v) => a + great.loss(v, ci, prof ? jw.btOf(prof) : bt), 0);
        if (roughSnaps && snapLoss) deck.snapScore -= Math.round(best.power * snapLoss * deck.accuracy);
        const recovered = great.hasPairs ? deckSupport(order, snapObjs, best.chart, great.gain, prof) : 0;
        // Search already includes the adjustment in the rate. Replay samples are all
        // Perfect and shared across accuracies, so carry the relative change to settlement.
        const raw = deck.scoreRate - (recovered - lost) * deck.accuracy;
        if (raw > 0 && raw !== deck.scoreRate) {
          deck.greatScale = deck.scoreRate / raw;
          deck.accuracy *= deck.greatScale;
        }
        if (recovered) {
          deck.greatScore = Math.floor(best.power * recovered * shares(best.chart).mean);
          if (roughSnaps) deck.snapScore += deck.greatScore;
        }
      }
      if (deck.breakLimit) {
        // Attribute the restored base-note score to the snap. The remaining skill
        // gains are already measured at the deck's protected combo multiplier.
        const sid = best.chart.scoreId;
        if (!unprotectedShare.has(sid)) unprotectedShare.set(sid, accuracyFactor(m, sid, accuracy));
        const base = Math.floor(best.power * deck.chart.perPower * unprotectedShare.get(sid));
        deck.breakScore = deck.baseScore - base;
        deck.baseScore = base;
        deck.snapScore = (deck.snapScore || 0) + deck.breakScore;
      }
      if (mrank) mrank.apply(deck, order, best.chart);
      return deck;
    }

    // Replay candidates keep the formation fixed while comparing allowed charts of the same song. This is opt-in:
    // ordinary searches retain their original result shape and chart selection. Never re-search a narrowed roster
    // here: that would change chart-dependent pruning and could move the leader or snap assignments.
    function withChartCandidates(d) {
      if (input.chartCandidateMargin === undefined) return d;
      const prof = deckProf(d.members, d.snaps);
      const candidates = chartList.filter((c) => c.musicId === d.chart.musicId).map((c) => {
        if (c.scoreId === d.chart.scoreId) return d;
        const skill = d.members.reduce((n, v) => n + skillRateOf(v, c), 0);
        const pair = (pairX ? deckSupport(d.members, d.snaps, c, pairOf, prof) : 0) + (prof ? jw.deltaAt(prof, d.members, chartIdx.get(c)) : 0);
        const rt = rankTable([c], [skill + (scoreMode ? 0 : pair)], false);
        const v = choose(rt, d.power, d.pointBonus, d.itemBonus, scoreMode ? pair : 0);
        return deckOf(d.members, d.snaps, { ...v, power: d.power, pb: d.pointBonus, ib: d.itemBonus, prof }, rt, d.music);
      });
      if (input.arena) return { ...d, chartCandidates: candidates };
      // Payoff has wide plateaus: several much lower-scoring charts can pay the same estimated rank. Use expected
      // own score to keep nearby difficulties, always retaining choose's original (important with combo breaks).
      const floor = Math.max(...candidates.map((c) => c.estScore)) * (1 - input.chartCandidateMargin);
      return { ...d, chartCandidates: candidates.filter((c) => c === d || c.estScore >= floor) };
    }

    // Live skill score per unit of power of each candidate on each chart of `list`; a set adds its five. The bound takes,
    // per chart, the five largest gains of any candidates.
    // With Gekisou, a member's Gekisou skill adds its own gain (whatever the performance order).
    // With pair rates (snap skills, Gekisou support skills), a bound also adds each member's best snap pairing: a set's
    // at its own boost profile (`setBound`), `maxSkill` at the largest. `snapRates(c, g)` gives member view -> rates per
    // snap on chart c in a deck of boost profile g.
    function skillRates(list) {
      // A boost profile usually needs only the rows of the lineups that
      // generated it. Avoid retaining the entire roster for each profile.
      const listIdx = list.map((c) => chartIdx.get(c));
      const skillOf = new Map();
      if (sw) {
        for (const v of allCand) {
          const rates = skillsOf.get(v);
          const a = Float64Array.from(listIdx, (i) => rates[i]);
          if (a.some((x) => x !== 0)) skillOf.set(v, a);
        }
      }
      // Pair rates per chart of list (member view -> rates per snap) in a deck of boost profile g; bounds take gMax.
      const profileKeys = new Map();
      const profileKey = (g) => {
        if (!g) return "";
        if (randomSong) return g.key;
        // Different skill combinations often give exactly the same boosts on these charts (e.g. LUCK skills on
        // an all-COMBO chart). Only those numeric boosts feed the pair rates; share rows/bounds for equal vectors.
        if (!profileKeys.has(g)) profileKeys.set(g, JSON.stringify(listIdx.map((i) => [g.rush[i], g.combo[0][i], g.combo[1][i]])));
        return profileKeys.get(g);
      };
      const ratesAt = new Map();
      const snapRatesAt = (g, prof = null) => {
        const gk = profileKey(g) + (prof ? "#" + prof.key : "");
        if (!ratesAt.has(gk)) {
          // Per-song room queries can visit many window and boost profiles,
          // each for a small subset of the roster. Build their rows on demand.
          if (!scoreMode && !(oppLevels && !randomSong)) {
            const byChart = list.map(() => new Map());
            for (const v of allCand) snapRatesOf(v, listIdx, g, prof).forEach((r, k) => byChart[k].set(v, r));
            ratesAt.set(gk, byChart);
            return byChart;
          }
          // A profile usually belongs to only a few member sets. Materialising every candidate's rows here made
          // per-song searches spend most of their time on pairings they never read.
          const byV = new Map();
          const byChart = list.map((_, k) => ({ get(v) {
            if (!byV.has(v)) byV.set(v, snapRatesOf(v, listIdx, g, prof));
            return byV.get(v)[k];
          } }));
          ratesAt.set(gk, byChart);
        }
        return ratesAt.get(gk);
      };
      // Member view -> skill rates plus the best pairing per chart, in a deck of boost profile g.
      const boundAt = new Map();
      const boundsAt = (g) => {
        const gk = profileKey(g);
        if (!boundAt.has(gk)) {
          const byV = new Map();
          const out = { get(v) {
            if (!byV.has(v)) {
              const a = Float64Array.from(skillOf.get(v) || new Float64Array(list.length));
              const best = bestPairOf(v, g);
              for (let i = 0; i < a.length; i++) a[i] += best[listIdx[i]];
              byV.set(v, a);
            }
            return byV.get(v);
          } };
          boundAt.set(gk, out);
        }
        return boundAt.get(gk);
      };
      const bounds = pairX ? boundsAt(gMax) : skillOf;
      const wk = windowBounds(list, listIdx);
      const anySkill = pairX || bounds.size > 0 || !!wk;
      const maxSkill = new Float64Array(list.length);
      if (anySkill) {
        const all = pairX ? allCand.map((v) => bounds.get(v)) : [...bounds.values()];
        for (let i = 0; i < list.length; i++) {
          const top = all.map((a) => a[i]).sort((a, b) => b - a);
          for (let k = 0; k < 5 && k < top.length; k++) maxSkill[i] += top[k];
        }
        if (wk) wk.raiseAll(maxSkill);
      }
      const sum = (of) => (vs) => {
        const a = new Float64Array(list.length);
        for (const v of vs) {
          const x = of.get(v);
          if (x) for (let i = 0; i < a.length; i++) a[i] += x[i];
        }
        return a;
      };
      const snapRates = pairX ? (c, g = null, prof = null) => snapRatesAt(g, prof)[list.indexOf(c)] : null;
      // `coarse`: with Just windows, wk.raiseCoarse (a looser bound, cheaper).
      const raised = (of, vs, g, coarse = false) => {
        const a = sum(of)(vs);
        if (wk) (coarse ? wk.raiseCoarse : wk.raise)(a, vs, g);
        return a;
      };
      const setBound = !pairX ? (vs) => raised(skillOf, vs, null) : scoreMode
        ? (vs, g = boostOf(vs), coarse = false) => raised(boundsAt(g), vs, g, coarse)
        : (vs) => {
            // Use maxSkill's boost ceiling for initial screening. In the
            // shared-team search canReachWithPairs checks the real boost.
            const g = oppLevels && !perMinute && (!randomSong || (!great && !restrict)) ? gMax : boostOf(vs);
            return raised(boundsAt(g), vs, g);
          };
      return { anySkill, maxSkill, setSkill: sum(skillOf), setBound, snapRates, profileKey, wk };
    }

    // Just windows in bounds, on the JUST charts of `list` (null without any): a deck with k window snaps plays at most
    // the strongest profile k of them make (prof[k] = jw.top(allCand, k)), so the chart's rate and its members' skills
    // gain at most what that profile gives (`dp`, `ds`), its other snaps pair at most at the larger of no windows and
    // that profile (`pn`), and the k window slots hold window snaps (`pw`: the best one beside a member that takes a
    // window). Bounds take the best k (k = 0 is the bound without windows).
    function windowBounds(list, listIdx) {
      if (!jw.on) return null;
      const jl = [];
      list.forEach((_, i) => jw.isJust[listIdx[i]] && jl.push(i));
      if (!jl.length) return null;
      const K = 5;
      const prof = [null];
      for (let k = 1; k <= K; k++) prof.push(jw.top(allCand, k));
      const dp = prof.map((p) => {
        const a = new Float64Array(list.length);
        if (p) for (const i of jl) a[i] = Math.max(0, jw.btOf(p).perPower.get(list[i].scoreId) - list[i].perPower);
        return a;
      });
      const dsCache = new Map(); // member -> per k rates on list
      const ds = (v, k) => {
        if (!dsCache.has(v)) {
          const z = jw.skillAt(null, v);
          dsCache.set(v, prof.map((p) => {
            const a = new Float64Array(list.length);
            if (p) {
              const t = jw.skillAt(p, v);
              for (const i of jl) a[i] = Math.max(0, t[listIdx[i]] - z[listIdx[i]]);
            }
            return a;
          }));
        }
        return dsCache.get(v)[k];
      };
      // Its rows read the JUST charts of list only.
      const subJ = { cache: new Map(), idx: jl.map((i) => listIdx[i]) };
      const pn = (v, g, k) => bestPairOf(v, g, prof[k], null, subJ);
      // The window snaps beside v (as bestPairOf's `only`), or null when v takes none.
      const hosts = new Map();
      const hostOf = (v) => {
        if (!hosts.has(v)) {
          const set = new Set();
          for (let j = 0; j < snaps.length; j++) if (jw.wins(v, j)) set.add(j);
          set.key = "w" + [...set].join(",");
          hosts.set(v, set.size ? set : null);
        }
        return hosts.get(v);
      };
      const pw = (v, g) => (hostOf(v) ? bestPairOf(v, g, null, hostOf(v)) : null);
      // Per boost profile and member, per k and chart of list: its skills and best pairing at prof[k] (`s`), and what
      // taking its best window snap instead costs (`d`, null when it takes none). Only the JUST charts are read, so boost
      // profiles equal there share them.
      const rowsAt = new Map();
      const jKeys = new Map();
      const jKey = (g) => {
        if (!g) return "";
        if (!jKeys.has(g)) jKeys.set(g, JSON.stringify(jl.map((i) => [g.rush[listIdx[i]], g.combo[0][listIdx[i]], g.combo[1][listIdx[i]]])));
        return jKeys.get(g);
      };
      const rowsOf = (v, g) => {
        const key = jKey(g);
        if (!rowsAt.has(key)) rowsAt.set(key, new Map());
        const byV = rowsAt.get(key);
        if (!byV.has(v)) {
          const L = list.length;
          const s = new Float64Array((K + 1) * L);
          const w = pw(v, g);
          const d = w ? new Float64Array((K + 1) * L) : null;
          const z = jw.skillAt(null, v);
          // `e`: per m and chart, the most s plus what a negative cost gives back, over k = 1..m (raiseCoarse).
          const e = new Float64Array((K + 1) * L).fill(-Infinity);
          for (let k = 1; k <= K; k++) {
            const p = pn(v, g, k);
            const x = ds(v, k);
            for (const i of jl) {
              const ci = listIdx[i];
              const o = k * L + i;
              s[o] = z[ci] + x[i] + p[ci];
              if (d) d[o] = p[ci] - w[ci];
              e[o] = Math.max(e[o - L], s[o] + (d ? Math.max(0, -d[o]) : 0));
            }
          }
          byV.set(v, { s, d, e });
        }
        return byV.get(v);
      };
      // dp's most over k = 1..m, per m and chart.
      const dpUpTo = dp.map(() => new Float64Array(list.length).fill(-Infinity));
      for (let k = 1; k <= K; k++) for (const i of jl) dpUpTo[k][i] = Math.max(dpUpTo[k - 1][i], dp[k][i]);
      // a[i] (a set's bound without windows on chart i of list) raised to the best k for members vs, boost profile g.
      const raise = (a, vs, g) => {
        const L = list.length;
        const rows = vs.map((v) => rowsOf(v, g));
        const hosts = rows.filter((r) => r.d);
        const nh = Math.min(K, hosts.length);
        if (!nh) return;
        const [a0, a1, a2, a3, a4] = rows;
        const [c0, c1, c2, c3, c4] = hosts.map((r) => r.d);
        for (const i of jl) {
          let best = a[i];
          for (let k = 1; k <= nh; k++) {
            const o = k * L + i;
            const z = dp[k][i] + a0.s[o] + a1.s[o] + a2.s[o] + a3.s[o] + a4.s[o];
            // Negate each cost so the k smallest are subtracted in order.
            const s = scoreBounds.addBest(z, k, -c0[o], c1 ? -c1[o] : -Infinity,
              c2 ? -c2[o] : -Infinity, c3 ? -c3[o] : -Infinity, c4 ? -c4[o] : -Infinity);
            if (s > best) best = s;
          }
          a[i] = best;
        }
      };
      // At least raise's a, cheaper: the k smallest costs take back at most the hosts' negative ones, so with m the
      // most window snaps the hosts allow, each k's sum is at most dp's most plus each member's `e` over k = 1..m.
      const raiseCoarse = (a, vs, g) => {
        const L = list.length;
        const rows = vs.map((v) => rowsOf(v, g));
        const m = Math.min(K, rows.filter((r) => r.d).length);
        if (!m) return;
        const o = m * L;
        for (const i of jl) {
          let s = dpUpTo[m][i];
          for (const r of rows) s += r.e[o + i];
          // Leave room for raise's other summation order.
          s += Math.abs(s) * 1e-12;
          if (s > a[i]) a[i] = s;
        }
      };
      // maxSkill raised: the best k of the five largest skills, the 5 - k largest pairings and the k best window snaps
      // of any candidates (at the largest boost profile).
      const raiseAll = (a) => {
        const topSum = (xs, n) => xs.sort((x, y) => y - x).slice(0, n).reduce((x, y) => x + y, 0);
        for (const i of jl) {
          const ci = listIdx[i];
          const hostsW = allCand.filter((v) => hostOf(v)).map((v) => pw(v, gMax)[ci]);
          for (let k = 1; k <= K && k <= hostsW.length; k++) {
            const s = dp[k][i] + topSum(allCand.map((v) => jw.skillAt(null, v)[ci] + ds(v, k)[i]), 5) +
              topSum(allCand.map((v) => pn(v, gMax, k)[ci]), 5 - k) + topSum(hostsW.slice(), k);
            if (s > a[i]) a[i] = s;
          }
        }
      };
      // For one set (refine): the strongest profile k windows beside its members vs make, and what it gives the chart's
      // rate and their skills (`d`, per chart of list), each at least 0.
      const dpAt = new Map();
      const setAt = (vs, k) => {
        const p = jw.top(vs, k);
        if (!dpAt.has(p)) {
          const a = new Float64Array(list.length);
          for (const i of jl) a[i] = Math.max(0, jw.btOf(p).perPower.get(list[i].scoreId) - list[i].perPower);
          dpAt.set(p, a);
        }
        const d = Float64Array.from(dpAt.get(p));
        for (const v of vs) {
          const t = jw.skillAt(p, v);
          const z = jw.skillAt(null, v);
          for (const i of jl) d[i] += Math.max(0, t[listIdx[i]] - z[listIdx[i]]);
        }
        return { prof: p, d };
      };
      return { jl, K, prof, dp, ds, raise, raiseCoarse, raiseAll, hostOf, setAt };
    }

    // Combine power and skill ceilings before materialising a set's own boost lineup. The scale
    // affects only the tightness of the bound. Final scoring uses the selected deck on each song.
    // One mandatory non-window snap must replace an ordinary pairing. Pass
    // its eligible members to the initial bounds, before the assignment DP.
    const reserved = (() => {
      if (!restrict) return null;
      const fixed = restrict(allCand);
      const index = fixed.required.findIndex((req, j) => req && !(jw.on && allCand.some((v) => jw.winRow(v)[j])));
      return index < 0 ? null : { index, allowed: fixed.allowed.map((row) => row[index]) };
    })();
    function boundOptions(sk, chart, index, power, skills) {
      const ci = chartIdx.get(chart);
      const scale = (chart.perPower + sk.maxSkill[index]) / Math.max(1, power);
      if (!(scale > 0 && Number.isFinite(scale))) return null;
      const windows = sk.wk && jw.isJust[ci] ? sk.wk : null;
      return {
        cards: allCand, setV, power: (v) => Gm.get(v), scale, share: shares(chart).mean, reserved,
        rate: chart.perPower, skill: Float64Array.from(skills, (row) => row[index]),
        pairs: (type, k) => sk.snapRates(chart, ceilings[type], k ? windows.prof[k] : null), windows, index,
        boostMask: (v) => (v.luckGauge ? 1 : 0) | (comboData && v.comboCount ? 2 : 0),
      };
    }
    const maxSnapPower = (s) => {
      const o = 5 * s;
      return gOf[setV[o]] + gOf[setV[o + 1]] + gOf[setV[o + 2]] + gOf[setV[o + 3]] + gOf[setV[o + 4]];
    };
    let evaluated = 0;
    if (randomSong) return scoreMode ? randomScoreSearch() : randomSongSearch();

    // The score objective on a random song: decks by the mean expected score over the songs, each played on one chart
    // (the one scoring most with the roster's five best skills, as scoreScope with margin 0). One leader and one snap
    // assignment serve every song; the power varies by song group (music type and tag bonuses), skill and pair rates by
    // chart. Sets are visited in the order of a cheap bound (the best skills of any five candidates on each chart), then
    // bounded by their own skills and best pairings, and evaluated exactly: per leader kept (one another matches or
    // beats in every song group is dropped) and per snap assignment the DP keeps in power and the pairs' mean rate.
    // That mean weighs each chart by its play share and the leader's F there, so the DP can drop an assignment that the
    // exact sum would have preferred by a rounding of the songs' bonuses.
    function randomScoreSearch() {
      const top5 = chartList.map((c, i) => {
        const r = members.map((v) => skillsOf.get(v)[i]).sort((a, b) => b - a);
        return r.slice(0, 5).reduce((a, b) => a + b, 0);
      });
      const pickBy = new Map();
      chartList.forEach((c, i) => {
        const r = (c.perPower + top5[i]) * shares(c).mean;
        const cur = pickBy.get(c.musicId);
        if (!cur || r > cur.r) pickBy.set(c.musicId, { c, r });
      });
      const list = [...pickBy.values()].map((x) => x.c);
      const nS = list.length;
      const w = list.map((c) => shares(c).mean);
      const wBase = w;
      const gKey = new Map();
      const gl = [];
      const gOf = new Int32Array(nS);
      list.forEach((c, k) => {
        const mv = musicView(m, c.musicId, input.arena && input.arena.musicType);
        const key = mv.musicType + "|" + mv.tags.join(",");
        if (!gKey.has(key)) {
          gKey.set(key, gl.length);
          gl.push({ music: mv, fNo: Int32Array.from(allCand, (v) => slotF(m, v, [0, 0, 0], mv, ctx)) });
        }
        gOf[k] = gKey.get(key);
      });
      const nG = gl.length;
      const sk = skillRates(list);
      const powB = (g, s) => {
        const o = s * 5;
        const f = gl[g].fNo;
        return setSU[s] + f[setV[o]] + f[setV[o + 1]] + f[setV[o + 2]] + f[setV[o + 3]] + f[setV[o + 4]];
      };
      // Cheap bound: sum over groups of W_g * powB(g, s), W_g the group's charts' best rates (weighted by play share).
      // Ranked by mission pt (mrank): each song's score times the set's K there (kAll), at most its cap.
      const listIdx = list.map((c) => chartIdx.get(c));
      const kAll = mrank ? (vs) => mrank.all(vs, listIdx) : null;
      const Wg = new Float64Array(nG);
      list.forEach((c, k) => (Wg[gOf[k]] += w[k] * (mrank ? mrank.cap[chartIdx.get(c)] : 1) * (c.perPower + (sk.anySkill ? sk.maxSkill[k] : 0))));
      const Wtot = Wg.reduce((a, b) => a + b, 0);
      const h = Float64Array.from(allCand, (_, vi) => {
        let x = 0;
        for (let g = 0; g < nG; g++) x += Wg[g] * gl[g].fNo[vi];
        return x;
      });
      const cheap = new Float64Array(nSets);
      let lo = Infinity;
      let hi = -Infinity;
      for (let s = 0; s < nSets; s++) {
        const o = s * 5;
        const x = setSU[s] * Wtot + h[setV[o]] + h[setV[o + 1]] + h[setV[o + 2]] + h[setV[o + 3]] + h[setV[o + 4]];
        cheap[s] = x;
        if (x < lo) lo = x;
        if (x > hi) hi = x;
      }
      const NB = 4096;
      const bw = (hi - lo) / NB || 1;
      const binOf = (x) => Math.min(NB - 1, Math.max(0, Math.floor((x - lo) / bw)));
      const start = new Int32Array(NB + 1);
      const bmax = new Float64Array(NB).fill(-Infinity);
      for (let s = 0; s < nSets; s++) {
        const b = binOf(cheap[s]);
        start[b + 1]++;
        if (cheap[s] > bmax[b]) bmax[b] = cheap[s];
      }
      for (let b = 0; b < NB; b++) start[b + 1] += start[b];
      const fill = start.slice(0, NB);
      const order = new Int32Array(nSets);
      for (let s = 0; s < nSets; s++) order[fill[binOf(cheap[s])]++] = s;
      const setVs = (s) => [0, 1, 2, 3, 4].map((i) => allCand[setV[s * 5 + i]]);
      const firstBound = (() => {
        if (!ceilings || !sk.snapRates) return null;
        const skills = allCand.map((v) => sk.setSkill([v]));
        const opts = list.map((c, k) => boundOptions(sk, c, k, hi / Wtot, skills));
        const caps = mrank ? mrank.roomCaps(listIdx) : null;
        if (opts.some((row) => !row) || (mrank && !caps)) return null;
        opts.forEach((row, k) => { row.basePower = gl[gOf[k]].fNo; });
        const bound = scoreBounds.roomBound(opts, caps);
        return (s) => bound(s, setSU[s] - maxSnapPower(s));
      })();
      // A set's own bound: its skills and each member's best pairing (at its boost profile) at its power bound per group.
      // `coarse`: with Just windows, the cheaper and looser window bound (raiseCoarse): sets go to the heap with it and get
      // the exact one when they reach the top (with every card owned, 1 in 8 did).
      const ubOf = (s, coarse = false) => {
        const vs = setVs(s);
        const b = sk.anySkill ? sk.setBound(vs, coarse ? gMax : setBoost(s, vs), coarse && !!sk.wk) : null;
        const pg = new Float64Array(nG);
        for (let g = 0; g < nG; g++) pg[g] = powB(g, s);
        const K = kAll ? kAll(vs) : null;
        let x = 0;
        for (let k = 0; k < nS; k++) x += w[k] * (K ? K[k] : 1) * pg[gOf[k]] * (list[k].perPower + (b ? b[k] : 0));
        return x;
      };
      // Pair sums of a snap assignment on each chart (xr[k]: member view -> rates per snap).
      const pairSums = (vs, pick, xr, prof) => {
        const xs = new Float64Array(nS);
        if (!xr) return xs;
        for (let p = pick; p; p = p.prev) {
          const v = vs[p.i];
          for (let k = 0; k < nS; k++) xs[k] += xr[k].get(v)[p.j];
        }
        correctPairs(vs, pick, listIdx, xs, prof);
        return xs;
      };
      const ratesOf = (vs, prof = null) => (sk.snapRates ? list.map((c) => sk.snapRates(c, boostOf(vs), prof)) : null);
      // A tighter bound for a set ubOf could not rule out, where each snap goes to one slot (ubOf gives every member its
      // best pairing): a deck of power F + P plays sum_k w_k (F_k + P) (c_k + x_k), with F_k at most the set's leader term
      // bound (Fb), P at most the best snap per slot (Pmax) and x_k the pairs' rates, so it is at most sum_k w_k Fb_k c_k
      // plus the best assignment of weights C G[i][j] + sum_k w_k (Fb_k + Pmax) X_k[i][j] (bestAssignment). The pair part
      // comes from wRatesOf: per member, R[j][G] is the weighted sum for snap j on group G, R[j][nG] the
      // total over groups. A measured snap skill has the same chart rates for all pairs with the same key.
      const column = weightedPairs(listIdx, gOf, nG, w, sk.wk ? sk.wk.jl : []);
      const measured = new Map();
      const byMember = new Map();
      const measuredOf = (v) => {
        if (!byMember.has(v)) {
          const xs = snapXOf(v);
          byMember.set(v, snaps.map((_, j) => {
            const key = xs && snapKeys.get(v)[j];
            if (!key) return null;
            if (!measured.has(key)) measured.set(key, Float64Array.from(xs, (row) => row[j]));
            return measured.get(key);
          }));
        }
        return byMember.get(v);
      };
      const wRates = new Map();
      const wRatesOf = (v, g, kk) => {
        // Random-room profiles are already interned by their numeric rates.
        if (!wRates.has(g)) wRates.set(g, []);
        const byK = wRates.get(g);
        const byV = byK[kk] || (byK[kk] = new Map());
        if (!byV.has(v)) {
          const lo = sourcesOf(v, g);
          const hi = kk > 0 ? sourcesOf(v, g, sk.wk.prof[kk]) : lo;
          const columns = measuredOf(v).map((x, j) => column(x, lo[j], hi[j]));
          // The first bound only scans totals. Keep those adjacent instead
          // of chasing a separate per-song-group column for every snap.
          byV.set(v, { columns, totals: sk.wk ? Float64Array.from(columns, (r) => r[nG]) : null });
        }
        return byV.get(v);
      };
      // What the strongest k windows give the charts' rates (wk.dp) and each member's skills (wk.ds), summed per song
      // group with the weights w (index k nG + G): refine's terms per k without a pass over the songs.
      const nK = sk.wk ? sk.wk.K + 1 : 1;
      const dpG = new Float64Array(nK * nG);
      if (sk.wk) for (let kk = 1; kk < nK; kk++) for (let k = 0; k < nS; k++) dpG[kk * nG + gOf[k]] += w[k] * sk.wk.dp[kk][k];
      const dsGs = new Map();
      const dsG = (v) => {
        if (!dsGs.has(v)) {
          const a = new Float64Array(nK * nG);
          for (let kk = 1; kk < nK; kk++) {
            const d = sk.wk.ds(v, kk);
            for (let k = 0; k < nS; k++) a[kk * nG + gOf[k]] += w[k] * d[k];
          }
          dsGs.set(v, a);
        }
        return dsGs.get(v);
      };
      // Refinement goes one number of window snaps at a time (refineStep), in the order of a cheap bound (the assignment
      // bound of assignmentBoundK, every group's power at the largest): a set's key is the largest of the bounds done and
      // the cheap bound of the next (refineKey), so a set that falls behind costs no more DPs. No more window snaps than
      // members that take one; without windows, one step. The state keeps per step [k, base, C, cheap bound].
      const refineCtx = (s) => {
        const vs = setVs(s);
        let pMax = 0;
        for (const v of vs) pMax += bestG.get(v);
        const fb = new Float64Array(nG);
        for (let g = 0; g < nG; g++) fb[g] = powB(g, s) - pMax;
        return { vs, pMax, fb, profile: setBoost(s, vs), win: sk.wk ? vs.map((v) => jw.winRow(v)) : null };
      };
      // Both assignment bounds consume their weights synchronously. Only
      // scalar bounds survive in the heap, so five scratch rows suffice.
      const weights = Array.from({ length: 5 }, () => new Float64Array(snaps.length));
      const refineStart = (s) => {
        const { vs, pMax, fb, profile, win } = refineCtx(s);
        const fixed = restrict?.(vs);
        const skill = sk.anySkill ? sk.setSkill(vs) : null;
        const nJ = snaps.length;
        const wk = sk.wk;
        let fMax = 0;
        for (let g = 0; g < nG; g++) fMax = Math.max(fMax, fb[g]);
        let base0 = 0;
        let C0 = 0;
        for (let k = 0; k < nS; k++) {
          const c = list[k].perPower + (skill ? skill[k] : 0);
          base0 += w[k] * fb[gOf[k]] * c;
          C0 += w[k] * c;
        }
        const hosts = wk ? Math.min(wk.K, vs.filter((v) => wk.hostOf(v)).length) : 0;
        const ds = wk ? vs.map(dsG) : null;
        const cand = [];
        for (let kk = 0; kk <= hosts; kk++) {
          let base = base0;
          let C = C0;
          if (kk > 0) {
            for (let G = 0; G < nG; G++) {
              let d = dpG[kk * nG + G];
              for (const a of ds) d += a[kk * nG + G];
              base += fb[G] * d;
              C += d;
            }
          }
          let ub = Infinity;
          if (wk) {
            for (let i = 0; i < vs.length; i++) {
              const v = vs[i], row = weights[i], g = Gm.get(v);
              const totals = sk.snapRates ? wRatesOf(v, profile, kk).totals : null;
              for (let j = 0; j < nJ; j++) row[j] = C * g[j] + (totals ? (fMax + pMax) * totals[j] : 0);
            }
            ub = base + assignmentBoundK(weights, nJ, win, kk, fixed);
            if (ub === -Infinity) continue;
          }
          cand.push([kk, base, C, ub]);
        }
        cand.sort((a, b) => b[3] - a[3]);
        return { cand: Float64Array.from(cand.flat()), n: cand.length, i: 0, out: -Infinity };
      };
      const refineKey = (r) => Math.max(r.out, r.i < r.n ? r.cand[r.i * 4 + 3] : -Infinity);
      const refineStep = (s, r, th) => {
        const o = 4 * r.i++;
        const kk = r.cand[o];
        const base = r.cand[o + 1];
        const C = r.cand[o + 2];
        if (r.cand[o + 3] < Math.max(r.out, th)) return;
        const { vs, pMax, fb, profile, win } = refineCtx(s);
        const fixed = restrict?.(vs);
        const nJ = snaps.length;
        const wk = sk.wk;
        const W = weights;
        for (let i = 0; i < vs.length; i++) {
          const v = vs[i], row = W[i], g = Gm.get(v);
          for (let j = 0; j < nJ; j++) row[j] = C * g[j];
          if (sk.snapRates) {
            const R = wRatesOf(v, profile, kk).columns;
            for (let G = 0; G <= nG; G++) {
              const f = G < nG ? fb[G] : pMax;
              for (let j = 0; j < nJ; j++) row[j] += f * R[j][G];
            }
          }
        }
        if (wk && base + assignmentBoundK(W, nJ, win, kk, fixed) < Math.max(r.out, th)) return;
        const x = base + (wk ? bestAssignmentK(W, nJ, win, kk, fixed) : bestAssignment(W, nJ, fixed));
        if (x > r.out) r.out = x;
      };

      // refine's bounds play every song at the set's largest K (all their terms are at least 0).
      const kMaxOf = (s) => (kAll ? Math.max(...kAll(setVs(s))) : 1);

      function exact(s) {
        evaluated++;
        const o = s * 5;
        const vs = setVs(s);
        // Ranked by mission pt, each song's weight times the set's K there.
        const w = kAll ? (() => {
          const K = kAll(vs);
          return Float64Array.from(wBase, (x, k) => x * K[k]);
        })() : wBase;
        const skill = sk.anySkill ? sk.setSkill(vs) : null;
        const leads = [];
        for (let L = 0; L < 5; L++) {
          const li = setV[o + L];
          const lorder = vs.slice();
          [lorder[L], lorder[LEADER_SLOT]] = [lorder[LEADER_SLOT], lorder[L]];
          let lt = 0;
          if (simpleAt[li]) for (let i = 0; i < 5; i++) lt += LT[li * N + setV[o + i]];
          const f = new Float64Array(nG);
          gl.forEach((g, gi) => {
            if (simpleAt[li]) {
              f[gi] = lt;
              for (let i = 0; i < 5; i++) f[gi] += g.fNo[setV[o + i]];
            } else {
              const lead = leaderBonuses(m, lorder, LEADER_SLOT, g.music);
              lorder.forEach((v, i) => (f[gi] += slotF(m, v, lead[i], g.music, ctx)));
            }
          });
          leads.push({ L, f });
        }
        const geq = (a, b) => a.f.every((x, g) => x >= b.f[g]);
        const kept = leads.filter((a, i) => !leads.some((b, j) => j !== i && geq(b, a) && (j < i || !geq(a, b))));
        const G = vs.map((v) => Gm.get(v));
        const xr = ratesOf(vs);
        // The DP's pair rates: each chart's weighted by its play share and the first leader's F there.
        const f0 = kept[0].f;
        const weighted = (rates) => vs.map((v) => {
          const row = new Float64Array(snaps.length);
          for (let k = 0; k < nS; k++) {
            const r = rates[k].get(v);
            const wk = w[k] * f0[gOf[k]];
            for (let j = 0; j < row.length; j++) row[j] += wk * r[j];
          }
          return row;
        });
        const X = xr ? weighted(xr) : null;
        // With Just windows, pairs at each deck's profile, and what the profile gives the members (jw.delta).
        const xrAt = new Map();
        const ratesAt = (prof) => {
          if (!prof) return xr;
          if (!xrAt.has(prof)) xrAt.set(prof, ratesOf(vs, prof));
          return xrAt.get(prof);
        };
        // The payoff of a deck of DP state st with leader ld.
        const xsOf = (st) => {
          const xs = pairSums(vs, st.pick, ratesAt(st.prof), st.prof);
          if (st.prof) {
            const d = jw.delta(st.prof, vs);
            for (let k = 0; k < nS; k++) xs[k] += d[listIdx[k]];
          }
          return xs;
        };
        const sumOf = (ld, power, xs) => {
          let sum = 0;
          for (let k = 0; k < nS; k++) sum += w[k] * (ld.f[gOf[k]] + power) * (list[k].perPower + (skill ? skill[k] : 0) + xs[k]);
          return sum;
        };
        // With Just windows, profiles the DP plays one by one, bounded from the DP's rates x (each chart's weighted by its
        // play share and f0; all rates at least 0): a leader's payoff, sum_k w_k (f_k + P)(r_k + x_k) with r_k the
        // chart's rate at the profile, is at most (a + P)(S + x / f0min) with a the largest f of any leader and
        // S = sum_k w_k r_k.
        let play = null;
        if (xr && jw.on) {
          const a = Math.max(...kept.map((ld) => Math.max(...ld.f)));
          const f0min = Math.min(...f0);
          play = {
            value: (st) => {
              const xs = xsOf(st);
              return Math.max(...kept.map((ld) => sumOf(ld, st.power, xs)));
            },
            lin: (prof) => {
              const d = prof ? jw.delta(prof, vs) : null;
              let S = 0;
              for (let k = 0; k < nS; k++) S += w[k] * (list[k].perPower + (skill ? skill[k] : 0) + (d ? d[listIdx[k]] : 0));
              return { a, b: S * f0min, c: 1 / f0min };
            },
          };
        }
        const jd = xr ? justDP(vs, (prof) => weighted(ratesAt(prof)), jw.on ? loHi(X, weighted(ratesOf(vs, jw.top(allCand, 5)))) : null, play) : null;
        let best = null;
        for (const st of assignments(vs, G, X, jd, listIdx, (k) => w[k] * f0[gOf[k]], true)) {
          const xs = xsOf(st);
          for (const ld of kept) {
            const sum = sumOf(ld, st.power, xs);
            if (!best || sum > best.sum || (sum === best.sum && st.power > best.g)) best = { sum, st, g: st.power, ld, xs };
          }
        }
        return best ? { s, vs, best } : null;
      }

      const found = [];
      const threshold = () => (found.length >= topK ? slack(found[topK - 1].best.sum) : -Infinity);
      const coarse = firstBound || (sk.wk || gMax ? (s) => ubOf(s, true) : null);
      const refine = {
        start: (s) => Object.assign(refineStart(s), { k: kMaxOf(s) }),
        done: (r) => r.i >= r.n,
        step: (s, r, th) => refineStep(s, r, th / r.k),
        key: (r) => refineKey(r) * r.k,
      };
      scoreBounds.walk(Heap, { start, max: bmax, order }, setEnum, 1, coarse, ubOf, refine, threshold, (s) => {
        const r = exact(s);
        if (!r) return;
        r.e = setEnum ? setEnum[s] : s;
        found.push(r);
        found.sort((p, q) => q.best.sum - p.best.sum || p.e - q.e);
        if (found.length > topK) found.length = topK;
      });

      // A found set as a deck: the mean expected score over the songs and the power the multiplayer formation screen
      // shows (no song, so no music bonus); `perSong` holds the deck on each song.
      const build = (r) => {
        const { best, vs } = r;
        const lorder = vs.slice();
        const snapObjs = pickToSnaps(best.st.pick).map((j) => (j === null ? null : snaps[j]));
        const L = best.ld.L;
        [lorder[L], lorder[LEADER_SLOT]] = [lorder[LEADER_SLOT], lorder[L]];
        [snapObjs[L], snapObjs[LEADER_SLOT]] = [snapObjs[LEADER_SLOT], snapObjs[L]];
        const skill = sk.anySkill ? sk.setSkill(vs) : null;
        const perSong = list.map((c, k) => {
          const power = best.ld.f[gOf[k]] + best.g;
          const rt = rankTable([c], skill ? [skill[k]] : null, false);
          const v = choose(rt, power, 0, 0, best.xs[k]);
          return deckOf(lorder, snapObjs, { ...v, power, pb: 0, ib: 0, prof: best.st.prof }, rt, gl[gOf[k]].music);
        });
        const power = deckPower(m, lorder, snapObjs, null, ctx);
        const mean = (f) => perSong.reduce((a, d) => a + (f(d) || 0), 0) / nS;
        const deck = {
          members: lorder,
          snaps: snapObjs,
          power,
          displayPower: Math.floor(power),
          random: true,
          songCount: nS,
          rank: null,
          rankName: "—",
          chart: null,
          pointBonus: 0,
          itemBonus: 0,
          points: 0,
          items: 0,
          cp: 0,
          cpPoints: 0,
          score: best.sum / nS,
          estScore: Math.round(mean((d) => d.estScore)),
          baseScore: Math.round(mean((d) => d.baseScore)),
          snapScore: Math.round(mean((d) => d.snapScore)),
          accuracy: mean((d) => d.accuracy),
        };
        if (bt) deck.gekisouScore = Math.round(mean((d) => d.gekisouScore));
        if (gkSup) deck.gekisouSupportScore = Math.round(mean((d) => d.gekisouSupportScore));
        if (mrank && perSong.some((d) => d.comboRank)) deck.comboRankScore = Math.round(mean((d) => d.comboRankScore));
        if (perSong.some((d) => d.greatScore)) deck.greatScore = Math.round(mean((d) => d.greatScore || 0));
        if (perSong[0]?.breakLimit) {
          deck.breakLimit = perSong[0].breakLimit;
          deck.breakScore = Math.round(mean((d) => d.breakScore));
        }
        justSummary(deck, perSong, best.st.prof);
        perSong.sort((a, b2) => b2.score - a.score || b2.power - a.power);
        return { deck, perSong: perSong.map(withChartCandidates) };
      };
      const built = found.map(build);
      return {
        results: built.map((x) => x.deck),
        songs: input.compareSongs && built.length ? built[0].perSong : [],
        perSong: built.map((x) => x.perSong),
        random: true,
        rate,
        gekisou: bt ? gekisouOut(bt) : null,
        payoff: pay,
        ctx,
        stats: { sets: nSets, evaluated, groups: nG, songs: nS, ms: Date.now() - t0 },
      };
    }

    // A random-song deck's Just windows from its songs' decks (perSong): the windows, their mean score and the mean Just
    // rate over the songs with a JUST range.
    function justSummary(deck, perSong, prof) {
      if (!prof) return;
      deck.justWindows = perSong[0].justWindows;
      deck.justScore = Math.round(perSong.reduce((a, d) => a + (d.justScore || 0), 0) / perSong.length);
      const withJust = perSong.filter((d) => d.justRate !== undefined);
      if (withJust.length) deck.justRate = withJust.reduce((a, d) => a + d.justRate, 0) / withJust.length;
    }

    // A public room plays a song drawn at random (直接開始, or a draw among the players' picks): the deck is set
    // before the song is known, so decks are ranked by the mean payoff over the songs, each played on its best allowed
    // chart. One leader and one snap assignment serve every song; the power varies by song group (music type and tag
    // bonuses). Bounds use, per group, a step table of how many songs reach each rank at each power level.
    function randomSongSearch() {
      const gl = [...groups.values()];
      const nG = gl.length;
      const chartIdx = new Map(chartList.map((c, i) => [c, i]));
      const songList = [];
      gl.forEach((g, gi) => {
        const byMusic = new Map();
        for (const c of g.charts) {
          if (!byMusic.has(c.musicId)) byMusic.set(c.musicId, []);
          byMusic.get(c.musicId).push(c);
        }
        for (const list of byMusic.values()) songList.push({ g: gi, list, idx: list.map((c) => chartIdx.get(c)) });
      });
      const nSongs = songList.length;
      if (oppLevels) for (const so of songList) {
        so.room = roomOf(so.list[0]);
        so.maxShares = so.list.map((c) => shares(c).max);
        so.fixedShares = so.list.every((c) => shares(c).det) ? so.list.map((c) => shares(c).q[0]) : null;
      }
      const sk = skillRates(chartList);
      const allIdx = Int32Array.from(chartList, (_, i) => i);
      const pick = (a, so) => (a ? Float64Array.from(so.idx, (i) => a[i]) : null);
      const tablesOf = (skill, optimistic) => songList.map((so) => rankTable(so.list, pick(skill, so), optimistic));
      const boundT = tablesOf(sk.anySkill ? sk.maxSkill : null, stochastic);
      let meanNoSkill = null;
      let RMAX = 1;
      for (const t of boundT) for (const r of t.mix ? mixSubs(t).flatMap((x) => x.rankList) : t.rankList) RMAX = Math.max(RMAX, r + 1);
      // A bound table's payoff with `vals` (payoff by rank) at power p (mix tables: weighted over the others' levels).
      const valAt = (t, vals, p) => (t.mix ? mixVal(t, vals, p) : vals[t.rankFor(p)]);
      // Payoff of each rank with bonuses pb/ib, indexed by rank.
      const values = (pb, ib) => {
        const out = new Float64Array(RMAX);
        for (let r = 0; r < RMAX; r++) {
          out[r] = scoreOf(eventPoints(pb, rate, pay.points.get(r) || 0), eventItems(pay.items.get(r) || 0, ib, rate), r);
        }
        return out;
      };
      // Per group: power levels P (a power p is in level l when P[l - 1] <= p < P[l]) and cnt[l * RMAX + r], the songs
      // the bound tables put at rank r in level l.
      const steps = gl.map((g, gi) => {
        const ks = [];
        songList.forEach((so, k) => so.g === gi && ks.push(k));
        const ps = new Set();
        for (const k of ks) for (const t of boundT[k].mix ? mixSubs(boundT[k]) : [boundT[k]]) for (const n of t.need.values()) ps.add(n.power);
        const P = Float64Array.from(ps).sort();
        const cnt = new Float64Array((P.length + 1) * RMAX);
        for (const k of ks) {
          const t = boundT[k];
          for (let l = 0; l <= P.length; l++) {
            const p = l ? P[l - 1] : -Infinity;
            if (t.mix) for (const s of mixSubs(t)) cnt[l * RMAX + s.rankFor(p)] += s.w;
            else cnt[l * RMAX + t.rankFor(p)]++;
          }
        }
        const fNo = Int32Array.from(allCand, (v) => slotF(m, v, [0, 0, 0], g.music, ctx));
        return { P, cnt, fNo };
      });
      const levelOf = (P, p) => {
        let a = 0;
        let b = P.length;
        while (a < b) {
          const mid = (a + b) >> 1;
          if (P[mid] <= p) a = mid + 1;
          else b = mid;
        }
        return a;
      };
      // Per group, the summed payoff of its songs at each level.
      const levelVals = (pb, ib) => {
        const vals = values(pb, ib);
        return steps.map(({ P, cnt }) => {
          const lv = new Float64Array(P.length + 1);
          for (let l = 0; l <= P.length; l++) for (let r = 0; r < RMAX; r++) lv[l] += cnt[l * RMAX + r] * vals[r];
          return lv;
        });
      };
      // Song-independent bound on a set's power in group g (F without leader + setSU).
      const powBound = (g, s, { setSU, setV, offset }) => {
        s -= offset;
        const o = s * 5;
        const f = steps[g].fNo;
        return setSU[s] + f[setV[o]] + f[setV[o + 1]] + f[setV[o + 2]] + f[setV[o + 3]] + f[setV[o + 4]];
      };
      const bMax = new Float64Array(nG * B).fill(-Infinity);
      for (let g = 0; g < nG; g++) {
        if (useBucketDP) {
          bMax.set(bucketMax(steps[g].fNo), g * B);
          continue;
        }
        for (let b = 0; b < B; b++) {
          for (let s = bStart[b]; s < bEnd[b]; s++) {
            const p = powBound(g, s, setsData);
            if (p > bMax[g * B + b]) bMax[g * B + b] = p;
          }
        }
      }
      // Sums over songs in a different order: a bound may fall a rounding error short of the exact payoff.

      // The others unknown (oppLevels): a song's payoff straight from its charts' thresholds per level, without tables
      // (build() makes the tables of the decks found). `x`: per chartList chart the rate added to perPower, or null;
      // `p` the power, `V` the payoff by rank. oppUb bounds it (each level on its own chart, at the best play share);
      // oppSong is chooseExpected's arithmetic, one chart for every level.
      // Thresholds are shared by all charts of the song. With one share per chart, the highest score
      // gives the best rank at every opponent level, including for the optimistic bound.
      const bestScore = (so, x, p, q) => {
        let best = -Infinity;
        for (let i = 0; i < so.list.length; i++) {
          const y = p * (so.list[i].perPower + (x ? x[so.idx[i]] : 0)) * q[i];
          if (y > best) best = y;
        }
        return best;
      };
      const oppUb = (so, x, p, V) => so.room.payoff(bestScore(so, x, p, so.maxShares), V, true);
      const oppSong = (so, x, p, V) => {
        if (so.fixedShares) return so.room.payoff(bestScore(so, x, p, so.fixedShares), V, false);
        let best = -Infinity;
        so.list.forEach((c, i) => {
          const s0 = p * (c.perPower + (x ? x[so.idx[i]] : 0));
          const q = shares(c).q;
          const th = levelThresholds(c);
          let v = 0;
          for (let j = 0; j < th.length; j++) {
            let above = 0;
            for (const [r, req] of th[j]) {
              const P = Math.max(above, req <= 0 ? 1 : survive(q, req / s0));
              if (P > above) v += oppLevels[j][1] * (P - above) * V[r];
              above = P;
            }
          }
          if (v > best) best = v;
        });
        return best;
      };

      // With imperfect play, a small conversion estimate can tip a threshold. Give replay
      // a second snap assignment for the leading group without displacing another member set.
      const compareSnaps = input.compareSnapAlternative && great?.hasPairs;
      // A room's payoff is monotone in the score on each chart. Tighten
      // the independent power and rate bounds with ONE distinct assignment
      // for both terms. For any k > 0, P*R <= (k*P + R)^2/(4*k).
      // As in roomCanEnter, a deck with n JUST snaps is bounded by the
      // strongest n windows. Different charts may still use different snaps.
      const weights = oppLevels && pairPts && !great && !restrict
        ? Array.from({ length: 5 }, () => new Float64Array(snaps.length)) : null;
      const remaining = new Float64Array(nSongs + 1);
      // Cache one row per member, window ceiling and chart. Many lineups
      // give identical boosts on that chart even when they differ elsewhere.
      // Overwrite the row on a miss so memory is independent of lineup count.
      const fullRows = new Map();
      // Any positive scale gives an upper bound. Use the first lineup's
      // scale per chart so later lineups can reuse each slot's rankings.
      const referenceScale = new Float64Array(chartList.length);
      const solveRanked = rankedSolver(snaps.length);
      const choices = Array(5);
      // Reuse per-card linear bounds across lineups. In this first
      // pass every slot may use its favourite snap on each chart.
      const loose = [];
      const bestOf = new WeakMap();
      const ceilingRow = (v, prof, ci, dest) => {
        const row = sourcesOf(v, gMax, prof);
        for (let j = 0; j < row.length; j++) dest[j] = row[j] ? row[j][ci] : 0;
        return dest;
      };
      const lowRow = new Float64Array(snaps.length), highRow = lowRow.slice();
      const bucketLimits = [];
      const jointUpper = (s, data, vals, th, levels, left) => {
        let best = bestOf.get(data);
        if (!best) bestOf.set(data, best = scoreBounds.bestRate(data.setV));
        const pos = s - data.offset;
        let snapsPower = 0;
        for (let i = 0; i < 5; i++) snapsPower += gOf[data.setV[5 * pos + i]];
        // Replace one group's original heap bound at a time. The
        // untouched groups retain the very same optimistic rank sums.
        let total = 0, group = -1, power = 0;
        for (const so of songList) {
          if (so.g !== group) {
            if (total + left < slack(th)) return false;
            group = so.g;
            power = powBound(group, s, data);
            left -= levels[group][levelOf(steps[group].P, power)];
          }
          const f = power - snapsPower;
          let high = 0;
          for (let i = so.idx.length - 1; i >= 0; i--) {
            const ci = so.idx[i], c = so.list[i], share = so.maxShares[i];
            const rate = c.perPower + sk.maxSkill[ci];
            if (power * rate * share <= high) continue;
            let entry = loose[ci];
            if (!entry) {
              const scale = rate / power;
              if (!(scale > 0 && Number.isFinite(scale))) return true;
              const windows = sk.wk && jw.isJust[ci] ? sk.wk : null;
              const rows = roomPairRows(c, ci, ci, scale, windows, (prof) => ({
                get: (v) => ceilingRow(v, prof, ci, prof ? highRow : lowRow),
              }));
              entry = loose[ci] = { scale, rows };
            }
            const z = entry.scale * f + best(pos, entry.rows);
            high = Math.max(high, z * z * share / (4 * entry.scale));
          }
          total += so.room.payoff(high * (1 + 1e-9), vals, true);
        }
        return total >= th;
      };
      const pairCeiling = (v, prof, g, ci, ranked = false) => {
        let rows = fullRows.get(prof);
        if (!rows) fullRows.set(prof, rows = new Map());
        let member = rows.get(v);
        if (!member) {
          const base = snaps.map((_, j) => gkSup ? supportEntry(v, j, null) : null);
          const high = prof && gkSup ? snaps.map((_, j) => supportEntry(v, j, prof)) : base;
          const regular = snaps.map((_, j) => regularPair(v, j));
          rows.set(v, member = { base, high, regular, charts: [] });
        }
        const { base, high, regular } = member;
        const rush = g ? g.rush[ci] : 0;
        const a = g ? g.combo[0][ci] : 0, b = g ? g.combo[1][ci] : 0;
        let cached = member.charts[ci];
        if (!cached) {
          const row = new Float64Array(snaps.length);
          const dynamic = [];
          const boosted = (e) => e && (e.rush?.[ci] || e.combo[0]?.[ci] || e.combo[1]?.[ci]);
          for (let j = 0; j < row.length; j++) {
            if (boosted(base[j]) || boosted(high[j])) {
              dynamic.push(j);
              row[j] = -Infinity;
            } else {
              const x = pairGainAt(base[j], regular[j], null, ci);
              const y = high[j] === base[j] ? x : pairGainAt(high[j], regular[j], null, ci);
              row[j] = Math.max(0, x, y);
            }
          }
          // Resolve the sparse boost components once. The inner loop sees
          // many lineups, but a chart uses only a few rush/count skills.
          const terms = [];
          for (const j of dynamic) {
            for (const e of [base[j], high[j]]) {
              terms.push(e?.all[ci] || 0, e?.rush?.[ci] || 0, e?.combo[0]?.[ci] || 0, e?.combo[1]?.[ci] || 0);
            }
            terms.push(regular[j]?.[ci] || 0);
          }
          cached = member.charts[ci] = { row, dynamic, terms, fixed: null, choices: null, stale: true };
        }
        const { row, dynamic } = cached;
        const marks = sk.wk && jw.isJust[ci] ? jw.winRow(v) : null;
        // Rank the boost-independent snaps once. The other snaps can
        // displace them, but cannot promote the sixth fixed choice.
        if (ranked && !cached.fixed) {
          for (const j of dynamic) row[j] = -Infinity;
          cached.fixed = rankChoices(Gm.get(v), row, referenceScale[ci], marks);
          cached.rush = undefined;
        }
        if (dynamic.length && (cached.rush !== rush || cached.a !== a || cached.b !== b)) {
          const r = cached.terms;
          for (let t = 0; t < dynamic.length; t++) {
            const off = 9 * t;
            const x = r[off] + rush * r[off + 1] + a * r[off + 2] + b * r[off + 3];
            const y = r[off + 4] + rush * r[off + 5] + a * r[off + 6] + b * r[off + 7];
            row[dynamic[t]] = Math.max(0, Math.max(x, y) + r[off + 8]);
          }
          cached.rush = rush;
          cached.a = a;
          cached.b = b;
          cached.stale = true;
        }
        if (!ranked) return row;
        if (cached.stale) {
          cached.choices = rankChoices(Gm.get(v), row, referenceScale[ci], marks, cached.choices, dynamic, cached.fixed);
          cached.stale = false;
        }
        return cached.choices;
      };
      // A prefix fixes every window snap. Bound the remaining slots jointly
      // in power and skill. Refine each chart only if the cheaper bound
      // can improve a room rank on that song.
      const scales = new Float64Array(chartList.length);
      const tails = Array.from({ length: 32 }, () => new Float64Array(chartList.length));
      const heads = tails.map(() => new Float64Array(chartList.length));
      const counts = new Uint8Array(32);
      for (let m = 1; m < 32; m++) counts[m] = 1 + counts[m & (m - 1)];
      const splitPairs = weights && sk.wk && !maxSnapPoint;
      const comboSnap = splitPairs && snaps.map((s) => s.gekisouSupportSkills?.some(([id]) => gekisouSupportKind(m, id) === "combo"));
      // A shared formation has the same number a of active window pairs
      // and b of other COMBO snaps on every song. Relax snap uniqueness
      // and allow different cards to host them on each chart. Take the
      // best chart per song *before* summing for each fixed (a, b).
      const quotaRows = [];
      const quotaSum = new Float64Array(36), quotaHigh = new Float64Array(36), dp = new Float64Array(36);
      function quotaFits(s, data, vals, th) {
        const o = (s - data.offset) * 5, cards = data.setV;
        let snap = 0;
        for (let i = 0; i < 5; i++) snap += gOf[cards[o + i]];
        quotaSum.fill(0);
        for (const so of songList) {
          quotaHigh.fill(0);
          const p = powBound(so.g, s, data);
          for (let t = so.idx.length - 1; t >= 0; t--) {
            const ci = so.idx[t], c = so.list[t], share = so.maxShares[t];
            let entry = quotaRows[ci];
            if (!entry) {
              const scale = (c.perPower + sk.maxSkill[ci]) / p;
              if (!(scale > 0 && Number.isFinite(scale))) return true;
              const prof = jw.isJust[ci] ? sk.wk.prof[sk.wk.K] : null;
              const row = new Float64Array(3 * N);
              for (let i = 0; i < N; i++) {
                const v = allCand[i], power = Gm.get(v), win = jw.winRow(v);
                const x = sourcesOf(v, gMax), y = prof ? sourcesOf(v, gMax, prof) : x;
                for (let j = 0; j < snaps.length; j++) {
                  const index = 3 * i + (win[j] ? 2 : comboSnap[j] ? 1 : 0);
                  row[index] = Math.max(row[index], scale * power[j] + Math.max(0, x[j]?.[ci] || 0, y[j]?.[ci] || 0));
                }
              }
              entry = quotaRows[ci] = { row, scale };
            }
            const { row, scale } = entry;
            let base = c.perPower + scale * (p - snap);
            for (let i = 0; i < 5; i++) base += skillsOf.get(allCand[cards[o + i]])[ci];
            quotaGains(row, cards, o, dp);
            for (let a = 0; a <= 5; a++) {
              let z = base;
              if (a && jw.isJust[ci]) {
                z += sk.wk.dp[a][ci];
                for (let i = 0; i < 5; i++) z += sk.wk.ds(allCand[cards[o + i]], a)[ci];
              }
              for (let ix = 6 * a; ix <= 6 * a + 5 - a; ix++) {
                const r = z + dp[ix];
                quotaHigh[ix] = Math.max(quotaHigh[ix], r * r * share / (4 * scale));
              }
            }
          }
          for (let a = 0; a <= 5; a++) for (let ix = 6 * a; ix <= 6 * a + 5 - a; ix++) {
            quotaSum[ix] += so.room.payoff(quotaHigh[ix] * (1 + 1e-9), vals, true);
          }
        }
        return quotaSum.some((x) => x >= th);
      }
      const splitTails = splitPairs && tails.map((_, mask) =>
        Array.from({ length: counts[mask] + 1 }, () => new Float64Array(chartList.length)));
      function prepareTails(vs, G, gv, skill, bound, leader, power, rest, slotOk, windows) {
        const wk = sk.wk;
        const up = new Float64Array(6);
        const combo = rest.filter((j) => comboSnap[j]), other = rest.filter((j) => !comboSnap[j]);
        scales.fill(0);
        return (so, ci) => {
          const c = chartList[ci];
          const scale = (c.perPower + bound[ci]) / (leader.f[so.g] + power);
          const k = scales[ci] = scale > 0 && Number.isFinite(scale) ? scale : 1;
          const prof = jw.isJust[ci] ? wk.prof[wk.K] : null;
          const rates = vs.map((v) => pairCeiling(v, prof, gv, ci));
          const byMask = (columns) => {
            for (let i = 0; i < 5; i++) {
              const row = weights[i];
              for (let t = 0; t < columns.length; t++) {
                const j = columns[t];
                row[t] = slotOk[i][j] ? k * G[i][j] + rates[i][j] : 0;
              }
            }
            return assignmentByMask(weights, columns.length);
          };
          // A shared deck must allocate the same number of free slots to
          // COMBO snaps on every chart. Allow each chart to choose which
          // slots and which snaps, or to leave slots empty in either group.
          const bestA = byMask(combo), bestB = byMask(other), winBest = byMask(windows);
          // A window column need not activate on every member. Allow
          // any count up to the number of slots used by these columns.
          if (prof) for (let n = 1; n <= wk.K; n++) {
            let d = wk.dp[n][ci];
            for (const v of vs) d += wk.ds(v, n)[ci];
            up[n] = Math.max(up[n - 1], d);
          }
          for (let mask = 0; mask < 32; mask++) {
            const split = splitTails[mask];
            for (let n = 0; n <= counts[mask]; n++) split[n][ci] = 0;
            let best = 0;
            for (let a = mask; ; a = (a - 1) & mask) {
              const gain = bestA[a] + bestB[mask ^ a];
              const row = split[counts[a]];
              row[ci] = Math.max(row[ci], gain);
              best = Math.max(best, gain);
              if (!a) break;
            }
            for (let n = 0; n <= counts[mask]; n++) split[n][ci] += c.perPower + skill[ci];
            tails[mask][ci] = c.perPower + skill[ci] + best;
            heads[mask][ci] = winBest[mask] + (prof ? up[counts[mask]] : 0);
          }
        };
      }
      function canReachWithPairs(vs, power, skill, bound, kept, vals, th) {
        const gv = boostOf(vs);
        for (const ld of kept) {
          // Use the existing cheap bound for songs not yet refined. Keep a
          // margin for the different order of the suffix sums.
          for (let s = nSongs - 1; s >= 0; s--) {
            const so = songList[s];
            remaining[s] = remaining[s + 1] + oppUb(so, bound, ld.f[so.g] + power, vals);
          }
          let total = 0;
          for (let s = 0; s < nSongs; s++) {
            if (total + remaining[s] < slack(th)) break;
            const so = songList[s];
            const f = ld.f[so.g];
            let best = 0;
            // Try higher difficulties first. Crossing no room threshold
            // cannot improve the bound. The final chart order is unchanged.
            for (let i = so.idx.length - 1; i >= 0; i--) {
              const ci = so.idx[i], c = so.list[i];
              const rate = c.perPower + bound[ci];
              const k = referenceScale[ci] ||= rate / (f + power);
              if (!(k > 0 && Number.isFinite(k))) return true;
              const share = so.maxShares[i];
              const independent = (f + power) * rate * share;
              if (independent <= best) continue;
              const ceiling = so.room.at(independent * (1 + 1e-9));
              if (ceiling === so.room.at(best)) continue;
              const wk = sk.wk && jw.isJust[ci] ? sk.wk : null;
              let linear = -Infinity;
              for (let n = 0; n <= (wk ? wk.K : 0); n++) {
                let z = k * f + c.perPower + skill[ci] + (n ? wk.dp[n][ci] : 0);
                for (let t = 0; t < 5; t++) {
                  if (n) z += wk.ds(vs[t], n)[ci];
                  choices[t] = pairCeiling(vs[t], n ? wk.prof[n] : null, gv, ci, true);
                }
                const gain = solveRanked(choices, n, linear - z);
                linear = Math.max(linear, z + gain);
                // No other window count can cross a further rank threshold.
                if (wk && so.room.at(linear * linear / (4 * k) * share) === ceiling) break;
              }
              best = Math.max(best, Math.min(independent, linear * linear / (4 * k) * share));
            }
            // Leave room for the exact scoring path's summation order at a rank boundary.
            total += so.room.payoff(best + Math.abs(best) * 1e-9, vals, true);
          }
          if (total >= th) return true;
        }
        return false;
      }
      // The exact best deck of set s (sum of the payoff over the songs), or null when its own bound misses `th`.
      function exact(s, th, heapBound, seedOnly = false) {
        if (!seedOnly) evaluated++;
        const bk = bucketIdx(s);
        const data = bucketData(bk);
        const { setV, offset } = data;
        const o = (s - offset) * 5;
        const pt = bPt[bk];
        const it = bIt[bk];
        if (weights && gMax && th > -Infinity) {
          const { vals, levels } = bucketLimits[bk];
          if (!jointUpper(s, data, vals, th, levels, heapBound)) return null;
          if (splitPairs && !quotaFits(s, data, vals, th)) return null;
        }
        const vs = [0, 1, 2, 3, 4].map((i) => allCand[setV[o + i]]);
        const skill = sk.anySkill ? sk.setSkill(vs) : null;
        // With Gekisou support skills, the bound adds each member's best pairing and every snap assignment plays tables
        // of its own (as pairTable).
        const bound = pairPts ? sk.setBound(vs) : skill;
        const bndT = oppLevels ? null : bound ? tablesOf(bound, stochastic) : boundT;
        const meanT = oppLevels || pairPts ? null : !stochastic ? bndT : skill ? tablesOf(skill, false) : meanNoSkill || (meanNoSkill = tablesOf(null, false));
        if (bound && th > -Infinity) {
          const vals = values(pt + maxSnapPoint, it + maxSnapItem);
          const pb = gl.map((_, g) => powBound(g, s, data));
          let ub = 0;
          if (oppLevels) for (const so of songList) ub += oppUb(so, bound, pb[so.g], vals);
          else songList.forEach((so, k) => (ub += valAt(bndT[k], vals, pb[so.g])));
          if (ub < th) return null;
        }
        // Exact F per group for each leader; leaders another matches or beats in every group are dropped.
        const leads = [];
        for (let L = 0; L < 5; L++) {
          const li = setV[o + L];
          const order = vs.slice();
          [order[L], order[LEADER_SLOT]] = [order[LEADER_SLOT], order[L]];
          let lt = 0;
          if (simpleAt[li]) for (let i = 0; i < 5; i++) lt += LT[li * N + setV[o + i]];
          const f = new Float64Array(nG);
          gl.forEach((g, gi) => {
            if (simpleAt[li]) {
              f[gi] = lt;
              for (let i = 0; i < 5; i++) f[gi] += steps[gi].fNo[setV[o + i]];
            } else {
              const lead = leaderBonuses(m, order, LEADER_SLOT, g.music);
              order.forEach((v, i) => (f[gi] += slotF(m, v, lead[i], g.music, ctx)));
            }
          });
          leads.push({ L, f });
        }
        const geq = (a, b) => a.f.every((x, g) => x >= b.f[g]);
        const kept = leads.filter((a, i) => !leads.some((b, j) => j !== i && geq(b, a) && (j < i || !geq(a, b))));
        const G = vs.map((v) => Gm.get(v));
        // A public-room formation keeps the same leader, power contribution
        // and bonuses on every song. First allow every pairing its optimistic
        // skill rates, but require the power and bonuses to be attainable
        // together with distinct snaps. No window profiles are needed for
        // this bound. Keep the original assignment walk for all survivors.
        let snapPower;
        if (oppLevels && pairPts && th > -Infinity) {
          const byItem = new Map();
          const reaches = (power, point, item) => {
            let vals = byItem.get(item);
            if (!vals) {
              vals = values(pt + point, it + item);
              if (!maxSnapPoint) byItem.set(item, vals);
            }
            for (const ld of kept) {
              let sum = 0;
              for (const so of songList) sum += oppUb(so, bound, ld.f[so.g] + power, vals);
              if (sum >= th) return true;
            }
            return false;
          };
          snapPower = bestAssignment(G, snaps.length);
          if (!reaches(snapPower, maxSnapPoint, maxSnapItem)) return null;
          if ((maxSnapPoint || maxSnapItem) && !snapStates(G, snapPoint, snapItem, snaps.length, null, snapSlotCache)
            .some((st) => reaches(st.power, st.pt, st.it))) return null;
          if (weights && !canReachWithPairs(vs, snapPower, skill, bound, kept,
            values(pt + maxSnapPoint, it + maxSnapItem), th)) return null;
        }
        let best = null;
        let alternative = null;
        const retain = (sum, st, ld, pb, ib, x, T) => {
          const g = st.power;
          if (!best || sum > best.sum || (sum === best.sum && g > best.g)) {
            if (compareSnaps && best && st !== best.st) alternative = best;
            best = { sum, st, g, ld, pb, ib, x, T };
          } else if (compareSnaps && st !== best.st &&
            (!alternative || sum > alternative.sum || (sum === alternative.sum && g > alternative.g))) {
            alternative = { sum, st, g, ld, pb, ib, x, T };
          }
        };
        // With Just windows, each profile's mean pairs (and pairSum adds what it gives the members).
        const X = pairPts ? supportMeans(vs, allIdx) : null;
        const jd = X ? justDP(vs, (prof, only) => supportMeans(vs, allIdx, prof, only), jw.on ? loHi(X, supportMeans(vs, allIdx, jw.top(allCand, 5))) : null) : null;
        const dOf = new Map(); // profile -> jw.delta
        const gv = boostOf(vs);
        const pairsAt = (st) => {
          if (st.prof && !dOf.has(st.prof)) dOf.set(st.prof, jw.delta(st.prof, vs));
          return pairSum(vs, st.pick, allIdx, st.prof, st.prof ? dOf.get(st.prof) : null, gv);
        };
        if (seedOnly && jd) jd.reaches = (a) => !a.prof;
        if (jd && splitPairs && th > -Infinity) {
          // Once window snaps are placed, their gains and the member rates
          // are fixed. Only free slots can still receive their best pairing.
          let refine;
          jd.prepare = (rest, ok, wins) => {
            refine = prepareTails(vs, G, gv, skill, bound, kept[0], snapPower, rest, ok, wins);
          };
          const fits = (mask, rates, prefixPower, vals, base = tails[31 ^ mask]) => {
            for (const ld of kept) {
              let sum = 0;
              for (const so of songList) {
                const p = ld.f[so.g] + prefixPower;
                let best = 0;
                for (let i = so.idx.length - 1; i >= 0; i--) {
                  const ci = so.idx[i];
                  if (!scales[ci]) {
                    const limit = (ld.f[so.g] + snapPower) * (so.list[i].perPower + bound[ci]) * so.maxShares[i];
                    if (limit <= best || so.room.at(limit * (1 + 1e-9)) === so.room.at(best)) continue;
                    refine(so, ci);
                  }
                  const k = scales[ci];
                  const z = k * p + base[ci] + rates[ci];
                  best = Math.max(best, z * z / (4 * k) * so.maxShares[i]);
                }
                sum += so.room.payoff(best * (1 + 1e-9), vals, true);
              }
              if (sum >= th) return true;
            }
            return false;
          };
          const maxVals = values(pt, it + maxSnapItem);
          jd.reachesMask = (mask) => fits(mask, heads[mask], 0, maxVals);
          jd.reaches = (a, mask, bonus) => {
            const rates = pairsAt(a), vals = values(pt, it + a.it + bonus);
            if (!fits(mask, rates, a.power, vals)) return false;
            const free = 31 ^ mask;
            for (let n = 0; n <= counts[free]; n++) {
              if (fits(mask, rates, a.power, vals, splitTails[free][n])) return true;
            }
            return false;
          };
        }
        for (const st of assignments(vs, G, X, jd, allIdx, () => 1 / allIdx.length, true)) {
          const pb = pt + st.pt;
          const ib = it + st.it;
          const g = st.power;
          if (oppLevels) {
            const V = values(pb, ib);
            let x = skill;
            if (pairPts) {
              x = pairsAt(st);
              if (skill) for (let c = 0; c < x.length; c++) x[c] += skill[c];
            }
            for (const ld of kept) {
              let sum = 0;
              for (let k = 0; k < nSongs; k++) sum += oppSong(songList[k], x, ld.f[songList[k].g] + g, V);
              retain(sum, st, ld, pb, ib, x, null);
            }
            continue;
          }
          const vals = stochastic ? null : values(pb, ib);
          let T = meanT;
          if (pairPts) {
            const x = pairsAt(st);
            if (skill) for (let c = 0; c < x.length; c++) x[c] += skill[c];
            T = tablesOf(x, false);
          }
          for (const ld of kept) {
            let sum = 0;
            for (let k = 0; k < nSongs; k++) {
              const p = ld.f[songList[k].g] + g;
              sum += vals ? vals[T[k].rankFor(p)] : choose(T[k], p, pb, ib).sc;
            }
            retain(sum, st, ld, pb, ib, null, T);
          }
        }
        return best ? { s, vs, best, alternative, meanT: best.T || tablesOf(best.x, false) } : null;
      }

      const found = [];
      const threshold = () => (found.length >= topK ? slack(found[topK - 1].best.sum) : -Infinity);
      // Any group's F is bounded by granting each member its favourite
      // song. Invert the monotone payoff once per bonus bucket, before
      // doing a separate rank lookup for every music group of a set.
      const highF = Int32Array.from(allCand, (_, i) => Math.max(...steps.map((g) => g.fNo[i])));
      function powerFloor(lv, th, b) {
        if (!oppLevels || !Number.isFinite(th) || nG < 3 || bEnd[b] - bStart[b] < 512) return -Infinity;
        let lo = 0, hi = 0;
        for (let g = 0; g < nG; g++) {
          for (let j = 1; j < lv[g].length; j++) if (lv[g][j] < lv[g][j - 1]) return -Infinity;
          hi = Math.max(hi, bMax[g * B + b]);
        }
        while (lo < hi) {
          const mid = Math.floor((lo + hi) / 2);
          let sum = 0;
          for (let g = 0; g < nG; g++) sum += lv[g][levelOf(steps[g].P, mid)];
          if (sum < th) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      }
      const part = input.roomPart;
      let shared = part ? 8 : 0;
      const assigned = (s) => (Math.imul(s, 0x9e3779b1) >>> 0) % part.count === part.index;
      const buckets = new Heap((x, y) => x.key > y.key || (x.key === y.key && x.b < y.b));
      for (let b = 0; b < B; b++) {
        if (bEnd[b] === bStart[b]) continue;
        const lv = levelVals(bPt[b] + maxSnapPoint, bIt[b] + maxSnapItem);
        let key = 0;
        for (let g = 0; g < nG; g++) key += lv[g][levelOf(steps[g].P, bMax[g * B + b])];
        buckets.push({ key, b });
      }
      const sets = new Heap((x, y) => x.key > y.key || (x.key === y.key && x.e < y.e));
      for (;;) {
        while (buckets.size && buckets.top().key >= threshold() && (!sets.size || buckets.top().key >= sets.top().key)) {
          const { b } = buckets.pop();
          const lv = levelVals(bPt[b] + maxSnapPoint, bIt[b] + maxSnapItem);
          if (weights && gMax) bucketLimits[b] = { levels: lv, vals: values(bPt[b] + maxSnapPoint, bIt[b] + maxSnapItem) };
          const th = threshold();
          const min = powerFloor(lv, th, b);
          const data = bucketData(b, highF, min);
          const end = data.size === undefined ? bEnd[b] : bStart[b] + data.size;
          for (let s = bStart[b]; s < end; s++) {
            const e = data.setEnum ? data.setEnum[s - data.offset] : s;
            if (part && !shared && !assigned(e)) continue;
            let key = 0;
            for (let g = 0; g < nG; g++) key += lv[g][levelOf(steps[g].P, powBound(g, s, data))];
            if (key >= th) sets.push({ key, s, e });
          }
        }
        if (!sets.size) break;
        const x = sets.pop();
        if (x.key < threshold()) break;
        // All helpers visit the same leading sets for a strong floor.
        // Sets already queued before the split still need an owner check.
        if (shared) shared--;
        else if (part && !assigned(x.e)) continue;
        // One feasible profile gives a first floor without materializing
        // all the window tables. Revisit the set with every profile eligible.
        const seed = !found.length && topK === 1 && weights && sk.wk && !maxSnapPoint && !compareSnaps
          ? exact(x.s, -Infinity, x.key, true) : null;
        const r = exact(x.s, seed ? slack(seed.best.sum) : threshold(), x.key) || seed;
        if (!r) continue;
        r.e = x.e;
        found.push(r);
        found.sort((a, b) => b.best.sum - a.best.sum || a.e - b.e);
        if (found.length > topK) found.length = topK;
      }

      // A found set as a deck: the mean payoff over the songs, the share of songs at each rank and the power the
      // multiplayer formation screen shows (no song, so no music bonus); `songs` holds the deck on each song.
      const build = (r) => {
        const { best, vs, meanT } = r;
        const order = vs.slice();
        const snapObjs = pickToSnaps(best.st.pick).map((j) => (j === null ? null : snaps[j]));
        const L = best.ld.L;
        [order[L], order[LEADER_SLOT]] = [order[LEADER_SLOT], order[L]];
        [snapObjs[L], snapObjs[LEADER_SLOT]] = [snapObjs[LEADER_SLOT], snapObjs[L]];
        const dist = new Map();
        let points = 0;
        let items = 0;
        let cp = 0;
        const perSong = songList.map((so, k) => {
          const power = best.ld.f[so.g] + best.g;
          const v = choose(meanT[k], power, best.pb, best.ib);
          if (v.dist) for (const [rk, p] of v.dist) dist.set(rk, (dist.get(rk) || 0) + p / nSongs);
          else dist.set(v.rank, (dist.get(v.rank) || 0) + 1 / nSongs);
          points += v.points / nSongs;
          items += v.items / nSongs;
          cp += (v.cp === undefined ? cpOf(v.rank) : v.cp) / nSongs;
          return deckOf(order, snapObjs, { ...v, power, pb: best.pb, ib: best.ib, prof: best.st.prof }, meanT[k], gl[so.g].music);
        });
        const rankDist = [...dist].sort((a, b) => b[0] - a[0]).map(([rk, p]) => ({ rank: rk, rankName: RANK_NAMES[rk] || String(rk), p }));
        let acc = 0;
        let median = rankDist[rankDist.length - 1];
        for (const x of rankDist) {
          acc += x.p;
          if (acc >= 0.5 - 1e-9) {
            median = { ...x, chance: acc };
            break;
          }
        }
        const power = deckPower(m, order, snapObjs, null, ctx);
        const mean = (f) => perSong.reduce((a, d) => a + (f(d) || 0), 0) / nSongs;
        const deck = {
          members: order,
          snaps: snapObjs,
          power,
          displayPower: Math.floor(power),
          random: true,
          songCount: nSongs,
          rank: median.rank,
          rankName: median.rankName,
          rankChance: median.chance,
          rankDist,
          chart: null,
          pointBonus: best.pb,
          itemBonus: best.ib,
          points: Math.round(points),
          items: Math.round(items),
          cp: Math.round(cp * 10) / 10,
          cpPoints: cp * cpValue,
          score: best.sum / nSongs,
          estScore: Math.round(mean((d) => d.estScore)),
          baseScore: Math.round(mean((d) => d.baseScore)),
        };
        if (bt) deck.gekisouScore = Math.round(mean((d) => d.gekisouScore));
        if (gkSup) deck.gekisouSupportScore = Math.round(mean((d) => d.gekisouSupportScore));
        if (roughSnaps) {
          deck.snapScore = Math.round(mean((d) => d.snapScore || 0));
          deck.snapRough = !measuredPts;
        }
        if (perSong.some((d) => d.greatScore)) deck.greatScore = Math.round(mean((d) => d.greatScore || 0));
        if (perSong[0]?.breakLimit) {
          deck.breakLimit = perSong[0].breakLimit;
          deck.breakScore = Math.round(mean((d) => d.breakScore));
        }
        justSummary(deck, perSong, best.st.prof);
        perSong.sort((a, b) => b.score - a.score || b.power - a.power);
        return { deck, perSong: perSong.map(withChartCandidates) };
      };
      const built = found.map(build);
      const alt = found[0]?.alternative;
      return {
        ...(input.roomPart && found.length ? { roomBest: { sum: found[0].best.sum, e: found[0].e } } : {}),
        ...(alt ? { snapAlternative: build({ vs: found[0].vs, best: alt, meanT: alt.T || tablesOf(alt.x, false) }) } : {}),
        results: built.map((x) => x.deck),
        songs: input.compareSongs && built.length ? built[0].perSong : [],
        perSong: built.map((x) => x.perSong),
        random: true,
        rate,
        gekisou: bt ? gekisouOut(bt) : null,
        payoff: pay,
        ctx,
        stats: { sets: nSets, evaluated, groups: nG, songs: nSongs, ms: Date.now() - t0 },
      };
    }

    // Only the sets that survive the cheaper bounds need an exact leader.
    // Keep one bounded cache for the current music type and tags.
    const bestLeaderCache = new Map();

    // Groups of one music type and tags (with pair rates the score objective's groups are single charts) are visited one
    // after another: their sets' power bounds, bins and best leaders are the same. Results keep the groups' order.
    const groupList = [...groups.values()];
    const firstOf = new Map();
    groupList.forEach((g, i) => firstOf.has(g.musicKey) || firstOf.set(g.musicKey, i));
    const fNoByMusic = new Map();
    for (const [key, i] of firstOf) {
      const music = groupList[i].music;
      fNoByMusic.set(key, Int32Array.from(allCand, (v) => slotF(m, v, [0, 0, 0], music, ctx)));
    }

    // Score mode: the payoff is the expected score, linear in power, so there are no breakpoints to split buckets at (and
    // with no event bonuses one bucket holds every set). Each group sorts the sets into bins by powBound once
    // (a counting sort), and walkScore visits the bins from the top, bounding a bin by its largest powBound at
    // T's best rate, then the sets by ubOf, and a set ubOf leaves by `refine` (or null), a tighter bound, before it is
    // visited. `refine` goes in steps ({start(s) -> state, step(s, state, threshold), key(state), done(state)}): a set's key
    // is the smaller of ubOf and the bound so far, and it goes back to the heap after each step.
    // Upper limit for choosing the width of the integer power bins.
    const maxSU = scoreMode ? 5 * (Math.max(...gOf) + LT.reduce((x, y) => Math.max(x, y), 0)) : 0;
    const setPowerAt = (fNo) => (s, { setV, setSU, offset } = setsData) => {
      s -= offset;
      const o = s * 5;
      return setSU[s] + fNo[setV[o]] + fNo[setV[o + 1]] + fNo[setV[o + 2]] + fNo[setV[o + 3]] + fNo[setV[o + 4]];
    };
    const binPow = scoreMode ? new Int32Array(nSets) : null;
    const highSlot = !scoreMode && oppLevels && fNoByMusic.size >= 4
      ? Int32Array.from(allCand, (_, i) => Math.max(...Array.from(fNoByMusic.values(), (row) => row[i]))) : null;
    const binOrder = scoreMode ? new Int32Array(nSets) : null;
    let bins = null, head = null;
    // Amortise one extra scan only for large, multi-group score searches.
    if (scoreMode && nSets > 262144 && fNoByMusic.size >= 4) {
      const best = fNoByMusic.values().next().value.slice();
      for (const row of fNoByMusic.values()) {
        for (let v = 0; v < N; v++) if (row[v] > best[v]) best[v] = row[v];
      }
      head = scoreBounds.powerHead(binPow, setPowerAt(best), maxSU + 5 * Math.max(...best));
    }
    function walkScore(T, bMax, powBound, ubOf, threshold, visit, refine = null, kc = 1, initial = null) {
      scoreBounds.walk(Heap, bins, setEnum, T.rate.get(T.best) * kc, initial, (s) => ubOf(s, T), refine, () => slack(threshold()), visit);
    }

    const visitOrder = groupList.map((_, i) => i).sort((a, b) => firstOf.get(groupList[a].musicKey) - firstOf.get(groupList[b].musicKey) || a - b);
    // Partition only after roster pruning and grouping. Keep every
    // difficulty of one song together, including its tie order.
    const songPart = input.songsOnly && !scoreMode && input.songPart;
    const owners = [];
    if (songPart) {
      const load = Array(songPart.count).fill(0);
      const cost = groupList.map((g) => g.charts.reduce((n, c) => n + (jw.isJust?.[chartIdx.get(c)] ? 3 : 1), 0));
      for (const i of visitOrder.slice().sort((a, b) => cost[b] - cost[a])) {
        const owner = load.indexOf(Math.min(...load));
        owners[i] = owner;
        load[owner] += cost[i];
      }
    }
    // Small groups establish a floor cheaply and hand songs to the replay
    // helpers early. The merge below still uses the original group order.
    if (oppLevels && input.compareSongs && !input.songsOnly) {
      visitOrder.sort((a, b) => groupList[a].charts.length - groupList[b].charts.length);
    }
    const foundBy = groupList.map(() => []);
    const songsBy = groupList.map(() => []);
    let overallFloor = -Infinity;
    // Pruning above needs every eligible chart. Once it is complete, each
    // private-room points search only reads JUST rates in its music group.
    // Release profile-dependent tables together, keeping global chart indices.
    const scopedWindows = jw.on && !scoreMode && !randomSong && groupList.length > 1;
    const focusWindows = (list) => {
      jw = justWindows(list);
      supAt.clear();
      pairCache.clear();
      combinedPairs.clear();
    };
    let lastMusic = null;
    let bMax = null;
    for (const gi of visitOrder) {
      if (songPart && owners[gi] !== songPart.index) continue;
      const group = groupList[gi];
      const sameMusic = group.musicKey === lastMusic;
      lastMusic = group.musicKey;
      const music = group.music;
      const gc = group.charts;
      if (scopedWindows) focusWindows(gc);
      const groupSkills = skillRates(gc);
      const { anySkill, maxSkill, setSkill, setBound, snapRates, profileKey, wk } = groupSkills;
      // The score objective with pair rates plays one chart per group: a pairing's rate is one number. Points with
      // Gekisou support skills bound a set by each member's best pairing and give each snap assignment a table of its own
      // (`px`, see pairTable). With Just windows on the chart (`wk`), refine bounds by the number of window snaps.
      const Xm = snapRates && scoreMode ? (g, prof = null) => snapRates(gc[0], g, prof) : null;
      const pairPoints = pairPts;
      const rt = rankTable(gc, anySkill ? maxSkill : null, stochastic);
      const gcIdx = Int32Array.from(gc, (c) => chartIdx.get(c));
      // A set's skill rates on gc for bounds: with pair rates each member's best pairing too.
      const boundSkill = (vs) => stochastic && !oppLevels ? (pairPoints ? setBound(vs) : anySkill ? setSkill(vs) : null) : null;
      const tables = (vs) => {
        const skill = anySkill ? setSkill(vs) : null;
        if (pairPoints) return { bound: rankTable(gc, setBound(vs), stochastic), mean: null, px: pairsOn(gc, gcIdx, skill) };
        return stochastic ? { bound: rankTable(gc, skill, true), mean: rankTable(gc, skill, false) } : { bound: rankTable(gc, skill), mean: null };
      };
      const fNo = fNoByMusic.get(group.musicKey);

      // Exact best leader F of set s: simple leaders from LT, others exactly.
      if (!sameMusic) bestLeaderCache.clear();
      const bestF = (s) => {
        if (!bestLeaderCache.has(s)) {
          const { setV, offset } = bucketData(bucketIdx(s));
          const o = (s - offset) * 5;
          let base = 0;
          for (let i = 0; i < 5; i++) base += fNo[setV[o + i]];
          let bf = base;
          let leader = 0;
          for (let L = 0; L < 5; L++) {
            const li = setV[o + L];
            let f;
            if (simpleAt[li]) {
              f = base;
              for (let i = 0; i < 5; i++) f += LT[li * N + setV[o + i]];
            } else {
              const order = [0, 1, 2, 3, 4].map((i) => allCand[setV[o + i]]);
              [order[L], order[LEADER_SLOT]] = [order[LEADER_SLOT], order[L]];
              const lead = leaderBonuses(m, order, LEADER_SLOT, music);
              f = 0;
              order.forEach((v, i) => (f += slotF(m, v, lead[i], music, ctx)));
            }
            if (f > bf || (L === 0 && leader === 0 && f >= bf)) {
              bf = f;
              leader = L;
            }
          }
          if (bestLeaderCache.size >= maxCachedSets) bestLeaderCache.clear();
          bestLeaderCache.set(s, { f: bf, leader });
        }
        return bestLeaderCache.get(s);
      };
      // Song-independent bound on each set's power for this group (F without leader + setSU), its maximum per bucket.
      const powBound = setPowerAt(fNo);
      if (!sameMusic) {
        bMax = new Float64Array(B);
        if (scoreMode) bins = scoreBounds.powerBins(binPow, binOrder, powBound, maxSU + 5 * Math.max(...fNo), head);
        else if (useBucketDP) bMax = bucketMax(fNo);
        else {
          for (let b = 0; b < B; b++) {
            let mx = -Infinity;
            for (let s = bStart[b]; s < bEnd[b]; s++) {
              const p = powBound(s);
              if (p > mx) mx = p;
            }
            bMax[b] = mx;
          }
        }
      }
      // Score mode bounds a set by its own skills (and each member's best snap pairing) on T's charts (choose's
      // arithmetic at the power bound).
      const gcIndex = new Map(gc.map((c, i) => [c, i]));
      // Before constructing every JUST assignment, bound the achievable
      // score with distinct snaps. For any scale k > 0,
      // power * rate <= (k * power + rate)^2 / (4k). At a fixed window
      // count the right side needs only a linear assignment. Use the same
      // strongest window and boost profiles as the group bounds.
      const roomSolver = oppLevels && pairPoints && !perMinute && gMax ? rankedSolver(snaps.length) : null;
      const roomWeights = roomSolver && Array.from({ length: 5 }, () => new Float64Array(snaps.length));
      const roomChoices = Array(5);
      const roomScales = new Float64Array(gc.length);
      const roomRows = gc.map(() => []);
      const maxRate = new Float64Array(snaps.length);
      // A single-song heap has a common score target per bonus bucket.
      // Allow repeated snaps here, before computing exact leader effects
      // and building rank tables for each set. Distinctness is checked below.
      const quickCharts = new Map();
      const readRates = new WeakMap();
      function quickSong(list) {
        if (!roomSolver || great || restrict) return null;
        const limits = new Map();
        return (s, data, power, floor, bucket) => {
          let target = limits.get(bucket);
          if (!target || target.floor !== floor) {
            const need = roomTarget(list[0], { pt: bPt[bucket], it: bIt[bucket] }, floor);
            limits.set(bucket, target = { floor, need: slack(need) });
          }
          if (!(target.need > 0 && power > 0)) return true;
          const { setV, offset } = data;
          const pos = s - offset, o = pos * 5;
          let f = power;
          for (let i = 0; i < 5; i++) f -= gOf[setV[o + i]];
          if (!readRates.has(setV)) readRates.set(setV, scoreBounds.bestRate(setV));
          const best = readRates.get(setV);
          for (const c of list) {
            if (power * rt.rate.get(c) < target.need) continue;
            let entry = quickCharts.get(c);
            if (!entry) {
              const ci = gcIndex.get(c), share = shares(c).max;
              const scale = (c.perPower + maxSkill[ci]) / power;
              if (!(scale > 0 && Number.isFinite(scale))) return true;
              const windows = wk && jw.isJust[gcIdx[ci]] ? wk : null;
              const rows = roomPairRows(c, gcIdx[ci], ci, scale, windows, (prof) => snapRates(c, gMax, prof));
              quickCharts.set(c, entry = { scale, rows, share });
            }
            const z = entry.scale * f + best(pos, entry.rows);
            if (z * z * entry.share >= 4 * entry.scale * target.need) return true;
          }
          return false;
        };
      }
      const roomCanEnter = (so, bf, t, floor) => {
        if (!roomSolver || floor === -Infinity) return true;
        const { px, bound } = t;
        const power = bf.f + so.g;
        px.need = px.list.map((c) => {
          const target = roomTarget(c, so, floor);
          return target === Infinity ? Infinity : slack(target);
        });
        px.minPower = Math.min(...px.list.map((c, i) => px.need[i] / bound.rate.get(c)));
        let counts = 0;
        for (let i = 0; i < px.list.length; i++) {
          const c = px.list[i], need = px.need[i];
          if (power * bound.rate.get(c) < need) continue;
          const share = shares(c).max;
          const ci = gcIndex.get(c);
          // Freeze one positive scale per chart. With the boost ceiling
          // fixed, each member's choices depend only on the window count.
          const scale = roomScales[ci] ||= bound.rate.get(c) / (share * power);
          if (!(scale > 0 && Number.isFinite(scale))) return true;
          const windows = wk && jw.isJust[px.idx[i]] ? wk : null;
          const required = Math.sqrt(4 * scale * need / share);
          for (let k = 0; k <= (windows ? windows.K : 0); k++) {
            if (windows && (counts & (1 << k))) continue;
            const rows = roomRows[ci][k] ||= new Map();
            let z = scale * bf.f + c.perPower + px.skill[i] + (k ? windows.dp[k][ci] : 0);
            for (let slot = 0; slot < 5; slot++) {
              const v = so.vs[slot];
              if (!rows.has(v)) {
                const x = snapRates(c, gMax).get(v);
                const y = k ? snapRates(c, gMax, windows.prof[k]).get(v) : x;
                for (let j = 0; j < snaps.length; j++) maxRate[j] = Math.max(0, x[j], y[j]);
                rows.set(v, rankChoices(Gm.get(v), maxRate, scale, windows && jw.winRow(v)));
              }
              roomChoices[slot] = rows.get(v);
              if (k) z += windows.ds(v, k)[ci];
            }
            if (z + roomSolver(roomChoices, k, slack(required) - z) < required) continue;
            // A shared scale can be loose for an outlying set. Tighten
            // only the survivors at their own power and rate.
            const local = bound.rate.get(c) / (share * power);
            if (!(local > 0 && Number.isFinite(local))) return true;
            const low = snapRates(c, gMax);
            const high = k ? snapRates(c, gMax, windows.prof[k]) : low;
            const win = windows && so.vs.map((v) => jw.winRow(v));
            let base = local * bf.f + c.perPower + px.skill[i] + (k ? windows.dp[k][ci] : 0);
            for (let slot = 0; slot < 5; slot++) {
              const v = so.vs[slot], row = roomWeights[slot];
              const g = Gm.get(v), x = low.get(v), y = high.get(v);
              if (k) base += windows.ds(v, k)[ci];
              for (let j = 0; j < row.length; j++) row[j] = local * g[j] + Math.max(0, x[j], y[j]);
            }
            const goal = Math.sqrt(4 * local * need / share);
            if (win && base + assignmentBoundK(roomWeights, snaps.length, win, k) < goal) continue;
            const gain = win ? bestAssignmentK(roomWeights, snaps.length, win, k) : bestAssignment(roomWeights, snaps.length);
            if (base + gain >= goal) {
              if (!windows || great || restrict) return true;
              counts |= 1 << k;
            }
          }
        }
        px.windowCounts = counts;
        return counts !== 0;
      };
      const balancedRows = new Map(); // boost profile -> balance k -> member -> max_j(k*G + X)
      const balancedPairs = new Map(); // profile -> member -> non-dominated [G, max(0, X)] pairs on this chart
      const balanceStep = gc[0].perPower * 1e-7;
      const productBound = (so, bf, rate, profile) => {
        const mult = bf.f + so.g;
        // Quantisation only shares work; AM-GM is an upper bound at every positive k.
        const k = Math.round(rate / mult / balanceStep) * balanceStep;
        if (!(k > 0) || !Number.isFinite(k)) return Infinity;
        const key = profileKey(profile);
        if (!balancedRows.has(key)) balancedRows.set(key, new Map());
        const byK = balancedRows.get(key);
        if (!byK.has(k)) byK.set(k, new Map());
        const byV = byK.get(k);
        const xm = Xm(profile);
        if (!balancedPairs.has(key)) balancedPairs.set(key, new Map());
        const pairsByV = balancedPairs.get(key);
        let z = k * bf.f + gc[0].perPower + (anySkill ? setSkill(so.vs)[0] : 0);
        for (const v of so.vs) {
          if (!byV.has(v)) {
            if (!pairsByV.has(v)) {
              const g = Gm.get(v), x = xm.get(v);
              const pairs = [];
              let high = -Infinity;
              // Descending G: a previous pair with X >= this X dominates it for every positive k. This only
              // accelerates the bound's maximum; the actual snap assignment retains all snaps and its tie order.
              for (const j of snapPowerOrder.get(v)) {
                const gain = Math.max(0, x[j]);
                if (gain > high) { pairs.push([g[j], gain]); high = gain; }
              }
              pairsByV.set(v, pairs);
            }
            let best = 0;
            for (const [power, gain] of pairsByV.get(v)) best = Math.max(best, k * power + gain);
            byV.set(v, best);
          }
          z += byV.get(v);
        }
        const bound = z * z / (4 * k);
        return bound + Math.abs(bound) * 1e-9;
      };
      const ubOf = scoreMode
        ? (s, T) => {
            const so = setOf(s);
            const bf = bestF(s);
            const profile = Xm ? setBoost(s, so.vs) : undefined;
            const sk = anySkill ? setBound(so.vs, profile) : null;
            let r = 0;
            for (const c of T.charts) {
              const x = (c.perPower + (sk ? sk[gcIndex.get(c)] : 0)) * shares(c).mean;
              if (x > r) r = x;
            }
            const bound = (bf.f + so.g) * r;
            // The product bound plays no Just windows: refine bounds those.
            return Xm && !wk ? Math.min(bound, shares(gc[0]).mean * productBound(so, bf, gc[0].perPower + (sk ? sk[0] : 0), profile)) : bound;
          }
        : (s, T) => upperBound(setOf(s), bestF(s), T);
      // Ranked by mission pt (mrank): a set's score on the group's chart (one per group) times its K.
      const kci = mrank ? chartIdx.get(gc[0]) : -1;
      const kOf = mrank ? mrank.indexed(kci) || ((s) => mrank.at(setOf(s).vs, kci)) : null;
      const kc = kOf ? mrank.chartCap(kci) : 1;
      const ubK = kOf ? (s, T) => ubOf(s, T) * kOf(s) : ubOf;
      // Delay the full COMBO and gauge lineup until the set reaches the heap root. As for maxSkill, gMax
      // lets every slot take the greatest gauge gain and the saturated COMBO ramp independently.
      const initial = ceilings && Xm ? (() => {
        // The chart's best rate and power give a useful scale. The bound holds at any positive scale.
        const opts = boundOptions(groupSkills, gc[0], 0, bins.hi, allCand.map((v) => setSkill([v])));
        if (!opts) return null;
        const bound = scoreBounds.chartBound({ ...opts, factor: kOf, maxSnap: gOf });
        // binPow includes the independent best snap in each slot. The joint bound supplies that part.
        const initial = (s) => bound(s, binPow[s] - maxSnapPower(s));
        initial.bin = (power) => bound.bin(power) * kc;
        return initial;
      })() : null;
      const walk = scoreMode ? walkScore : bestFirst;
      // The heap refines only the sets that survive ubOf. The chart supplies
      // the power and skill data. The bound owns all assignment work space.
      const refine = scoreMode && Xm ? scoreBounds.chartRefinement({
        snapCount: snaps.length, share: shares(gc[0]).mean,
        power: Gm, rates: Xm, windows: wk,
        baseRate: (vs) => gc[0].perPower + (anySkill ? setSkill(vs)[0] : 0),
        prepare(s) {
          const { vs, g } = setOf(s);
          const basePower = bestF(s).f;
          return {
            vs, basePower, maxPower: basePower + g, boost: setBoost(s, vs),
            win: wk ? vs.map((v) => jw.winRow(v)) : null, fixed: restrict?.(vs),
          };
        },
      }) : null;
      const refineK = refine && kOf
        ? {
            start: (s) => Object.assign(refine.start(s), { k: kOf(s) }),
            step: (s, r, th) => refine.step(s, r, th / r.k),
            key: (r) => refine.key(r) * r.k,
            done: refine.done,
          }
        : refine;
      // evaluate's floor before K.
      const floorOf = (s, x) => (kOf && x > -Infinity ? x / kOf(s) : x);

      const groupFound = [];
      // Each full group already supplies searchK distinct member sets.
      // Later groups need only match that score for the overall list. Keep
      // equal scores for power and stable ties. A single-song group also
      // supplies its song list, so it still starts without a floor.
      const multiSong = gc.some((c) => c.musicId !== gc[0].musicId);
      let kth = oppLevels && multiSong ? overallFloor : -Infinity;
      // walkScore visits a set only when its own bound (ubOf) reaches the threshold.
      // Saved decks consume only songCandidates. Single-song groups still share their walk with the song below.
      const skipOverall = input.songsOnly && input.compareSongs && multiSong;
      if (!skipOverall) walk(rt, bMax, powBound, ubK, () => kth, (s) => {
        const so = setOf(s);
        const bf = bestF(s);
        const t = anySkill || stochastic ? tables(so.vs) : { bound: rt, mean: null };
        if (!scoreMode && groupFound.length >= searchK && !canEnter(so, bf, t.bound, gc, boundSkill(so.vs), groupFound[searchK - 1])) return;
        if (!roomCanEnter(so, bf, t, kth)) return;
        const d = evaluate(so, bf, t.mean || t.bound, music, Xm, t.px, floorOf(s, groupFound.length >= searchK ? slack(kth) : -Infinity));
        if (!d) return;
        groupFound.push(d);
        groupFound.sort((a, b) => b.score - a.score || b.power - a.power);
        if (groupFound.length > searchK) groupFound.length = searchK;
        if (groupFound.length >= searchK) kth = Math.max(kth, groupFound[searchK - 1].score);
      }, refineK, kc, initial);
      if (oppLevels && groupFound.length >= searchK) overallFloor = Math.max(overallFloor, kth);
      if (!input.songsOnly || !input.compareSongs) foundBy[gi].push(...groupFound);

      // Song comparison: the best deck of every song of the group, from the same leader terms. The set with the
      // highest bound gives a floor; only sets whose bound reaches it can beat it.
      if (input.compareSongs) {
        const bySong = new Map();
        const keepSong = (best) => {
          songsBy[gi].push(...best);
          // A private room finishes all difficulties of a song together.
          // Let idle helpers start the replays. The final list and its tie
          // order are still computed below, after restoring global windows.
          if (input.onSongCandidates) {
            // With no local JUST ranges, alternate charts may still need
            // global window metadata. Queue only the original chart then.
            const ready = scopedWindows && !jw.on ? best : best.map(withChartCandidates);
            input.onSongCandidates(ready, bt ? gekisouOut(bt) : null);
          }
        };
        gc.forEach((c, i) => {
          if (!bySong.has(c.musicId)) bySong.set(c.musicId, []);
          bySong.get(c.musicId).push(i);
        });
        for (const idx of bySong.values()) {
          // A group of one song (the score objective with pair rates: one chart per group): the group's walk found it.
          if (bySong.size === 1 && groupFound.length) {
            keepSong(groupFound.slice(0, songTopK));
            continue;
          }
          const list = idx.map((i) => gc[i]);
          const songIdx = Int32Array.from(idx, (i) => gcIdx[i]);
          const pick = (a) => Float64Array.from(idx, (i) => a[i]);
          const srt = rankTable(list, anySkill ? pick(maxSkill) : null, stochastic);
          const songTables = (vs) => {
            const sk = anySkill ? pick(setSkill(vs)) : null;
            if (pairPoints) return { bound: rankTable(list, pick(setBound(vs)), stochastic), mean: null, px: pairsOn(list, songIdx, sk) };
            if (stochastic) return { bound: rankTable(list, sk, true), mean: rankTable(list, sk, false) };
            const b = anySkill ? rankTable(list, sk) : srt;
            return { bound: b, mean: b };
          };
          const best = [];
          const threshold = () => best.length >= songTopK ? best[best.length - 1].score : -Infinity;
          const accepts = quickSong(list);
          walk(srt, bMax, powBound, ubK, threshold, (s) => {
            const so = setOf(s);
            const bf = bestF(s);
            if (accepts && best.length >= songTopK) {
              const b = bucketIdx(s);
              if (!accepts(s, bucketData(b), bf.f + so.g, threshold(), b)) return;
            }
            const ti = songTables(so.vs);
            if (!scoreMode && best.length >= songTopK) {
              const sk = boundSkill(so.vs);
              if (!canEnter(so, bf, ti.bound, list, sk && pick(sk), best[best.length - 1])) return;
            }
            const th = threshold();
            if (!roomCanEnter(so, bf, ti, th)) return;
            const d = evaluate(so, bf, ti.mean || ti.bound, music, Xm, ti.px, floorOf(s, slack(th)));
            if (!d) return;
            best.push(d);
            best.sort((a, b) => b.score - a.score || b.power - a.power);
            if (best.length > songTopK) best.length = songTopK;
          }, accepts, kc);
          keepSong(best);
        }
      }
    }
    // Finalists can request alternate difficulties in any group.
    if (scopedWindows) focusWindows(chartList);
    const found = foundBy.flat();
    const songs = songsBy.flat();
    found.sort((a, b) => b.score - a.score || b.power - a.power);
    const seen = new Set();
    const results = [];
    for (const d of found) {
      const key = d.members.map((v) => v.id).sort().join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(input.replayPayoff ? withChartCandidates(d) : d);
      if (results.length >= topK) break;
    }
    songs.sort((a, b) => b.score - a.score || b.power - a.power);
    const songCandidates = [];
    if (songTopK > 1) {
      const kept = new Map();
      for (const d of songs) {
        const id = d.chart.musicId;
        if (!kept.has(id)) kept.set(id, new Set());
        const keys = kept.get(id);
        const key = d.members.map((v, i) => v.id + ":" + (d.snaps[i] ? d.snaps[i].id : "")).join(",");
        if (keys.size >= songTopK || keys.has(key)) continue;
        keys.add(key);
        songCandidates.push(withChartCandidates(d));
      }
    }
    // With one chart per group a song can appear once per difficulty: keep its best.
    if (snapSkill || (scoreMode && (great?.hasPairs || pairLoss)) || songTopK > 1) {
      const seenSong = new Set();
      for (let i = 0; i < songs.length; i++) {
        if (seenSong.has(songs[i].chart.musicId)) songs.splice(i--, 1);
        else seenSong.add(songs[i].chart.musicId);
      }
    }
    const gekisou = bt ? gekisouOut(bt) : null;
    return { results, songs, ...(songTopK > 1 ? { songCandidates } : {}), rate, gekisou, payoff: pay, ctx,
      stats: { sets: nSets, evaluated, groups: groups.size, ms: Date.now() - t0 } };
  }

  /**
   * Plan for the most event points from live boosts: every normal live also earns CP, and challenge lives turn
   * CP into points at a fixed rate per CP (200/400/800/1600 CP give ×1/×2/×4/×8). The challenge deck is chosen
   * first; its points per CP then values the CP of each normal deck.
   */
  function planEvent(input) {
    if (!eventHasChallenge(input.event)) {
      const normal = search({ ...input, mode: "normal", objective: "points", cpValue: 0 });
      return { challenge: null, normal, cpValue: 0 };
    }
    const challenge = search({ ...input, mode: "challenge", boosts: 200, objective: "points" });
    const best = challenge.results[0];
    const cpValue = best ? best.points / 200 : 0;
    const normal = search({ ...input, mode: "normal", objective: "points", cpValue });
    return { challenge, normal, cpValue };
  }

  const createSkipSearch = typeof module !== "undefined" && module.exports ? require("./search/skip.js") : root.createSkipSearch;
  const { searchSkip, searchAutoSkip } = createSkipSearch({
    LEADER_SLOT, RANK_NAMES, rosterViews, eventHasChallenge, accumulate, leaderBonuses, pctOf,
    memberBase, slotF, slotG, scoreRankOf, rankProgress, payoff, boostRate, eventPoints,
    eventItems, snapStates, pickToSnaps, rewardModel,
  });

  /** Per-card event bonuses for display. */
  function describeEventBonus(m, eventId, v) {
    return cardEventBonus(eventEffects(m, eventId), v);
  }

  /** The event being held at `now` (else the latest started one). */
  function currentEvent(m, now) {
    const t = now || new Date();
    const list = m.t.MasterEvent.slice().sort((a, b) => parseTime(a._startAt) - parseTime(b._startAt));
    let pick = null;
    for (const e of list) if (parseTime(e._startAt) <= t) pick = e;
    const holding = list.find((e) => parseTime(e._startAt) <= t && t <= parseTime(e._endAt));
    return holding || pick || list[list.length - 1] || null;
  }

  /** perPower map from nnnotes music-data.json. */
  function perPowerFromMusicData(md) {
    const out = new Map();
    const P = md && md.deck && md.deck.model && md.deck.model.power;
    if (!P) return out;
    for (const s of md.songs || []) {
      for (const c of s.charts || []) {
        const off = c.deck && c.deck.offSeeds && c.deck.offSeeds[0];
        if (off && off.score) out.set(c.scoreId, off.score / P);
      }
    }
    return out;
  }

  /** Song length in seconds of every chart (scoreId -> seconds), from music-data.json. */
  function chartLengthsFromMusicData(md) {
    const out = new Map();
    for (const s of (md && md.songs) || []) for (const c of s.charts || []) if (c.musicLengthMs) out.set(c.scoreId, c.musicLengthMs / 1000);
    return out;
  }

  /** Total and judged note counts of every chart (scoreId -> {total, judged}), from music-data.json. */
  function chartNotesFromMusicData(md) {
    const out = new Map();
    for (const s of (md && md.songs) || []) {
      for (const c of s.charts || []) {
        if (c.notes && (c.notes.judged || c.notes.total)) {
          out.set(c.scoreId, { total: c.notes.total || c.notes.judged || 0, judged: c.notes.judged || c.notes.total || 0 });
        }
      }
    }
    return out;
  }

  /**
   * The songs a public room can draw (input as for search with `multi` and `battle`: the allowed charts with Gekisou
   * data) by Gekisou range type, for decks saved one per type: [{type (gekisouSongType), musicIds}], COMBO, LUCK, JUST,
   * then mixed. The types come from music-data, so a new song falls in its group by itself.
   */
  function gekisouSongGroups(input) {
    const { chartList, battle } = liveSetup(input);
    const byType = new Map();
    for (const c of chartList) {
      const b = battle && battle.byScore.get(c.scoreId);
      const t = b ? gekisouSongType(b.missions) : null;
      if (t === null) continue;
      if (!byType.has(t)) byType.set(t, new Set());
      byType.get(t).add(c.musicId);
    }
    return [1, 2, 3, 0].filter((t) => byType.has(t)).map((t) => ({ type: t, musicIds: [...byType.get(t)] }));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 激奏舞台 (撃奏アリーナ, from 1.1.0 on 2026-10-28)
  //
  // A ranked multiplayer live per band (a league): only that band's members (snaps from any band), a song drawn from
  // the ones the matched players picked among the band's songs, and a daily rule (MasterArenaLeagueRegulation, from
  // 4:00) that makes all three Gekisou ranges one mission and sets the song type the type bonus reads (99: every type).
  // Arena pt go by the place in the room (MasterBattleLivePlace, by the arena rank group and the room size), and the
  // Gekisou score decides the place, so decks are ranked by the expected Gekisou score. music-data measured each chart
  // with its own missions only, so the worker measures the pool's charts with the rule's mission on a replay whose
  // songs all play it (Simulate.patchMissions, Simulate.measureBattleChart) and searches with that `battle`.

  const inPeriod = (row, t) => parseTime(row._startAt) <= t && t <= parseTime(row._endAt);

  /**
   * The rule of league `leagueId` at `now`: {season, league, regulation, bandId, musicType, missions: [3 missions]},
   * or null outside a season or a regulation.
   */
  function arenaRule(m, leagueId, now) {
    const t = now || new Date();
    const season = m.t.MasterArenaSeason.find((r) => inPeriod(r, t)) || null;
    const league = m.t.MasterArenaLeague.find((r) => r._id === leagueId) || null;
    const regulation = m.t.MasterArenaLeagueRegulation.find((r) => r._leagueId === leagueId && inPeriod(r, t)) || null;
    if (!season || !league || !regulation) return null;
    return {
      season, league, regulation, bandId: league._bandId, musicType: regulation._liveMusicType,
      missions: [regulation._gekisouMission1, regulation._gekisouMission2, regulation._gekisouMission3],
    };
  }

  /** The songs of band `bandId` released by `now` (the songs its league plays), by id. */
  function arenaSongs(m, bandId, now) {
    const t = now || new Date();
    return m.t.MasterLiveMusic
      .filter((mu) => (mu._bandIDs || []).includes(bandId) && !(mu._startAt && parseTime(mu._startAt) > t))
      .map((mu) => mu._id)
      .sort((a, b) => a - b);
  }

  /** Arena pt of each place (1st first) in a room of `players` at arena rank group `matchRank` (1 新手 … 5 白金). */
  function arenaPlacePoints(m, matchRank, players) {
    return m.t.MasterBattleLivePlace
      .filter((r) => r._matchRank === matchRank && r._matchPlayers === players)
      .sort((a, b) => a._place - b._place)
      .map((r) => r._basePoint);
  }

  /**
   * The rank bonus percents [range][rank - 1] of three Gekisou missions (MasterLiveGekisouRankingScoreBonus rows of
   * their pattern: 1 all the same, 2 all different, 3 otherwise; a later row wins), as nnnotes reads them.
   */
  function rankBonusPercents(m, missions) {
    const [a, b, c] = missions;
    const pattern = !(a && b && c) ? 0 : a === b ? (a === c ? 1 : 3) : b !== c && a !== c ? 2 : 3;
    const out = [0, 1, 2].map(() => [0, 0, 0, 0, 0]);
    for (const r of m.t.MasterLiveGekisouRankingScoreBonus) {
      const i = r._count - 1;
      const k = r._rank - 1;
      if (r._missionPattern === pattern && i >= 0 && i < 3 && k >= 0 && k < 5) out[i][k] = r._scoreBonusPercent;
    }
    return out;
  }

  /**
   * A search input (as for search) for 激奏舞台 from one with `arena` ({bandId, musicType, missions}) and `multi`
   * ({players, justRate, pickSong}): the band's members only, the band's songs (within input.musicIds), a public room's
   * random song (with multi.pickSong each song's own deck) with every rank of the room averaged, scored by the expected
   * Gekisou score. `battle` must be the arena's (measured with the rule's missions).
   */
  function arenaInput(input) {
    const m = input.master;
    const a = input.arena;
    const bandOf = (id) => {
      const c = m.memberCards.get(Number(id));
      const ch = c && m.characters.get(c._characterID);
      return ch ? ch._bandID : 0;
    };
    const pool = arenaSongs(m, a.bandId, input.now);
    const multi = input.multi || {};
    return {
      ...input,
      mode: "normal",
      objective: "score",
      members: input.members.filter((o) => bandOf(o.id) === a.bandId),
      musicIds: input.musicIds && input.musicIds.length ? pool.filter((id) => input.musicIds.includes(id)) : pool,
      multi: { ...multi, players: Math.min(5, Math.max(2, multi.players || 5)), auto: true, othersScore: 0 },
      perMinute: null,
    };
  }

  // Ids of the live skills Simulate.patchDeck adds to the replay's master, one per music-data kind (PROBE_SKILL + kind id).
  const PROBE_SKILL = 90000;

  /**
   * The live skills to measure music-data's kinds with (Simulate.measureBattleChart): many kinds occur only in
   * skills of several effect rows, so each is a skill of its own with one row of the kind at its largest value. Per
   * kind {q (its id), skill: [liveSkillId, 1], f (skillFactor of the value), row (MasterLiveSkillEffect fields)}.
   */
  function kindProbes(kinds) {
    return kinds.map((k) => {
      const value = Math.max(...k.values);
      return {
        q: k.id,
        skill: [PROBE_SKILL + k.id, 1],
        f: skillFactor(k.effectType, value),
        row: {
          _id: PROBE_SKILL + k.id, _liveSkillID: PROBE_SKILL + k.id, _level: 1, _skillConditionGroup: k.skillConditionGroup,
          _skillReleaseConditionGroup: k.skillReleaseConditionGroup, _skillTargetIDs: k.skillTargetIds || [], _skillEffectType: k.effectType,
          _activationTimeSecond: k.activationTimeSecond, _effectValue: value, _maxEffectValue: 0, _effectLimitCount: k.effectLimitCount,
          _skillCumulativeConditionID: 0, _effectExecuteLimitCount: k.effectExecuteLimitCount,
          _effectExecuteLimitResetConditionGroup: k.effectExecuteLimitResetConditionGroup,
        },
      };
    });
  }

  function eventActive(event, now = new Date()) {
    return !!event && inPeriod(event, now);
  }

  /**
   * A deck's event bonuses {point, item} for `event` (members and snaps as views, snaps may be null), as the search sums
   * them; null outside the event's period. 激奏舞台 ranks by score with the bonuses zeroed, but pays event pt by the room.
   */
  function deckEventBonus(m, event, player, members, snaps, now) {
    if (!eventActive(event, now)) return null;
    const sn = snaps.filter(Boolean);
    const ctx = makeContext(m, player || {}, event._id, members, sn, "normal");
    const out = { point: 0, item: 0 };
    for (const b of [...members.map((v) => ctx.memberBonus.get(v)), ...sn.map((s) => ctx.snapBonus.get(s))]) {
      out.point += b.point;
      out.item += b.item;
    }
    return out;
  }

  /** Prepare the rank/payoff calculation for repeated replay samples on one chart. */
  function rewardModel(input, chart, breakLimit = 0) {
    const m = input.master;
    const mode = input.mode || "normal";
    const multi = mode === "normal" && input.multi && input.multi.players >= 1 ? input.multi : null;
    const pay = payoff(m, input.event, mode);
    const rate = boostRate(m, mode, input.boosts || 0);
    const W = input.objective === "items" ? { point: 1, item: 1e6 } : { point: 1e6, item: 1 };
    const cpValue = mode === "normal" && eventHasChallenge(input.event) ? input.cpValue || 0 : 0;
    const plays = playShares(m, chart.scoreId, input.accuracy || null, breakLimit).sort((a, b) => a[0] - b[0]);
    const tail = new Float64Array(plays.length + 1);
    for (let i = plays.length - 1; i >= 0; i--) tail[i] = tail[i + 1] + plays[i][1];
    const tables = opponentLevels(multi).map(([others, w]) => {
      const th = multi ? chart.battle
        .map(([r, base]) => [Math.max(r, 2), Math.max(0, battleRequiredScore(base, multi.players) - others)])
        .sort((a, b) => a[1] - b[1]) : chart.thresholds;
      return { th, w, lowest: multi ? (th.length ? Math.min(...th.map(([r]) => r)) : 2) : 0 };
    });
    const atLeast = (score, need) => {
      let lo = 0;
      let hi = plays.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (score * plays[mid][0] < need) lo = mid + 1;
        else hi = mid;
      }
      return tail[lo] / tail[0];
    };
    return (scores, pb, ib, greatScale = 1) => {
      const dist = new Map();
      for (const { th, w, lowest } of tables) {
        const add = (r, p) => { if (p > 0) dist.set(r, (dist.get(r) || 0) + w * p); };
        let above = 0;
        // Equal thresholds belong to the later rank, matching scoreRankOf. Settle the score distribution before averaging.
        for (let i = th.length - 1; i >= 0; i--) {
          const [r, need] = th[i];
          const p = scores.reduce((sum, score) => sum + atLeast(score * greatScale, need), 0) / scores.length;
          add(r, p - above);
          above = p;
        }
        add(lowest, 1 - above);
      }
      const out = { points: 0, items: 0, cp: 0, sc: 0, rankDist: [...dist].sort((a, b) => b[0] - a[0]) };
      for (const [r, p] of dist) {
        out.points += p * eventPoints(pb, rate, pay.points.get(r) || 0);
        out.items += p * eventItems(pay.items.get(r) || 0, ib, rate);
        out.cp += p * (pay.cp.get(r) || 0) * rate;
      }
      out.sc = (out.points + out.cp * cpValue) * W.point + out.items * W.item;
      return out;
    };
  }

  /**
   * The expected payoff of a multiplayer normal live (input as for search: master, event, boosts, objective, cpValue,
   * accuracy, multi) on `chart` (a charts() entry) when the player's all-Perfect score is `score` and the deck's
   * bonuses are pb/ib: {points, items, cp, sc (what the search ranks by), rankDist: [[rank, p]]}. The play keeps a share
   * of the score as playShares; the room's rank adds multi.othersScore, or with multi.auto each of opponentLevels (E counts as D, as in the search).
   */
  function roomPayoff(input, chart, score, pb, ib) {
    return rewardModel({ ...input, mode: "normal" }, chart)([score], pb, ib);
  }

  const createTrialSearch = typeof module !== "undefined" && module.exports ? require("./search/trial.js") : root.createTrialSearch;
  const { trialHelper, trialMissions, trialLevels, trialMixValue, trialEstimate, trialSnapValue, trialRanges, trialRangeCount, luckChain } = createTrialSearch({ targetsOf, matchesAny, DIFFS, parseTime, snapRowHolds, widenedJustRate });

  const api = {
    TABLES, RANK_NAMES, searchBudget, buildMaster, memberView, snapView, plainDeck, memberLimits, snapLimit, makeContext, deckPower,
    leaderBonuses, cardEventBonus, eventEffects, eventHasChallenge, eventHasTry, eventSpecialSongs, describeEventBonus, payoff, boostRate, eventPoints, eventItems,
    charts, rankThresholds, battleThresholds, battleRequiredScore, scoreRankOf, rankProgress, search, searchSkip, searchAutoSkip, planEvent, currentEvent, perPowerFromMusicData, chartLengthsFromMusicData, musicView,
    chartNotesFromMusicData, trialHelper, trialMissions, trialLevels, trialMixValue, trialEstimate, trialSnapValue, trialRanges, trialRangeCount, luckChain,
    parseTime, comboBreakFactors, playShares, accuracyFactor, shareQuantiles, skillWeightsFromMusicData, skillFactor, skillKindOf, liveSkillTerms, liveSkillRate,
    battleFromMusicData, gekisouLevelsOf, battleRates, levelIncrement, memberGekisouInc, gekisouSkillRate, gekisouSupportMatch, gekisouSupportLevelRatio, gekisouSupportTerms, comboScope,
    gekisouSupportRate, gekisouSupportJustStack, justStackShare, widenedJustRate, justWindowRows, justWindowsOf, justProfile,
    deckJustProfile, justTimeline, deckJustBoost, justSegments, snapSkillKey, snapSkillClass, skillGaps, scoreScope, roughSnapRate,
    luckGaugeOf, luckGaugeBoost, gekisouSupportKind, comboCountOf, comboCountBoost, comboTimelineGain, comboRankScope, comboRangeCounts, rankChances, aboveChance, expectedPercent, MISSION_PT_OFFSET, gekisouSongType, gekisouSongGroups, roomPayoff, rewardModel, opponentLevels, gekisouRanks, gekisouKey, gekisouOut, OPPONENT_RANGE,
    arenaRule, arenaSongs, arenaPlacePoints, rankBonusPercents, arenaInput, kindProbes, eventActive, deckEventBonus,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Engine = api;
})(typeof self !== "undefined" ? self : this);
