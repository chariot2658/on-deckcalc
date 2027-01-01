// Exercise real settings, search results and handlers with the page's script list and a local master.
const assert = require("node:assert/strict");
const { appSource } = require("./scripts.js");
const path = require("node:path");
const vm = require("node:vm");
const Engine = require("../engine.js");
const root = path.resolve(__dirname, "../..");
const md = require("./music-data.js")(root);
const raw = Object.fromEntries(Engine.TABLES.map((t) => [t, require(path.join(root, "moenotes-masterdata/hk-tw-mo", t + ".json"))]));
const master = Engine.buildMaster(raw, "_traditionalChinese");
const data = new Map();
const Data = {
  REGIONS: { "hk-tw-mo": { label: "台港澳" } }, safeGet: (k) => data.get(k), safeSet: (k, v) => data.set(k, v),
  memberThumb: () => "", snapThumb: () => "",
};
const nodes = new Map();
const modes = ["fast", "standard", "precise"].map((value) => ({ value }));
const select = (id) => {
  if (!nodes.has(id)) nodes.set(id, {
    id, addEventListener() {}, isConnected: true, querySelector: select,
    querySelectorAll: (s) => s === "input[name=searchMode]" ? modes : [],
  });
  return nodes.get(id);
};
const page = vm.createContext({ console, Engine, Data, document: select("document"), navigator: {}, structuredClone });
page.window = page;
vm.runInContext(appSource().replace(/loadAll\(false\);\s*\}\)\(\);\s*$/, `
  Object.assign(globalThis, { state, loadSettings, renderCalc, refreshSchedule, renderResults, calculate, saveSettings });
})();`), page);
const preset = require("../presets/my-roster.json");
const entries = (list) => Object.fromEntries(list.map(({ id, ...v }) => [id, v]));
const { state } = page;
Object.assign(state, {
  master, perPower: Engine.perPowerFromMusicData(md), lengths: Engine.chartLengthsFromMusicData(md),
  battle: Engine.battleFromMusicData(md), skillWeights: Engine.skillWeightsFromMusicData(md),
  roster: { members: entries(preset.members.slice(0, 8)), snaps: entries(preset.snaps.slice(0, 5)), player: preset.player },
});
const s = state.settings;
const html = () => select("#results").innerHTML;
const settingsKey = "deckcalc:p:hk-tw-mo:settings";

