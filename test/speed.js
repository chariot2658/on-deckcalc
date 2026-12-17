// Saved-deck or private-room benchmark, including replay preparation and simulation; --helpers uses real Node worker threads.
// node test/speed.js [--all] [--score] [--fixed] [--breaks=2] [--repeat] [--helpers] [--quick] [--check-cache]
//   [--search-mode=fast|standard|precise] [--helper-count=6] [--changed] [--data-root=path] [--roster=path] [--engine=path] [--worker=path] [--simulate=path] [--simworker=path] [--out=path] [--compare=path]
//   [--songs=100003,100094,100087] [--max-level=27] [--difficulties=hard,expert] [--now=2026-10-18T00:00:00Z]
// --pick tests a private room (optional --songs=...) instead of saved formations.
// --fixture=path writes the init/request (tagged Map/Set JSON) for a browser test instead of running it.
// --out saves the complete result (without timings) for an exact before/after comparison.
// --max-rss-mb=8000 runs in a monitored thread and stops the benchmark if sampled process RSS exceeds 8000 MB.
// --changed also compares a recalculation at 98% Perfect (saved as <out>.changed); use node --cpu-prof for profiles.
// --data-root pins moenotes-masterdata/hk-tw-mo, data/music-data.json and data/replay, including helper workers.
// --baseline skips the new candidate guarantees when measuring an older --worker/--engine implementation.
const fs = require("fs");
const path = require("path");
const loadMusicData = require("./music-data.js");
const vm = require("vm");
const crypto = require("crypto");
const assert = require("assert");
const { Worker } = require("worker_threads");
const loadReplay = require("./replay.js");
const args = process.argv.slice(2);
const pick = args.includes("--pick");
const option = (name) => (args.find((a) => a.startsWith(`--${name}=`)) || "").slice(name.length + 3);
if (args.some((arg) => arg.startsWith("--max-rss-mb="))) {
  // Keep the monitor responsive during synchronous searches, including the no-helper fallback.
  const limit = Number(option("max-rss-mb"));
  assert.ok(Number.isFinite(limit) && limit > 0, "--max-rss-mb must be a positive number");
  const runner = new Worker(__filename, { argv: args.filter((arg) => !arg.startsWith("--max-rss-mb=")) });
  let peak = 0;
  let exceeded = false;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage.rss());
    if (peak > limit * 1e6) {
      exceeded = true;
      clearInterval(timer);
      console.error(`Stopping benchmark, process RSS exceeded ${limit} MB`);
      runner.terminate();
    }
  }, 250);
  runner.on("exit", (code) => {
    clearInterval(timer);
    console.log("sampled peak RSS (MB)", Math.ceil(peak / 1e6));
    process.exitCode = exceeded ? 1 : code;
  });
  return;
}
const E = require(path.resolve(option("engine") || path.join(__dirname, "../engine.js")));
const S = require(path.resolve(option("simulate") || path.join(__dirname, "../simulate.js")));
const root = path.resolve(option("data-root") || path.join(__dirname, "../.."));
const raw = {};
for (const t of E.TABLES) raw[t] = JSON.parse(fs.readFileSync(path.join(root, "moenotes-masterdata/hk-tw-mo", t + ".json"), "utf8"));
const md = loadMusicData(root);
const rosterFile = path.join(__dirname, "../presets/browser-roster-hk-tw-mo.json");
const roster = JSON.parse(fs.readFileSync(option("roster") || (fs.existsSync(rosterFile) ? rosterFile : path.join(__dirname, "../presets/my-roster.json")), "utf8"));
const master = E.buildMaster(raw, "_traditionalChinese");
const all = args.includes("--all");
const members = all ? master.t.MasterMemberCard.map((c) => {
  const L = E.memberLimits(master, c);
  return { id: c._id, level: L.limit(L.maxAwake), awake: L.maxAwake, rank: 1,
    skillLevel: master.liveSkillMaxLevel.get(c._liveSkillID) || 1, gekisouSkillLevel: 5 };
}) : roster.members;
const snaps = all ? master.t.MasterSupportCard.map((s) => ({ id: s._id, level: E.snapLimit(master, s, 5), rank: 5 })) : roster.snaps;

