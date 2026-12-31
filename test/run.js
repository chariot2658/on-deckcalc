// Run from any directory with Node 22+. Every *.test.js runs by default.
// New files join the data suite unless explicitly marked offline below.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const offline = new Set([
  "assignment", "budget", "comparison", "helper-pool", "import-session", "music-cache",
  "performance", "roster-import", "schedule", "score-bounds", "sets", "trial-ui", "worker-cache",
].map((name) => name + ".test.js"));

const args = new Set(process.argv.slice(2));
const usage = "node test/run.js [--offline | --data] [--extended] [--list]";
for (const arg of args) assert.ok(["--offline", "--data", "--extended", "--list"].includes(arg), usage);
assert.ok(!args.has("--offline") || (!args.has("--data") && !args.has("--extended")), usage);
const all = fs.readdirSync(__dirname).filter((file) => file.endsWith(".test.js")).sort();
for (const file of offline) assert.ok(all.includes(file), "Missing offline test " + file);
const files = all.filter((file) => !args.has(offline.has(file) ? "--data" : "--offline"));
assert.ok(files.length, "No tests found");
const extra = args.has("--extended") ? [
  ["great.test.js", "--all-charts"],
  ["check-combo-interactions.js", "--extended"],
  ["check-combo-interactions.js", "--extended", "--support=27"],
  ["performance.js", "--smoke"],
  ["speed.js", "--quick", "--helpers", "--helper-count=2", "--score", "--repeat", "--changed", "--check-cache",
    "--roster=presets/my-roster.json", "--now=2026-12-12T04:00:00Z"],
  ["speed.js", "--pick", "--quick", "--helpers", "--helper-count=2", "--score", "--repeat", "--changed",
    "--fail-task=orderScores", "--search-mode=fast", "--roster=presets/my-roster.json", "--now=2026-12-12T04:00:00Z"],
] : [];

if (args.has("--list")) {
  for (const file of files) console.log(offline.has(file) ? "offline " : "data    ", file);
  for (const test of extra) console.log("extended", ...test);
  return;
}
if (!args.has("--offline")) {
  require("./verify-data.js")();
}

function run(label, argv) {
  const group = !!process.env.GITHUB_ACTIONS;
  console.log((group ? "::group::" : "") + label);
  const { error, status, signal } = spawnSync(process.execPath, argv, { cwd: path.dirname(__dirname), stdio: "inherit" });
  if (group) console.log("::endgroup::");
  if (error || status !== 0) {
    console.error(label, error || signal || "exit " + status);
    process.exitCode = 1;
  }
}
run(`回歸測試（${files.length} 個檔案）`, ["--test", "--test-concurrency=2", "--test-reporter=spec", ...files.map((f) => "test/" + f)]);
for (const [file, ...options] of extra) run([file, ...options].join(" "), ["test/" + file, ...options]);
