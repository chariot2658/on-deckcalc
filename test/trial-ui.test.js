// Exercise the trial tab and its navigation handlers without downloading browser data.
const assert = require("node:assert/strict");
const vm = require("node:vm");

const selectors = ["#tab-calc", "#tab-trial", "#jump-back", "#profile", "#reload", "#trialOwned",
  "#trialJustRate", "#trialMission", "#trialMinLv", "#trialMaxLv", "#trialBand"];
const elements = new Map(selectors.map((selector) => [selector, {
  id: selector.slice(1),
  classList: { toggle() {} },
  addEventListener() {},
  querySelector: (s) => elements.get(s) || null,
  querySelectorAll: () => [],
}]));
const buttons = ["calc", "trial", "members", "snaps", "import"].map((tab) => ({
  dataset: { tab },
  classList: { toggle() {} },
}));
const document = {
  querySelector: (s) => elements.get(s) || null,
  querySelectorAll: (s) => (s === ".tabs button" ? buttons : []),
  addEventListener() {},
};
const event = { _id: 8 };
const mission = { id: 1, level: 12, isEx: true, tryType: 6, count: 215 };
const judgeMission = { id: 2, level: 15, isEx: true, tryType: 3, count: 30, notesJudgement: 4 };
let latestOptions;
let estimateMax = 214.91;
const mixLevels = {
  eventId: 8,
  just: [{ level: 1, isEx: false, count: 1 }, { level: 8, isEx: false, count: 65 }],
  combo: [{ level: 7, isEx: false, count: 100 }, { level: 8, isEx: false, count: 140 }],
  luck: [{ level: 8, isEx: false, count: 200 }, { level: 11, isEx: true, count: 570 }],
};
const Engine = {
  ...require("../engine.js"),
  trialMissions: (_m, _ev, goal) => [goal === "judge" ? judgeMission : mission],
  trialHelper(opts) {
    latestOptions = opts;
    if (opts.goal === "mixed") {
      const byGoal = { just: { max: 64.6, ranges: [null, null, 64.6] }, combo: { max: 139.4, ranges: [null, 139.4, null] }, luck: { max: 250, ranges: [250, null, null] } };
      const targets = {};
      for (const g of ["just", "combo", "luck"]) {
        const row = mixLevels[g].find((x) => x.level === (opts.targets || {})[g]);
        if (row) targets[g] = row.count;
      }
      const chart = { scoreId: 10009603, musicId: 100096, difficulty: "expert", level: 27, bandIds: [], estimate: { value: 4, byGoal } };
      return { goal: "mixed", levels: mixLevels, targets, deckChart: chart, charts: [{ primary: 4, ...chart }], slots: [], coreMemberCount: 0, coreSnapCount: 0, allMembers: [], allSnaps: [] };
    }
    const estimate = { max: estimateMax, ranges: [estimateMax, null, null] };
    const chart = { scoreId: 10001503, musicId: 100015, difficulty: "expert", level: 29, bandIds: [], estimate };
    if (opts.goal === "judge") {
      chart.primary = 500;
      chart.estimate = estimateMax;
    }
    return {
      goal: opts.goal, deckChart: chart, charts: [{ primary: Math.round(estimateMax), ...chart }],
      slots: [], coreMemberCount: 0, coreSnapCount: 0, allMembers: [], allSnaps: [],
    };
  },
};
const Data = { REGIONS: { "hk-tw-mo": { label: "台港澳" } }, safeGet: () => null, safeSet() {} };
const context = vm.createContext({ document, Engine, Data, window: { scrollTo() {} }, structuredClone, console });
const source = require("./scripts.js").appSource();
const startup = /loadAll\(false\);\s*\}\)\(\);\s*$/;
assert.match(source, startup, "replace only the final startup call");
vm.runInContext(source.replace(startup, "Object.assign(globalThis, { state, jumpBack, calculate, calculationKey, saveSettings, startWorker, workerCall, runSearch, runSaved, simulateDecks, loadAll });\n})();"), context, { filename: "app.js" });

const { state, jumpBack } = context;
state.master = { t: { MasterBand: [] }, events: new Map([[8, event]]), musics: new Map() };
state.settings.eventId = 8;
state.settings.maxLevel = 29;
state.roster = { members: { 1: { level: 40 } }, snaps: { 75: { rank: 1 } } };

