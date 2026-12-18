// Display ranking metrics in player units, never the large packed search key.
const assert = require("node:assert/strict");
const createComparison = require("../ui/comparison.js");
const members = [1, 2, 3, 4, 5].map((id) => ({ id }));
const snaps = [{ id: 8 }, { id: 2 }, null, null, null];
const cards = new Map([...members, { id: 6 }].map(({ id }) => [id, { id, _characterID: id === 6 ? 2 : id }]));
const c = createComparison({
  esc: (s) => String(s).replaceAll("<", "&lt;"), state: { master: { memberCards: cards, snaps: cards } },
  memberTitle: (v) => "卡 " + v.id, snapTitle: () => "", cardName: (v) => "<成員>" + v.id,
  musicTitle: () => "<歌>", DIFF_NAMES: { hard: "HARD" }, RANK_LABEL: { 3: "C", 4: "B", 5: "A" },
});
const out = { input: { objective: "points", cpValue: 2 } };
const a = {
  members, snaps, chart: { musicId: 5, scoreId: 54, difficulty: "hard", level: 23 },
  score: 9e9, estScore: 120, points: 100, expectedPoints: 100.4, expectedItems: 99.45, cp: 11, cpPoints: 22,
  pointBonus: 1700, itemBonus: 400, displayPower: 98, baseScore: 90, rank: 3, greatScore: 9, accuracy: 0.9,
};
const b = {
  ...a, expectedPoints: 113.2, cp: 0, cpPoints: 0, displayPower: 100, expectedItems: 70.3, itemBonus: 360,
  chart: { ...a.chart, scoreId: 56 },
};
assert.equal(c.outcome(a, out).value, 122.4);
assert.match(c.explain(a, b, out, "#1", "#2"), /9\.2 pt.*CP.*譜面不同/);
assert.match(c.table(a, b, out, "#1", "#2"), /122\.4 pt.*113\.2 pt.*\+9\.2 pt/s);
const items = { input: { objective: "items", perMinute: { overhead: 10 } } };
const slow = { ...a, minutes: 2 };
const quick = { ...b, minutes: 1 };
assert.equal(c.outcome(quick, items).value, 70.3);
assert.match(c.explain(slow, quick, items, "甲", "乙"), /乙 的每分鐘道具.*用時較短/);
assert.match(c.table(slow, quick, items, "甲", "乙"), /每場秒數.*120.*60.*每場收益.*99\.45 道具/s);
const score = { input: { objective: "score", multi: {} } };
const paired = { ...a, sim: { mean: 500 }, simPay: { value: 670, score: 900 } };
assert.match(c.explain({ ...a, sim: { mean: 512.5 } }, null, score, "#1"), /461 分/);
assert.equal(c.outcome(paired, score).value, 670, "saved comparisons use common samples, not the later preview");
assert.equal(c.outcome({ ...a, sim: { mean: 500 } }, score).value, 450);
assert.equal(c.outcome({ ...a, score: 120.89 }, score).value, 120.89);
// The displayed gap is the two integer estimates plus the difference
// between the corrections, including when the replay reverses the ranking.
const first = { ...a, baseScore: 851892, estScore: 993905, accuracy: 1, sim: { mean: 986618.7 } };
const second = { ...a, baseScore: 851710, estScore: 993693, accuracy: 1, sim: { mean: 986483.2 } };
assert.match(c.explain(first, second, score, "#1", "#2"), /多 136 分.*多 182 分.*多 30 分.*縮小 76 分/);
assert.match(c.table(first, second, score, "#1", "#2"), /回放與估分差<\/th><td>−7,286<\/td><td>−7,210<\/td><td>−76/);
assert.match(c.table(second, first, score, "#2", "#1"), /回放與估分差.*\+76/s);
assert.match(c.explain({ ...first, estScore: 993600 }, second, score, "甲", "乙"), /甲 落後 93 分，回放後反超/);
assert.match(c.explain({ ...first, estScore: second.estScore }, second, score, "甲", "乙"), /搜尋估分相同，回放後由 甲 領先/);
assert.match(c.explain({ ...first, estScore: second.estScore + 1 }, second, score, "甲", "乙"), /增加 135 分/);
assert.match(c.table(paired, a, score, "甲", "乙"), /回放與估分差<\/th><td>\+550<\/td><td>—<\/td><td>—/);
assert.doesNotMatch(c.table(first, second, out, "甲", "乙"), /回放與估分差/);
assert.doesNotMatch(c.table(a, b, score, "甲", "乙"), /回放與估分差/);
// Without a WASM replay, saved simPay is just a fractional estimate.
const offline = { ...score, saved: true, simulated: false };
const estA = { ...a, score: 120.9, estScore: 120, simPay: { value: 120.9 } };
const estB = { ...b, score: 119.1, estScore: 119, simPay: { value: 119.1 } };
assert.equal(c.outcome(estA, offline).shown, 120);
assert.equal(c.outcome(estA, offline).correction, null);
assert.match(c.table(estA, estB, offline, "甲", "乙"), /激奏分數<\/th><td>120<\/td><td>119<\/td><td>\+1/);
assert.doesNotMatch(c.table(estA, estB, offline, "甲", "乙"), /回放與估分差/);
assert.doesNotMatch(c.explain(estA, estB, offline, "甲", "乙"), /回放/);
assert.equal(c.outcome(estA, { ...offline, simulated: true }).correction, 1);
const pay = { ...a, simPay: { value: 1111111111, score: 400, cp: 4.1, items: 43, points: 123.5, rankDist: [[3, 0.2], [4, 0.8]] } };
const v = c.outcome(pay, out);
assert.equal(v.value, 131.7);
assert.equal(v.score, 360);
assert.equal(v.rank, 4);
assert.equal(c.outcome(pay, items).items, 43);
assert.match(c.table(pay, a, out, "左", "右"), /B 以上機率.*80%.*0%.*80 個百分點/s);
const moved = { ...a, members: [members[1], members[0], ...members.slice(2)], snaps: [snaps[1], snaps[0], null, null, null] };
assert.deepEqual(c.formation(moved, a), { sameLeader: true, members: 0, snaps: 0, changes: [] });
const switched = { ...a, members: [members[0], members[2], { id: 6 }, members[3], members[4]], snaps: [null, null, snaps[1], null, { id: 8 }] };
const changes = c.formation(a, switched);
assert.equal(changes.sameLeader, false);
assert.equal(changes.members, 1);
assert.equal(changes.snaps, 2);
assert.equal(changes.changes.find((p) => p.i === 1).j, 2, "alternate card of same character");
const html = c.table(a, switched, out, "甲", "乙");
assert.match(html, /隊長不同.*更換 1 張成員卡.*2 處快照不同/);
assert.doesNotMatch(html, /<成員>|<歌>|undefined|NaN|Infinity|9,000,000,000/);
assert.match(html, /&lt;成員>/);
assert.doesNotMatch(c.table({ ...a, chart: null, skip: true }, { ...b, chart: null, skip: true }, out, "甲", "乙"), /預估分數|歌曲與難度/);
console.log("comparison objective units, CP, time, replay ranking, leader, snap assignment and escaping OK");
