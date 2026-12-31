// BAD / MISS -> GOOD protects combo, for a limited number of judgements from the start of the song.
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const E = require("../engine.js");
const S = require("../simulate.js");
const { read } = require("./scripts.js");
const root = path.join(__dirname, "../..");
const raw = Object.fromEntries(E.TABLES.map((t) => [t, require(path.join(root, "moenotes-masterdata/hk-tw-mo", t + ".json"))]));
const m = E.buildMaster(raw, "_traditionalChinese");
const md = require("./music-data.js")(root);
const perPower = E.perPowerFromMusicData(md);
const sw = E.skillWeightsFromMusicData(md);
const battle = E.battleFromMusicData(md);
const sid = 10005403;
const n = m.musicScores.get(sid)._fullComboCount;
const members = [1, 6, 12, 18, 21, 3].map((id) => ({ id, level: 40, awake: 1, rank: 1 }));
const snaps = [60, 54, 34, 63, 40, 75].map((id) => ({ id, level: id === 75 ? 1 : 70, rank: id === 75 ? 1 : 5 }));
const base = {
  master: m, members, snaps, player: {}, perPowerByScore: perPower, mode: "normal", objective: "score",
  musicIds: [100054], difficulties: ["expert"], compareSongs: true, topK: 3,
};
const acc = (breaks) => ({ breaks, perfectRate: 1 - breaks / n });
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, a + " vs " + b);
const cap = (vs, ss) => {
  const i = ss.findIndex((s) => s?.id === 75);
  if (i < 0) return 0;
  const ch = m.characters.get(m.memberCards.get(vs[i].id)._characterID);
  return [0, 1, 2, 3, 4, 6][ss[i].rank] * (ch._bandID === 1 ? 2 : 1);
};

// Duplicates must not create extra copies of a conversion or a power bonus.
assert.deepEqual(E.makeContext(m, null, 1, [], []), E.makeContext(m, {}, 1, [], []));
for (const input of [base, { ...base, accuracy: acc(3) }]) {
  const unique = [snaps.at(-1), snaps[0]];
  const original = E.search({ ...input, snaps: unique });
  const duplicate = E.search({ ...input, snaps: [...unique, ...unique.map((s) => ({ ...s }))] });
  assert.equal(duplicate.ctx.snapBonus.size, 2);
  assert.deepEqual(duplicate.results, original.results);
}

// One note and fractional counts, plus a short synthetic combo table. In a partial
// recovery the first miss is the one saved, so the combo only breaks on the second.
{
  const fake = { musicScores: new Map([[1, { _fullComboCount: 1 }], [2, { _fullComboCount: 8 }]]),
    comboBonus: [[2, 0.5], [5, 1]], breakFactors: new Map() };
  near(E.accuracyFactor(fake, 1, { breaks: 1 }), 0);
  near(E.accuracyFactor(fake, 1, { breaks: 1 }, 1), 0.5);
  near(E.accuracyFactor(fake, 1, { breaks: 0.5 }, 1), 0.75);
  near(E.accuracyFactor(fake, 2, { breaks: 8 }, 2), 1 / 12.5);
  let total = 0;
  const value = (combo) => combo >= 5 ? 2 : combo >= 2 ? 1.5 : 1;
  for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) {
    let score = 0;
    for (let i = 0, combo = 0; i < 8; i++) {
      if (i === b) { combo = 0; continue; }
      score += value(combo++) * (i === a ? 0.5 : 1);
    }
    total += score / 12.5;
  }
  near(E.accuracyFactor(fake, 2, { breaks: 2 }, 1), total / 28, 0.004);
  near(E.accuracyFactor(m, sid, { perfectRate: 1 - 13 / n, breaks: 2 }, 2), 1 - (11 * 0.2 + 2 * 0.5) / n);
  near(E.accuracyFactor(m, sid, acc(1.5), 2), 1 - 0.75 / n);
}

// Independent enumeration of all six choose five member sets, five leaders and
// 6P5 snap assignments. With skills off, only the power and the break cap matter.
{
  const mv = members.map((v) => E.memberView(m, v, {}));
  const sv = snaps.map((s) => E.snapView(m, s));
  const ctx = E.makeContext(m, {}, null, mv, sv, "normal");
  const music = E.musicView(m, 100054);
  const bestPower = [0, 0, 0];
  let checked = 0;
  for (const omitted of mv) {
    const vs = mv.filter((v) => v !== omitted);
    for (let leader = 0; leader < 5; leader++) {
      const order = vs.slice();
      [order[2], order[leader]] = [order[leader], order[2]];
      const perm = [];
      function visit() {
        if (perm.length < 5) {
          for (const snap of sv) if (!perm.includes(snap)) {
            perm.push(snap);
            visit();
            perm.pop();
          }
          return;
        }
        const h = cap(order, perm);
        bestPower[h] = Math.max(bestPower[h], E.deckPower(m, order, perm, music, ctx));
        checked++;
      }
      visit();
    }
  }
  assert.equal(checked, 21600);
  for (const breaks of [0, 0.5, 1, 1.5, 2, 3]) {
    const accuracy = acc(breaks);
    const scores = bestPower.map((p, h) => p * perPower.get(sid) * E.accuracyFactor(m, sid, accuracy, h));
    const answer = E.search({ ...base, accuracy });
    const d = answer.results[0];
    near(d.score, Math.max(...scores), 1e-5);
    assert.equal(cap(d.members, d.snaps), scores.indexOf(Math.max(...scores)));
    assert.equal(d.breakLimit || 0, cap(d.members, d.snaps));
    assert.equal(d.estScore, d.baseScore + (d.breakScore || 0));
    assert.equal(answer.songs[0].score, d.score);
    if (Number.isInteger(breaks) && breaks <= 2) assert.equal(d.breakLimit || 0, breaks);
  }
  console.log(checked, "formations at 6 break counts, unprotected / different band / same band OK");
}

