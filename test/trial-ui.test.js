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
const Engine = {
  ...require("../engine.js"),
  trialMissions: (_m, _ev, goal) => [goal === "judge" ? judgeMission : mission],
  trialHelper(opts) {
    latestOptions = opts;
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

console.log("trial tab refresh and mission threshold: ok");
