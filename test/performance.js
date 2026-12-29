// Run each cold case in its own process. Within it reuse one worker for CP,
// the main request and the warm repeat, just as consecutive UI clicks do.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseArgs, isDeepStrictEqual } = require("node:util");

const cases = [
  // Keep the two single-player requests identical apart from the event.
  ["e8-solo", 8, "fast", "--solo", "--plan"],
  ["e9-solo", 9, "fast", "--solo", "--plan"],
  ["e8-try", 8, "fast", "--solo", "--mode=try"],
  ["e9-challenge", 9, "fast", "--solo", "--mode=challenge"],
  ["e2-solo", 2, "standard", "--solo", "--plan"],
  ["e8-score", 8, "precise", "--solo", "--score", "--songs=100087"],
  ["e8-saved", 8, "fast", "--plan"],
  ["e9-pick", 9, "fast", "--pick", "--plan", "--songs=100001,100017"],
  ["e2-saved-score", 2, "fast", "--score", "--songs=100001,100017,100087,100096"],
  ["e2-pick-score", 2, "fast", "--pick", "--score", "--breaks=2", "--songs=100054"],
];
// Opt in separately. Monitor total process RSS including the replay workers.
const stress = [
  ["e9-pick-all", 9, "fast", "--pick", "--plan", "--max-rss-mb=3500"],
  ["e9-saved-all", 9, "fast", "--plan", "--max-rss-mb=3500"],
];

// app.js exposes different play styles by live mode and objective. Exercise
// the public-room choices separately, plus automatic and manual records.
const matrix = [];
for (const mode of ["normal", "challenge", "try"]) {
  for (const objective of ["points", "items", "score"]) {
    const normal = mode === "normal";
    const score = objective === "score";
    const styles = normal ? ["solo", "saved", "pick"] : ["solo"];
    if (!score) {
      if (normal) styles.push("random");
      styles.push("auto", "manual");
    }
    for (const style of styles) {
      const skip = style === "auto" || style === "manual";
      const flags = ["--difficulties=hard"];
      if (!normal) flags.push("--mode=" + mode, "--boosts=" + (score ? 0 : mode === "try" ? 10 : 200));
      if (objective !== "points") flags.push("--" + objective);
      else if (normal && !skip) flags.push("--plan");
      if (skip) flags.push("--solo", style === "auto" ? "--skip=0" : "--skip=7");
      else if (style !== "saved") flags.push("--" + style);
      if (normal && !skip) flags.push("--songs=100001,100017,100054,100087,100096,100003");
      matrix.push([[mode, objective, style].join("-"), mode === "try" ? 8 : 9, "fast", ...flags]);
    }
  }
}
matrix.push(["arena", 9, "fast", "--score", "--arena=1", "--boosts=10", "--difficulties=hard"]);

// Counts with the committed roster on 2026-12-19. Keep CI independent of CPU
// speed. A smaller song list is not a speedup. Inspect data changes before
// updating these measurements. Columns: songs, evaluated, replay tasks, runs.
const smokeWork = {
  "e8-solo": [6, 175, 16, 0],
  "e9-solo": [6, 335, 16, 0],
  "e8-try": [3, 241, 18, 0],
  "e9-challenge": [3, 550, 18, 0],
  "e2-solo": [6, 386, 35, 0],
  "e8-score": [1, 5, 0, 0],
  "e8-saved": [2, 214, 0, 60],
  "e9-pick": [2, 46, 12, 0],
  "e2-saved-score": [4, 42, 0, 60],
  "e2-pick-score": [1, 7, 6, 0],
};
const cpWork = { 2: [0, 247, 45, 0], 9: [0, 550, 18, 0] };

function checkSmoke(name, { work, fixture }) {
  for (const [phase, current] of Object.entries(work)) {
    const [songs, evaluated, replays, runs] = phase === "cp" ? cpWork[fixture.eventId] : smokeWork[name];
    assert.equal(current.songs, songs, name + " " + phase + " 曲數不同");
    for (const [key, original] of Object.entries({ evaluated, replays, runs })) {
      const n = current[key];
      assert.ok((original === 0 ? n === 0 : n > 0 && n <= original * 1.25),
        `${name} ${phase}.${key} 工作量異常，基準 ${original}，實測 ${n}`);
    }
  }
}

