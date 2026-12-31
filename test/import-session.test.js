// A late decode/download from an old profile cannot add cards or clear the new busy state.
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { read } = require("./scripts.js");
const nodes = new Map();
const $ = (key) => {
  if (!nodes.has(key)) nodes.set(key, { querySelectorAll: () => [] });
  return nodes.get(key);
};
const state = {
  master: { t: { MasterMemberCard: [{ _id: 1, _assetID: 10 }] } },
  version: { version: 1 }, settings: { region: "hk-tw-mo" },
};
let decoded = 0, closed = 0, detected = 0, analyzed = 0;
const pending = [];
const context = vm.createContext({
  console, setTimeout, document: { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData() { return {}; } }) }) },
  createImageBitmap: () => new Promise((done) => {
    pending.push(() => { decoded++; done({ width: 100, height: 100, close() { closed++; } }); });
  }),
  Data: { memberThumb: () => "thumbnail" },
  fetch: async () => ({ ok: true, blob: async () => ({}) }),
  Recognize: {
    detectGrid: () => { detected++; return { kind: "member" }; },
    thumbFeature: () => [],
    analyze: () => { analyzed++; return { cards: [] }; },
  },
});
vm.runInContext(read("ui/import.js"), context);
const tab = context.createImportTab({ $, state, esc: String });
const begin = (name) => tab.importFiles([{ type: "image/png", name }]);
const turn = () => new Promise((resolve) => setImmediate(resolve));
const html = () => $("#tab-import").innerHTML;
(async () => {
  const old = begin("old.png");
  tab.clearImport();
  const active = begin("active.png");
  pending.shift()();
  await old;
  assert.equal(detected, 0);
  assert.match(html(), /處理中/);
  assert.doesNotMatch(html(), /old\.png/);

  pending.shift()();
  await turn();
  assert.equal(detected, 1);
  assert.equal(pending.length, 1, "waiting for thumbnail");
  tab.clearImport();
  state.settings.region = "jp";
  const next = begin("next.png");
  pending.shift()();
  await active;
  assert.equal(analyzed, 0);
  assert.match(html(), /處理中/);
  pending.shift()();
  await turn();
  pending.shift()();
  await next;
  assert.equal(analyzed, 1);
  assert.equal(decoded, closed);
  assert.match(html(), /next\.png/);
  assert.doesNotMatch(html(), /處理中|old\.png|active\.png/);
  console.log("profile changes during screenshot and thumbnail decoding OK");
  await testReview();
})().catch((err) => { console.error(err); process.exitCode = 1; });

