// Master tables, card views, event and leader bonuses and binary32 per-slot power.
(function (root, api) {
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.deckPowerModel = api;
})(typeof self !== "undefined" ? self : this, (function () {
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
      bandsByScore: new Map(t.MasterLiveMusic.flatMap((mu) =>
        ["_easyID", "_normalID", "_hardID", "_expertID"].map((key) => [mu[key], mu._bandIDs || []]))),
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
    player = player || {};
    const ranks = player.characterRanks || {};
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

  function comboCountOf(m, id, level) {
    for (const e of (id && m.gekisouSkillEffects.get(id + ":" + level)) || []) if (e._skillEffectType === 12000) return id + ":" + level;
    return null;
  }

  return {
    BP, LEADER_SLOT, TABLES, buildMaster, memberView, snapView, plainDeck, memberLimits, snapLimit,
    eventEffects, eventHasChallenge, eventHasTry, eventSpecialSongs, cardEventBonus, targetsOf, matchesAny, snapRowHolds, songBandHolds,
    accumulate, leaderBonuses, pctOf, memberBase, slotF, slotG, deckPower, makeContext, luckGaugeOf, comboCountOf,
  };
})());
