// Verify the Great model against explicit note judgements, without changing the production replay cache.
const assert = require("node:assert/strict");
const path = require("node:path");
const E = require("../engine.js");
const S = require("../simulate.js");
const { greatChance, convertedFraction, extraGreats, tailGreats, rampSteps } = require("../core/accuracy.js")();
const root = path.join(__dirname, "../..");
const raw = Object.fromEntries(E.TABLES.map((t) => [t, require(path.join(root, "moenotes-masterdata/hk-tw-mo", t + ".json"))]));
const m = E.buildMaster(raw, "_traditionalChinese");
const md = require("./music-data.js")(root);
const sw = E.skillWeightsFromMusicData(md);
const members = [32, 59, 60, 11, 39].map((id) => ({ id, level: 1, skillLevel: 1 }));
const team = (rank) => [26, 31, 37, 42, 49].map((id) => ({ id, rank, level: 1 }));
const base = { master: m, mode: "normal", objective: "score", members, topK: 1,
  perPowerByScore: E.perPowerFromMusicData(md), skillWeights: sw,
  difficulties: ["expert"], now: new Date("2026-12-13T00:00:00+08:00") };

assert.equal(greatChance(5, { perfectRate: 0.8, breaks: 1 }), 0);
assert.equal(greatChance(10, { perfectRate: 0.5, breaks: 10 }), 0);
assert.equal(convertedFraction([1, 2], 0.5, 1), 1.25 / 1.5);
assert.equal(convertedFraction([0, 0], 1, 5), 0);
assert.equal(convertedFraction([2, 8], 1, 3), 0.5);
// Score the current judgement before advancing the ramp. Exhaust every
// Great pattern, including a charge spent exactly at a step boundary.
for (const p of [0, 0.02, 0.25, 1]) for (const budget of [0, 1, 3, 8]) {
  let expected = 0;
  for (let mask = 0; mask < 256; mask++) {
    let left = budget, hits = 0, sum = 0, probability = 1;
    for (let j = 0; j < 8; j++) {
      const great = mask & (1 << j);
      probability *= great ? p : 1 - p;
      const converted = great && left > 0;
      if (converted) left--;
      sum += Math.min(3, Math.floor(hits / 2)) * (great && !converted ? 0.8 : 1);
      if (!great || converted) hits++;
    }
    expected += probability * sum / 8;
  }
  assert.ok(Math.abs(rampSteps(8, p, budget, 2, 3) - expected) < 1e-11);
}
// Enumerate Great positions independently of the capped-binomial calculation.
for (const p of [0, 0.02, 0.3, 1]) for (const a of [0, 2, 5]) {
  for (const h of [1, 3, 10]) for (const l of [0, 2, 5]) {
    // Two more notes land in an extension. Only COMBO charges still apply.
    let want = 0, tail = 0;
    for (let mask = 0; mask < 1 << (a + 6); mask++) {
      let budget = h, left = l, probability = 1, extra = 0, extended = 0;
      for (let i = 0; i < a + 6; i++) {
        const great = mask & (1 << i);
        probability *= great ? p : 1 - p;
        if (!great) continue;
        if (i >= a && i < a + 4 && left > 0) left--;
        else if (budget > 0) {
          budget--;
          if (i >= a + 4) extended++;
          else if (i >= a) extra++;
        }
      }
      want += probability * extra;
      tail += probability * extended;
    }
    assert.ok(Math.abs(extraGreats(a, 4, p, h, l) - want) < 1e-11);
    assert.ok(Math.abs(tailGreats(a, 4, 2, p, h, l) - tail) < 1e-11);
  }
}
const single = { ...base, musicIds: [100054], snaps: team(1) };
const perfect = E.search(single).results[0];
assert.deepEqual(E.search({ ...single, accuracy: { perfectRate: 1 } }).results[0], perfect);
assert.equal(perfect.greatScore, undefined);
const imperfect = { ...single, accuracy: { perfectRate: 0.9 } };
const d = E.search(imperfect).results[0];
assert.ok(d.greatScore > 0 && d.snapScore === d.greatScore);
assert.ok(d.accuracy > 0.98 && d.accuracy < 1);
const noSnaps = E.search({ ...imperfect, snaps: [] }).results[0];
assert.ok(noSnaps.accuracy < 0.98, "Perfect-only skills lose more than the base Great discount");
// A measured extension worth exactly 1 point per power on AP isolates the
// paired member's skill. A Great gets no Perfect-only bonus, but keeps 80%
// of an ordinary score-up. The same correction must reach AP replay samples.
for (const [id, retained] of [[60, 0.7], [59, 0.94]]) {
  const snap = { id: 61, rank: 5, level: 1 };
  const v = E.memberView(m, members.find((o) => o.id === id), {});
  const key = E.snapSkillKey(m, v, E.snapView(m, snap));
  const run = (gain, perfectRate) => E.search({
    ...single, snaps: [snap], accuracy: { perfectRate },
    snapSkill: { byScore: new Map([[10005403, new Map([[key, gain]])]]) },
  }).results[0];
  const deck = run(1, 0.7);
  assert.equal(deck.members[deck.snaps.findIndex(Boolean)].id, id);
  assert.ok(Math.abs(deck.scoreRate - run(0, 0.7).scoreRate - retained) < 1e-10);
  assert.ok(Math.abs(deck.scoreRate / run(1, 1).scoreRate - deck.accuracy) < 1e-10);
}
const threshold = { scoreId: d.chart.scoreId, thresholds: [[2, 0], [3, 9810]] };
const pay = E.rewardModel({ ...imperfect, objective: "points", event: m.events.get(1) }, threshold);
assert.deepEqual(pay([10000], 0, 0).rankDist, [[2, 1]]);
assert.deepEqual(pay([10000], 0, 0, d.greatScale).rankDist, [[3, 1]]);
const shared = {
  ...imperfect, musicIds: [100054, 100009], event: m.events.get(1), objective: "points", boosts: 3,
  snaps: [...team(1), ...[54, 63, 64].map((id) => ({ id, level: 1, rank: 1 }))],
  multi: { players: 5, auto: true, pickSong: false, justRate: 0.5 }, battle: E.battleFromMusicData(md),
};
const first = E.search(shared);
const compared = E.search({ ...shared, compareSnapAlternative: true });
assert.deepEqual(compared.results, first.results);
assert.equal(first.snapAlternative, undefined);
assert.ok(compared.snapAlternative.deck.score <= first.results[0].score);
assert.notDeepEqual(compared.snapAlternative.deck.snaps, first.results[0].snaps);
for (const song of compared.snapAlternative.perSong) {
  assert.deepEqual(song.snaps, compared.snapAlternative.deck.snaps);
  assert.ok(song.greatScore > 0 && song.accuracy <= 1);
}
assert.equal(E.search({ ...shared, accuracy: { perfectRate: 1 }, compareSnapAlternative: true }).snapAlternative, undefined);
const cards = [...m.snaps.keys()].filter((id) => E.snapView(m, { id, level: 1, rank: 1 }).supportSkills.some(([key, lv]) =>
  m.supportSkillEffects.get(key + ":" + lv)?.some((r) => r._skillEffectType === 12006 && r._effectValue === 5)));
