/* UI of the event deck calculator. Plain browser script: Engine (engine.js), Data (data.js) and Recognize
 * (recognize.js) are globals. */
(function () {
  "use strict";

  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (n) => Number(n).toLocaleString("en-US");
  const pct = (bp) => (bp / 100).toLocaleString("en-US", { maximumFractionDigits: 1 }) + "%";

  const TYPE_KEYS = { 1: "Red", 2: "Blue", 3: "Green", 4: "Yellow", 5: "Purple" };
  const DIFF_NAMES = { easy: "EASY", normal: "NORMAL", hard: "HARD", expert: "EXPERT" };
  const RANK_LABEL = { 1: "E", 2: "D", 3: "C", 4: "B", 5: "A", 6: "S", 7: "SS" };

  // ---------------------------------------------------------------------------------------------------------------
  // State

  const DEFAULT_SETTINGS = {
    region: "hk-tw-mo",
    eventId: null,
    mode: "normal",
    boosts: 3,
    cp: 200,
    maxLevel: 27,
    difficulties: ["easy", "normal", "hard", "expert"],
    objective: "points",
    topK: 5,
    searchMode: "standard",
    perfectRate: 100, // %, of judged notes
    comboBreaks: 0, // Miss + Bad per live
    importMaxLevel: false,
    songSort: "live",
    songPick: "live",
    songOverhead: 40,
    multi: false,
    multiPlayers: 5,
    // "auto": the others are unknown (Engine.opponentLevels: their average log-uniform over Engine.OPPONENT_RANGE, the
    // Gekisou rank averaged over the room); "known": multiOthersAvg and multiGekisouRank as set.
    multiOpponents: "auto",
    multiOthersAvg: 5000000,
    multiGekisouRank: 3, // assumed rank in every Gekisou range
    multiJustRate: 50, // %, of the Just-count ranges' notes
    // A public room draws its song: "saved" (a deck saved per Gekisou range type, switched to after the draw) or "random"
    // (one deck for every song); "pick": a private room choosing its song.
    multiSong: "saved",
    scoreSong: 0, // objective "score": the song to play (live music id), 0 = every song (challenge: every challenge song)
    // mode "arena" (激奏舞台): the league (MasterArenaLeague id, one per band), the arena rank group the LP table shows
    // (1 新手 … 5 白金) and the room size.
    arenaLeague: 1,
    arenaTier: 1,
    arenaPlayers: 5,
    skip: false,
    skipRank: 0, // 0 = auto, 2(D)..7(SS)
  };

  // Profiles (設定檔) each keep their own settings (region included), roster and backup reminder, under
  // deckcalc:p:{id}:{settings|roster|unsaved}. deckcalc:profiles = {active, list: [{id, name}]}.
  const pkey = (id, k) => "deckcalc:p:" + id + ":" + k;
  const profiles = loadProfiles();
  const activeProfile = () => profiles.list.find((p) => p.id === profiles.active);
  const saveProfiles = () => Data.safeSet("deckcalc:profiles", JSON.stringify(profiles));
  const loadSettings = () => {
    const s = { ...DEFAULT_SETTINGS, ...loadJson(pkey(profiles.active, "settings"), {}) };
    if (!Object.hasOwn(Data.REGIONS, s.region)) s.region = DEFAULT_SETTINGS.region;
    if (!Array.isArray(s.difficulties) || s.difficulties.some((d) => !Object.hasOwn(DIFF_NAMES, d))) {
      s.difficulties = [...DEFAULT_SETTINGS.difficulties];
    }
    s.searchMode = Engine.searchBudget(s.searchMode).id;
    // The score-mode branch had a third mode; it is now the score objective of a normal live.
    if (s.mode === "score") Object.assign(s, { mode: "normal", objective: "score" });
    return s;
  };

  // Before profiles, settings were global and the roster was kept per region: each region with a roster (and the
  // region last used) becomes a profile named after it. The old keys are left in place.
  function loadProfiles() {
    const reg = loadJson("deckcalc:profiles", null);
    if (reg && Array.isArray(reg.list) && reg.list.length) {
      if (!reg.list.some((p) => p.id === reg.active)) reg.active = reg.list[0].id;
      return reg;
    }
    const old = loadJson("deckcalc:settings", {});
    const current = Object.hasOwn(Data.REGIONS, old.region) ? old.region : DEFAULT_SETTINGS.region;
    const list = [];
    for (const region of Object.keys(Data.REGIONS)) {
      const roster = Data.safeGet("deckcalc:roster:" + region);
      if (!roster && region !== current) continue;
      list.push({ id: region, name: Data.REGIONS[region].label });
      Data.safeSet(pkey(region, "settings"), JSON.stringify({ ...old, region, eventId: region === current ? old.eventId || null : null }));
      if (roster) Data.safeSet(pkey(region, "roster"), roster);
      const unsaved = Data.safeGet("deckcalc:unsaved:" + region);
      if (unsaved) Data.safeSet(pkey(region, "unsaved"), unsaved);
    }
    const out = { active: current, list };
    Data.safeSet("deckcalc:profiles", JSON.stringify(out));
    return out;
  }

  const profileView = () => ({
    filters: { m: { band: "", rarity: "", owned: false, bonus: false, q: "" }, s: { band: "", rarity: "", owned: false, bonus: false, q: "" } },
    trial: { goal: "just", ownedOnly: null, minLevel: 1, maxLevel: null, difficulties: ["easy", "normal", "hard", "expert"], bandId: "", missionId: 0, tryOnly: false, minNotes: 0, showAllCharts: false, scoreId: 0, mixTargets: { just: 0, combo: 0, luck: 0 } },
  });

  const state = {
    settings: loadSettings(),
    roster: null, // {members: {id: {level, awake, rank, skillLevel, gekisouSkillLevel, guess}}, snaps: {id: {level, rank, guess}}, player}
    master: null,
    version: null,
    perPower: null,
    lengths: null,
    chartNotes: null,
    skillWeights: null,
    battle: null, // Engine.battleFromMusicData: multiplayer lives with Gekisou
    replay: null, // {musicDataUrl, pointer}: the replay simulation named by music-data.json
    simCache: new Map(), // deck request JSON -> pending or resolved order scores
    worker: null,
    workerReady: null,
    lastResults: null,
    ...profileView(),
  };

  function loadJson(key, fallback) {
    try {
      const v = Data.safeGet(key);
      return v ? JSON.parse(v) ?? fallback : fallback;
    } catch (e) {
      return fallback;
    }
  }
  // Sorting results and changing screenshot import preferences do not change a calculated deck.
  let calculationId = 0;
  let loadingId = 0;
  let activeCalculation = null;
  const schedule = createCalcSchedule(Engine);
  let stopSchedule = null;
  // Compare exactly the card fields sent to search. A level-one skill may
  // be omitted after editing, and a screenshot review flag never affects play.
  function calculationRoster() {
    return {
      members: Object.entries(state.roster.members).map(([id, o]) => ({
        id: Number(id), level: rosterLevel(o.level), awake: o.awake || 1, rank: o.rank || 1, skillLevel: o.skillLevel || 1, gekisouSkillLevel: o.gekisouSkillLevel || 1,
      })),
      snaps: Object.entries(state.roster.snaps).map(([id, o]) => ({ id: Number(id), level: rosterLevel(o.level), rank: o.rank || 1 })),
      player: structuredClone(state.roster.player),
    };
  }

  function calculationKey() {
    const { songSort, importMaxLevel, songOverhead, ...settings } = state.settings;
    if (settings.songPick === "minute") settings.songOverhead = songOverhead;
    const now = new Date();
    const scope = state.master && schedule.scope(state.master, settings, currentEvent(now), now);
    return JSON.stringify([profiles.active, settings, state.roster && calculationRoster(), scope]);
  }
  function refreshCalculationStatus() {
    const status = $("#result-status");
    if (!status) return;
    const stale = state.lastResults && state.lastResults.key !== calculationKey();
    status.hidden = !stale;
    status.textContent = stale ? "計算條件或可用曲目已變更。下方保留上次結果，請重新計算。" : "";
  }
  function saveSettings() {
    Data.safeSet(pkey(profiles.active, "settings"), JSON.stringify(state.settings));
    refreshCalculationStatus();
  }
  const rosterKey = () => pkey(profiles.active, "roster");

  function rosterLevel(value, fallback = 1) {
    const level = typeof value === "number" || typeof value === "string" ? Number(value) : 0;
    return Number.isSafeInteger(level) && level > 0 ? level : fallback;
  }

  const characterRankLimit = () => state.master?.characterRankBonus?.at(-1)?.[0] || 50;
  function rosterLevelsById(levels, limit = Infinity) {
    const result = {};
    if (!levels || typeof levels !== "object") return result;
    for (const [key, value] of Object.entries(levels)) {
      const id = rosterLevel(key, 0);
      const level = rosterLevel(value, 0);
      if (id && level) result[id] = Math.min(limit, level);
    }
    return result;
  }

  function rosterPlayer(player) {
    return {
      ...player,
      vipRank: Math.min(30, rosterLevel(player?.vipRank)),
      characterRanks: rosterLevelsById(player?.characterRanks, characterRankLimit()),
      bandItems: rosterLevelsById(player?.bandItems),
      eventParameters: Boolean(player?.eventParameters),
    };
  }

  function loadRoster() {
    const r = loadJson(rosterKey(), null);
    // Recover each collection independently if an older save is incomplete.
    const record = (x) => x && typeof x === "object" && !Array.isArray(x);
    const cards = (xs) => record(xs) ? Object.fromEntries(Object.entries(xs).filter(([id, o]) => rosterLevel(id, 0) && record(o))) : {};
    state.roster = { members: cards(r?.members), snaps: cards(r?.snaps), player: rosterPlayer(r?.player) };
  }
  // The roster lives only in this browser, so changes not yet exported are tracked (ISO time of the first one, per
  // profile) to remind the user to back up.
  const unsavedKey = () => pkey(profiles.active, "unsaved");
  const BACKUP_REMIND_MS = 24 * 3600 * 1000;
  // Ignore asynchronous reads and backup acknowledgements after a profile or roster change.
  let rosterRevision = 0;
  function saveRoster() {
    rosterRevision++;
    Data.safeSet(rosterKey(), JSON.stringify(state.roster));
    refreshCalculationStatus();
    if (!Data.safeGet(unsavedKey())) Data.safeSet(unsavedKey(), new Date().toISOString());
    askPersist();
    renderBackupHint();
  }
  function markBackedUp() {
    Data.safeRemove(unsavedKey());
    renderBackupHint();
  }
  const rosterEmpty = () => !Object.keys(state.roster.members).length && !Object.keys(state.roster.snaps).length;

  // Asks the browser not to evict the site's storage. Chrome and Edge decide silently, Firefox asks the user, Safari
  // may still drop it after 7 days without a visit. Only asked once there is a roster to keep.
  let persistAsked = false;
  function askPersist() {
    if (persistAsked || rosterEmpty() || !(navigator.storage && navigator.storage.persist)) return;
    persistAsked = true;
    navigator.storage.persist().then(renderBackupHint, () => {});
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Master helpers

  const T = (id) => state.master.text(id);
  const cardName = (c) => T(c._nameTextID);
  const memberTitle = (c) => T(c._subtitleTextID);
  const snapTitle = (s) => T(s._descriptionTextID);
  const bandName = (id) => (state.master.bands.get(id) ? T(state.master.bands.get(id)._nameTextID) : "");
  const charName = (id) => (state.master.characters.get(id) ? T(state.master.characters.get(id)._nameTextID) : "");
  const typeName = (t) => T("CardType_" + TYPE_KEYS[t] + "_Name") || TYPE_KEYS[t];
  const tagName = (id) => (state.master.tags.get(id) ? T(state.master.tags.get(id)._nameTextID) : "#" + id);
  const musicTitle = (id) => (state.master.musics.get(id) ? T(state.master.musics.get(id)._titleTextID) : "#" + id);
  const RARITY_NAMES = { 2: "R", 3: "SR", 4: "SSR", 10: "特殊" };
  const rarityName = (r) => RARITY_NAMES[r] || "★" + r;
  const liveSkillName = (c) => {
    const g = state.master.liveSkills.get(c._liveSkillID);
    return g ? "演出技能：" + T(g._nameTextID) : "";
  };
  const gekisouSkillName = (c) => {
    const g = state.master.gekisouSkills.get(c._gekisouSkillID);
    return g ? "激奏技能：" + T(g._nameTextID) : "";
  };
  const typeDot = (t) => `<span class="type-dot t${esc(t)}" title="${esc(typeName(t))}"></span>`;

  function events() {
    return state.master.t.MasterEvent.slice().sort((a, b) => Engine.parseTime(b._startAt) - Engine.parseTime(a._startAt));
  }

  function currentEvent(now = new Date()) {
    const id = state.settings.eventId;
    return (id && state.master.events.get(id)) || Engine.currentEvent(state.master, now);
  }

  function eventName(e) {
    return T(e._nameTextId) || "活動 #" + e._id;
  }

  // Event bonus of a catalogue card at the owned (or first) rank.
  function cardBonus(kind, id, card, e = currentEvent()) {
    if (!e) return { point: 0, item: 0, param: 0 };
    const own = card || (kind === "member" ? state.roster.members[id] : state.roster.snaps[id]);
    const rank = own ? own.rank || 1 : 1;
    let view;
    if (kind === "member") {
      const c = state.master.memberCards.get(id);
      view = Engine.memberView(state.master, { id, level: 1, awake: 1, rank }, {});
      if (!view && c) return { point: 0, item: 0, param: 0 };
    } else {
      view = Engine.snapView(state.master, { id, level: 1, rank });
    }
    return Engine.cardEventBonus(Engine.eventEffects(state.master, e._id), view);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Loading

  function setLoading(text) {
    const el = $("#loading");
    if (text === null) el.classList.add("hidden");
    else {
      el.classList.remove("hidden");
      $("#loading-text").textContent = text;
    }
  }

  const regionOptions = (sel) => Object.entries(Data.REGIONS)
    .map(([k, v]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${esc(v.label)}</option>`)
    .join("");

  function changeRegion(e) {
    // Card ids are shared by regions, but event ids are not.
    state.settings.region = e.target.value;
    state.settings.eventId = null;
    saveSettings();
    loadAll(false);
  }

  // Removing the old controls before the first await also prevents a focused
  // input or a failed download from saving profile A's roster under profile B.
  function clearLoadedProfile() {
    stopWorker();
    resetResultView();
    Object.assign(state, {
      ...profileView(),
      master: null, version: null, roster: null, perPower: null, lengths: null, chartNotes: null,
      skillWeights: null, battle: null, replay: null, lastResults: null,
    });
    $("#jump-back").hidden = true;
    $("#data-status").textContent = "";
    $(".tabs").hidden = true;
    for (const pane of document.querySelectorAll(".tab")) pane.replaceChildren();
  }

  async function loadAll(force) {
    const loadId = ++loadingId;
    stopSchedule?.();
    stopSchedule = null;
    rosterRevision++;
    clearImport();
    calculationId++;
    activeCalculation = null;
    clearLoadedProfile();
    const region = state.settings.region;
    renderProfileSelect();
    setLoading("讀取 masterdata 版本…");
    try {
      if (force) await Data.clearAll();
      const loadMd = (maxAge) =>
        Data.loadMusicData(force, maxAge).catch((e) => {
          console.warn(e);
          return null;
        });
      let [mst, md] = await Promise.all([
        Data.loadMaster(region, Engine.TABLES, (d, n) => loadId === loadingId && setLoading(`下載 masterdata… ${d}/${n}`)),
        loadMd(),
      ]);
      if (loadId !== loadingId) return;
      setLoading("整理資料…");
      const lang = (Data.REGIONS[region] || Data.REGIONS["hk-tw-mo"]).text;
      const master = Engine.buildMaster(mst.raw, lang);
      // A new song's charts come out a while after the master lists it (a new event's song), so while
      // music-data lacks a song, check it again hourly instead of daily.
      if (md && !force) {
        const have = new Set((md.songs || []).map((x) => x.id));
        if (master.t.MasterLiveMusic.some((mu) => !have.has(mu._id))) md = (await loadMd(3600e3)) || md;
      }
      if (loadId !== loadingId) return;
      state.master = master;
      state.version = mst;
      state.perPower = md ? Engine.perPowerFromMusicData(md) : new Map();
      state.lengths = md ? Engine.chartLengthsFromMusicData(md) : new Map();
      state.chartNotes = md ? Engine.chartNotesFromMusicData(md) : new Map();
      state.skillWeights = md ? Engine.skillWeightsFromMusicData(md) : null;
      state.battle = md ? Engine.battleFromMusicData(md) : null;
      state.replay = md && md.replay ? { musicDataUrl: Data.MUSIC_DATA_URL, pointer: md.replay } : null;
      $("#data-status").textContent =
        `資料版本 ${String(mst.version).slice(0, 8)} · 更新於 ${new Date(mst.verifiedAt).toLocaleString()}` +
        (md ? "" : " · 譜面資料載入失敗");
      startWorker(mst.raw, lang);
      loadRoster();
      askPersist();
      clearImport();
      renderAll();
      $(".tabs").hidden = false;
      stopSchedule = schedule.watch(master, () => {
        if (loadId === loadingId) refreshSchedule();
      }, window, document);
    } catch (e) {
      if (loadId !== loadingId) return;
      console.error(e);
      clearLoadedProfile();
      showTab("calc");
      $("#tab-calc").innerHTML = `<div class="panel" role="alert"><h2>資料載入失敗</h2><p>${esc(e.message)}</p>
        <p>請確認網路連線後按「更新資料」重試，也可以切換設定檔或區服。</p>
        <label class="field"><span>目前設定檔的區服</span><select id="profileRegion">${regionOptions(region)}</select></label></div>`;
      $("#profileRegion").onchange = changeRegion;
    } finally {
      if (loadId === loadingId) setLoading(null);
    }
  }

  const { startWorker, stopWorker, workerCall, runSearch, runSaved, simulateDecks } = createWorkerClient(state, Engine);

  // ---------------------------------------------------------------------------------------------------------------
  // Rendering

  function renderAll() {
    renderProfileSelect();
    renderCalc();
    if ($("#tab-trial").classList.contains("active")) renderTrial();
    renderMembers();
    renderSnaps();
    renderImport();
    renderSettings();
  }

  const regionLabel = (r) => (Data.REGIONS[r] || { label: r }).label;
  // A profile's name, with its region when the name does not already say it.
  function profileLabel(p) {
    const region = p.id === profiles.active ? state.settings.region : (loadJson(pkey(p.id, "settings"), {}).region || DEFAULT_SETTINGS.region);
    return p.name === regionLabel(region) ? p.name : `${p.name}（${regionLabel(region)}）`;
  }

  function renderProfileSelect() {
    const sel = $("#profile");
    sel.innerHTML = profiles.list
      .map((p) => `<option value="${esc(p.id)}" ${p.id === profiles.active ? "selected" : ""}>${esc(profileLabel(p))}</option>`)
      .join("");
  }

  function switchProfile(id) {
    if (!profiles.list.some((p) => p.id === id)) return;
    profiles.active = id;
    saveProfiles();
    state.settings = loadSettings();
    state.lastResults = null;
    loadAll(false);
  }

  // A new profile, empty or a copy of the current one (settings and roster), made active.
  function addProfile(name, region, copy) {
    const id = "p" + Date.now().toString(36);
    const settings = copy ? { ...state.settings, region } : { ...DEFAULT_SETTINGS, region };
    if (region !== state.settings.region) settings.eventId = null;
    Data.safeSet(pkey(id, "settings"), JSON.stringify(settings));
    if (copy) Data.safeSet(pkey(id, "roster"), JSON.stringify(state.roster));
    profiles.list.push({ id, name });
    switchProfile(id);
  }

  function deleteProfile() {
    const id = profiles.active;
    for (const k of ["settings", "roster", "unsaved"]) Data.safeRemove(pkey(id, k));
    profiles.list = profiles.list.filter((p) => p.id !== id);
    switchProfile(profiles.list[0].id);
  }

  // --- event rules ---

  function effectCondition(e) {
    const m = state.master;
    const parts = [];
    if (e._memberCardId > 0) {
      const c = m.memberCards.get(e._memberCardId);
      if (c) parts.push(esc(`${rarityName(c._rarity)} ${cardName(c)}「${memberTitle(c)}」`));
    }
    if (e._supportCardId > 0) {
      const s = m.snaps.get(e._supportCardId);
      if (s) parts.push(esc(`${rarityName(s._rarity)} ${cardName(s)}「${snapTitle(s)}」`));
    }
    if (e._characterId > 0) parts.push(esc(charName(e._characterId)));
    if (e._bandId > 0) parts.push(esc(bandName(e._bandId)));
    if (e._cardType > 0) parts.push(typeDot(e._cardType) + " " + esc(typeName(e._cardType)));
    if (e._tagId > 0) parts.push("標籤 " + esc(tagName(e._tagId)));
    return parts.length ? parts.join("、") : "全部";
  }

  function renderRules(ev) {
    const effects = Engine.eventEffects(state.master, ev._id);
    const rows = new Map();
    for (const e of effects) {
      const key = [e._resourceTypeConstraint, e._memberCardId, e._supportCardId, e._characterId, e._bandId, e._cardType, e._tagId].join(":");
      if (!rows.has(key)) rows.set(key, { e, vals: {} });
      rows.get(key).vals[e._eventBonusType] = [1, 2, 3, 4, 5].map((r) => e["_rank" + r + "EffectValue"]);
    }
    const range = (v) => (v ? `${pct(v[0])} → ${pct(v[4])}` : "—");
    const body = [...rows.values()]
      .map(({ e, vals }) => `<tr>
        <td>${e._resourceTypeConstraint === 2 ? "成員卡" : "快照"}</td>
        <td>${effectCondition(e)}</td>
        <td class="num tag-point">${range(vals[0])}</td>
        <td class="num tag-item">${range(vals[1])}</td>
        <td class="num tag-param">${range(vals[2])}</td></tr>`)
      .join("");
    const hasTry = Engine.eventHasTry(state.master, ev);
    const paramScope = hasTry ? "只在試煉樂曲反映在綜合力與分數上" : "只在挑戰 Live 反映在遊戲顯示的綜合力與分數上（已驗證）";
    return `<div class="table-scroll" role="region" aria-label="活動加成" tabindex="0"><table class="rules event-rules"><thead><tr><th>對象</th><th>條件</th><th>活動點數</th><th>活動道具</th><th>數值</th></tr></thead><tbody>${body}</tbody></table></div>
      <p class="note">數值是覺醒／開放上限 1 → 5 的加成，同一張卡符合多個條件時會疊加。成員卡的加成決定活動點數，快照的加成決定活動道具（已用遊戲結算畫面驗證）。「數值」加成${paramScope}，一般 Live 預設不計入。</p>`;
  }

  // --- calc tab ---

  const wan = (x) => `${fmt(Math.round(x / 1e4))} 萬`;
  const OPPONENTS_HELP = `選隊時還不知道會配到誰。「不確定」時，把其他玩家的平均分數當成 ${wan(Engine.OPPONENT_RANGE[0])}～${wan(Engine.OPPONENT_RANGE[1])}之間的各種情況，激奏每段的名次當成第 1 名到最後一名的各種情況，選平均起來最好的隊伍（全卡池實測：比事先知道對手的平均分數只少約 1%）。和朋友開私人房、知道對手大概多強時，選「我知道大概」再填數字。`;
  // Keep the choice with this profile. Manual skip only applies the chosen rank and has no replay budget.
  function searchHint(s) {
    const b = Engine.searchBudget(s.searchMode);
    const scope = isSkipOf(s) ? `每首最多比較 ${b.recordPool} 支開紀錄隊。`
      : savedOf(s) || s.mode === "arena" ? `每組最多 ${b.savedPool} 組成員，LUCK 譜面最後比較 ${b.showRuns} 局。`
      : s.objective === "score" ? (s.mode === "normal" && !schedule.selected(state.master, s, currentEvent()) && Number.isFinite(b.scoreSongs)
        ? `從全曲找高分時，最多量測 ${b.scoreSongs} 首的快照技能。`
        : b.scoreChartMargin === 1 ? "量測符合條件的所有難度。" : `量測預估分數與單曲最佳相差 ${Math.round(100 * b.scoreChartMargin)}% 以內的難度。`)
      : randomSongOf(s) ? `最多取 ${Math.max(b.savedPool, s.topK)} 隊，逐首比較平均收益。`
      : `每首最多比較 ${s.mode === "normal" ? b.songPool : b.replayPool} 支候選隊伍，另計總榜入圍隊伍。`;
    const note = b.id === "fast" ? "適合先試算，可能漏掉接近的隊伍。"
      : b.id === "precise" ? "耗時較長，候選外仍可能有更好的配隊。" : "兼顧速度與搜尋範圍。";
    return scope + note;
  }

  function refreshSchedule() {
    const s = state.settings;
    const ev = currentEvent();
    const changedEvent = ev?._id !== Number($("#event")?.value);
    if (changedEvent || s.mode === "arena") {
      renderCalc();
    } else {
      // A song release can change the options or the current calculation's
      // scope. Leave focused inputs, open comparisons and song details intact.
      if (s.mode === "normal") {
        $("#scoreSong").innerHTML = scoreSongOptions(s, ev);
        $("#searchHint").textContent = searchHint(s);
      }
      refreshCalculationStatus();
    }
    if ($("#tab-trial").classList.contains("active")) renderTrial();
    if (changedEvent) {
      renderMembers();
      renderSnaps();
    }
  }

  function renderCalc() {
    const s = state.settings;
    const ev = currentEvent();
    const el = $("#tab-calc");
    if (!ev) {
      el.innerHTML = `<div class="panel">目前的資料裡沒有活動。</div>`;
      return;
    }
    const hasChallenge = Engine.eventHasChallenge(ev);
    const hasTry = Engine.eventHasTry(state.master, ev);
    if (s.mode === "challenge" && !hasChallenge) {
      s.mode = hasTry ? "try" : "normal";
      saveSettings();
    } else if (s.mode === "try" && !hasTry) {
      s.mode = hasChallenge ? "challenge" : "normal";
      saveSettings();
    }
    const ownedM = Object.keys(state.roster.members).length;
    const ownedS = Object.keys(state.roster.snaps).length;
    const evOpts = events()
      .map((e) => `<option value="${e._id}" ${e._id === ev._id ? "selected" : ""}>${esc(eventName(e))}（${esc(e._startAt)}）</option>`)
      .join("");
    const challengeSongs = (Engine.eventSpecialSongs(state.master, ev, "challenge") || []).map((r) => musicTitle(r.musicId));
    const tryRows = Engine.eventSpecialSongs(state.master, ev, "try") || [];
    const tryTypes = [...new Set(tryRows.map((r) => r.musicType).filter(Boolean))];
    const tryTypeNote = tryTypes.length === 1 ? `（全屬性視為${typeName(tryTypes[0])}）` : "";
    const specialSongsText = hasTry ? tryRows.map((r) => musicTitle(r.musicId)).join("、") + tryTypeNote : challengeSongs.join("、");
    const randomSong = randomSongOf(s);
    const saved = savedOf(s);
    const arena = s.mode === "arena";
    const score = s.objective === "score";
    const canSkip = (s.mode === "normal" || s.mode === "challenge" || s.mode === "try") && !score;
    const isSkip = canSkip && !!s.skip;
    const isManualSkip = isSkip && s.skipRank > 0;
    const knownOpp = s.multiOpponents === "known";
    const diffChips = Object.keys(DIFF_NAMES)
      .map((d) => `<label><input type="checkbox" name="diff" value="${d}" ${s.difficulties.includes(d) ? "checked" : ""}>${DIFF_NAMES[d]}</label>`)
      .join("");
    el.innerHTML = `
      <div class="panel">
        <h2>活動</h2>
        <div class="row">
          <label class="field"><span>活動</span><select id="event">${evOpts}</select></label>
          <div class="field"><span>期間</span><div>${esc(ev._startAt)} ～ ${esc(ev._endAt)}</div></div>
          <div class="field"><span>活動曲</span><div>${esc(musicTitle(ev._musicId))}</div></div>
          <div class="field"><span>${hasTry ? "試煉樂曲" : "挑戰 Live 曲目"}</span><div>${esc(specialSongsText || "—")}</div></div>
          ${hasTry ? `<div class="field"><span>試煉任務輔助</span><div><button type="button" class="small ghost" id="goTrial">查技能卡與推薦譜面 →</button></div></div>` : ""}
        </div>
        <h3>活動加成</h3>
        ${renderRules(ev)}
      </div>
      ${arena ? arenaPanel(s) : ""}
      <div class="panel">
        <h2>計算條件</h2>
        <div class="row">
          <div class="field"><span>模式</span>
            <div class="chips">
              <label><input type="radio" name="mode" value="normal" ${s.mode === "normal" ? "checked" : ""}>一般 Live</label>
              ${hasChallenge ? `<label><input type="radio" name="mode" value="challenge" ${s.mode === "challenge" ? "checked" : ""}>挑戰 Live</label>` : ""}
              ${hasTry ? `<label title="試煉演出活動專用課題曲：消耗 LIVE BOOST（火），會套用活動的「數值」加成，曲目屬性以活動指定為準"><input type="radio" name="mode" value="try" ${s.mode === "try" ? "checked" : ""}>試煉樂曲</label>` : ""}
              <label title="排位對戰（撃奏アリーナ）：依樂團分聯賽，只能用該樂團的成員，每天換激奏種類和歌曲屬性"><input type="radio" name="mode" value="arena" ${arena ? "checked" : ""}>激奏舞台</label>
            </div>
          </div>
          <div class="field" ${arena ? "hidden" : ""}><span>優先</span>
            <div class="chips">
              <label><input type="radio" name="objective" value="points" ${s.objective === "points" ? "checked" : ""}>活動點數</label>
              <label><input type="radio" name="objective" value="items" ${s.objective === "items" ? "checked" : ""}>活動道具</label>
              <label title="不看活動點數和道具，只找分數最高的隊伍（衝分數、排行榜用）"><input type="radio" name="objective" value="score" ${score ? "checked" : ""}>最高分數</label>
            </div>
          </div>
          <label class="field" ${score && !saved && !arena ? "" : "hidden"} title="${s.mode === "challenge" ? "挑戰 Live 每首挑戰曲各有分數排行榜（記錄各難度中最高的一次）" : s.mode === "try" ? "試煉樂曲只從活動指定的試煉曲裡挑選" : "不選就從全部歌曲裡找分數最高的"}"><span>歌曲</span>
            <select id="scoreSong">${scoreSongOptions(s, ev)}</select></label>
          <label class="field" ${((s.mode === "normal" || s.mode === "try") && !score) || arena ? "" : "hidden"}><span>加成道具（LB）用量</span>
            <input type="number" id="boosts" min="0" max="10" value="${s.boosts}"></label>
          <div class="field" ${s.mode === "normal" || ((s.mode === "challenge" || s.mode === "try") && !score) ? "" : "hidden"}><span>遊玩方式</span>
            <div class="chips">
              <label><input type="radio" name="multi" value="solo" ${!isSkip && !(s.mode === "normal" && s.multi) ? "checked" : ""}>單人</label>
              ${s.mode === "normal" ? `<label><input type="radio" name="multi" value="multi" ${!isSkip && s.multi ? "checked" : ""}>多人（激奏）</label>` : ""}
              ${canSkip ? `<label title="Ver.1.2.0 起跳過改為依「該曲歷史最高分數等級」結算（未玩過為 C、挑戰演出每期重置；試煉樂曲也能跳過，報酬和一般 Live 一樣），建議先用高分隊手動打過，再切純最高加成隊跳過"><input type="radio" name="multi" value="skip" ${isSkip ? "checked" : ""}>跳過（純最高加成）</label>` : ""}
            </div>
          </div>
          <label class="field" ${isSkip ? "" : "hidden"} title="自動：依目前卡組與準度計算最高可達評級，並列出開紀錄隊；手動（SS～D）：直接依指定歷史最高評級計算純加成跳過隊"><span>該曲歷史最高評級</span>
            <select id="skipRank"><option value="0" ${!s.skipRank ? "selected" : ""}>自動（依目前卡組計算）</option>${[7, 6, 5, 4, 3, 2].map((r) => `<option value="${r}" ${r === s.skipRank ? "selected" : ""}>${RANK_LABEL[r]}</option>`).join("")}</select></label>
          <label class="field" ${s.mode === "normal" && s.multi && !isSkip ? "" : "hidden"}><span>房間人數</span>
            <input type="number" id="multiPlayers" min="2" max="5" value="${s.multiPlayers}" style="width:70px"></label>
          <div class="field" ${s.mode === "normal" && s.multi && !isSkip ? "" : "hidden"} title="${esc(OPPONENTS_HELP)}"><span>對手</span>
            <div class="chips">
              <label><input type="radio" name="multiOpponents" value="auto" ${knownOpp ? "" : "checked"}>不確定（自動）</label>
              <label><input type="radio" name="multiOpponents" value="known" ${knownOpp ? "checked" : ""}>我知道大概</label>
            </div>
          </div>
          <label class="field" ${s.mode === "normal" && s.multi && !isSkip && knownOpp && !score ? "" : "hidden"} title="結算畫面右邊其他玩家分數的平均"><span>其他玩家平均分數</span>
            <input type="number" id="multiOthersAvg" min="0" max="1000000000" step="100000" value="${s.multiOthersAvg}" style="width:120px"></label>
          <label class="field" ${s.mode === "normal" && s.multi && !isSkip && knownOpp ? "" : "hidden"} title="激奏的三段任務（連擊／幸運／JUST）各自在房間裡排名，名次越前，該段分數的加成越高（依歌曲，第 1 名 +250%～+370%，第 4、5 名 +100%～+170%）"><span>激奏每段的名次</span>
            <select id="multiGekisouRank">${range(1, 5).map((r) => `<option value="${r}" ${r === s.multiGekisouRank ? "selected" : ""}>第 ${r} 名</option>`).join("")}</select></label>
          <label class="field" ${arena ? "" : "hidden"}><span>房間人數</span>
            <input type="number" id="arenaPlayers" min="2" max="5" value="${s.arenaPlayers}" style="width:70px"></label>
          <label class="field" ${(s.mode === "normal" && s.multi && !isSkip) || arena ? "" : "hidden"} title="JUST 區間中，可打出 JUST 的音符有多少比例打成 JUST。JUST 算 230%，Perfect 算 100%。估算 Great 時會排除已打成 JUST 的音符。"><span>JUST 區間的 JUST 率（%）</span>
            <input type="number" id="multiJustRate" min="0" max="100" step="5" value="${s.multiJustRate}" style="width:80px"></label>
          <div class="field" ${s.mode === "normal" && s.multi && !isSkip ? "" : "hidden"} title="公開自由對戰的歌是抽出來的（自己選的歌也只是加入抽選），但抽完歌後約 10 秒內還能換成存好的編組：預存隊伍依激奏區間的種類各找一隊。一隊打全部＝不換隊，依所有歌的平均排名。私人房可以指定歌曲，就和單人一樣選最好的歌"><span>激奏的歌</span>
            <div class="chips">
              <label><input type="radio" name="multiSong" value="saved" ${saved ? "checked" : ""}>預存隊伍（公開房）</label>
              ${score ? "" : `<label><input type="radio" name="multiSong" value="random" ${randomSong ? "checked" : ""}>一隊打全部（公開房）</label>`}
              <label><input type="radio" name="multiSong" value="pick" ${s.multiSong === "pick" ? "checked" : ""}>自己選（私人房）</label>
            </div>
          </div>
          <label class="field" ${s.mode === "challenge" && !score ? "" : "hidden"}><span>消耗挑戰點數</span>
            <select id="cp">${[200, 400, 800, 1600].map((v) => `<option ${v === s.cp ? "selected" : ""}>${v}</option>`).join("")}</select></label>
          <label class="field" ${isManualSkip ? "hidden" : ""}><span>可穩定打的最高等級</span><input type="number" id="maxLevel" min="1" max="40" value="${s.maxLevel}"></label>
          <label class="field" ${isManualSkip ? "hidden" : ""} title="建議用未帶轉判快照時的 PERFECT ÷ 全部判定。扣掉斷 combo 後，其餘非 Perfect 判定視為 Great，依快照估算能轉成 Perfect 的部分。"><span>平常的 Perfect 率（%）</span>
            <input type="number" id="perfectRate" min="50" max="100" step="0.1" value="${s.perfectRate}" style="width:80px"></label>
          <label class="field" ${isManualSkip ? "hidden" : ""} title="請填快照轉判前的 MISS 和 BAD。GOOD 會保留 combo。斷在曲子中段可能少 6～7% 分數。"><span>每場斷 combo 次數（轉判前 MISS＋BAD）</span>
            <input type="number" id="comboBreaks" min="0" max="20" step="0.5" value="${s.comboBreaks}" style="width:80px"></label>
          <div class="field" ${isManualSkip ? "hidden" : ""}><span>難度</span><div class="chips">${diffChips}</div></div>
          <div class="field" ${randomSong || saved || score || arena || isSkip ? "hidden" : ""}><span>選歌</span>
            <div class="chips">
              <label><input type="radio" name="songPick" value="live" ${s.songPick !== "minute" ? "checked" : ""}>每場收益最高</label>
              <label><input type="radio" name="songPick" value="minute" ${s.songPick === "minute" ? "checked" : ""}>每分鐘收益最高</label>
            </div>
          </div>
          <label class="field" ${s.songPick === "minute" && !randomSong && !saved && !score && !arena && !isSkip ? "" : "hidden"}><span>每場額外時間（載入＋結算，秒）</span>
            <input type="number" id="pickOverhead" min="0" max="300" value="${s.songOverhead}" style="width:80px"></label>
        </div>
        <div class="row" style="margin-top:12px" ${isManualSkip ? "hidden" : ""}>
          <div class="field"><span>搜尋模式</span>
            <div class="chips" role="radiogroup" aria-label="搜尋模式" aria-describedby="searchHint">
              ${["fast", "standard", "precise"].map((id) => `<label><input type="radio" name="searchMode" value="${id}" ${s.searchMode === id ? "checked" : ""}>${Engine.searchBudget(id).label}</label>`).join("")}
            </div>
          </div>
          <span class="muted small" id="searchHint" aria-live="polite">${searchHint(s)}</span>
        </div>
        <div class="row" style="margin-top:12px">
          <button id="run" ${ownedM < 5 ? "disabled" : ""}>${runLabel(s)}</button>
          <span class="muted small">已登錄 成員卡 ${ownedM} 張 · 快照 ${ownedS} 張${ownedM < 5 ? " — 請先到「成員卡」分頁登錄至少 5 位角色" : ""}</span>
        </div>
      </div>
      <p id="result-status" class="panel warn" role="status" hidden></p>
      <div id="results"></div>`;
    $("#event").onchange = (e) => {
      s.eventId = Number(e.target.value);
      saveSettings();
      renderAll();
    };
    el.querySelectorAll("input[name=mode]").forEach((r) => (r.onchange = () => {
      s.mode = r.value;
      saveSettings();
      renderCalc();
    }));
    el.querySelectorAll("input[name=objective]").forEach((r) => (r.onchange = () => {
      s.objective = r.value;
      saveSettings();
      renderCalc();
    }));
    el.querySelectorAll("input[name=searchMode]").forEach((r) => (r.onchange = () => {
      s.searchMode = Engine.searchBudget(r.value).id;
      $("#searchHint").textContent = searchHint(s);
      saveSettings();
    }));
    $("#scoreSong").onchange = (e) => {
      s.scoreSong = Number(e.target.value) || 0;
      $("#searchHint").textContent = searchHint(s);
      saveSettings();
    };
    el.querySelectorAll("input[name=diff]").forEach((c) => (c.onchange = () => {
      s.difficulties = [...el.querySelectorAll("input[name=diff]:checked")].map((x) => x.value);
      saveSettings();
    }));
    el.querySelectorAll("input[name=songPick]").forEach((r) => (r.onchange = () => {
      s.songPick = r.value;
      s.songSort = r.value;
      saveSettings();
      renderCalc();
    }));
    function bindNumber(key, { id = key, whole = false, redraw = false } = {}) {
      const field = $("#" + id);
      field.onchange = () => {
        s[key] = readNumber(field, Number(field.min), Number(field.max), whole);
        saveSettings();
        if (redraw) renderCalc();
      };
    }
    bindNumber("songOverhead", { id: "pickOverhead" });
    bindNumber("multiPlayers", { whole: true });
    bindNumber("multiOthersAvg");
    bindNumber("multiJustRate");
    bindNumber("arenaPlayers", { whole: true, redraw: true });
    bindNumber("boosts", { whole: true });
    bindNumber("maxLevel", { whole: true });
    bindNumber("perfectRate");
    bindNumber("comboBreaks");
    el.querySelectorAll("input[name=multi]").forEach((r) => (r.onchange = () => {
      if (r.value === "skip") {
        s.skip = true;
        s.multi = false;
      } else {
        s.skip = false;
        s.multi = r.value === "multi";
      }
      saveSettings();
      renderCalc();
    }));
    $("#skipRank").onchange = (e) => {
      const v = Math.round(Number(e.target.value));
      s.skipRank = v === 0 ? 0 : clamp(v, 2, 7);
      saveSettings();
      renderCalc();
    };
    el.querySelectorAll("input[name=multiSong]").forEach((r) => (r.onchange = () => {
      s.multiSong = r.value;
      // A private room's players are usually known; a public room's are not.
      s.multiOpponents = r.value === "pick" ? "known" : "auto";
      saveSettings();
      renderCalc();
    }));
    el.querySelectorAll("input[name=multiOpponents]").forEach((r) => (r.onchange = () => {
      s.multiOpponents = r.value;
      saveSettings();
      renderCalc();
    }));
    $("#multiGekisouRank").onchange = (e) => {
      s.multiGekisouRank = clamp(Math.round(Number(e.target.value)), 1, 5);
      saveSettings();
    };
    if (arena) {
      $("#arenaLeague").onchange = (e) => {
        s.arenaLeague = Number(e.target.value);
        saveSettings();
        renderCalc();
      };
      $("#arenaTier").onchange = (e) => {
        s.arenaTier = clamp(Math.round(Number(e.target.value)), 1, 5);
        saveSettings();
        renderCalc();
      };
    }
    $("#cp").onchange = (e) => {
      s.cp = Number(e.target.value);
      saveSettings();
    };
    $("#run").onclick = calculate;
    const goTrial = $("#goTrial");
    if (goTrial) goTrial.onclick = () => showTab("trial");
    // 激奏舞台 results stay with their league, and other results out of 激奏舞台.
    const last = state.lastResults;
    if (last && last.eventId === ev._id && (last.input.arena ? arena && last.input.arena.leagueId === s.arenaLeague : !arena)) {
      renderResults(last);
      refreshCalculationStatus();
    }
    if (activeCalculation === calculationKey()) {
      $("#run").disabled = true;
      $("#run").textContent = "計算中…";
    }
  }

  // A multiplayer live's song: a public room draws it ("saved": a saved deck per Gekisou range type, see the worker's
  // savedDecks; "random": one deck for every song, Engine.search multi without pickSong), a private room picks it. The
  // score objective has no one-deck mode. null for other lives.
  const multiSongOf = (s) => {
    if (s.mode !== "normal" || !s.multi || isSkipOf(s)) return null;
    if (s.multiSong === "pick") return "pick";
    return s.multiSong === "random" && s.objective !== "score" ? "random" : "saved";
  };
  const randomSongOf = (s) => multiSongOf(s) === "random";
  const savedOf = (s) => multiSongOf(s) === "saved";
  const isSkipOf = (s) => (s.mode === "normal" || s.mode === "challenge" || s.mode === "try") && s.objective !== "score" && !!s.skip;
  const runLabel = (s) => (s.mode === "arena" ? "計算激奏舞台隊伍" : isSkipOf(s) ? "計算跳過隊伍（純最高加成）" : savedOf(s) ? "計算預存隊伍" : "計算最佳配隊");

  // 激奏舞台: the chosen league's rule (Engine.arenaRule) now and on the coming days, the songs and owned members it
  // allows, and the arena pt of each place at the chosen rank group and room size.
  const arenaRuleOf = (s, now = new Date()) => Engine.arenaRule(state.master, s.arenaLeague, now);
  const arenaTypeText = (t) => (t === 99 ? "全屬性" : typeName(t) || "—");
  // Gekisou range types (Engine.gekisouSongType) and missions.
  const GEKISOU_TYPES = { 1: { name: "全 COMBO", badge: "C" }, 2: { name: "全 LUCK", badge: "L" }, 3: { name: "全 JUST", badge: "J" }, 0: { name: "混合", badge: "混" } };
  const arenaMissionText = (missions) => (GEKISOU_TYPES[Engine.gekisouSongType(missions)] || { name: missions.join("・") }).name;
  // Rank group names (新手 … 白金) from the first division of each.
  function arenaTierNames() {
    const out = {};
    for (const r of state.master.t.MasterArenaRank) if (r._division === 1 && !out[r._rank]) out[r._rank] = T(r._nameTextId).replace(/\s*\d+$/, "");
    return out;
  }
  function arenaPanel(s) {
    const m = state.master;
    const now = new Date();
    const leagues = m.t.MasterArenaLeague.filter((l) => !l._startAt || Engine.parseTime(l._startAt) <= now);
    const league = leagues.find((l) => l._id === s.arenaLeague) || leagues[0];
    const rule = arenaRuleOf(s, now);
    const bandId = league ? league._bandId : 0;
    const songs = bandId ? Engine.arenaSongs(m, bandId, now).length : 0;
    const chars = new Set(Object.keys(state.roster.members).map((id) => m.memberCards.get(Number(id)))
      .filter((c) => c && (m.characters.get(c._characterID) || {})._bandID === bandId).map((c) => c._characterID)).size;
    const days = m.t.MasterArenaLeagueRegulation
      .filter((r) => r._leagueId === s.arenaLeague && Engine.parseTime(r._endAt) >= now)
      .sort((a, b) => Engine.parseTime(a._startAt) - Engine.parseTime(b._startAt))
      .slice(0, 5);
    const tiers = arenaTierNames();
    const lp = Engine.arenaPlacePoints(m, s.arenaTier, s.arenaPlayers);
    const day = (r) => `${esc(r._startAt.replace(/^\d+\//, "").replace(/:00$/, ""))} 起：${esc(arenaMissionText([r._gekisouMission1, r._gekisouMission2, r._gekisouMission3]))}、${esc(arenaTypeText(r._liveMusicType))}`;
    return `<div class="panel">
      <h2>激奏舞台</h2>
      <div class="row">
        <label class="field"><span>聯賽（樂團）</span><select id="arenaLeague">${leagues.map((l) => `<option value="${l._id}" ${l._id === s.arenaLeague ? "selected" : ""}>${esc(bandName(l._bandId))}</option>`).join("")}</select></label>
        <div class="field"><span>現在的規則</span><div>${rule
          ? `${esc(T(rule.season._nameTextId))} · <b>${esc(arenaMissionText(rule.missions))}</b>（三段激奏都是這種）· 歌曲屬性 <b>${esc(arenaTypeText(rule.musicType))}</b>${rule.musicType === 99 ? "（每張卡都吃歌曲屬性加成）" : ""} · 到 ${esc(rule.regulation._endAt)}`
          : `<span class="warn">現在不在賽季或規則開放時段</span>`}</div></div>
        <label class="field" title="只用來顯示各名次拿到的 LP"><span>段位</span><select id="arenaTier">${[1, 2, 3, 4, 5].map((t) => `<option value="${t}" ${t === s.arenaTier ? "selected" : ""}>${esc(tiers[t] || t)}</option>`).join("")}</select></label>
      </div>
      <p class="note">只能用 ${esc(bandName(bandId))} 的成員（快照不限樂團），歌從 ${esc(bandName(bandId))} 的 ${songs} 首歌裡抽（每個人選的歌一起抽）。你有 ${chars} 位 ${esc(bandName(bandId))} 的角色${chars < 5 ? `，<span class="warn">湊不滿 5 位不同角色，排不出隊伍</span>` : ""}。名次看激奏分數，所以這裡找的是<b>預估激奏分數最高</b>的隊伍：一隊打這個聯賽的全部歌（抽到哪首都用它），也列出每首歌自己的最佳隊。</p>
      <p class="note">${esc(tiers[s.arenaTier] || "")} · ${s.arenaPlayers} 人房各名次的 LP：${lp.map((p, i) => `第 ${i + 1} 名 ${p > 0 ? "+" : ""}${p}`).join("、") || "—"}</p>
      ${days.length ? `<details class="small"><summary>接下來的規則</summary><p>${days.map(day).join("<br>")}</p></details>` : ""}
    </div>`;
  }

  // The score objective's song list: a challenge live's songs (each has its own score ranking), or every song released.
  function scoreSongOptions(s, ev) {
    const ids = schedule.choices(state.master, s, ev);
    const all = s.mode === "challenge" ? `全部挑戰曲（${ids.length} 首）` : s.mode === "try" ? `全部試煉曲（${ids.length} 首）` : "全部歌曲（自動挑選）";
    return `<option value="0">${esc(all)}</option>` +
      ids.map((id) => `<option value="${id}" ${id === s.scoreSong ? "selected" : ""}>${esc(musicTitle(id))}</option>`).join("");
  }

  const clamp = (x, a, b) => Math.min(b, Math.max(a, isFinite(x) ? x : a));

  // Number inputs accept out-of-range values and decimals during editing.
  // Commit the value the search will actually use, including each card's cap.
  function readNumber(field, min, max, whole) {
    const n = Number(field.value);
    const value = clamp(whole ? Math.round(n) : n, min, max);
    field.value = String(value);
    return value;
  }

  async function calculate() {
    const id = ++calculationId;
    const s = structuredClone(state.settings);
    const ev = currentEvent();
    const btn = $("#run");
    btn.disabled = true;
    btn.textContent = "計算中…";
    const arena = s.mode === "arena";
    const rule = arena ? arenaRuleOf(s) : null;
    if (arena && !rule) {
      activeCalculation = null;
      state.lastResults = null;
      refreshCalculationStatus();
      $("#results").innerHTML = `<div class="panel warn">這個聯賽現在不在賽季或規則開放時段。</div>`;
      btn.disabled = false;
      btn.textContent = runLabel(s);
      return;
    }
    const hasChallenge = Engine.eventHasChallenge(ev);
    const score = s.objective === "score" || arena;
    const key = activeCalculation = calculationKey();
    const isSkip = !arena && isSkipOf(s);
    const saved = !isSkip && (savedOf(s) || arena);
    const scoreSong = score && !saved ? schedule.selected(state.master, s, ev) : 0;
    const input = {
      mode: s.mode,
      ...calculationRoster(),
      maxLevel: s.maxLevel,
      difficulties: s.difficulties,
      accuracy: { perfectRate: s.perfectRate / 100, breaks: s.comboBreaks },
      boosts: score ? 0 : s.mode === "challenge" ? s.cp : s.boosts,
      objective: s.objective,
      topK: s.topK,
      searchMode: s.searchMode,
      compareSongs: !isSkip,
      musicIds: scoreSong ? [scoreSong] : null,
      skip: isSkip,
      skipRank: isSkip ? s.skipRank : undefined,
      multi: !isSkip && s.mode === "normal" && s.multi
        ? {
          players: s.multiPlayers, othersScore: score ? 0 : s.multiOthersAvg * (s.multiPlayers - 1), gekisouRank: s.multiGekisouRank, auto: s.multiOpponents !== "known",
          justRate: s.multiJustRate / 100, pickSong: multiSongOf(s) === "pick",
        }
        : null,
      perMinute: !isSkip && s.songPick === "minute" && !randomSongOf(s) && !saved && !score ? { overhead: s.songOverhead } : null,
    };
    // 激奏舞台: a multiplayer score search on the league's songs with the day's rule (the worker measures the charts
    // with its missions first; Engine.arenaInput keeps the band's members).
    if (arena) {
      Object.assign(input, {
        mode: "normal", objective: "score", boosts: s.boosts, musicIds: null,
        multi: { players: s.arenaPlayers, justRate: s.multiJustRate / 100, auto: true, pickSong: false, othersScore: 0 },
        arena: { leagueId: s.arenaLeague, bandId: rule.bandId, musicType: rule.musicType, missions: rule.missions, regulationId: rule.regulation._id },
      });
    }
    // The worker measures on the replay first (progress messages by stage): COMBO count-up shares and, for the score
    // objective, snap skills; saved decks then search and simulate.
    const STAGES = { arena: "量激奏舞台的譜面", combo: "量 COMBO 激奏數加成", rank: "量 COMBO 段的任務 pt 範圍", rates: "模擬快照技能", rewards: "模擬評級與活動收益", orders: "模擬 120 種出場順序", search: arena ? "搜尋隊伍" : "搜尋預存隊伍", simulate: arena ? "模擬隊伍" : "模擬預存隊伍" };
    let cpPlan = null;
    const showResult = (out) => {
      resetResultSelection();
      state.lastResults = { ...out, eventId: ev._id, mode: s.mode, input, cpPlan, settings: s, key };
      refreshCalculationStatus();
      renderResults(state.lastResults);
    };
    const progress = (done, total, stage, groups) => {
      if (id !== calculationId || key !== calculationKey()) return;
      if (groups) showResult({ saved: true, simulated: true, comparing: true, groups });
      const current = $("#run");
      if (current) current.textContent = stage === "compare" ? "比較逐曲與全曲隊伍…" :
        `${STAGES[stage] || STAGES.rates}… ${Math.floor((done / Math.max(1, total)) * 100)}%`;
    };
    try {
      // Normal lives also earn CP (by rank only). Value it at what the best challenge deck turns it into, so the
      // ranking weighs rank (CP) and point bonus together.
      if (s.mode === "normal" && s.objective === "points" && !isSkip && hasChallenge) {
        const ch = await runSearch({ ...input, mode: "challenge", boosts: 200, topK: 1, compareSongs: false, perMinute: null }, ev._id);
        if (id !== calculationId || key !== calculationKey()) return;
        const best = ch.results && ch.results[0];
        if (best) {
          cpPlan = { value: (best.expectedPoints ?? best.points) / 200, rankName: best.rankName, chart: best.chart, pointBonus: best.pointBonus };
          input.cpValue = cpPlan.value;
        }
      }
      const out = saved ? { ...(await runSaved(input, ev._id, progress)), saved: true } : await runSearch(input, ev._id, progress);
      if (id !== calculationId || key !== calculationKey()) return;
      showResult(out);
    } catch (e) {
      if (id !== calculationId || key !== calculationKey()) return;
      console.error(e);
      state.lastResults = null;
      refreshCalculationStatus();
      $("#results").innerHTML = `<div class="panel warn">計算失敗：${esc(e.message)}</div>`;
    } finally {
      if (id === calculationId) {
        activeCalculation = null;
        const current = $("#run");
        current.disabled = Object.keys(state.roster.members).length < 5;
        current.textContent = runLabel(state.settings);
        if (state.lastResults?.comparing && state.lastResults.key === key) {
          state.lastResults = null;
          refreshCalculationStatus();
        }
        if (key !== calculationKey() && !state.lastResults) {
          $("#results").innerHTML = '<p class="panel warn">計算期間條件已變更，請重新計算。</p>';
        }
      }
    }
  }

  const mmss = (sec) => {
    const t = Math.round(sec);
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
  };

  const { renderResults, resetResultSelection, resetResultView } = createResultView({
    $, esc, fmt, pct, DIFF_NAMES, RANK_LABEL, state, saveSettings, cardName, memberTitle, snapTitle, bandName,
    musicTitle, typeDot, cardBonus, simulateDecks, wan, searchHint, arenaTypeText, arenaMissionText, arenaTierNames,
    clamp, mmss, GEKISOU_TYPES,
  });

  // --- card pickers ---

  function pickerToolbar(kind) {
    const f = state.filters[kind];
    const bands = state.master.t.MasterBand.map((b) => `<option value="${b._id}" ${String(b._id) === f.band ? "selected" : ""}>${esc(T(b._nameTextID))}</option>`).join("");
    const rar = kind === "m" ? [2, 3, 4] : [2, 3, 4, 10];
    return `<div class="toolbar">
      <select class="f-band"><option value="">全部樂團</option>${bands}</select>
      <select class="f-rarity"><option value="">全部稀有度</option>${rar.map((r) => `<option value="${r}" ${String(r) === f.rarity ? "selected" : ""}>${rarityName(r)}</option>`).join("")}</select>
      <label><input type="checkbox" class="f-owned" ${f.owned ? "checked" : ""}> 只顯示已持有</label>
      <label><input type="checkbox" class="f-bonus" ${f.bonus ? "checked" : ""}> 只顯示有活動加成</label>
      <input type="text" class="f-q" placeholder="搜尋名稱" value="${esc(f.q)}">
      <span class="muted small">點圖片切換「持有」。有 ？ 的是從截圖推測的，請確認。</span>
    </div>`;
  }

  function bindToolbar(el, kind, rerender) {
    const f = state.filters[kind];
    $(".f-band", el).onchange = (e) => ((f.band = e.target.value), rerender());
    $(".f-rarity", el).onchange = (e) => ((f.rarity = e.target.value), rerender());
    $(".f-owned", el).onchange = (e) => ((f.owned = e.target.checked), rerender());
    $(".f-bonus", el).onchange = (e) => ((f.bonus = e.target.checked), rerender());
    $(".f-q", el).oninput = debounce((e) => ((f.q = e.target.value), rerender(true)), 250);
  }

  function debounce(fn, ms) {
    let t;
    return (...a) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...a), ms);
    };
  }

  function renderMembers(keepFocus) {
    const el = $("#tab-members");
    const m = state.master;
    const f = state.filters.m;
    const bandOf = (c) => (m.characters.get(c._characterID) || {})._bandID || 0;
    const list = m.t.MasterMemberCard.slice().sort((a, b) => bandOf(a) - bandOf(b) || b._rarity - a._rarity || a._characterID - b._characterID || a._id - b._id);
    const tiles = [];
    for (const c of list) {
      const own = state.roster.members[c._id];
      const b = cardBonus("member", c._id);
      if (f.band && String(bandOf(c)) !== f.band) continue;
      if (f.rarity && String(c._rarity) !== f.rarity) continue;
      if (f.owned && !own) continue;
      if (f.bonus && !b.point && !b.item) continue;
      if (f.q && !(cardName(c) + memberTitle(c)).includes(f.q)) continue;
      const lim = Engine.memberLimits(m, c);
      const awake = own ? own.awake || 1 : 1;
      tiles.push(`<div class="tile m ${own ? "owned" : ""} ${own && own.guess ? "guess" : ""}" data-id="${c._id}">
        <div class="pic"><img loading="lazy" src="${Data.memberThumb(state.settings.region, c._assetID)}" alt="">
          <span class="check">${own ? "✓" : ""}</span>
          <div class="badges">${b.point ? `<span class="badge point">♪ +${pct(b.point)}</span>` : ""}${b.item ? `<span class="badge item">道具 +${pct(b.item)}</span>` : ""}</div></div>
        <div class="info"><div class="nm">${typeDot(c._cardType)} ${esc(cardName(c))}</div><div class="st">${rarityName(c._rarity)} ${esc(memberTitle(c))}</div></div>
        ${own ? `<div class="ctl">
          <div class="lv"><label>等級<input type="number" class="c-level" min="1" max="${lim.limit(awake)}" value="${rosterLevel(own.level)}"></label>
            <button class="small ghost c-max" title="等級拉到目前特訓上限">Max</button></div>
          <span>特訓</span><select class="c-awake">${range(1, lim.maxAwake).map((a) => `<option ${a === awake ? "selected" : ""}>${a}</option>`).join("")}</select>
          <span>覺醒</span><select class="c-rank">${range(1, 5).map((r) => `<option value="${r}" ${r === (own.rank || 1) ? "selected" : ""}>${r}</option>`).join("")}</select>
          <span title="${esc(liveSkillName(c))}">演出技能</span><select class="c-skill" title="${esc(liveSkillName(c))}">${range(1, m.liveSkillMaxLevel.get(c._liveSkillID) || 1).map((l) => `<option ${l === (own.skillLevel || 1) ? "selected" : ""}>${l}</option>`).join("")}</select>
          <span title="${esc(gekisouSkillName(c))}">激奏技能</span><select class="c-gskill" title="${esc(gekisouSkillName(c))}">${range(1, m.gekisouSkillMaxLevel.get(c._gekisouSkillID) || 1).map((l) => `<option ${l === (own.gekisouSkillLevel || 1) ? "selected" : ""}>${l}</option>`).join("")}</select>
        </div>` : ""}
      </div>`);
    }
    el.innerHTML = `<div class="panel">${pickerToolbar("m")}<div class="grid">${tiles.join("") || '<p class="muted">沒有符合的卡片。</p>'}</div></div>`;
    bindToolbar(el, "m", (typing) => {
      renderMembers(typing);
    });
    if (keepFocus) {
      const q = $(".f-q", el);
      q.focus();
      q.setSelectionRange(q.value.length, q.value.length);
    }
    el.querySelectorAll(".tile").forEach((tile) => {
      const id = Number(tile.dataset.id);
      const c = m.memberCards.get(id);
      const lim = Engine.memberLimits(m, c);
      $(".pic", tile).onclick = () => {
        if (state.roster.members[id]) delete state.roster.members[id];
        else state.roster.members[id] = { level: 1, awake: 1, rank: 1 };
        saveRoster();
        renderMembers();
        renderCalc();
      };
      const own = state.roster.members[id];
      if (!own) return;
      const upd = () => {
        own.awake = Number($(".c-awake", tile).value);
        own.rank = Number($(".c-rank", tile).value);
        own.level = readNumber($(".c-level", tile), 1, lim.limit(own.awake), true);
        const sl = Number($(".c-skill", tile).value) || 1;
        if (sl > 1) own.skillLevel = sl;
        else delete own.skillLevel;
        const gl = Number($(".c-gskill", tile).value) || 1;
        if (gl > 1) own.gekisouSkillLevel = gl;
        else delete own.gekisouSkillLevel;
        delete own.guess;
        saveRoster();
      };
      $(".c-skill", tile).onchange = upd;
      $(".c-gskill", tile).onchange = upd;
      $(".c-level", tile).onchange = upd;
      $(".c-awake", tile).onchange = () => (upd(), renderMembers());
      $(".c-rank", tile).onchange = () => (upd(), renderMembers());
      $(".c-max", tile).onclick = () => {
        own.level = lim.limit(own.awake || 1);
        delete own.guess;
        saveRoster();
        renderMembers();
      };
    });
  }

  function renderSnaps(keepFocus) {
    const el = $("#tab-snaps");
    const m = state.master;
    const f = state.filters.s;
    const list = m.t.MasterSupportCard.slice().sort((a, b) => b._rarity - a._rarity || a._id - b._id);
    const tiles = [];
    for (const sc of list) {
      const own = state.roster.snaps[sc._id];
      const b = cardBonus("snap", sc._id);
      const bands = (sc._characterIDs || []).map((cid) => (m.characters.get(cid) || {})._bandID);
      if (f.band && !bands.map(String).includes(f.band)) continue;
      if (f.rarity && String(sc._rarity) !== f.rarity) continue;
      if (f.owned && !own) continue;
      if (f.bonus && !b.point && !b.item) continue;
      if (f.q && !(cardName(sc) + snapTitle(sc)).includes(f.q)) continue;
      const rank = own ? own.rank || 1 : 1;
      tiles.push(`<div class="tile s ${own ? "owned" : ""} ${own && own.guess ? "guess" : ""}" data-id="${sc._id}">
        <div class="pic"><img loading="lazy" src="${Data.snapThumb(state.settings.region, sc._assetID)}" alt="">
          <span class="check">${own ? "✓" : ""}</span>
          <div class="badges">${b.item ? `<span class="badge item">道具 +${pct(b.item)}</span>` : ""}${b.point ? `<span class="badge point">♪ +${pct(b.point)}</span>` : ""}</div></div>
        <div class="info"><div class="nm">${typeDot(sc._cardType)} ${esc(cardName(sc))}</div><div class="st">${rarityName(sc._rarity)} ${esc(snapTitle(sc))}</div></div>
        ${own ? `<div class="ctl">
          <div class="lv"><label>等級<input type="number" class="c-level" min="1" max="${Engine.snapLimit(m, sc, rank)}" value="${rosterLevel(own.level)}"></label>
            <button class="small ghost c-max" title="等級拉到目前開放上限">Max</button></div>
          <span>開放上限</span><select class="c-rank">${range(1, 5).map((r) => `<option value="${r}" ${r === rank ? "selected" : ""}>${r}</option>`).join("")}</select>
        </div>` : ""}
      </div>`);
    }
    el.innerHTML = `<div class="panel">${pickerToolbar("s")}<div class="grid snaps">${tiles.join("") || '<p class="muted">沒有符合的快照。</p>'}</div></div>`;
    bindToolbar(el, "s", (typing) => renderSnaps(typing));
    if (keepFocus) {
      const q = $(".f-q", el);
      q.focus();
      q.setSelectionRange(q.value.length, q.value.length);
    }
    el.querySelectorAll(".tile").forEach((tile) => {
      const id = Number(tile.dataset.id);
      const sc = m.snaps.get(id);
      $(".pic", tile).onclick = () => {
        if (state.roster.snaps[id]) delete state.roster.snaps[id];
        else state.roster.snaps[id] = { level: 1, rank: 1 };
        saveRoster();
        renderSnaps();
        renderCalc();
      };
      const own = state.roster.snaps[id];
      if (!own) return;
      const upd = () => {
        own.rank = Number($(".c-rank", tile).value);
        own.level = readNumber($(".c-level", tile), 1, Engine.snapLimit(m, sc, own.rank), true);
        delete own.guess;
        saveRoster();
      };
      $(".c-level", tile).onchange = upd;
      $(".c-rank", tile).onchange = () => (upd(), renderSnaps());
      $(".c-max", tile).onclick = () => {
        own.level = Engine.snapLimit(m, sc, own.rank || 1);
        delete own.guess;
        saveRoster();
        renderSnaps();
      };
    });
  }

  const renderTrial = createTrialTab({
    $, esc, fmt, DIFF_NAMES, state, saveSettings, T, cardName, memberTitle, snapTitle, bandName,
    musicTitle, rarityName, typeDot, currentEvent, clamp, mmss, workerCall,
  });

  // From a card in a result deck to its tile in 成員卡/快照, with the level field focused. Filters hiding the tile are
  // cleared; #jump-back returns to where the results were scrolled.
  const jumpBack = { y: 0, tab: "calc" };
  function jumpToCard(kind, id, fromTab = "calc") {
    const member = kind === "member";
    const tab = member ? "members" : "snaps";
    const render = member ? renderMembers : renderSnaps;
    const find = () => $(`#tab-${tab} .tile[data-id="${id}"]`);
    render();
    if (!find()) {
      Object.assign(state.filters[member ? "m" : "s"], { band: "", rarity: "", owned: false, bonus: false, q: "" });
      render();
    }
    jumpBack.y = window.scrollY;
    jumpBack.tab = fromTab;
    showTab(tab);
    const jb = $("#jump-back");
    jb.textContent = fromTab === "trial" ? "← 回到試煉輔助" : "← 回到計算結果";
    jb.hidden = false;
    const tile = find();
    if (!tile) return;
    tile.scrollIntoView({ block: "center" });
    tile.classList.remove("flash");
    void tile.offsetWidth; // restarts the animation
    tile.classList.add("flash");
    const lv = $(".c-level", tile);
    if (lv) lv.focus({ preventScroll: true });
  }

  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

  const { importFiles, renderImport, clearImport } = createImportTab({
    $, esc, state, saveSettings, saveRoster, rosterLevel, cardName, memberTitle, snapTitle, rarityName, typeDot,
    renderCalc, renderMembers, renderSnaps,
  });

  // --- settings ---

  function renderSettings() {
    const el = $("#tab-settings");
    const s = state.settings;
    const p = state.roster.player;
    // The preset and the file sync need serve.py (start.cmd); a static host such as GitHub Pages has neither.
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    const m = state.master;
    // Same order as the in-game 角色TOP screen: bands in id order, members by _displayOrder.
    const chars = m.t.MasterCharacter.filter((c) => !c._isNonPlayable).sort((a, b) => a._bandID - b._bandID || a._displayOrder - b._displayOrder);
    const bandList = m.t.MasterBand.slice().sort((a, b) => a._id - b._id);
    const prof = activeProfile();
    el.innerHTML = `
      <div class="panel">
        <h2>設定檔</h2>
        <div class="row">
          <label class="field"><span>名稱</span><input type="text" id="profileName" maxlength="40" value="${esc(prof.name)}"></label>
          <label class="field"><span>區服</span><select id="profileRegion">${regionOptions(s.region)}</select></label>
          ${profiles.list.length > 1 ? `<button class="ghost" id="deleteProfile">刪除這個設定檔</button>` : ""}
        </div>
        <div class="row" style="margin-top:10px">
          <label class="field"><span>新設定檔名稱</span><input type="text" id="newProfileName" maxlength="40" placeholder="例如：日服"></label>
          <label class="field"><span>區服</span><select id="newProfileRegion">${regionOptions(s.region === "jp" ? "hk-tw-mo" : "jp")}</select></label>
          <button id="addProfile">新增空白設定檔</button>
          <button class="ghost" id="copyProfile">複製目前的設定檔</button>
        </div>
        <p class="note">每個設定檔有自己的區服、設定、角色等級和卡片清單，用畫面右上角的選單切換。</p>
        <p class="note" id="profileMsg"></p>
      </div>
      <div class="panel">
        <h2>綜合力</h2>
        <div class="row">
          <label class="field"><span>T.G.W CARD 等級</span><input type="number" id="vip" min="1" max="30"></label>
          <label><input type="checkbox" id="eventParam" ${p.eventParameters ? "checked" : ""}> 一般 Live 也計入活動「數值」加成</label>
        </div>
        <p class="note">角色等級、強化樂團和 T.G.W CARD 等級都填好時，模型與遊戲顯示的綜合力完全一致（378,423、597,619 實測）；對不上時請先檢查這三項有沒有更新。
        活動「數值」加成在挑戰 Live 一律計入（244,053 實測），一般 Live 不計入，除非勾選上面的選項。</p>
      </div>
      <div class="panel">
        <h2>角色等級（選填）</h2>
        <p class="note">順序與遊戲「角色TOP」畫面相同。</p>
        ${bandList
          .map((b) => {
            const list = chars.filter((c) => c._bandID === b._id);
            if (!list.length) return "";
            return `<h3>${esc(T(b._nameTextID))}</h3><div class="char-ranks five">${list
              .map((c) => `<label>${esc(T(c._nameTextID))}<input type="number" min="1" max="${characterRankLimit()}" data-char="${c._id}" placeholder="1"></label>`)
              .join("")}</div>`;
          })
          .join("")}
      </div>
      <div class="panel">
        <h2>強化樂團（道具等級）</h2>
        ${bandList
          .map((b) => {
            const items = m.t.MasterBandItem.filter((it) => it._bandId === b._id).sort((x, y) => x._displayOrder - y._displayOrder);
            if (!items.length) return "";
            return `<h3>${esc(T(b._nameTextID))}</h3><div class="char-ranks">${items
              .map((it) => `<label>${esc(T(it._nameTextId))}<input type="number" min="0" max="50" data-band-item="${it._id}" placeholder="0"></label>`)
              .join("")}</div>`;
          })
          .join("")}
        <p class="note">每級使該樂團成員的三項能力 +0.1%（Lv.50 為 +5%）。未開放的道具填 0 或留空。</p>
      </div>
      <div class="panel">
        <h2>卡片清單</h2>
        <div class="row">
          ${local ? `<button id="loadPreset">載入從截圖辨識的清單</button>
          <button class="ghost" id="syncRoster">同步到檔案</button>` : ""}
          <button class="ghost" id="exportRoster">匯出 JSON</button>
          <label class="ghost" style="cursor:pointer"><input type="file" id="importFile" accept=".json,application/json" hidden><span class="muted">匯入 JSON 檔…</span></label>
          <button class="ghost" id="clearRoster">清除全部持有</button>
          <button class="ghost" id="clearCache">清除下載快取</button>
        </div>
        <p class="note">清單只存在這個瀏覽器裡（每個設定檔各一份），不會上傳。清除瀏覽資料、用無痕視窗，或 iPhone／iPad 的 Safari
        7 天沒開這個網站時，清單可能消失，請用「匯出 JSON」備份。換電腦或瀏覽器時用「匯入 JSON 檔」搬過去。${local ? `
        「同步到檔案」把目前設定檔的清單和設定存到 deckcalc/presets/browser-roster-${esc(prof.id)}.json。` : ""}</p>
        <p class="note" id="backupHint"></p>
        <p class="note" id="syncMsg"></p>
        <textarea id="rosterJson" readonly hidden></textarea>
      </div>`;
    renderBackupHint();
    $("#profileName").onchange = (e) => {
      const name = e.target.value.trim();
      if (!name) return void (e.target.value = prof.name);
      prof.name = name;
      saveProfiles();
      renderProfileSelect();
    };
    $("#profileRegion").onchange = changeRegion;
    if ($("#deleteProfile")) $("#deleteProfile").onclick = () => {
      if (confirmAction("delete")) return deleteProfile();
      $("#profileMsg").innerHTML = `<span class="warn">會刪除「${esc(prof.name)}」的設定和卡片清單，4 秒內再按一次確認。</span>`;
    };
    const newProfile = (copy) => {
      const region = $("#newProfileRegion").value;
      const name = $("#newProfileName").value.trim() || (copy ? prof.name + " 副本" : regionLabel(region));
      addProfile(name, region, copy);
    };
    $("#addProfile").onclick = () => newProfile(false);
    $("#copyProfile").onclick = () => newProfile(true);
    const vip = $("#vip");
    vip.value = p.vipRank;
    vip.onchange = () => {
      p.vipRank = Math.min(30, rosterLevel(vip.value));
      vip.value = p.vipRank;
      saveRoster();
    };
    $("#eventParam").onchange = (e) => ((p.eventParameters = e.target.checked), saveRoster());
    el.querySelectorAll("[data-char]").forEach((inp) => {
      const id = inp.dataset.char;
      inp.value = p.characterRanks[id] || "";
      inp.onchange = () => {
        const v = Math.min(characterRankLimit(), rosterLevel(inp.value, 0));
        if (v) p.characterRanks[id] = v;
        else delete p.characterRanks[id];
        inp.value = v || "";
        saveRoster();
      };
    });
    el.querySelectorAll("[data-band-item]").forEach((inp) => {
      const id = inp.dataset.bandItem;
      inp.value = p.bandItems[id] || "";
      inp.onchange = () => {
        const v = clamp(Math.floor(Number(inp.value) || 0), 0, 50);
        if (v) p.bandItems[id] = v;
        else delete p.bandItems[id];
        inp.value = v || "";
        saveRoster();
      };
    });
    if (local) $("#loadPreset").onclick = async () => {
      if (!rosterEmpty() && !confirmAction("preset")) return;
      const revision = rosterRevision;
      try {
        const res = await fetch("presets/my-roster.json", { cache: "no-store" });
        const roster = await res.json();
        if (revision === rosterRevision) importRoster(roster);
      } catch (e) {
        if (revision === rosterRevision) alertBox("無法讀取 presets/my-roster.json：" + e.message);
      }
    };
    if (local) $("#syncRoster").onclick = async () => {
      const revision = rosterRevision;
      const msg = $("#syncMsg");
      msg.textContent = "同步中…";
      try {
        const body = { ...exportRoster(), profileId: profiles.active, settings: state.settings, syncedAt: new Date().toISOString() };
        const res = await fetch("api/roster", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(res.status === 501 ? "伺服器不支援，請關掉後重新執行 start.cmd" : out.error || "HTTP " + res.status);
        msg.innerHTML = `<span class="good">已存到 ${esc(out.saved)}（${new Date().toLocaleTimeString()}）</span>`;
        if (revision === rosterRevision) markBackedUp();
      } catch (e) {
        msg.innerHTML = `<span class="warn">同步失敗：${esc(e.message)}</span>`;
      }
    };
    $("#exportRoster").onclick = () => {
      const blob = new Blob([JSON.stringify(exportRoster(), null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `deckcalc-roster-${activeProfile().name.replace(/[\\/:*?"<>|\s]+/g, "_")}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      markBackedUp();
    };
    $("#importFile").onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const revision = rosterRevision;
      try {
        const roster = JSON.parse(await file.text());
        if (revision !== rosterRevision) return;
        importRoster(roster);
        markBackedUp(); // the file is the backup
      } catch (err) {
        if (revision === rosterRevision) alertBox("匯入失敗：" + err.message);
      }
    };
    $("#clearRoster").onclick = () => {
      if (!confirmAction("clear")) return;
      state.roster.members = {};
      state.roster.snaps = {};
      saveRoster();
      renderAll();
    };
    $("#clearCache").onclick = () => loadAll(true);
  }

  // Inline confirmation (no browser dialogs): a second click within 4 s confirms.
  let pendingConfirm = null;
  function confirmAction(action) {
    if (pendingConfirm?.action === action && pendingConfirm.revision === rosterRevision && Date.now() - pendingConfirm.at < 4000) {
      pendingConfirm = null;
      return true;
    }
    pendingConfirm = { action, revision: rosterRevision, at: Date.now() };
    if (action !== "delete") alertBox("這會取代目前的卡片清單，4 秒內再按一次確認。");
    return false;
  }

  // Marks the settings tab when roster changes have gone unexported for a day, and says whether the browser agreed
  // to keep the site's storage.
  function renderBackupHint() {
    if (!state.roster) return;
    const since = Data.safeGet(unsavedKey());
    const age = since ? Date.now() - Date.parse(since) : 0;
    const due = !rosterEmpty() && age >= BACKUP_REMIND_MS;
    const tab = $('.tabs button[data-tab="settings"]');
    if (tab) {
      tab.classList.toggle("attention", due);
      tab.title = due ? "卡片清單的修改還沒匯出備份" : "";
    }
    const el = $("#backupHint");
    if (!el) return;
    const reminder = due ? `<span class="warn">卡片清單有 ${Math.floor(age / BACKUP_REMIND_MS)} 天前的修改還沒匯出備份，建議按「匯出 JSON」。</span> ` : "";
    el.innerHTML = reminder;
    if (rosterEmpty() || !(navigator.storage && navigator.storage.persisted)) return;
    navigator.storage.persisted().then((kept) => {
      if (!el.isConnected) return;
      el.innerHTML = reminder + (kept ? "瀏覽器已同意長期保留這個網站的資料。" : "瀏覽器沒有保證保留這個網站的資料，請定期匯出備份。");
    }, () => {});
  }

  function alertBox(msg) {
    const el = $("#tab-settings .panel:last-child .note");
    if (el) el.innerHTML = `<span class="warn">${esc(msg)}</span>`;
  }

  function exportRoster() {
    return {
      format: "deckcalc-roster/1",
      profile: activeProfile().name,
      region: state.settings.region,
      player: state.roster.player,
      members: Object.entries(state.roster.members).map(([id, o]) => ({ id: Number(id), ...o })),
      snaps: Object.entries(state.roster.snaps).map(([id, o]) => ({ id: Number(id), ...o })),
    };
  }

  function importRoster(json) {
    const r = { members: {}, snaps: {}, player: rosterPlayer(json.player) };
    for (const o of json.members || []) {
      const id = rosterLevel(o.id, 0);
      if (!id) continue;
      const skillLevel = rosterLevel(o.skillLevel);
      const gekisouSkillLevel = rosterLevel(o.gekisouSkillLevel);
      r.members[id] = {
        level: rosterLevel(o.level), awake: rosterLevel(o.awake), rank: rosterLevel(o.rank),
        ...(skillLevel > 1 ? { skillLevel } : {}),
        ...(gekisouSkillLevel > 1 ? { gekisouSkillLevel } : {}),
        ...(o.guess ? { guess: true } : {}),
      };
    }
    for (const o of json.snaps || []) {
      const id = rosterLevel(o.id, 0);
      if (id) r.snaps[id] = { level: rosterLevel(o.level), rank: rosterLevel(o.rank), ...(o.guess ? { guess: true } : {}) };
    }
    state.roster = r;
    saveRoster();
    renderAll();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Wiring

  function showTab(name) {
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x.dataset.tab === name));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + name));
    if (name === "trial") renderTrial();
    if (name === "import") renderImport();
  }
  document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => {
    $("#jump-back").hidden = true;
    showTab(b.dataset.tab);
  }));
  $("#tab-calc").addEventListener("click", (e) => {
    const t = e.target.closest("[data-jump]");
    if (t && state.master) jumpToCard(t.dataset.jump, Number(t.dataset.id), "calc");
  });
  $("#tab-trial").addEventListener("click", (e) => {
    const t = e.target.closest("[data-jump]");
    if (t && state.master) {
      e.preventDefault();
      jumpToCard(t.dataset.jump, Number(t.dataset.id), "trial");
    }
  });
  $("#jump-back").onclick = () => {
    $("#jump-back").hidden = true;
    showTab(jumpBack.tab || "calc");
    window.scrollTo(0, jumpBack.y);
  };
  $("#profile").onchange = (e) => switchProfile(e.target.value);
  $("#reload").onclick = () => loadAll(true);
  // Pasting a screenshot anywhere while the import tab is open reads it.
  document.addEventListener("paste", (e) => {
    if (!$("#tab-import").classList.contains("active") || !state.master) return;
    const files = [...(e.clipboardData ? e.clipboardData.files : [])];
    if (files.length) {
      e.preventDefault();
      importFiles(files);
    }
  });

  loadAll(false);
})();
