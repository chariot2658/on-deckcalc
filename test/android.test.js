// No phone, browser, downloads or personal screenshots needed.
const assert = require("node:assert/strict");
const Android = require("../android.js");
const E = require("../engine.js");
const powers = { _performancePowerMax: 1000, _technicPowerMax: 2000, _visualPowerMax: 3000 };
const level = { _group: 1, _level: 40, _performanceRate: 10000, _technicRate: 10000, _visualRate: 10000 };
const member = {
  ...powers, _id: 12, _rarity: 3, _memberCardLevelGroup: 1, _memberCardAwakeGroup: 1,
  _memberCardRankGroup: 1, _liveSkillID: 1, _gekisouSkillID: 1,
};
const snap = { ...powers, _id: 12, _supportCardLevelGroup: 1, _supportCardRankGroup: 1 };
const m = E.buildMaster({
  MasterMemberCard: [member, { ...member, _id: 13, _performancePowerMax: 2000, _technicPowerMax: 1000 }],
  MasterMemberCardLevel: [level],
  MasterMemberCardLevelLimit: [{ _rarity: 3, _awakeCount: 1, _limitLevel: 40 }],
  MasterMemberCardRank: [{ _group: 1, _rank: 3, _leaderSkillLevel: 3, _performanceRate: 0, _technicRate: 0, _visualRate: 0 }],
  MasterLiveSkillEffect: [{ _liveSkillID: 1, _level: 5 }],
  MasterGekisouSkillEffect: [{ _gekisouSkillID: 1, _level: 4 }],
  MasterSupportCard: [snap, { ...snap, _id: 13 }],
  MasterSupportCardLevel: [level],
  MasterSupportCardRank: [{ _group: 1, _rank: 2, _limitLevel: 60 }],
});
const input = {
  kind: "member", level: 40, rank: 3, awake: 1, cap: 40, stats: [1000, 2000, 3000], total: 6000,
  leader: 3, skillLevel: 5, gekisouSkillLevel: 4,
};
const a = Android.match(m, input);
assert.equal(a.include, true);
assert.equal(a.id, 12);
for (const change of [{ total: 6001 }, { rank: 4 }, { skillLevel: null }, { cap: 30 }, { leader: 2 },
  { stats: [null, 2000, 3000] }, { gekisouSkillLevel: 5 }]) {
  assert.equal(Android.match(m, { ...input, ...change }).include, false);
}
const info = { kind: "snap", level: 40, rank: 2, cap: 60, stats: input.stats };
const refs = [{ id: 12, feat: [0, 0, 1] }, { id: 13, feat: [1, 0, 0] }];
const b = Android.match(m, info, refs, { feat: [0, 0, 1] });
assert.equal(b.id, 12);
assert.ok(b.include);
assert.ok(Android.match(m, { ...info, cap: null }, refs, { feat: [0, 0, 1] }).include);
assert.ok(!Android.match(m, { ...info, cap: 70 }, refs, { feat: [0, 0, 1] }).include);
assert.ok(!Android.match(m, info).include);
assert.ok(!Android.match(m, info, refs, { feat: [0.5, 0, 0.5] }).include);
assert.ok(!Android.match(m, { ...info, rank: 1 }, refs, { feat: [0, 0, 1] }).include);
const old = { members: { 12: { level: 10, guess: true, extra: 7 }, 8: { level: 20 } }, snaps: {}, player: { vipRank: 2 } };
const merged = Android.merge(m, old, [a, b, { ...a, include: false }]);
assert.equal(merged.added, 1);
assert.equal(merged.updated, 1);
assert.deepEqual(merged.roster.members[12], { level: 40, awake: 1, rank: 3, skillLevel: 5, gekisouSkillLevel: 4, extra: 7 });
assert.deepEqual(merged.roster.snaps[12], { level: 40, rank: 2 });
assert.equal(merged.roster.player, old.player);
assert.equal(merged.roster.members[8], old.members[8]);
assert.throws(() => Android.merge(m, old, [a, a]), /重複/);
assert.throws(() => Android.merge(m, old, [a, { ...b, level: 61 }]), /上限/);
assert.equal(old.members[12].level, 10);
const portable = Android.exportScan(m, "hk-tw-mo", [{ ...a, preview: "private" }, b, { ...b, include: false }]);
assert.equal(portable.cards.length, 2);
assert.ok(!JSON.stringify(portable).includes("private"));
assert.deepEqual(Android.merge(m, old, Android.importScan(m, "hk-tw-mo", portable)), merged);
assert.throws(() => Android.importScan(m, "jp", portable), /區服/);
assert.throws(() => Android.importScan(m, "hk-tw-mo", { ...portable, cards: [{ ...a, level: 999 }] }), /數值/);
assert.throws(() => Android.importScan(m, "hk-tw-mo", { ...portable, cards: [b, b] }), /重複/);

async function run() {
  const steps = [], read = [];
  const frame = (kind, sig) => ({ page: kind, card: { kind }, signature: btoa(sig) });
  const frames = [
    { page: "home" }, { page: "members" }, frame("member", "AAA"), frame("member", "ZZZ"),
    frame("member", "AAB"), { page: "members" }, { page: "home" },
    { page: "snaps" }, frame("snap", "AAA"), { page: "snap", unchanged: true },
    { page: "snaps" }, { page: "home" },
  ];
  await Android.scan({
    mode: "both", limit: 500, stopped: () => false,
    request: ({ action, ticket }) => {
      assert.equal(ticket, steps.length || undefined);
      steps.push(action);
      return { ticket: steps.length, ...frames.shift() };
    },
    onCard: (card) => read.push(card.kind),
  });
  assert.deepEqual(read, ["member", "member", "snap"]);
  assert.deepEqual(steps, ["read", "open", "open", "next", "next", "back", "back", "open", "open", "next", "back", "back"]);
  const oldTimer = global.setInterval, oldClear = global.clearInterval;
  let tick;
  try {
    const calls = [];
    global.setInterval = (fn) => { tick = fn; return 1; };
    global.clearInterval = () => { tick = null; };
    await Android.scan({
      mode: "snap", limit: 1, stopped: () => false,
      request: async ({ action }) => { calls.push(action); return frame("snap", "abc"); },
      onCard: () => tick(),
    });
    assert.deepEqual(calls, ["read", "keep"]);
    assert.equal(tick, null);
  } finally {
    global.setInterval = oldTimer;
    global.clearInterval = oldClear;
  }
  for (const limit of [1, 500]) {
    const calls = [];
    await Android.scan({
      mode: "member", limit, stopped: () => limit > 1 && calls.length >= 1,
      request: ({ action }) => { calls.push(action); return frame("member", "AAA"); },
      onCard: () => {},
    });
    assert.deepEqual(calls, ["read"]);
  }
  console.log("Android scan: matching, review, merge, navigation, cancellation and loop detection passed");
}
run().catch((e) => { console.error(e); process.exitCode = 1; });
