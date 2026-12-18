// Runs the deck search on the preset roster and checks it against the in-game results of 2026-10-01.
// Run: node test/search.test.js
const fs = require("fs");
const path = require("path");
const loadMusicData = require("./music-data.js");
const assert = require("assert");
const E = require("../engine.js");

const root = path.join(__dirname, "..", "..");
const raw = {};
for (const t of E.TABLES) raw[t] = JSON.parse(fs.readFileSync(path.join(root, "moenotes-masterdata", "hk-tw-mo", t + ".json"), "utf8"));
const m = E.buildMaster(raw, "_traditionalChinese");
const md = loadMusicData(root);
const perPower = E.perPowerFromMusicData(md);
const roster = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "presets", "my-roster.json"), "utf8"));
const event = m.events.get(1);

// A fifth viable version of the same character can outscore several versions the estimate prefers on their own.
{
  const card = (id, level, awake = 1, rank = 1) => ({ id, level, awake, rank, skillLevel: 1 });
  const others = [57, 58, 59, 60].map((id) => card(id, 50));
  const variants = [card(6, 70, 5, 5), card(31, 24), card(78, 24), card(56, 1), card(73, 1)];
  const input = {
    master: m, mode: "normal", objective: "score", player: {}, snaps: [],
    perPowerByScore: perPower, skillWeights: E.skillWeightsFromMusicData(md), musicIds: [100037],
    difficulties: ["expert"], topK: variants.length,
  };
  const scores = variants.map((variant) => E.search({ ...input, members: [...others, variant] }).results[0].score);
  const together = E.search({ ...input, members: [...others, ...variants] }).results;
  assert.deepStrictEqual(together.map((d) => d.score), scores.sort((a, b) => b - a));
}

// Challenge reward measurement must include slower-scoring difficulties, which can earn the same rank in less time.
{
  const musicIds = m.t.MasterChallengeMusic.filter((row) => row._eventId === event._id).map((row) => row._liveMusicId);
  const input = { master: m, mode: "challenge", event, objective: "items", members: [], snaps: [], perPowerByScore: perPower, musicIds };
  assert.deepStrictEqual(E.scoreScope(input).scoreIds, E.charts(m, perPower, { musicIds }).map((c) => c.scoreId));
}

// Event point and item formulas against the result screens (3 boosts, rank C).
const pay = E.payoff(m, event, "normal");
const rate = E.boostRate(m, "normal", 3);
assert.strictEqual(rate, 15);
assert.strictEqual(E.eventPoints(12000, rate, pay.points.get(3)), 825);
assert.strictEqual(E.eventItems(pay.items.get(3), 4000, rate), 630);
assert.strictEqual(E.eventItems(pay.items.get(3), 10000, rate), 900);
// Challenge points of the same live: rank C row (4) × boost rate, no card bonus (IMG_0022 shows 60).
assert.strictEqual(pay.cp.get(3) * rate, 60);
// A multiplayer (激奏) live pays by the room's rank, not the player's own score rank: IMG_0031 scored 1152964 (C) on
// TearJerker but the room reached B, giving 1050 pt / 1738 items / 75 CP at +100% / +176%.
assert.strictEqual(E.eventPoints(10000, rate, pay.points.get(4)), 1050);
assert.strictEqual(E.eventItems(pay.items.get(4), 17600, rate), 1738);
assert.strictEqual(pay.cp.get(4) * rate, 75);
// Solo B on 夢現妄想世界 EXPERT at +80% / +150% (results/IMG_0040): 945 pt / 1575 items / 75 CP.
assert.strictEqual(E.eventPoints(8000, rate, pay.points.get(4)), 945);
assert.strictEqual(E.eventItems(pay.items.get(4), 15000, rate), 1575);
// Room thresholds for 5 players are 5 × base; TearJerker B needs a room total of 20638445.
assert.strictEqual(E.battleRequiredScore(4127689, 5), 20638445);
{
  const input = {
    master: m, event, mode: "normal", members: roster.members, snaps: roster.snaps, player: roster.player,
    perPowerByScore: perPower, maxLevel: 27, boosts: 3, topK: 1, musicIds: [100094],
    now: new Date("2026-10-01T12:00:00+08:00"),
  };
  const solo = E.search(input).results[0];
  const room = E.search({ ...input, multi: { players: 5, othersScore: 4 * 4.9e6 } }).results[0];
  assert.strictEqual(solo.rankName, "C");
  assert.strictEqual(room.rankName, "B");
  assert.deepStrictEqual([room.points, room.items, room.cp], [1050, 1738, 75]);
  // Challenge lives are solo: the multi input is ignored there.
  const ch = { ...input, mode: "challenge", boosts: 200, musicIds: undefined };
  assert.strictEqual(E.search({ ...ch, multi: { players: 5, othersScore: 1e9 } }).results[0].score, E.search(ch).results[0].score);
}

