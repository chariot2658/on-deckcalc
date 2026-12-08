// Checks the deck power model against teams read from in-game screenshots (TW server, event 1, song 焚音打).
// Run: node test/power.test.js [path to moenotes-masterdata/hk-tw-mo]
const fs = require("fs");
const path = require("path");
const E = require("../engine.js");

const dir = process.argv[2] || path.join(__dirname, "..", "..", "moenotes-masterdata", "hk-tw-mo");
const raw = {};
for (const t of E.TABLES) raw[t] = JSON.parse(fs.readFileSync(path.join(dir, t + ".json"), "utf8"));
const m = E.buildMaster(raw, "_traditionalChinese");
const event = m.events.get(1);

// An empty character-rank field represents Lv1, including for the account-wide total rank bonus.
{
  const ranks = Object.fromEntries([...m.characters.values()].filter((c) => !c._isNonPlayable).map((c) => [c._id, 1]));
  ranks[1] = 11;
  const partial = E.makeContext(m, { characterRanks: { 1: 11 } }, null, [], [], "normal");
  const complete = E.makeContext(m, { characterRanks: ranks }, null, [], [], "normal");
  require("assert").strictEqual(partial.totalRank, Object.values(ranks).reduce((sum, rank) => sum + rank, 0));
  require("assert").strictEqual(partial.totalRank, complete.totalRank);
}

function power(team, player = {}, musicId = 100015, mode = "normal") {
  const members = team.map(([id, level]) => E.memberView(m, { id, level, awake: 1, rank: 1 }, player));
  const snaps = team.map(([, , sid, slv, srank]) => (sid ? E.snapView(m, { id: sid, level: slv, rank: srank || 1 }) : null));
  const ctx = E.makeContext(m, player, event._id, members, snaps.filter(Boolean), mode);
  return E.deckPower(m, members, snaps, E.musicView(m, musicId), ctx);
}

// Character ranks of 2026-10-02 (my_screenshots/my_player_ranks), as in presets/my-roster.json.
const ranks20261002 = {
  1: 9, 2: 6, 3: 6, 4: 6, 5: 5, 6: 7, 7: 7, 8: 7, 9: 7, 10: 9, 11: 8, 12: 6, 13: 8, 14: 7, 15: 6,
  16: 9, 17: 5, 18: 6, 19: 5, 20: 5, 21: 10, 22: 8, 23: 8, 24: 7, 25: 7,
};

// Exact: with character ranks and T.G.W CARD (VIP) rank 4 the model equals the game (results/IMG_0038, 夢現妄想世界).
{
  const team = [[32, 40, 56, 50], [59, 50, 63, 50], [60, 50, 60, 70, 3], [11, 30, 37, 40], [39, 40, 61, 70, 3]];
  const p = power(team, { vipRank: 4, characterRanks: ranks20261002 }, 100054);
  console.log("IMG_0038 (378423) model", p, "(exact)");
  require("assert").strictEqual(p, 378423);
}

// Exact: the same team after characters 9, 11 and 12 ranked up (results/IMG_0044, 378468; total rank 174 -> 177).
{
  const team = [[32, 40, 56, 50], [59, 50, 63, 50], [60, 50, 60, 70, 3], [11, 30, 37, 40], [39, 40, 61, 70, 3]];
  const p = power(team, { vipRank: 4, characterRanks: { ...ranks20261002, 9: 8, 11: 9, 12: 7 } }, 100054);
  console.log("IMG_0044 (378468) model", p, "(exact)");
  require("assert").strictEqual(p, 378468);
}

// Exact: a challenge live adds the event parameter bonus (type 2) to the power, which normal lives do not
// (results/IMG_0041, 夢我夢中 challenge deck, 244053; character ranks as synced from the browser on 2026-10-02).
{
  const ranks = { ...ranks20261002, 9: 8, 11: 9, 12: 7 };
  const team = [[11, 30, 61, 70, 3], [12, 30, 56, 50], [39, 40, 63, 50], [13, 30, 13, 50, 3], [15, 30, 37, 40]];
  const player = { vipRank: 4, characterRanks: ranks };
  const p = power(team, player, 100109, "challenge");
  console.log("IMG_0041 (244053) model", p, "(exact, challenge)", "without the parameter bonus", power(team, player, 100109));
  require("assert").strictEqual(p, 244053);
}

// Exact: a leader skill targeting a Gekisou mission type (宮永野乃花 Cute·Float: +72% Vis to 夢限大MewType and +18% Vis
// to Just-mission Gekisou skills; 2026-10-05 綜合力詳情 on 夢現妄想世界, 402409, 隊長技能 62796; ranks as synced that day).
{
  const player = {
    vipRank: 7,
    characterRanks: {
      1: 11, 2: 8, 3: 7, 4: 8, 5: 8, 6: 14, 7: 10, 8: 10, 9: 13, 10: 13, 11: 19, 12: 17, 13: 17, 14: 17, 15: 17,
      16: 10, 17: 6, 18: 6, 19: 6, 20: 5, 21: 12, 22: 9, 23: 9, 24: 10, 25: 9,
    },
    bandItems: { 205: 1, 303: 1 },
  };
  // [member id, level, awake, rank, snap id, snap level, snap rank]
  const team = [[11, 70, 5, 5, 61, 90, 5], [13, 70, 5, 5, 13, 70, 5], [62, 70, 3, 1, 63, 70, 3], [14, 70, 5, 5, 40, 70, 4],
    [15, 70, 5, 5, 62, 60, 2]];
  const members = team.map(([id, level, awake, rank]) => E.memberView(m, { id, level, awake, rank }, player));
  const snaps = team.map(([, , , , id, level, rank]) => E.snapView(m, { id, level, rank }));
  const ctx = E.makeContext(m, player, null, members, snaps);
  const p = E.deckPower(m, members, snaps, E.musicView(m, 100054), ctx);
  console.log("Cute·Float leader (402409) model", p, "(exact)");
  require("assert").strictEqual(p, 402409);
}

// Older screenshots, taken with lower character ranks than recorded; no account bonuses, so the ratio is the gap.
// [member id, level, snap id, snap level, snap rank]; slot 2 (index 2) is the leader.
const cases = [
  {
    name: "IMG_0017 (107679)",
    shown: 107679,
    team: [[12, 1, 32, 40], [11, 1, 46, 40], [39, 40, 37, 40], [13, 1, 60, 50], [15, 1, 54, 50]],
  },
  {
    name: "IMG_0020 (135778)",
    shown: 135778,
    team: [[12, 30, 14, 1], [11, 30, 61, 1], [39, 40, 37, 40], [13, 30, 36, 1], [15, 30, 54, 50]],
  },
];
for (const c of cases) {
  const p = power(c.team);
  console.log(c.name, "model", p, "shown", c.shown, "ratio", (c.shown / p).toFixed(4));
}