for (const id of [26, 31, 32, 37, 42, 49, 54, 63, 64, 66, 68, 70, 74, 86, 92]) assert.ok(cards.includes(id));

const gkCards = [...m.snaps.keys()].filter((id) => E.snapView(m, { id, level: 1, rank: 1 }).gekisouSupportSkills.some(([key, lv]) =>
  m.gekisouSupportSkillEffects.get(key + ":" + lv)?.some((r) => r._skillEffectType === 12006 && r._effectValue === 5)));
for (const id of [26, 66, 89]) assert.ok(gkCards.includes(id));
const snapsOf = (ids, rank = 5) => ids.map((id) => ({ id, rank, level: 1 }));
const room = { ...imperfect, musicIds: [100001], battle: shared.battle,
  multi: { players: 5, pickSong: true, gekisouRank: 3, justRate: 0.5 } };
// Synthetic same-character variants with equal stats and categories. The
// unconditional skill wins alone. Perfect-only gains more in the COMBO
// range, though snap 89 gives both cards the same optimistic pairing bound.
{
  const master = { ...m, memberCards: new Map(m.memberCards), liveSkillEffects: new Map(m.liveSkillEffects), liveSkills: new Map(m.liveSkills) };
  const card = m.memberCards.get(32);
  for (const [id, skill, value] of [[990, 1, 8700], [991, 4, 10000]]) {
    master.memberCards.set(id, { ...card, _id: id, _liveSkillID: id });
    master.liveSkills.set(id, m.liveSkills.get(card._liveSkillID));
    const effect = m.liveSkillEffects.get(skill + ":1")[0];
    master.liveSkillEffects.set(id + ":1", [{ ...effect, _liveSkillID: id, _effectValue: value }]);
  }
  const run = (ids, snaps) => E.search({
    ...room, master, musicIds: [100038], maxLevel: 40, accuracy: { perfectRate: 0.7 },
    members: [...members.slice(1), ...ids.map((id) => ({ id, level: 1 }))], snaps: snapsOf(snaps),
  }).results[0];
  assert.ok(run([990], []).score > run([991], []).score);
  const winner = run([991], [89]);
  assert.ok(winner.score > run([990], [89]).score);
  assert.equal(run([990, 991], [89]).score, winner.score);
}

