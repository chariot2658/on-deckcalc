const assert = require("node:assert/strict");
const { cases, matrix, stress, command, compare, summarize, checkSmoke } = require("./performance.js");

function args(name, smoke = false) {
  return command(cases.find(([id]) => id === name), { smoke });
}
assert.equal(new Set(cases.map(([name]) => name)).size, cases.length);
// The visible Mode × Objective × Play style combinations. Score on
// challenge/try and arena use the fixed play style, with no selector.
const covered = new Set();
assert.equal(new Set(matrix.map(([name]) => name)).size, 30);
const paths = new Set();
for (const test of matrix) {
  const flags = command(test, { matrix: true });
  const has = (key) => flags.includes("--" + key);
  const value = (key) => flags.find((s) => s.startsWith("--" + key + "="))?.split("=")[1];
  const mode = value("arena") ? "arena" : value("mode") || "normal";
  const objective = has("score") ? "score" : has("items") ? "items" : "points";
  const skip = value("skip") !== undefined;
  const style = skip ? "skip" : has("solo") ? "solo" : "multi";
  assert.equal(has("plan"), mode === "normal" && objective === "points" && !skip);
  assert.equal(test[1], mode === "try" ? 8 : 9);
  assert.equal(value("search-mode"), "fast");
  assert.equal(value("difficulties"), "hard");
  assert.equal(require("node:path").basename(value("roster")), "my-roster.json");
  assert.equal(command(test, { matrix: true, all: true }).some((a) => a.startsWith("--roster=")), false);
  assert.ok(!has("random") || objective !== "score");
  assert.ok(!skip || ["0", "7"].includes(value("skip")));
  const path = skip ? value("skip") : has("random") ? "random" : has("pick") ? "pick" : style;
  paths.add([mode, objective, path].join("/"));
  covered.add([mode, objective, style].join("/"));
}
assert.equal(paths.size, 30);
const expected = ["arena/score/multi"];
for (const mode of ["normal", "try", "challenge"]) {
  for (const obj of ["points", "items", "score"]) {
    expected.push(mode + "/" + obj + "/solo");
    if (obj !== "score") expected.push(mode + "/" + obj + "/skip");
    if (mode === "normal") expected.push(mode + "/" + obj + "/multi");
  }
}
assert.deepEqual(covered, new Set(expected));
const publicRoom = command(stress.find(([id]) => id === "e9-saved-all"), {});
const privateRoom = command(stress.find(([id]) => id === "e9-pick-all"), {});
assert.deepEqual(privateRoom.filter((x) => x !== "--pick"), publicRoom);
assert.ok(publicRoom.includes("--max-rss-mb=3500") && publicRoom.includes("--plan"));
assert.ok(!publicRoom.some((x) => /^--(songs=|difficulties=|pick|solo|random)/.test(x)));
for (const smoke of [true, false]) {
  const solo = (name) => args(name, smoke).filter((s) => !s.startsWith("--event="));
  assert.deepEqual(solo("e8-solo"), solo("e9-solo"));
  const flags = solo("e9-solo");
  for (const flag of ["--plan", "--solo", "--repeat", "--search-mode=fast"]) assert.ok(flags.includes(flag));
  const songs = flags.find((s) => s.startsWith("--songs="));
  if (smoke) assert.ok(songs.split(",").length > 4);
  else assert.equal(songs, undefined);
}

const sample = (total) => ({
  fixture: { request: "same" }, output: ["challenge", "main"],
  work: { main: { evaluated: 100, runs: 10 }, cp: { replays: 10 } },
  times: { total, "main.search": 4000, cp: 1000, repeat: 1 },
});
const baseline = summarize([10000, 19000, 9000].map(sample));
assert.equal(baseline.times.total, 10000);
assert.equal(summarize([9000, 10000].map(sample)).times.total, 9500);
const check = (next) => compare({ test: baseline }, { test: next });
assert.deepEqual(check(sample(12500)), []);
assert.deepEqual(check(sample(8000)), []);
const withPeak = (peakMB) => ({ ...sample(10000), peakMB });
assert.equal(summarize([withPeak(900), withPeak(1100)]).peakMB, 1100);
assert.match(compare({ test: withPeak(1000) }, { test: withPeak(1300) })[0], /RSS/);
assert.match(check(sample(12501))[0], /total/);
const slow = sample(10000);
slow.times["main.search"] = 5100;
slow.times.cp = 1400; // below the absolute margin
slow.work.main.evaluated = 110;
slow.work.cp.replays = 12;
assert.deepEqual(check(slow), ["test cp.replays 10 → 12", "test main.search 4000 → 5100 ms"]);
const changed = sample(10000);
changed.output[0] = "different";
assert.match(check(changed)[0], /完整結果/);
assert.throws(() => summarize([baseline, changed]), /重跑不一致/);
changed.fixture.request = "different";
assert.throws(() => check(changed), /重建基準/);
assert.throws(() => compare({ test: baseline }, {}), /情境不同/);
const row = { fixture: { eventId: 9 }, work: {
  main: { songs: 6, evaluated: 335, replays: 16, runs: 0 },
  cp: { songs: 0, evaluated: 550, replays: 18, runs: 0 },
} };
checkSmoke("e9-solo", row);
row.work.cp.evaluated = 700;
assert.throws(() => checkSmoke("e9-solo", row), /cp.evaluated/);
row.work.main.songs = 5;
assert.throws(() => checkSmoke("e9-solo", row), /曲數/);
console.log("效能情境、重跑、結果核對與退步門檻通過");
