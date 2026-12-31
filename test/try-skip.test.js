// Tests for Trial Live Events (_eventType === 2 / 試煉樂曲) and Ver.1.2.0 Live Skip (searchSkip).
// Run: node test/try-skip.test.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const vm = require("node:vm");
const loadMusicData = require("./music-data.js");
const E = require("../engine.js");

const root = path.join(__dirname, "..", "..");
const raw = {};
for (const t of E.TABLES) raw[t] = JSON.parse(fs.readFileSync(path.join(root, "moenotes-masterdata", "hk-tw-mo", t + ".json"), "utf8"));
const m = E.buildMaster(raw, "_traditionalChinese");
const md = loadMusicData(root);
const perPower = E.perPowerFromMusicData(md);
const skillWeights = E.skillWeightsFromMusicData(md);
const roster = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "presets", "my-roster.json"), "utf8"));

const ev1 = m.events.get(1);
const ev8 = m.events.get(8);
assert.ok(ev1 && ev8, "events 1 and 8 present");

// 1. Event type helpers
assert.strictEqual(E.eventHasChallenge(ev1), true);
assert.strictEqual(E.eventHasTry(m, ev1), false);
assert.strictEqual(E.eventHasChallenge(ev8), false);
assert.strictEqual(E.eventHasTry(m, ev8), true);
assert.deepStrictEqual(
  E.eventSpecialSongs(m, ev8, "try"),
  [
    { musicId: 100120, musicType: 2 },
    { musicId: 100004, musicType: 2 },
    { musicId: 100105, musicType: 2 },
  ],
);

// 2. Trial Event payoff tables (no CP)
for (const mode of ["normal", "try"]) {
  const pay = E.payoff(m, ev8, mode);
  assert.deepStrictEqual(
    [2, 3, 4, 5, 6, 7].map((r) => pay.points.get(r)),
    [35, 65, 105, 155, 255, 375],
    `${mode} points`,
  );
  assert.deepStrictEqual(
    [2, 3, 4, 5, 6, 7].map((r) => pay.items.get(r)),
    [65, 95, 135, 185, 285, 405],
    `${mode} items`,
  );
  assert.strictEqual(pay.cp.size, 0, `${mode} has no CP`);
}

// 3. Parameter bonus activates in mode "try" and NOT in mode "normal"
{
  // Card 86 (千早愛音, event 8 pickup) & Snap 89 (MyGO!!!!!, event 8 pickup) both have parameter bonus type 2.
  const testMembers = [
    { id: 86, level: 70, awake: 5, rank: 5 },
    { id: 1, level: 40, awake: 1, rank: 1 },
    { id: 3, level: 40, awake: 1, rank: 1 },
    { id: 4, level: 40, awake: 1, rank: 1 },
    { id: 5, level: 40, awake: 1, rank: 1 },
  ].map((o) => E.memberView(m, o, roster.player));
  const testSnaps = [{ id: 89, level: 50, rank: 5 }, null, null, null, null].map((o) => (o ? E.snapView(m, o) : null));
  const ctxNorm = E.makeContext(m, roster.player, ev8._id, testMembers, testSnaps.filter(Boolean), "normal");
  const ctxTry = E.makeContext(m, roster.player, ev8._id, testMembers, testSnaps.filter(Boolean), "try");
  const pNorm = E.deckPower(m, testMembers, testSnaps, E.musicView(m, 100105, 2), ctxNorm);
  const pTry = E.deckPower(m, testMembers, testSnaps, E.musicView(m, 100105, 2), ctxTry);
  assert.ok(pTry > pNorm, `try power (${pTry}) > normal power (${pNorm}) due to parameter bonus`);
}

// 4. Search in mode "try": restricts to MasterTryMusic, overrides 100105 musicType 3 -> 2, cp === 0, LB boostRate
{
  const out = E.search({
    master: m, event: ev8, mode: "try", objective: "points", boosts: 3,
    members: roster.members, snaps: roster.snaps, player: roster.player,
    perPowerByScore: perPower, skillWeights, maxLevel: 27, difficulties: ["easy", "normal", "hard", "expert"],
    compareSongs: true, topK: 3,
  });
  assert.ok(out.results.length > 0, "try search returns results");
  const trySongIds = new Set(E.eventSpecialSongs(m, ev8, "try").map((r) => r.musicId));
  for (const d of out.results) {
    assert.ok(trySongIds.has(d.chart.musicId), `chart ${d.chart.musicId} is a try song`);
    assert.strictEqual(d.cp, 0);
    assert.strictEqual(d.cpPoints, 0);
  }
  assert.strictEqual(out.rate, E.boostRate(m, "normal", 3));
  const song105 = out.songs.find((d) => d.chart.musicId === 100105);
  assert.ok(song105, "100105 (ホワイトノイズ) present in try songs comparison");
  const ctxTry = E.makeContext(m, roster.player, ev8._id, song105.members, song105.snaps.filter(Boolean), "try");
  const pOverridden = E.deckPower(m, song105.members, song105.snaps, E.musicView(m, 100105, 2), ctxTry);
  const pOriginal = E.deckPower(m, song105.members, song105.snaps, E.musicView(m, 100105), ctxTry);
  assert.strictEqual(song105.power, pOverridden, "try song 100105 uses overridden musicType 2");
  assert.notStrictEqual(pOverridden, pOriginal, "overridden musicType 2 changes deck power on 100105");
}

// 5. scoreScope in mode "try" includes all difficulties of available try songs
{
  const musicIds = E.eventSpecialSongs(m, ev8, "try").map((r) => r.musicId);
  const available = musicIds.filter((id) => perPower.has(m.musics.get(id)._expertID));
  const input = { master: m, mode: "try", event: ev8, objective: "points", members: [], snaps: [], perPowerByScore: perPower };
  assert.deepStrictEqual(
    E.scoreScope(input).scoreIds,
    E.charts(m, perPower, { musicIds: available }).map((c) => c.scoreId),
  );
}

// 6. planEvent on Event 8 skips challenge search cleanly
{
  const plan = E.planEvent({
    master: m, event: ev8, members: roster.members, snaps: roster.snaps, player: roster.player,
    perPowerByScore: perPower, skillWeights, boosts: 3, maxLevel: 27, difficulties: ["expert"],
  });
  assert.strictEqual(plan.challenge, null);
  assert.strictEqual(plan.cpValue, 0);
  assert.ok(plan.normal.results.length > 0);
  assert.strictEqual(plan.normal.results[0].cp, 0);
}