function command([name, event, budget, ...flags], options) {
  const args = ["--metrics", "--repeat", "--helpers", "--now=2026-12-19T12:30:00Z", "--max-level=27",
    "--event=" + event, "--search-mode=" + budget, ...flags];
  const special = flags.some((a) => a.startsWith("--mode="));
  if (!special && !flags.some((a) => a.startsWith("--boosts="))) args.push("--boosts=" + (flags.includes("--score") ? 0 : 10));
  if (options.smoke) {
    args.push("--helper-count=2", "--roster=" + path.join(__dirname, "../presets/my-roster.json"));
    if (!special && !flags.some((a) => a.startsWith("--songs="))) {
      // At most four songs triggers the worker's small-scope replay pool.
      args.push(name.endsWith("-solo") ? "--songs=100001,100017,100054,100087,100096,100003" : "--songs=100001,100017");
    }
    args.push("--difficulties=hard");
  } else {
    if (options.all) args.push("--all");
    if (options.roster) args.push("--roster=" + options.roster);
    else if (options.matrix && !options.all) args.push("--roster=" + path.join(__dirname, "../presets/my-roster.json"));
  }
  return args;
}

function measure(test, options) {
  const [name] = test;
  const args = command(test, options);
  const run = spawnSync(process.execPath, [path.join(__dirname, "speed.js"), ...args],
    { encoding: "utf8", timeout: options.smoke ? 120000 : 900000 });
  if (run.error || run.status !== 0 || run.stderr) {
    const reason = run.error || run.signal || run.stderr.match(/^.*(?:FATAL ERROR|Stopping benchmark|Error:).*$/m)?.[0] ||
      run.stderr.trim().split("\n")[0] || "exit " + run.status;
    throw new Error([name + " " + reason, run.stdout, run.stderr].join("\n"));
  }
  const rows = run.stdout.split(/\r?\n/).filter((s) => s.startsWith("METRIC ")).map((s) => JSON.parse(s.slice(7)));
  const cp = test.includes("--plan") && Object.hasOwn(cpWork, test[1]);
  const phases = cp ? ["first-cp", "first"] : ["first"];
  assert.deepEqual(rows.map((r) => r.label), [...phases, ...phases.map((p) => p.replace("first", "repeat"))], name);
  const cold = rows.slice(0, phases.length);
  const warm = rows.slice(phases.length);
  const work = {}, times = {};
  const manual = test.includes("--skip=7");
  for (const [i, row] of cold.entries()) {
    assert.ok(!row.cached && warm[i].cached === !manual, name + " 快取狀態不符");
    assert.equal(warm[i].output, row.output, name + " 快取結果不一致");
    const key = row.label === "first" ? "main" : "cp";
    const { searches, sets, evaluated, replays, runs, songs } = row;
    work[key] = { searches, sets, evaluated, replays, runs, songs };
    times[key] = row.ms;
    for (const [stage, ms] of Object.entries(row.stages)) times[key + "." + stage] = ms;
  }
  times.total = cold.reduce((sum, r) => sum + r.ms, 0);
  times.repeat = warm.reduce((sum, r) => sum + r.ms, 0);
  assert.ok(manual || work.main.songs > 0, name + " 缺少逐曲結果");
  const result = { fixture: cold[0].fixture, output: cold.map((r) => r.output), work, times };
  if (stress.includes(test)) {
    result.peakMB = Number(run.stdout.match(/sampled peak RSS \(MB\) (\d+)/)?.[1]);
    assert.ok(result.peakMB > 0, "缺少記憶體取樣");
  }
  return result;
}

function summarize(samples) {
  const { times, peakMB, ...first } = samples[0];
  for (const { times: _, peakMB: __, ...rest } of samples.slice(1)) assert.deepEqual(rest, first, "同一情境重跑不一致");
  if (peakMB) first.peakMB = Math.max(...samples.map((sample) => sample.peakMB));
  const keys = new Set(samples.flatMap((s) => Object.keys(s.times)));
  const median = (key) => {
    const sorted = samples.map((s) => s.times[key] ?? 0).sort((a, b) => a - b);
    const i = Math.floor(sorted.length / 2);
    return (sorted[i] + sorted[sorted.length - 1 - i]) / 2;
  };
  return { ...first, times: Object.fromEntries([...keys].map((k) => [k, median(k)])) };
}