const open = (tab) => buttons.find((b) => b.dataset.tab === tab).onclick();
open("trial");
assert.equal(latestOptions.members[0].gekisouSkillLevel, 1);
assert.equal(latestOptions.snaps[0].rank, 1);
assert.equal(latestOptions.maxLevel, 29);

open("members");
state.roster.members[1].gekisouSkillLevel = 3;
jumpBack.tab = "trial";
elements.get("#jump-back").onclick();
assert.equal(latestOptions.members[0].gekisouSkillLevel, 3, "returning from a card uses the updated skill level");

open("snaps");
state.roster.snaps[75].rank = 4;
open("calc");
state.settings.maxLevel = 31;
open("import");
state.roster.members[2] = { level: 40 };
open("trial");
assert.equal(latestOptions.snaps[0].rank, 4, "reopening uses the updated snap rank");
assert.equal(latestOptions.maxLevel, 31, "reopening uses the updated level limit");
assert.deepEqual(Array.from(latestOptions.members, (m) => m.id), [1, 2], "reopening uses the imported roster");

const html = () => elements.get("#tab-trial").innerHTML;
const selectMission = (id) => elements.get("#trialMission").onchange({ target: { value: id } });
assert.match(html(), /約可過 EX Lv12/, "the highest mission uses the displayed count");
selectMission(mission.id);
assert.match(html(), /class="good">達到 215<\/span>/);
assert.match(html(), /<b>215<\/b> <span class="good">✓<\/span>/);
estimateMax = 214.49;
selectMission(mission.id);
assert.match(html(), /class="warn">未達 215<\/span>/);
assert.match(html(), /<b>214<\/b> <span class="muted">✗<\/span>/);

state.trial.goal = "judge";
estimateMax = 30.1;
open("trial");
selectMission(judgeMission.id);
assert.match(html(), /約 30 <span class="good">✓<\/span>/);
estimateMax = 30.6;
selectMission(judgeMission.id);
assert.match(html(), /約 31 <span class="muted">✗<\/span>/);

// JUST＋COMBO＋LUCK: per goal the range, the count as shown (rounded) and the level it clears; targets as levels.
state.trial.goal = "mixed";
open("trial");
assert.equal(latestOptions.eventId, 8);
assert.deepEqual({ ...latestOptions.targets }, { just: 0, combo: 0, luck: 0 });
assert.match(html(), /第 3 區 JUST 數 <b>65<\/b>，約可過 Lv8/, "64.6 shows as 65 and clears Lv8");
assert.match(html(), /第 2 區 激奏 COMBO <b>139<\/b>，約可過 Lv7/);
assert.match(html(), /第 1 區 LUCK pt <b>250<\/b>，約可過 Lv8/);
assert.match(html(), /三種合計約可過 <b>4<\/b> 關/);
assert.match(html(), /<th class="num">可過關卡<\/th>/);
assert.match(html(), /<td class="num">4 關<\/td>/);
assert.match(html(), /data-mix-target="luck"><option value="0">不指定<\/option><option value="8" >Lv8（200）<\/option><option value="11" >EX Lv11（570）/);
state.trial.mixTargets = { just: 8, combo: 8, luck: 0 };
open("trial");
assert.deepEqual({ ...latestOptions.targets }, { just: 8, combo: 8, luck: 0 });
assert.match(html(), /<option value="8" selected>Lv8（65）<\/option>/);
assert.match(html(), /JUST 數 <b>65<\/b>，<span class="good">達到 65<\/span>/);
assert.match(html(), /激奏 COMBO <b>139<\/b>，<span class="warn">未達 140<\/span>/);
assert.match(html(), /<b>139<\/b> <span class="muted">✗<\/span>/);
assert.match(html(), /<b>250<\/b> <span class="muted small">Lv8<\/span>/, "a goal without a target shows its level");

console.log("trial tab refresh and mission threshold: ok");