// A score search that has no AP skill measurement must not debit a ramp
// that contributed nothing. Great conversions still apply on their own.
{
  const q = { ...base, musicIds: [100001], accuracy: { perfectRate: 0.8 } };
  const score = (ids) => E.search({ ...q, snaps: snapsOf(ids) }).results[0];
  assert.equal(score([76]).scoreRate, score([]).scoreRate);
  assert.equal(score([76]).greatScale, score([]).greatScale);
}

// Force a sizeable measured snap contribution on both charts. The HARD
// candidate is within 5% only if its fixed formation gets the full rate.
{
  const q = { ...base, musicIds: [100001], accuracy: { perfectRate: 0.8 }, snaps: snapsOf([76]),
    difficulties: ["hard", "expert"], compareSongs: true, songTopK: 2, chartCandidateMargin: 0.05 };
  const keys = E.scoreScope(q).pairs.flatMap((pair) => pair.keys);
  q.snapSkill = { byScore: new Map([10000102, 10000103].map((id) => [id, new Map(keys.map((k) => [k, 1]))])) };
  const both = E.search(q).songCandidates[0].chartCandidates;
  assert.equal(both.length, 2);
  for (const difficulty of q.difficulties) {
    const one = E.search({ ...q, difficulties: [difficulty] }).results[0];
    const alt = both.find((d) => d.chart.scoreId === one.chart.scoreId);
    assert.deepEqual(E.plainDeck(alt).snaps, E.plainDeck(one).snaps);
    for (const key of ["estScore", "snapScore", "accuracy", "greatScale"]) assert.equal(alt[key], one[key], key);
  }
}
const only89 = { ...room, snaps: snapsOf([89]) };
assert.ok(E.search(only89).results[0].greatScore > 0);
for (const override of [{ musicIds: [100054] }, { multi: null }, { accuracy: { perfectRate: 1 } }]) {
  assert.equal(E.search({ ...only89, ...override }).results[0].greatScore, undefined);
}
// Compare all five-snap subsets against the unrestricted search. A converter
// ceiling must not hide a better non-converter, even on a mixed-mission chart.
const candidates = [26, 66, 89, 31, 37, 42, 49];
for (const musicId of [100001, 100017]) {
  const request = { ...room, musicIds: [musicId], accuracy: { perfectRate: 0.98 } };
  const best = E.search({ ...request, snaps: snapsOf(candidates) }).results[0];
  let max = 0;
  for (let a = 0; a < candidates.length; a++) for (let b = 0; b < a; b++) {
    const snaps = snapsOf(candidates.filter((_, i) => i !== a && i !== b));
    const d = E.search({ ...request, snaps }).results[0];
    max = Math.max(max, d.score);
  }
  assert.ok(Math.abs(max - best.score) < 1e-6);
  assert.ok(best.greatScore > 0 && best.accuracy <= 1);
}

