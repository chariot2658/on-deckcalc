// Replaying a team can change both its event rewards and the best recommended formation.
// Run: node test/reward-replay.test.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const E = require("../engine.js");
const S = require("../simulate.js");
const loadMusicData = require("./music-data.js");
const loadReplay = require("./replay.js");

const root = path.join(__dirname, "../..");
const raw = Object.fromEntries(E.TABLES.map((table) => [table,
  JSON.parse(fs.readFileSync(path.join(root, "moenotes-masterdata/hk-tw-mo", table + ".json"))),
]));
const master = E.buildMaster(raw, "_traditionalChinese");
const md = loadMusicData(root);
const roster = require("../presets/my-roster.json");
const init = {
  type: "init", raw, lang: "_traditionalChinese", perPower: [...E.perPowerFromMusicData(md)], lengths: [...E.chartLengthsFromMusicData(md)],
  skillWeights: E.skillWeightsFromMusicData(md), battle: E.battleFromMusicData(md), replay: {},
};
init.skillWeights.byScore = [...init.skillWeights.byScore];

{
  const input = { master, event: master.events.get(1), mode: "normal", objective: "points", boosts: 3, cpValue: 10 };
  const chart = { scoreId: 10000903, thresholds: [[2, 0], [3, 10], [4, 20]] };
  const settle = E.rewardModel(input, chart);
  const mixed = settle([19, 21], 10000, 17600);
  assert.deepEqual(mixed.rankDist, [[4, 0.5], [3, 0.5]]);
  assert.equal(mixed.points, 900);
  assert.equal(mixed.items, (1738 + 1242) / 2);
  assert.equal(mixed.cp, 67.5);
  assert.equal(mixed.sc, (mixed.points + 10 * mixed.cp) * 1e6 + mixed.items);
}

async function main() {
  const replay = await loadReplay();
  if (!replay) {
    console.log("event settlement arithmetic OK; replay cases skipped (no local replay)");
    return;
  }
  const run = async (input, eventId, { session = replay, missing = false } = {}) => {
    let result;
    const ctx = vm.createContext({
      Engine: E, Simulate: { ...S, loadReplay: async () => session }, console, importScripts() {}, init,
      self: { postMessage: (msg) => { if (msg.type === "result" || msg.type === "error") result = msg; } },
      msg: { id: 1, type: "search", eventId, now: "2026-11-22T23:59:59+08:00", input: {
        members: roster.members, snaps: roster.snaps, player: roster.player, topK: 5, maxLevel: 40, difficulties: ["expert"],
        objective: "points", compareSongs: true, accuracy: { perfectRate: 1, breaks: 0 }, ...input,
      } },
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../worker.js"), "utf8"), ctx);
    vm.runInContext("self.onmessage({data:init})", ctx);
    await vm.runInContext("search(msg)", ctx);
    assert.equal(result.type, "result", JSON.stringify(result));
    if (missing) assert.match(result.rewardError, /10000903/);
    else assert.equal(result.rewardError, null);
    return result;
  };

  // 迷路日日, LB 3: estimating one B gave 1,050 pt to a team which has 45 C and 75 B orders.
  // The earlier second-place team settles 1,050 pt in all 120 orders.
  const normal = await run({ mode: "normal", boosts: 3, musicIds: [100009] }, 1);
  const a = normal.results[0];
  assert.equal(a.expectedPoints, 1050);
  assert.equal(a.scores, undefined);
  assert.equal(a.sim.scores.length, 120);
  assert.equal(a.rankName, "B");
  assert.equal(normal.songs[0].score, a.score);

  // The worker must keep per-position skill weights on init. A share applied after
  // replay must match the deck-specific search estimate, including conversions.
  const accuracy = { perfectRate: 0.9, breaks: 1 };
  const adjusted = await run({
    mode: "normal", boosts: 3, musicIds: [100054], accuracy,
    members: [32, 59, 60, 11, 39].map((id) => ({ id, level: 1 })),
    snaps: [26, 31, 37, 42, 49].map((id) => ({ id, level: 1, rank: 5 })),
  }, 1);
  const d = adjusted.results[0];
  assert.ok(d.greatScale > 1 && d.greatScore > 0);
  assert.equal(d.accuracy, E.accuracyFactor(master, d.chart.scoreId, accuracy) * d.greatScale);
  const pay = E.rewardModel({ master, mode: "normal", event: master.events.get(1), accuracy, boosts: 3 }, d.chart);
  assert.equal(d.expectedPoints, pay(d.sim.scores, d.pointBonus, d.itemBonus, d.greatScale).points);

  // A missing replay cannot leave raw estimates competing with already-settled results.
  const partial = await run({ mode: "normal", boosts: 3, musicIds: [100009, 100001] }, 1, {
    missing: true, session: { ...replay, template: (id, ...args) => {
      if (id === 10000903) throw new Error("missing chart");
      return replay.template(id, ...args);
    } },
  });
  assert.equal(partial.replayedRewards, false);
  assert.ok(partial.results.every((d) => !d.sim) && partial.songs.every((d) => !d.sim));

  // Odd Dice, CP 200: the earlier first-place team paid 4,950 at its mean, but settles 4,263.75.
  // The replay cancels that incorrect lead and challenge outcomes never earn CP.
  const challenge = await run({ mode: "challenge", boosts: 200, musicIds: [100111] }, 2);
  const b = challenge.results[0];
  assert.ok(b.expectedPoints >= 4400, JSON.stringify(challenge.results.map((d) => [d.expectedPoints, d.rankName])));
  assert.equal(b.cp, 0);
  assert.equal(challenge.songs[0].score, b.score);

  // オリオンをなぞる: EASY and HARD reach the same B payoff, but EASY is shorter in the replay chart data.
  const perMinute = await run({ mode: "challenge", boosts: 200, objective: "items", musicIds: [100056],
    difficulties: ["easy", "normal", "hard", "expert"], perMinute: { overhead: 20 },
  }, 1);
  const c = perMinute.results[0];
  assert.equal(c.chart.scoreId, 10005600);
  assert.equal(c.expectedItems, 9384);
  assert.equal(c.minutes, (c.chart.lengthSec + 20) / 60);

  // 迷星叫, fixed private room and one team: the actual 640,883 is below the 640,960 own B threshold.
  const room = await run({ mode: "normal", boosts: 3, musicIds: [100001], snaps: [],
    members: roster.members.filter((v) => [8, 9, 10, 23, 18].includes(v.id)),
    multi: { players: 5, othersScore: 4874370 * 4, gekisouRank: 3, justRate: 0.5, pickSong: true },
  }, 1);
  assert.equal(room.results[0].rankName, "C");
  assert.equal(room.results[0].points, 412);
  assert.equal(room.results[0].cp, 60);

  const publicRoom = await run({ mode: "normal", boosts: 3, musicIds: [100001], snaps: [],
    members: roster.members.filter((v) => [8, 9, 10, 23, 18].includes(v.id)),
    multi: { players: 5, othersScore: 4874370 * 4, gekisouRank: 3, justRate: 0.5, pickSong: false },
  }, 1);
  assert.ok(publicRoom.random && publicRoom.replayedRewards);
  assert.equal(publicRoom.results[0].rankName, "C");
  assert.equal(publicRoom.results[0].points, 412);
  for (const key of ["expectedPoints", "expectedItems", "expectedCp"]) {
    assert.equal(publicRoom.results[0][key], publicRoom.songs[0][key], "public-room comparisons retain unrounded " + key);
  }
  assert.equal(publicRoom.songs[0].sim.scores.length, 5);
  console.log("worker: solo, challenge, private and public multiplayer replay before reward ranking OK");
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
