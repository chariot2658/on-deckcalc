const assert = require("node:assert/strict");
const vm = require("node:vm");
const Engine = require("../engine.js");

const markup = '<span data-check="roster">舊資料</span>';
const rosterKey = "deckcalc:p:hk-tw-mo:roster";
const storage = new Map([[rosterKey, JSON.stringify({
  members: {}, snaps: {}, player: { vipRank: markup, characterRanks: { 1: markup }, bandItems: { 1: markup } },
})]]);
const character = { dataset: { char: "1" } };
const bandItem = { dataset: { bandItem: "1" } };
const settings = {
  querySelectorAll: (selector) => selector === "[data-char]" ? [character] : [bandItem],
};
const elements = new Map([["#tab-settings", settings]]);
const document = {
  querySelector(selector) {
    if (!selector.startsWith("#")) return null;
    if (!elements.has(selector)) elements.set(selector, { addEventListener() {} });
    return elements.get(selector);
  },
  querySelectorAll: () => [],
  addEventListener() {},
};
const master = {
  t: {
    MasterBand: [{ _id: 1 }],
    MasterCharacter: [{ _id: 1, _bandID: 1 }],
    MasterBandItem: [{ _id: 1, _bandId: 1 }],
  },
  text: () => "",
};
const Data = {
  REGIONS: { "hk-tw-mo": { label: "台港澳" } },
  safeGet: (key) => storage.get(key),
  safeSet: (key, value) => storage.set(key, value),
  safeRemove: (key) => storage.delete(key),
};
const source = require("./scripts.js").appSource();
const startup = /loadAll\(false\);\s*\}\)\(\);\s*$/;
assert.match(source, startup);
vm.runInNewContext(source.replace(startup, `
  state.master = master;
  renderAll = renderSettings;
  Object.assign(document, { confirmAction });
  loadRoster();
  renderSettings();
})();
`), { document, master, Data, Engine, location: { hostname: "example.test" }, navigator: {} }, { filename: "app.js" });

const vip = elements.get("#vip");
assert.equal(vip.value, 1);
assert.equal(character.value, "");
assert.equal(bandItem.value, "");
assert.ok(!settings.innerHTML.includes(markup), "settings must render existing stored text as data");

const loadFile = (roster) => elements.get("#importFile").onchange({
  target: { files: [{ text: async () => JSON.stringify(roster) }] },
});
const saved = () => JSON.parse(storage.get(rosterKey));

(async () => {
  await loadFile({
    player: { vipRank: markup, characterRanks: { 1: markup }, bandItems: { 1: markup } },
    members: [{ id: 1, level: markup }, { id: "__proto__", level: 30 }],
    snaps: [{ id: 1, level: markup }],
  });
  assert.deepEqual(saved(), {
    player: { vipRank: 1, characterRanks: {}, bandItems: {}, eventParameters: false },
    members: { 1: { level: 1, awake: 1, rank: 1 } },
    snaps: { 1: { level: 1, rank: 1 } },
  });
  assert.ok(!settings.innerHTML.includes(markup));

  await loadFile({
    player: { vipRank: "4", characterRanks: { 1: "25" }, bandItems: { 1: 8 }, eventParameters: true },
    members: [{ id: "1", level: "40", awake: 2, rank: 3, skillLevel: 4, gekisouSkillLevel: 2 }],
    snaps: [{ id: 1, level: 30, rank: 2, guess: true }],
  });
  assert.deepEqual(saved(), {
    player: { vipRank: 4, characterRanks: { 1: 25 }, bandItems: { 1: 8 }, eventParameters: true },
    members: { 1: { level: 40, awake: 2, rank: 3, skillLevel: 4, gekisouSkillLevel: 2 } },
    snaps: { 1: { level: 30, rank: 2, guess: true } },
  });
  assert.equal(vip.value, 4);
  assert.equal(character.value, 25);
  assert.equal(bandItem.value, 8);
  let finishRead;
  const reading = elements.get("#importFile").onchange({
    target: { files: [{ text: () => new Promise((resolve) => { finishRead = resolve; }) }] },
  });
  await loadFile({ members: [{ id: 2, level: 50 }] });
  finishRead(JSON.stringify({ members: [{ id: 3, level: 60 }] }));
  await reading;
  assert.equal(saved().members[2].level, 50, "late reads cannot replace a changed roster");
  assert.equal(document.confirmAction("preset"), false);
  assert.equal(document.confirmAction("clear"), false);
  assert.equal(document.confirmAction("delete"), false);
  assert.equal(document.confirmAction("delete"), true, "only a second identical action confirms");
  assert.equal(document.confirmAction("preset"), false);
  await loadFile({ members: [{ id: 2, level: 51 }] });
  assert.equal(document.confirmAction("preset"), false, "a roster change invalidates the confirmation");
  assert.equal(document.confirmAction("preset"), true);
  console.log("roster import, late reads, independent confirmations and settings rendering: ok");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