// The same fixed formation must settle the same way through the individual
// and the shared-deck paths, including COMBO plus JUST-window profiles.
for (const objective of ["points", "score"]) {
  const req = { ...room, objective, musicIds: [100017, 100001], event: m.events.get(1), boosts: 3,
    compareSongs: true, chartCandidateMargin: 1, snaps: snapsOf([26, 66, 89, 31, 32]) };
  const separate = E.search(req).songs;
  const saved = E.search({ ...req, multi: { ...req.multi, pickSong: false } }).perSong[0];
  assert.equal(saved.length, 2);
  let compared = 0;
  for (const song of saved) {
    assert.ok(Number.isFinite(song.scoreRate) && song.greatScore > 0 && song.accuracy <= 1);
    const single = separate.find((d) => d.chart.scoreId === song.chart.scoreId);
    if (single.snaps.some((s, i) => s?.id !== song.snaps[i]?.id || single.members[i].id !== song.members[i].id)) continue;
    assert.ok(Math.abs(single.scoreRate - song.scoreRate) < 1e-10);
    assert.equal(single.greatScore, song.greatScore);
    compared++;
  }
  assert.ok(compared);
}

// Optional full-dataset sweep including unreleased songs. Restrict the
// measurement map to one chart so the search cannot switch difficulties.
if (process.argv.includes("--all-charts")) {
  for (const perfectRate of [0, 0.7, 0.9, 0.98]) for (const ids of [[89], [26, 66, 89, 31, 32]]) {
    const snaps = snapsOf(ids);
    let checked = 0, combo = 0;
    for (const song of md.songs) for (const c of song.charts) {
      const b = room.battle.byScore.get(c.scoreId);
      if (!b || !m.musics.has(song.id)) continue;
      const out = E.search({ ...room, snaps, accuracy: { perfectRate }, now: new Date("2100-01-01"),
        musicIds: [song.id], difficulties: [c.difficulty], snapSkill: { byScore: new Map([[c.scoreId, new Map()]]) } });
      const d = out.results[0];
      assert.equal(d?.chart.scoreId, c.scoreId, out.error);
      assert.ok(d.accuracy > 0 && d.accuracy <= 1 && Number.isFinite(d.estScore), String(c.scoreId));
      const hasCombo = b.missions.includes(1);
      if (ids.length === 1) assert.equal(!!d.greatScore, hasCombo, String(c.scoreId));
      if (hasCombo) combo++;
      checked++;
    }
    assert.ok(checked > combo && combo > 0);
    console.log("Checked", checked, "charts including", combo, "with COMBO", perfectRate, ids.join(","));
  }
}

