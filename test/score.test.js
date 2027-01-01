// Score objective with snap skills: the search's best deck against ournotes-deck's proven best (its `recommend` with
// metric score: whole-live simulation with snap skills, mean over the 120 performance orders) for presets/my-roster.json,
// on the three challenge songs of event 1 (event parameter bonus) and seven free lives; and the snap skill rates the
// replay measures (five copies in one run = the mean over positions; one rate per pairing key).
// Needs ../data/replay (node test/fetch-replay.js); skipped without it.
// Run: node test/score.test.js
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
const now = new Date("2026-10-06T12:00:00+08:00");

// ournotes-deck v0.0.3 (31d7448), recommend {execution: live theoreticalBest, scenario: challenge row / free, metric:
// score, strategy: branchAndBound} on deck data 0947498b with this roster: Complete, proven. The best deck as
// [leader, [member, snap] pairs], its power and expected score x 120.
// Also verified 2026-12-14 against StarMoe ournotes-deck search-697a47b99406 (a6be0f5c).
// The last four cases are from this second solver. It proved optimality on the TW replay data
// using the same roster, free Live / manual event 1, expert, no Great, mean over orders.
const REF = [
  { mode: "challenge", musicId: 100109, scoreId: 10010903, leader: 58, pairs: [[32, 37], [39, 56], [58, 63], [59, 61], [60, 53]], power: 597530, sum: 358858224 },
  { mode: "challenge", musicId: 100056, scoreId: 10005603, leader: 58, pairs: [[32, 37], [39, 56], [58, 63], [59, 61], [60, 53]], power: 597530, sum: 366742512 },
  { mode: "challenge", musicId: 100063, scoreId: 10006303, leader: 58, pairs: [[32, 37], [39, 56], [58, 63], [59, 61], [60, 53]], power: 597530, sum: 353197224 },
  { mode: "normal", musicId: 100109, scoreId: 10010903, leader: 58, pairs: [[32, 51], [39, 56], [58, 53], [59, 61], [60, 60]], power: 479945, sum: 288321384 },
  { mode: "normal", musicId: 100054, scoreId: 10005403, leader: 58, pairs: [[32, 51], [39, 56], [58, 53], [59, 61], [60, 60]], power: 472565, sum: 280145040 },
  { mode: "normal", musicId: 100094, scoreId: 10009403, leader: 58, pairs: [[32, 51], [39, 56], [58, 53], [59, 61], [60, 60]], power: 479945, sum: 279067608 },
  { mode: "normal", musicId: 100001, scoreId: 10000103, leader: 58, pairs: [[32, 51], [39, 56], [58, 53], [59, 61], [60, 60]], power: 470734, sum: 283531872 },
  { mode: "normal", musicId: 100017, scoreId: 10001703, leader: 58, pairs: [[32, 51], [39, 56], [58, 53], [59, 61], [60, 60]], power: 478114, sum: 278271144 },
  { mode: "normal", musicId: 100087, scoreId: 10008703, leader: 58, pairs: [[32, 51], [39, 56], [58, 53], [59, 61], [60, 60]], power: 470734, sum: 270085344 },
  { mode: "normal", musicId: 100096, scoreId: 10009603, leader: 58, pairs: [[32, 51], [39, 56], [58, 53], [59, 61], [60, 60]], power: 483717, sum: 291107928 },
];