// 7. searchSkip vs exhaustive brute force on a small multi-character roster
function bruteSkip({ event, mode, objective, boosts, skipRank, members, snaps, player, cpValue = 0 }) {
  const mViews = members.map((o) => E.memberView(m, o, player)).filter(Boolean);
  const sViews = snaps.map((o) => E.snapView(m, o)).filter(Boolean);
  const ctx = E.makeContext(m, player, event._id, mViews, sViews, mode);
  const pay = E.payoff(m, event, mode);
  const rate = E.boostRate(m, mode, boosts);
  const W = objective === "items" ? { point: 1, item: 1e6 } : { point: 1e6, item: 1 };
  const cpEff = mode === "normal" && E.eventHasChallenge(event) ? cpValue : 0;
  const ptVal = pay.points.get(skipRank) || 0;
  const itCnt = pay.items.get(skipRank) || 0;
  const cp = (pay.cp.get(skipRank) || 0) * rate;
  const cpPoints = cp * cpEff;

  const byChar = new Map();
  for (const v of mViews) {
    if (!byChar.has(v.characterId)) byChar.set(v.characterId, []);
    byChar.get(v.characterId).push(v);
  }
  const charGroups = [...byChar.values()];
  const combos = (n, k) => {
    const out = [];
    const cur = [];
    const go = (i) => {
      if (cur.length === k) { out.push(cur.slice()); return; }
      for (let j = i; j <= n - (k - cur.length); j++) { cur.push(j); go(j + 1); cur.pop(); }
    };
    go(0);
    return out;
  };
  let best = null;
  for (const cs of combos(charGroups.length, 5)) {
    const prod = (idx, acc) => {
      if (idx === 5) {
        // Best leader
        let bestF = -1;
        let bestOrder = null;
        for (let L = 0; L < 5; L++) {
          const order = acc.slice();
          [order[L], order[2]] = [order[2], order[L]];
          const p = E.deckPower(m, order, [null, null, null, null, null], null, ctx);
          if (p > bestF) { bestF = p; bestOrder = order; }
        }
        // All subsets/permutations of up to 5 snaps (including null)
        const used = new Array(sViews.length).fill(false);
        const snapPick = new Array(5).fill(null);
        const searchSnaps = (slot) => {
          if (slot === 5) {
            let pb = 0;
            let ib = 0;
            for (let i = 0; i < 5; i++) {
              const mb = ctx.memberBonus.get(bestOrder[i]);
              pb += mb.point;
              ib += mb.item;
              if (snapPick[i]) {
                const sb = ctx.snapBonus.get(snapPick[i]);
                pb += sb.point;
                ib += sb.item;
              }
            }
            const points = E.eventPoints(pb, rate, ptVal);
            const items = E.eventItems(itCnt, ib, rate);
            const score = (points + cpPoints) * W.point + items * W.item;
            const bonusW = pb * W.point + ib * W.item;
            const power = E.deckPower(m, bestOrder, snapPick, null, ctx);
            if (!best || score > best.score || (score === best.score && (bonusW > best.bonusW || (bonusW === best.bonusW && power > best.power)))) {
              best = { score, bonusW, power, points, items, cp: Math.round(cp), pointBonus: pb, itemBonus: ib };
            }
            return;
          }
          snapPick[slot] = null;
          searchSnaps(slot + 1);
          for (let j = 0; j < sViews.length; j++) {
            if (used[j]) continue;
            used[j] = true;
            snapPick[slot] = sViews[j];
            searchSnaps(slot + 1);
            used[j] = false;
          }
        };
        searchSnaps(0);
        return;
      }
      for (const v of charGroups[cs[idx]]) prod(idx + 1, [...acc, v]);
    };
    prod(0, []);
  }
  return best;
}

{
  // Small synthetic roster spanning 7 characters (11 cards: pickup + band + type + non-bonus) & 7 snaps
  const smallMembers = [
    { id: 86, level: 60, awake: 3, rank: 2 }, // 愛音 (MyGO, Ev8 +35%/+23%)
    { id: 87, level: 50, awake: 2, rank: 1 }, // 爽世 (MyGO, Ev8 +30%/+20%)
    { id: 88, level: 40, awake: 1, rank: 1 }, // 立希 (MyGO, Ev8 +15%/+20%)
    { id: 1, level: 50, awake: 2, rank: 1 },  // 燈 (MyGO)
    { id: 4, level: 40, awake: 1, rank: 1 },  // 樂奈 (MyGO)
    { id: 5, level: 50, awake: 2, rank: 2 },  // 立希 alt
    { id: 6, level: 70, awake: 5, rank: 5 },  // 燈 alt (higher power, lower/same bonus)
    { id: 11, level: 60, awake: 3, rank: 2 }, // 阿拉蕾 (Ev1 pickup)
    { id: 12, level: 50, awake: 2, rank: 1 }, // 野乃花 (Ev1 pickup)
    { id: 13, level: 40, awake: 1, rank: 1 }, // 律 (Ev1 pickup)
    { id: 58, level: 60, awake: 3, rank: 1 }, // Timoris
  ];
  const smallSnaps = [
    { id: 89, level: 50, rank: 2 }, // MyGO Ev8
    { id: 90, level: 50, rank: 1 }, // 燈 Ev8
    { id: 91, level: 40, rank: 1 }, // 樂奈&立希 Ev8
    { id: 13, level: 50, rank: 3 }, // Ev1
    { id: 37, level: 50, rank: 1 }, // Ev1
    { id: 56, level: 50, rank: 2 },
    { id: 63, level: 50, rank: 2 },
  ];
  const cases = [
    { event: ev1, mode: "normal", objective: "points", boosts: 3, skipRank: 7, cpValue: 22 },
    { event: ev1, mode: "normal", objective: "items", boosts: 0, skipRank: 3, cpValue: 22 },
    { event: ev1, mode: "challenge", objective: "points", boosts: 400, skipRank: 6, cpValue: 22 },
    { event: ev1, mode: "challenge", objective: "items", boosts: 200, skipRank: 7, cpValue: 22 },
    { event: ev8, mode: "normal", objective: "points", boosts: 3, skipRank: 7, cpValue: 22 },
    { event: ev8, mode: "normal", objective: "items", boosts: 0, skipRank: 3, cpValue: 22 },
    { event: ev8, mode: "normal", objective: "points", boosts: 0, skipRank: 6, cpValue: 0 },
    { event: ev8, mode: "try", objective: "points", boosts: 10, skipRank: 7, cpValue: 22 },
    { event: ev8, mode: "try", objective: "items", boosts: 1, skipRank: 5, cpValue: 22 },
  ];
  for (const c of cases) {
    const got = E.searchSkip({
      master: m, event: c.event, mode: c.mode, objective: c.objective, boosts: c.boosts,
      skipRank: c.skipRank, members: smallMembers, snaps: smallSnaps, player: roster.player, cpValue: c.cpValue, topK: 5,
    });
    const ref = bruteSkip({ ...c, members: smallMembers, snaps: smallSnaps, player: roster.player });
    assert.ok(got.results.length > 0);
    const top = got.results[0];
    assert.strictEqual(top.score, ref.score, `score ev=${c.event._id} ${c.mode} ${c.objective} b=${c.boosts} r=${c.skipRank}`);
    assert.strictEqual(top.bonusW, ref.bonusW, `bonusW ev=${c.event._id} ${c.mode} ${c.objective}`);
    assert.strictEqual(top.power, ref.power, `power ev=${c.event._id} ${c.mode} ${c.objective}`);
    assert.strictEqual(top.cp, ref.cp, `cp ev=${c.event._id} ${c.mode}`);
  }
  console.log(`searchSkip matched brute force on all ${cases.length} cases`);
}

// 7b. A try song can be skipped (results/IMG_0199–0204, 2026-12-11, 影色舞 EXPERT, event 8): played at 1 LB it scored
// SS (8923987) and paid 4162 pt / 6682 items at +122% / +230% (the 試煉達成報酬 +6000 apart); skipped right after at
// 10 LB it paid 61781 pt / 76950 items at +229.5% (shown +229%) / +280%: SS on the normal live's tables either way.
{
  const pay = E.payoff(m, ev8, "try");
  const pt = (bonus, boosts) => E.eventPoints(bonus, E.boostRate(m, "try", boosts), pay.points.get(7));
  const it = (bonus, boosts) => E.eventItems(pay.items.get(7), bonus, E.boostRate(m, "try", boosts));
  assert.deepStrictEqual([pt(12200, 1), it(23000, 1)], [4162, 6682], "IMG_0202: try live, SS, 1 LB");
  assert.deepStrictEqual([pt(22950, 10), it(28000, 10)], [61781, 76950], "IMG_0204: try song skipped, SS, 10 LB");
  // The same deck pays the same as a normal live's skip; mode "try" adds the parameter bonus to the power (ties only).
  const base = { master: m, event: ev8, objective: "points", boosts: 10, skipRank: 7, members: roster.members, snaps: roster.snaps, player: roster.player, cpValue: 22, topK: 1 };
  const tryTop = E.searchSkip({ ...base, mode: "try" }).results[0];
  const normalTop = E.searchSkip({ ...base, mode: "normal" }).results[0];
  assert.deepStrictEqual([tryTop.points, tryTop.items, tryTop.cp], [normalTop.points, normalTop.items, 0], "try skip pays as a normal skip");
  assert.ok(tryTop.power >= normalTop.power, "try skip power includes the parameter bonus");
  console.log(`try song skip: IMG_0202/0204 payouts reproduced; my-roster ${tryTop.points} pt / ${tryTop.items} items at 10 LB`);
}