const name = (v) => (v ? m.text(v.kind === "member" ? m.memberCards.get(v.id)._nameTextID : m.snaps.get(v.id)._nameTextID) + "#" + v.id : "-");

for (const mode of ["normal", "challenge"]) {
  const t0 = Date.now();
  const out = E.search({
    master: m,
    event,
    mode,
    members: roster.members,
    snaps: roster.snaps,
    player: roster.player,
    perPowerByScore: perPower,
    maxLevel: 27,
    boosts: mode === "challenge" ? 200 : 3,
    topK: 5,
    now: new Date("2026-10-01T12:00:00+08:00"),
  });
  console.log(`== ${mode} (${Date.now() - t0} ms)`, out.error || "");
  for (const d of out.results) {
    console.log(
      `${d.rankName} ${d.points}pt ${d.items}items power ${d.displayPower} (need ${d.needDisplayPower}) ` +
        `bonus +${d.pointBonus / 100}%/+${d.itemBonus / 100}% ${m.text(m.musics.get(d.chart.musicId)._titleTextID)} ${d.chart.difficulty} ${d.chart.level}`,
    );
    console.log("   ", d.members.map((v, i) => name(v) + (i === 2 ? "(L)" : "") + " <- " + name(d.snaps[i])).join(" | "));
  }
}

// Plan: challenge deck first, then normal decks valuing the CP they earn.
{
  const t0 = Date.now();
  const plan = E.planEvent({
    master: m, event, members: roster.members, snaps: roster.snaps, player: roster.player, perPowerByScore: perPower,
    maxLevel: 27, boosts: 3, topK: 5, now: new Date("2026-10-01T12:00:00+08:00"),
  });
  console.log(`== plan (${Date.now() - t0} ms): 1 CP = ${plan.cpValue.toFixed(2)} pt`);
  for (const d of plan.normal.results) {
    const perBoost = (d.points + d.cpPoints) / 3;
    console.log(
      `${d.rankName} ${d.points}pt + ${d.cp}CP (= ${Math.round(d.cpPoints)}pt) -> ${Math.round(perBoost)} pt per boost; ` +
        `bonus +${d.pointBonus / 100}% ${m.text(m.musics.get(d.chart.musicId)._titleTextID)} ${d.chart.difficulty} ${d.chart.level} power ${d.displayPower}/${d.needDisplayPower}`,
    );
    console.log("   ", d.members.map((v, i) => name(v) + (i === 2 ? "(L)" : "") + " <- " + name(d.snaps[i])).join(" | "));
  }
}

// Song comparison: the best deck of every song must equal a search restricted to that song, and the overall best must
// be among them.
{
  const t0 = Date.now();
  const input = {
    master: m, event, mode: "normal", members: roster.members, snaps: roster.snaps, player: roster.player,
    perPowerByScore: perPower, lengthByScore: E.chartLengthsFromMusicData(md), maxLevel: 27,
    boosts: 3, topK: 5, cpValue: 22, now: new Date("2026-10-01T12:00:00+08:00"),
  };
  const out = E.search({ ...input, compareSongs: true });
  const ms = Date.now() - t0;
  assert.strictEqual(new Set(out.songs.map((d) => d.chart.musicId)).size, out.songs.length);
  assert.strictEqual(out.songs[0].score, out.results[0].score);
  for (const d of out.songs.filter((_, i) => i % 10 === 0)) {
    const one = E.search({ ...input, musicIds: [d.chart.musicId], topK: 1 }).results[0];
    assert.strictEqual(d.score, one.score, "song " + d.chart.musicId);
  }
  console.log(`== songs (${ms} ms): ${out.songs.length} songs`);
  for (const d of out.songs.slice(0, 5)) {
    console.log(
      `${d.rankName} ${d.points}pt + ${d.cp}CP ${m.text(m.musics.get(d.chart.musicId)._titleTextID)} ${d.chart.difficulty} ${d.chart.level} ` +
        `${Math.round(d.chart.lengthSec)} s power ${d.displayPower}/${d.needDisplayPower}`,
    );
  }
}