(async () => {
  const session = await loadReplay();
  if (!session) {
    console.log("skip: run node test/fetch-replay.js");
    return;
  }
  const rates = new Map(); // scoreId -> Map key -> rate
  const challengeRate = await S.challengeSamples(md.replay.sha256);
  if (challengeRate) {
    const data = require("../music-data/challenge-samples.json");
    const sid = Number(Object.keys(data.rows)[0]);
    const { pairs } = E.scoreScope({
      master: m, members: roster.members, snaps: roster.snaps, player: roster.player,
      mode: "challenge", objective: "points", perPowerByScore: perPower, now,
    });
    const fresh = S.snapSkillRates(session, m, sid, pairs, null);
    assert.ok(fresh.size);
    for (const [key, rate] of fresh) assert.strictEqual(challengeRate(sid, key), rate, key);
  }
  for (const ref of REF) {
    const input = {
      master: m, event: ref.mode === "challenge" ? m.events.get(1) : null, mode: ref.mode, objective: "score",
      members: roster.members, snaps: roster.snaps, player: roster.player, perPowerByScore: perPower, skillWeights: sw,
      maxLevel: 40, difficulties: ["expert"], musicIds: [ref.musicId], topK: 3, now,
    };
    const scope = E.scoreScope(input);
    assert.deepStrictEqual(scope.scoreIds, [ref.scoreId]);
    if (!rates.has(ref.scoreId)) rates.set(ref.scoreId, new Map());
    const have = rates.get(ref.scoreId);
    const t0 = Date.now();
    const todo = scope.pairs.filter((p) => p.keys.some((k) => !have.has(k)));
    for (const [k, v] of S.snapSkillRates(session, m, ref.scoreId, todo, null)) have.set(k, v);
    const t1 = Date.now();
    const out = E.search({ ...input, snapSkill: { byScore: new Map([[ref.scoreId, have]]) } });
    const d = out.results[0];
    const pairs = d.members.map((v, i) => [v.id, d.snaps[i] ? d.snaps[i].id : null]).sort((a, b) => a[0] - b[0]);
    assert.strictEqual(d.members[2].id, ref.leader, `${ref.mode} ${ref.scoreId} leader`);
    assert.deepStrictEqual(pairs, ref.pairs, `${ref.mode} ${ref.scoreId} pairs`);
    assert.strictEqual(d.power, ref.power);
    const sim = S.orderScores(session, ref.scoreId, d.power, S.performers(m, d.members.map((v) => ({ id: v.id, skillLevel: v.liveSkillLevel })), d.snaps.map((s) => (s ? { id: s.id, rank: s.rank } : null))));
    assert.ok(Math.abs(sim.mean * 120 - ref.sum) < 1e-3, `${ref.mode} ${ref.scoreId} simulated ${sim.mean * 120} vs ${ref.sum}`);
    // The search's estimate: music-data's live skill weights and the measured snap rates, linear in power.
    assert.ok(Math.abs(d.estScore / sim.mean - 1) < 5e-4, `estimate ${d.estScore} vs simulated ${sim.mean}`);
    console.log(`${ref.mode} ${ref.scoreId}: ${d.estScore} (simulated ${Math.round(sim.mean)} = ournotes-deck), snap skills +${d.snapScore};` +
      ` ${todo.length} pairings measured in ${t1 - t0} ms, search ${Date.now() - t1} ms`);
  }

  // Points in a challenge live take the measured rates in place of roughSnapRate (the worker measures them there): the
  // estimate then matches the simulation as in the score objective, so the rank shown is the rank simulated. The rough
  // estimate ran 1.37× the replay on 怪物 EXPERT (2026-11-07) and showed an S deck as SS.
  {
    const ch = REF.filter((r) => r.mode === "challenge");
    const input = {
      master: m, event: m.events.get(1), mode: "challenge", objective: "points", boosts: 1600,
      members: roster.members, snaps: roster.snaps, player: roster.player, perPowerByScore: perPower, skillWeights: sw,
      maxLevel: 40, difficulties: ["expert"], musicIds: ch.map((r) => r.musicId), topK: 3, compareSongs: true, now,
    };
    const out = E.search({ ...input, snapSkill: { byScore: new Map(ch.map((r) => [r.scoreId, rates.get(r.scoreId)])) } });
    assert.ok(out.results.length && out.songs.length === ch.length);
    for (const d of out.results.concat(out.songs)) {
      assert.strictEqual(d.snapRough, false);
      const sim = S.orderScores(session, d.chart.scoreId, d.power, S.performers(m, d.members.map((v) => ({ id: v.id, skillLevel: v.liveSkillLevel })), d.snaps.map((s) => (s ? { id: s.id, rank: s.rank } : null))));
      assert.ok(Math.abs(d.estScore / sim.mean - 1) < 5e-4, `points ${d.chart.scoreId}: estimate ${d.estScore} vs simulated ${sim.mean}`);
      assert.strictEqual(d.rank, E.scoreRankOf(E.rankThresholds(m, d.chart.musicId), sim.mean), `points ${d.chart.scoreId}: rank`);
    }
    const rough = E.search(input).results[0];
    assert.ok(rough.snapRough);
    console.log(`challenge points with measured snap skills: estimate = simulation within 0.05% on ${out.results.length + out.songs.length} decks` +
      ` (#1 ${out.results[0].points} pt ${out.results[0].rankName}; rough estimate's #1 ${rough.points} pt ${rough.rankName})`);
  }

  // Five copies in one run = the mean of the pairing alone at each position; pairings of one key score alike.
  const sid = 10010903;
  const P = 1e6;
  const tpl = JSON.parse(session.template(sid, P, 60));
  const run = (ps, order) => JSON.parse(session.run(JSON.stringify({ ...tpl, performers: ps, skillOrder: order || [0, 1, 2, 3, 4] }))).score;
  const views = roster.members.map((o) => [o, E.memberView(m, o, roster.player)]);
  const snaps = roster.snaps.map((o) => [o, E.snapView(m, o)]);
  const byKey = new Map();
  for (const [mo, v] of views) for (const [so, s] of snaps) {
    const k = E.snapSkillKey(m, v, s);
    if (k) byKey.set(k, (byKey.get(k) || []).concat([{ key: k, member: mo, snap: so }]));
  }
  const measured = rates.get(sid);
  let checked = 0;
  for (const list of [...byKey.values()].filter((l) => l.length > 1).slice(0, 6)) {
    const other = list[list.length - 1];
    const r = S.snapSkillRates(session, m, sid, [other], null).get(other.key);
    assert.ok(Math.abs(r - measured.get(other.key)) < 1e-9, `key ${other.key}: ${r} vs ${measured.get(other.key)}`);
    const p = S.performers(m, [other.member], [other.snap])[0];
    const bare = (q) => ({ ...q, liveSkill: null, supportSkills: [] });
    let sum = 0;
    for (let k = 0; k < 5; k++) {
      const alone = (q) => [0, 1, 2, 3, 4].map((j) => (j === k ? q : bare(q)));
      sum += run(alone(p)) - run(alone({ ...p, supportSkills: [] }));
    }
    assert.ok(Math.abs(sum / 5 / P - r) < 1e-9, `positions ${sum / 5 / P} vs five copies ${r}`);
    checked++;
  }
  assert.ok(checked >= 3);
  console.log(`${checked} pairing keys: same rate for another pairing of the key, five copies = mean over positions`);

  // The points search's rough estimate of snap 76's score-up ramp (Engine.roughSnapRate), beside a member of the band
  // its condition names (twice the steps) and another, on the top chart of every 6th song with 5 notes per second or
  // more: 0.79–1.07 of the replay (2026-10-29), so within 25%.
  {
    const cards = [...m.memberCards.values()].filter((c) => c._rarity === 4);
    const viewOf = (c) => E.memberView(m, { id: c._id, level: 1, skillLevel: 5 }, {});
    const s76 = E.snapView(m, { id: 76, level: 1, rank: 5 });
    const both = [cards.find((c) => viewOf(c).bandId === 2), cards.find((c) => viewOf(c).bandId !== 2)];
    const ratios = [];
    for (const song of md.songs.filter((s, i) => i % 6 === 0)) {
      const c = song.charts[song.charts.length - 1];
      if (!(sw.noteRate.get(c.scoreId) >= 5) || !sw.byScore.has(c.scoreId)) continue;
      for (const card of both) {
        const v = viewOf(card);
        const r = S.snapSkillRates(session, m, c.scoreId, [{ key: "k", member: { id: card._id, skillLevel: 5 }, snap: { id: 76, rank: 5 } }], null).get("k");
        ratios.push(E.roughSnapRate(m, [v], [s76], c.scoreId, sw) / r);
      }
    }
    assert.ok(ratios.length >= 10 && ratios.every((x) => Math.abs(x - 1) < 0.25), ratios.map((x) => x.toFixed(3)).join(" "));
    console.log(`snap 76's score-up ramp: rough estimate / replay ${Math.min(...ratios).toFixed(3)}–${Math.max(...ratios).toFixed(3)} on ${ratios.length / 2} charts`);
  }

  // The all-max roster misses identical effects reached at different skill levels.
  // Compare every key independently, with both matching and non-matching band conditions.
  {
    const members = [[1, 4], [27, 1], [28, 5], [53, 4], [26, 5], [51, 4], [31, 5], [72, 5], [87, 5]]
      .map(([id, skillLevel]) => ({ id, level: 1, skillLevel }));
    const snaps = [1, 6, 61, 76, 89, 92].map((id) => ({ id, level: 1, rank: 5 }));
    const { pairs } = E.scoreScope({ master: m, members, snaps, perPowerByScore: perPower,
      musicIds: [100017], difficulties: ["expert"], now });
    const separate = new Map();
    const group = (i, j) => {
      const key = E.snapSkillKey(m, E.memberView(m, members[i], {}), E.snapView(m, snaps[j]));
      assert.ok(key);
      separate.set(key, { key, member: members[i], snap: snaps[j] });
      const pair = pairs.find((p) => p.keys.includes(key));
      assert.ok(pair);
      return pair;
    };
    members.forEach((_, i) => snaps.forEach((_, j) => group(i, j)));
    assert.equal(pairs.reduce((n, p) => n + p.keys.length, 0), separate.size);
    for (const i of [0, 2, 4]) assert.strictEqual(group(i, 0), group(i + 1, 2));
    assert.notStrictEqual(group(2, 0), group(6, 0), "different member condition");
    assert.notStrictEqual(group(7, 2), group(8, 2), "retain per-card keys");
    const sid = 10001703;
    const b = E.battleFromMusicData(md).byScore.get(sid);
    const room = S.gekisouPlay({ ranks: [1, 2, 3, 4, 5], justRate: 0.5 }, b.percents, m.justTypes, [b.seeds[0].seed]);
    for (const g of [null, room]) {
      const expected = S.snapSkillRates(session, m, sid, [...separate.values()], g);
      assert.deepStrictEqual(S.snapSkillRates(session, m, sid, pairs, g), expected);
    }
  }

  // Pairing classes (snapSkillClass), every card owned: each key measured alone scores as its class's one measurement,
  // solo and with Gekisou.
  {
    const allMembers = m.t.MasterMemberCard.map((c) => {
      const L = E.memberLimits(m, c);
      return { id: c._id, level: L.limit(L.maxAwake), awake: L.maxAwake, rank: 1, skillLevel: m.liveSkillMaxLevel.get(c._liveSkillID) || 1, gekisouSkillLevel: 5 };
    });
    const allSnaps = m.t.MasterSupportCard.map((s) => ({ id: s._id, level: E.snapLimit(m, s, 5), rank: 5 }));
    const input = {
      master: m, mode: "normal", objective: "score", members: allMembers, snaps: allSnaps, player: roster.player, perPowerByScore: perPower,
      skillWeights: sw, maxLevel: 40, difficulties: ["expert"], musicIds: [100109], now,
    };
    const scope = E.scoreScope(input);
    const perKey = new Map();
    for (const o of allMembers) {
      const v = E.memberView(m, o, roster.player);
      for (const so of allSnaps) {
        const k = E.snapSkillKey(m, v, E.snapView(m, so));
        if (k && !perKey.has(k)) perKey.set(k, { key: k, memberKey: k.slice(0, k.indexOf("|")), member: o, snap: so });
      }
    }
    assert.strictEqual(scope.pairs.reduce((a, p) => a + p.keys.length, 0), perKey.size);
    const battle = E.battleFromMusicData(md);
    const gk = { ranks: [3, 3, 3], justRate: 0.1, justTypes: m.justTypes, seeds: [battle.byScore.get(sid).seeds[0].seed] };
    for (const g of [null, gk]) {
      const byClass = S.snapSkillRates(session, m, sid, scope.pairs, g);
      for (const [k, r] of S.snapSkillRates(session, m, sid, [...perKey.values()], g)) assert.strictEqual(byClass.get(k), r, `class of ${k}`);
    }
    console.log(`every card: ${perKey.size} pairing keys in ${scope.pairs.length} classes, each key alone = its class (solo and Gekisou)`);
  }
  console.log("ok");
})();
