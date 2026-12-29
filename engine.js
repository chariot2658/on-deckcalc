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

  const BP = 10000;
  // MasterEventEffect._eventBonusType (client enum; confirmed against in-game results).
  const EVENT_POINT = 0;
  const EVENT_ITEM = 1;
  const PARAMETER_ALL = 2;
  const RESOURCE_MEMBER = 2;
  const RESOURCE_SNAP = 3;
  const MUSIC_TYPE_ALL = 99;
  const LEADER_SLOT = 2;
  const EVENT_CHALLENGE = 1;
  const EVENT_TRY = 2;
  const RANK_NAMES = { 1: "E", 2: "D", 3: "C", 4: "B", 5: "A", 6: "S", 7: "SS" };

  const f32 = Math.fround;
  // FloorToInt((float)x / 10000f)
  const floorDiv = (x) => Math.floor(f32(f32(x) / BP));

  // ---------------------------------------------------------------------------------------------------------------
  // Master data

  const TABLES = [
    "MasterEvent", "MasterEventEffect", "MasterMemberCard", "MasterMemberCardLevel", "MasterMemberCardAwake",
    "MasterMemberCardLevelLimit", "MasterMemberCardRank", "MasterSupportCard", "MasterSupportCardLevel",
    "MasterSupportCardRank", "MasterCharacter", "MasterBand", "MasterTag", "MasterCharacterRank",
    "MasterCharacterTotalRank", "MasterLeaderSkillEffect", "MasterSkillTarget", "MasterSkillCondition",
    "MasterSkillConditionSet", "MasterSkillCumulativeCondition", "MasterVipRankBonus", "MasterParameter",
    "MasterLiveMusic", "MasterLiveMusicScore", "MasterLiveScoreRank", "MasterLiveEventPoint", "MasterLiveEventReward",
    "MasterChallengeLiveEventPoint", "MasterChallengeLiveEventReward", "MasterChallengeMusic", "MasterTryMusic", "MasterTryMission", "MasterLiveChallengePoint",
    "MasterLiveMusicBoostBonus", "MasterChallengeMusicBoostBonus", "MasterLiveSkill", "MasterLiveSkillEffect", "MasterText",
    "MasterBandItem", "MasterBandItemSkillEffect", "MasterLiveComboScoreBonus", "MasterGekisouSkill",
    "MasterGekisouSkillEffect", "MasterGekisouSupportSkill", "MasterGekisouSupportSkillEffect", "MasterLiveJudgementTiming",
    "MasterSupportSkillEffect", "MasterLiveNoteParameter", "MasterLiveSettings", "MasterLiveGekisouRankingScoreBonus", "MasterLiveGekisouLuckBonusLot",
    "MasterArenaSeason", "MasterArenaLeague", "MasterArenaLeagueRegulation", "MasterArenaRank", "MasterBattleLivePlace",
  ];

  function rows(table) {
    return Array.isArray(table) ? table : table && Array.isArray(table._allData) ? table._allData : [];
  }

  function byId(list) {
    const m = new Map();
    for (const r of list) m.set(r._id, r);
    return m;
  }

  /** Indexes the raw tables ({TableName: json}). `lang` is a MasterText column, e.g. "_traditionalChinese". */
  function buildMaster(raw, lang) {
    const t = {};
    for (const name of TABLES) t[name] = rows(raw[name]);
    const text = new Map();
    for (const r of t.MasterText) text.set(r._id, r[lang] || r._traditionalChinese || r._japanese || r._english || "");
    const params = new Map(t.MasterParameter.map((r) => [r._id, r._value]));
    const m = {
      t,
      text: (id) => (id && text.get(id)) || "",
      memberCards: byId(t.MasterMemberCard),
      snaps: byId(t.MasterSupportCard),
      characters: byId(t.MasterCharacter),
      bands: byId(t.MasterBand),
      tags: byId(t.MasterTag),
      skillTargets: byId(t.MasterSkillTarget),
      skillConditions: byId(t.MasterSkillCondition),
      cumulative: byId(t.MasterSkillCumulativeCondition),
      liveSkills: byId(t.MasterLiveSkill),
      gekisouSkills: byId(t.MasterGekisouSkill),
      gekisouSupportSkills: byId(t.MasterGekisouSupportSkill),
      musics: byId(t.MasterLiveMusic),
      bandsByScore: new Map(t.MasterLiveMusic.flatMap((mu) => DIFFS.map(([key]) => [mu[key], mu._bandIDs || []]))),
      musicScores: byId(t.MasterLiveMusicScore),
      events: byId(t.MasterEvent),
      param: (k) => Number(params.get(k)),
      memberLevel: new Map(),
      supportLevel: new Map(),
      memberAwake: new Map(),
      memberRank: new Map(),
      supportRank: new Map(),
      levelLimit: new Map(),
      conditionSets: new Map(),
      leaderEffects: new Map(),
      liveSkillEffects: new Map(),
      liveSkillMaxLevel: new Map(),
      gekisouSkillEffects: new Map(),
      gekisouSkillMaxLevel: new Map(),
      gekisouSupportSkillEffects: new Map(),
      gekisouSupportSkillMaxLevel: new Map(),
      supportSkillEffects: new Map(),
      bandItemEffects: new Map(),
    };
    for (const r of t.MasterMemberCardLevel) m.memberLevel.set(r._group + ":" + r._level, r);
    for (const r of t.MasterSupportCardLevel) m.supportLevel.set(r._group + ":" + r._level, r);
    for (const r of t.MasterMemberCardAwake) m.memberAwake.set(r._group + ":" + r._awakeCount, r);
    for (const r of t.MasterMemberCardRank) m.memberRank.set(r._group + ":" + r._rank, r);
    for (const r of t.MasterSupportCardRank) m.supportRank.set(r._group + ":" + r._rank, r);
    for (const r of t.MasterMemberCardLevelLimit) m.levelLimit.set(r._rarity + ":" + r._awakeCount, r._limitLevel);
    for (const r of t.MasterSkillConditionSet) {
      if (!m.conditionSets.has(r._group)) m.conditionSets.set(r._group, []);
      m.conditionSets.get(r._group).push(r);
    }
    for (const r of t.MasterLeaderSkillEffect) {
      const k = r._leaderSkillID + ":" + r._level;
      if (!m.leaderEffects.has(k)) m.leaderEffects.set(k, []);
      m.leaderEffects.get(k).push(r);
    }
    for (const r of t.MasterLiveSkillEffect) {
      const k = r._liveSkillID + ":" + r._level;
      if (!m.liveSkillEffects.has(k)) m.liveSkillEffects.set(k, []);
      m.liveSkillEffects.get(k).push(r);
      m.liveSkillMaxLevel.set(r._liveSkillID, Math.max(m.liveSkillMaxLevel.get(r._liveSkillID) || 1, r._level));
    }
    for (const r of t.MasterGekisouSkillEffect) {
      const k = r._gekisouSkillID + ":" + r._level;
      if (!m.gekisouSkillEffects.has(k)) m.gekisouSkillEffects.set(k, []);
      m.gekisouSkillEffects.get(k).push(r);
      m.gekisouSkillMaxLevel.set(r._gekisouSkillID, Math.max(m.gekisouSkillMaxLevel.get(r._gekisouSkillID) || 1, r._level));
    }
    for (const r of t.MasterGekisouSupportSkillEffect) {
      const k = r._gekisouSupportSkillID + ":" + r._level;
      if (!m.gekisouSupportSkillEffects.has(k)) m.gekisouSupportSkillEffects.set(k, []);
      m.gekisouSupportSkillEffects.get(k).push(r);
      const id = r._gekisouSupportSkillID;
      m.gekisouSupportSkillMaxLevel.set(id, Math.max(m.gekisouSupportSkillMaxLevel.get(id) || 1, r._level));
    }
    for (const r of t.MasterSupportSkillEffect) {
      const k = r._supportSkillID + ":" + r._level;
      if (!m.supportSkillEffects.has(k)) m.supportSkillEffects.set(k, []);
      m.supportSkillEffects.get(k).push(r);
    }
    // Judgement types that can be judged Just (inside a Just-count range of a live with Gekisou).
    m.justTypes = new Set(t.MasterLiveJudgementTiming.filter((r) => r._noteSimulateJudgement === 6).map((r) => r._noteJudgementType));
    for (const r of t.MasterBandItemSkillEffect) {
      const k = r._bandItemId + ":" + r._level;
      if (!m.bandItemEffects.has(k)) m.bandItemEffects.set(k, []);
      m.bandItemEffects.get(k).push(r);
    }
    // Combo bonus (type 0): [required combo, running binary32 sum of the factors], as ournotes-deck ComboTable.
    let comboAcc = 0;
    m.comboBonus = t.MasterLiveComboScoreBonus.filter((r) => r._comboBonusType === 0)
      .sort((a, b) => a._requiredComboCount - b._requiredComboCount)
      .map((r) => [r._requiredComboCount, (comboAcc = f32(comboAcc + r._bonusFactor))]);
    m.breakFactors = new Map();
    m.characterRankBonus = t.MasterCharacterRank.map((r) => [r._rank, r._bonus]).sort((a, b) => a[0] - b[0]);
    m.characterTotalRankBonus = t.MasterCharacterTotalRank.map((r) => [r._totalRank, r._bonus]).sort((a, b) => a[0] - b[0]);
    m.musicTypeBase = m.param("music_type_base_bonus_rate");
    m.musicTagBase = m.param("music_tag_base_bonus_rate");
    m.typeLinkBase = m.param("type_link_base_bonus_rate");
    return m;
  }

  function lastLe(pairs, key) {
    let v = 0;
    for (const [k, b] of pairs) if (k <= key) v = b;
    return v;
  }

  /** Max level of a member card at an awake count, and the highest awake count. */
  function memberLimits(m, card) {
    let maxAwake = 1;
    for (const r of m.t.MasterMemberCardAwake) if (r._group === card._memberCardAwakeGroup) maxAwake = Math.max(maxAwake, r._awakeCount);
    return { maxAwake, limit: (awake) => m.levelLimit.get(card._rarity + ":" + awake) || 1 };
  }

  function snapLimit(m, snap, rank) {
    const r = m.supportRank.get(snap._supportCardRankGroup + ":" + rank);
    return r ? r._limitLevel : 1;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Cards

  /**
   * Band item (強化樂團) percentages (BP) of a member, per stat, from `player.bandItems` ({itemId: level}, 0 = not
   * opened). As ournotes-deck bonus.rs BandItemMaps: each target of an effect row counts separately under its band,
   * character and card type, so a target naming both a band and a character of the member counts twice.
   */
  function bandItemBonus(m, items, characterId, bandId, cardType) {
    const acc = [0, 0, 0];
    for (const [item, level] of Object.entries(items || {})) {
      for (const r of m.bandItemEffects.get(item + ":" + Number(level)) || []) {
        for (const tid of r._skillTargetIDs || []) {
          const t = m.skillTargets.get(tid);
          if (!t) continue;
          let n = 0;
          if (t._bandID > 0 && t._bandID === bandId) n++;
          if (t._characterID > 0 && t._characterID === characterId) n++;
          if (t._cardType !== 0 && t._cardType === cardType) n++;
          for (let k = 0; k < n; k++) accumulate(r._skillEffectType, r._effectValue, acc);
        }
      }
    }
    return acc;
  }

  /** A member card the player owns, resolved: stats in whole points plus what the bonuses read. */
  function memberView(m, owned, player) {
    const c = m.memberCards.get(owned.id);
    if (!c) return null;
    const ch = m.characters.get(c._characterID);
    const lv = m.memberLevel.get(c._memberCardLevelGroup + ":" + owned.level);
    const aw = m.memberAwake.get(c._memberCardAwakeGroup + ":" + (owned.awake || 1));
    const rk = m.memberRank.get(c._memberCardRankGroup + ":" + (owned.rank || 1));
    if (!lv || !rk) return null;
    const max = [c._performancePowerMax, c._technicPowerMax, c._visualPowerMax];
    const lr = [lv._performanceRate, lv._technicRate, lv._visualRate];
    const ar = aw ? [aw._performanceRate, aw._technicRate, aw._visualRate] : [0, 0, 0];
    const rr = [rk._performanceRate, rk._technicRate, rk._visualRate];
    const power = [0, 1, 2].map(
      (i) =>
        Math.floor(f32(f32(lr[i] * max[i]) / BP)) +
        Math.floor(f32(f32(ar[i] / BP) * f32(max[i]))) +
        Math.floor(f32(f32(rr[i] * max[i]) / BP)),
    );
    const characterRanks = (player && player.characterRanks) || {};
    const live = m.liveSkills.get(c._liveSkillID);
    const skillMax = m.liveSkillMaxLevel.get(c._liveSkillID) || 1;
    const gekisouMax = m.gekisouSkillMaxLevel.get(c._gekisouSkillID) || 1;
    const gekisou = m.gekisouSkills.get(c._gekisouSkillID);
    const gekisouLevel = Math.min(gekisouMax, Math.max(1, Math.floor(Number(owned.gekisouSkillLevel) || 1)));
    return {
      kind: "member",
      liveSkillCategories: live ? live._skillCategories || [] : [],
      gekisouSkillCategories: gekisou ? gekisou._skillCategories || [] : [],
      gekisouMissionType: gekisou ? gekisou._gekisouMissionType || 0 : 0,
      liveSkillId: c._liveSkillID,
      liveSkillLevel: Math.min(skillMax, Math.max(1, Math.floor(Number(owned.skillLevel) || 1))),
      gekisouSkillId: c._gekisouSkillID || 0,
      gekisouSkillLevel: gekisouLevel,
      luckGauge: luckGaugeOf(m, c._gekisouSkillID, gekisouLevel),
      comboCount: comboCountOf(m, c._gekisouSkillID, gekisouLevel),
      id: c._id,
      assetId: c._assetID,
      characterId: c._characterID,
      bandId: ch ? ch._bandID : 0,
      cardType: c._cardType,
      rarity: c._rarity,
      tags: c._bestMusicTagIDs || [],
      level: owned.level,
      awake: owned.awake || 1,
      rank: owned.rank || 1,
      rankGroup: c._memberCardRankGroup,
      leaderSkillId: c._leaderSkillID,
      leaderSkillLevel: rk._leaderSkillLevel,
      musicTypeRate: rk._musicTypeBonusRate,
      musicTagRate: rk._musicTagBonusRate,
      power, // whole points [performance, technique, visual]
      characterRank: Number(characterRanks[c._characterID]) || 1,
      bandItemPct: bandItemBonus(m, player && player.bandItems, c._characterID, ch ? ch._bandID : 0, c._cardType),
    };
  }

  /** A snap the player owns: its power bonus percentage (BP) and what the bonuses read. */
  function snapView(m, owned) {
    const s = m.snaps.get(owned.id);
    if (!s) return null;
    const lv = m.supportLevel.get(s._supportCardLevelGroup + ":" + owned.level);
    const rk = m.supportRank.get(s._supportCardRankGroup + ":" + (owned.rank || 1));
    if (!lv) return null;
    const max = [s._performancePowerMax, s._technicPowerMax, s._visualPowerMax];
    const lr = [lv._performanceRate, lv._technicRate, lv._visualRate];
    const bands = [];
    for (const cid of s._characterIDs || []) {
      const ch = m.characters.get(cid);
      if (ch && !bands.includes(ch._bandID)) bands.push(ch._bandID);
    }
    // Snap skills at the levels the snap's rank gives (ournotes-deck cards.rs), as [skillId, level].
    const supportSkills = [];
    if (rk && s._supportSkillId01) supportSkills.push([s._supportSkillId01, rk._supportSkill01Level]);
    if (rk && s._supportSkillId02) supportSkills.push([s._supportSkillId02, rk._supportSkill02Level]);
    // Gekisou support skills (multiplayer lives only; they act when the paired member has a Gekisou skill).
    const gekisouSupportSkills = [];
    if (rk && s._gekisouSupportSkillId01) gekisouSupportSkills.push([s._gekisouSupportSkillId01, rk._gekisouSupportSkill01Level]);
    if (rk && s._gekisouSupportSkillId02) gekisouSupportSkills.push([s._gekisouSupportSkillId02, rk._gekisouSupportSkill02Level]);
    return {
      kind: "snap",
      id: s._id,
      supportSkills,
      gekisouSupportSkills,
      assetId: s._assetID,
      characterIds: s._characterIDs || [],
      bandIds: bands,
      cardType: s._cardType,
      rarity: s._rarity,
      level: owned.level,
      rank: owned.rank || 1,
      pct: [0, 1, 2].map((i) => floorDiv((lr[i] * max[i]) | 0)), // BP
      typeLinkRate: rk ? rk._cardTypeLinkBonusRate : null,
    };
  }

  /** A result deck for postMessage: its member and snap views back as owned cards, every other field as is. */
  function plainDeck(d) {
    return {
      ...d,
      members: d.members.map((v) => ({ id: v.id, level: v.level, awake: v.awake, rank: v.rank, skillLevel: v.liveSkillLevel, gekisouSkillLevel: v.gekisouSkillLevel })),
      snaps: d.snaps.map((s) => (s ? { id: s.id, level: s.level, rank: s.rank } : null)),
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Event bonuses

  function eventEffects(m, eventId) {
    return m.t.MasterEventEffect.filter((e) => e._eventId === eventId);
  }

  function eventHasChallenge(event) {
    return !!(event && event._challengeLiveEventPointGroup > 0);
  }

  function eventHasTry(m, event) {
    return !!(event && (event._eventType === EVENT_TRY || m.t.MasterTryMusic.some((r) => r._eventId === event._id)));
  }

  /** Special song list ({musicId, musicType}) for challenge or try mode, else null. */
  function eventSpecialSongs(m, event, mode) {
    if (!event) return null;
    if (mode === "challenge") {
      return m.t.MasterChallengeMusic.filter((r) => r._eventId === event._id).map((r) => ({ musicId: r._liveMusicId, musicType: r._musicType || 0 }));
    }
    if (mode === "try") {
      return m.t.MasterTryMusic.filter((r) => r._eventId === event._id).map((r) => ({ musicId: r._liveMusicId, musicType: r._liveMusicType || 0 }));
    }
    return null;
  }

  function effectValue(e, rank) {
    return e["_rank" + Math.min(Math.max(rank, 1), 5) + "EffectValue"] || 0;
  }

  function memberTarget(e, v) {
    if (e._resourceTypeConstraint !== RESOURCE_MEMBER) return false;
    if (e._characterId > 0 && e._characterId !== v.characterId) return false;
    if (e._bandId > 0 && e._bandId !== v.bandId) return false;
    if (e._cardType !== 0 && e._cardType !== v.cardType) return false;
    if (e._tagId > 0 && !v.tags.includes(e._tagId)) return false;
    return e._memberCardId < 1 || e._memberCardId === v.id;
  }

  function snapTarget(e, v) {
    if (e._resourceTypeConstraint !== RESOURCE_SNAP) return false;
    if (e._characterId > 0 && !v.characterIds.includes(e._characterId)) return false;
    if (e._bandId > 0 && !v.bandIds.includes(e._bandId)) return false;
    if (e._cardType !== 0 && e._cardType !== v.cardType) return false;
    if (e._tagId >= 1) return false;
    return e._supportCardId < 1 || e._supportCardId === v.id;
  }

  /** {point, item, param} in 1/10000 for one card. */
  function cardEventBonus(effects, v) {
    const out = { point: 0, item: 0, param: 0 };
    if (!v) return out;
    for (const e of effects) {
      const hit = v.kind === "member" ? memberTarget(e, v) : snapTarget(e, v);
      if (!hit) continue;
      const val = effectValue(e, v.rank);
      if (e._eventBonusType === EVENT_POINT) out.point += val;
      else if (e._eventBonusType === EVENT_ITEM) out.item += val;
      else if (e._eventBonusType === PARAMETER_ALL) out.param += val;
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Leader skill (ournotes-deck bonus.rs)

  function targetsOf(m, ids) {
    if (!ids || ids.length === 0) return null;
    return ids.map((i) => m.skillTargets.get(i)).filter(Boolean);
  }

  function isTargetMember(v, t) {
    if (t._bandID > 0 && t._bandID === v.bandId) return true;
    if (t._cardType !== 0 && t._cardType === v.cardType) return true;
    if (t._characterID > 0 && t._characterID === v.characterId) return true;
    if (t._tagID > 0 && v.tags.includes(t._tagID)) return true;
    const cats = t._liveSkillCategories || [];
    if (cats.length && v.liveSkillCategories.some((c) => cats.includes(c))) return true;
    const gcats = t._gekisouSkillCategories || [];
    if (gcats.length && v.gekisouSkillCategories.some((c) => gcats.includes(c))) return true;
    // e.g. Cute·Float's leader skill: +18% Vis to cards whose Gekisou skill is a Just mission (power.test.js, 402409).
    return t._gekisouMissionType > 0 && t._gekisouMissionType === v.gekisouMissionType;
  }

  const matchesAny = (v, ts) => !!ts && ts.some((t) => isTargetMember(v, t));

  function formationCondition(ctype, members, ts, music) {
    if (!ts) return true;
    if (ctype === 3000) return members.some((v) => matchesAny(v, ts));
    if (ctype === 3001) return members.every((v) => matchesAny(v, ts));
    if (ctype === 4012) return !!music && ts.some((t) => t._liveMusicType !== 0 && t._liveMusicType === music.musicType);
    return true;
  }

  function checkCondition(m, group, members, music) {
    if (group <= 0) return true;
    for (const cs of m.conditionSets.get(group) || []) {
      for (const cid of cs._conditionIds) {
        const c = m.skillConditions.get(cid);
        if (!c || c._conditionType === 0) continue;
        if (!formationCondition(c._conditionType, members, targetsOf(m, c._conditionTargetIDs), music)) return false;
      }
    }
    return true;
  }

  function cumulativeCount(m, cid, members, leader) {
    if (cid < 1) return 1;
    const row = m.cumulative.get(cid);
    if (!row) return 1;
    const ts = targetsOf(m, row._conditionTargetIDs);
    const L = members[leader];
    let n;
    switch (row._skillCumulativeConditionType) {
      case 3000: n = members.filter((v) => matchesAny(v, ts)).length; break;
      case 3001: n = members.filter((v, i) => i !== leader && matchesAny(v, ts)).length; break;
      case 3002: n = members.filter((v) => v.bandId === L.bandId).length; break;
      case 3003: n = members.filter((v) => v.bandId !== L.bandId).length; break;
      case 3004: n = new Set(members.map((v) => v.bandId)).size; break;
      case 3005: n = new Set(members.map((v) => v.cardType)).size; break;
      default: return 1;
    }
    const cap = row._maxCumulativeCount;
    return cap < 1 ? n : Math.min(n, cap);
  }

  function accumulate(type, value, acc) {
    if (type === 1000 || type === 1500) { acc[0] += value; acc[1] += value; acc[2] += value; }
    else if (type === 1001 || type === 1501) acc[1] += value;
    else if (type === 1002 || type === 1502) acc[2] += value;
    else if (type === 1003 || type === 1503) acc[0] += value;
  }

  /** Leader skill percentages (BP) of the five slots, `members[leader]` leading. */
  function leaderBonuses(m, members, leader, music) {
    const L = members[leader];
    const out = members.map(() => [0, 0, 0]);
    for (const e of m.leaderEffects.get(L.leaderSkillId + ":" + L.leaderSkillLevel) || []) {
      if (!checkCondition(m, e._skillConditionGroup, members, music)) continue;
      let value = e._effectValue;
      if ((e._skillEffectType & ~3) === 1500) value *= cumulativeCount(m, e._skillCumulativeConditionID, members, leader);
      const ts = targetsOf(m, e._skillTargetIDs);
      members.forEach((v, i) => {
        if (!ts || matchesAny(v, ts)) accumulate(e._skillEffectType, value, out[i]);
      });
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Deck power (ournotes-deck calc.rs slot_power). Every term is floored to whole points, so the deck power splits
  // exactly into a snap-independent part F(member, leader, music) and a snap part G(member, snap).

  // to_floor(b.mul(pct)) in whole points, b in whole points and pct in BP: floor((float)trunc(pct * b * 1e4 / 1e4) / 1e4f).
  const pctOf = (b, pct) => floorDiv(Math.trunc(pct * b));

  /** b: the member's stats before percentage bonuses (whole points), per stat. */
  function memberBase(m, v, ctx) {
    const eb = ctx.memberBonus.get(v) || { param: 0 };
    const cr = lastLe(m.characterRankBonus, v.characterRank);
    const ctr = lastLe(m.characterTotalRankBonus, ctx.totalRank);
    return v.power.map((p) => p + pctOf(p, eb.param) + cr + ctr + (ctx.flatBonus || 0));
  }

  /** Snap-independent slot power (whole points summed over the three stats). */
  function slotF(m, v, leaderPct, music, ctx) {
    const b = memberBase(m, v, ctx);
    let total = 0;
    for (let i = 0; i < 3; i++) {
      let x = b[i];
      x += pctOf(b[i], v.bandItemPct[i]);
      if (music) {
        if (v.cardType === MUSIC_TYPE_ALL || music.musicType === MUSIC_TYPE_ALL || v.cardType === music.musicType)
          x += pctOf(b[i], m.musicTypeBase + v.musicTypeRate + (music.typeBonusRate || 0));
        if (v.tags.some((tg) => music.tags.includes(tg)))
          x += pctOf(b[i], m.musicTagBase + v.musicTagRate + (music.tagBonusRate || 0));
      }
      x += pctOf(b[i], leaderPct[i]);
      x += pctOf(b[i], ctx.vipPct);
      total += x;
    }
    return total;
  }

  /** Snap part of a slot: snap percentage (with its event parameter bonus) and the type link. */
  function slotG(m, v, s, ctx) {
    if (!s) return 0;
    const b = memberBase(m, v, ctx);
    const sb = ctx.snapBonus.get(s) || { param: 0 };
    let total = 0;
    const link = v.cardType === s.cardType && s.typeLinkRate !== null ? m.typeLinkBase + s.typeLinkRate : 0;
    for (let i = 0; i < 3; i++) {
      total += pctOf(b[i], s.pct[i] + sb.param);
      if (link) total += pctOf(b[i], link);
    }
    return total;
  }

  /** Exact deck power of members (slot order, index 2 leads) and snaps (same order, null allowed). */
  function deckPower(m, members, snaps, music, ctx) {
    const lead = leaderBonuses(m, members, LEADER_SLOT, music);
    let p = 0;
    members.forEach((v, i) => {
      p += slotF(m, v, lead[i], music, ctx) + slotG(m, v, snaps[i], ctx);
    });
    return p;
  }

  /** Player-level context shared by every deck. */
  function makeContext(m, player, eventId, memberViews, snapViews, mode) {
    const effects = eventId ? eventEffects(m, eventId) : [];
    const ranks = (player && player.characterRanks) || {};
    let totalRank = 0;
    for (const c of m.characters.values()) {
      if (!c._isNonPlayable) totalRank += Number(ranks[c._id]) || 1;
    }
    let vip = 0;
    for (const r of m.t.MasterVipRankBonus) if (r._vipBonusType === 7 && r._vipRank === (player.vipRank || 1)) vip = r._value;
    const ctx = {
      effects,
      totalRank,
      vipPct: vip,
      flatBonus: Number(player.flatBonus) || 0,
      memberBonus: new Map(),
      snapBonus: new Map(),
    };
    // The parameter bonus (type 2) is not in a normal live's formation power nor its solo score (results/IMG_0038,
    // IMG_0040), but a challenge live or try music applies it to both (results/IMG_0041: 244053 shown = model with it).
    // Normal lives count it only when asked for.
    const withParam = mode === "challenge" || mode === "try" || !!player.eventParameters;
    const bonus = (v) => {
      const b = cardEventBonus(effects, v);
      if (!withParam) b.param = 0;
      return b;
    };
    for (const v of memberViews) ctx.memberBonus.set(v, bonus(v));
    for (const s of snapViews) ctx.snapBonus.set(s, bonus(s));
    return ctx;
  }

  // ---------------------------------------------------------------------------------------------------------------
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
    for (const [r, req] of thresholds) if (req <= score) rank = r;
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
  function snapStates(G, snapPoint, snapItem, nSnaps, X, slotCache = null, jd = null) {
    // Per slot, the snaps that may go there (rates Xr, with lo and hi in place of them when given). Snaps that
    // `skip(i, j)` marks are kept and do not count among the five. G and X rows are immutable within a search. The
    // same member/profile appears in many sets: compute its eligible snaps once (in `cache`, for one skip rule),
    // retaining snap-index tie order. Dynamic effectiveG rows are weak keys and can be collected.
    const slotOks = (Xr, lo, hi, skip, cache) => G.map((g, i) => {
      const x = Xr ? Xr[i] : null;
      const l = lo ? lo[i] : x;
      const h = hi ? hi[i] : x;
      const ck = h || g;
      let byX = cache && cache.get(g);
      if (byX && byX.has(ck)) return byX.get(ck);
      const ok = new Uint8Array(nSnaps);
      const atLeast = (k, j) => snapPoint[k] >= snapPoint[j] && snapItem[k] >= snapItem[j] && g[k] >= g[j] && (!x || l[k] >= h[j]);
      for (let j = 0; j < nSnaps; j++) {
        if (skip && skip(i, j)) {
          ok[j] = 1;
          continue;
        }
        let n = 0;
        for (let k = 0; k < nSnaps && n < 5; k++) {
          if (k !== j && !(skip && skip(i, k)) && atLeast(k, j) && (k < j || !atLeast(j, k))) n++;
        }
        if (n < 5) ok[j] = 1;
      }
      if (cache) {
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
    }
    const winAny = jd ? useful.filter((j) => [0, 1, 2, 3, 4].some((i) => slotOk[i][j] && jd.wins(i, j))) : [];
    if (winAny.length) useful.splice(0, useful.length, ...winAny, ...useful.filter((j) => !winAny.includes(j)));
    // Pareto front in (pt, it, x, power): what the callers rank states by is monotone in all four, and a dominated
    // partial state stays dominated whatever snaps are added to it. Ties keep the earlier state. Without bonuses (the
    // score objective) the front is in (x, power) alone: one sweep down the power order.
    const flat = snapPoint.every((p) => p === 0) && snapItem.every((p) => p === 0);
    const front1 = (list) => {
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
    const step = (states, j) => {
      const next = states.map((b) => b.slice());
      const isWin = winAny.includes(j);
      for (let mask = 0; mask < 32; mask++) {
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
      return next.map((b, mask) => (b.length > states[mask].length ? front(b) : b));
    };
    if (jd && jd.value && X && jd.hiOf && flat && winAny.length) return twoPhase();
    if (jd && !X && winAny.length) return shared();
    let states = empty();
    for (const j of useful) states = step(states, j);
    return front([].concat(...states));

    // Without pair rates in the DP (points) the other snaps add the same at every profile, so their DP runs once, from
    // the empty deck: per free-slot mask the front over its subsets completes each window state. Placing them on each
    // profile's states instead pushed ~40000 states per member set on the user's roster (~655 window states, ~108
    // profiles).
    function shared() {
      let s1 = empty();
      for (const j of winAny) s1 = step(s1, j);
      let s2 = empty();
      for (const j of useful.slice(winAny.length)) s2 = step(s2, j);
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
        for (const a of s1[m1]) {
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
        for (let mask = 0; mask < 32; mask++) {
          if (!added[mask]) continue;
          for (const [prof, l] of added[mask]) {
            const old = s1[mask].get(prof);
            s1[mask].set(prof, front1(old ? old.concat(l) : l));
          }
        }
      }
      const rest = [];
      for (let j = 0; j < nSnaps; j++) if (!winAny.includes(j)) rest.push(j);
      // Per mask of the slots taken, the most the other snaps (distinct, each slot taking one of its five largest) can
      // add on the free ones in rows Xr (power: G); a slot may stay empty.
      const remOf = (Xr) => {
        const use = new Set();
        for (let i = 0; i < 5; i++) {
          const r = Xr[i];
          const top = [];
          for (const j of rest) {
            if (top.length < 5) top.push(j);
            else {
              let lo = 0;
              for (let t = 1; t < 5; t++) if (r[top[t]] < r[top[lo]]) lo = t;
              if (r[j] > r[top[lo]]) top[lo] = j;
            }
          }
          for (const j of top) use.add(j);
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
        let s2 = empty();
        for (const j of rest) {
          if (!ok.some((o) => o[j])) continue;
          const next = s2.map((b) => b.slice());
          for (let mask = 0; mask < 32; mask++) {
            for (const st of s2[mask]) {
              for (let i = 0; i < 5; i++) {
                if (mask & (1 << i) || !ok[i][j]) continue;
                next[mask | (1 << i)].push({ pt: 0, it: 0, x: st.x + Xp[i][j], power: st.power + G[i][j], pick: { i, j, prev: st.pick } });
              }
            }
          }
          s2 = next.map((b, mask) => (b.length > s2[mask].length ? front1(b) : b));
        }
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
  function bestAssignment(W, nSnaps) {
    // A slot takes one of its five largest weights (snapStates' argument), so only those snaps enter the DP.
    const use = new Uint8Array(nSnaps);
    for (let i = 0; i < 5; i++) {
      const top = [];
      for (let j = 0; j < nSnaps; j++) {
        if (top.length < 5) top.push(j);
        else {
          let lo = 0;
          for (let t = 1; t < 5; t++) if (W[i][top[t]] < W[i][top[lo]]) lo = t;
          if (W[i][j] > W[i][top[lo]]) top[lo] = j;
        }
      }
      for (const j of top) use[j] = 1;
    }
    const best = new Float64Array(32);
    for (let j = 0; j < nSnaps; j++) {
      if (!use[j]) continue;
      for (let mask = 31; mask >= 0; mask--) {
        const b = best[mask];
        for (let i = 0; i < 5; i++) {
          const bit = 1 << i;
          if (mask & bit) continue;
          const x = b + W[i][j];
          if (x > best[mask | bit]) best[mask | bit] = x;
        }
      }
    }
    let a = 0;
    for (let mask = 0; mask < 32; mask++) if (best[mask] > a) a = best[mask];
    return a;
  }

  /**
   * bestAssignment with exactly `k` slots holding a snap that `mk[i][j]` (1 or 0) marks (a Just window), -Infinity
   * when none can. A slot takes one of its five largest weights among the marked snaps or among the others.
   */
  function bestAssignmentK(W, nSnaps, mk, k) {
    const use = new Uint8Array(nSnaps);
    for (let i = 0; i < 5; i++) {
      for (const marked of [0, 1]) {
        const top = [];
        for (let j = 0; j < nSnaps; j++) {
          if (mk[i][j] !== marked) continue;
          if (top.length < 5) top.push(j);
          else {
            let lo = 0;
            for (let t = 1; t < 5; t++) if (W[i][top[t]] < W[i][top[lo]]) lo = t;
            if (W[i][j] > W[i][top[lo]]) top[lo] = j;
          }
        }
        for (const j of top) use[j] = 1;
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
          for (let i = 0; i < 5; i++) {
            const bit = 1 << i;
            if (mask & bit) continue;
            const n2 = n + mk[i][j];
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
  function assignmentBoundK(W, nSnaps, mk, k) {
    let a = 0;
    const gain = [];
    for (let i = 0; i < 5; i++) {
      let on = -Infinity;
      let off = 0;
      for (let j = 0; j < nSnaps; j++) {
        if (mk[i][j]) on = Math.max(on, W[i][j]);
        else off = Math.max(off, W[i][j]);
      }
      a += off;
      if (on > -Infinity) gain.push(on - off);
    }
    if (gain.length < k) return -Infinity;
    gain.sort((x, y) => y - x);
    for (let t = 0; t < k; t++) a += gain[t];
    return a;
  }

  // ---------------------------------------------------------------------------------------------------------------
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
    for (const s of (md && md.songs) || []) {
      for (const c of s.charts || []) {
        const span = (c.lastJudgedNoteMs - c.firstNoteMs) / 1000;
        if (c.notes && c.notes.judged > 0 && span > 0) noteRate.set(c.scoreId, c.notes.judged / span);
        const off = c.deck && c.deck.offSeeds && c.deck.offSeeds[0];
        if (!off || !off.weights) continue;
        const w = new Float64Array(kinds.length);
        off.weights.forEach((row, q) => {
          if (row) w[q] = row.reduce((a, b) => a + (b || 0), 0) / 5;
        });
        byScore.set(c.scoreId, w);
      }
    }
    return { kinds, byScore, noteRate };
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

  /**
   * Pairings that score alike (snapSkillKey's member part and the same effect rows acting) share a class: the effect
   * rows of the snap's skills, without their ids. A condition group of member conditions (5000) alone is decided here
   * (as the replay does: any condition set whose conditions all hold) and becomes T or F, a row whose condition or
   * trigger group is F never acting; a group without member conditions stays by id, and one mixing them keeps the
   * pairing's own key. null as for snapSkillKey.
   */
  function snapSkillClass(m, v, s) {
    const key = snapSkillKey(m, v, s);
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
          rest[f] = d ? "T" : "F";
        }
        if (acts) rows.push(JSON.stringify(rest));
      }
    }
    return key.slice(0, key.indexOf("|")) + "|" + rows.sort().join(";");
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
   * breaks (combo breaks per live)}. Each non-Perfect note is taken as a Great (80%). Break positions are uniform
   * distinct judged notes: enumerated for one break, sampled (fixed seed) for more. A fraction of a break mixes
   * the two neighbouring counts.
   */
  function playShares(m, scoreId, accuracy) {
    const great = accuracy ? 1 - 0.2 * Math.min(1, Math.max(0, 1 - (accuracy.perfectRate ?? 1))) : 1;
    const sc = m.musicScores.get(scoreId);
    const n = sc ? sc._fullComboCount : 0;
    const b = accuracy ? Math.min(n, Math.max(0, accuracy.breaks || 0)) : 0;
    if (!b || n < 2) return [[great, 1]];
    const k = Math.floor(b);
    const frac = b - k;
    let seed = 12345;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const F = b > 1 ? comboRunScores(m, n) : null;
    const of = (breaks, weight) => {
      if (!weight) return [];
      if (breaks === 0) return [[great, weight]];
      if (breaks === 1) return Array.from(comboBreakFactors(m, n), (x) => [great * x, weight / n]);
      if (breaks === n) return [[0, weight]];
      const N = 2000;
      return Array.from({ length: N }, () => {
        // Floyd's algorithm samples a uniform set of breaks without replacement.
        const misses = new Set();
        for (let j = n - breaks; j < n; j++) {
          const note = Math.floor(rnd() * (j + 1));
          misses.add(misses.has(note) ? j : note);
        }
        let sum = 0;
        let start = 0;
        for (const note of [...misses].sort((a, b) => a - b)) {
          sum += F[note - start];
          start = note + 1;
        }
        sum += F[n - start];
        return [great * (sum / F[n]), weight / N];
      });
    };
    return of(k, 1 - frac).concat(of(k + 1, frac));
  }

  /** Expected score share of a play on chart `scoreId` (the mean of playShares). */
  function accuracyFactor(m, scoreId, accuracy) {
    return playShares(m, scoreId, accuracy).reduce((a, [x, w]) => a + x * w, 0);
  }

  /** K equal-weight quantiles (ascending) of playShares, for rank chances in the search. */
  function shareQuantiles(m, scoreId, accuracy, K = 64) {
    const out = playShares(m, scoreId, accuracy).sort((a, b) => a[0] - b[0]);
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

  function* combinations(n, k, start = 0, prefix = []) {
    if (prefix.length === k) {
      yield prefix;
      return;
    }
    for (let i = start; i <= n - (k - prefix.length); i++) yield* combinations(n, k, i + 1, prefix.concat([i]));
  }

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

  function songBandHolds(m, c, scoreId) {
    const bands = m.bandsByScore.get(scoreId) || [];
    return c._conditionTargetIDs.some((id) => bands.includes(m.skillTargets.get(id)._bandID)) === c._isPositive;
  }

  /** Whether member `v` meets the member conditions (5000) and, given a score, song conditions (4013) of snap skill row `e`. */
  function snapRowHolds(m, v, e, scoreId) {
    for (const cs of e._skillConditionGroup > 0 ? m.conditionSets.get(e._skillConditionGroup) || [] : []) {
      for (const cid of cs._conditionIds) {
        const c = m.skillConditions.get(cid);
        if (c && c._conditionType === 4013 && scoreId != null && !songBandHolds(m, c, scoreId)) return false;
        if (c && c._conditionType === 5000 && matchesAny(v, targetsOf(m, c._conditionTargetIDs)) !== c._isPositive) return false;
      }
    }
    return true;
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
    return { n, max: cum._maxCumulativeCount };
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
   * keys (snapSkillKey) of the class. Returns {scoreIds, pairs: [{key, keys, memberKey (the key's member part), member,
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
    for (const [mo, v] of members) {
      for (const [so, s] of snaps) {
        const key = snapSkillKey(m, v, s);
        if (!key) continue;
        const cls = snapSkillClass(m, v, s);
        if (!pairs.has(cls)) pairs.set(cls, { key, keys: [], memberKey: key.slice(0, key.indexOf("|")), member: mo, snap: so });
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
  function search(input) {
    const t0 = Date.now();
    const m = input.master;
    const event = input.event;
    const mode = input.mode || "normal";
    const scoreMode = input.objective === "score";
    const player = input.player || {};
    const topK = input.topK || 5;
    const songTopK = input.songTopK || 1;
    const searchK = input.compareSongs ? Math.max(topK, songTopK) : topK;
    const accuracy = input.accuracy || null;
    // A room whose others are unknown (multi.auto): the payoff is the expected one over opponentLevels.
    const oppLevels = !scoreMode && mode === "normal" && input.multi && input.multi.players >= 1 && input.multi.auto ? opponentLevels(input.multi) : null;
    // The expected score is linear in the play share, so the score mode needs only its mean.
    const stochastic = !scoreMode && (!!(accuracy && accuracy.breaks > 0) || !!oppLevels);
    const sharesOf = new Map(); // scoreId -> {mean, max, q}
    const shares = (c) => {
      let v = sharesOf.get(c.scoreId);
      if (!v) {
        const out = playShares(m, c.scoreId, accuracy);
        v = {
          mean: out.reduce((a, [x, w]) => a + x * w, 0),
          max: Math.max(...out.map(([x]) => x)),
          q: stochastic ? shareQuantiles(m, c.scoreId, accuracy) : null,
        };
        // One play share (no combo breaks): every quantile is the same.
        v.det = !!v.q && v.q[0] === v.q[v.q.length - 1];
        sharesOf.set(c.scoreId, v);
      }
      return v;
    };
    const exclude = new Set((input.excludeMemberIds || []).map(Number));
    const members = input.members.filter((o) => !exclude.has(Number(o.id))).map((o) => memberView(m, o, player)).filter(Boolean);
    const snaps = input.snaps.map((o) => snapView(m, o)).filter(Boolean);
    const snapSlotCache = new WeakMap();
    const ctx = makeContext(m, player, event ? event._id : null, members, snaps, mode);
    // The score objective keeps the event's parameter bonus (a challenge live's power and score) and drops the rest.
    if (scoreMode) for (const b of [...ctx.memberBonus.values(), ...ctx.snapBonus.values()]) b.point = b.item = 0;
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
    const pairX = !!snapSkill || gkSup || roughSnaps;
    // The score objective plays one chart per group with pair rates; without measured snap skill rates, the charts
    // scoreScope would measure (a random song: one chart per song).
    const scope = scoreMode && gkSup && !snapSkill
      ? new Set(scoreScope(input, input.chartCandidateMargin ?? (randomSong ? 0 : undefined)).scoreIds) : null;
    const measured = snapSkill || measuredPts;
    const chartList = measured ? playable.filter((c) => measured.byScore.has(c.scoreId)) : scope ? playable.filter((c) => scope.has(c.scoreId)) : playable;
    if (chartList.length === 0) return { error: "no-charts", results: [] };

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
    const skillRateOf = (v, c) => liveRateOf(v, c.scoreId);
    const chartIdx = new Map(chartList.map((c, i) => [c, i]));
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
      const keysOf = (vs) => vs.map((v) => v.comboCount).filter(Boolean).sort();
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
      const at = (vs, k) => {
        const x = charts[k];
        if (!x) return 1;
        const cs = countsOf(vs)[k];
        const ps = vs.map(partsOf);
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
      // K's bound on each chart: the ranges' raw scores times (1 + pibar / 100) add up to at most the deck's score, so
      // K - 1 is at most the largest (pi - pibar) / (100 + pibar) of a COMBO range, pi at the most combo any five owned
      // members of different characters reach there (combos only grow with more count-up rows; every feasible multiset
      // of the owned keys, at most 462).
      const owned = new Map(); // key -> Set of characters
      for (const v of members) {
        if (!v.comboCount) continue;
        if (!owned.has(v.comboCount)) owned.set(v.comboCount, new Set());
        owned.get(v.comboCount).add(v.characterId);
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
      return { at, cap, apply };
    })();
    // Just windows (justWindowsOf): a snap of effect 4004 beside a member with a Gekisou skill raises the deck's Just rate
    // in the JUST ranges, so a deck plays everything Gekisou at its Just profile (justProfile, battleRates with it): the
    // chart's rate and its members' skills (`jw.delta`, added to the deck's pair rate) and its pairs (supOf at the
    // profile). The snap DP carries the profile in its states (snapStates' `jd`). Bounds play every deck at the strongest
    // profile five snaps make (`jw.top(5)`), where gains only rise, and also without windows, as JUST時機支援's gains fall.
    const jw = (() => {
      // At Just rate 0 or 1 (or none: battleRates takes 1) a window changes nothing (widenedJustRate).
      if (!bt || !(multi.justRate > 0 && multi.justRate < 1)) return { on: false };
      const isWin = snaps.map((s) => (s.gekisouSupportSkills || []).some(([id, lv]) => justWindowRows(m, id, lv).rows.length > 0));
      const justIdx = [];
      chartList.forEach((c, i) => ((battle.byScore.get(c.scoreId) || { missions: [] }).missions.includes(3) && justIdx.push(i)));
      if (!isWin.some(Boolean) || !justIdx.length) return { on: false };
      const isJust = new Uint8Array(chartList.length);
      for (const i of justIdx) isJust[i] = 1;
      // A profile changes only the charts with a JUST range: battleRates at it covers those.
      const only = new Set(justIdx.map((i) => chartList[i].scoreId));
      const bts = new Map(); // profile key -> battleRates
      const btOf = (prof) => {
        if (!prof) return bt;
        if (!bts.has(prof.key)) bts.set(prof.key, battleRates(battle, gekisouRanks(multi), multi.justRate, prof, only));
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
            return r + gekisouSkillRate(m, battle, b, v, c.scoreId, input.gekisouLevels);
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
    })();
    // Gekisou interactions the pairs miss (gekisouSupportTerms measured each support skill beside a member whose own
    // Gekisou skill does nothing): a member's LUCK gauge skill brings more rushes, which every LUCKY RUSH 分數UP of the
    // deck acts in (luckGaugeBoost), and a member's COMBO count-up skill makes every COMBO-stacking support skill of the
    // deck stack sooner (comboBoost). A deck's boost profile `g` (boostOf; null without any) gives, per chart of
    // chartList, the share each kind of support gain grows by: `rush`, and `combo` by member match. Bounds and card
    // pruning use the largest, `gMax` (each chart's largest gauge gain and COMBO saturation).
    const comboData = gkSup && input.comboBoost ? input.comboBoost : null;
    const comboOf = (c) => (comboData ? comboData.byScore.get(c.scoreId) || (comboData.byMusic && comboData.byMusic.get(c.musicId)) || null : null);
    const comboCharts = chartList.map(comboOf);
    const boosts = new Map(); // profile key -> profile
    const boostOf = (vs) => {
      if (!gkSup) return null;
      const gauges = new Set();
      const keys = [];
      for (const v of vs) {
        if (v.luckGauge) gauges.add(v.gekisouSkillId + ":" + v.gekisouSkillLevel);
        if (comboData && v.comboCount) keys.push(v.comboCount);
      }
      if (!gauges.size && !keys.length) return null;
      keys.sort();
      const key = [...gauges].sort().join(",") + "|" + keys.join(",");
      if (!boosts.has(key)) {
        boosts.set(key, {
          key,
          rush: Float64Array.from(chartList, (c) => luckGaugeBoost(m, battle, bt, vs, c.scoreId)),
          combo: [0, 1].map((match) => Float64Array.from(comboCharts, (cb) => (cb ? comboCountBoost(cb, keys, match) : 0))),
        });
      }
      return boosts.get(key);
    };
    const gMax = gkSup
      ? {
          key: "max",
          rush: Float64Array.from(chartList, (c) => luckGaugeBoost(m, battle, bt, members, c.scoreId)),
          combo: [0, 1].map((match) => Float64Array.from(comboCharts, (cb) => (cb && members.some((v) => v.comboCount) ? cb.s[match] : 0))),
        }
      : null;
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
    // Just and boost profiles are one object per key (jw, boostOf), so the caches key on them.
    const supCache = new Map(); // key -> {all, rush, combo: [by match] (the parts a profile raises, or null), by: boost profile -> gains} or null
    const supAt = new Map(); // Just profile -> key -> the same at it
    const supOf = (v, j, g = null, prof = null) => {
      if (!supKeys.has(v)) {
        const match = (id) => (gekisouSupportMatch(m, v, id, m.gekisouSupportSkillMaxLevel.get(id) || 1) ? 1 : 0);
        supKeys.set(v, snaps.map((s, k) => (v.gekisouSkillId && s.gekisouSupportSkills.length ? k + "|" + s.gekisouSupportSkills.map(([id]) => match(id)).join("") : null)));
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
        const parts = { rush: new Float64Array(nC), combo0: new Float64Array(nC), combo1: new Float64Array(nC) };
        const b = prof ? jw.btOf(prof) : bt;
        // A Just profile changes only charts with a JUST range: the others copy the gains without one.
        const e0 = prof ? (supOf(v, j), supCache.get(key0)) : null;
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
          for (const [, x, kind, match] of gekisouSupportTerms(m, battle, b, v, snaps[j], c.scoreId, input.gekisouSupportLevels)) {
            all[i] += x;
            if (kind === "rush") parts.rush[i] += x;
            if (kind === "combo") parts[match ? "combo1" : "combo0"][i] += x;
          }
        });
        const some = (a) => (a.some((x) => x !== 0) ? a : null);
        cache.set(key0, all.some((x) => x !== 0) ? { all, rush: some(parts.rush), combo: [some(parts.combo0), some(parts.combo1)], by: new Map() } : null);
      }
      const e = cache.get(key0);
      if (!e || !g || !(e.rush || e.combo[0] || e.combo[1])) return e ? e.all : null;
      let a = e.by.get(g);
      if (!a) {
        e.by.set(g, (a = e.all.map((x, i) =>
          x + (e.rush ? g.rush[i] * e.rush[i] : 0) + (e.combo[0] ? g.combo[0][i] * e.combo[0][i] : 0) + (e.combo[1] ? g.combo[1][i] * e.combo[1][i] : 0))));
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
    const pairOf = (v, j, g = null, prof = null) => {
      let byG = pairCache.get(v);
      if (!byG) pairCache.set(v, (byG = new Map()));
      let byP = byG.get(g);
      if (!byP) byG.set(g, (byP = new Map()));
      let row = byP.get(prof);
      if (!row) byP.set(prof, (row = new Array(snaps.length)));
      if (row[j] === undefined) {
        const a = gkSup ? supOf(v, j, g, prof) : null;
        const b = roughOf(v, j);
        if (a && b) {
          if (!combinedPairs.has(a)) combinedPairs.set(a, new Map());
          const byRough = combinedPairs.get(a);
          if (!byRough.has(b)) byRough.set(b, a.map((x, i) => x + b[i]));
          row[j] = byRough.get(b);
        } else row[j] = a || b;
      }
      return row[j];
    };
    // Measured snap skill rates of member v per chart of chartList (per snap), or null without them.
    const snapX = new Map();
    const snapXOf = (v) => {
      if (!snapSkill) return null;
      if (!snapX.has(v)) {
        const keys = snaps.map((s) => snapSkillKey(m, v, s));
        snapX.set(v, chartList.map((c) => {
          const rates = snapSkill.byScore.get(c.scoreId);
          return Float64Array.from(keys, (k) => (k ? rates.get(k) || 0 : 0));
        }));
      }
      return snapX.get(v);
    };
    const supportOf = (v, j, g, prof = null) => (pairPts ? pairOf(v, j, g, prof) : gkSup ? supOf(v, j, g, prof) : null);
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
      const gk = (g ? g.key : "") + (prof ? "#" + prof.key : "") + (only ? "|" + only.key : "") + (prof && sub ? "@" + sub.key : "");
      if (!bestPairs.has(gk)) bestPairs.set(gk, new Map());
      const byV = bestPairs.get(gk);
      if (!byV.has(v)) {
        // A profile changes only the JUST charts: the others keep the best pairing without one. With `sub` ({key, idx}),
        // only the charts at idx are computed at the profile (the others hold the pairing without it).
        const out = prof ? Float64Array.from(bestPairOf(v, g, null, only)) : new Float64Array(chartList.length);
        const idx = prof ? (sub ? sub.idx : jw.justIdx) : null;
        const xs = snapXOf(v);
        const sources = scoreMode ? sourcesOf(v, g, prof) : null;
        for (let j = 0; j < snaps.length; j++) {
          if (only && !only.has(j)) continue;
          const sup = sources ? sources[j] : supportOf(v, j, g, prof);
          const n = idx ? idx.length : out.length;
          for (let t = 0; t < n; t++) {
            const i = idx ? idx[t] : t;
            const x = xs ? xs[i][j] : 0;
            const r = sup ? x + sup[i] : x;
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
    const snapsOf = pairX ? new Map(members.map((v) => [v, snapRatesOf(v, everyChart, gMax)])) : null;
    const snapsOf0 = pairX && gMax ? new Map(members.map((v) => [v, snapRatesOf(v, everyChart, null)])) : null;
    // With Just windows, skills and pairs also at the strongest profile (they are linear in the ranges' Just rates, or
    // rise with them), and only a card with a Gekisou skill takes a window.
    const topM = jw.on ? jw.top(members, 5) : null;
    const skillsOfTop = topM ? new Map(members.map((v) => [v, jw.skillAt(topM, v)])) : null;
    const snapsOfTop = topM && pairX ? new Map(members.map((v) => [v, snapRatesOf(v, everyChart, gMax, topM)])) : null;
    const sameList = (x, y) => x.length === y.length && x.every((e) => y.includes(e));
    const leaderAsGood = (b, a) =>
      !isUsefulLeader(a) || (a.leaderSkillId === b.leaderSkillId && b.leaderSkillLevel >= a.leaderSkillLevel);
    const skillAsGood = (b, a) => {
      if (topM && a.gekisouSkillId && !b.gekisouSkillId) return false;
      for (const of of [skillsOf, skillsOfTop]) {
        if (!of) continue;
        const kb = of.get(b), ka = of.get(a);
        for (let i = 0; i < kb.length; i++) if (kb[i] < ka[i]) return false;
      }
      for (const of of [snapsOf, snapsOf0, snapsOfTop]) {
        if (!of) continue;
        const xb = of.get(b), xa = of.get(a);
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
        const x = snapsOf ? Math.max(0, ...snapsOf.get(v)[i]) : 0;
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
    function forEachSet(fn) {
      const vs = [0, 0, 0, 0, 0];
      for (const cs of combinations(charLists.length, 5)) {
        const lists = cs.map((c) => charLists[c]);
        const idx = [0, 0, 0, 0, 0];
        for (;;) {
          for (let i = 0; i < 5; i++) vs[i] = lists[i][idx[i]];
          fn(vs);
          let k = 4;
          while (k >= 0 && ++idx[k] >= lists[k].length) idx[k--] = 0;
          if (k < 0) break;
        }
      }
    }
    const bucketOf = new Map(); // pt * 1e7 + it -> bucket
    const bPt = [];
    const bIt = [];
    const bCount = [];
    let nSets = 0;
    forEachSet((vs) => {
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
      bCount[b]++;
      nSets++;
    });
    const B = bPt.length;
    const bStart = new Int32Array(B);
    const bEnd = new Int32Array(B);
    for (let b = 1; b < B; b++) bStart[b] = bStart[b - 1] + bCount[b - 1];
    bEnd.set(bStart);
    const setV = N > 256 ? new Uint16Array(nSets * 5) : new Uint8Array(nSets * 5);
    const setSU = new Int32Array(nSets);
    const setEnum = new Int32Array(nSets); // enumeration order: ties break as in the stable sort this replaced
    let nEnum = 0;
    forEachSet((vs) => {
      const pt = ptOf[vs[0]] + ptOf[vs[1]] + ptOf[vs[2]] + ptOf[vs[3]] + ptOf[vs[4]];
      const it = itOf[vs[0]] + itOf[vs[1]] + itOf[vs[2]] + itOf[vs[3]] + itOf[vs[4]];
      const s = bEnd[bucketOf.get(pt * 1e7 + it)]++;
      let lt = 0;
      for (let L = 0; L < 5; L++) {
        const r = vs[L] * N;
        const x = LT[r + vs[0]] + LT[r + vs[1]] + LT[r + vs[2]] + LT[r + vs[3]] + LT[r + vs[4]];
        if (x > lt) lt = x;
      }
      setSU[s] = lt + gOf[vs[0]] + gOf[vs[1]] + gOf[vs[2]] + gOf[vs[3]] + gOf[vs[4]];
      for (let i = 0; i < 5; i++) setV[s * 5 + i] = vs[i];
      setEnum[s] = nEnum++;
    });
    // Sets are numbered in bucket order; within a bucket, in enumeration order.
    const setOf = (s) => {
      const vs = [];
      let g = 0;
      for (let i = 0; i < 5; i++) {
        const v = setV[s * 5 + i];
        vs.push(allCand[v]);
        g += gOf[v];
      }
      return { vs, pt: bPt[bucketIdx(s)], it: bIt[bucketIdx(s)], g };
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
    const bfF = new Int32Array(nSets); // exact best F per group, -1 = not yet computed
    const bfL = new Int8Array(nSets);
    const boostBySet = new Map(); // only visited sets; the profile is independent of the song and leader
    const setBoost = (s, vs) => {
      if (!boostBySet.has(s)) boostBySet.set(s, boostOf(vs));
      return boostBySet.get(s);
    };

    /**
     * Visits sets in descending upper bound `ubOf(s, T)` (ties in enumeration order) while that bound reaches
     * `threshold()` (which only rises). Exact bounds are computed only for sets a bucket bound can't rule out: `T`'s
     * payoff is a step function of power (it changes only at the table's power breakpoints), so a bucket splits into
     * levels between breakpoints, each bounded by its lowest power and the bucket's pt/it; `powBound` places sets.
     */
    function bestFirst(T, bMax, powBound, ubOf, threshold, visit) {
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
          for (let s = bStart[b]; s < bEnd[b]; s++) {
            const p = powBound(s);
            if (p < lo || p >= hi) continue;
            const key = ubOf(s, T);
            if (key >= th) sets.push({ key, s, e: setEnum[s] });
          }
          if (k > 0) buckets.push({ key: levelUb(b, k - 1), b, k: k - 1 });
        }
        if (!sets.size) break;
        const x = sets.pop();
        if (x.key < threshold()) break;
        visit(x.s);
      }
    }

    // Score mode: the payoff is the expected score, linear in power, so there are no breakpoints to split buckets at (and
    // with no event bonuses one bucket holds every set). Each group sorts the sets into bins by powBound once
    // (binSets, a counting sort), and walkScore visits the bins from the top, bounding a bin by its largest powBound at
    // T's best rate, then the sets by ubOf, and a set ubOf leaves by `refine` (or null), a tighter bound, before it is
    // visited. `refine` goes in steps ({start(s) -> state, step(s, state, threshold), key(state), done(state)}): a set's key
    // is the smaller of ubOf and the bound so far, and it goes back to the heap after each step.
    const NB = 4096;
    let bins = null;
    let binPow = null;
    let binOrder = null;
    function binSets(powBound) {
      if (!binPow) {
        binPow = new Int32Array(nSets);
        binOrder = new Int32Array(nSets);
      }
      let lo = Infinity;
      let hi = -Infinity;
      for (let s = 0; s < nSets; s++) {
        const p = powBound(s);
        binPow[s] = p;
        if (p < lo) lo = p;
        if (p > hi) hi = p;
      }
      const w = (hi - lo + 1) / NB;
      const binOf = (p) => Math.min(NB - 1, Math.floor((p - lo) / w));
      const start = new Int32Array(NB + 1);
      const max = new Float64Array(NB).fill(-Infinity);
      for (let s = 0; s < nSets; s++) {
        const b = binOf(binPow[s]);
        start[b + 1]++;
        if (binPow[s] > max[b]) max[b] = binPow[s];
      }
      for (let b = 0; b < NB; b++) start[b + 1] += start[b];
      const fill = start.slice(0, NB);
      for (let s = 0; s < nSets; s++) binOrder[fill[binOf(binPow[s])]++] = s;
      return { start, max, order: binOrder };
    }
    function walkScore(T, bMax, powBound, ubOf, threshold, visit, refine = null, kc = 1) {
      const { start, max, order } = bins;
      const rMax = T.rate.get(T.best) * kc;
      const sets = new Heap((x, y) => x.key > y.key || (x.key === y.key && x.e < y.e));
      let b = NB - 1;
      for (;;) {
        while (b >= 0) {
          if (start[b] === start[b + 1]) {
            b--;
            continue;
          }
          const key = max[b] * rMax;
          if (key < threshold() || (sets.size && key < sets.top().key)) break;
          const th = threshold();
          for (let i = start[b]; i < start[b + 1]; i++) {
            const s = order[i];
            const k = ubOf(s, T);
            if (k >= th) sets.push({ key: k, s, e: setEnum[s] });
          }
          b--;
        }
        if (!sets.size) break;
        const x = sets.pop();
        if (x.key < threshold()) break;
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
    // An optimistic table (`opt`) bounds the expected payoff by each level on its own chart, at the best play share
    // (choose); per level the step table at its thresholds (mixSubs, built when needed) gives the power breakpoints
    // between which that bound is constant. A mean table holds the `cands` (with their rate `rp`) that give the
    // expected payoff on one chart (chooseExpected): per level and rank the three charts needing the least power.
    function mixTable(list, rateP, rate, optimistic) {
      const base = { mix: true, list, need: new Map(), rankList: [], rankFor: null, frontier: null, rate };
      if (optimistic) return { ...base, opt: true, cands: null };
      let picked = list;
      if (list.length > 3) {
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
        let sc = 0;
        for (let j = 0; j < oppLevels.length; j++) {
          let r = -1;
          let low = 0;
          for (const c of rt.list) {
            const th = levelThresholds(c)[j];
            low = th[th.length - 1][0];
            const y = power * rt.rate.get(c);
            for (const [rk, req] of th) {
              if (req <= y) {
                if (rk > r) r = rk;
                break;
              }
            }
          }
          if (r < 0) r = low;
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
        if (cd.rp !== undefined) {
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
          const sup = pairOf(v, j, g, prof);
          let x = 0;
          if (sup) for (const ci of idx) x += sup[ci];
          e.row[j] = sup ? x / idx.length : 0;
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
        const sup = pairOf(members[p.i], p.j, g, prof);
        if (sup) for (let c = 0; c < idx.length; c++) out[c] += sup[idx[c]];
      }
      if (d) for (let c = 0; c < idx.length; c++) out[c] += d[idx[c]];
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
    const pairFront = (states, G, order, px) => {
      const g = boostOf(order);
      const ds = new Map(); // profile -> what it gives the members on px's charts (as jw.delta)
      const L = states.map((st, n) => {
        const x = pairSum(order, st.pick, px.idx, st.prof, null, g);
        if (st.prof) {
          if (!ds.has(st.prof)) ds.set(st.prof, Float64Array.from(px.idx, (i) => jw.deltaAt(st.prof, order, i)));
          const d = ds.get(st.prof);
          for (let c = 0; c < x.length; c++) x[c] += d[c];
        }
        return { st, n, p: pickPower(G, st.pick), x };
      });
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
        const sup = snapObjs[i] ? of(v, snaps.indexOf(snapObjs[i]), g, prof) : null;
        if (sup) x += sup[ci];
      });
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
        // `only` (or null): the snaps whose entries are read (the same in every call).
        Xof: Xof ? (prof, only = null) => {
          if (!cache.has(prof)) cache.set(prof, Xof(prof, only));
          return cache.get(prof);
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
        value: (st) => choose(rt, bf.f + st.power, s.pt, s.it, st.x + dOf(st.prof)).sc,
        lin: (prof) => ({ a: bf.f, b: rt.rate.get(rt.best) / sh + dOf(prof), c: sh }),
        floor,
      } : null;
      // Windows change only JUST charts: a deck playing none carries no profile.
      const onJust = jw.on && (Xm ? jw.isJust[ci] : px ? px.idx.some((i) => jw.isJust[i]) : false);
      const jd = onJust ? justDP(order, Xm ? xAt : null, Xm ? loHi(X, xAt(jw.top(allCand, 5))) : null, play) : null;
      let best = null;
      const states = snapStates(Gd, snapPoint, snapItem, snaps.length, X, snapSlotCache, jd);
      for (const { st, p, x } of px && jd ? pairFront(states, G, order, px) : states.map((st) => ({ st }))) {
        const power = bf.f + (px ? (p !== undefined ? p : pickPower(G, st.pick)) : st.power);
        const pb = s.pt + st.pt;
        const ib = s.it + st.it;
        const t = px ? pairTable(px, order, st.pick, st.prof, x) : rt;
        const v = choose(t, power, pb, ib, Xm ? st.x + dOf(st.prof) : 0);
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
      deck.accuracy = accuracyFactor(m, best.chart.scoreId, accuracy);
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
      // Per-song points queries visit few members of each boost profile too. Public-room mean searches still
      // benefit from eager rows; keep that path while avoiding unused whole-roster bounds in individual searches.
      const lazyBounds = scoreMode || !randomSong;
      const listIdx = list.map((c) => chartIdx.get(c));
      const skillOf = new Map();
      if (sw) {
        for (const v of allCand) {
          const terms = liveSkillTerms(m, v, sw.kinds);
          const gk = bt ? list.map((c) => gekisouSkillRate(m, battle, bt, v, c.scoreId, input.gekisouLevels)) : null;
          if (!terms.length && !(gk && gk.some((x) => x > 0))) continue;
          const a = new Float64Array(list.length);
          list.forEach((c, i) => {
            const w = sw.byScore.get(c.scoreId);
            if (w) for (const [q, f] of terms) a[i] += f * w[q];
            if (gk) a[i] += gk[i];
          });
          skillOf.set(v, a);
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
          // Payoff queries reuse most candidates: keep their eager maps and reserve lazy rows for score searches.
          if (!scoreMode) {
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
          if (!lazyBounds) {
            const out = new Map();
            for (const v of allCand) {
              const a = Float64Array.from(skillOf.get(v) || new Float64Array(list.length));
              const best = bestPairOf(v, g);
              for (let i = 0; i < a.length; i++) a[i] += best[listIdx[i]];
              out.set(v, a);
            }
            boundAt.set(gk, out);
            return out;
          }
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
      const anySkill = pairX && lazyBounds ? true : bounds.size > 0 || !!wk;
      const maxSkill = new Float64Array(list.length);
      if (anySkill) {
        const all = pairX && lazyBounds ? allCand.map((v) => bounds.get(v)) : [...bounds.values()];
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
            const g = boostOf(vs);
            return raised(boundsAt(g), vs, g);
          };
      return { anySkill, maxSkill, setSkill: sum(skillOf), setBound, snapRates, profileKey, wk };
    }

    // Just windows in bounds, on the JUST charts of `list` (null without any): a deck with k window snaps plays at most
    // the strongest profile k of them make (prof[k] = jw.top(allCand, k)), so the chart's rate and its members' skills
    // gain at most what that profile gives (`dp`, `ds`), its other snaps pair at most at the larger of no windows and
    // that profile (`pn`), and the k window slots hold window snaps (`pw`: the best one beside a member that takes a
    // window). Bounds take the best k (k = 0 is the bound without windows).
    let windowLists = 0;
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
      const subJ = { key: "w" + windowLists++, idx: jl.map((i) => listIdx[i]) };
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
      const diffs = new Float64Array(5);
      const raise = (a, vs, g) => {
        const L = list.length;
        const rows = vs.map((v) => rowsOf(v, g));
        const cs = rows.filter((r) => r.d).map((r) => r.d);
        const nh = Math.min(K, cs.length);
        for (const i of jl) {
          let best = a[i];
          for (let k = 1; k <= nh; k++) {
            const o = k * L + i;
            let s = dp[k][i];
            for (const r of rows) s += r.s[o];
            // the k smallest of the hosts' costs (insertion sort)
            for (let n = 0; n < cs.length; n++) {
              const x = cs[n][o];
              let p = n;
              while (p > 0 && diffs[p - 1] > x) {
                diffs[p] = diffs[p - 1];
                p--;
              }
              diffs[p] = x;
            }
            for (let t = 0; t < k; t++) s -= diffs[t];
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
      const kAll = mrank ? (vs) => Float64Array.from(list, (c) => mrank.at(vs, chartIdx.get(c))) : null;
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
      // A set's own bound: its skills and each member's best pairing (at its boost profile) at its power bound per group.
      // `coarse`: with Just windows, the cheaper and looser window bound (raiseCoarse): sets go to the heap with it and get
      // the exact one when they reach the top (with every card owned, 1 in 8 did).
      const ubOf = (s, coarse = false) => {
        const vs = setVs(s);
        const b = sk.anySkill ? sk.setBound(vs, boostOf(vs), coarse) : null;
        const pg = new Float64Array(nG);
        for (let g = 0; g < nG; g++) pg[g] = powB(g, s);
        const K = kAll ? kAll(vs) : null;
        let x = 0;
        for (let k = 0; k < nS; k++) x += w[k] * (K ? K[k] : 1) * pg[gOf[k]] * (list[k].perPower + (b ? b[k] : 0));
        return x;
      };
      // Pair sums of a snap assignment on each chart (xr[k]: member view -> rates per snap).
      const pairSums = (vs, pick, xr) => {
        const xs = new Float64Array(nS);
        if (!xr) return xs;
        for (let p = pick; p; p = p.prev) {
          const v = vs[p.i];
          for (let k = 0; k < nS; k++) xs[k] += xr[k].get(v)[p.j];
        }
        return xs;
      };
      const ratesOf = (vs, prof = null) => (sk.snapRates ? list.map((c) => sk.snapRates(c, boostOf(vs), prof)) : null);
      const listIdx = list.map((c) => chartIdx.get(c));
      // A tighter bound for a set ubOf could not rule out, where each snap goes to one slot (ubOf gives every member its
      // best pairing): a deck of power F + P plays sum_k w_k (F_k + P) (c_k + x_k), with F_k at most the set's leader term
      // bound (Fb), P at most the best snap per slot (Pmax) and x_k the pairs' rates, so it is at most sum_k w_k Fb_k c_k
      // plus the best assignment of weights C G[i][j] + sum_k w_k (Fb_k + Pmax) X_k[i][j] (bestAssignment). The pair part
      // comes from wRatesOf: per boost profile and member, R[G nJ + j] = sum over the charts k of song group G of
      // w_k max(0, X_k[j]), and R[nG nJ + j] their sum over the groups. With Just windows (sk.wk), the best of these over
      // the number of window snaps, as the per-song refine.
      const wRates = new Map(); // profile key -> member view -> R
      const wRatesOf = (v, g, kk) => {
        const gk = (g ? sk.profileKey(g) : "") + "|" + kk;
        if (!wRates.has(gk)) wRates.set(gk, new Map());
        const byV = wRates.get(gk);
        if (!byV.has(v)) {
          const nJ = snaps.length;
          const R = new Float64Array((nG + 1) * nJ);
          const lo = list.map((c) => sk.snapRates(c, g));
          if (kk > 0) {
            // A profile changes only the JUST charts: R without windows plus what the profile adds there.
            R.set(wRatesOf(v, g, 0));
            const jl = sk.wk.jl;
            const hi = snapRatesOf(v, jl.map((k) => listIdx[k]), g, sk.wk.prof[kk]);
            jl.forEach((k, t) => {
              const r = lo[k].get(v);
              const h = hi[t];
              const o = gOf[k] * nJ;
              for (let j = 0; j < nJ; j++) {
                const d = Math.max(0, r[j], h[j]) - Math.max(0, r[j]);
                if (d > 0) {
                  R[o + j] += w[k] * d;
                  R[nG * nJ + j] += w[k] * d;
                }
              }
            });
          } else {
            for (let k = 0; k < nS; k++) {
              const r = lo[k].get(v);
              const o = gOf[k] * nJ;
              for (let j = 0; j < nJ; j++) if (r[j] > 0) R[o + j] += w[k] * r[j];
            }
            for (let G = 0; G < nG; G++) for (let j = 0; j < nJ; j++) R[nG * nJ + j] += R[G * nJ + j];
          }
          byV.set(v, R);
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
        return { vs, pMax, fb, profile: boostOf(vs), win: sk.wk ? vs.map((v) => jw.winRow(v)) : null };
      };
      const refineStart = (s) => {
        const { vs, pMax, fb, profile, win } = refineCtx(s);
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
            const rows = vs.map((v) => {
              const g = Gm.get(v);
              const R = sk.snapRates ? wRatesOf(v, profile, kk) : null;
              const row = new Float64Array(nJ);
              for (let j = 0; j < nJ; j++) row[j] = C * g[j] + (R ? (fMax + pMax) * R[nG * nJ + j] : 0);
              return row;
            });
            ub = base + assignmentBoundK(rows, nJ, win, kk);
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
        const nJ = snaps.length;
        const wk = sk.wk;
        const W = vs.map((v) => {
          const g = Gm.get(v);
          const row = new Float64Array(nJ);
          for (let j = 0; j < nJ; j++) row[j] = C * g[j];
          if (sk.snapRates) {
            const R = wRatesOf(v, profile, kk);
            for (let G = 0; G <= nG; G++) {
              const f = G < nG ? fb[G] : pMax;
              const o = G * nJ;
              for (let j = 0; j < nJ; j++) row[j] += f * R[o + j];
            }
          }
          return row;
        });
        if (wk && base + assignmentBoundK(W, nJ, win, kk) < Math.max(r.out, th)) return;
        const x = base + (wk ? bestAssignmentK(W, nJ, win, kk) : bestAssignment(W, nJ));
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
          const xs = pairSums(vs, st.pick, ratesAt(st.prof));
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
        for (const st of snapStates(G, snapPoint, snapItem, snaps.length, X, snapSlotCache, jd)) {
          const xs = xsOf(st);
          for (const ld of kept) {
            const sum = sumOf(ld, st.power, xs);
            if (!best || sum > best.sum || (sum === best.sum && st.power > best.g)) best = { sum, st, g: st.power, ld, xs };
          }
        }
        return { s, vs, best };
      }

      const found = [];
      const slack = (x) => x - Math.abs(x) * 1e-9;
      const threshold = () => (found.length >= topK ? slack(found[topK - 1].best.sum) : -Infinity);
      const heap = new Heap((x, y) => x.key > y.key || (x.key === y.key && x.e < y.e));
      let b = NB - 1;
      for (;;) {
        while (b >= 0) {
          if (start[b] === start[b + 1]) {
            b--;
            continue;
          }
          if (bmax[b] < threshold() || (heap.size && bmax[b] < heap.top().key)) break;
          const th = threshold();
          for (let i = start[b]; i < start[b + 1]; i++) {
            const s = order[i];
            const key = ubOf(s, !!sk.wk);
            if (key >= th) heap.push({ key, s, e: setEnum[s], coarse: !!sk.wk });
          }
          b--;
        }
        if (!heap.size) break;
        const x = heap.pop();
        if (x.key < threshold()) break;
        if (x.coarse) {
          const key = Math.min(x.key, ubOf(x.s));
          if (key >= threshold()) heap.push({ key, s: x.s, e: x.e });
          continue;
        }
        if (!x.refined) {
          const r = x.r || Object.assign(refineStart(x.s), { k: kMaxOf(x.s) });
          if (r.n) refineStep(x.s, r, threshold() / r.k);
          const key = Math.min(x.key, refineKey(r) * r.k);
          if (key >= threshold()) heap.push({ key, s: x.s, e: x.e, r, refined: r.i >= r.n });
          continue;
        }
        const r = exact(x.s);
        r.e = x.e;
        found.push(r);
        found.sort((p, q) => q.best.sum - p.best.sum || p.e - q.e);
        if (found.length > topK) found.length = topK;
      }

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
      const powBound = (g, s) => {
        const o = s * 5;
        const f = steps[g].fNo;
        return setSU[s] + f[setV[o]] + f[setV[o + 1]] + f[setV[o + 2]] + f[setV[o + 3]] + f[setV[o + 4]];
      };
      const bMax = new Float64Array(nG * B).fill(-Infinity);
      for (let g = 0; g < nG; g++) {
        for (let b = 0; b < B; b++) {
          for (let s = bStart[b]; s < bEnd[b]; s++) {
            const p = powBound(g, s);
            if (p > bMax[g * B + b]) bMax[g * B + b] = p;
          }
        }
      }
      // Sums over songs in a different order: a bound may fall a rounding error short of the exact payoff.
      const slack = (x) => x - Math.abs(x) * 1e-9;

      // The others unknown (oppLevels): a song's payoff straight from its charts' thresholds per level, without tables
      // (build() makes the tables of the decks found). `x`: per chartList chart the rate added to perPower, or null;
      // `p` the power, `V` the payoff by rank. oppUb bounds it (each level on its own chart, at the best play share);
      // oppSong is chooseExpected's arithmetic, one chart for every level.
      const oppUb = (so, x, p, V) => {
        let v = 0;
        for (let j = 0; j < oppLevels.length; j++) {
          let best = -1;
          let low = 0;
          so.list.forEach((c, i) => {
            const sc = p * (c.perPower + (x ? x[so.idx[i]] : 0)) * shares(c).max;
            const th = levelThresholds(c)[j];
            low = th[th.length - 1][0];
            for (const [r, req] of th) {
              if (req <= sc) {
                if (r > best) best = r;
                break;
              }
            }
          });
          v += oppLevels[j][1] * V[best < 0 ? low : best];
        }
        return v;
      };
      const oppSong = (so, x, p, V) => {
        // A song's charts share its room thresholds: with one play share each, the chart scoring most pays most.
        if (so.list.every((c) => shares(c).det)) {
          let c = null;
          let sc = -Infinity;
          so.list.forEach((d, i) => {
            const y = p * (d.perPower + (x ? x[so.idx[i]] : 0)) * shares(d).q[0];
            if (y > sc) {
              sc = y;
              c = d;
            }
          });
          const th = levelThresholds(c);
          let v = 0;
          for (let j = 0; j < th.length; j++) {
            for (const [r, req] of th[j]) {
              if (req <= sc) {
                v += oppLevels[j][1] * V[r];
                break;
              }
            }
          }
          return v;
        }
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

      // The exact best deck of set s (sum of the payoff over the songs), or null when its own bound misses `th`.
      function exact(s, th) {
        evaluated++;
        const o = s * 5;
        const vs = [0, 1, 2, 3, 4].map((i) => allCand[setV[o + i]]);
        const bk = bucketIdx(s);
        const pt = bPt[bk];
        const it = bIt[bk];
        const skill = sk.anySkill ? sk.setSkill(vs) : null;
        // With Gekisou support skills, the bound adds each member's best pairing and every snap assignment plays tables
        // of its own (as pairTable).
        const bound = pairPts ? sk.setBound(vs) : skill;
        const bndT = oppLevels ? null : bound ? tablesOf(bound, stochastic) : boundT;
        const meanT = oppLevels || pairPts ? null : !stochastic ? bndT : skill ? tablesOf(skill, false) : meanNoSkill || (meanNoSkill = tablesOf(null, false));
        if (bound && th > -Infinity) {
          const vals = values(pt + maxSnapPoint, it + maxSnapItem);
          const pb = gl.map((_, g) => powBound(g, s));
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
        let best = null;
        // With Just windows, each profile's mean pairs (and pairSum adds what it gives the members).
        const X = pairPts ? supportMeans(vs, allIdx) : null;
        const jd = X ? justDP(vs, (prof, only) => supportMeans(vs, allIdx, prof, only), jw.on ? loHi(X, supportMeans(vs, allIdx, jw.top(allCand, 5))) : null) : null;
        const dOf = new Map(); // profile -> jw.delta
        const gv = boostOf(vs);
        const pairsAt = (st) => {
          if (st.prof && !dOf.has(st.prof)) dOf.set(st.prof, jw.delta(st.prof, vs));
          return pairSum(vs, st.pick, allIdx, st.prof, st.prof ? dOf.get(st.prof) : null, gv);
        };
        for (const st of snapStates(G, snapPoint, snapItem, snaps.length, X, snapSlotCache, jd)) {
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
              if (!best || sum > best.sum || (sum === best.sum && g > best.g)) best = { sum, st, g, ld, pb, ib, x };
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
            if (!best || sum > best.sum || (sum === best.sum && g > best.g)) best = { sum, st, g, ld, pb, ib, T };
          }
        }
        return { s, vs, best, meanT: best.T || tablesOf(best.x, false) };
      }

      const found = [];
      const threshold = () => (found.length >= topK ? slack(found[topK - 1].best.sum) : -Infinity);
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
          const th = threshold();
          for (let s = bStart[b]; s < bEnd[b]; s++) {
            let key = 0;
            for (let g = 0; g < nG; g++) key += lv[g][levelOf(steps[g].P, powBound(g, s))];
            if (key >= th) sets.push({ key, s, e: setEnum[s] });
          }
        }
        if (!sets.size) break;
        const x = sets.pop();
        if (x.key < threshold()) break;
        const r = exact(x.s, threshold());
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
        justSummary(deck, perSong, best.st.prof);
        perSong.sort((a, b) => b.score - a.score || b.power - a.power);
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
        stats: { sets: nSets, evaluated, groups: nG, songs: nSongs, ms: Date.now() - t0 },
      };
    }

    // Groups of one music type and tags (with pair rates the score objective's groups are single charts) are visited one
    // after another: their sets' power bounds, bins and best leaders are the same. Results keep the groups' order.
    const groupList = [...groups.values()];
    const firstOf = new Map();
    groupList.forEach((g, i) => firstOf.has(g.musicKey) || firstOf.set(g.musicKey, i));
    const visitOrder = groupList.map((_, i) => i).sort((a, b) => firstOf.get(groupList[a].musicKey) - firstOf.get(groupList[b].musicKey) || a - b);
    const foundBy = groupList.map(() => []);
    const songsBy = groupList.map(() => []);
    let lastMusic = null;
    let bMax = null;
    for (const gi of visitOrder) {
      const group = groupList[gi];
      const sameMusic = group.musicKey === lastMusic;
      lastMusic = group.musicKey;
      const music = group.music;
      const gc = group.charts;
      const { anySkill, maxSkill, setSkill, setBound, snapRates, profileKey, wk } = skillRates(gc);
      // The score objective with pair rates plays one chart per group: a pairing's rate is one number. Points with
      // Gekisou support skills bound a set by each member's best pairing and give each snap assignment a table of its own
      // (`px`, see pairTable). With Just windows on the chart (`wk`), refine bounds by the number of window snaps.
      const Xm = snapRates && scoreMode ? (g, prof = null) => snapRates(gc[0], g, prof) : null;
      const pairPoints = pairPts;
      const rt = rankTable(gc, anySkill ? maxSkill : null, stochastic);
      const gcIdx = Int32Array.from(gc, (c) => chartIdx.get(c));
      // A set's skill rates on gc for bounds: with pair rates each member's best pairing too.
      const boundSkill = (vs) => (pairPoints ? setBound(vs) : anySkill ? setSkill(vs) : null);
      const tables = (vs) => {
        const skill = anySkill ? setSkill(vs) : null;
        if (pairPoints) return { bound: rankTable(gc, setBound(vs), stochastic), mean: null, px: pairsOn(gc, gcIdx, skill) };
        return stochastic ? { bound: rankTable(gc, skill, true), mean: rankTable(gc, skill, false) } : { bound: rankTable(gc, skill), mean: null };
      };
      const fNo = Int32Array.from(allCand, (v) => slotF(m, v, [0, 0, 0], music, ctx));

      // Exact best leader F of set s (cached in bfF/bfL): simple leaders from LT, others exactly.
      if (!sameMusic) bfF.fill(-1);
      const bestF = (s) => {
        if (bfF[s] < 0) {
          const o = s * 5;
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
          bfF[s] = bf;
          bfL[s] = leader;
        }
        return { f: bfF[s], leader: bfL[s] };
      };
      // Song-independent bound on each set's power for this group (F without leader + setSU), its maximum per bucket.
      const powBound = (s) => {
        const o = s * 5;
        return setSU[s] + fNo[setV[o]] + fNo[setV[o + 1]] + fNo[setV[o + 2]] + fNo[setV[o + 3]] + fNo[setV[o + 4]];
      };
      if (!sameMusic) {
        bMax = new Float64Array(B);
        if (scoreMode) bins = binSets(powBound);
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
      const kOf = mrank ? (s) => mrank.at(setOf(s).vs, kci) : null;
      const ubK = kOf ? (s, T) => ubOf(s, T) * kOf(s) : ubOf;
      const walk = scoreMode ? walkScore : bestFirst;
      // With pair rates (one chart per group), ubOf gives every member its best pairing; `refine` gives each snap to one
      // slot: a deck of power F + P scores share (F + P) (c + x), at most share (F c + the best assignment of
      // c G[i][j] + (F + Pmax) X[i][j]), Pmax the best snap per slot.
      // With Just windows (wk), the best of these over the number k of window snaps: the chart's rate and the members'
      // skills at most what the strongest k windows give (wk.dp, wk.ds), the pairs at most at the larger of no windows
      // and those, and exactly k slots holding window snaps (bestAssignmentK). As randomScoreSearch's refine, one k per
      // step, in the order of a cheap bound (assignmentBoundK on the linear weights).
      const refine = scoreMode && Xm
        ? (() => {
            const ctx = (s) => {
              const so = setOf(s);
              const bf = bestF(s);
              const g0 = setBoost(s, so.vs);
              return { so, bf, g0, mult: bf.f + so.g, x0: so.vs.map((v) => Xm(g0).get(v)), win: wk ? so.vs.map((v) => jw.winRow(v)) : null };
            };
            // c0 G + mult max(0, X) per slot, X at the larger of x0 and hi (a profile's rates, or null).
            // `out` (or null): rows to fill instead of new ones.
            const linearW = (so, x0, hi, c0, mult, out = null) => so.vs.map((v, i) => {
              const g = Gm.get(v);
              const x = x0[i];
              const y = hi ? hi.get(v) : x;
              const row = out ? out[i] : new Float64Array(snaps.length);
              for (let j = 0; j < row.length; j++) row[j] = c0 * g[j] + mult * Math.max(0, x[j], y[j]);
              return row;
            });
            const scratch = [0, 1, 2, 3, 4].map(() => new Float64Array(snaps.length));
            const sh = shares(gc[0]).mean;
            // Per step [k, c0, cheap bound] and its profile (null for k = 0).
            const start = (s) => {
              const { so, bf, g0, mult, x0, win } = ctx(s);
              const cBase = gc[0].perPower + (anySkill ? setSkill(so.vs)[0] : 0);
              const hosts = wk ? Math.min(wk.K, so.vs.filter((v) => wk.hostOf(v)).length) : 0;
              const cand = [];
              for (let kk = 0; kk <= hosts; kk++) {
                let c0 = cBase;
                let prof = null;
                if (kk > 0) {
                  const at = wk.setAt(so.vs, kk);
                  c0 += at.d[0];
                  prof = at.prof;
                }
                let ub = Infinity;
                if (wk) {
                  ub = sh * (bf.f * c0 + assignmentBoundK(linearW(so, x0, prof && Xm(g0, prof), c0, mult, scratch), snaps.length, win, kk));
                  if (ub === -Infinity) continue;
                }
                cand.push({ kk, c0, prof, ub });
              }
              cand.sort((a, b) => b.ub - a.ub);
              return { cand, i: 0, out: -Infinity };
            };
            const key = (r) => Math.max(r.out, r.i < r.cand.length ? r.cand[r.i].ub : -Infinity);
            const step = (s, r, th) => {
              const { kk, c0, prof, ub } = r.cand[r.i++];
              if (ub < Math.max(r.out, th)) return;
              const { so, bf, g0, mult, x0, win } = ctx(s);
              const nJ = snaps.length;
              const hi = prof && Xm(g0, prof);
              const xs = hi ? so.vs.map((v, i) => x0[i].map((x, j) => Math.max(x, hi.get(v)[j]))) : x0;
              const assign = (W) => (wk ? bestAssignmentK(W, nJ, win, kk) : bestAssignment(W, nJ));
              const W = linearW(so, x0, hi, c0, mult);
              const linear = bf.f * c0 + assign(W);
              if (linear === -Infinity || sh * linear < Math.max(r.out, th)) return;
              // The product bound above uses Pmax for every pairing's cross term P*X. AM-GM gives a tighter
              // bound without a Pareto DP: 4*k*(F+P)*(c+X) <= (k*(F+P)+c+X)^2. For fixed k>0 the expression
              // inside the square is linear in the assignment, so bestAssignment maximises it exactly.
              // Choose k near the deck's rate/power ratio; the inequality holds for any positive choice.
              let xMax = 0;
              for (const x of xs) xMax += Math.max(0, ...x);
              const k = (c0 + xMax) / mult;
              if (!(k > 0) || !Number.isFinite(k)) {
                r.out = Math.max(r.out, sh * linear);
                return;
              }
              so.vs.forEach((v, i) => {
                const g = Gm.get(v);
                const x = xs[i];
                for (let j = 0; j < nJ; j++) W[i][j] = k * g[j] + Math.max(0, x[j]);
              });
              if (wk) {
                const zc = k * bf.f + c0 + assignmentBoundK(W, nJ, win, kk);
                if (sh * Math.min(linear, (zc * zc) / (4 * k) * (1 + 1e-9)) < Math.max(r.out, th)) return;
              }
              const z = k * bf.f + c0 + assign(W);
              const product = z * z / (4 * k);
              // Leave room for different floating-point summation orders at a score tie.
              r.out = Math.max(r.out, sh * Math.min(linear, product + Math.abs(product) * 1e-9));
            };
            return { start, step, key, done: (r) => r.i >= r.cand.length };
          })()
        : null;
      const refineK = refine && kOf
        ? {
            start: (s) => Object.assign(refine.start(s), { k: kOf(s) }),
            step: (s, r, th) => refine.step(s, r, th / r.k),
            key: (r) => refine.key(r) * r.k,
            done: refine.done,
          }
        : refine;
      const kc = kOf ? mrank.cap[kci] : 1;
      // evaluate's floor before K.
      const floorOf = (s, x) => (kOf && x > -Infinity ? x / kOf(s) : x);

      const groupFound = [];
      let kth = -Infinity;
      // walkScore visits a set only when its own bound (ubOf) reaches the threshold.
      walk(rt, bMax, powBound, ubK, () => (groupFound.length >= searchK ? kth : -Infinity), (s) => {
        const so = setOf(s);
        const bf = bestF(s);
        const t = anySkill || stochastic ? tables(so.vs) : { bound: rt, mean: null };
        if (!scoreMode && groupFound.length >= searchK && !canEnter(so, bf, t.bound, gc, boundSkill(so.vs), groupFound[searchK - 1])) return;
        const d = evaluate(so, bf, t.mean || t.bound, music, Xm, t.px, floorOf(s, groupFound.length >= searchK ? kth - Math.abs(kth) * 1e-9 : -Infinity));
        if (!d) return;
        groupFound.push(d);
        groupFound.sort((a, b) => b.score - a.score || b.power - a.power);
        if (groupFound.length > searchK) groupFound.length = searchK;
        if (groupFound.length >= searchK) kth = groupFound[searchK - 1].score;
      }, refineK, kc);
      foundBy[gi].push(...groupFound);

      // Song comparison: the best deck of every song of the group, from the same leader terms. The set with the
      // highest bound gives a floor; only sets whose bound reaches it can beat it.
      if (input.compareSongs) {
        const bySong = new Map();
        gc.forEach((c, i) => {
          if (!bySong.has(c.musicId)) bySong.set(c.musicId, []);
          bySong.get(c.musicId).push(i);
        });
        for (const idx of bySong.values()) {
          // A group of one song (the score objective with pair rates: one chart per group): the group's walk found it.
          if (bySong.size === 1 && groupFound.length) {
            songsBy[gi].push(...groupFound.slice(0, songTopK));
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
          walk(srt, bMax, powBound, ubK, threshold, (s) => {
            const so = setOf(s);
            const bf = bestF(s);
            const ti = songTables(so.vs);
            if (!scoreMode && best.length >= songTopK) {
              const sk = boundSkill(so.vs);
              if (!canEnter(so, bf, ti.bound, list, sk && pick(sk), best[best.length - 1])) return;
            }
            const th = threshold();
            const d = evaluate(so, bf, ti.mean || ti.bound, music, Xm, ti.px, floorOf(s, th - Math.abs(th) * 1e-9));
            if (!d) return;
            best.push(d);
            best.sort((a, b) => b.score - a.score || b.power - a.power);
            if (best.length > songTopK) best.length = songTopK;
          }, null, kc);
          songsBy[gi].push(...best);
        }
      }
    }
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
    if (snapSkill || songTopK > 1) {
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

  /**
   * Exact search for Live Skip (Ver.1.2.0+): rewards come from the song's highest historical score rank and the active
   * deck's event bonuses alone (deck power never affects skip rewards, only breaks ties). A try song (試煉樂曲) can be
   * skipped too and pays like a normal live (results/IMG_0199–0204: SS, 10 LB, 61781 pt / 76950 items); mode "try"
   * keeps the parameter bonus in the power that breaks ties and earns no CP, as a played try live.
   */
  function searchSkip(input) {
    const t0 = Date.now();
    const m = input.master;
    const event = input.event;
    if (!event) return { error: "no-event", results: [] };
    const mode = input.mode === "challenge" || input.mode === "try" ? input.mode : "normal";
    const skipRank = Math.min(7, Math.max(2, Math.round(Number(input.skipRank) || 7)));
    const player = input.player || {};
    const topK = Math.max(1, input.topK || 5);
    const exclude = new Set((input.excludeMemberIds || []).map(Number));
    const members = input.members.filter((o) => !exclude.has(Number(o.id))).map((o) => memberView(m, o, player)).filter(Boolean);
    const snapsAll = input.snaps.map((o) => snapView(m, o)).filter(Boolean);
    const ctx = makeContext(m, player, event._id, members, snapsAll, mode);

    const pay = payoff(m, event, mode);
    const rate = boostRate(m, mode, input.boosts || 0);
    const cpValue = mode === "normal" && eventHasChallenge(event) ? input.cpValue || 0 : 0;
    const W = input.objective === "items" ? { point: 1, item: 1e6 } : { point: 1e6, item: 1 };
    const ptVal = pay.points.get(skipRank) || 0;
    const itCnt = pay.items.get(skipRank) || 0;
    const cp = (pay.cp.get(skipRank) || 0) * rate;
    const cpPoints = cp * cpValue;

    // Leader skill percentage upper bounds per stat for tie-breaking power.
    const maxLP = [0, 0, 0];
    for (const L of members) {
      const acc = [0, 0, 0];
      for (const e of m.leaderEffects.get(L.leaderSkillId + ":" + L.leaderSkillLevel) || []) {
        let n = 1;
        const cum = (e._skillEffectType & ~3) === 1500 && m.cumulative.get(e._skillCumulativeConditionID);
        if (cum) n = Math.max(1, cum._maxCumulativeCount < 1 ? 5 : Math.min(5, cum._maxCumulativeCount));
        accumulate(e._skillEffectType, Math.max(0, e._effectValue) * n, acc);
      }
      for (let i = 0; i < 3; i++) if (acc[i] > maxLP[i]) maxLP[i] = acc[i];
    }

    // Pre-filter snaps by exact global 5-dominance and sort highest bonus first.
    const snapMeta = snapsAll.map((s) => {
      const eb = ctx.snapBonus.get(s);
      let minG = Infinity;
      let maxG = 0;
      for (const v of members) {
        const g = slotG(m, v, s, ctx);
        if (g < minG) minG = g;
        if (g > maxG) maxG = g;
      }
      if (!members.length) minG = 0;
      return { s, pt: eb.point, it: eb.item, w: eb.point * W.point + eb.item * W.item, minG, maxG };
    });
    snapMeta.sort((a, b) => b.w - a.w || b.maxG - a.maxG || a.s.id - b.s.id);
    const eligSnapMeta = snapMeta.filter((a, j) => {
      let dom = 0;
      for (let k = 0; k < snapMeta.length && dom < 5; k++) {
        if (k === j) continue;
        const b = snapMeta[k];
        if (b.pt >= a.pt && b.it >= a.it && b.minG >= a.maxG && (k < j || !(a.pt >= b.pt && a.it >= b.it && a.minG >= b.maxG))) dom++;
      }
      return dom < 5;
    });
    const snaps = eligSnapMeta.map((x) => x.s);
    const snapPoint = eligSnapMeta.map((x) => x.pt);
    const snapItem = eligSnapMeta.map((x) => x.it);
    const topSum = (arr) => [...arr].sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + Math.max(0, b), 0);
    const maxSnapPt = topSum(snapPoint);
    const maxSnapIt = topSum(snapItem);
    const maxSnapW = topSum(eligSnapMeta.map((x) => x.w));

    // Member per-card upper bounds & exact same-character dominance pruning.
    const memMeta = new Map();
    const Gm = new Map();
    for (const v of members) {
      const eb = ctx.memberBonus.get(v);
      const b = memberBase(m, v, ctx);
      const fNo = slotF(m, v, [0, 0, 0], null, ctx);
      const maxF = fNo + pctOf(b[0], maxLP[0]) + pctOf(b[1], maxLP[1]) + pctOf(b[2], maxLP[2]);
      const gRow = snaps.map((s) => slotG(m, v, s, ctx));
      Gm.set(v, gRow);
      const bestG = gRow.length ? Math.max(0, ...gRow) : 0;
      memMeta.set(v, {
        v, pt: eb.point, it: eb.item, w: eb.point * W.point + eb.item * W.item,
        fNo, powUB: maxF + bestG, b,
      });
    }
    const byChar = new Map();
    for (const v of members) {
      if (!byChar.has(v.characterId)) byChar.set(v.characterId, []);
      byChar.get(v.characterId).push(v);
    }
    if (byChar.size < 5) return { error: "not-enough-characters", results: [] };

    const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
    const leaderAsGood = (b, a) => b.leaderSkillId === a.leaderSkillId && b.leaderSkillLevel >= a.leaderSkillLevel;
    const dominates = (b, a) => {
      const ma = memMeta.get(a);
      const mb = memMeta.get(b);
      if (mb.pt < ma.pt || mb.it < ma.it || b.cardType !== a.cardType || !sameList(b.tags, a.tags) || !leaderAsGood(b, a)) return false;
      if (mb.b.some((x, i) => x < ma.b[i]) || b.bandItemPct.some((x, i) => x < a.bandItemPct[i])) return false;
      const gt = mb.pt > ma.pt || mb.it > ma.it || mb.b.some((x, i) => x > ma.b[i]) ||
        b.bandItemPct.some((x, i) => x > a.bandItemPct[i]) || b.leaderSkillLevel > a.leaderSkillLevel;
      return gt || b.id < a.id;
    };

    const groups = [];
    for (const list of byChar.values()) {
      const kept = list.filter((a) => !list.some((b) => b !== a && dominates(b, a))).map((v) => memMeta.get(v));
      kept.sort((a, b) => b.w - a.w || b.powUB - a.powUB || a.v.id - b.v.id);
      groups.push({
        cards: kept,
        maxPt: Math.max(...kept.map((x) => x.pt)),
        maxIt: Math.max(...kept.map((x) => x.it)),
        maxW: Math.max(...kept.map((x) => x.w)),
        maxPow: Math.max(...kept.map((x) => x.powUB)),
      });
    }
    groups.sort((a, b) => b.maxW - a.maxW || b.maxPow - a.maxPow);

    const G = groups.length;
    const suffixTop = (field) => {
      const tbl = Array.from({ length: G + 1 }, () => new Float64Array(6));
      for (let i = G - 1; i >= 0; i--) {
        const vals = groups.slice(i).map((g) => g[field]).sort((a, b) => b - a);
        for (let k = 1; k <= 5; k++) tbl[i][k] = vals.slice(0, k).reduce((a, b) => a + b, 0);
      }
      return tbl;
    };
    const sufPt = suffixTop("maxPt");
    const sufIt = suffixTop("maxIt");
    const sufW = suffixTop("maxW");
    const sufPow = suffixTop("maxPow");

    const snapSlotCache = new WeakMap();
    const chosen = new Array(5);
    const best = [];
    let evaluated = 0;

    const cmpDeck = (a, b) => b.score - a.score || b.bonusW - a.bonusW || b.power - a.power;
    const evalLeaf = () => {
      evaluated++;
      const vs = chosen.map((c) => c.v);
      let bestF = -1;
      let bestL = 0;
      for (let L = 0; L < 5; L++) {
        const order = vs.slice();
        [order[L], order[LEADER_SLOT]] = [order[LEADER_SLOT], order[L]];
        const lead = leaderBonuses(m, order, LEADER_SLOT, null);
        let f = 0;
        for (let i = 0; i < 5; i++) f += slotF(m, order[i], lead[i], null, ctx);
        if (f > bestF) {
          bestF = f;
          bestL = L;
        }
      }
      const order = vs.slice();
      [order[bestL], order[LEADER_SLOT]] = [order[LEADER_SLOT], order[bestL]];
      const states = snapStates(order.map((v) => Gm.get(v)), snapPoint, snapItem, snaps.length, null, snapSlotCache, null);
      let memPt = 0;
      let memIt = 0;
      for (let i = 0; i < 5; i++) {
        memPt += chosen[i].pt;
        memIt += chosen[i].it;
      }
      let win = null;
      for (const st of states) {
        const pb = memPt + st.pt;
        const ib = memIt + st.it;
        const points = eventPoints(pb, rate, ptVal);
        const items = eventItems(itCnt, ib, rate);
        const sc = (points + cpPoints) * W.point + items * W.item;
        const bonusW = pb * W.point + ib * W.item;
        const power = bestF + st.power;
        if (!win || sc > win.score || (sc === win.score && (bonusW > win.bonusW || (bonusW === win.bonusW && power > win.power)))) {
          win = { st, pb, ib, points, items, score: sc, bonusW, power };
        }
      }
      const snapObjs = pickToSnaps(win.st.pick).map((j) => (j === null ? null : snaps[j]));
      const deck = {
        members: order,
        snaps: snapObjs,
        power: win.power,
        displayPower: Math.floor(win.power),
        pointBonus: win.pb,
        itemBonus: win.ib,
        rank: skipRank,
        rankName: RANK_NAMES[skipRank] || String(skipRank),
        points: win.points,
        items: win.items,
        cp: Math.round(cp),
        cpPoints,
        score: win.score,
        bonusW: win.bonusW,
        chart: null,
        skip: true,
        estScore: 0,
        baseScore: 0,
        accuracy: 1,
      };
      best.push(deck);
      best.sort(cmpDeck);
      if (best.length > topK) best.length = topK;
    };

    const dfs = (ci, k, curPt, curIt, curW, curPow) => {
      if (k === 5) {
        evalLeaf();
        return;
      }
      const rem = 5 - k;
      if (ci + rem > G) return;
      if (best.length === topK) {
        const worst = best[topK - 1];
        const ubPt = curPt + sufPt[ci][rem] + maxSnapPt;
        const ubIt = curIt + sufIt[ci][rem] + maxSnapIt;
        const ubSc = (eventPoints(ubPt, rate, ptVal) + cpPoints) * W.point + eventItems(itCnt, ubIt, rate) * W.item;
        if (ubSc < worst.score) return;
        if (ubSc === worst.score) {
          const ubBw = curW + sufW[ci][rem] + maxSnapW;
          if (ubBw < worst.bonusW) return;
          if (ubBw === worst.bonusW && curPow + sufPow[ci][rem] <= worst.power) return;
        }
      }
      const grp = groups[ci];
      for (const c of grp.cards) {
        chosen[k] = c;
        dfs(ci + 1, k + 1, curPt + c.pt, curIt + c.it, curW + c.w, curPow + c.powUB);
      }
      if (ci + 1 + rem <= G) dfs(ci + 1, k, curPt, curIt, curW, curPow);
    };
    dfs(0, 0, 0, 0, 0, 0);

    return {
      results: best,
      songs: [],
      rate,
      payoff: pay,
      ctx,
      skip: true,
      skipRank,
      stats: { sets: evaluated, ms: Date.now() - t0 },
    };
  }

  /**
   * Choose a record team by its highest modeled rank, then by the chance of reaching it in one play.
   * Keep the median as a separate payoff, and show the unplayed C reward only as a conditional result.
   */
  function searchAutoSkip(input, candidates, simulations = []) {
    let recordDeck = null;
    let bestProgress = -Infinity;
    for (const [i, candidate] of candidates.entries()) {
      const { chart, accuracy, power } = candidate;
      const replay = simulations[i];
      const sim = replay?.scores?.length && Number.isFinite(replay.mean) && replay.scores.every(Number.isFinite) ? replay : null;
      const estimated = candidate.estScore / (accuracy || 1);
      const { rankDist } = rewardModel(input, chart)(sim ? sim.scores : [estimated], 0, 0);
      const [rank, rankChance] = rankDist.find(([, p]) => p > 1e-9) || rankDist[0];
      const meanScore = sim ? sim.mean * accuracy : candidate.estScore;
      const progress = rankProgress(chart.thresholds, meanScore);
      const chanceDiff = recordDeck ? rankChance - recordDeck.rankChance : 0;
      if (recordDeck && (rank < recordDeck.rank || (rank === recordDeck.rank &&
        (chanceDiff < -1e-9 || (Math.abs(chanceDiff) <= 1e-9 && progress <= bestProgress))))) continue;

      let cumulative = 0;
      const [medianRank] = rankDist.find(([, p]) => (cumulative += p) >= 0.5 - 1e-9) || rankDist.at(-1);
      const next = chart.thresholds.find(([r]) => r > rank);
      recordDeck = {
        ...candidate, sim, rank, rankName: RANK_NAMES[rank], rankChance, medianRank,
        nextRankName: next ? RANK_NAMES[next[0]] : null,
        nextNeedDisplayPower: next && meanScore > 0 ? Math.ceil((next[1] * power) / meanScore) : null,
        allPerfectRank: sim ? scoreRankOf(chart.thresholds, sim.scores.at(-1)) : null,
      };
      bestProgress = progress;
    }
    if (!recordDeck) return { error: "no-charts", results: [], songs: [], skip: true, skipAuto: true };

    const out = searchSkip({ ...input, skipRank: recordDeck.rank });
    const bestAt = (rank) => searchSkip({ ...input, skipRank: rank, topK: 1 }).results[0];
    const payoffAt = (rank) => {
      const deck = rank === out.skipRank ? out.results[0] : bestAt(rank);
      return deck ? { points: deck.points, items: deck.items, cp: deck.cp } : null;
    };
    return {
      ...out, skipAuto: true, recordDeck,
      recordSongCount: new Set(candidates.map((d) => d.chart.musicId)).size,
      medianSkip: recordDeck.medianRank < recordDeck.rank ? payoffAt(recordDeck.medianRank) : null,
      unplayedSkip: recordDeck.medianRank < 3 ? payoffAt(3) : null,
    };
  }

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
   */
  function battleRates(battle, rank, justRate, prof = null, only = null) {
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
      const g = new Map();
      for (const [shape, a] of b.apt) g.set(shape, at(a));
      apt.set(sid, g);
      const gs = new Map();
      const gj = new Map();
      for (const [key, a] of b.aptSupport || []) {
        const x = at(a);
        gs.set(key, x.tail + x.ranges.reduce((s, y) => s + y, 0));
        gj.set(key, atJust(a));
      }
      aptSupport.set(sid, gs);
      aptSupportJust.set(sid, gj);
      // The lower levels' increments are many and few decks hold them: levelIncrement converts them when asked.
      if (b.aptLevels) levelRates.set(sid, { at, atJust });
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
    const g = v.gekisouSkillId && bt.aptSupport && bt.aptSupport.get(scoreId);
    if (!g) return out;
    for (const [id, level] of s.gekisouSupportSkills || []) {
      const top = m.gekisouSupportSkillMaxLevel.get(id) || 1;
      const shape = battle.supportShapes.get(id + ":" + top);
      const row = m.gekisouSupportSkills.get(id);
      if (shape === undefined || !row) continue;
      const match = gekisouSupportMatch(m, v, id, top) ? 1 : 0;
      // A lower level's own increment when gekisou-levels.json measured it on the chart (then no ratio or factor).
      const ownShape = level < top ? battle.supportShapes.get(id + ":" + level) : undefined;
      const ownKey = ownShape !== undefined ? ownShape + ":" + match : null;
      const stack = gekisouSupportJustStack(m, id, Math.min(level, top), match, scoreId);
      const gj = stack && bt.aptSupportJust && bt.aptSupportJust.get(scoreId);
      if (gj) {
        const own = ownKey && levelIncrement(battle, bt, scoreId, ownKey, true);
        const a = own || gj.get(shape + ":" + match);
        const jr = bt.justRanges.get(scoreId);
        if (!a || !jr) continue;
        const k = scoreId + "|" + id + ":" + level + ":" + match;
        if (!bt.memo.has(k)) {
          // The stack the measured increments were played with: the level's own, or the top level's.
          const st1 = gekisouSupportJustStack(m, id, own ? level : top, match, scoreId);
          let x = 0;
          let x1 = 0;
          a.ranges.forEach((y, i) => {
            const [J, n, sj, seg] = jr[i];
            const f1 = st1 ? justStackShareAll(J, n, st1) : 0;
            x1 += y;
            if (f1 > 0) x += (y * sj * justStackShare(J, n, seg || bt.justRate, stack)) / f1;
          });
          bt.memo.set(k, x1 > 0 ? x + (a.tail * x) / x1 : 0);
        }
        const gain = bt.memo.get(k);
        if (gain) out.push([row._gekisouMissionType, gain, null, match]);
        continue;
      }
      const own = ownKey && levelIncrement(battle, bt, scoreId, ownKey);
      if (own) {
        const gain = own.tail + own.ranges.reduce((s, y) => s + y, 0);
        if (gain) out.push([row._gekisouMissionType, gain, gekisouSupportKind(m, id), match]);
        continue;
      }
      const factor = level >= top ? 1 : gekisouSupportLevelRatio(m, id, level) ?? (levels && levels.get(id + ":" + level + ":" + match)) ?? 0;
      const gain = g.get(shape + ":" + match);
      if (factor && gain) out.push([row._gekisouMissionType, factor * gain, gekisouSupportKind(m, id), match]);
    }
    return out;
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

  // Retained as a gauge-skill flag and, for 11003, the relative full-LIFE activation chance between levels.
  // It is not a strength ordering between different skills; luckGaugeBoost uses their chart measurements.
  const LUCK_GAUGE_CHANCE = 0.5;

  /**
   * The LUCK gauge Gekisou skill `id` at `level` (1 = gauge accumulation up, 11001; the LIFE version,
   * 11003, its chance at full LIFE over LUCK_GAUGE_CHANCE), or 0 for any other skill.
   */
  function luckGaugeOf(m, id, level) {
    let out = 0;
    for (const e of (id && m.gekisouSkillEffects.get(id + ":" + level)) || []) {
      if (e._skillEffectType === 11001) out = Math.max(out, 1);
      if (e._skillEffectType !== 11003) continue;
      let chance = null;
      let lifeOk = true;
      for (const cs of m.conditionSets.get(e._skillConditionGroup) || []) {
        for (const cid of cs._conditionIds) {
          const c = m.skillConditions.get(cid);
          if (!c) continue;
          // LIFE conditions (2000–2004) hold at full LIFE when positive (an all-Perfect play keeps it full).
          if (c._conditionType >= 2000 && c._conditionType <= 2004 && !c._isPositive) lifeOk = false;
          if (c._conditionType === 4011) chance = ((c._conditionValues && c._conditionValues[0]) || 0) / 100;
        }
      }
      if (lifeOk) out = Math.max(out, chance === null ? 1 : chance / LUCK_GAUGE_CHANCE);
    }
    return out;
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

  /**
   * The expected payoff of a multiplayer normal live (input as for search: master, event, boosts, objective, cpValue,
   * accuracy, multi) on `chart` (a charts() entry) when the player's all-Perfect score is `score` and the deck's
   * bonuses are pb/ib: {points, items, cp, sc (what the search ranks by), rankDist: [[rank, p]]}. The play keeps a share
   * of the score as playShares; the room's rank adds multi.othersScore, or with multi.auto each of opponentLevels (E counts as D, as in the search).
   */
  /**
   * A deck's event bonuses {point, item} for `event` (members and snaps as views, snaps may be null), as the search sums
   * them; null outside the event's period. 激奏舞台 ranks by score with the bonuses zeroed, but pays event pt by the room.
   */
  function deckEventBonus(m, event, player, members, snaps, now) {
    if (!event || now < parseTime(event._startAt) || now > parseTime(event._endAt)) return null;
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
  function rewardModel(input, chart) {
    const m = input.master;
    const mode = input.mode || "normal";
    const multi = mode === "normal" && input.multi && input.multi.players >= 1 ? input.multi : null;
    const pay = payoff(m, input.event, mode);
    const rate = boostRate(m, mode, input.boosts || 0);
    const W = input.objective === "items" ? { point: 1, item: 1e6 } : { point: 1e6, item: 1 };
    const cpValue = mode === "normal" && eventHasChallenge(input.event) ? input.cpValue || 0 : 0;
    const plays = playShares(m, chart.scoreId, input.accuracy || null).sort((a, b) => a[0] - b[0]);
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
    return (scores, pb, ib) => {
      const dist = new Map();
      for (const { th, w, lowest } of tables) {
        const add = (r, p) => { if (p > 0) dist.set(r, (dist.get(r) || 0) + w * p); };
        let above = 0;
        // Equal thresholds belong to the later rank, matching scoreRankOf. Settle the score distribution before averaging.
        for (let i = th.length - 1; i >= 0; i--) {
          const [r, need] = th[i];
          const p = scores.reduce((sum, score) => sum + atLeast(score, need), 0) / scores.length;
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

  function roomPayoff(input, chart, score, pb, ib) {
    return rewardModel({ ...input, mode: "normal" }, chart)([score], pb, ib);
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

  function comboCountOf(m, id, level) {
    for (const e of (id && m.gekisouSkillEffects.get(id + ":" + level)) || []) if (e._skillEffectType === 12000) return id + ":" + level;
    return null;
  }

  /**
   * The share the COMBO count-up skills `keys` of a deck add to its COMBO-stacking support gains on a chart, for a
   * member that does (`match` 1) or does not meet the support skill's member condition. Singles retain the replay
   * measurement; combinations use the chart's count/score timeline, including thresholds, duration and ramp caps.
   * The bound `s` is independent of the owned skills; it is never used to combine their gains.
   */
  const comboTimelineCache = new WeakMap();
  function comboCountBoost(cb, keys, match) {
    if (!keys.length) return 0;
    if (keys.length === 1) return (cb.b.get(keys[0]) || [0, 0])[match];
    const tl = cb.timeline;
    if (!(tl.base[match] > 0)) return 0;
    if (!comboTimelineCache.has(tl)) comboTimelineCache.set(tl, new Map());
    const cache = comboTimelineCache.get(tl), key = keys.slice().sort().join(",");
    if (!cache.has(key)) cache.set(key, comboTimelineGain(tl, keys).map((gain, i) => tl.base[i] > 0 ? Math.max(0, gain / tl.base[i] - 1) : 0));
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
    const size = Math.min(5, pool.length);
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
        for (const c of usable) c.estimate = trialDeckCount(m, goal, c.ranges, slots, justRate);
        if (snapCands.length) snapGains(deckChart.ranges, slots.map((sl) => sl.member));
      } else {
        allMembers.sort((a, b) => b.score - a.score || (b.owned ? 1 : 0) - (a.owned ? 1 : 0) || b.rarity - a.rarity || a.id - b.id);
        slots = bestPerCharacter(5).map((member) => ({ member, snap: null }));
      }
      for (const c of chartsOut) if (c.estimate) c.primary = Math.round(c.estimate.max);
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
        // The members' and snaps' gains as listed: each alone on the deck's chart (snaps beside the deck's members).
        soloOn(deckChart.ranges);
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
      for (const g of goals) pool.push(...firstOfEach(allMembers.filter((c) => c.gainGoal === g && c.gain > 0).sort((a, b) => b.gain - a.gain), 3));
      snapGains(ranges, firstOfEach(allMembers.filter((c) => pool.includes(c)), 5));
      const snapPool = allSnaps.slice(0, 6);
      // Members that only let a snap match its band (the best of each band the leading snaps match), then any to make 5.
      if (!fillers) fillers = trialFillers(m, ownedM, ownedOnly, new Set(allMembers.map((x) => x.id)), true);
      const chars = new Set(pool.map((x) => x.characterId));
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
    if (usable.length) {
      // A first deck on the chart giving the most with no skills ranks the charts; the deck is then built on the best.
      const bare = new Map(usable.map((c) => [c, estimateOf(c.ranges, []).value]));
      const proxy = usable.reduce((a, c) => (bare.get(c) > bare.get(a) ? c : a), usable[0]);
      const ref = build(proxy.ranges);
      for (const c of usable) c.estimate = estimateOf(c.ranges, ref.slots);
      usable.sort((a, b) => b.estimate.value - a.estimate.value);
      deckChart = usable.find((c) => c.scoreId === opts.scoreId) || usable[0];
      slots = build(deckChart.ranges).slots.map((sl) => ({ ...sl }));
      for (const c of usable) c.estimate = estimateOf(c.ranges, slots);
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
    const rest = allSnaps.filter((s) => !used.has(s.id) && s.gain > 0);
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
    const coreSnapCount = slots.filter((sl) => sl.snap && !sl.snap.filler).length;
    const inDeck = slots.map((sl) => sl.snap).filter(Boolean);
    const rankedSnaps = [...inDeck.filter((x) => !x.filler).sort((a, b) => (b.gain || 0) - (a.gain || 0)), ...inDeck.filter((x) => x.filler)];
    // As listed: each member's and snap's gain in its own goal's count on the deck's chart.
    for (const c of allMembers) c.score = c.gain || 0;
    for (const s of allSnaps) s.score = s.countGain || 0;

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

  const api = {
    TABLES, RANK_NAMES, buildMaster, memberView, snapView, plainDeck,memberLimits, snapLimit, makeContext, deckPower,
    leaderBonuses, cardEventBonus, eventEffects, eventHasChallenge, eventHasTry, eventSpecialSongs, describeEventBonus, payoff, boostRate, eventPoints, eventItems,
    charts, rankThresholds, battleThresholds, battleRequiredScore, scoreRankOf, rankProgress, search, searchSkip, searchAutoSkip, planEvent, currentEvent, perPowerFromMusicData, chartLengthsFromMusicData, musicView,
    chartNotesFromMusicData, trialHelper, trialMissions, trialLevels, trialMixValue, trialEstimate, trialSnapValue, trialRanges, trialRangeCount, luckChain,
    parseTime, comboBreakFactors, playShares, accuracyFactor, shareQuantiles, skillWeightsFromMusicData, skillFactor, skillKindOf, liveSkillTerms, liveSkillRate,
    battleFromMusicData, gekisouLevelsOf, battleRates, levelIncrement, memberGekisouInc, gekisouSkillRate, gekisouSupportMatch, gekisouSupportLevelRatio, gekisouSupportTerms, comboScope,
    gekisouSupportRate, gekisouSupportJustStack, justStackShare, widenedJustRate, justWindowRows, justWindowsOf, justProfile,
    deckJustProfile, justTimeline, deckJustBoost, justSegments, snapSkillKey, snapSkillClass, skillGaps, scoreScope, roughSnapRate,
    luckGaugeOf, luckGaugeBoost, gekisouSupportKind, comboCountOf, comboCountBoost, comboTimelineGain, comboRankScope, comboRangeCounts, rankChances, aboveChance, expectedPercent, MISSION_PT_OFFSET, gekisouSongType, gekisouSongGroups, roomPayoff, rewardModel, opponentLevels, gekisouRanks, gekisouKey, gekisouOut, OPPONENT_RANGE,
    arenaRule, arenaSongs, arenaPlacePoints, rankBonusPercents, arenaInput, kindProbes, deckEventBonus,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Engine = api;
})(typeof self !== "undefined" ? self : this);