// Per minute: the chart and rank paying the most per (length + overhead). The best deck must be the best song's,
// a song restricted search must agree, and it must pay at least as much per minute as the per-live pick.
{
  const lengths = E.chartLengthsFromMusicData(md);
  const input = {
    master: m, event, mode: "normal", members: roster.members, snaps: roster.snaps, player: roster.player,
    perPowerByScore: perPower, lengthByScore: lengths, maxLevel: 27,
    boosts: 3, topK: 5, cpValue: 22, now: new Date("2026-10-01T12:00:00+08:00"),
  };
  const perLive = E.search(input).results[0];
  const out = E.search({ ...input, perMinute: { overhead: 40 }, compareSongs: true });
  const best = out.results[0];
  const pm = (d) => (d.points + d.cp * 22) / (((d.chart.lengthSec || 0) + 40) / 60);
  assert.ok(Math.abs(best.score / 1e6 - pm(best)) < 1e-6 * pm(best));
  assert.ok(Math.abs(best.minutes - (best.chart.lengthSec + 40) / 60) < 1e-9);
  assert.ok(pm(best) >= pm(perLive) - 1e-9, `per minute ${pm(best)} < per-live pick ${pm(perLive)}`);
  assert.strictEqual(out.songs[0].score, best.score);
  const one = E.search({ ...input, perMinute: { overhead: 40 }, musicIds: [best.chart.musicId], topK: 1 }).results[0];
  assert.strictEqual(one.score, best.score);
  const title = (d) => m.text(m.musics.get(d.chart.musicId)._titleTextID);
  console.log(`== per minute: per live ${title(perLive)} ${perLive.rankName} ${Math.round(perLive.chart.lengthSec)} s ${Math.round(pm(perLive))}/min` +
    ` -> ${title(best)} ${best.chart.difficulty} ${best.rankName} ${Math.round(best.chart.lengthSec)} s ${Math.round(pm(best))}/min`);
}

