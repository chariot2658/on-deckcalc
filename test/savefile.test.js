/* Synthetic fixtures only: no game key or personal saves. node test/savefile.test.js */
const assert = require("node:assert/strict");
const { gzipSync } = require("node:zlib");
const F = require("../savefile");
const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("hex");
// Rijndael-256 CBC fixture produced by the independent Python implementation.
const fixture = Buffer.from("0000000000000000000000000000000000000000000000000000000000000000202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f586ef0f85b8b880a35031c6ea56fc0d1fdc442dcfef7bb795ed9f96c559fa4952c64b76d9119d0d731629b744b636b1544ce8a827a582e7d204593fd3e8f7adfd155372994dd87605c1189403e7c7bf7d1f71508a6e3208af9665b23aa7726d4929ab7aa2f62ded9f6dea1ede4f39deb36fbd0b4a0f0ebb8b0a9fc569befaba9", "hex");
const m = {
  memberCards: new Map([[1, { _rarity: 4, _memberCardLevelGroup: 7, _memberCardAwakeGroup: 2, _liveSkillID: 3, _gekisouSkillID: 4 }]]),
  snaps: new Map([[2, { _supportCardLevelGroup: 8, _supportCardRankGroup: 9 }]]),
  characters: new Map([[1, {}], [2, {}]]),
  t: {
    MasterMemberCardLevel: [{ _group: 7, _level: 1, _exp: 0 }, { _group: 7, _level: 2, _exp: 70 }, { _group: 7, _level: 3, _exp: 150 }],
    MasterSupportCardLevel: [{ _group: 8, _level: 1, _exp: 0 }, { _group: 8, _level: 2, _exp: 70 }],
    MasterMemberCardAwake: [{ _group: 2, _awakeCount: 1 }, { _group: 2, _awakeCount: 2 }],
    MasterCharacterRank: [{ _rank: 1, _exp: 0 }, { _rank: 2, _exp: 1 }],
    MasterBandItem: [{ _id: 101 }, { _id: 102 }],
  },
  levelLimit: new Map([["4:2", 3], ["4:1", 2]]), supportRank: new Map([["9:3", { _limitLevel: 2 }]]),
  liveSkillMaxLevel: new Map([[3, 5]]), gekisouSkillMaxLevel: new Map([[4, 5]]), bandItemEffects: new Map([["101:2", []]]),
};
const player = () => ({ _profileId: "9223372036854775807", _name: "<test>",
  _memberCards: [{ _masterId: "1", _exp: 150, _awakeCount: 2, _rank: 4, _liveSkillLevel: 5, _performanceSkillLevel: 3 }],
  _supportCards: [{ _masterId: 2, _exp: 70, _rank: 3 }],
  _characters: [{ _masterId: 1, _exp: 1 }], _bandItems: [{ _masterId: 101, _level: 2 }] });
(async () => {
  const decoded = await F.decode(fixture, key);
  assert.equal(decoded._profileId, "123");
  await assert.rejects(F.decode(fixture, "ff".repeat(32)), /金鑰|損壞/);
  await assert.rejects(F.decode(fixture.subarray(0, fixture.length - 1), key), /長度/);
  assert.throws(() => F.hexKey("invalid"));
  for (const bytes of [Buffer.from(JSON.stringify(player())), gzipSync(JSON.stringify({ _player: player() }))]) {
    const p = await F.decode(bytes, "");
    const out = F.mapPlayer(p, m);
    assert.deepEqual(out.issues, []);
    assert.deepEqual(out.members[1], { level: 3, awake: 2, rank: 4, skillLevel: 5, gekisouSkillLevel: 3 });
    assert.deepEqual(out.snaps[2], { level: 2, rank: 3 });
    assert.deepEqual(out.characterRanks, { 1: 2, 2: 1 });
    assert.deepEqual(out.bandItems, { 101: 2, 102: 0 });
    assert.equal(out.profileId, "9223372036854775807");
  }
  const long = await F.decode(Buffer.from('{"_profileId":9223372036854775807,"_memberCards":[],"_supportCards":[]}'), "");
  assert.equal(long._profileId, "9223372036854775807");
  for (const change of [p => p._memberCards.push(p._memberCards[0]), p => p._memberCards[0]._masterId = 999,
    p => p._memberCards[0]._exp = -1, p => p._memberCards[0]._liveSkillLevel = 6,
    p => p._supportCards[0]._rank = 1, p => p._bandItems[0]._level = 3]) {
    const p = player(); change(p); assert.ok(F.mapPlayer(p, m).issues.length);
  }
  const missing = player(); delete missing._characters;
  assert.throws(() => F.mapPlayer(missing, m), /缺少/);
  await assert.rejects(F.decode(Buffer.from("null"), ""));
  await assert.rejects(F.decode(Buffer.from('{"settings":true}'), ""), /玩家/);
  await assert.rejects(F.decode(new Uint8Array(F.MAX_BYTES + 1), ""), /32 MiB/);
  console.log("savefile: decoding, gzip, int64 IDs, mapping and invalid inputs passed");
})().catch((e) => { console.error(e); process.exitCode = 1; });