// Drive the actual review and apply handlers without private images or network requests.
async function testReview() {
  const noop = () => {};
  const member = { _id: 1, _assetID: 10 };
  const snap = { _id: 4, _assetID: 40 };
  const state = {
    master: {
      t: { MasterMemberCard: [member], MasterSupportCard: [snap] },
      memberCards: new Map([1, 2, 3].map(id => [id, { ...member, _id: id }])), snaps: new Map([[4, snap]]),
    },
    version: { version: 1 }, settings: { region: "hk-tw-mo" },
    roster: {
      members: { 1: { level: 25 }, 2: { level: 26 }, 3: { level: 27 } },
      snaps: { 4: { level: 35 }, 5: { level: 36 } },
    },
  };
  const rows = new Map();
  const find = (selector, row) => row?.dataset ? (row[selector] ??= {}) : $(selector);
  $("#tab-import").querySelectorAll = () => {
    rows.clear();
    for (const [, key] of html().matchAll(/data-key="([^"]+)"/g)) rows.set(key, { dataset: { key } });
    return [...rows.values()];
  };
  const card = (id, level, sure = true) => ({
    id, alternatives: [2], level: { level, sure: true }, dist: 0, sure, cell: { x: 0, y: 0, w: 8, h: 8 },
  });
  const images = [];
  Object.assign(context, {
    createImageBitmap: async () => ({ width: 8, height: 8 }),
    document: { createElement: () => ({ getContext: () => ({ drawImage: noop, getImageData: noop }), toDataURL: String }) },
    Engine: { memberLimits: (_m, card) => ({ maxAwake: 1, limit: () => card._id === 2 ? 60 : 30 }), snapLimit: () => 50 },
    Data: { memberThumb: String, snapThumb: String },
    Recognize: {
      detectGrid: () => images.shift(), thumbFeature: noop,
      analyze: (data, refs, grid) => grid.cards ? grid : null,
    },
  });
  const review = context.createImportTab({
    $: find, state, esc: String, rosterLevel: Number, cardName: String, memberTitle: String, snapTitle: String,
    rarityName: String, typeDot: String, saveRoster: noop, renderCalc: noop, renderMembers: noop, renderSnaps: noop,
  });
  const readShots = (...shots) => {
    images.push(...shots);
    return review.importFiles(shots.map((s, i) => ({ type: "image/png", name: i + ".png" })));
  };
  const change = (key, selector, target) => rows.get(key)[selector].onchange({ target });
  const apply = () => {
    $("#imp-remove").checked = true;
    $("#imp-apply").onclick();
  };

  await readShots({ kind: "member", cards: [card(1, 10), card(2, 20)] }, { kind: "snap", cards: [card(4, 30)] });
  assert.match(html(), /成員卡 1 張、快照 1 張/);
  change("member:1", ".i-inc", { checked: false });
  change("snap:4", ".i-inc", { checked: false });
  assert.match(html(), /移除截圖中沒出現的成員卡 1 張（/);
  assert.match(html(), /保留 Lv 25/);
  apply();
  assert.equal(state.roster.members[1].level, 25, "unchecked member stays unchanged");
  assert.equal(state.roster.members[2].level, 20);
  assert.equal(state.roster.members[3], undefined);
  assert.deepEqual(state.roster.snaps, { 4: { level: 35 }, 5: { level: 36 } });
  assert.match(html(), /移除 1 張/);

  await readShots({ kind: "member", cards: [card(1, 99)] }, { kind: "snap", cards: null });
  assert.match(html(), /id="imp-remove" disabled/);
  assert.match(html(), /沒有辨識到卡片/);
  apply();
  assert.equal(state.roster.members[1].level, 25, "an impossible reading does not overwrite a known level");
  assert.equal(state.roster.members[2].level, 20, "a failed shot blocks deletion even if the checkbox is forced on");

  await readShots({ kind: "member", cards: [card(1, 45, false)] });
  assert.match(html(), /class="i-level" [^>]+value=""/);
  change("member:1", ".i-id", { value: "2" });
  assert.match(html(), /class="i-level" [^>]+value="45"/, "choosing the correct rarity restores a valid OCR level");
  $("#imp-apply").onclick();
  assert.equal(state.roster.members[2].level, 45);
  await readShots({ kind: "member", cards: [card(1, 45, false)] });
  change("member:1", ".i-level", { value: "28" });
  change("member:1", ".i-id", { value: "2" });
  assert.match(html(), /class="i-level" [^>]+value="28"/, "manual correction overrides OCR");
  $("#imp-clear").onclick();

  await readShots({ kind: "member", cards: [card(1, 15, false), card(2, 18)] });
  change("member:1", ".i-id", { value: "2" });
  assert.deepEqual([...rows.keys()], ["member:2"]);
  assert.match(html(), /套用 1 張到清單/);
  assert.match(html(), /1 張請確認/, "two conflicting readings need review");
  await readShots({ kind: "member", cards: [card(2, 15)] });
  assert.match(html(), /1 張請確認/, "a third screenshot cannot silently settle conflicting levels");
  assert.match(html(), /class="i-level" [^>]+value="18"/);
  change("member:2", ".i-level", { value: "17" });
  assert.doesNotMatch(html(), /1 張請確認/);
  console.log("screenshot review, opt-outs, incomplete imports and corrected duplicates OK");
}