// 8. Full-roster searchSkip benchmark & theoretical max check
{
  const allMembers = [...m.memberCards.values()].map((c) => ({
    id: c._id, level: m.levelLimit.get(c._rarity + ":5") || 70, awake: 5, rank: 5, skillLevel: 5, gekisouSkillLevel: 5,
  }));
  const allSnaps = [...m.snaps.values()].map((s) => ({
    id: s._id, level: 50, rank: 5,
  }));
  const out = E.searchSkip({
    master: m, event: ev8, mode: "normal", objective: "points", boosts: 3, skipRank: 7,
    members: allMembers, snaps: allSnaps, player: roster.player, topK: 5,
  });
  assert.strictEqual(out.results.length, 5);
  assert.ok(out.stats.ms < 200, `full roster searchSkip took ${out.stats.ms} ms (< 200 ms)`);
  // Theoretical max on Ev8 at rank 5:
  // Members: 愛音#86 (50+32+18=100%), 爽世#87 (50+32+18=100%), 立希#88 (25+32+18=75%), plus two MyGO+紺碧 cards (32+18=50% each) => 375% = 37500
  // Snaps: MyGO#89 (50+32+18=100%), 燈#90 (50+32+18=100%), 樂奈&立希#91 (25+32+18=75%), plus two MyGO+紺碧 snaps (32+18=50% each) => 375% = 37500
  assert.strictEqual(out.results[0].pointBonus, 37500, "full roster reaches max Ev8 point bonus +375%");
  assert.strictEqual(out.results[0].itemBonus, 37500, "full roster reaches max Ev8 item bonus +375%");
  console.log(`full roster searchSkip: +${out.results[0].pointBonus / 100}%/+${out.results[0].itemBonus / 100}%, ${out.results[0].points} pt, ${out.results[0].items} items in ${out.stats.ms} ms (${out.stats.sets} sets)`);
}

// 9. Engine.rankProgress unit assertions
{
  const th = [[2, 0], [3, 500000], [4, 1500000], [5, 3000000], [6, 5000000], [7, 7000000]];
  assert.ok(E.rankProgress(th, 250000) < E.rankProgress(th, 499999));
  assert.ok(E.rankProgress(th, 499999) < E.rankProgress(th, 500000));
  assert.ok(E.rankProgress(th, 1400000) < E.rankProgress(th, 1500000));
  assert.ok(E.rankProgress(th, 6999999) < E.rankProgress(th, 7000000));
  assert.ok(E.rankProgress(th, 7000000) < E.rankProgress(th, 8500000));
  assert.strictEqual(E.rankProgress(th, 750000), 3 + 750000 / 1500000);
  assert.strictEqual(E.rankProgress(th, 7000000), 7 + 1 + 1);
}

// Two identical stat lines can differ in whether a leader targets them.
// The higher-ID card is the sole match and must win the power tie-break.
for (const [field, target, live, gekisou] of [
  ["_liveSkillCategories", [999], { _skillCategories: [999] }, {}],
  ["_gekisouSkillCategories", [999], {}, { _skillCategories: [999] }],
  ["_gekisouMissionType", 999, {}, { _gekisouMissionType: 999 }],
]) {
  const card = m.memberCards.get(1);
  const leader = E.memberView(m, { id: 2, level: 1 }, {});
  const effect = { _skillConditionGroup: 0, _skillEffectType: 1000, _effectValue: 10000, _skillTargetIDs: [999] };
  const master = {
    ...m,
    memberCards: new Map(m.memberCards).set(991, { ...card, _id: 991, _liveSkillID: 999, _gekisouSkillID: 999 }),
    liveSkills: new Map(m.liveSkills).set(999, { ...m.liveSkills.get(card._liveSkillID), ...live }),
    gekisouSkills: new Map(m.gekisouSkills).set(999, { ...m.gekisouSkills.get(card._gekisouSkillID), ...gekisou }),
    skillTargets: new Map(m.skillTargets).set(999, { [field]: target }),
    leaderEffects: new Map([[leader.leaderSkillId + ":" + leader.leaderSkillLevel, [effect]]]),
  };
  const run = (...ids) => E.searchSkip({
    master, event: ev8, members: [...ids, 2, 3, 4, 5].map((id) => ({ id, level: 1 })), snaps: [], topK: 1, boosts: 3, skipRank: 4,
  }).results[0];
  const matched = run(991);
  assert.equal(matched.score, run(1).score);
  assert.ok(matched.power > run(1).power);
  assert.equal(run(1, 991).power, matched.power, field);
}

// 10. Auto-skip pipeline on my-roster.json (Event 8 normal and try songs & Event 1 challenge)
{
  const trySongs = new Set(E.eventSpecialSongs(m, ev8, "try").map((r) => r.musicId));
  for (const [ev, mode, expectedRank] of [[ev8, "normal", 4], [ev8, "try", 4], [ev1, "challenge", 4]]) {
    const recOut = E.search({
      master: m, event: ev, mode, objective: "score",
      members: roster.members, snaps: roster.snaps, player: roster.player,
      perPowerByScore: perPower, skillWeights, maxLevel: 27,
      difficulties: ["easy", "normal", "hard", "expert"], now: new Date("2026-12-09T15:00:00"),
      compareSongs: true, topK: 1,
    });
    const skipInput = {
      master: m, event: ev, mode, objective: "points", boosts: mode === "challenge" ? 200 : 3,
      members: roster.members, snaps: roster.snaps, player: roster.player, topK: 5,
    };
    const skipOut = E.searchAutoSkip(skipInput, recOut.songs);
    if (mode === "normal") {
      const staleRoom = E.searchAutoSkip({ ...skipInput, multi: { players: 5 } }, recOut.songs);
      assert.deepEqual(staleRoom.recordDeck, skipOut.recordDeck, "a solo skip record ignores previous room settings");
      const duplicate = E.searchSkip({ ...skipInput, skipRank: expectedRank, snaps: [...roster.snaps, ...roster.snaps] });
      assert.deepEqual(duplicate.results, skipOut.results, "skip bonuses cannot count a snap twice");
    }
    assert.ok(skipOut.results.length > 0);
    assert.strictEqual(skipOut.recordDeck.rank, expectedRank, `${mode} auto recordDeck rank`);
    if (mode === "try") assert.ok(trySongs.has(skipOut.recordDeck.chart.musicId), "try: the record is set on a try song");
    assert.strictEqual(skipOut.skipRank, expectedRank);
    assert.strictEqual(skipOut.results[0].rank, expectedRank);
  }
  console.log("auto-skip pipeline (Event 8 normal and try songs & Event 1 challenge): ok");
}