// Mixed COMBO / JUST. Leader swaps and alternate difficulties must preserve the cap.
const multi = { players: 5, pickSong: false, justRate: 0.5, auto: true };
const songs = [100001, 100017];
{
  const pool = [26, 66, 89, 75, 61, 54].map((id) => ({ id, level: id === 75 ? 40 : 50, rank: 1 }));
  const accuracy = { perfectRate: 0.98, breaks: 2 };
  const shared = {
    ...base, snaps: pool, skillWeights: sw, battle, accuracy, multi, event: m.events.get(1), boosts: 3,
    musicIds: songs, difficulties: ["hard", "expert"], chartCandidateMargin: 1, songTopK: 4, compareSnapAlternative: true,
  };
  for (const objective of ["score", "points"]) for (const pickSong of [true, false]) {
    const out = E.search({ ...shared, objective, multi: { ...multi, pickSong } });
    assert.equal(out.stats.protectionBranches, 3);
    assert.equal(out.results.length, 3);
    assert.equal(new Set(out.results.map((d) => d.members.map((v) => v.id).sort().join(","))).size, 3);
    assert.equal(out.songs.length, 2);
    const check = (d, team = d) => {
      assert.deepEqual(d.members, team.members);
      assert.deepEqual(d.snaps, team.snaps);
      assert.equal(d.breakLimit || 0, cap(d.members, d.snaps));
      assert.ok(d.members.every((v) => out.ctx.memberBonus.has(v)));
      assert.ok(d.snaps.every((s) => !s || out.ctx.snapBonus.has(s)));
      assert.equal(d.power, E.deckPower(m, d.members, d.snaps, d.music || null, out.ctx));
      if (d.chart) near(d.accuracy, E.accuracyFactor(m, d.chart.scoreId, accuracy, d.breakLimit) * (d.greatScale || 1));
      if (d.breakLimit) assert.ok(d.breakScore > 0);
    };
    for (const deck of out.results) check(deck);
    const choices = (d, team = d) => {
      check(d, team);
      assert.equal(d.chartCandidates.length, 2);
      for (const alt of d.chartCandidates) check(alt, team);
    };
    if (pickSong) {
      assert.equal(out.songCandidates.length, 8);
      for (const d of out.songCandidates) choices(d);
    } else {
      assert.equal(out.results.length, out.perSong.length);
      assert.deepEqual(out.songs, out.perSong[0]);
      for (const [i, group] of out.perSong.entries()) {
        assert.deepEqual(group.map((d) => d.chart.musicId).sort(), songs);
        for (const d of group) choices(d, out.results[i]);
      }
      if (out.snapAlternative) for (const d of out.snapAlternative.perSong) choices(d, out.snapAlternative.deck);
    }
  }
  // Remove the last member from band 1. No candidate can activate the higher cap.
  const mixed = members.map((v) => v.id === 3 ? { ...v, id: 22 } : v);
  const excluded = E.search({ ...shared, members: mixed, excludeMemberIds: ["1"] });
  assert.equal(excluded.stats.protectionBranches, 2);
  assert.equal(excluded.results[0].breakLimit, 1);
  assert.equal(E.search({ ...shared, members: mixed.slice(0, 4) }).error, "not-enough-characters");
  console.log("mixed room / individual charts, alternate difficulties, exclusions and shared power context OK");
}

// The protected chart and a chart without protection can require different rank
// distributions even though every raw performance order score is the same.
{
  const input = { ...base, objective: "points", event: m.events.get(1), boosts: 3, accuracy: acc(1) };
  const chart = { scoreId: sid, thresholds: [[2, 0], [3, 999000]] };
  const before = E.rewardModel(input, chart)([1e6], 0, 0);
  const after = E.rewardModel(input, chart, 1)([1e6], 0, 0);
  assert.ok(before.points < after.points);
  assert.deepEqual(after.rankDist, [[3, 1]]);
}

