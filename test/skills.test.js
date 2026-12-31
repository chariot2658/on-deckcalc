// Live skills: the search's expected live skill score (music-data.json weights) and the replay simulation (live and
// snap skills, every performance order) against results/IMG_0044–0046 (夢現妄想世界 EXPERT, 378468, 2026-10-02).
// The simulation part needs ../data/replay (node test/fetch-replay.js) and is skipped without it.
// Run: node test/skills.test.js
const fs = require("fs");
const path = require("path");
const loadMusicData = require("./music-data.js");
const assert = require("assert");
const E = require("../engine.js");
const S = require("../simulate.js");
const loadReplay = require("./replay.js");

const root = path.join(__dirname, "..", "..");
const raw = {};
for (const t of E.TABLES) raw[t] = JSON.parse(fs.readFileSync(path.join(root, "moenotes-masterdata", "hk-tw-mo", t + ".json"), "utf8"));
const m = E.buildMaster(raw, "_traditionalChinese");
const md = loadMusicData(root);
const perPower = E.perPowerFromMusicData(md);
const sw = E.skillWeightsFromMusicData(md);
const roster = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "presets", "my-roster.json"), "utf8"));
const event = m.events.get(1);

// Five equal notes, with a bonus on the third and later note of an unbroken run. With two distinct breaks, three
// notes always survive. Exactly three of the ten possible pairs of break positions leave all three consecutive.
{
  const master = E.buildMaster({
    MasterLiveMusicScore: [{ _id: 1, _fullComboCount: 5 }],
    MasterLiveComboScoreBonus: [{ _comboBonusType: 0, _requiredComboCount: 2, _bonusFactor: 0.25 }],
  }, "_traditionalChinese");
  const outcomes = E.playShares(master, 1, { breaks: 2 });
  assert.ok(outcomes.every(([share]) => share === 3 / 5.75 || share === 3.25 / 5.75));
  const once = E.accuracyFactor(master, 1, { breaks: 1 });
  const twice = E.accuracyFactor(master, 1, { breaks: 2 });
  assert.ok(Math.abs(twice - (0.7 * 3 + 0.3 * 3.25) / 5.75) < 0.002);
  // 1.5 breaks already account for more than the 0.5 non-Perfect notes. No additional Greats.
  assert.ok(Math.abs(E.accuracyFactor(master, 1, { perfectRate: 0.9, breaks: 1.5 }) - (once + twice) / 2) < 1e-12);
  // Two non-Perfect notes, one Miss and one Great among the four surviving notes.
  assert.ok(Math.abs(E.accuracyFactor(master, 1, { perfectRate: 0.6, breaks: 1 }) - 0.95 * once) < 1e-12);
  assert.deepStrictEqual(E.playShares(master, 1, { breaks: 6 }), [[0, 1]]);
}

// Every live skill row of the master data has a music-data kind.
for (const e of m.t.MasterLiveSkillEffect) assert.ok(E.skillKindOf(sw.kinds, e), "no kind for live skill effect " + e._id);

// The native chart build must pick the matching JUST bonus, and the same base bonus
// for both skills on a third band's song. Look up the shapes by skill, not by build order.
const justBonus = (sid, skill) => {
  const shape = md.deck.gekisouAptitude.shapes.find((s) => s.source === "support" && s.skills.some((k) => k.id === skill));
  const chart = md.songs.flatMap((s) => s.charts).find((c) => c.scoreId === sid);
  const variant = chart.deck.gekisouAptitude.variants.find((v) => v.shape === shape.id);
  return variant.ranges.reduce((sum, r) => sum + r.rangeScore[0], 0);
};
assert.ok(justBonus(10000203, 106) > justBonus(10000203, 107));
assert.ok(justBonus(10002703, 107) > justBonus(10002703, 106));
assert.strictEqual(justBonus(10005403, 106), justBonus(10005403, 107));

const battle = E.battleFromMusicData(md);
for (const [sid, match, other] of [[10000203, 106, 107], [10002703, 107, 106]]) {
  const chart = battle.byScore.get(sid);
  assert.ok(chart.aptSupport.has(battle.supportShapes.get(match + ":5") + ":0"));
  if (chart.aptLevels) assert.ok(chart.aptLevels.has(battle.supportShapes.get(match + ":1") + ":0"));
  assert.strictEqual(E.gekisouSupportJustStack(m, match, 1, 0, sid).value, 300);
  assert.strictEqual(E.gekisouSupportJustStack(m, other, 1, 0, sid).value, 100);
}

// IMG_0044: [member, snap, snap rank], leader in slot 2; skill levels 1.
const team = [[32, 56, 1], [59, 63, 1], [60, 60, 3], [11, 37, 1], [39, 61, 3]];
const scoreId = 10005403;
const power = 378468;
const views = team.map(([id]) => E.memberView(m, { id, level: 1 }, {}));
const base = Math.floor(power * perPower.get(scoreId));
const est = Math.floor(power * (perPower.get(scoreId) + E.liveSkillRate(m, views, scoreId, sw)));
console.log("no skills", base, "expected with live skills", est);