// 11. A D record pays D rewards. C rewards apply separately to an unplayed song.
{
  const weakMembers = [1, 2, 3, 4, 5].map((id) => ({ id, level: 1, awake: 1, rank: 1, skillLevel: 1 }));
  const input = { master: m, event: ev8, mode: "normal", members: weakMembers, snaps: [], player: {}, boosts: 3, topK: 1 };
  const recOut = E.search({
    ...input, objective: "score",
    perPowerByScore: perPower, skillWeights, maxLevel: 27,
    difficulties: ["easy", "normal", "hard", "expert"], now: new Date("2026-12-09T15:00:00"),
    compareSongs: true, topK: 1,
  });
  const skipOut = E.searchAutoSkip(input, recOut.songs);
  assert.strictEqual(skipOut.recordDeck.rank, 2);
  assert.strictEqual(skipOut.skipRank, 2);
  assert.strictEqual(skipOut.results[0].rank, 2);
  const c = E.searchSkip({ ...input, skipRank: 3 }).results[0];
  assert.deepStrictEqual(skipOut.unplayedSkip, { points: c.points, items: c.items, cp: c.cp });
  assert.ok(skipOut.unplayedSkip.points > skipOut.results[0].points);
  console.log("D record and conditional unplayed C: ok");
}

// 12. Exercise the worker with six songs. The song with the lowest estimated rank progress can
// reach A in one replay order, even though its median remains D.
async function workerAutoSkip() {
  const subset = new Map(E.charts(m, perPower, { difficulties: ["expert"] }).slice(0, 6).map((c) => [c.scoreId, c.perPower]));
  const input = {
    mode: "normal", skip: true, skipRank: 0, objective: "points", boosts: 3, topK: 1, difficulties: ["expert"],
    members: [1, 2, 3, 4, 5].map((id) => ({ id, level: 1, awake: 1, rank: 1, skillLevel: 1 })), snaps: [], player: {},
  };
  const now = new Date("2026-12-09T15:00:00");
  const pre = E.search({
    ...input, master: m, event: ev8, now, perPowerByScore: subset, objective: "score", compareSongs: true,
  });
  const ranked = pre.songs.sort((a, b) => E.rankProgress(b.chart.thresholds, b.estScore) - E.rankProgress(a.chart.thresholds, a.estScore));
  assert.strictEqual(ranked.length, 6);
  const target = ranked.at(-1).chart;
  const threshold = target.thresholds.find(([rank]) => rank === 5)[1];
  const seen = new Set();
  let result;
  const ctx = vm.createContext({
    Engine: E,
    Simulate: {
      loadReplay: async () => ({}),
      performers: () => [],
      rewardScores: (_, id) => {
        seen.add(id);
        const scores = id === target.scoreId ? [0, 0, 0, threshold] : [0];
        return { scores, mean: scores.reduce((a, b) => a + b, 0) / scores.length };
      },
    },
    console, importScripts() {},
    self: { postMessage: (msg) => { if (msg.type === "result" || msg.type === "error") result = msg; } },
    init: { type: "init", raw, lang: "_traditionalChinese", perPower: [...subset], replay: {} },
    msg: { id: 1, type: "search", eventId: 8, now, input },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../worker.js"), "utf8"), ctx);
  vm.runInContext("self.onmessage({ data: init })", ctx);
  await vm.runInContext("search(msg)", ctx);
  assert.strictEqual(result.type, "result", JSON.stringify(result));
  assert.strictEqual(result.error, null);
  assert.strictEqual(seen.size, 6);
  assert.strictEqual(result.recordSongCount, 6);
  assert.strictEqual(result.recordDeck.chart.scoreId, target.scoreId);
  assert.strictEqual(result.recordDeck.rankChance, 0.25);
  assert.strictEqual(result.recordDeck.medianRank, 2);
  assert.strictEqual(result.skipRank, 5);
  assert.ok(result.medianSkip.points < result.unplayedSkip.points);
  assert.ok(result.unplayedSkip.points < result.results[0].points);
  ctx.msg.input.boosts = 6;
  await vm.runInContext("search(msg)", ctx);
  assert.ok(result.stats.recordCached, "boost changes reuse the record search");
  // Truncation happens once per live, after applying boosts.
  const fresh = E.searchSkip({ ...ctx.msg.input, master: m, event: ev8, skipRank: 5 });
  assert.equal(result.results[0].points, fresh.results[0].points);
  ctx.msg.input.accuracy = { perfectRate: 0.95, breaks: 0 };
  await vm.runInContext("search(msg)", ctx);
  assert.equal(result.stats.recordCached, false, "accuracy changes require a new record search");
  vm.runInContext("self.onmessage({ data: init })", ctx);
  await vm.runInContext("search(msg)", ctx);
  assert.equal(result.stats.recordCached, false, "reloading data clears the record search");
  console.log("worker checks all songs and keeps a rare record separate from median rewards: ok");
}

workerAutoSkip().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

// 13. Trial Helper: chartNotesFromMusicData & trialHelper across all 6 goals + pairing + filters
{
  const chartNotes = E.chartNotesFromMusicData(md);
  const lengths = E.chartLengthsFromMusicData(md);
  const battle = E.battleFromMusicData(md);
  assert.ok(chartNotes.size > 0, "chartNotes populated from music-data");
  assert.deepStrictEqual(chartNotes.get(10000103), { total: 822, judged: 768 });

  const now = new Date("2026-12-09T15:00:00");
  for (const goal of ["just", "combo", "luck", "life", "judge", "fc"]) {
    const res = E.trialHelper({
      master: m, goal, ownedOnly: false, members: roster.members, snaps: roster.snaps,
      battle, chartNotes, lengths, now,
    });
    assert.strictEqual(res.goal, goal);
    assert.strictEqual(res.slots.length, 5, `${goal} returns 5 paired slots`);
    const slotChars = new Set(res.slots.map((sl) => sl.member && sl.member.characterId).filter(Boolean));
    assert.strictEqual(slotChars.size, 5, `${goal} paired slots have 5 distinct characters`);
    if (goal === "life" || goal === "judge" || goal === "fc") {
      assert.strictEqual(res.coreMemberCount, 0, `${goal} has no core member helper skills`);
      assert.strictEqual(res.allMembers.length, 0);
      assert.ok(res.topMembers.every((x) => x.filler), `${goal} topMembers are band-match fillers`);
    } else {
      // A member without the goal's skill may take a slot when it lets a snap match its band.
      assert.ok(res.coreMemberCount >= 4, `${goal} full pool has 4+ core members (${res.coreMemberCount})`);
      assert.ok(res.allMembers[0].score >= res.allMembers[res.allMembers.length - 1].score, `${goal} members sorted desc`);
      assert.ok(res.deckChart && res.deckChart.estimate.max > 0, `${goal} deck built on a chart with an estimate`);
      assert.strictEqual(res.charts[0].scoreId, res.deckChart.scoreId, `${goal} deck built on the best chart`);
    }
    // Only snaps that do something for the goal (FULL COMBO: #75 and #99); the other slots stay free.
    assert.ok(res.topSnaps.length === (goal === "fc" ? 2 : 5), `${goal} topSnaps: ${res.topSnaps.length}`);
    assert.ok(res.topSnaps.every((x) => res.slots.some((sl) => sl.snap && sl.snap.id === x.id)), `${goal} topSnaps are the deck's`);
    assert.ok(res.charts.length > 0, `${goal} charts present`);
    const known = res.charts.filter((c) => c.primary != null);
    assert.ok(known.length > 0, `${goal} has measured charts`);
    for (let i = 1; i < known.length; i++) {
      if (goal === "life" || goal === "judge" || goal === "fc") assert.ok(known[i - 1].primary <= known[i].primary, `${goal} charts sorted asc`);
      else assert.ok(known[i - 1].primary >= known[i].primary, `${goal} charts sorted desc by single-section rangeMax`);
    }
  }

  const ownedMIds = new Set(roster.members.map((x) => x.id));
  const ownedSIds = new Set(roster.snaps.map((x) => x.id));
  const filtered = E.trialHelper({
    master: m, goal: "just", ownedOnly: true, members: roster.members, snaps: roster.snaps,
    battle, chartNotes, lengths, minLevel: 15, maxLevel: 24, difficulties: ["hard"], bandId: 1, now,
  });
  assert.ok(filtered.allMembers.every((x) => ownedMIds.has(x.id)), "ownedOnly members");
  assert.ok(filtered.allSnaps.every((x) => ownedSIds.has(x.id)), "ownedOnly snaps");
  assert.ok(filtered.charts.length > 0, "filtered bandId=1 hard 15..24 has JUST charts");
  assert.ok(
    filtered.charts.every((c) => c.difficulty === "hard" && c.level >= 15 && c.level <= 24 && c.bandIds.includes(1)),
    "chart filters respected",
  );

  // Skill grouping, judge vs fc split, single-section chart sorting, and optimal slot pairing
  const justRes = E.trialHelper({ master: m, goal: "just", battle, chartNotes, lengths, now });
  const m51 = justRes.allMembers.find((x) => x.id === 51);
  assert.ok(m51 && m51.effects.length === 1 && m51.effects[0].includes("+2～+4"), `member #51 grouped: ${m51 && m51.effects}`);
  const s52 = justRes.allSnaps.find((x) => x.id === 52);
  assert.ok(s52 && s52.effects[0].includes("20") && !s52.effects[0].includes("（（"), `snap #52 clean: ${s52 && s52.effects}`);

  const comboRes = E.trialHelper({ master: m, goal: "combo", battle, chartNotes, lengths, now });
  assert.strictEqual(comboRes.charts[0].rangeMax, 308, "combo chart sorted by single-section max (Odd Dice 308)");

  const luckRes = E.trialHelper({ master: m, goal: "luck", battle, chartNotes, lengths, now });
  assert.strictEqual(luckRes.charts[0].rangeMax, 253, "luck chart sorted by single-section max (253)");
  const s75Luck = luckRes.allSnaps.find((x) => x.id === 75);
  assert.ok(
    s75Luck && s75Luck.effects[0].includes("SUPER LUCKY") && s75Luck.effects[0].includes("LUCKY 以上") && (s75Luck.effects[0].match(/（/g) || []).length <= 1,
    `snap #75 luck clean: ${s75Luck && s75Luck.effects}`,
  );

  const judgeRes = E.trialHelper({ master: m, goal: "judge", battle, chartNotes, lengths, now });
  assert.ok(!judgeRes.allSnaps.some((x) => x.id === 75), "judge goal excludes #75 COMBO支援 (val=3)");
  const s66Judge = judgeRes.allSnaps.find((x) => x.id === 66);
  assert.ok(s66Judge && s66Judge.effects[0].includes("GREAT・GOOD 轉 PERFECT") && s66Judge.effects[0].includes("非同團僅 GREAT"), `snap #66 judge GOOD+GREAT: ${s66Judge && s66Judge.effects}`);

  const fcRes = E.trialHelper({ master: m, goal: "fc", battle, chartNotes, lengths, now });
  assert.strictEqual(fcRes.coreSnapCount, 2, "fc goal has two COMBO支援 snaps");
  assert.deepStrictEqual(fcRes.topSnaps.map((s) => s.id), [75, 99]);
  assert.ok(fcRes.slots.some((sl) => sl.snap?.id === 99 && sl.bandMatched && sl.member.bandId === 3));
  assert.ok(fcRes.topSnaps[0].effects[0].includes("BAD・MISS 轉 GOOD") && fcRes.topSnaps[0].effects[0].includes("不斷 COMBO") && (fcRes.topSnaps[0].effects[0].match(/（/g) || []).length <= 1, `snap #75 fc desc: ${fcRes.topSnaps[0].effects}`);
  const fc75Slot = fcRes.slots.find((sl) => sl.snap && sl.snap.id === 75);
  assert.ok(fc75Slot && fc75Slot.bandMatched && fc75Slot.member && fc75Slot.member.bandId === 1, "snap #75 auto-paired with MyGO!!!!! member");

  // LIFE, judgements and FULL COMBO: the deck the snap value rates highest, each snap beside a member of its band.
  const lifeRes = E.trialHelper({ master: m, goal: "life", battle, chartNotes, lengths, now });
  assert.ok(lifeRes.slots.filter((sl) => sl.snap).every((sl) => sl.bandMatched), "LIFE: every snap band-matched");
  assert.ok(lifeRes.slots.some((sl) => sl.snap && sl.snap.id === 75), "LIFE: #75 (BAD・MISS → GOOD costs no LIFE)");
  // Heals go up to twice the LIFE: 1000 LIFE of headroom over a 1000 mission, and #75 and #99 each save 12 at rank 5.
  assert.strictEqual(lifeRes.snapSummary.conv, 24);
  assert.strictEqual(lifeRes.snapSummary.tolerable, 10 + 24, `LIFE tolerable: ${JSON.stringify(lifeRes.snapSummary)}`);
  const life200 = E.trialHelper({ master: m, goal: "life", count: 200, battle, chartNotes, lengths, now });
  assert.strictEqual(life200.snapSummary.tolerable, 18 + 24, "LIFE 200: (2000 − 200) / 100 MISSes + 24");
  // Band matching: snap 60 heals 900 beside its band, 450 elsewhere.
  const s60 = lifeRes.allSnaps.find((x) => x.id === 60);
  const any = (pred) => [...m.memberCards.values()].map((c) => ({ id: c._id, characterId: c._characterID, view: E.memberView(m, { id: c._id, level: 1 }, {}) })).find(pred);
  const healOf = (mem) => {
    const sl = [{ member: mem, snap: { rows: [...(m.supportSkillEffects.get(m.snaps.get(60)._supportSkillId01 + ":5") || [])] } }];
    return E.trialSnapValue(m, "life", sl, {}).heal;
  };
  const healIn = healOf(any((x) => s60.matchBandIds.includes(x.view.bandId)));
  const healOut = healOf(any((x) => !s60.matchBandIds.includes(x.view.bandId)));
  assert.deepStrictEqual([healIn, healOut], [900, 450], "snap 60 heal by band");
  const judgeGoodRes = E.trialHelper({ master: m, goal: "judge", notesJudgement: 3, battle, chartNotes, lengths, now });
  assert.ok(judgeGoodRes.slots.filter((sl) => sl.snap).every((sl) => sl.bandMatched), "GOOD以下: GOOD turns only band-matched");
  const judgeEst = E.trialHelper({ master: m, goal: "judge", notesJudgement: 4, perfectRate: 0.95, battle, chartNotes, lengths, now });
  const ch = judgeEst.charts.find((c) => c.estimate != null && c.judgedNotes > 500);
  assert.ok(ch && ch.estimate < ch.judgedNotes * 0.05 && ch.estimate > ch.judgedNotes * 0.05 - 5 * 8, `judge estimate: ${ch && ch.estimate}`);
  assert.strictEqual(fcRes.snapSummary.conv, 24, "FULL COMBO: #75 and #99 together save 24 BAD/MISS");

  // Auto-fill when < 5 owned cards match + matchBandIds
  const s37Luck = luckRes.allSnaps.find((x) => x.id === 37);
  assert.ok(s37Luck && s37Luck.matchBandIds.length > 0, "snap #37 has matchBandIds");
  const luckSnapIds = [37, 42, 44];
  const fallbackSnapIds = [52, 54, 63];
  const justMIds = justRes.topMembers.slice(0, 2).map((x) => x.id);
  const justChars = new Set(justMIds.map((id) => m.memberCards.get(id)._characterID));
  const matchBand = s37Luck.matchBandIds[0];
  const fillerM = [...m.memberCards.values()].filter((c) => !justRes.allMembers.some((x) => x.id === c._id) && !justChars.has(c._characterID));
  const bandFiller = fillerM.find((c) => (m.characters.get(c._characterID) || {})._bandID === matchBand);
  const otherFillers = fillerM.filter((c) => c._characterID !== (bandFiller && bandFiller._characterID) && (m.characters.get(c._characterID) || {})._bandID !== matchBand).slice(0, 3);
  const smallRosterM = [...justMIds, ...(bandFiller ? [bandFiller._id] : []), ...otherFillers.map((c) => c._id)]
    .map((id) => ({ id, level: 60, awake: 5, rank: 5, skillLevel: 5, gekisouSkillLevel: 5 }));
  const smallRosterS = [...luckSnapIds, ...fallbackSnapIds].map((id) => ({ id, level: 50, rank: 5 }));

  const filledLuck = E.trialHelper({
    master: m, goal: "luck", ownedOnly: true, members: smallRosterM, snaps: smallRosterS, battle, chartNotes, lengths, now,
  });
  assert.strictEqual(filledLuck.coreSnapCount, 3, "only 3 core LUCK snaps owned");
  assert.strictEqual(filledLuck.allSnaps.length, 3, "allSnaps keeps core cards only");
  // No member wants LIFE (2001), so the heal snaps stay out and two snap slots are left free.
  assert.ok(!filledLuck.slots.some((sl) => sl.member && sl.member.lifeCond), "no LIFE-conditioned member");
  assert.strictEqual(filledLuck.topSnaps.length, 3, "free snap slots stay empty");
  assert.ok(filledLuck.topSnaps.every((s) => !s.filler), "only core snaps");

  const filledJust = E.trialHelper({
    master: m, goal: "just", ownedOnly: true, members: smallRosterM, snaps: smallRosterS, battle, chartNotes, lengths, now,
  });
  assert.strictEqual(filledJust.coreMemberCount, 2, "only 2 core JUST members owned");
  assert.strictEqual(filledJust.allMembers.length, 2, "allMembers keeps core cards only");
  assert.strictEqual(filledJust.topMembers.length, 5, "topMembers auto-filled to 5");
  assert.strictEqual(new Set(filledJust.topMembers.map((x) => x.characterId)).size, 5, "auto-filled members have 5 distinct characters");

  // Band-match priority check using core snap #37 (luck): ensure bandFiller comes before non-matching fillers
  const luckSet = new Set(luckRes.allMembers.map((x) => x.id));
  const luckBandFiller = [...m.memberCards.values()].find((c) => !luckSet.has(c._id) && (m.characters.get(c._characterID) || {})._bandID === matchBand);
  const luckOtherFillers = [...m.memberCards.values()].filter((c) => !luckSet.has(c._id) && (m.characters.get(c._characterID) || {})._bandID !== matchBand).slice(0, 2);
  if (luckBandFiller && luckOtherFillers.length >= 2) {
    const testM = [luckBandFiller, ...luckOtherFillers].map((c) => ({ id: c._id, level: 60, awake: 5, rank: 5, skillLevel: 5, gekisouSkillLevel: 5 }));
    const filledLuckM = E.trialHelper({
      master: m, goal: "luck", ownedOnly: true, members: testM, snaps: [{ id: 37, level: 50, rank: 5 }], battle, chartNotes, lengths, now,
    });
    const firstFiller = filledLuckM.topMembers.find((x) => x.filler);
    assert.ok(firstFiller && firstFiller.bandId === matchBand && firstFiller.fillerLabel === "同團搭配", "band-matching filler prioritized");
    const s37Slot = filledLuckM.slots.find((sl) => sl.snap && sl.snap.id === 37);
    assert.ok(s37Slot && s37Slot.bandMatched && s37Slot.member.bandId === matchBand, "slot paired #37 with band-matching member");
  }

  // MasterTryMission presets + tryMusicOnly / minNotes chart filtering + _fullComboCount fallback
  const fcMissions = E.trialMissions(m, ev8, "fc");
  assert.strictEqual(fcMissions.length, 15, "Event 8 has 15 fc missions");
  const fcLv8 = fcMissions.find((x) => x.level === 8);
  assert.ok(fcLv8 && fcLv8.minNotes === 300 && !fcLv8.isFullCombo, "fc Lv8 max combo 300");
  const fcEx11 = fcMissions.find((x) => x.level === 11);
  assert.ok(fcEx11 && fcEx11.tryMusicOnly && fcEx11.isEx && fcEx11.difficulties.join(",") === "hard,expert", "fc EX11 tryOnly HARD+");
  const fcEx12 = fcMissions.find((x) => x.level === 12);
  assert.ok(fcEx12 && fcEx12.bandId === 1 && fcEx12.minLevel === 25, "fc EX12 MyGO Lv25+");
  const fcEx15 = fcMissions.find((x) => x.level === 15);
  assert.ok(fcEx15 && fcEx15.minLevel === 28 && fcEx15.isFullCombo, "fc EX15 Lv28+ FC");

  const lifeMissions = E.trialMissions(m, ev8, "life");
  assert.ok(lifeMissions.some((x) => x.level === 11 && x.tryMusicOnly && x.difficulties.join(",") === "hard,expert"));
  assert.ok(lifeMissions.some((x) => x.level === 15 && x.minLevel === 28));

  const judgeMissions = E.trialMissions(m, ev8, "judge");
  const judgeLv9 = judgeMissions.find((x) => x.level === 9);
  const judgeEx15 = judgeMissions.find((x) => x.level === 15);
  assert.ok(judgeLv9 && judgeLv9.notesJudgement === 3 && judgeLv9.minLevel === 18, "judge Lv9 GOOD<=50 Lv18+");
  assert.ok(judgeEx15 && judgeEx15.notesJudgement === 4 && judgeEx15.minLevel === 28, "judge EX15 GREAT<=30 Lv28+");

  const trySongsOnly = E.trialHelper({
    master: m, goal: "fc", musicIds: E.eventSpecialSongs(m, ev8, "try").map((r) => r.musicId),
    difficulties: ["hard", "expert"], chartNotes, lengths, now,
  });
  const tryIdSet = new Set(E.eventSpecialSongs(m, ev8, "try").map((r) => r.musicId));
  assert.ok(trySongsOnly.charts.length === 6 && trySongsOnly.charts.every((c) => tryIdSet.has(c.musicId)), "musicIds filters strictly to 3 Event 8 try songs (6 HARD/EXPERT charts)");

  const combo300 = E.trialHelper({ master: m, goal: "fc", minNotes: 300, chartNotes: null, lengths, now });
  assert.ok(combo300.charts.length > 0 && combo300.charts.every((c) => c.judgedNotes >= 300), "minNotes + _fullComboCount fallback works without music-data");

  // Texts read the effect rows: 13002's cap (gk10: 4 steps, gk11: 5), 12004's targets, 11005's chance.
  const memberWith = (res, gkId) => res.allMembers.find((x) => m.memberCards.get(x.id)._gekisouSkillID === gkId);
  const gk10 = memberWith(justRes, 10);
  const gk11 = memberWith(justRes, 11);
  assert.ok(gk10 && gk10.effects.some((x) => x.includes("最多 4 次")), `gk10 text: ${gk10 && gk10.effects}`);
  assert.ok(gk11 && gk11.effects.some((x) => x.includes("最多 5 次")), `gk11 text: ${gk11 && gk11.effects}`);
  assert.ok(s75Luck.effects[0].includes("% 機率"), `11005 shows its chance: ${s75Luck.effects}`);
  // COMBO: snaps keep the Gekisou COMBO (12004, BAD・MISS → GOOD); GREAT → PERFECT does nothing for it.
  assert.ok(comboRes.allSnaps.every((x) => !x.effects.some((e) => e.includes("轉 PERFECT"))), "combo lists no GREAT → PERFECT snaps");
  assert.ok(comboRes.allSnaps.some((x) => x.id === 75 && x.effects.some((e) => e.includes("BAD・MISS 轉 GOOD"))), "combo lists #75 (BAD・MISS → GOOD)");
  assert.ok(comboRes.allSnaps.some((x) => x.effects.some((e) => e.includes("BAD・MISS 不斷激奏 COMBO"))), "12004 band rows protect BAD too");
  // GOOD以下 missions: only the rows turning GOOD into PERFECT (band-matched) help.
  const judgeGood = E.trialHelper({ master: m, goal: "judge", notesJudgement: 3, battle, chartNotes, lengths, now });
  assert.ok(judgeGood.allSnaps.length > 0 && judgeGood.allSnaps.every((x) => x.effects.some((e) => e.includes("GOOD"))), "GOOD以下 lists GOOD snaps only");
  assert.ok(judgeGood.allSnaps.length < judgeRes.allSnaps.length, "GOOD以下 drops GREAT-only snaps");
  // LUCK: a member giving LUCK pt per LUCKY RUSH is in the deck (it multiplies the gauge members' lotteries).
  assert.ok(luckRes.slots.some((sl) => sl.member && (sl.member.effects || []).some((e) => e.includes("LUCKY RUSH 中選時"))), "luck deck has a LUCKY RUSH pt member");
  // Gekisou missions parse as counts per range.
  const justMissions = E.trialMissions(m, ev8, "just");
  assert.strictEqual(justMissions.length, 15);
  assert.strictEqual(justMissions.find((x) => x.level === 15).count, 350, "JUST EX15: 350 in one range");
  assert.strictEqual(E.trialMissions(m, ev8, "luck").find((x) => x.level === 15).count, 1250);

  console.log("trialHelper (6 goals, fc split, paired slots, estimated charts, trialMissions, auto-fill): ok");
}

// 14. LIFE and GOOD-only snap recommendations with a restricted roster.
{
  const members = [1, 2, 3, 4, 5].map((id) => ({ id, level: 40 }));
  const heals = [52, 57, 60, 72, 78, 82, 27, 29, 35, 36].map((id) => ({ id, rank: 5 }));
  const life = E.trialHelper({
    master: m, goal: "life", count: 1000, ownedOnly: true, members, snaps: [...heals, { id: 75, rank: 3 }],
  });
  assert.ok(life.allSnaps.findIndex((s) => s.id === 75) >= 10, "the LIFE regression must exercise the candidate cutoff");
  assert.ok(life.slots.some((sl) => sl.snap?.id === 75 && sl.bandMatched), "use #75 even when ten heals rank higher");
  assert.strictEqual(life.snapSummary.tolerable, 16, "six converted MISSes plus ten absorbed by healing");

  const snaps = [54, 63, 66, 86, 31].map((id) => ({ id, rank: 5 }));
  const judge = { master: m, goal: "judge", notesJudgement: 3, ownedOnly: true, snaps };
  const noMatch = E.trialHelper({ ...judge, members });
  assert.strictEqual(noMatch.allSnaps.length, 5, "keep incompatible snaps visible in the full card list");
  assert.strictEqual(noMatch.coreSnapCount, 0, "omit snaps with no owned band match from the deck");
  assert.ok(noMatch.slots.every((sl) => sl.member && !sl.snap), "leave the five snap slots free");

  const band2 = [...m.memberCards.values()].find((c) => m.characters.get(c._characterID)?._bandID === 2);
  const oneMatch = E.trialHelper({ ...judge, members: [...members.slice(0, 4), { id: band2._id, level: 40 }] });
  assert.strictEqual(oneMatch.coreSnapCount, 1, "two compatible snaps competing for one member can fill only one slot");
  assert.strictEqual(oneMatch.topSnaps[0].id, 54, "use the stronger conversion");
  assert.strictEqual(oneMatch.snapSummary.windows.length, 1);
  console.log("trial snap recommendations with a restricted roster: ok");
}

// 14b. JUST＋COMBO＋LUCK (goal "mixed"): charts with one range of each, one deck for the three, valued by the levels cleared.
{
  const chartNotes = E.chartNotesFromMusicData(md);
  const lengths = E.chartLengthsFromMusicData(md);
  const battle = E.battleFromMusicData(md);
  const now = new Date("2026-12-09T15:00:00");
  const goals = ["just", "combo", "luck"];
  const levels = E.trialLevels(m, 8);
  assert.strictEqual(levels.eventId, 8);
  assert.deepStrictEqual(goals.map((g) => levels[g].length), [15, 15, 15]);
  assert.deepStrictEqual(goals.map((g) => levels[g][14].count), [350, 650, 1250]);
  assert.strictEqual(E.trialLevels(m, 1).eventId, 8, "an event without Gekisou missions takes the latest that has them");
  // The levels cleared (counts rounded as shown), plus the way to the next; targets met come first.
  assert.strictEqual(E.trialMixValue({ just: 65, combo: 140, luck: 200 }, levels, {}), 24);
  assert.ok(Math.abs(E.trialMixValue({ just: 80, combo: 0, luck: 0 }, levels, {}) - 8.5) < 1e-9);
  assert.strictEqual(E.trialMixValue({ just: 64.6, combo: 0, luck: 0 }, levels, {}) >= 8, true, "64.6 shows as 65: Lv8");
  const t8 = { just: 65, combo: 140, luck: 200 };
  assert.ok(E.trialMixValue(t8, levels, t8) > E.trialMixValue({ just: 350, combo: 650, luck: 199 }, levels, t8), "all three targets before more levels");

  const base = { master: m, goal: "mixed", ownedOnly: true, members: roster.members, snaps: roster.snaps, battle, chartNotes, lengths, justRate: 0.05, eventId: 8, now };
  const res = E.trialHelper(base);
  assert.strictEqual(res.goal, "mixed");
  assert.ok(res.charts.filter((c) => c.estimate).length > 20, "mixed charts listed with estimates");
  for (const c of res.charts) {
    const ms = (battle.byScore.get(c.scoreId) || {}).missions;
    if (ms) assert.deepStrictEqual([1, 2, 3].map((t) => ms.includes(t)), [true, true, true], `${c.scoreId} plays a COMBO, a LUCK and a JUST range`);
  }
  assert.strictEqual(res.slots.length, 5);
  assert.ok(res.coreMemberCount >= 3, "members from more than one goal");
  const sid = res.deckChart.scoreId;
  const ownM = new Map(roster.members.map((x) => [x.id, x]));
  const ownS = new Map(roster.snaps.map((x) => [x.id, x]));
  const members = res.slots.map((sl) => ({ ...ownM.get(sl.member.id) }));
  const snaps = res.slots.map((sl) => (sl.snap ? { ...ownS.get(sl.snap.id) } : null));
  const valueOf = (mem, sn, targets) => {
    const counts = {};
    for (const g of goals) counts[g] = E.trialEstimate(m, g, battle, sid, mem, sn, 0.05).max;
    return { counts, value: E.trialMixValue(counts, levels, targets || {}) };
  };
  const v = valueOf(members, snaps);
  for (const g of goals) assert.ok(Math.abs(v.counts[g] - res.deckChart.estimate.byGoal[g].max) < 1e-6, `${g}: trialEstimate = the mixed deck's estimate`);
  assert.ok(Math.abs(v.value - res.deckChart.estimate.value) < 1e-9);
  // No owned snap in place of one of the deck's (or none) does better: once a goal is past its last level, the swaps
  // take snaps of another goal.
  for (let i = 0; i < 5; i++) {
    for (const s of [null, ...roster.snaps]) {
      if (s && snaps.some((x) => x && x.id === s.id)) continue;
      const sn = snaps.slice();
      sn[i] = s && { ...s };
      assert.ok(valueOf(members, sn).value <= v.value + 1e-9, `snap ${s ? s.id : "none"} in slot ${i} does not beat the mixed deck`);
    }
  }
  // Each goal's own deck on the same chart clears fewer levels of the three.
  for (const g of goals) {
    const single = E.trialHelper({ ...base, goal: g, scoreId: sid });
    assert.strictEqual(single.deckChart.scoreId, sid);
    const mem = single.slots.map((sl) => ({ ...ownM.get(sl.member.id) }));
    const sn = single.slots.map((sl) => (sl.snap ? { ...ownS.get(sl.snap.id) } : null));
    const sv = valueOf(mem, sn);
    console.log(`  ${g} deck on ${sid}: ${goals.map((h) => Math.round(sv.counts[h])).join("/")} (${sv.value.toFixed(2)}); mixed ${goals.map((h) => Math.round(v.counts[h])).join("/")} (${v.value.toFixed(2)})`);
    assert.ok(sv.value < v.value, `the mixed deck beats the ${g} deck on its chart`);
  }
  // Targets (levels per goal) resolve to counts, and the deck meets more of them than the deck without them.
  const tgt = E.trialHelper({ ...base, targets: { just: 8, combo: 8, luck: 8 } });
  assert.deepStrictEqual(tgt.targets, t8);
  const plainCounts = {};
  for (const g of goals) plainCounts[g] = res.deckChart.estimate.byGoal[g].max;
  assert.ok(tgt.deckChart.estimate.value >= E.trialMixValue(plainCounts, levels, t8), "targets come first");
  const all = E.trialHelper({ ...base, ownedOnly: false });
  assert.strictEqual(all.coreMemberCount, 5);
  assert.ok(all.deckChart.estimate.value > v.value, "every card clears more levels than the preset roster");
  console.log("trialHelper JUST＋COMBO＋LUCK (levels, targets, local optimum, beats each goal's deck): ok");
}

// 15. Trial estimates vs the replay: the deck the helper builds for the preset roster, on its chart, per range.
(async () => {
  const loadReplay = require("./replay.js");
  const S = require("../simulate.js");
  const session = await loadReplay();
  if (!session) {
    console.log("trial estimates vs replay: skipped (no replay data; node test/fetch-replay.js)");
    return;
  }
  const battle = E.battleFromMusicData(md);
  const chartNotes = E.chartNotesFromMusicData(md);
  const lengths = E.chartLengthsFromMusicData(md);
  const field = { just: "justCount", combo: "combo", luck: "luckPoints" };
  const ownS = new Map(roster.snaps.map((x) => [x.id, x]));
  const ownM = new Map(roster.members.map((x) => [x.id, x]));
  for (const [goal, justRate] of [["just", 0.05], ["just", 0.3], ["combo", 0], ["luck", 0]]) {
    const res = E.trialHelper({ master: m, goal, ownedOnly: true, members: roster.members, snaps: roster.snaps, battle, chartNotes, lengths, justRate, now: new Date("2026-12-09T15:00:00") });
    const sid = res.deckChart.scoreId;
    const members = res.slots.map((sl) => ({ ...ownM.get(sl.member.id) }));
    const snaps = res.slots.map((sl) => (sl.snap ? { ...ownS.get(sl.snap.id) } : null));
    const est = E.trialEstimate(m, goal, battle, sid, members, snaps, justRate);
    assert.ok(Math.abs(est.max - res.deckChart.estimate.max) < 1e-6, `${goal}: trialEstimate = the helper's estimate`);
    const mv = members.map((o) => E.memberView(m, o, {}));
    const sv = snaps.map((o) => (o ? E.snapView(m, o) : null));
    const justBoost = E.justTimeline(E.deckJustProfile(m, mv, sv), justRate);
    const b = battle.byScore.get(sid);
    const seeds = goal === "luck" ? S.luckSeeds(b.replaySeeds || [], 32) : [(b.replaySeeds || [0])[0]];
    const tpl = JSON.parse(session.template(sid, 600000, 60));
    const perf = S.performers(m, members, snaps);
    const sim = [0, 0, 0];
    for (const seed of seeds) {
      const req = S.gekisouRequest(session, tpl, sid, { ranks: [3, 3, 3], justRate, justTypes: m.justTypes, seeds: [seed], justBoost });
      JSON.parse(session.run(JSON.stringify({ ...req, performers: perf, skillOrder: [0, 1, 2, 3, 4] }))).ranges.forEach((r, i) => (sim[i] += (r[field[goal]] || 0) / seeds.length));
    }
    const simMax = Math.max(...est.ranges.map((x, i) => (x == null ? 0 : sim[i])));
    const err = est.max / simMax - 1;
    console.log(`  ${goal}${goal === "just" ? ` ${justRate * 100}%` : ""} ${sid}: estimate ${est.max.toFixed(0)}, replay ${simMax.toFixed(0)} (${(err * 100).toFixed(1)}%)`);
    assert.ok(Math.abs(err) < 0.08, `${goal}: estimate within 8% of the replay`);
  }
  // The JUST＋COMBO＋LUCK deck: one run plays its three ranges.
  for (const justRate of [0.05, 0.3]) {
    const res = E.trialHelper({ master: m, goal: "mixed", ownedOnly: true, members: roster.members, snaps: roster.snaps, battle, chartNotes, lengths, justRate, eventId: 8, now: new Date("2026-12-09T15:00:00") });
    const sid = res.deckChart.scoreId;
    const members = res.slots.map((sl) => ({ ...ownM.get(sl.member.id) }));
    const snaps = res.slots.map((sl) => (sl.snap ? { ...ownS.get(sl.snap.id) } : null));
    const mv = members.map((o) => E.memberView(m, o, {}));
    const sv = snaps.map((o) => (o ? E.snapView(m, o) : null));
    const justBoost = E.justTimeline(E.deckJustProfile(m, mv, sv), justRate);
    const b = battle.byScore.get(sid);
    // A seed's LUCK pt here vary by ±50 (about 40%): 32 seeds left the mean ±7% (2026-12-12), 128 about ±3.5%.
    const seeds = S.luckSeeds(b.replaySeeds || [], 128);
    const tpl = JSON.parse(session.template(sid, 600000, 60));
    const perf = S.performers(m, members, snaps);
    const sim = { just: [0, 0, 0], combo: [0, 0, 0], luck: [0, 0, 0] };
    for (const seed of seeds) {
      const req = S.gekisouRequest(session, tpl, sid, { ranks: [3, 3, 3], justRate, justTypes: m.justTypes, seeds: [seed], justBoost });
      JSON.parse(session.run(JSON.stringify({ ...req, performers: perf, skillOrder: [0, 1, 2, 3, 4] }))).ranges.forEach((r, i) => {
        for (const g of Object.keys(sim)) sim[g][i] += (r[field[g]] || 0) / seeds.length;
      });
    }
    for (const g of Object.keys(sim)) {
      const e = res.deckChart.estimate.byGoal[g];
      const i = e.ranges.findIndex((x) => x != null);
      const err = e.max / sim[g][i] - 1;
      console.log(`  mixed ${justRate * 100}% ${sid} ${g} (range ${i + 1}): estimate ${e.max.toFixed(0)}, replay ${sim[g][i].toFixed(0)} (${(err * 100).toFixed(1)}%)`);
      assert.ok(Math.abs(err) < 0.08, `mixed ${g}: estimate within 8% of the replay`);
    }
  }
  console.log("trial estimates vs replay: ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
