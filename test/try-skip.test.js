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

// 10. Auto-skip pipeline on my-roster.json (Event 8 normal & Event 1 challenge)
{
  for (const [ev, mode, expectedRank] of [[ev8, "normal", 4], [ev1, "challenge", 4]]) {
    const recOut = E.search({
      master: m, event: ev, mode, objective: "score",
      members: roster.members, snaps: roster.snaps, player: roster.player,
      perPowerByScore: perPower, skillWeights, maxLevel: 27,
      difficulties: ["easy", "normal", "hard", "expert"], now: new Date("2026-12-09T15:00:00"),
      compareSongs: true, topK: 1,
    });
    const skipOut = E.searchAutoSkip({
      master: m, event: ev, mode, objective: "points", boosts: mode === "challenge" ? 200 : 3,
      members: roster.members, snaps: roster.snaps, player: roster.player, topK: 5,
    }, recOut.songs);
    assert.ok(skipOut.results.length > 0);
    assert.strictEqual(skipOut.recordDeck.rank, expectedRank, `${mode} auto recordDeck rank`);
    assert.strictEqual(skipOut.skipRank, expectedRank);
    assert.strictEqual(skipOut.results[0].rank, expectedRank);
  }
  console.log("auto-skip pipeline (Event 8 normal & Event 1 challenge): ok");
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
  console.log("worker checks all songs and keeps a rare record separate from median rewards: ok");
}

workerAutoSkip().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