(async () => {
  Object.assign(s, { eventId: 1, mode: "challenge", perfectRate: 98.7, cp: 400, comboBreaks: 1 });
  page.renderCalc();
  assert.equal(s.searchMode, "standard");
  const commitNumber = (key, min, max, value, expected) => {
    const input = Object.assign(select("#" + key), { min: String(min), max: String(max), value: String(value) });
    input.onchange();
    assert.equal(s[key], expected);
    assert.equal(input.value, String(expected));
  };
  commitNumber("multiPlayers", 2, 5, 9, 5);
  commitNumber("boosts", 0, 10, 2.75, 3);
  commitNumber("perfectRate", 50, 100, 106, 100);
  commitNumber("perfectRate", 50, 100, 98.7, 98.7);
  commitNumber("comboBreaks", 0, 20, 0.5, 0.5);
  commitNumber("comboBreaks", 0, 20, 1, 1);
  assert.match(select("#tab-calc").innerHTML, /value="standard" checked/);
  modes[2].onchange();
  assert.equal(page.loadSettings().searchMode, "precise");
  assert.equal(JSON.parse(data.get(settingsKey)).searchMode, "precise");
  await page.calculate();
  assert.ok(state.lastResults?.results.length >= 2, html().slice(0, 100));
  assert.equal(state.lastResults.input.searchMode, "precise");
  assert.equal(select("#result-status").hidden, true);
  const original = html();
  assert.match(original, /精確搜尋/);
  assert.match(original, /98\.7%/);
  assert.match(original, /每次（400 CP）/);
  assert.match(original, /比較隊伍與卡片差異/);
  const panel = select("#compare-panel");
  panel.open = true;
  panel.ontoggle();
  const body = select("#comparison-body");
  assert.match(body.innerHTML, /<th scope="col">#1<\/th><th scope="col">#2<\/th>/);
  assert.doesNotMatch(body.innerHTML, /NaN|undefined|Infinity/);
  const left = select("#compare-left"), right = select("#compare-right");
  left.value = "1";
  left.onchange();
  assert.equal(right.value, "0");
  assert.match(body.innerHTML, /<th scope="col">#2<\/th><th scope="col">#1<\/th>/);
  right.value = "1";
  right.onchange();
  assert.equal(left.value, "0");
  // In a saved result the displayed amounts must come from the matched common samples.
  const out = state.lastResults;
  const [first, second] = out.results;
  const row = { dataset: { id: String(first.chart.musicId) } };
  select("#saved-songs").querySelectorAll = (q) => q === ".song-row" ? [row] : [];
  const asPlayed = (d, points) => ({
    ...d, chart: first.chart, simPay: { value: 1e9, score: 1200000, points, items: 321, cp: 30, rankDist: [[4, 0.8], [3, 0.2]] },
  });
  const song = { type: 1, musicId: first.chart.musicId, saved: asPlayed(first, 1234), best: asPlayed(second, 1235) };
  const sample = {
    ...out, mode: "normal", input: { ...out.input, mode: "normal", boosts: 3, multi: { players: 5 }, objective: "points" },
    songs: [song], saved: true, simulated: true, groups: [{ type: 1, musicIds: [song.musicId], deck: song.saved, pool: [] }],
  };
  page.renderResults({ ...sample, comparing: true, songs: undefined });
  assert.match(html(), /已完成模擬/);
  assert.match(html(), /class="points">1,234 pt/);
  assert.doesNotMatch(html(), /saved-songs|NaN|undefined|Infinity/);
  page.renderResults(sample);
  row.onclick();
  const detail = () => select("#saved-deck").innerHTML;
  assert.match(detail(), /該歌最佳隊.*每場點數.*1 pt/);
  assert.match(detail(), /class="points">1,234 pt/);
  assert.match(detail(), /class="points">1,235 pt/);
  assert.doesNotMatch(detail(), /NaN|undefined|Infinity/);
  const query = select("#savedQ");
  const filter = query.oninput;
  filter({ target: { value: "no such song 123456" } });
  assert.match(select("#saved-rows").innerHTML, /沒有符合的歌曲/);
  assert.equal(detail(), "", "hide a filtered-out team's details");
  assert.equal(query.oninput, filter, "keep the input during composition");
  filter({ target: { value: "" } });
  assert.match(detail(), /class="points">1,235 pt/);
  song.best = song.saved;
  page.renderResults(sample);
  assert.match(detail(), /成員、隊長、快照與難度都相同/);
  assert.equal((detail().match(/class="result"/g) || []).length, 1);
  const onlyEstimate = (d, n) => ({ ...d, estScore: n, score: n + 0.9, simPay: { value: n + 0.9, score: n } });
  const estimates = { ...song, saved: onlyEstimate(first, 900000), best: onlyEstimate(second, 900010) };
  page.renderResults({
    ...sample, simulated: false, input: { ...sample.input, objective: "score" },
    songs: [estimates], groups: [{ ...sample.groups[0], deck: estimates.saved }],
  });
  assert.match(detail(), /class="points">900,000</);
  assert.match(detail(), /class="points">900,010</);
  assert.match(select("#saved-rows").innerHTML, /900,000.*900,010/s);
  assert.doesNotMatch(detail(), /回放與估分差|回放後|900,001|900,011|NaN|undefined/);
  page.renderResults(out);
  modes[0].onchange();
  assert.equal(select("#result-status").hidden, false);
  assert.equal(page.loadSettings().searchMode, "fast");
  Object.assign(s, { perfectRate: 95, comboBreaks: 7, cp: 800 });
  for (const o of Object.values(state.roster.members)) o.rank = o.rank === 5 ? 1 : 5;
  page.renderCalc();
  assert.equal(html(), original, "an old result keeps the original mode, accuracy, CP, card ranks and event bonuses");
  assert.equal(select("#result-status").hidden, false);
  Object.assign(s, { skip: true, skipRank: 4 });
  page.renderCalc();
  assert.match(select("#tab-calc").innerHTML, /<div class="row"[^>]* hidden>\s*<div class="field"><span>搜尋模式/);
  await page.calculate();
  assert.doesNotMatch(html(), /快速搜尋|精確搜尋/);
  assert.equal(state.lastResults.skipRank, 4);
  assert.equal(select("#result-status").hidden, true);
  // A limited Bad/Miss converter changes the score and must remain visible
  // in both the card and the comparison of two ranked formations.
  state.roster.members = entries([1, 6, 12, 18, 21, 3].map((id) => ({ id, level: 40, rank: 1, awake: 1 })));
  state.roster.snaps = entries([{ id: 75, level: 40, rank: 1 }]);
  Object.assign(s, { mode: "normal", objective: "score", skip: false, multi: false, scoreSong: 100054,
    maxLevel: 35, difficulties: ["expert"], perfectRate: 98, comboBreaks: 2 });
  page.renderCalc();
  await page.calculate();
  assert.match(html(), /BAD／MISS 轉 GOOD 最多 2 次/);
  assert.match(html(), /基礎分數約多 [\d,]+ 分/);
  panel.open = true;
  panel.ontoggle();
  assert.match(body.innerHTML, /BAD／MISS 轉 GOOD 上限/);
  assert.match(body.innerHTML, /保住的基礎分數/);
  assert.doesNotMatch(body.innerHTML, /NaN|undefined|Infinity/);
  const scoreOut = state.lastResults;
  const winner = { ...scoreOut.results[0], accuracy: 0.9, estScore: 850000, score: 850000, sim: { mean: 1100000 } };
  const estimate = { ...scoreOut.results[1], estScore: 910000, score: 910000 };
  page.renderResults({ ...scoreOut, results: [winner], songs: [estimate, winner] });
  const bySong = select("#songs").innerHTML;
  assert.match(bySong, /回放與估分差 \+140,000/);
  assert.ok(bySong.indexOf("990,000") >= 0 && bySong.indexOf("990,000") < bySong.indexOf("910,000"));
  assert.match(bySong, />回放<\/span>/);
  assert.match(bySong, />估分<\/span>/);
  assert.match(html(), />990,000<\/span>/);
  Object.assign(s, { comboBreaks: 0 });
  page.renderCalc();
  assert.match(html(), /轉判前斷 combo 2 次/);
  await page.calculate();
  assert.doesNotMatch(html(), /BAD／MISS 轉 GOOD 最多/);
  // On an imported profile a hidden, unreleased selection used to be sent
  // through even though the selector was showing "all songs".
  const next = master.musics.get(100121);
  let clock = +Engine.parseTime(next._startAt) - 1;
  page.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  };
  s.scoreSong = next._id;
  page.renderCalc();
  assert.doesNotMatch(select("#tab-calc").innerHTML, /<option value="100121"/);
  await page.calculate();
  assert.equal(state.lastResults.input.musicIds, null);
  assert.ok(state.lastResults.songs.length > 1);
  assert.ok(!state.lastResults.songs.some((d) => d.chart.musicId === next._id));
  select("#event").value = String(s.eventId);
  select("#tab-trial").classList = { contains: () => false };
  const openComparison = select("#compare-left").onchange;
  clock++;
  page.refreshSchedule();
  assert.match(select("#scoreSong").innerHTML, /<option value="100121" selected/);
  assert.equal(select("#compare-left").onchange, openComparison, "opening a song keeps the current comparison");
  assert.equal(select("#result-status").hidden, false);
  await page.calculate();
  assert.equal(state.lastResults.input.musicIds[0], next._id);
  assert.equal(state.lastResults.songs[0].chart.musicId, next._id);
  assert.equal(select("#result-status").hidden, true);
  // Masterdata may announce a challenge song before the chart files arrive.
  const [pending, ready] = Engine.eventSpecialSongs(master, master.events.get(1), "challenge").map((r) => r.musicId);
  const chart = master.musics.get(pending);
  const perPower = state.perPower;
  state.perPower = new Map(perPower);
  for (const key of ["_easyID", "_normalID", "_hardID", "_expertID"]) state.perPower.delete(chart[key]);
  Object.assign(s, { mode: "challenge", eventId: 1, scoreSong: pending });
  page.renderCalc();
  await page.calculate();
  assert.equal(state.lastResults.error, "no-charts");
  assert.ok(html().includes(master.text(chart._titleTextID)), html());
  assert.match(html(), /更新資料/);
  assert.doesNotMatch(html(), /放寬/);
  s.scoreSong = ready;
  await page.calculate();
  assert.ok(state.lastResults.results.length);
  assert.doesNotMatch(html(), /還沒有計分資料|還沒有譜面資料/);
  s.scoreSong = 0;
  await page.calculate();
  assert.ok(state.lastResults.results.length);
  assert.ok(!state.lastResults.songs.some((d) => d.chart.musicId === pending));
  assert.match(html(), /挑戰曲.*更新資料/);
  state.perPower = perPower;
  s.scoreSong = pending;
  await page.calculate();
  assert.equal(state.lastResults.results[0].chart.musicId, pending);
  assert.doesNotMatch(html(), /還沒有計分資料|還沒有譜面資料/);
  s.maxLevel = 1;
  await page.calculate();
  assert.match(html(), /放寬/);
  assert.doesNotMatch(html(), /更新資料/);
  data.set(settingsKey, JSON.stringify({ searchMode: "constructor" }));
  assert.equal(page.loadSettings().searchMode, "standard");
  console.log("result snapshots, search presets, profile persistence and manual skip OK");
})().catch((err) => { console.error(err); process.exitCode = 1; });