(async () => {
  const session = await loadReplay();
  if (!session) {
    console.log("skip simulation: run node test/fetch-replay.js");
  } else {
    const members = team.map(([id]) => ({ id, skillLevel: 1 }));
    const snaps = team.map(([, id, rank]) => ({ id, rank }));
    const t0 = Date.now();
    // Condition 4013 follows the song, even with identical performers. Level 1 extends
    // by 3.5 seconds on the target band and 1.75 on other songs.
    for (const [sid, match, other] of [[10000203, 78, 79], [10002703, 79, 78]]) {
      const rate = (id) => E.roughSnapRate(m, [views[0]], [{ supportSkills: [[id, 1]] }], sid, sw);
      assert.ok(rate(other) > 0);
      assert.strictEqual(rate(match), 2 * rate(other));
      const play = S.chartRunner(session, sid, null);
      const score = (id) => {
        const perf = S.performers(m, members, []);
        for (const p of perf) p.supportSkills = [[id, 1]];
        return play(power, perf, [0, 1, 2, 3, 4], 0);
      };
      assert.ok(score(match) > score(other), "song-band extension on " + sid);
    }
    const full = S.orderScores(session, scoreId, power, S.performers(m, members, snaps));
    const ms = Date.now() - t0;
    const noSnap = S.orderScores(session, scoreId, power, S.performers(m, members, snaps.map(() => null)));
    console.log(`simulated (${ms} ms): no skills ${full.base}; live skills mean ${Math.round(noSnap.mean)};`,
      `live + snap skills mean ${Math.round(full.mean)}, orders ${full.scores[0]}–${full.scores[119]}`);
    // The search's expectation is within 0.1% of the simulated live skills alone (music-data weights are linear).
    assert.ok(Math.abs(est / noSnap.mean - 1) < 0.001);
    // Every order checked against the additive scores once.
    const exact = S.ORDERS.map((o) => JSON.parse(session.run(JSON.stringify({
      ...JSON.parse(session.template(scoreId, power, 60)), performers: S.performers(m, members, snaps), skillOrder: o,
    }))).score).sort((a, b) => a - b);
    assert.deepStrictEqual(full.scores, exact);
    assert.strictEqual(Math.round(full.mean), 1767907);
    // IMG_0045: the high score 1767821 lies inside the deck's range; the live shown (1 Miss, 11 Great, 1 Good) scored
    // 1637627, 92.6% of the mean.
    assert.ok(full.scores[0] <= 1767821 && 1767821 <= full.scores[119]);
    console.log("IMG_0045 1637627 / mean =", (1637627 / full.mean).toFixed(4));

    // Combo breaks: the closed form (equal note weights) against a simulated Miss at a few notes, one order.
    const tpl = JSON.parse(session.template(scoreId, power, 60));
    const perf = S.performers(m, members, snaps);
    const judged = tpl.frames.flatMap((f) => f.judgements).filter((j) => j.judgement === 5).map((j) => j.noteId);
    const play = (miss) => JSON.parse(session.run(JSON.stringify({
      ...tpl, performers: perf, skillOrder: [0, 1, 2, 3, 4],
      frames: miss === null ? tpl.frames : tpl.frames.map((f) => ({ ...f, judgements: f.judgements.map((j) => (j.noteId === judged[miss] ? { ...j, judgement: 1 } : j)) })),
    }))).score;
    const g = E.comboBreakFactors(m, judged.length);
    assert.strictEqual(judged.length, m.musicScores.get(scoreId)._fullComboCount);
    const allPerfect = play(null);
    for (const at of [100, 331, 502, 700]) {
      const sim = play(at) / allPerfect;
      console.log(`  Miss at note ${at}: simulated ${sim.toFixed(4)}, closed form ${g[at].toFixed(4)}`);
      assert.ok(Math.abs(sim - g[at]) < 0.015);
    }
    // IMG_0045's play (820 Perfect of 833, one Miss) lies in the range the UI shows for that accuracy.
    const great = 1 - 0.2 * (1 - 820 / 833);
    const lo = full.scores[0] * great * Math.min(...g), hi = full.scores[119] * great;
    console.log(`  98.4% Perfect, 1 break: ${Math.round(lo)}–${Math.round(hi)}, expected`,
      Math.round(full.mean * E.accuracyFactor(m, scoreId, { perfectRate: 820 / 833, breaks: 1 })));
    assert.ok(lo <= 1637627 && 1637627 <= hi);
  }

  // The search with live skills and an accuracy: the song comparison still equals per-song searches.
  const input = {
    master: m, event, mode: "normal", members: roster.members, snaps: roster.snaps, player: roster.player,
    perPowerByScore: perPower, skillWeights: sw, accuracy: { perfectRate: 0.984, breaks: 1 }, maxLevel: 27, boosts: 3, topK: 3, cpValue: 22,
    now: new Date("2026-10-01T12:00:00+08:00"),
  };
  const t1 = Date.now();
  const out = E.search({ ...input, compareSongs: true });
  console.log(`search with live skills (${Date.now() - t1} ms)`);
  for (const d of out.results) {
    console.log(`  ${d.rankName} ${d.points}pt ${m.text(m.musics.get(d.chart.musicId)._titleTextID)} ${d.chart.difficulty} ${d.chart.level}`,
      `power ${d.displayPower}/${d.needDisplayPower} score ${d.estScore} (no skills ${d.baseScore})`);
  }
  // With a combo break the payoff is an expectation over the ranks a deck may reach.
  for (const d of out.results.concat(out.songs)) {
    assert.ok(d.rankDist && Math.abs(d.rankDist.reduce((x, r) => x + r.p, 0) - 1) < 1e-9);
  }
  assert.strictEqual(out.songs[0].score, out.results[0].score);
  for (const d of out.songs.filter((_, i) => i % 10 === 0)) {
    const one = E.search({ ...input, musicIds: [d.chart.musicId], topK: 1 }).results[0];
    assert.strictEqual(d.score, one.score, "song " + d.chart.musicId);
  }
  console.log("ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
