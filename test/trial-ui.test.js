// Exercise the trial tab and its navigation handlers without downloading browser data.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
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
const context = vm.createContext({ document, Engine, Data, window: { scrollTo() {} } });
const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const startup = /loadAll\(false\);\s*\}\)\(\);\s*$/;
assert.match(source, startup, "replace only the final startup call");
vm.runInContext(source.replace(startup, "Object.assign(globalThis, { state, jumpBack });\n})();"), context, { filename: "app.js" });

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
