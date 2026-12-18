// Differential check for a support skill refactor. Pass a previous engine.js with its sibling modules.
// node test/compare-support.js .speed/previous/engine.js
const assert = require("node:assert/strict");
const path = require("node:path");
const E = require("../engine.js");
assert.ok(process.argv[2], "Pass the path to the reference engine.js");
const reference = require(path.resolve(process.argv[2]));
assert.notEqual(reference, E, "The reference must be a separate copy");

const root = path.resolve(__dirname, "../..");
const raw = Object.fromEntries(E.TABLES.map((name) =>
  [name, require(path.join(root, "moenotes-masterdata/hk-tw-mo", name + ".json"))]));
const m = E.buildMaster(raw, "_traditionalChinese");
const battle = E.battleFromMusicData(require("./music-data.js")(root));
const members = m.t.MasterMemberCard.map((c) => E.memberView(m, { id: c._id, level: 1, rank: 1, awake: 0 }, {}));
assert.ok(members.every(Boolean));
const pairs = [];
let profile = null;
for (const card of m.t.MasterSupportCard) {
  for (let rank = 1; rank <= 5; rank++) {
    const snap = E.snapView(m, { id: card._id, level: 1, rank });
    assert.ok(snap);
    // Each skill reads the member condition at its highest level, and requires a Gekisou skill.
    const classes = new Map();
    for (const v of members) {
      const hits = snap.gekisouSupportSkills.map(([id]) =>
        Number(reference.gekisouSupportMatch(m, v, id, m.gekisouSupportSkillMaxLevel.get(id) || 1)));
      classes.set(v.gekisouSkillId ? "active:" + hits.join(",") : "inactive", v);
      if (!profile) profile = E.deckJustProfile(m, [v], [snap]);
    }
    for (const member of classes.values()) pairs.push({ member, snap, rank });
  }
}
assert.ok(profile && battle.byScore.size);
let checked = 0;
for (const [place, just, windows] of [[1, 0, null], [[1, 2, 3, 4, 5], 0.5, null], [3, 0.5, profile], [5, 1, null]]) {
  const oldRates = reference.battleRates(battle, place, just, windows);
  const rates = E.battleRates(battle, place, just, windows);
  for (const { member, snap, rank } of pairs) {
    for (const sid of battle.byScore.keys()) {
      const before = reference.gekisouSupportTerms(m, battle, oldRates, member, snap, sid);
      const after = E.gekisouSupportTerms(m, battle, rates, member, snap, sid);
      assert.deepEqual(after, before, `member ${member.id}, snap ${snap.id} rank ${rank}, chart ${sid}, place ${place}, JUST ${just}`);
      checked++;
    }
  }
}
console.log({ members: members.length, snaps: m.t.MasterSupportCard.length, charts: battle.byScore.size, pairs: pairs.length, checked });