(async () => {
  const replay = await loadReplay(path.join(root, "data/replay"));
  if (!replay) throw new Error("Missing replay: run node test/fetch-replay.js");
  let result;
  let stage;
  let stageStart;
  let pass = "first";
  const stages = {};
  const finishStage = () => {
    if (stageStart !== undefined) {
      stages[stage] = (stages[stage] || 0) + Date.now() - stageStart;
      stageStart = undefined;
    }
  };
  let failedSearch = false;
  const failType = option("fail-task") || (args.includes("--fail-search") ? "search" : null);
  const context = vm.createContext({
    Engine: { ...E, search(input) {
      const out = E.search(input);
      console.log("search", input.musicIds.length, "songs", input.multi.pickSong ? "individual" : "random", out.stats);
      return out;
    } },
    Simulate: { ...S, loadReplay: async () => replay },
    importScripts() {}, console,
    Worker: args.includes("--helpers") ? class {
      constructor() {
        this.worker = new Worker(path.join(__dirname, "speed-helper.js"), { workerData: {
          engine: option("engine"), simulate: option("simulate"), simworker: option("simworker"), replayDir: path.join(root, "data/replay"),
        } });
        this.worker.on("message", (data) => {
          if (data.type === "done" && this.query) {
            console.log("search", this.query, data.out.stats);
            this.query = null;
          }
          if (this.onmessage) this.onmessage({ data });
        });
        this.worker.on("error", (err) => this.onerror && this.onerror(err));
      }
      postMessage(msg) {
        if (msg.type === "search") this.query = `${msg.input.musicIds.length} songs ${msg.input.multi.pickSong ? "individual" : "random"}`;
        if (msg.type === failType && !failedSearch) {
          failedSearch = true;
          throw new Error("injected " + msg.type + " helper failure");
        }
        this.worker.postMessage(msg);
      }
      terminate() { this.worker.terminate(); }
    } : undefined,
    self: { navigator: { hardwareConcurrency: Number(option("helper-count") || 6) + 1 }, postMessage(msg) {
      if (msg.type === "error") throw new Error(msg.message);
      if (msg.type === (pick ? "result" : "saved")) {
        result = msg;
        finishStage();
        console.log("stages", pass, stages);
      }
      if (msg.type === "progress" && msg.stage !== stage) {
        finishStage();
        console.log("stage", stage = msg.stage);
        stageStart = Date.now();
      }
    } },
  });
  vm.runInContext(fs.readFileSync(option("worker") || path.join(__dirname, "../worker.js"), "utf8"), context);
  context.init = { type: "init", raw, lang: "_traditionalChinese", perPower: [...E.perPowerFromMusicData(md)],
    lengths: [...E.chartLengthsFromMusicData(md)], skillWeights: E.skillWeightsFromMusicData(md), battle: E.battleFromMusicData(md),
    replay: { musicDataUrl: "local", pointer: md.replay } };
  context.init.skillWeights.byScore = [...context.init.skillWeights.byScore];
  vm.runInContext("self.onmessage({data: init})", context);
  context.msg = { type: "saved", id: 1, eventId: 2, now: option("now") || "2026-10-12T00:00:00Z", input: {
    mode: "normal", objective: args.includes("--score") ? "score" : "points", members, snaps, player: roster.player,
    maxLevel: Number(option("max-level") || 40), boosts: 3, difficulties: option("difficulties") ? option("difficulties").split(",") : ["easy", "normal", "hard", "expert"],
    accuracy: { perfectRate: 1, breaks: Number(option("breaks") || 0) },
    multi: { players: 5, auto: !args.includes("--fixed"), othersScore: 4 * 5e6, gekisouRank: 3, justRate: 0.5 },
  } };
  if (pick) {
    context.msg.type = "search";
    context.msg.input.multi.pickSong = true;
    context.msg.input.compareSongs = true;
  }
  if (option("search-mode")) {
    assert.equal(E.searchBudget(option("search-mode")).id, option("search-mode"), "unknown --search-mode");
    context.msg.input.searchMode = option("search-mode");
  }
  if (args.includes("--quick")) {
    context.msg.input.members = members.slice(0, 14);
    context.msg.input.snaps = snaps.slice(0, 8);
    context.msg.input.musicIds = E.gekisouSongGroups({ ...context.msg.input, master, battle: context.init.battle,
      perPowerByScore: E.perPowerFromMusicData(md), now: new Date(context.msg.now) }).map((g) => g.musicIds[0]);
  }
  if (option("songs")) context.msg.input.musicIds = option("songs").split(",").map(Number);
  console.log("fixture", { node: process.version, members: context.msg.input.members.length, snaps: context.msg.input.snaps.length,
    objective: context.msg.input.objective, helpers: args.includes("--helpers") ? context.self.navigator.hardwareConcurrency - 1 : 0,
    master: crypto.createHash("sha256").update(JSON.stringify(raw)).digest("hex"),
    musicData: crypto.createHash("sha256").update(JSON.stringify(md)).digest("hex"),
    roster: crypto.createHash("sha256").update(JSON.stringify(roster)).digest("hex"), input: { ...context.msg.input, members: undefined, snaps: undefined, player: undefined } });
  if (option("fixture")) {
    fs.writeFileSync(option("fixture"), JSON.stringify({ init: context.init, msg: context.msg }, (_, v) =>
      v instanceof Map ? { mapEntries: [...v] } : v instanceof Set ? { setValues: [...v] } : ArrayBuffer.isView(v) ? [...v] : v));
    return;
  }
  const recalc = (label) => {
    pass = label;
    stage = "prepare";
    stageStart = Date.now();
    for (const k of Object.keys(stages)) delete stages[k];
    return vm.runInContext(pick ? "search(msg)" : "savedDecks(msg)", context);
  };
  const checkSongWinners = () => {
    if (!pick || context.msg.input.objective !== "score" || args.includes("--baseline")) return;
    const score = (d) => d.sim.mean * d.accuracy;
    const memberKey = (d) => d.members.map((v) => v.id).sort().join(",");
    const overall = new Map(result.results.map((d) => [memberKey(d), d]));
    assert.equal(overall.size, result.results.length, "one overall result per member set");
    for (const d of result.results) {
      const id = d.chart.musicId;
      const bySong = result.songs.find((row) => row.chart.musicId === id);
      assert.ok(bySong?.sim && score(bySong) >= score(d), "the song winner must cover every replay on " + id);
      // The song winner can be an even stronger overall result on another song.
      if (score(bySong) > score(d)) {
        const best = overall.get(memberKey(bySong));
        assert.ok(best && score(best) >= score(bySong), "a stronger song winner must also rank overall");
      }
    }
  };
  await recalc("first");
  if (!result || result.error) throw new Error(JSON.stringify(result));
  if (failType) assert.ok(failedSearch, "expected a helper task of type " + failType);
  if (pick) {
    assert.ok(!result.random && result.results.length > 0);
    assert.ok(!result.snapError && !result.rewardError && !result.scoreError);
    assert.ok(result.results.every((d) => d.sim?.scores.length && Number.isFinite(d.sim.mean)));
    checkSongWinners();
  }
  for (const s of pick || args.includes("--baseline") ? [] : result.songs) {
    assert.ok(s.best.simPay.value >= s.saved.simPay.value, "per-song best must include the saved formation at identical samples");
    if (s.all) assert.ok(s.best.simPay.value >= s.all.value, "per-song best must include the universal formation");
    const group = result.groups.find((g) => g.type === s.type);
    for (const d of [s.saved, s.best]) {
      assert.strictEqual(d.chart.musicId, s.musicId);
      assert.ok(context.msg.input.difficulties.includes(d.chart.difficulty));
      assert.ok(d.chart.level <= context.msg.input.maxLevel);
      assert.ok(Number.isFinite(d.simPay.value));
    }
    assert.strictEqual(JSON.stringify(s.saved.members), JSON.stringify(group.deck.members), "song difficulty changes must retain the saved formation");
    assert.strictEqual(JSON.stringify(s.saved.snaps), JSON.stringify(group.deck.snaps));
  }
  console.log("total", result.stats);
  const withoutStats = (out) => { const { stats, ...rest } = out; return JSON.stringify(rest); };
  const json = withoutStats(result);
  console.log("sha256", crypto.createHash("sha256").update(json).digest("hex"));
  if (option("out")) fs.writeFileSync(option("out"), json);
  const compare = (actual, file) => {
    const expected = fs.readFileSync(file, "utf8");
    if (actual === expected) return;
    let i = 0;
    while (actual[i] === expected[i]) i++;
    throw new Error(`Result differs from ${file} at character ${i + 1}`);
  };
  if (option("compare")) compare(json, option("compare"));
  if (args.includes("--repeat") || args.includes("--check-cache")) {
    await recalc("repeat");
    console.log("repeat", result.stats);
    assert.strictEqual(withoutStats(result), json, "cached output must be exactly identical");
    if (pick) assert.ok(result.stats.cached, "repeat must reuse the search");
    else assert.strictEqual(result.stats.runs, 0, "repeat must reuse every replay sample");
  }
  if (args.includes("--changed")) {
    context.msg.input.accuracy.perfectRate = 0.98;
    await recalc("changed accuracy");
    checkSongWinners();
    assert.ok(!result.stats.cached, "changed accuracy must recalculate");
    console.log("changed", result.stats);
    if (option("out")) fs.writeFileSync(option("out") + ".changed", withoutStats(result));
    if (option("compare")) compare(withoutStats(result), option("compare") + ".changed");
    context.msg.input.accuracy.perfectRate = 1;
  }
  if (args.includes("--check-cache")) {
    const originalId = context.msg.id;
    const originalNow = context.msg.now;
    context.msg.id++;
    context.msg.now = new Date(new Date(originalNow).getTime() + 1000).toISOString();
    await recalc("cache clock");
    assert.strictEqual(result.id, context.msg.id, "cached replies must carry the new request ID");
    assert.ok(result.stats.cached, "a later click with the same playable charts must hit the result cache");
    context.msg.id = originalId;
    context.msg.now = originalNow;
    for (const [obj, key, other] of [[context.msg.input.multi, "justRate", 0.25], [context.msg.input.multi, "auto", false],
      [context.msg.input.player, "flatBonus", (context.msg.input.player.flatBonus || 0) + 1000]]) {
      const original = obj[key];
      obj[key] = other;
      await recalc(`changed ${key}`);
      assert.ok(pick ? !result.stats.cached : result.stats.runs > 0, `${key} must invalidate affected samples`);
      obj[key] = original;
      await recalc(`restored ${key}`);
      assert.strictEqual(withoutStats(result), json, `${key} restored must reproduce the original`);
      if (pick) assert.ok(result.stats.cached, `${key} restored must reuse the search`);
      else assert.strictEqual(result.stats.runs, 0, `${key} restored must reuse samples`);
    }
    vm.runInContext("self.onmessage({data: init})", context);
    await recalc("reinitialised");
    assert.ok(pick ? !result.stats.cached : result.stats.runs > 0, "master/replay init must clear cached samples");
    assert.strictEqual(withoutStats(result), json, "reinitialisation must reproduce the original");
    console.log("cache: new request ID/clock, Just rate, opponent assumptions, power, master/replay OK");
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