function compare(before, after) {
  const issues = [];
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), "情境不同，請使用相同參數");
  for (const [name, current] of Object.entries(after)) {
    const base = before[name];
    assert.ok(isDeepStrictEqual(base.fixture, current.fixture), name + " 資料、卡池、Node 或參數不同，請重建基準");
    if (!isDeepStrictEqual(base.output, current.output)) issues.push(name + " 完整結果已改變");
    if (current.peakMB > base.peakMB * 1.25) issues.push(`${name} RSS ${base.peakMB} → ${current.peakMB} MB`);
    for (const [phase, counts] of Object.entries(current.work)) {
      for (const [k, n] of Object.entries(counts)) {
        const prev = base.work[phase][k];
        if (n > prev * 1.1) issues.push(`${name} ${phase}.${k} ${prev} → ${n}`);
      }
    }
    for (const [k, ms] of Object.entries(current.times)) {
      const prev = base.times[k] ?? 0;
      if (ms > prev * 1.25 && ms - prev > 500) issues.push(`${name} ${k} ${prev} → ${ms} ms`);
    }
  }
  return issues;
}

function main() {
  const bool = { type: "boolean" }, str = { type: "string" };
  const { values: options } = parseArgs({ options: {
    smoke: bool, matrix: bool, all: bool, roster: str, cases: str, runs: str, out: str, compare: str, list: bool,
  } });
  assert.ok(!options.smoke || (!options.all && !options.roster), "--smoke 使用固定卡池");
  const count = Number(options.runs ?? 1);
  assert.ok(Number.isSafeInteger(count) && count >= 1, "--runs 必須為正整數");
  assert.ok(!(options.matrix && options.smoke), "請分開跑 --matrix 和 --smoke");
  const defaults = options.matrix ? matrix : cases;
  const available = options.smoke || options.matrix ? defaults : [...cases, ...stress];
  const names = options.cases?.split(",") ?? (options.list ? available : defaults).map(([name]) => name);
  const tests = available.filter(([name]) => names.includes(name));
  assert.equal(tests.length, names.length, "重複或未知的情境，請用 --list 查詢");
  if (options.list) {
    for (const test of tests) console.log(test[0], ...command(test, options));
    return;
  }
  const base = options.compare && JSON.parse(fs.readFileSync(options.compare, "utf8"));
  if (base) {
    assert.deepEqual(Object.keys(base).sort(), [...names].sort(), "情境不同，請使用相同參數");
    for (const name of names) assert.ok(base[name].fixture, name + " 缺少成功的基準");
  }
  if (base && options.out) assert.notEqual(path.resolve(options.out), path.resolve(options.compare), "請分開存放基準與新結果");
  require("./verify-data.js")();
  const results = {};
  const failed = [];
  if (options.out) fs.mkdirSync(path.dirname(options.out), { recursive: true });
  for (const test of tests) {
    const name = test[0];
    console.log("測量", name);
    try {
      const row = results[name] = summarize(Array.from({ length: count }, () => measure(test, options)));
      console.log(name, row.times, row.work);
      if (options.smoke) checkSmoke(name, row);
    } catch (error) {
      console.error(error.message);
      results[name] = { error: error.message.slice(0, 200) };
      failed.push(name);
    }
    // Preserve completed cases when a long benchmark is interrupted.
    if (options.out) fs.writeFileSync(options.out, JSON.stringify(results, null, 2) + "\n");
  }
  if (failed.length) throw new Error("失敗情境 " + failed.join(", "));
  const issues = base ? compare(base, results) : [];
  console.table(Object.entries(results).map(([name, { times, work, peakMB }]) => ({
    情境: name, 基準ms: base?.[name].times.total ?? "—", 首次ms: times.total, 重算ms: times.repeat,
    CP試算ms: times.cp || 0, 主搜尋ms: times["main.search"] ?? "—", 曲數: work.main.songs, 主精算組數: work.main.evaluated,
    ...(peakMB && { 峰值MB: peakMB }),
  })));
  if (issues.length) throw new Error(issues.join("\n"));
  console.log(`${tests.length} 組通過，每組 ${count} 次`);
}

module.exports = { compare, summarize, command, cases, matrix, stress, checkSmoke };
if (require.main === module) main();