async function main() {
  const session = await require("./replay.js")();
  if (!session) return console.log("Great model arithmetic OK, replay unavailable");
  const power = 1e6;
  const template = (sid) => JSON.parse(session.template(sid, power, 60));
  const run = (tpl, frames, performers, skillOrder) =>
    JSON.parse(session.run(JSON.stringify({ ...tpl, frames, performers, skillOrder })));
  const withGreats = (tpl, great) => tpl.frames.map((f) => ({ ...f, judgements: f.judgements.map((j) =>
    j.judgement === 5 && great() ? { ...j, judgement: 4 } : j) }));
  const tpl = template(10005403);
  const allGreat = withGreats(tpl, () => true);
  for (const id of cards) for (let rank = 1; rank <= 5; rank++) {
    const snap = { id, rank, level: 1 };
    const perf = S.performers(m, members, [null, null, snap, null, null]);
    const rows = perf[2].supportSkills.flatMap(([k, lv]) => m.supportSkillEffects.get(k + ":" + lv))
      .filter((r) => r._skillEffectType === 12006 && r._effectValue === 5);
    const caps = new Set(rows.map((r) => r._effectLimitCount));
    assert.equal(caps.size, 1, "paired band changes Good coverage, not the Great cap");
    const actual = run(tpl, allGreat, perf, [0, 1, 2, 3, 4]);
    assert.equal(actual.convertedJudgements, rows[0]._effectLimitCount, "snap " + id + " rank " + rank);
    const chosen = E.search({ ...imperfect, snaps: [snap] }).results[0];
    assert.ok(chosen.greatScore > 0, "missing conversion on snap " + id + " rank " + rank);
  }
  console.log("Great limits verified for", cards.length, "snaps at all five ranks");

  // Separate Gekisou support conversions compete with the regular five-second window.
  const comboId = 10000103;
  const combo = S.gekisouRequest(session, template(comboId), comboId,
    { ranks: [3, 3, 3], justTypes: m.justTypes, justRate: 0.5 });
  const perf = S.performers(m, members, [{ id: 26, rank: 5 }, null, null, null, null]);
  const regular = perf.map((p) => ({ ...p, gekisouSupportSkills: [] }));
  const support = perf.map((p) => ({ ...p, supportSkills: [] }));
  const counts = (frames, order = [0, 1, 2, 3, 4]) => [perf, regular, support].map((ps) =>
    run(combo, frames, ps, order).convertedJudgements);
  assert.deepEqual(counts(withGreats(combo, () => true)), [29, 8, 21]);
  const intervals = (...spans) => combo.frames.map((f) => spans.some(([a, b]) => f.timeMs >= a && f.timeMs < b) ? {
    ...f, judgements: f.judgements.map((j) => j.judgement === 5 ? { ...j, judgement: 4 } : j),
  } : f);
  assert.deepEqual(counts(intervals([12000, 15000])), [7, 6, 7]);
  // Two early Greats, then enough in the tail to spend the whole budget.
  // Position 0 starts with COMBO. Position 3 starts 316 ms later.
  assert.deepEqual(counts(intervals([8000, 9000], [13000, 17000])), [7, 2, 7]);
  assert.deepEqual(counts(intervals([52000, 52400], [58000, 66000]), [3, 1, 2, 0, 4]), [9, 2, 7]);
  const comboGreat = withGreats(combo, () => true);
  for (const id of gkCards) for (let rank = 1; rank <= 5; rank++) {
    const snaps = snapsOf([id], rank);
    const ps = S.performers(m, members, snaps).map((p) => ({ ...p, supportSkills: [] }));
    const rows = ps[0].gekisouSupportSkills.flatMap(([key, lv]) => m.gekisouSupportSkillEffects.get(key + ":" + lv))
      .filter((r) => r._skillEffectType === 12006 && r._effectValue === 5);
    assert.equal(new Set(rows.map((r) => r._effectLimitCount)).size, 1);
    assert.equal(run(combo, comboGreat, ps, [0, 1, 2, 3, 4]).convertedJudgements, 3 * rows[0]._effectLimitCount);
    assert.ok(E.search({ ...room, snaps }).results[0].greatScore > 0);
  }
  const stacked = S.performers(m, members, snapsOf([26, 66, 89])).map((p) => ({ ...p, supportSkills: [] }));
  const converted = (frames, ps) => run(combo, frames, ps, [0, 1, 2, 3, 4]).convertedJudgements;
  assert.equal(converted(comboGreat, stacked), 81);
  assert.equal(converted(intervals([8000, 17000]), stacked), 27);
  assert.equal(converted(comboGreat, stacked.map((p) => ({ ...p, gekisouSkill: null }))), 0);

  // Remove only the COMBO converter. In particular, keep 89's score-up ramp
  // and the paired regular conversions on 26/66 on both sides.
  const converters = new Set([56, 61, 64, 65]);
  const without = { ...m, gekisouSupportSkillEffects: new Map([...m.gekisouSupportSkillEffects]
    .filter(([key]) => !converters.has(parseInt(key, 10)))) };
  for (const [musicId, ids, rank, rate] of [
    [100001, [26], 1, 0.9], [100001, [26], 5, 0.9], [100001, [66], 1, 0.98],
    [100001, [89], 5, 0.9], [100001, [26, 66, 89, 31, 37], 1, 0.98],
    [100001, [94], 5, 0.9], [100001, [26, 66, 89, 94, 96], 5, 0.9],
    [100001, [26, 66, 89, 31, 37], 5, 0.9], [100017, [66], 5, 0.9], [100106, [26], 5, 0.9],
  ]) {
    const req = { ...room, musicIds: [musicId], snaps: snapsOf(ids, rank), accuracy: { perfectRate: rate } };
    // Include the same measured AP baseline for 89's ramp and 96's extension
    // on both sides. Keep 96's ordinary converter active in the replay.
    if (ids.includes(89) || ids.includes(96)) {
      const scoreId = musicId * 100 + 3;
      const measured = S.snapSkillRates(session, m, scoreId, E.scoreScope(req).pairs,
        { ranks: [3, 3, 3], justTypes: m.justTypes, justRate: room.multi.justRate });
      req.snapSkill = { byScore: new Map([[scoreId, measured]]) };
    }
    const d = E.search(req).results[0], d0 = E.search({ ...req, master: without }).results[0];
    const plain = E.plainDeck(d);
    const plain0 = E.plainDeck(d0);
    assert.deepEqual(plain0.members, plain.members, "hold members fixed");
    assert.deepEqual(plain0.snaps, plain.snaps, "hold snaps fixed");
    const ps = S.performers(m, plain.members, plain.snaps);
    const off = ps.map((p) => ({ ...p, gekisouSupportSkills: p.gekisouSupportSkills.filter(([id]) => !converters.has(id)) }));
    const sid = d.chart.scoreId;
    const chart = S.gekisouRequest(session, template(sid), sid, { ranks: [3, 3, 3], justTypes: m.justTypes, justRate: 0.5 });
    const rolls = 80;
    const checkRamp = ids.includes(89) && rank === 5;
    const dropRamp = (slots) => slots.map((p, k) => plain.snaps[k]?.id === 89 ? { ...p, supportSkills: [] } : p);
    const noRamp = dropRamp(ps), neither = dropRamp(off);
    let seed = 220116, diff = 0, ap = 0, on = 0, noRampDiff = 0;
    for (let i = 0; i < rolls; i++) {
      const order = [0, 1, 2, 3, 4].map((a) => (i + a) % 5);
      const frames = withGreats(chart, () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 4294967296 >= rate;
      });
      if (i < 5) ap += run(chart, chart.frames, ps, order).score * (rolls / 5);
      const result = run(chart, frames, ps, order);
      on += result.score;
      diff += result.score - run(chart, frames, off, order).score;
      if (checkRamp) noRampDiff += run(chart, frames, noRamp, order).score - run(chart, frames, neither, order).score;
    }
    const estimate = (d.greatScore - (d0.greatScore || 0)) * power / d.power;
    const error = (estimate * rolls - diff) / ap;
    console.log("COMBO", sid, ids.join(","), rank, rate, "extra", Math.round(diff / rolls),
      "estimate", Math.round(estimate), "increment error (pp)", (error * 100).toFixed(4),
      "share error (pp)", ((d.accuracy - on / ap) * 100).toFixed(4));
    assert.ok(estimate > 0 && diff > 0 && Math.abs(error) < 0.001);
    assert.ok(Math.abs(d.accuracy - on / ap) < 0.003);
    if (checkRamp) {
      const interaction = (diff - noRampDiff) / rolls;
      console.log("89 ramp interaction", Math.round(interaction));
      assert.ok(interaction > 0 && Math.abs(estimate * rolls / diff - 1) < 0.05);
    }
  }

  // Preserve JUST judgements, then draw errors only on remaining Perfects.
  // Use measured AP snap rates in both searches so score and reward paths
  // must agree even with an active ramp and a nontrivial JUST profile.
  for (const [musicId, ids, justRate] of [
    [100054, [], 0], [100054, [], 0.5], [100054, [], 1], [100002, [], 0.5], [100002, [], 1],
    [100054, [26], 0.5], [100002, [31, 32, 49, 63, 64], 0.5],
    [100017, [31, 32, 49, 63, 64], 0.5], [100054, [76, 89], 0.5], [100001, [76, 89], 0.5],
  ]) {
    const sid = musicId * 100 + 3;
    const req = { ...room, musicIds: [musicId], multi: { ...room.multi, justRate }, snaps: snapsOf(ids) };
    const gk = { ranks: [3, 3, 3], justTypes: m.justTypes, justRate };
    const measured = S.snapSkillRates(session, m, sid, E.scoreScope(req).pairs, gk);
    req.snapSkill = { byScore: new Map([[sid, measured]]) };
    const d = E.search(req).results[0], apDeck = E.search({ ...req, accuracy: null }).results[0];
    const plain = E.plainDeck(d);
    if (ids.includes(76)) {
      const points = E.search({ ...req, objective: "points", event: m.events.get(1), boosts: 3 }).results[0];
      assert.deepEqual(E.plainDeck(points).snaps, plain.snaps);
      assert.ok(Math.abs(points.scoreRate - d.scoreRate) < 1e-10);
      assert.ok(Math.abs(points.greatScale - d.greatScale) < 1e-10);
    }
    if (ids.includes(31)) assert.ok(d.justRate > justRate);
    assert.deepEqual(E.plainDeck(apDeck).snaps, plain.snaps);
    assert.ok(Math.abs(d.scoreRate / apDeck.scoreRate - d.accuracy) < 1e-10);
    const chart = S.gekisouRequest(session, template(sid), sid, { ...gk, justBoost: E.deckJustBoost(d, justRate) });
    const ps = S.performers(m, plain.members, plain.snaps);
    const rolls = 40;
    let ap = 0, actual = 0, seed = 220116;
    for (let i = 0; i < rolls; i++) {
      const order = [0, 1, 2, 3, 4].map((a) => (a + i) % 5);
      if (i < 5) ap += run(chart, chart.frames, ps, order).score * (rolls / 5);
      const frames = withGreats(chart, () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 4294967296 >= req.accuracy.perfectRate;
      });
      actual += run(chart, frames, ps, order).score;
    }
    const error = d.accuracy - actual / ap;
    console.log("JUST", sid, ids.join(","), justRate, "share error (pp)", (100 * error).toFixed(4));
    assert.ok(Math.abs(error) < (ids.includes(76) ? 0.003 : 0.0015));
  }

  // Identical Great locations with and without the five conversion skills. All five
  // cyclic orders give each member each skill position once. The five chosen snaps have
  // no extension effects, so the paired difference isolates conversion.
  for (const musicId of [100054, 100009, 100001]) {
    const chart = template(musicId * 100 + 3);
    for (const rate of musicId === 100054 ? [0.98, 0.9, 0.7] : [0.9]) for (const rank of [1, 5]) {
      const deck = E.search({ ...base, musicIds: [musicId], snaps: team(rank), accuracy: { perfectRate: rate } }).results[0];
      const plain = E.plainDeck(deck);
      const perf = S.performers(m, plain.members, plain.snaps);
      const off = perf.map((v) => ({ ...v, supportSkills: [] }));
      let seed = 220116, ap = 0, onScore = 0, offScore = 0;
      const rolls = 100;
      for (let i = 0; i < rolls; i++) {
        const frames = withGreats(chart, () => {
          seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
          return seed / 4294967296 >= rate;
        });
        const order = [0, 1, 2, 3, 4].map((a) => (a + i) % 5);
        if (i < 5) ap += run(chart, chart.frames, perf, order).score * (rolls / 5);
        onScore += run(chart, frames, perf, order).score;
        offScore += run(chart, frames, off, order).score;
      }
      const gain = (onScore - offScore) / rolls;
      const predicted = deck.greatScore * power / deck.power;
      const error = deck.accuracy - onScore / ap;
      console.log(musicId, rate, rank, "gain", Math.round(gain), "model", Math.round(predicted), "share error (pp)", (100 * error).toFixed(4));
      assert.ok(Math.abs(error) < 0.003);
      assert.ok(gain > 0 && Math.abs(predicted / gain - 1) < 0.15);
    }
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
