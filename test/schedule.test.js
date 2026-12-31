// Exercise simultaneous releases, an event-only song, a regulation rollover,
// and background tabs without real timers or any dependence on today's date.
const assert = require("node:assert/strict");
const E = require("../engine.js");
const scope = require("../ui/schedule.js")(E);
const start = "2026/12/16 15:00:00", end = "2026/12/16 20:59:59";
const opens = +E.parseTime(start), closes = +E.parseTime(end);
const event = { _id: 11, _startAt: start, _endAt: end };
const m = { t: {
  MasterLiveMusic: [
    { _id: 1, _bandIDs: [2] }, { _id: 2, _bandIDs: [2], _startAt: start },
    { _id: 3, _bandIDs: [1], _startAt: start }, { _id: 4, _bandIDs: [2], _startAt: "2026/12/18 15:00:00" },
  ],
  MasterEvent: [event],
  MasterTryMusic: [{ _eventId: 11, _liveMusicId: 4 }],
  MasterChallengeMusic: [{ _eventId: 11, _liveMusicId: 3 }],
  MasterArenaSeason: [{ _id: 9, _startAt: start, _endAt: "2027/02/21 03:59:59" }],
  MasterArenaLeague: [{ _id: 2, _bandId: 2 }],
  MasterArenaLeagueRegulation: [
    { _id: 123, _leagueId: 2, _startAt: start, _endAt: "2026/12/17 03:59:59" },
    { _id: 124, _leagueId: 2, _startAt: "2026/12/17 04:00:00", _endAt: "2026/12/18 03:59:59" },
  ],
} };
const normal = { mode: "normal", objective: "score", scoreSong: 2 };
const opt = (mode) => ({ ...normal, mode });
const key = (time, s = normal) => scope.scope(m, s, event, new Date(time));
assert.deepEqual(scope.choices(m, normal, event, opens - 1), [1]);
assert.deepEqual(scope.choices(m, normal, event, opens), [3, 2, 1]);
assert.equal(scope.selected(m, normal, event, opens - 1), 0);
assert.equal(scope.selected(m, normal, event, opens), 2);
assert.equal(scope.selected(m, { ...normal, scoreSong: 999 }, event, opens), 0);
assert.deepEqual(scope.choices(m, opt("try"), event, opens), [4]);
assert.deepEqual(scope.choices(m, opt("challenge"), event, opens), [3]);
assert.notDeepEqual(key(opens - 1), key(opens));
for (const s of [{ ...normal, scoreSong: 1 }, opt("try"), opt("challenge"),
  { ...normal, objective: "points", skip: true, skipRank: 4 }]) {
  assert.deepEqual(key(opens - 1, s), key(opens, s));
}
for (const s of [{ ...normal, multi: true, multiSong: "saved", scoreSong: 1 }, { ...normal, scoreSong: 0 },
  { ...normal, objective: "points", skip: true, skipRank: 0 }]) {
  assert.notDeepEqual(key(opens - 1, s), key(opens, s));
}
const arena = { mode: "arena", arenaLeague: 2 };
assert.deepEqual(key(opens, arena), [11, 9, 123, true, [1, 2]]);
assert.deepEqual(key(closes, arena), key(opens, arena));
assert.deepEqual(key(closes + 1, arena), [11, 9, 123, false, [1, 2]]);
assert.deepEqual(key(+E.parseTime("2026/12/17 04:00:00"), arena), [11, 9, 124, false, [1, 2]]);

let timer, delay, visible, updates = 0, now = opens - 500;
const win = {
  setTimeout(fn, ms) { timer = fn; delay = ms; return 1; },
  clearTimeout() { timer = null; },
};
const doc = {
  addEventListener(name, fn) { assert.equal(name, "visibilitychange"); visible = fn; },
  removeEventListener(name, fn) { assert.equal(visible, fn); visible = null; },
};
const stop = scope.watch(m, () => updates++, win, doc, () => now);
assert.equal(delay, 500);
now++;
visible();
assert.equal(updates, 0);
assert.equal(delay, 499);
now = opens;
timer();
assert.equal(updates, 1, "one update even when multiple songs open together");
assert.equal(delay, closes + 1 - opens);
now = +E.parseTime("2026/12/17 08:00:00");
visible();
assert.equal(updates, 2, "one catch-up after multiple boundaries in a suspended tab");
visible();
assert.equal(updates, 2);
const late = timer;
stop();
assert.equal(visible, null);
assert.equal(timer, null);
now = opens;
late();
assert.equal(updates, 2, "a detached timer cannot refresh a different profile");
console.log("song selection, calendar boundaries, event eligibility, suspended and detached pages OK");