// Score objective: no event payoff, decks ranked by expected score. Exhaustive checks on a small roster (7 characters,
// 5 snaps): a normal live, and a challenge live (event parameter bonus) with made-up snap skill rates per pairing;
// and the song comparison equals per-song searches on the full roster.
{
  const sw = E.skillWeightsFromMusicData(md);
  const acc = { perfectRate: 0.98, breaks: 1 };
  const now = new Date("2026-10-01T12:00:00+08:00");
  const views = roster.members.map((o) => [o, E.memberView(m, o, roster.player)]).filter((x) => x[1]);
  const chars = [...new Set(views.map((x) => x[1].characterId))].slice(3, 10);
  const mem = views.filter((x) => chars.includes(x[1].characterId)).map((x) => x[0]);
  function* comb(n, k, s = 0, p = []) {
    if (p.length === k) yield p;
    else for (let i = s; i <= n - (k - p.length); i++) yield* comb(n, k, i + 1, p.concat([i]));
  }
  function* prod(lists, i = 0, p = []) {
    if (i === lists.length) yield p;
    else for (const x of lists[i]) yield* prod(lists, i + 1, p.concat([x]));
  }
  function* perms(a, k) {
    if (k === 0) yield [];
    else for (let i = 0; i < a.length; i++) for (const r of perms(a.slice(0, i).concat(a.slice(i + 1)), k - 1)) yield [a[i], ...r];
  }
  const exhaustive = (mode, sn, musicId, snapSkill) => {
    const opts = { maxLevel: 40, difficulties: ["expert", "hard"], musicIds: [musicId], now };
    const ev = mode === "challenge" ? event : null;
    const d = E.search({
      master: m, event: ev, mode, objective: "score", members: mem, snaps: sn, player: roster.player, perPowerByScore: perPower,
      skillWeights: sw, accuracy: acc, topK: 1, snapSkill, ...opts,
    }).results[0];
    const mv = mem.map((o) => E.memberView(m, o, roster.player));
    const svs = sn.map((o) => E.snapView(m, o));
    const ctx = E.makeContext(m, roster.player, ev && ev._id, mv, svs, mode);
    const cs = E.charts(m, perPower, opts).filter((c) => !snapSkill || snapSkill.byScore.has(c.scoreId));
    const music = E.musicView(m, musicId);
    const row = mode === "challenge" && m.t.MasterChallengeMusic.find((r) => r._eventId === ev._id && r._liveMusicId === musicId);
    if (row && row._musicType) music.musicType = row._musicType;
    const byChar = new Map();
    for (const v of mv) byChar.set(v.characterId, (byChar.get(v.characterId) || []).concat([v]));
    const C = [...byChar.values()];
    const snapPerms = [...perms(svs, 5)];
    // Independent oracle for this fixture. Distribute Great counts one note at a time
    // instead of using the engine's binomial recurrence. Both conditional rows on #54
    // have the same Great cap. #70 also has a separately measured extension.
    const pairs = new Map(cs.map((c) => {
      const sid = c.scoreId;
      const n = m.musicScores.get(sid)._fullComboCount;
      const p = ((1 - acc.perfectRate) * n - acc.breaks) / (n - acc.breaks);
      const keep = 1 - 0.2 * p;
      const w = sw.byScore.get(sid);
      const catchRate = (cap) => {
        if (!cap) return 0;
        let converted = 0, notes = 0;
        for (const count of sw.windows.get(sid)) {
          const prob = Array(cap + 1).fill(0);
          prob[0] = 1;
          for (let i = 0; i < count; i++) for (let k = cap; k > 0; k--) {
            const moved = prob[k - 1] * p;
            prob[k - 1] -= moved;
            prob[k] += moved;
          }
          converted += prob.reduce((sum, x, k) => sum + k * x, 0);
          notes += count;
        }
        return converted / notes;
      };
      const catches = new Map(svs.map((s) => [s, catchRate(s.id === 54 ? 5 : s.id === 70 ? 3 : 0)]));
      return [c, new Map(mv.map((v) => {
        const live = E.liveSkillRate(m, [v], sid, sw);
        const restricted = E.liveSkillTerms(m, v, sw.kinds).reduce((a, [q, f]) =>
          a + (sw.kinds[q].effectType === 2004 ? w[q] * f : 0), 0);
        // In this fixture the measured gains are all extensions. Only #39
        // needs Perfect throughout. The converter ends at five seconds, so
        // the extension retains 1-p instead of the usual Great-adjusted keep.
        assert.ok(restricted === 0 || restricted === live);
        const extensionKeep = restricted ? 1 - p : keep;
        return [v, new Map(svs.map((s) => {
          const measured = snapSkill?.byScore.get(sid).get(E.snapSkillKey(m, v, s)) || 0;
          const caught = catches.get(s);
          const extra = 0.2 * (w[0] + live) * caught - 0.8 * restricted * (p - caught);
          return [s, live + (measured * extensionKeep + extra) / keep];
        }))];
      }))];
    }));
    let best = -1;
    for (const cc of comb(C.length, 5)) {
      for (const set of prod(cc.map((i) => C[i]))) {
        for (let L = 0; L < 5; L++) {
          const order = set.slice();
          [order[L], order[2]] = [order[2], order[L]];
          for (const sp of snapPerms) {
            const power = E.deckPower(m, order, sp, music, ctx);
            for (const c of cs) {
              const rates = pairs.get(c);
              const rate = order.reduce((a, v, i) => a + rates.get(v).get(sp[i]), c.perPower) * E.accuracyFactor(m, c.scoreId, acc);
              best = Math.max(best, power * rate);
            }
          }
        }
      }
    }
    assert.ok(Math.abs(d.score - best) < 1e-6 * best, `${mode} score objective ${d.score} vs exhaustive ${best}`);
    assert.strictEqual(d.estScore, Math.floor(d.score));
    assert.strictEqual(d.rank, E.scoreRankOf(d.chart.thresholds, d.score));
    return d;
  };
  exhaustive("normal", roster.snaps.slice(4, 9), 100094, null);
  // Made-up snap skill rates on the challenge songs: a pseudo-random rate per pairing key, larger than live skills.
  // Snaps 13, 12, 61 and 70 extend live skills (13 doubled for MyGO!!!!!), 40 has none that scores.
  const chSnaps = roster.snaps.filter((o) => [13, 12, 61, 70, 40].includes(o.id));
  const chSongs = m.t.MasterChallengeMusic.filter((r) => r._eventId === event._id).map((r) => r._liveMusicId);
  const keys = new Set();
  for (const o of mem) for (const so of roster.snaps) {
    const k = E.snapSkillKey(m, E.memberView(m, o, roster.player), E.snapView(m, so));
    if (k) keys.add(k);
  }
  let h = 1;
  const fake = new Map([...keys].map((k) => [k, ((h = (h * 48271) % 2147483647) / 2147483647) * 0.4]));
  const byScore = new Map();
  for (const c of E.charts(m, perPower, { musicIds: chSongs, now })) byScore.set(c.scoreId, fake);
  const dc = exhaustive("challenge", chSnaps, chSongs[0], { byScore });
  assert.ok(dc.snapScore > 0, "snap skill rates count");

  const input = {
    master: m, event: null, mode: "normal", objective: "score", members: roster.members, snaps: roster.snaps, player: roster.player,
    perPowerByScore: perPower, skillWeights: sw, accuracy: acc, maxLevel: 27, topK: 3, now,
  };
  const t0 = Date.now();
  const out = E.search({ ...input, compareSongs: true });
  const ms = Date.now() - t0;
  assert.strictEqual(out.songs[0].score, out.results[0].score);
  for (const s of out.songs.filter((_, i) => i % 10 === 0)) {
    assert.strictEqual(s.score, E.search({ ...input, musicIds: [s.chart.musicId], topK: 1 }).results[0].score, "song " + s.chart.musicId);
  }
  const top = out.results[0];
  console.log(`== score (${ms} ms): ${top.rankName} ${top.estScore} ${m.text(m.musics.get(top.chart.musicId)._titleTextID)} ${top.chart.difficulty} ${top.chart.level} power ${top.displayPower}`);
}
