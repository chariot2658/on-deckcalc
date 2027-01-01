// Worker benchmark including replay preparation and simulation; --helpers uses real Node worker threads.
// node test/speed.js [--all] [--score] [--fixed] [--breaks=2] [--repeat] [--helpers] [--quick] [--check-cache]
//   [--search-mode=fast|standard|precise] [--helper-count=6] [--changed] [--expect-preview] [--data-root=path] [--roster=path] [--engine=path] [--worker=path] [--simulate=path] [--simworker=path] [--out=path] [--compare=path]
//   [--songs=100003,100094,100087] [--max-level=27] [--difficulties=hard,expert] [--now=2026-10-18T00:00:00Z]
// --pick tests a private room (optional --songs=...) instead of saved formations.
// --solo [--mode=normal|challenge|try] --event=9 --boosts=10
// --items selects item payoff. --random plays one public-room deck. --arena=1 uses league 1's rule.
// --solo --skip=0 calculates the record first. --skip=2..7 uses a manual rank.
// --plan includes the UI's challenge valuation for normal points. --metrics emits JSON for performance.js.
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
const solo = args.includes("--solo");
const random = args.includes("--random");
const arena = Number(option("arena") || 0);
const skip = args.some((a) => a.startsWith("--skip="));
const items = args.includes("--items");
const direct = solo || pick || random;
const mode = option("mode") || "normal";
const plan = args.includes("--plan");
const metrics = args.includes("--metrics");
assert.ok([solo, pick, random, arena].filter(Boolean).length <= 1, "choose one play style");
assert.ok(!args.includes("--score") || !(items || skip || random), "invalid score options");
assert.ok(!skip || (solo && /^[02-7]$/.test(option("skip"))), "use --solo --skip=0 or 2..7");
assert.ok(!arena || (args.includes("--score") && !args.includes("--fixed")), "use --score for arena");
assert.ok(!plan || !(items || skip), "only ordinary live points use CP");
assert.ok(mode === "normal" || (solo && ["challenge", "try"].includes(mode)), "invalid --mode");
assert.ok(!plan || (mode === "normal" && !args.includes("--score") && !option("fixture")), "--plan requires normal points without --fixture");
assert.ok(!solo || !args.includes("--quick"), "--quick selects multiplayer songs");
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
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
const eventId = Number(option("event") || 2);
const event = master.events.get(eventId);
assert.ok(event, "unknown event " + eventId);
if (mode === "challenge") assert.ok(E.eventHasChallenge(event), "no challenge for this event");
if (mode === "try") assert.ok(E.eventHasTry(master, event), "no trial for this event");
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
  let replyType;
  let work;
  const record = (stats) => {
    if (!metrics) return;
    assert.ok(Number.isInteger(stats?.evaluated) && Number.isInteger(stats.sets), "missing search counters");
    work.searches++;
    work.evaluated += stats.evaluated;
    work.sets += stats.sets;
  };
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
      finishStage();
      stage = "search";
      stageStart = Date.now();
      const out = E.search(input);
      finishStage();
      stage = "settle";
      stageStart = Date.now();
      record(out.stats);
      const kind = input.mode === "normal" && input.multi ? (input.multi.pickSong ? "individual" : "random") : input.mode;
      console.log("search", input.musicIds?.length ?? "all", "songs", kind, out.stats);
      return out;
    } },
    Simulate: { ...S, loadReplay: async (_url, _pointer, patch) => patch ? loadReplay(path.join(root, "data/replay"), patch) : replay },
    importScripts() {}, console,
    Worker: args.includes("--helpers") ? class {
      constructor() {
        this.worker = new Worker(path.join(__dirname, "speed-helper.js"), { workerData: {
          engine: option("engine"), simulate: option("simulate"), simworker: option("simworker"), replayDir: path.join(root, "data/replay"),
        } });
        this.worker.on("message", (data) => {
          if (data.type === "done" && this.query) {
            record(data.out.stats);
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
      if (msg.type === replyType) {
        result = msg;
        finishStage();
        console.log("stages", pass, stages);
      }
      if (msg.type === "progress" && msg.groups) {
        preview = JSON.stringify(msg.groups);
        console.log("saved groups ready (ms including CP)", Date.now() - requested);
      }
      if (msg.type === "progress" && msg.stage !== stage) {
        if (["rewards", "orders"].includes(msg.stage)) work.replays += msg.total;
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
  context.msg = { type: direct ? "search" : "saved", id: 1, eventId, now: option("now") || "2026-10-12T00:00:00Z", input: {
    mode, objective: args.includes("--score") ? "score" : items ? "items" : "points", members, snaps, player: roster.player,
    maxLevel: Number(option("max-level") || 40), boosts: Number(option("boosts") || (mode === "challenge" ? 200 : 3)), difficulties: option("difficulties") ? option("difficulties").split(",") : ["easy", "normal", "hard", "expert"],
    accuracy: { perfectRate: 1, breaks: Number(option("breaks") || 0) },
    multi: { players: 5, auto: !args.includes("--fixed"), othersScore: 4 * 5e6, gekisouRank: 3, justRate: 0.5 },
  } };
  if (solo) context.msg.input.multi = null;
  if (pick) context.msg.input.multi.pickSong = true;
  if (direct) context.msg.input.compareSongs = true;
  if (skip) Object.assign(context.msg.input, { skip: true, skipRank: Number(option("skip")), compareSongs: false });
  if (arena) {
    const rule = E.arenaRule(master, arena, new Date(context.msg.now));
    assert.ok(rule, "missing arena rule for the selected league and date");
    context.msg.input.arena = { leagueId: arena, bandId: rule.bandId, musicType: rule.musicType,
      missions: rule.missions, regulationId: rule.regulation._id };
    context.msg.input.multi = { players: 5, justRate: 0.5, auto: true, pickSong: false, othersScore: 0 };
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
  const fixture = { node: process.version, members: context.msg.input.members.length, snaps: context.msg.input.snaps.length,
    objective: context.msg.input.objective, helpers: args.includes("--helpers") ? context.self.navigator.hardwareConcurrency - 1 : 0,
    master: hash(JSON.stringify(raw)), musicData: hash(JSON.stringify(md)),
    request: hash(JSON.stringify(context.msg)), eventId, now: context.msg.now, plan,
    input: { ...context.msg.input, members: undefined, snaps: undefined, player: undefined } };
  console.log("fixture", { ...fixture, roster: hash(JSON.stringify(roster)) });
  if (option("fixture")) {
    fs.writeFileSync(option("fixture"), JSON.stringify({ init: context.init, msg: context.msg }, (_, v) =>
      v instanceof Map ? { mapEntries: [...v] } : v instanceof Set ? { setValues: [...v] } : ArrayBuffer.isView(v) ? [...v] : v));
    return;
  }
  const withoutStats = (out) => { const { stats, ...rest } = out; return JSON.stringify(rest); };
  let preview, requested;
  const run = async (label, msg) => {
    preview = null;
    pass = label;
    replyType = msg.type === "search" ? "result" : "saved";
    work = { searches: 0, sets: 0, evaluated: 0, replays: 0 };
    result = null;
    context.request = msg;
    stage = "prepare";
    stageStart = Date.now();
    for (const k of Object.keys(stages)) delete stages[k];
    await vm.runInContext(msg.type === "search" ? "search(request)" : "savedDecks(request)", context);
    if (!result || result.error) throw new Error(JSON.stringify(result));
    if (args.includes("--expect-preview") && label === "first") {
      assert.ok(preview && result.groups.length === 4, "expected four simulated groups before comparisons");
    }
    if (preview) assert.ok(preview === JSON.stringify(result.groups), "early groups differ from the final groups");
    if (metrics) {
      assert.ok(!result.snapError && !result.rewardError && !result.scoreError && result.songs.length + (result.results?.length || 0) > 0);
      if (skip) {
        assert.ok(result.skip && !result.recordError && result.skipRank > 0);
        if (!msg.input.skipRank) assert.ok(result.skipAuto && result.recordDeck && result.recordSongCount > 0);
        else assert.equal(result.skipRank, msg.input.skipRank);
      } else if (replyType === "saved") assert.ok(result.simulated);
      else if (msg.input.objective !== "score") assert.ok(result.replayedRewards);
      else assert.ok(result.snapSkills);
      if (result.stats.cached || result.stats.recordCached || msg.input.skipRank) assert.equal(work.searches, 0);
      else assert.ok(work.searches);
      console.log("METRIC", JSON.stringify({ label, fixture, ms: result.stats.ms, stages, ...work,
        runs: result.stats.runs || 0, songs: result.recordSongCount ?? result.songs.length,
        cached: !!(result.stats.cached || result.stats.recordCached), output: hash(withoutStats(result)) }));
    }
  };
  const recalc = async (label) => {
    requested = Date.now();
    const msg = context.msg;
    if (plan && E.eventHasChallenge(event)) {
      // Keep the CP search on the same worker as the main request, as in app.js.
      const input = { ...msg.input, mode: "challenge", boosts: 200, topK: 1, compareSongs: false, perMinute: null, musicIds: null };
      await run(label + "-cp", { ...msg, type: "search", input });
      const best = result.results[0];
      const cpValue = (best.expectedPoints ?? best.points) / 200;
      assert.ok(Number.isFinite(cpValue));
      return run(label, { ...msg, input: { ...msg.input, cpValue } });
    }
    return run(label, msg);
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
  if (failType) assert.ok(failedSearch, "expected a helper task of type " + failType);
  if (direct) {
    assert.ok(!!result.random === random && result.results.length > 0);
    assert.ok(!result.snapError && !result.rewardError && !result.scoreError);
    if (random) assert.ok(result.songs.every((d) => d.sim?.scores.length && Number.isFinite(d.sim.mean)));
    else if (!skip && (pick || !args.includes("--score"))) assert.ok(result.results.every((d) => d.sim?.scores.length && Number.isFinite(d.sim.mean)));
    checkSongWinners();
  }
  for (const s of direct || args.includes("--baseline") ? [] : result.songs) {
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
  const json = withoutStats(result);
  console.log("sha256", hash(json));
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
    if (skip) assert.equal(!!result.stats.recordCached, !context.msg.input.skipRank);
    else if (direct) assert.ok(result.stats.cached, "repeat must reuse the search");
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
      [context.msg.input.player, "flatBonus", (context.msg.input.player.flatBonus || 0) + 1000]].filter(([obj]) => obj)) {
      const original = obj[key];
      obj[key] = other;
      await recalc(`changed ${key}`);
      assert.ok(direct ? !result.stats.cached : result.stats.runs > 0, `${key} must invalidate affected samples`);
      obj[key] = original;
      await recalc(`restored ${key}`);
      assert.strictEqual(withoutStats(result), json, `${key} restored must reproduce the original`);
      if (direct) assert.ok(result.stats.cached, `${key} restored must reuse the search`);
      else assert.strictEqual(result.stats.runs, 0, `${key} restored must reuse samples`);
    }
    vm.runInContext("self.onmessage({data: init})", context);
    await recalc("reinitialised");
    assert.ok(direct ? !result.stats.cached : result.stats.runs > 0, "master/replay init must clear cached samples");
    assert.strictEqual(withoutStats(result), json, "reinitialisation must reproduce the original");
    console.log("cache: new request ID/clock, Just rate, opponent assumptions, power, master/replay OK");
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
