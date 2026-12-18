// A small event 8 fixture where changing the team reverses the best chart.
const assert = require("node:assert/strict");
const path = require("node:path");
const E = require("../engine.js");
const root = path.resolve(__dirname, "../..");
const raw = Object.fromEntries(E.TABLES.map((t) => [t, require(path.join(root, "moenotes-masterdata/hk-tw-mo", t + ".json"))]));
const md = require("./music-data.js")(root);
const base = {
  master: E.buildMaster(raw, "_traditionalChinese"), battle: E.battleFromMusicData(md),
  goal: "mixed", eventId: 8, ownedOnly: true, justRate: 0.05, targets: { just: 11, combo: 15, luck: 11 },
  musicIds: [100038, 100096], difficulties: ["expert"], maxLevel: 27,
  members: [[35, 5], [53, 4], [59, 5], [63, 4], [78, 5], [81, 1], [86, 4]]
    .map(([id, gekisouSkillLevel]) => ({ id, level: 1, gekisouSkillLevel })),
  snaps: [[31, 5], [54, 3], [63, 4], [64, 5]].map(([id, rank]) => ({ id, level: 1, rank })),
};
const auto = E.trialHelper(base);
assert.equal(auto.deckChart.estimate.value, auto.charts[0].primary, "auto must select the best chart for the final team");
for (const [g, count] of Object.entries(auto.targets)) {
  assert.ok(Math.round(auto.deckChart.estimate.byGoal[g].max) >= count, g + " should be attainable");
}
for (const scoreId of [10003803, 10009603]) {
  const fixed = E.trialHelper({ ...base, scoreId });
  assert.equal(fixed.deckChart.scoreId, scoreId, "explicit selection must win");
  assert.ok(auto.deckChart.estimate.value >= fixed.deckChart.estimate.value);
}
assert.equal(E.trialHelper({ ...base, scoreId: 10009603, maxLevel: 26 }).deckChart.scoreId, 10003803);
assert.equal(E.trialHelper({ ...base, maxLevel: 25 }).deckChart, null);
console.log("mixed trial selection and pinned chart OK");

// Include every card, at maximum skill/rank, rather than inheriting a partially levelled account.
const full = {
  ...base, musicIds: null, difficulties: ["easy", "normal", "hard", "expert"],
  now: new Date("2026-12-12T04:00:00Z"),
  members: [...base.master.memberCards.keys()].map((id) => ({ id, level: 1, gekisouSkillLevel: 5 })),
  snaps: [...base.master.snaps.keys()].map((id) => ({ id, level: 1, rank: 5 })),
};
// JUST skills can be dormant until a snap converts a Perfect. Keep all
// five distinct characters even if only one mission has eligible members.
const justOnly = {
  ...base, targets: {}, justRate: 0, musicIds: [100038],
  members: full.members.filter((v) => [51, 55, 56, 62, 84].includes(v.id)),
  snaps: full.snaps.filter((s) => s.id === 52),
};
const converted = E.trialHelper(justOnly);
assert.equal(converted.slots.length, 5);
assert.equal(converted.coreSnapCount, 1);
assert.equal(converted.deckChart.estimate.byGoal.just.max, 100);
assert.equal(E.trialHelper({ ...justOnly, snaps: [] }).deckChart.estimate.byGoal.just.max, 0);

// No mixed chart or no battle ranges: preserve the raw card ranking.
for (const fallback of [{ maxLevel: 25, musicIds: [100038], difficulties: ["expert"] }, { battle: null }]) {
  const out = E.trialHelper({ ...full, ...fallback });
  assert.equal(out.deckChart, null);
  assert.equal(out.coreSnapCount, 5);
  assert.ok(out.allMembers.some((c) => c.score > 0));
  assert.ok(out.allSnaps.some((s) => s.score > 0));
}
for (const justRate of [0, 0.05, 0.15, 1]) {
  for (const goal of ["mixed", "just", "combo", "luck"]) {
    const result = E.trialHelper({ ...full, goal, justRate });
    const value = (c) => goal === "mixed" ? c.estimate.value : c.estimate.max;
    assert.equal(value(result.deckChart), Math.max(...result.charts.filter((c) => c.estimate).map(value)));
    const ms = result.slots.map((x) => full.members.find((m) => m.id === x.member.id));
    const ss = result.slots.map((x) => x.snap && full.snaps.find((s) => s.id === x.snap.id));
    assert.equal(new Set(ms.map((x) => base.master.memberCards.get(x.id)._characterID)).size, 5);
    assert.equal(new Set(ss.filter(Boolean)).size, ss.filter(Boolean).length);
    for (const g of goal === "mixed" ? ["just", "combo", "luck"] : [goal]) {
      const actual = E.trialEstimate(full.master, g, full.battle, result.deckChart.scoreId, ms, ss, justRate);
      const shown = goal === "mixed" ? result.deckChart.estimate.byGoal[g] : result.deckChart.estimate;
      assert.ok(Math.abs(actual.max - shown.max) < 1e-6, `${g} at ${justRate} must match the final slots`);
    }
  }
}
console.log("all cards: chart maximum and final lineup agree at 0/5/15/100% JUST");

async function checkReplay() {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const session = await require("./replay.js")();
  assert.ok(session, "run node test/fetch-replay.js before checking the trial worker");
  const S = require("../simulate.js");
  let reply;
  const context = vm.createContext({
    Engine: E, Simulate: { ...S, loadReplay: async () => session }, importScripts() {}, console,
    self: { postMessage: (data) => { reply = data; } },
    init: { type: "init", raw, lang: "_traditionalChinese", perPower: [], battle: base.battle, replay: {} },
    msg: {
      id: 1, scoreId: auto.deckChart.scoreId, justRate: base.justRate, targets: auto.targets,
      members: auto.slots.map((x) => base.members.find((o) => o.id === x.member.id)),
      snaps: auto.slots.map((x) => x.snap && base.snaps.find((o) => o.id === x.snap.id)),
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../worker.js"), "utf8"), context);
  vm.runInContext("self.onmessage({data: init})", context);
  await vm.runInContext("trialReplay(msg)", context);
  assert.equal(reply.type, "trialReplay", reply.message);
  assert.equal(reply.total, 128);
  assert.ok(reply.hits > 0 && reply.hits < reply.total, JSON.stringify(reply));
  context.msg.targets = { combo: 100000 };
  await vm.runInContext("trialReplay(msg)", context);
  assert.equal(reply.hits, 0);
}
checkReplay().catch((err) => { console.error(err); process.exitCode = 1; });