async function verifyReplay() {
  const replay = await require("./replay.js")();
  assert.ok(replay, "run node test/fetch-replay.js");
  const tpl = JSON.parse(replay.template(sid, 1e6, 60));
  const play = (frames, performers) => JSON.parse(replay.run(JSON.stringify({ ...tpl, frames, performers, skillOrder: [0, 1, 2, 3, 4] })));
  const change = (count, judgment) => {
    let index = 0;
    const step = Math.floor(n / (count + 1));
    return tpl.frames.map((f) => ({ ...f, judgements: f.judgements.map((j) =>
      j.judgement === 5 && ++index % step === 0 && index <= count * step ? { ...j, judgement: judgment } : j) }));
  };
  const perf = (paired, rank) => S.performers(m, members.slice(0, 5), members.slice(0, 5)
    .map((v) => v.id === paired ? { id: 75, rank } : null)).map((p) => ({ ...p, liveSkill: null }));
  const ordinary = perf(null, 1);
  const ap = play(tpl.frames, ordinary).score;
  for (const bad of [1, 2]) {
    const frames = change(13, bad);
    for (const [i, limit] of [1, 2, 3, 4, 6].entries()) {
      for (const paired of [1, 6]) {
        const actual = play(frames, perf(paired, i + 1));
        assert.equal(actual.convertedJudgements, limit * (paired === 1 ? 2 : 1));
      }
    }
    for (const count of [1, 2, 6, 12]) {
      const result = play(change(count, bad), perf(1, 5));
      assert.equal(result.score, play(change(count, 3), ordinary).score, "a saved break is a Good, not a Perfect");
      near(result.score / ap, E.accuracyFactor(m, sid, acc(count), 12), 0.002);
    }
  }
  // A given note can only be converted once. At 42s the second performer
  // (band 2, snap 54) converts a raw Good to Perfect. It must not also
  // upgrade a Good rescued by the first performer's snap 75.
  const both = S.performers(m, members.slice(0, 5),
    [{ id: 75, rank: 5 }, { id: 54, rank: 5 }, null, null, null]).map((p) => ({ ...p, liveSkill: null }));
  const atWindow = (judgement) => tpl.frames.map((f) => f.timeMs !== 42000 ? f : {
    ...f, judgements: f.judgements.map((j) => j.judgement === 5 ? { ...j, judgement } : j),
  });
  const good = play(atWindow(3), ordinary).score;
  assert.ok(good < ap);
  assert.equal(play(atWindow(3), both).score, ap);
  for (const bad of [1, 2]) {
    const rescued = play(atWindow(bad), both);
    assert.equal(rescued.score, good);
    assert.equal(rescued.convertedJudgements, 1);
  }
  console.log("all five ranks, both bands, Bad/Miss -> Good and no second conversion vs explicit judgements OK");
  const input = { ...base, master: undefined, perPowerByScore: undefined, snaps: [{ id: 75, rank: 1, level: 40 }],
    members: members.slice(0, 5), objective: "points", boosts: 3, accuracy: acc(2), searchMode: "fast" };
  const init = { type: "init", lang: "_traditionalChinese", raw, perPower: [...perPower], replay: {}, battle, skillWeights: { ...sw, byScore: [...sw.byScore] } };
  let result;
  const worker = vm.createContext({
    console, Engine: E, Simulate: { ...S, loadReplay: async () => replay }, importScripts() {},
    self: { postMessage(message) { if (message.type !== "progress") result = message; } },
  });
  vm.runInContext(read("worker.js"), worker);
  worker.self.onmessage({ data: init });
  await worker.search({ id: 1, input, eventId: 1, now: Date.now() });
  assert.ok(result.replayedRewards, result.message || result.rewardError);
  const deck = result.results[0];
  assert.ok(deck.breakLimit && deck.breakScore > 0);
  const pay = E.rewardModel({ ...input, master: m, event: m.events.get(1) }, deck.chart, deck.breakLimit);
  near(pay(deck.sim.scores, deck.pointBonus, deck.itemBonus, deck.greatScale).points, deck.expectedPoints);
  const msg = { id: 2, input: { ...input, musicIds: songs, multi }, eventId: 1, now: Date.UTC(2026, 11, 14) };
  await worker.savedDecks(msg);
  assert.ok(result.simulated, result.message || result.snapError);
  assert.equal(result.songs.length, 2);
  for (const row of result.songs) for (const d of [row.best, row.saved]) {
    assert.equal(d.breakLimit || 0, cap(d.members, d.snaps));
    const expected = E.rewardModel({ ...msg.input, master: m, event: m.events.get(1) }, d.chart, d.breakLimit);
    const p = expected(d.simPay.samples, d.pointBonus, d.itemBonus, d.greatScale);
    near(p.points, d.simPay.points);
    near(p.items, d.simPay.items);
    near(p.cp, d.simPay.cp);
  }
  await worker.savedDecks({ ...msg, id: 3 });
  assert.ok(result.stats.cached);
  await worker.savedDecks({ ...msg, id: 4, input: { ...msg.input, accuracy: acc(0) } });
  assert.ok(!result.stats.cached && result.simulated, result.message || result.snapError);
  for (const row of result.songs) assert.equal(row.saved.breakLimit, undefined);
  console.log("worker payoff, saved teams and invalidation after a break count change OK");
}
verifyReplay().catch((err) => { console.error(err); process.exitCode = 1; });