async function checkCalculation() {
  const status = {}, results = { innerHTML: "" };
  elements.set("#result-status", status);
  elements.set("#results", results);
  elements.set("#run", {});
  state.lastResults = { key: context.calculationKey() };
  state.settings.songSort = "minute";
  context.saveSettings();
  assert.equal(status.hidden, true);
  assert.equal(state.settings.searchMode, "standard");
  state.settings.searchMode = "precise";
  context.saveSettings();
  assert.equal(status.hidden, false);
  state.settings.searchMode = "standard";
  context.saveSettings();
  assert.equal(status.hidden, true);
  state.settings.boosts++;
  context.saveSettings();
  assert.equal(status.hidden, false);
  state.settings.boosts--;
  const member = state.roster.members[1];
  member.level++;
  context.saveSettings();
  assert.equal(status.hidden, false);
  member.level--;
  Object.assign(member, { rank: 1, awake: 1, skillLevel: 1, guess: true });
  context.saveSettings();
  assert.equal(status.hidden, true, "equivalent defaults and screenshot review flags cannot change a deck");
  member.skillLevel = 2;
  context.saveSettings();
  assert.equal(status.hidden, false);
  delete member.skillLevel;
  context.saveSettings();
  assert.equal(status.hidden, true);

  state.lastResults = null;
  state.settings.mode = "normal";
  let posted;
  context.Worker = class {
    postMessage(data) { posted = data; }
    terminate() {}
  };
  state.perPower = state.lengths = new Map();
  context.startWorker({}, "_traditionalChinese");
  state.worker.onmessage({ data: { type: "ready" } });
  const running = context.calculate();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(posted.type, "search");
  assert.equal(posted.input.searchMode, "standard");
  const progress = { data: { id: posted.id, type: "progress", stage: "orders", done: 2, total: 4 } };
  elements.set("#run", { disabled: true });
  state.worker.onmessage(progress);
  assert.match(elements.get("#run").textContent, /50%/, "progress follows a redrawn button");
  state.settings.maxLevel++;
  elements.set("#run", { textContent: "計算最佳配隊" });
  state.worker.onmessage(progress);
  assert.equal(elements.get("#run").textContent, "計算最佳配隊");
  state.worker.onmessage({ data: { id: posted.id, type: "result", results: [] } });
  await running;
  assert.equal(state.lastResults, null, "discard a late result when inputs change");
  assert.match(results.innerHTML, /請重新計算/);
  const original = { ...state.settings };
  Object.assign(state.settings, { multi: true, multiSong: "saved", objective: "items", searchMode: "fast" });
  const comparing = context.calculate();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(posted.type, "saved");
  state.worker.onmessage({ data: { id: posted.id, type: "progress", stage: "compare", groups: [] } });
  assert.equal(state.lastResults.comparing, true);
  assert.match(results.innerHTML, /已完成模擬/);
  state.settings.maxLevel++;
  state.worker.onmessage({ data: { id: posted.id, type: "saved", groups: [] } });
  await comparing;
  assert.equal(state.lastResults, null, "a discarded comparison cannot leave a pending preview");
  assert.match(results.innerHTML, /請重新計算/);
  Object.assign(state.settings, original);
  const oldSearch = context.calculate();
  await new Promise((resolve) => setImmediate(resolve));
  Engine.arenaRule = () => null;
  state.settings.mode = "arena";
  await context.calculate();
  state.settings.mode = "normal";
  state.worker.onmessage({ data: { id: posted.id, type: "result", results: [] } });
  await oldSearch;
  assert.match(results.innerHTML, /不在賽季/, "an obsolete result cannot erase the missing-rule warning");
  assert.equal(state.lastResults, null);
  state.replay = {};
  const requests = [];
  state.worker.postMessage = (request) => requests.push(request);
  const preview = (power) => ({ chart: { scoreId: 1 }, displayPower: power, members: [], snaps: [] });
  const first = context.simulateDecks([preview(1), preview(1)]);
  const second = context.simulateDecks([preview(1), preview(2)]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests.map((r) => Array.from(r.decks, (d) => d.power)), [[1], [2]]);
  const respond = (i, out) => state.worker.onmessage({ data: { id: requests[i].id, type: "sim", out } });
  respond(1, [null]);
  respond(0, [{ mean: 100 }]);
  assert.deepEqual(Array.from(await first, (s) => s.mean), [100, 100]);
  assert.deepEqual(Array.from(await second, (s) => s?.mean), [100, undefined]);
  const retry = context.simulateDecks([preview(2)]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 3, "empty results must not be cached");
  state.worker.onmessage({ data: { id: requests[2].id, type: "error", message: "failed preview" } });
  await assert.rejects(retry, /failed preview/);
  const batch = context.simulateDecks(Array.from({ length: 300 }, (_, i) => preview(i + 2)));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests[3].decks.length, 300, "failed requests must be retried");
  respond(3, requests[3].decks.map((d) => ({ mean: d.power })));
  assert.deepEqual(Array.from(await batch, (s) => s.mean), Array.from({ length: 300 }, (_, i) => i + 2));
  assert.equal(state.simCache.size, 256);
  const pending = context.workerCall({ type: "search" });
  state.worker.onerror({ message: "worker stopped" });
  await assert.rejects(pending, /worker stopped/);
  assert.equal(state.worker, null);
  await assert.rejects(context.workerCall({ type: "trialReplay" }), /背景計算無法使用/);

  // A ready message can arrive just before the profile is replaced.
  context.startWorker({}, "_traditionalChinese");
  const waitingSearch = assert.rejects(context.runSearch({}, 1), /背景計算已重新啟動/);
  const waitingSaved = assert.rejects(context.runSaved({}, 1), /背景計算已重新啟動/);
  state.worker.onmessage({ data: { type: "ready" } });
  context.startWorker({}, "_traditionalChinese");
  await Promise.all([waitingSearch, waitingSaved]);
  assert.equal(posted.type, "init", "the next worker must not see either stale request");
  // Starting a profile load must detach the previous roster immediately.
  // If the network then fails, only retry or profile selection is available.
  for (const id of ["#loading", "#loading-text", "#data-status", ".tabs", "#profileRegion", "#tab-members", "#tab-settings"]) {
    elements.set(id, { id: id.slice(1), classList: { add() {}, remove() {}, toggle() {} } });
  }
  const panes = ["#tab-calc", "#tab-members", "#tab-settings"].map(s => elements.get(s));
  for (const pane of panes) {
    pane.innerHTML = "old controls";
    pane.replaceChildren = () => { pane.innerHTML = ""; };
  }
  document.querySelectorAll = s => s === ".tab" ? panes : s === ".tabs button" ? buttons : [];
  const failures = [];
  const errors = [];
  context.console = { ...console, error: e => errors.push(e.message) };
  Data.loadMaster = () => new Promise((resolve, reject) => failures.push(reject));
  Data.loadMusicData = async () => null;
  context.startWorker({}, "_traditionalChinese");
  const oldWorker = state.worker;
  let stopped = false;
  oldWorker.terminate = () => { stopped = true; };
  const waiting = assert.rejects(state.workerReady, /背景計算已重新啟動/);
  const task = assert.rejects(context.workerCall({ type: "search" }), /背景計算已重新啟動/);
  state.filters.m.q = "old";
  state.trial.scoreId = 10003803;
  state.trial.mixTargets.just = 11;
  const older = context.loadAll(false);
  assert.equal(state.trial.scoreId, 0);
  assert.equal(state.trial.mixTargets.just, 0);
  assert.equal(state.filters.m.q, "");
  assert.ok(stopped && elements.get(".tabs").hidden);
  assert.equal(state.master, null);
  assert.equal(state.roster, null);
  assert.equal(state.simCache.size, 0);
  assert.ok(panes.every(p => !p.innerHTML));
  await Promise.all([waiting, task]);
  const latest = context.loadAll(false);
  failures[1](new Error("test 503"));
  await latest;
  assert.match(panes[0].innerHTML, /資料載入失敗.*test 503/s);
  assert.equal(typeof elements.get("#profileRegion").onchange, "function");
  assert.ok(!panes[1].innerHTML && !panes[2].innerHTML);
  failures[0](new Error("obsolete"));
  await older;
  assert.deepEqual(errors, ["test 503"]);
  assert.doesNotMatch(panes[0].innerHTML, /obsolete/);
  console.log("stale results, late replies, profile loads and worker failures OK");
}
checkCalculation().catch((err) => { console.error(err); process.exitCode = 1; });
