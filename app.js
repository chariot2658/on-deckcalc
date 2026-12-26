/* UI of the event deck calculator. Engine, Data, Recognize, AndroidScan and SaveFile are globals. */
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
    const current = Data.REGIONS[old.region] ? old.region : DEFAULT_SETTINGS.region;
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
    simCache: new Map(), // deck request JSON -> order scores
    worker: null,
    workerReady: null,
    lastResults: null,
    filters: { m: { band: "", rarity: "", owned: false, bonus: false, q: "" }, s: { band: "", rarity: "", owned: false, bonus: false, q: "" } },
    trial: { goal: "just", ownedOnly: null, minLevel: 1, maxLevel: null, difficulties: ["easy", "normal", "hard", "expert"], bandId: "", missionId: 0, tryOnly: false, minNotes: 0, showAllCharts: false, scoreId: 0, mixTargets: { just: 0, combo: 0, luck: 0 } },
  };

  function loadJson(key, fallback) {
    try {
      const v = Data.safeGet(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) {
      return fallback;
    }
  }
  const saveSettings = () => Data.safeSet(pkey(profiles.active, "settings"), JSON.stringify(state.settings));
  const rosterKey = () => pkey(profiles.active, "roster");

  function rosterLevel(value, fallback = 1) {
    const level = typeof value === "number" || typeof value === "string" ? Number(value) : 0;
    return Number.isSafeInteger(level) && level > 0 ? level : fallback;
  }

  function rosterLevelsById(levels) {
    const result = {};
    if (!levels || typeof levels !== "object") return result;
    for (const [key, value] of Object.entries(levels)) {
      const id = rosterLevel(key, 0);
      const level = rosterLevel(value, 0);
      if (id && level) result[id] = level;
    }
    return result;
  }

  function rosterPlayer(player) {
    return {
      ...player,
      vipRank: Math.min(30, rosterLevel(player?.vipRank)),
      characterRanks: rosterLevelsById(player?.characterRanks),
      bandItems: rosterLevelsById(player?.bandItems),
      eventParameters: Boolean(player?.eventParameters),
    };
  }

  function loadRoster() {
    const r = loadJson(rosterKey(), null);
    state.roster = r && r.members ? r : { members: {}, snaps: {} };
    state.roster.player = rosterPlayer(state.roster.player);
  }
  // The roster lives only in this browser, so changes not yet exported are tracked (ISO time of the first one, per
  // profile) to remind the user to back up.
  const unsavedKey = () => pkey(profiles.active, "unsaved");
  const BACKUP_REMIND_MS = 24 * 3600 * 1000;
  function saveRoster() {
    Data.safeSet(rosterKey(), JSON.stringify(state.roster));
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
  const typeDot = (t) => `<span class="type-dot t${t}" title="${esc(typeName(t))}"></span>`;

  function events() {
    return state.master.t.MasterEvent.slice().sort((a, b) => Engine.parseTime(b._startAt) - Engine.parseTime(a._startAt));
  }

  function currentEvent() {
    const id = state.settings.eventId;
    return (id && state.master.events.get(id)) || Engine.currentEvent(state.master, new Date());
  }

  function eventName(e) {
    return T(e._nameTextId) || "活動 #" + e._id;
  }

  // Event bonus of a catalogue card at the owned (or first) rank.
  function cardBonus(kind, id) {
    const e = currentEvent();
    if (!e) return { point: 0, item: 0, param: 0 };
    const own = kind === "member" ? state.roster.members[id] : state.roster.snaps[id];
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

  async function loadAll(force) {
    android = newAndroidScan();
    saveImp.token++;
    saveImp.preview = null;
    saveImp.busy = false;
    saveImp.message = "";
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
        Data.loadMaster(region, Engine.TABLES, (d, n) => setLoading(`下載 masterdata… ${d}/${n}`)),
        loadMd(),
      ]);
      setLoading("整理資料…");
      const lang = (Data.REGIONS[region] || Data.REGIONS["hk-tw-mo"]).text;
      state.master = Engine.buildMaster(mst.raw, lang);
      // A new song's charts come out a while after the master lists it (a new event's song), so while
      // music-data lacks a song, check it again hourly instead of daily.
      if (md && !force) {
        const have = new Set((md.songs || []).map((x) => x.id));
        if (state.master.t.MasterLiveMusic.some((mu) => !have.has(mu._id))) md = (await loadMd(3600e3)) || md;
      }
      state.version = mst;
      state.perPower = md ? Engine.perPowerFromMusicData(md) : new Map();
      state.lengths = md ? Engine.chartLengthsFromMusicData(md) : new Map();
      state.chartNotes = md ? Engine.chartNotesFromMusicData(md) : new Map();
      state.skillWeights = md ? Engine.skillWeightsFromMusicData(md) : null;
      state.battle = md ? Engine.battleFromMusicData(md) : null;
      state.replay = md && md.replay ? { musicDataUrl: Data.MUSIC_DATA_URL, pointer: md.replay } : null;
      state.simCache.clear();
      $("#data-status").textContent =
        `資料版本 ${String(mst.version).slice(0, 8)} · 更新於 ${new Date(mst.verifiedAt).toLocaleString()}` +
        (md ? "" : " · 譜面資料載入失敗");
      startWorker(mst.raw, lang);
      loadRoster();
      askPersist();
      imp.found.clear(); // card ids are per region
      imp.shots = [];
      renderAll();
    } catch (e) {
      console.error(e);
      $("#tab-calc").innerHTML = `<div class="panel"><h2>資料載入失敗</h2><p>${esc(e.message)}</p><p class="note">請確認網路連線，或按「更新資料」重試。</p></div>`;
    } finally {
      setLoading(null);
    }
  }

  // Requests to the worker by id: search and simulate replies may interleave.
  const pending = new Map();
  let workerSeq = 0;
  function workerCall(msg, onProgress) {
    return new Promise((resolve, reject) => {
      const id = ++workerSeq;
      pending.set(id, { resolve, reject, onProgress });
      state.worker.postMessage({ ...msg, id });
    });
  }

  function startWorker(raw, lang) {
    if (state.worker) state.worker.terminate();
    for (const p of pending.values()) p.reject(new Error("worker restarted"));
    pending.clear();
    const slim = {};
    for (const k of Object.keys(raw)) if (k !== "MasterText") slim[k] = raw[k];
    const sw = state.skillWeights;
    try {
      state.worker = new Worker("worker.js");
      state.workerReady = new Promise((resolve, reject) => {
        state.worker.onmessage = (e) => {
          const d = e.data;
          if (d.type === "ready") return resolve();
          const p = pending.get(d.id);
          if (!p) return;
          if (d.type === "progress") {
            if (p.onProgress) p.onProgress(d.done, d.total, d.stage);
            return;
          }
          pending.delete(d.id);
          if (d.type === "error") p.reject(new Error(d.message));
          else p.resolve(d);
        };
        state.worker.onerror = (e) => reject(e);
      });
      state.worker.postMessage({
        type: "init", raw: slim, lang, perPower: [...state.perPower], lengths: [...state.lengths], replay: state.replay, battle: state.battle,
        skillWeights: sw ? { kinds: sw.kinds, byScore: [...sw.byScore].map(([k, w]) => [k, Array.from(w)]), noteRate: [...sw.noteRate] } : null,
      });
    } catch (e) {
      console.warn("worker unavailable, searching on the main thread", e);
      state.worker = null;
      state.workerReady = Promise.resolve();
    }
  }

  async function runSearch(input, eventId, onProgress) {
    const now = Date.now();
    if (!state.worker) {
      const event = state.master.events.get(eventId);
      if (input.skip) {
        if (input.skipRank > 0) {
          const out = Engine.searchSkip({ ...input, master: state.master, event });
          return { error: out.error, stats: out.stats, rate: out.rate, gekisou: null, random: false, skip: true, skipRank: out.skipRank, results: (out.results || []).map(Engine.plainDeck), songs: [] };
        }
        const recordInput = {
          ...input, master: state.master, event, perPowerByScore: state.perPower, skillWeights: state.skillWeights, battle: null,
          lengthByScore: state.lengths, now: new Date(now), objective: "score", multi: null, perMinute: null, boosts: 0, cpValue: 0,
          skip: false, musicIds: null, compareSongs: true, topK: 1, songTopK: 3,
        };
        const recOut = Engine.search(recordInput);
        if (recOut.error || !recOut.results.length) {
          return { error: recOut.error || "no-charts", stats: recOut.stats, results: [], songs: [], skip: true, skipAuto: true };
        }
        const candidates = recOut.songCandidates?.length ? recOut.songCandidates : recOut.songs;
        const out = Engine.searchAutoSkip({ ...input, master: state.master, event }, candidates);
        return {
          error: out.error, stats: out.stats, rate: out.rate, gekisou: null, random: false,
          skip: true, skipRank: out.skipRank, skipAuto: true, recordSongCount: out.recordSongCount,
          recordDeck: Engine.plainDeck(out.recordDeck), medianSkip: out.medianSkip, unplayedSkip: out.unplayedSkip,
          results: out.results.map(Engine.plainDeck), songs: [],
        };
      }
      const out = Engine.search({ ...input, master: state.master, event, perPowerByScore: state.perPower, skillWeights: state.skillWeights, battle: state.battle, lengthByScore: state.lengths, now: new Date(now) });
      return { error: out.error, stats: out.stats, rate: out.rate, gekisou: out.gekisou, random: !!out.random, results: out.results.map(Engine.plainDeck), songs: (out.songs || []).map(Engine.plainDeck) };
    }
    await state.workerReady;
    return workerCall({ type: "search", eventId, input, now }, onProgress);
  }

  // Saved decks for a public room (worker only: they are ranked by the simulation).
  async function runSaved(input, eventId, onProgress) {
    if (!state.worker) throw new Error("預存隊伍要在背景執行緒（Web Worker）計算，這個瀏覽器無法使用");
    await state.workerReady;
    return workerCall({ type: "saved", eventId, input, now: Date.now() }, onProgress);
  }

  // The simulated order scores of decks (worker only), cached per deck and chart. `gekisou` ({rank, justRate}, from a
  // multiplayer search) plays with Gekisou on, and with the deck's Just windows (Engine.deckJustBoost).
  async function simulateDecks(decks, gekisou, arena) {
    if (!state.worker || !state.replay) return decks.map(() => null);
    await state.workerReady;
    const reqs = decks.map((d) => ({
      scoreId: d.chart.scoreId,
      power: d.displayPower,
      members: d.members.map((v) => ({ id: v.id, skillLevel: v.skillLevel || 1, gekisouSkillLevel: v.gekisouSkillLevel || 1 })),
      snaps: d.snaps.map((x) => (x ? { id: x.id, rank: x.rank || 1 } : null)),
      gekisou: gekisou ? { ...gekisou, justBoost: Engine.deckJustBoost(d, gekisou.justRate) } : null,
      arena: arena ? { missions: arena.missions } : null,
      rankModel: d.rankModel || null,
    }));
    const keys = reqs.map((r) => JSON.stringify(r));
    const todo = reqs.filter((_, i) => !state.simCache.has(keys[i]));
    if (todo.length) {
      const res = await workerCall({ type: "simulate", decks: todo });
      todo.forEach((r, i) => state.simCache.set(JSON.stringify(r), res.out[i]));
    }
    return keys.map((k) => state.simCache.get(k));
  }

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
      if (c) parts.push(`${rarityName(c._rarity)} ${cardName(c)}「${memberTitle(c)}」`);
    }
    if (e._supportCardId > 0) {
      const s = m.snaps.get(e._supportCardId);
      if (s) parts.push(`${rarityName(s._rarity)} ${cardName(s)}「${snapTitle(s)}」`);
    }
    if (e._characterId > 0) parts.push(charName(e._characterId));
    if (e._bandId > 0) parts.push(bandName(e._bandId));
    if (e._cardType > 0) parts.push(typeDot(e._cardType) + " " + esc(typeName(e._cardType)));
    if (e._tagId > 0) parts.push("標籤 " + tagName(e._tagId));
    return parts.length ? parts.map((p) => (p.startsWith("<") ? p : esc(p))).join("、") : "全部";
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
    return `<table class="rules"><thead><tr><th>對象</th><th>條件</th><th>活動點數</th><th>活動道具</th><th>數值</th></tr></thead><tbody>${body}</tbody></table>
      <p class="note">數值是覺醒／開放上限 1 → 5 的加成，同一張卡符合多個條件時會疊加。成員卡的加成決定活動點數，快照的加成決定活動道具（已用遊戲結算畫面驗證）。「數值」加成${paramScope}，一般 Live 預設不計入。</p>`;
  }

  // --- calc tab ---

  const wan = (x) => `${fmt(Math.round(x / 1e4))} 萬`;
  const OPPONENTS_HELP = `選隊時還不知道會配到誰。「不確定」時，把其他玩家的平均分數當成 ${wan(Engine.OPPONENT_RANGE[0])}～${wan(Engine.OPPONENT_RANGE[1])}之間的各種情況，激奏每段的名次當成第 1 名到最後一名的各種情況，選平均起來最好的隊伍（全卡池實測：比事先知道對手的平均分數只少約 1%）。和朋友開私人房、知道對手大概多強時，選「我知道大概」再填數字。`;
  // The Gekisou rank a search assumed (its `gekisou`, else the settings): "第 3 名" or "第 1～5 名平均".
  const COMBO_RANK_NOTE = "COMBO 段的名次不取平均，改看隊伍的任務 pt（激奏 COMBO 數 + 8，只有成員的 COMBO 激奏技能會提高）。其他玩家的任務 pt 無法得知，這裡假設平均分布在「沒有 COMBO 激奏技能」到「全部卡片滿級的最強組合」之間（激奏舞台只算該樂團的卡片），實際對手可能比這個上限弱，名次可能偏保守。JUST 段和 LUCK 段仍取各名次的平均。";
  const rankText = (gk, multi) => {
    const g = gk || (multi && multi.auto ? { ranks: Engine.gekisouRanks(multi) } : { rank: multi ? multi.gekisouRank : 1 });
    return g.ranks ? `第 ${g.ranks[0]}～${g.ranks[g.ranks.length - 1]} 名平均` : `第 ${g.rank} 名`;
  };
  // The others' scores a room search assumed.
  const othersText = (multi) =>
    multi.auto
      ? `其他 ${multi.players - 1} 人的平均分數不確定，取 ${wan(Engine.OPPONENT_RANGE[0])}～${wan(Engine.OPPONENT_RANGE[1])}之間各種情況的平均`
      : `其他 ${multi.players - 1} 人 × ${fmt(Math.round((multi.othersScore || 0) / Math.max(1, multi.players - 1)))}`;
  // The others' average levels shown beside an expected payoff with the others unknown.
  const SHOW_OTHERS = [2e6, 5e6, 1e7];
  // Mean payoff of decks [{chart, score, samples? (all Perfect), pb, ib}] at the shown opponent levels.
  function payoffByOthers(out, decks) {
    const multi = out.input.multi;
    const base = {
      master: state.master, event: state.master.events.get(out.eventId), boosts: out.input.boosts, objective: out.input.objective,
      cpValue: out.input.cpValue || 0, accuracy: out.input.accuracy,
    };
    return SHOW_OTHERS.map((avg) => {
      const input = { ...base, multi: { ...multi, auto: false, othersScore: avg * (multi.players - 1) } };
      let v = 0;
      for (const d of decks) {
        const p = Engine.rewardModel(input, d.chart)(d.samples || [d.score], d.pb, d.ib);
        v += out.input.objective === "items" ? p.items : p.points + p.cp * (input.cpValue || 0);
      }
      return v / Math.max(1, decks.length);
    });
  }
  const othersLine = (out, vals) =>
    `對手強弱的影響：其他人平均 ${SHOW_OTHERS.map(wan).join("／")} 時約 ${vals.map((v) => fmt(Math.round(v))).join("／")} ${out.input.objective === "items" ? "道具" : "pt"}`;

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
            <input type="number" id="multiOthersAvg" min="0" step="100000" value="${s.multiOthersAvg}" style="width:120px"></label>
          <label class="field" ${s.mode === "normal" && s.multi && !isSkip && knownOpp ? "" : "hidden"} title="激奏的三段任務（連擊／幸運／JUST）各自在房間裡排名，名次越前，該段分數的加成越高（依歌曲，第 1 名 +250%～+370%，第 4、5 名 +100%～+170%）"><span>激奏每段的名次</span>
            <select id="multiGekisouRank">${range(1, 5).map((r) => `<option value="${r}" ${r === s.multiGekisouRank ? "selected" : ""}>第 ${r} 名</option>`).join("")}</select></label>
          <label class="field" ${arena ? "" : "hidden"}><span>房間人數</span>
            <input type="number" id="arenaPlayers" min="2" max="5" value="${s.arenaPlayers}" style="width:70px"></label>
          <label class="field" ${(s.mode === "normal" && s.multi && !isSkip) || arena ? "" : "hidden"} title="JUST 激奏區間裡打出 JUST 的比例（其餘當 PERFECT）。JUST 一個音符算 230%，PERFECT 算 100%"><span>JUST 區間的 JUST 率（%）</span>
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
          <label class="field" ${isManualSkip ? "hidden" : ""} title="結算畫面的 PERFECT ÷ 全部判定"><span>平常的 Perfect 率（%）</span>
            <input type="number" id="perfectRate" min="50" max="100" step="0.1" value="${s.perfectRate}" style="width:80px"></label>
          <label class="field" ${isManualSkip ? "hidden" : ""} title="斷 combo 的只有 MISS 和 BAD（GOOD 不會斷）。斷在曲子中段最傷，可能少 6~7% 分數"><span>每場斷 combo 次數（MISS＋BAD）</span>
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
        <div class="row" style="margin-top:12px">
          <button id="run" ${ownedM < 5 ? "disabled" : ""}>${runLabel(s)}</button>
          <span class="muted small">已登錄 成員卡 ${ownedM} 張 · 快照 ${ownedS} 張${ownedM < 5 ? " — 請先到「成員卡」分頁登錄至少 5 位角色" : ""}</span>
        </div>
      </div>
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
    $("#scoreSong").onchange = (e) => {
      s.scoreSong = Number(e.target.value) || 0;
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
    $("#pickOverhead").onchange = (e) => {
      s.songOverhead = clamp(Number(e.target.value), 0, 300);
      saveSettings();
    };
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
    $("#multiPlayers").onchange = (e) => {
      s.multiPlayers = clamp(Math.round(Number(e.target.value)), 2, 5);
      saveSettings();
    };
    $("#multiOthersAvg").onchange = (e) => {
      s.multiOthersAvg = clamp(Number(e.target.value), 0, 1e9);
      saveSettings();
    };
    $("#multiGekisouRank").onchange = (e) => {
      s.multiGekisouRank = clamp(Math.round(Number(e.target.value)), 1, 5);
      saveSettings();
    };
    $("#multiJustRate").onchange = (e) => {
      s.multiJustRate = clamp(Number(e.target.value), 0, 100);
      saveSettings();
    };
    $("#arenaPlayers").onchange = (e) => {
      s.arenaPlayers = clamp(Math.round(Number(e.target.value)), 2, 5);
      saveSettings();
      renderCalc();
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
    $("#boosts").onchange = (e) => {
      s.boosts = clamp(Number(e.target.value), 0, 10);
      saveSettings();
    };
    $("#cp").onchange = (e) => {
      s.cp = Number(e.target.value);
      saveSettings();
    };
    $("#maxLevel").onchange = (e) => {
      s.maxLevel = clamp(Number(e.target.value), 1, 40);
      saveSettings();
    };
    $("#perfectRate").onchange = (e) => {
      s.perfectRate = clamp(Number(e.target.value), 50, 100);
      saveSettings();
    };
    $("#comboBreaks").onchange = (e) => {
      s.comboBreaks = clamp(Number(e.target.value), 0, 20);
      saveSettings();
    };
    $("#run").onclick = calculate;
    const goTrial = $("#goTrial");
    if (goTrial) goTrial.onclick = () => showTab("trial");
    // 激奏舞台 results stay with their league, and other results out of 激奏舞台.
    const last = state.lastResults;
    if (last && last.eventId === ev._id && (last.input.arena ? arena && last.input.arena.leagueId === s.arenaLeague : !arena)) renderResults(last);
  }

  // A multiplayer live's song: a public room draws it ("saved": a saved deck per Gekisou range type, see the worker's
  // savedDecks; "random": one deck for every song, Engine.search multi without pickSong), a private room picks it. The
  // score objective has no one-deck mode. null for other lives.
  const multiSongOf = (s) => {
    if (s.mode !== "normal" || !s.multi || s.skip) return null;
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
    const now = new Date();
    const special = Engine.eventSpecialSongs(state.master, ev, s.mode);
    const ids = special
      ? special.map((r) => r.musicId)
      : state.master.t.MasterLiveMusic.filter((mu) => !mu._startAt || Engine.parseTime(mu._startAt) <= now)
        .sort((a, b) => b._id - a._id).map((mu) => mu._id);
    const all = s.mode === "challenge" ? `全部挑戰曲（${ids.length} 首）` : s.mode === "try" ? `全部試煉曲（${ids.length} 首）` : "全部歌曲（自動挑選）";
    return `<option value="0">${esc(all)}</option>` +
      ids.map((id) => `<option value="${id}" ${id === s.scoreSong ? "selected" : ""}>${esc(musicTitle(id))}</option>`).join("");
  }

  const clamp = (x, a, b) => Math.min(b, Math.max(a, isFinite(x) ? x : a));

  async function calculate() {
    const s = state.settings;
    const ev = currentEvent();
    const btn = $("#run");
    btn.disabled = true;
    btn.textContent = "計算中…";
    const arena = s.mode === "arena";
    const rule = arena ? arenaRuleOf(s) : null;
    if (arena && !rule) {
      $("#results").innerHTML = `<div class="panel warn">這個聯賽現在不在賽季或規則開放時段。</div>`;
      btn.disabled = false;
      btn.textContent = runLabel(s);
      return;
    }
    const hasChallenge = Engine.eventHasChallenge(ev);
    const score = s.objective === "score" || arena;
    const isSkip = !arena && isSkipOf(s);
    const saved = !isSkip && (savedOf(s) || arena);
    const specialSongs = (Engine.eventSpecialSongs(state.master, ev, s.mode) || []).map((r) => r.musicId);
    const scoreSong = score && !saved && s.scoreSong && (!specialSongs.length || specialSongs.includes(s.scoreSong)) ? s.scoreSong : 0;
    const input = {
      mode: s.mode,
      members: Object.entries(state.roster.members).map(([id, o]) => ({
        id: Number(id), level: o.level, awake: o.awake || 1, rank: o.rank || 1, skillLevel: o.skillLevel || 1, gekisouSkillLevel: o.gekisouSkillLevel || 1,
      })),
      snaps: Object.entries(state.roster.snaps).map(([id, o]) => ({ id: Number(id), level: o.level, rank: o.rank || 1 })),
      player: state.roster.player,
      maxLevel: s.maxLevel,
      difficulties: s.difficulties,
      accuracy: { perfectRate: s.perfectRate / 100, breaks: s.comboBreaks },
      boosts: score ? 0 : s.mode === "challenge" ? s.cp : s.boosts,
      objective: s.objective,
      topK: s.topK,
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
    const STAGES = { arena: "量激奏舞台的譜面", combo: "量 COMBO 激奏數加成", rank: "量 COMBO 段的任務 pt 範圍", rates: "模擬快照技能", rewards: "模擬評級與活動收益", search: arena ? "搜尋隊伍" : "搜尋預存隊伍", simulate: arena ? "模擬隊伍" : "模擬預存隊伍" };
    const progress = (done, total, stage) => {
      if (btn.isConnected) btn.textContent = `${STAGES[stage] || STAGES.rates}… ${Math.floor((done / Math.max(1, total)) * 100)}%`;
    };
    try {
      // Normal lives also earn CP (by rank only). Value it at what the best challenge deck turns it into, so the
      // ranking weighs rank (CP) and point bonus together.
      let cpPlan = null;
      if (s.mode === "normal" && s.objective === "points" && !isSkip && hasChallenge) {
        const ch = await runSearch({ ...input, mode: "challenge", boosts: 200, topK: 1, compareSongs: false, perMinute: null }, ev._id);
        const best = ch.results && ch.results[0];
        if (best) {
          cpPlan = { value: (best.expectedPoints ?? best.points) / 200, rankName: best.rankName, chart: best.chart, pointBonus: best.pointBonus };
          input.cpValue = cpPlan.value;
        }
      }
      const out = saved ? { ...(await runSaved(input, ev._id, progress)), saved: true } : await runSearch(input, ev._id, progress);
      songView.selected = null;
      savedView.selected = null;
      state.lastResults = { ...out, eventId: ev._id, mode: s.mode, input, cpPlan };
      renderResults(state.lastResults);
    } catch (e) {
      console.error(e);
      $("#results").innerHTML = `<div class="panel warn">計算失敗：${esc(e.message)}</div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = runLabel(s);
    }
  }

  // One deck's slots: each member (the leader in slot 2) and its snap, with their event bonuses outside the score
  // objective.
  function slotsHtml(d, scoreMode) {
    const s = state.settings;
    const m = state.master;
    return d.members
      .map((v, k) => {
        const c = m.memberCards.get(v.id);
        const sn = d.snaps[k];
        const sc = sn ? m.snaps.get(sn.id) : null;
        const b = cardBonus("member", v.id);
        const sb = sn ? cardBonus("snap", sn.id) : null;
        // Clicking a card opens its tile in 成員卡/快照 (jumpToCard).
        const mj = `data-jump="member" data-id="${v.id}" title="到「成員卡」設定這張卡"`;
        const sj = sn ? `data-jump="snap" data-id="${sn.id}" title="到「快照」設定這張快照"` : "";
        return `<div class="slot">
          ${k === 2 ? '<span class="leader">隊長</span>' : ""}
          <img class="m-img" loading="lazy" src="${Data.memberThumb(s.region, c._assetID)}" alt="" ${mj}>
          <div class="nm" ${mj}>${typeDot(c._cardType)} ${esc(cardName(c))}<br><span class="muted">${esc(memberTitle(c))} · Lv${v.level}</span>
          ${b.point && !scoreMode ? `<br><span class="tag-point">點數 +${pct(b.point)}</span>` : ""}</div>
          ${sc ? `<img class="s-img" loading="lazy" src="${Data.snapThumb(s.region, sc._assetID)}" alt="" ${sj}>
            <div class="nm" ${sj}>${typeDot(sc._cardType)} ${esc(cardName(sc))}<br><span class="muted">${esc(snapTitle(sc))} · Lv${sn.level}</span>
            ${sb && sb.item && !scoreMode ? `<br><span class="tag-item">道具 +${pct(sb.item)}</span>` : ""}</div>` : `<div class="nm muted">（無快照）</div>`}
        </div>`;
      })
      .join("");
  }

  // One deck: rank, payoff, song and the five slots. `label` heads the summary line; `key` finds the deck again for
  // the simulation line.
  function deckCard(d, label, key, unit, out) {
    const multi = out.input.multi;
    const scoreMode = out.input.objective === "score";
    const slots = slotsHtml(d, scoreMode);
    // A multiplayer score search ranks by the simulated score (d.sim): the search only estimates the Gekisou part.
    const shown = d.sim ? Math.round(d.sim.mean * d.accuracy) : d.estScore;
    const head = scoreMode
      ? `<div class="rank-badge" title="${d.medianRank !== undefined ? "開紀錄的目標評級" : multi ? "激奏分數不看評級" : "這個分數在該曲的評級"}">${multi ? "—" : esc(d.rankName)}</div>
        <div><div class="big">預估${out.gekisou ? "激奏" : ""}分數 <span class="points">${fmt(shown)}</span></div>
          <div class="small">${skillParts(d, true)}${d.sim && shown !== d.estScore ? `，${out.gekisou ? "模擬的激奏部分" : "模擬較搜尋估分"} ${shown > d.estScore ? "+" : ""}${fmt(shown - d.estScore)}` : ""}</div>
          ${justLine(d, out)}
          ${comboRankLine(d)}
          <div class="muted small">${esc(label)} · 依你的準度的期望值（出場順序隨機）${out.input.mode === "challenge" || out.input.mode === "try" ? " · 含活動數值加成" : ""}</div></div>`
      : null;
    return `<div class="result">
      <div class="result-head">
        ${head || `<div class="rank-badge" title="${d.skip ? "跳過採用的歷史最高評級" : d.random ? "多數歌曲的房間評級" : multi ? "預估房間評級" : "預估評級"}">${esc(d.rankName)}</div>
        <div><div class="big"><span class="points">${fmt(d.points)} pt</span>${
          d.cp ? ` · <span class="cp">${fmt(d.cp)} CP</span>` : ""
        } · <span class="items">${fmt(d.items)} 道具</span></div>
          ${rankDistLine(d, out)}
          ${justLine(d, out)}
          ${
            out.cpPlan && d.cp
              ? `<div class="small">CP 換算約 ${fmt(Math.round(d.cpPoints))} pt，合計約 <b class="points">${fmt(Math.round(d.points + d.cpPoints))} pt</b></div>`
              : ""
          }
          ${
            d.minutes
              ? `<div class="small">每分鐘約 <b>${fmt(Math.round((out.input.objective === "items" ? d.items : d.points + (d.cpPoints || 0)) / d.minutes))} ${
                  out.input.objective === "items" ? "道具" : "pt"
                }</b>（一場約 ${mmss(d.minutes * 60)}，含載入＋結算 ${fmt(out.input.perMinute.overhead)} 秒）</div>`
              : ""
          }
          <div class="muted small">${esc(label)} · ${unit} · 點數加成 +${pct(d.pointBonus)} · 道具加成 +${pct(d.itemBonus)}</div></div>`}
        <div style="margin-left:auto;text-align:right">${d.skip ? skipSide(d, out) : d.random ? randomSide(d, out) : scoreMode ? scoreSide(d, key, out) : chartSide(d, key, out)}</div>
      </div>
      <div class="slots">${slots}</div>
    </div>`;
  }

  function skipSide(d, out) {
    const modeText = out.input.mode === "challenge" ? "挑戰演出跳過" : out.input.mode === "try" ? "試煉樂曲跳過" : "自由演出跳過";
    return `<div><b>${modeText}</b>（不打歌）</div>
      <div class="small">依歷史最高評級 <b>${esc(d.rankName)}</b> 結算</div>
      <div class="small muted">編成綜合力 ${fmt(d.displayPower)}（不影響跳過獎勵，僅作同加成排序）</div>`;
  }

  // The song side of a deck card: the chart, the power against the rank's need and the simulation line.
  function chartSide(d, key, out) {
    const multi = out.input.multi;
    const margin = d.needDisplayPower > 0 ? d.displayPower / d.needDisplayPower - 1 : null;
    const auto = multi && multi.auto;
    return `<div><b>${esc(musicTitle(d.chart.musicId))}</b> ${DIFF_NAMES[d.chart.difficulty]} Lv${d.chart.level}</div>
      <div class="small">預估綜合力 <b>${fmt(d.displayPower)}</b>（${
        auto
          ? "房間評級看對手，見左邊的機率"
          : margin === null
            ? `${esc(d.rankName)} 靠其他玩家的分數就夠`
            : `${esc(d.rankName)} 需要 ${fmt(d.needDisplayPower)}，餘裕 <span class="${margin < 0.03 ? "warn" : ""}">${(margin * 100).toFixed(1)}%</span>`
      }）</div>
      ${d.nextRankName ? `<div class="small muted">${esc(d.nextRankName)} 需要 ${fmt(d.nextNeedDisplayPower)}</div>` : ""}
      <div class="small muted">預估${out.gekisou ? "激奏" : ""}分數約 ${fmt(d.estScore)}${skillParts(d)}${
        multi && !auto ? `，房間總分約 ${fmt(d.estScore + multi.othersScore)}（${multi.players} 人）` : ""
      }</div>
      ${auto ? `<div class="small muted">${othersLine(out, payoffByOthers(out, [{ chart: d.chart, score: d.estScore / (d.accuracy || 1), samples: d.sim?.scores, pb: d.pointBonus, ib: d.itemBonus }]))}</div>` : ""}
      ${state.worker && state.replay ? `<div class="small sim" data-sim="${key}">模擬中…</div>` : ""}`;
  }

  // The song side of a deck card for the score objective: the chart, the power, the song's rank thresholds (solo) and
  // the simulation line.
  function scoreSide(d, key, out) {
    return `<div><b>${esc(musicTitle(d.chart.musicId))}</b> ${DIFF_NAMES[d.chart.difficulty]} Lv${d.chart.level}</div>
      <div class="small">預估綜合力 <b>${fmt(d.displayPower)}</b>${out.input.multi ? "（含歌曲加成；激奏編成畫面不含）" : ""}</div>
      ${out.input.multi ? "" : scoreRankLine(d)}
      ${state.worker && state.replay ? `<div class="small sim" data-sim="${key}">模擬中…</div>` : ""}`;
  }

  // The score the deck's rank needs on this song and what the next rank needs (score, and power on the same chart).
  function scoreRankLine(d) {
    const th = (r) => (d.chart.thresholds.find((t) => t[0] === r) || [0, 0])[1];
    const now = th(d.rank) > 0 ? `${esc(d.rankName)} 需要 ${fmt(th(d.rank))} 分` : "";
    const next = d.nextRankName
      ? `${esc(d.nextRankName)} 需要 ${fmt(th(d.nextRank))} 分（綜合力約 ${fmt(d.nextNeedDisplayPower)}）`
      : "已是最高評級";
    return `<div class="small muted" title="這首歌的評級門檻（每首歌不同，同一首歌各難度相同），和依你的準度的預估分數比">${[now, next].filter(Boolean).join("；")}</div>`;
  }

  // A multiplayer deck ranked over random songs: no chart, the formation screen's power (no song bonus).
  function randomSide(d, out) {
    return `<div><b>隨機選歌</b>（${fmt(d.songCount)} 首平均）</div>
      <div class="small">綜合力 <b>${fmt(d.displayPower)}</b>（激奏編成畫面，不含歌曲加成）</div>
      <div class="small muted">平均預估${out.gekisou ? "激奏" : ""}分數約 ${fmt(d.estScore)}${skillParts(d)}</div>
      <div class="small muted">各首歌的評級、模擬分數在下方「歌曲比較」</div>`;
  }

  // What the skills add to the estimated score: live skills, snap skills (measured in the score objective, a rough
  // estimate of the live skill extension in points), and with Gekisou the members' Gekisou skills and the snaps'
  // Gekisou support skills, and what the snaps' Just windows add to the chart and the members' skills (justScore; their
  // share of the support skills is in those). `bare`: without the parentheses, after the no-skill score.
  function skillParts(d, bare) {
    const gk = d.gekisouScore || 0;
    const gkSnap = d.gekisouSupportScore || 0;
    const snap = d.snapScore || 0;
    const just = d.justScore || 0;
    const rank = d.comboRankScore || 0;
    const live = d.baseScore ? d.estScore - d.baseScore - gk - gkSnap - snap - just - rank : 0;
    const parts = [];
    if (live > 0) parts.push(`演出技能 +${fmt(live)}`);
    if (snap > 0) parts.push(`快照技能${d.snapRough ? "（粗估）" : ""} +${fmt(snap)}`);
    if (gk > 0) parts.push(`激奏技能 +${fmt(gk)}`);
    if (gkSnap > 0) parts.push(`快照激奏技能 +${fmt(gkSnap)}`);
    if (just > 0) parts.push(`JUST 判定範圍 UP +${fmt(just)}`);
    if (rank) parts.push(`COMBO 段名次（和平均名次比）${rank > 0 ? "+" : "−"}${fmt(Math.abs(rank))}`);
    if (bare) return [`無技能 ${fmt(d.baseScore)}`].concat(parts).join("，");
    return parts.length ? `（${parts.join("，")}）` : "";
  }

  // A public room's COMBO ranges rank by mission pt: the deck's pt per range and the bonus it expects from it.
  function comboRankLine(d) {
    if (!d.comboRank || !d.comboRank.length) return "";
    const parts = d.comboRank.map((r) => `第 ${r.range + 1} 段 ${fmt(r.pt)} pt（名次加成約 +${Math.round(r.percent)}%，隨機名次時平均 +${Math.round(r.meanPercent)}%）`).join("、");
    const span = d.comboRank.map((r) => `${fmt(r.lo)}～${fmt(r.hi)}`).join("、");
    return `<div class="small" title="COMBO 段的名次看任務 pt（激奏 COMBO 數 + 8），只有成員的 COMBO 激奏技能會提高。其他玩家的任務 pt 無法得知，這裡假設平均分布在「沒有 COMBO 激奏技能」到「全部卡片滿級的最強組合」之間（各段：${span}），激奏舞台只算該樂團的卡片。">COMBO 段的任務 pt：${parts}</div>`;
  }

  // Snaps' JUST 判定範圍 UP (Just windows): the Just rate the deck plays the JUST ranges at, from the player's.
  function justLine(d, out) {
    if (!d.justWindows || !out.gekisou || !(d.justRate > out.gekisou.justRate)) return "";
    const pc = (x) => `${Math.round(x * 100)}%`;
    return `<div class="small">快照的 JUST 判定範圍 UP：JUST 區間的 JUST 率 ${pc(out.gekisou.justRate)} → 約 ${pc(d.justRate)}${d.random ? "（有 JUST 區間的歌平均）" : ""}</div>`;
  }

  // With combo breaks or the others unknown the search ranks by the expected payoff: the chance of each rank it may reach.
  function rankDistLine(d, out) {
    if (d.random) {
      const parts = d.rankDist.map((x) => `${esc(x.rankName)} ${Math.round(x.p * 100)}%`).join("、");
      return `<div class="small">各首歌的房間評級：${parts}；點數、道具和 CP 是所有歌的平均</div>`;
    }
    if (!d.rankDist || d.rankDist.length < 2) return "";
    const parts = d.rankDist.map((x) => `${esc(x.rankName)} ${Math.round(x.p * 100)}%`).join("、");
    const why = out && out.input.multi && out.input.multi.auto ? "依對手強弱、激奏名次和你的準度" : "依你的準度（斷 combo 的位置不同）";
    return `<div class="small">${why}：${parts}，數字是期望值</div>`;
  }

  const resultUnit = (out) =>
    out.input.objective === "score" ? "每場" : out.mode === "challenge" ? `每次（${state.settings.cp} CP）` : `每場（${out.input.boosts} 個加成道具，倍率 ×${out.rate}）`;

  function renderResults(out) {
    const el = $("#results");
    if (!el) return;
    if (out.saved && !out.error) return renderSaved(out);
    if (out.error === "no-charts") {
      el.innerHTML = `<div class="panel warn">沒有符合條件的譜面（或譜面缺少計分資料）。請放寬等級或難度。</div>`;
      return;
    }
    if (out.error === "not-enough-characters") {
      el.innerHTML = `<div class="panel warn">持有的成員卡不足 5 位不同角色。</div>`;
      return;
    }
    const s = state.settings;
    const unit = resultUnit(out);
    const decks = new Map();
    const cards = out.results
      .map((d, i) => {
        decks.set("r" + i, d);
        return deckCard(d, `#${i + 1}`, "r" + i, unit, out);
      })
      .join("");
    const hasSongs = out.songs && out.songs.length > 0;
    const isTry = out.input.mode === "try";
    const autoSkip = !!(out.skip && out.skipAuto && out.recordDeck);
    const recordOut = autoSkip ? { ...out, skip: false, skipAuto: false, gekisou: null, input: { ...out.input, objective: "score", multi: null } } : null;
    const skipRankLabel = RANK_LABEL[out.skipRank] || out.skipRank;
    const autoSkipNote = autoSkip
      ? (() => {
        const rec = out.recordDeck;
        const chance = rec.rankChance * 100;
        const chanceText = chance < 0.1 ? "低於 0.1%" : chance > 99.9 && chance < 100 - 1e-9 ? "超過 99.9%" : `${fmt(Math.round(chance * 10) / 10)}%`;
        const rewards = (d) => `${fmt(d.points)} pt、${fmt(d.items)} 道具${d.cp ? `、${fmt(d.cp)} CP` : ""}`;
        const parts = [
          `依目前準度和難度設定，比較 ${fmt(out.recordSongCount)} 首歌的候選隊伍。推薦打 <b>${esc(musicTitle(rec.chart.musicId))}</b> ${DIFF_NAMES[rec.chart.difficulty]}，有機會開出 <b>${esc(rec.rankName)}</b> 紀錄（單場估計 ${chanceText}）。`,
        ];
        if (out.medianSkip) {
          parts.push(`這支開紀錄隊的單場中位評級是 <b>${esc(RANK_LABEL[rec.medianRank])}</b>。如果目前的最高紀錄停在這一級，最佳跳過收益為 ${rewards(out.medianSkip)}。`);
        }
        if (out.unplayedSkip) {
          parts.push(`如果仍有未遊玩的曲目，可以直接跳過領取 <b>C</b> 級報酬，最佳跳過收益為 ${rewards(out.unplayedSkip)}。可在上方改選 C 查看配隊。`);
        }
        if (rec.allPerfectRank > out.skipRank) {
          const apLabel = RANK_LABEL[rec.allPerfectRank];
          parts.push(`若打出全 Perfect 且技能順序有利，這隊還有機會達到 <b>${esc(apLabel)}</b>。可在上方改選該評級查看收益。`);
        }
        if (out.snapError || out.recordError || !rec.sim) {
          const detail = out.snapError || out.recordError;
          parts.push(`<span class="warn">快照技能或分數模擬資料不完整，部分評級與機率採用估算${detail ? `（${esc(detail)}）` : ""}。</span>`);
        }
        parts.push("這裡依預估的評級計算。已有更高紀錄時，可在上方直接選該曲的歷史最高評級。");
        if (out.input.mode === "challenge") parts.push("挑戰演出的最高評級每期重置。");
        if (out.input.mode === "try") parts.push("試煉樂曲的最高分紀錄與一般 Live 分開。試煉樂曲跳過的活動點數與道具按一般 Live 的公式結算。");
        parts.push(`跳過報酬只看該曲歷史最高評級與目前隊伍的活動加成，綜合力不影響跳過獎勵（僅在加成相同時用來排序）。搜尋了 ${fmt(out.stats ? out.stats.sets : 0)} 種成員組合，耗時 ${out.stats ? out.stats.ms : "?"} ms。`);
        return `<p class="note">${parts.join("<br>")}</p>`;
      })()
      : null;
    const note = autoSkip
      ? autoSkipNote
      : out.skip
        ? `<p class="note">跳過模式（Ver.1.2.0 起）：不需打歌，直接依該曲<b>已達成的歷史最高分數等級（${esc(skipRankLabel)}）</b>結算，並套用目前編隊的活動加成（綜合力不影響跳過獎勵，僅在加成相同時用來比較順位）。<br>注意事項：未遊玩過的樂曲直接跳過僅給予 C 等級報酬；挑戰演出的最高分數等級每期活動重置、不繼承；${out.input.mode === "try" ? "試煉樂曲有自己的最高分紀錄（和一般 Live 的同一首歌分開），跳過的活動 pt 和道具和一般 Live 一樣算；" : ""}跳過不會視為通關，也不會刷新最高分紀錄。建議先用高分隊手動打出高評級，再切換為此純加成隊使用跳過。<br>搜尋了 ${fmt(out.stats ? out.stats.sets : 0)} 種成員組合，耗時 ${out.stats ? out.stats.ms : "?"} ms。</p>`
        : out.input.objective === "score" ? scoreNote(out, hasSongs) : null;
    const gaps = note ? "" : gapNote(out);
    const recordSection = autoSkip
      ? `<h3 style="margin:14px 0 8px;font-size:14px">開紀錄隊（目標 ${esc(skipRankLabel)}）</h3>${deckCard(out.recordDeck, "開紀錄", "rec", "每場", recordOut)}<h3 style="margin:14px 0 8px;font-size:14px">跳過隊（該曲已有 ${esc(skipRankLabel)} 紀錄時）</h3>`
      : "";
    el.innerHTML = `<div class="panel">
        <h2>結果</h2>
        ${note || `<p class="note">預估分數＝全 Perfect 的計分資料加上演出技能和快照技能的期望加分（發動順序每場隨機），再依準度（Perfect 率 ${s.perfectRate}%、每場斷 combo ${s.comboBreaks} 次）打折。
        ${out.snapSkills
          ? `${isTry ? "試煉樂曲" : "挑戰 Live "}搜尋前先模擬快照技能的加分，再用整場模擬比較入圍的隊伍。`
          : `${out.input.mode === "challenge" || isTry ? `<span class="warn">這次沒能模擬快照技能${out.snapError ? `（${esc(out.snapError)}）` : ""}，改用粗估，評級可能差一級。</span>` : ""}
        這裡的快照技能是粗估：快照延長演出技能的秒數 ÷ 5 秒 × 那位成員的演出技能加分，和整場模擬比通常差約 ±15%，但某些譜面會高估到 1.4 倍（怪物 EXPERT，換成總分約 3%）；隨 Perfect 數疊加的分數 UP（如「鬼魅之瞳」）用譜面平均每秒音符數估算，每秒 5 個音符以上的譜面差約 ±20%（換成總分約 3% 以內）。`}
        有斷 combo 時，會依斷的位置估計分數的變動。
        ${out.rewardError ? `<span class="warn">活動收益模擬失敗（${esc(out.rewardError)}），本次使用搜尋估計。</span>` : out.replayedRewards ? "入圍隊伍會先按每個模擬結果的評級結算，再以平均點數、道具和 CP 重新排名。" : "「模擬分數」會另算發動順序和斷 combo 的位置對評級的影響。"}
        餘裕小於 3% 的隊伍，實際可能差一級。${
          out.input.multi
            ? `<br>多人（激奏）：活動點數、道具和 CP 看的是<b>房間評級</b>（結算畫面右上角的大徽章），不是自己分數的評級。房間評級＝全房總分對照該曲的多人門檻（依人數調整）；這裡用「自己的預估分數＋${othersText(out.input.multi)}」估算。其他玩家的分數通常佔大部分，所以加成高的隊伍比綜合力高的隊伍划算。${
                out.random
                  ? `公開房的歌是抽出來的（直接開始隨機，自己選歌也要和其他人選的歌一起抽），所以隊伍依<b>所有 ${fmt((out.stats && out.stats.songs) || 0)} 首歌的平均收益</b>排名，每首歌都打允許的難度裡收益最好的譜面；綜合力是激奏編成畫面顯示的（還沒選歌，不含歌曲加成）。第 1 名的隊伍在各首歌的評級在下方「歌曲比較」。抽完歌後約 10 秒內還能換成存好的編組，「激奏的歌」選「預存隊伍」可以依激奏區間的種類各算一隊；私人房可以指定歌曲，請改成「自己選」。`
                  : `這裡假設是<b>私人房，自己指定歌曲</b>，所以和單人一樣挑最划算的歌；公開房的歌是抽出來的，請把「激奏的歌」改成「預存隊伍」或「一隊打全部」。`
              }${
                out.gekisou
                  ? `<br>自己的分數用<b>開激奏</b>的分數：JUST 區間打出 JUST（JUST 率 ${Math.round(out.gekisou.justRate * 100)}%）、每段激奏結束時依名次加成（三段都假設${rankText(out.gekisou)}），再加上成員卡的激奏技能和快照的激奏技能。結算畫面大字的 SCORE 是不含激奏的分數（存成最高分），比這裡低很多。激奏技能在搜尋裡是估計值：各技能分開量再相加，未滿級的依模擬換算，JUST 區間「每個 JUST 累積加分」的快照依 JUST 率和上限換算；成員的 LUCK 量條技能讓 RUSH 變多、快照的 RUSH 加分跟著變多（用平均比例，單首歌可能差幾 %），COMBO 激奏數 UP 讓快照的 COMBO 累積加分疊得更快（逐首模擬量）。「模擬分數」逐格模擬，包含成員的激奏技能和快照的激奏技能。快照的「JUST 判定範圍 UP」讓 JUST 區間開始後幾秒（滿級是整段）的 JUST 判定範圍變寬：假設你按的時間誤差呈常態分佈，判定範圍合計 UP N% 時 JUST 率從 j 變成 erf((1+N%)·erfinv(j))（JUST 率低時約 1+N% 倍），搜尋和模擬都照這個 JUST 率算；這是對打法的假設，實際看你的時機分佈。`
                  : ""
              }`
            : ""
        }${
          out.cpPlan
            ? `<br>一般 Live 拿到的 CP 只看評級（不吃加成），排名時已換算成 pt 一起比較：用目前最佳的挑戰隊（${esc(out.cpPlan.rankName)}、點數加成 +${pct(out.cpPlan.pointBonus)}、${esc(musicTitle(out.cpPlan.chart.musicId))} ${DIFF_NAMES[out.cpPlan.chart.difficulty]}）清 CP，1 CP ≈ ${out.cpPlan.value.toFixed(1)} pt。挑戰隊請切到「挑戰 Live」模式查看。`
            : ""
        }${
          out.input.perMinute
            ? `<br>選歌依「每分鐘收益」：每支隊伍都改選每分鐘（歌曲長度＋每場額外 ${fmt(out.input.perMinute.overhead)} 秒）賺最多的歌和評級，所以可能故意選短歌、拿低一級的評級。LB 有限、會用完的話，請改回「每場收益最高」。`
            : ""
        }${gaps ? "<br>" + gaps + "<br>" : ""}${hasSongs ? "各首歌的比較在下方「歌曲比較」。" : ""}搜尋了 ${fmt(out.stats ? out.stats.sets : 0)} 種成員組合，耗時 ${out.stats ? out.stats.ms : "?"} ms。</p>`}
      </div>${recordSection}${cards || '<div class="panel">沒有結果。</div>'}${hasSongs ? `<div class="panel" id="songs"></div><div id="song-deck"></div>` : ""}`;
    if (autoSkip) fillSims(el, new Map([["rec", out.recordDeck]]), recordOut);
    else if (!out.skip) fillSims(el, decks, out);
    if (hasSongs) renderSongs(out);
  }

  // What this search leaves out, as warning lines, or "": owned cards' skills (Engine.skillGaps; every card released
  // so far is covered, this is for new ones) and challenge songs music-data has no charts for yet.
  const GAP_TEXT = {
    "leader:unknown": () => "隊長技能有新的效果或條件，綜合力沒算到",
    "live:unmeasured": () => "演出技能有 music-data 沒量過的效果，沒算",
    "gekisou:unmeasured": () => "激奏技能 music-data 還沒量，算 0",
    "snap:rough": (g) => `快照技能的加分效果（類型 ${g.effectType}）活動點數模式的粗估沒算（「最高分數」有模擬）`,
    "snap:never": () => "快照技能的發動條件模擬器不支援，算 0",
    "snap:unknown": (g) => `快照技能有新的效果類型 ${g.effectType}，沒算`,
    "gekisouSupport:unmeasured": () => "快照的激奏技能 music-data 還沒量，算 0",
    "gekisouSupport:unknown": () => "快照的 JUST 判定範圍 UP 是新的形式，沒算",
  };
  function gapNote(out) {
    const m = state.master;
    const score = out.input.objective === "score";
    const multi = !!out.input.multi;
    const data = { skillWeights: state.skillWeights, battle: state.battle };
    const items = [];
    const scan = (kind, ids) => {
      for (const id of ids) {
        const gaps = Engine.skillGaps(m, kind, Number(id), data).filter(
          (g) => !(score && g.why === "rough") && (multi || (g.part !== "gekisou" && g.part !== "gekisouSupport")),
        );
        if (!gaps.length) continue;
        const c = kind === "member" ? m.memberCards.get(Number(id)) : m.snaps.get(Number(id));
        const title = kind === "member" ? memberTitle(c) : snapTitle(c);
        const why = [...new Set(gaps.map((g) => GAP_TEXT[g.part + ":" + g.why](g)))].join("、");
        items.push(`${esc(cardName(c))}「${esc(title)}」：${esc(why)}`);
      }
    };
    scan("member", Object.keys(state.roster.members));
    scan("snap", Object.keys(state.roster.snaps));
    const notes = [];
    if (items.length) notes.push(`<span class="warn">有卡片的技能沒計入計算，用到這些卡的隊伍預估可能偏低：${items.join("；")}。</span>`);
    // A new event's new song can be a challenge or try song before music-data has its charts: the search skips it.
    const special = Engine.eventSpecialSongs(m, m.events.get(out.eventId), out.input.mode);
    const missing = special
      ? special.map((r) => r.musicId).filter((id) => {
        const mu = m.musics.get(id);
        return !mu || !["_easyID", "_normalID", "_hardID", "_expertID"].some((k) => state.perPower.has(mu[k]));
      })
      : [];
    if (missing.length) {
      const kind = out.input.mode === "try" ? "試煉曲" : "挑戰曲";
      notes.push(`<span class="warn">${kind}${missing.map((id) => `「${esc(musicTitle(id))}」`).join("、")}還沒有譜面資料（通常在 masterdata 更新後幾小時內補上），這次沒列入計算。補上後按「更新資料」重新計算。</span>`);
    }
    return notes.join("<br>");
  }

  // The explanation above the score objective's results.
  function scoreNote(out, hasSongs) {
    const s = state.settings;
    const challenge = out.input.mode === "challenge";
    const isTry = out.input.mode === "try";
    const multi = out.input.multi;
    const parts = [
      `只看分數：不計活動點數和道具，找預估分數最高的隊伍${out.input.musicIds ? "" : "和歌曲"}（限「可穩定打的最高等級」和勾選的難度內）。${
        challenge
          ? "挑戰 Live 的綜合力和分數含活動的「數值」加成（已用結算畫面驗證），歌曲屬性用挑戰曲指定的屬性。每首挑戰曲各有分數排行榜，記錄各難度中最高的一次。"
          : isTry
            ? "試煉樂曲的綜合力和分數含活動的「數值」加成，歌曲屬性以活動指定為準。合計各試煉樂曲的最高分可領取「綜合最高分數報酬」。"
            : "一般 Live 的分數不含活動加成。"
      }`,
      `預估分數＝全 Perfect 的無技能分數＋演出技能＋快照技能的期望加分，再依準度（Perfect 率 ${s.perfectRate}%、每場斷 combo ${s.comboBreaks} 次）打折。出場順序每場隨機，所以技能加分取 120 種順序的平均。`,
      out.snapSkills
        ? `快照技能（演出技能延長等）會影響分數好幾 %：搜尋前先用 ournotes-deck 的整場模擬量過每種「成員×快照」組合在這首歌的加分（同一資料版本只量一次），配快照時一起算。這套算法和 ournotes-deck 的精確搜尋比對過，最佳隊伍相同。`
        : `<span class="warn">這次沒能模擬快照技能${out.snapError ? `（${esc(out.snapError)}）` : ""}，排名沒算快照技能，可能不是最高分的隊伍。</span>`,
      `「模擬分數」逐格模擬整場，列出 120 種出場順序的平均和最高分（全 Perfect），以及依你的準度的平均。排行榜記錄的是你打過最高的一次，要靠全 Perfect 加上好的出場順序。`,
    ];
    if (multi) {
      parts.push(`多人（激奏）：用<b>開激奏</b>的分數（JUST 率 ${Math.round((out.gekisou ? out.gekisou.justRate : multi.justRate) * 100)}%、三段都${rankText(out.gekisou, multi)}），也就是房間合計用的分數。
        成員的激奏技能會觸發搭配快照的激奏技能，而且各成員之間會互相影響、不能逐對相加，所以先估計出 15 支候選隊伍，再逐一完整模擬、依模擬分數排名（候選外的隊伍沒有模擬，少數情況可能漏掉更好的）。
        快照的「JUST 判定範圍 UP」讓 JUST 區間開始後幾秒（滿級是整段）的 JUST 判定範圍變寬：假設你按的時間誤差呈常態分佈，判定範圍合計 UP N% 時 JUST 率從 j 變成 erf((1+N%)·erfinv(j))（JUST 率低時約 1+N% 倍），搜尋和模擬都照這個 JUST 率算；這是對打法的假設，實際看你的時機分佈。
        結算畫面大字的 SCORE（存成最高分）不含激奏，和單人一樣，請用「單人」計算。`);
    }
    if (out.measuredSongs && out.songs.some((d) => d.approx)) {
      parts.push(`從全部歌曲找：先不含快照技能估每首歌，只精算最好的 ${out.measuredSongs.length} 首；「歌曲比較」裡標「粗估」的歌沒算快照技能（約少 5%），想精算請在上方「歌曲」選那首歌。`);
    }
    const gaps = gapNote(out);
    if (gaps) parts.push(gaps);
    if (hasSongs) parts.push(challenge ? "各首挑戰曲的最佳隊伍在下方「歌曲比較」。" : isTry ? "各首試煉曲的最佳隊伍在下方「歌曲比較」。" : "各首歌的最高分在下方「歌曲比較」。");
    parts.push(`搜尋了 ${fmt(out.stats ? out.stats.sets : 0)} 種成員組合，耗時 ${out.stats ? out.stats.ms : "?"} ms。`);
    return `<p class="note">${parts.join("<br>")}</p>`;
  }

  // Own score each rank needs: solo thresholds, or what the room's other players leave (as the search), per level of
  // the others' total: [[thresholds, weight]].
  function ownThresholdLevels(d, out) {
    const multi = out.input.multi;
    if (!multi) return [[d.chart.thresholds, 1]];
    return Engine.opponentLevels(multi).map(([others, w]) => [
      d.chart.battle.map(([r, base]) => [Math.max(r, 2), Math.max(0, Engine.battleRequiredScore(base, multi.players) - others)]),
      w,
    ]);
  }

  // The simulated scores with the play accuracy, and the chance of each rank over performance orders and breaks.
  function simLine(d, out, sim) {
    if (!sim) return '<span class="muted">這首歌沒有模擬資料。</span>';
    const acc = out.input.accuracy || { perfectRate: 1, breaks: 0 };
    const shares = Engine.playShares(state.master, d.chart.scoreId, acc);
    const meanShare = shares.reduce((a, [x, w]) => a + x * w, 0);
    const lo = Math.min(...shares.map(([x]) => x));
    const hi = Math.max(...shares.map(([x]) => x));
    const sc = sim.scores;
    // P(order score x share >= req): per order, the weight of the shares of at least req / score.
    const sorted = shares.slice().sort((a, b) => a[0] - b[0]);
    const tail = new Float64Array(sorted.length + 1);
    for (let i = sorted.length - 1; i >= 0; i--) tail[i] = tail[i + 1] + sorted[i][1];
    const atLeast = (x) => {
      let a = 0;
      let b = sorted.length;
      while (a < b) {
        const mid = (a + b) >> 1;
        if (sorted[mid][0] < x) a = mid + 1;
        else b = mid;
      }
      return tail[a];
    };
    const byRank = new Map();
    for (const [th, w] of ownThresholdLevels(d, out)) {
      const need = new Map();
      for (const [r, req] of th) if (!need.has(r) || req < need.get(r)) need.set(r, req);
      for (const [r, req] of need) byRank.set(r, (byRank.get(r) || 0) + w * Math.min(1, sc.reduce((a, x) => a + atLeast(req / x), 0) / sc.length));
    }
    const chance = [...byRank]
      .map(([r, p]) => [r, p > 0.9995 ? 1 : p < 0.0005 ? 0 : p])
      .sort((a, b) => b[0] - a[0]);
    const name = (r) => Engine.RANK_NAMES[r] || String(r);
    const top = chance.find(([, p]) => p > 0);
    const sure = chance.find(([, p]) => p === 1);
    const likely = chance.find(([, p]) => p >= 0.5);
    let text = "";
    if (top && sure && top[0] === sure[0]) text = `一定是 <b>${name(sure[0])}</b>`;
    else if (top) text = `<b>${name(top[0])}</b> 機率 ${Math.round(top[1] * 100)}%` + (sure ? `，否則 ${name(sure[0])}` : "");
    const differs = likely && likely[0] !== d.rank;
    const what = sim.gekisou && out.gekisou
      ? `開激奏模擬分數（每段${rankText(out.gekisou)}、JUST 率 ${Math.round(out.gekisou.justRate * 100)}%，含快照與激奏技能）`
      : "模擬分數（含快照技能）";
    return `${what}全 Perfect 平均 ${fmt(Math.round(sim.mean))}；依你的準度平均 <b>${fmt(Math.round(sim.mean * meanShare))}</b>，` +
      `範圍 ${fmt(Math.round(sc[0] * lo))}–${fmt(Math.round(sc[sc.length - 1] * hi))}：${text}` +
      (differs ? `<span class="${likely[0] > d.rank ? "good" : "warn"}">（與上方預估的 ${esc(d.rankName)} 不同）</span>` : "");
  }

  // Score objective: the simulated score over the 120 performance orders, all Perfect and with the play accuracy.
  function scoreSimLine(d, out, sim) {
    if (!sim) return '<span class="muted">這首歌沒有模擬資料。</span>';
    const share = Engine.accuracyFactor(state.master, d.chart.scoreId, out.input.accuracy || null);
    const sc = sim.scores;
    const what = sim.gekisou && out.gekisou ? "開激奏模擬（含快照與激奏技能）" : "模擬（含快照技能）";
    return `${what}：全 Perfect 平均 <b>${fmt(Math.round(sim.mean))}</b>，最好的出場順序 ${fmt(Math.round(sc[sc.length - 1]))}，` +
      `一成的順序 ≥ ${fmt(Math.round(sc[Math.floor(sc.length * 0.9)]))}；依你的準度平均 ${fmt(Math.round(sim.mean * share))}`;
  }

  // Fills the simulation line of each rendered deck card once the worker answers.
  async function fillSims(el, decks, out) {
    if (!state.worker || !state.replay) return;
    const entries = [...decks].filter(([, d]) => d.chart).map(([key, d]) => ({ d, box: el.querySelector(`.sim[data-sim="${key}"]`) }));
    try {
      // A multiplayer score search comes with its decks simulated.
      const sims = entries.every((e) => e.d.sim) ? entries.map((e) => e.d.sim) : await simulateDecks(entries.map((e) => e.d), out.gekisou, out.input.arena);
      entries.forEach((e, i) => {
        e.d.sim = sims[i];
        const line = out.input.objective === "score" ? scoreSimLine : simLine;
        if (e.box && e.box.isConnected) e.box.innerHTML = line(e.d, out, sims[i]);
      });
    } catch (err) {
      console.warn(err);
      for (const e of entries) if (e.box && e.box.isConnected) e.box.innerHTML = `<span class="muted">無法模擬：${esc(err.message)}</span>`;
    }
  }

  // --- song comparison ---

  const songView = { showAll: false, selected: null };
  const savedView = { q: "", sort: "type", selected: null };

  // --- saved decks (public rooms) ---

  // Gekisou range types (Engine.gekisouSongType) and missions.
  const GEKISOU_TYPES = { 1: { name: "全 COMBO", badge: "C" }, 2: { name: "全 LUCK", badge: "L" }, 3: { name: "全 JUST", badge: "J" }, 0: { name: "混合", badge: "混" } };
  const MISSION_SHORT = { 1: "COMBO", 2: "LUCK", 3: "JUST" };
  // A chart's three missions: the song's own, or 激奏舞台's of the day.
  const missionsOf = (d, out) => {
    if (out && out.input.arena) return out.input.arena.missions.map((x) => MISSION_SHORT[x] || "?").join("・");
    const b = d && d.chart && state.battle && state.battle.byScore.get(d.chart.scoreId);
    return b && b.missions ? b.missions.map((x) => MISSION_SHORT[x] || "?").join("・") : "—";
  };

  // A simulated payoff (the worker's simPay) as the number compared: the score (with the play accuracy), or points
  // (CP converted at the challenge deck's rate) or items.
  function savedValue(v, out) {
    if (!v) return null;
    if (out.input.objective === "score") return v.value;
    if (out.input.objective === "items") return v.items;
    return v.points + (v.cp || 0) * (out.input.cpValue || 0);
  }
  const savedUnit = (out) => (out.input.objective === "score" ? "" : out.input.objective === "items" ? " 道具" : " pt");
  // The compared number's name in a header: points include the CP at the challenge deck's rate.
  const savedWhat = (out) =>
    out.input.objective === "score" ? "" : out.input.objective === "items" ? "道具" : out.input.cpValue ? "pt，含 CP 換算" : "pt";
  const gapPct = (a, b) => (a > 0 ? `${b >= a ? "+" : ""}${((b / a - 1) * 100).toFixed(1)}%` : "—");

  function renderSaved(out) {
    const el = $("#results");
    const s = state.settings;
    const score = out.input.objective === "score";
    const u = savedUnit(out);
    const groups = out.groups || [];
    const songs = out.songs || [];
    const mean = (f) => {
      const xs = songs.map(f).filter((x) => x !== null && x !== undefined);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
    };
    const vSaved = mean((x) => savedValue(x.saved.simPay, out));
    const vBest = mean((x) => savedValue(x.best ? x.best.simPay : x.saved.simPay, out));
    const vAll = mean((x) => savedValue(x.all, out));
    const big = songs.filter((x) => x.best && savedValue(x.best.simPay, out) > 1.03 * savedValue(x.saved.simPay, out)).length;
    const gk = out.gekisou;
    const arena = out.input.arena;
    if (arena) return renderArena(out, { vSaved, vBest, big, gk });
    const notes = [
      `公開房的歌是抽出來的，但抽完歌後大約有 10 秒可以換隊：來得及換成存好的編組，來不及重排卡片。遊戲可以存 50 組編組，同一張卡可以放在好幾組，所以這裡依<b>激奏三段的種類</b>把歌分成 ${groups.length} 組（全 COMBO、全 LUCK、全 JUST、混合），每組各找一隊。抽到歌時看三段激奏的種類，換成那組的隊伍。`,
      `每組先用搜尋找出該組歌曲平均最好的幾隊（估計值在第 1 名 5% 以內，最多 8 隊），再逐首用 ournotes-deck 的整場模擬比較，取平均最高的：每首歌模擬 ${out.runs ? out.runs.rank : 5} 局，每局換出場順序（5 局剛好每人每個位置各一次）；有 LUCK 區間的歌每局換抽選的種子，所有隊伍用同一批種子，所以兩隊的差距只差約 0.3%（單一隊伍每局差約 10%）。顯示的分數在 LUCK 歌用 ${out.runs ? out.runs.show : 10} 局（單首約 ±3%）。`,
      `每隊也會模擬估計分數接近的可玩難度，再依目前目標選分數或收益較好的。「該歌最佳隊」會比較最多 8 支估計接近的候選，並納入該歌的預存隊與一隊打全部；表示這批候選中最好，候選以外仍可能有更好的隊伍。`,
      `激奏${score ? "分數" : ""}的條件：每段${rankText(gk, out.input.multi)}、JUST 率 ${Math.round((gk ? gk.justRate : s.multiJustRate / 100) * 100)}%${score ? `，依你的準度（Perfect 率 ${s.perfectRate}%、斷 combo ${s.comboBreaks} 次）打折` : `；收益看房間評級（自己的模擬分數＋${othersText(out.input.multi)}），依你的準度算各評級的機率`}。${out.input.multi.auto ? `對手不確定：選的是在各種對手和名次下平均最好的隊伍，不會因為猜錯一個數字而偏掉。` : ""}`,
      ...(score && out.input.multi.auto ? [COMBO_RANK_NOTE] : []),
      `搜尋的估計已包含兩種成員激奏技能和快照激奏技能的交互作用：成員的 LUCK 量條技能讓 RUSH 變多，快照的 LUCKY RUSH 分數 UP 跟著多（全 LUCK 歌約 +17%、混合歌約 +32%）；成員的 COMBO 激奏數 UP 讓快照的激奏 COMBO 分數 UP 更快疊滿（依譜面逐首模擬量，可達 +30%～+190%）。`,
    ];
    if (score && !out.snapSkills) notes.push(`<span class="warn">這次沒能模擬快照技能${out.snapError ? `（${esc(out.snapError)}）` : ""}，搜尋的估計沒算快照技能。</span>`);
    if (!out.simulated) notes.push(`<span class="warn">沒有模擬資料，以下是搜尋的估計值，沒有用模擬比較候選。</span>`);
    const gaps = gapNote(out);
    if (gaps) notes.push(gaps);
    const summary = songs.length
      ? `<p><b>全部 ${songs.length} 首歌的平均${out.simulated ? "（模擬" : "（估計"}${savedWhat(out) ? "，" + savedWhat(out) : ""}）</b>：一隊打全部 ${fmt(Math.round(vAll))}${u}
        → <b>${groups.length} 組預存 ${fmt(Math.round(vSaved))}${u}（${gapPct(vAll, vSaved)}）</b>
        → 每首都換成該歌的最佳隊 ${fmt(Math.round(vBest))}${u}（${gapPct(vAll, vBest)}）。
        ${big ? `有 ${big} 首歌換成該歌的最佳隊能多 3% 以上（下表標橘色），常抽到的話可以多存一隊。` : "每首歌用預存隊和用該歌最佳隊都差不到 3%，4 隊就夠了。"}</p>${
          !score && out.input.multi.auto
            ? `<p class="small">${othersLine(out, payoffByOthers(out, songs.filter((x) => x.saved.simPay).map((x) => ({
              chart: x.saved.chart, score: x.saved.simPay.score, samples: x.saved.simPay.samples, pb: x.saved.pointBonus, ib: x.saved.itemBonus,
            }))))}（預存隊，每場平均）。</p>`
            : ""
        }`
      : "";
    el.innerHTML = `<div class="panel">
        <h2>預存隊伍（公開房）</h2>
        <p class="note">${notes.join("<br>")}</p>
        ${summary}
        <p class="note muted">耗時 ${out.stats ? Math.round(out.stats.ms / 1000) : "?"} 秒（模擬 ${fmt((out.stats && out.stats.runs) || 0)} 局）。量過的資料會保留到重新整理頁面，改設定再算會快很多。</p>
      </div>
      ${groups.map((g) => savedCard(g, out)).join("")}
      <div class="panel" id="saved-songs"></div><div id="saved-deck"></div>`;
    renderSavedSongs(out);
  }

  // 激奏舞台's results (a saved-deck calculation with one group, all the league's songs): the deck for every song, then
  // each song's own best deck in the song table.
  function renderArena(out, { vSaved, vBest, big, gk }) {
    const el = $("#results");
    const s = state.settings;
    const a = out.input.arena;
    const m = state.master;
    const songs = out.songs || [];
    const band = bandName(a.bandId);
    const lp = Engine.arenaPlacePoints(m, s.arenaTier, out.input.multi.players);
    const notes = [
      `${esc(band)} 聯賽、${esc(arenaMissionText(a.missions))}、歌曲屬性 ${esc(arenaTypeText(a.musicType))}。先依今日規則量測這個聯賽 ${songs.length} 首歌的所有允許難度，再用模擬為每支候選隊比較各首歌的譜面。初步量測 LUCK 使用 16 個種子。`,
      `歌是從房間裡每個人選的歌一起抽，事先不知道是哪首，所以主要的隊伍依<b>全部歌的平均激奏分數</b>排名；下表也列出每首歌自己的最佳隊，抽到歌後如果來得及換隊，或自己選歌時可以參考。`,
      `激奏分數的條件：每段的名次在 ${out.input.multi.players} 人房的各名次平均、JUST 率 ${Math.round((gk ? gk.justRate : s.multiJustRate / 100) * 100)}%，依你的準度（Perfect 率 ${s.perfectRate}%、斷 combo ${s.comboBreaks} 次）打折。名次看分數高低，分數越高名次越前（${esc(arenaTierNames()[s.arenaTier] || "")} ${out.input.multi.players} 人房：${lp.map((p, i) => `第 ${i + 1} 名 ${p > 0 ? "+" : ""}${p} LP`).join("、")}）。`,
      `激奏舞台也會依房間評級發活動 pt、道具和 CP（可以用加成道具），算法和一般多人 Live 一樣。隊伍只依分數排名，下面另外列出用 ${out.input.boosts || 0} 個加成道具時平均拿到多少（房間評級照其他人分數不確定估計，只供參考）。`,
    ];
    notes.push(COMBO_RANK_NOTE);
    if (!out.snapSkills) notes.push(`<span class="warn">這次沒能模擬快照技能${out.snapError ? `（${esc(out.snapError)}）` : ""}，搜尋的估計沒算快照技能。</span>`);
    if (!out.simulated) notes.push(`<span class="warn">沒有模擬資料，以下是搜尋的估計值，沒有用模擬比較候選。</span>`);
    const gaps = gapNote(out);
    if (gaps) notes.push(gaps);
    const summary = songs.length
      ? `<p><b>全部 ${songs.length} 首歌的平均${out.simulated ? "（模擬）" : "（估計）"}</b>：一隊打全部 <b>${fmt(Math.round(vSaved))}</b>
        → 每首都換成該歌的最佳隊 ${fmt(Math.round(vBest))}（${gapPct(vSaved, vBest)}）。${big ? `有 ${big} 首歌換成該歌的最佳隊能多 3% 以上（下表標橘色）。` : ""}</p>`
      : "";
    el.innerHTML = `<div class="panel">
        <h2>激奏舞台：${esc(band)}</h2>
        <p class="note">${notes.join("<br>")}</p>
        ${summary}
        <p class="note muted">耗時 ${out.stats ? Math.round(out.stats.ms / 1000) : "?"} 秒（模擬 ${fmt((out.stats && out.stats.runs) || 0)} 局）。量過的譜面會保留到重新整理頁面，同一天的規則再算會快很多。</p>
      </div>
      ${(out.groups || []).map((g) => savedCard(g, out)).join("")}
      <div class="panel" id="saved-songs"></div><div id="saved-deck"></div>`;
    renderSavedSongs(out);
  }

  // The deck saved for one Gekisou range type.
  function savedCard(g, out) {
    const t = GEKISOU_TYPES[g.type] || { name: String(g.type), badge: "?" };
    const titles = g.musicIds.map(musicTitle).sort((a, b) => a.localeCompare(b));
    if (!g.deck) return `<div class="panel warn">「${esc(t.name)}」的歌（${g.musicIds.length} 首）：找不到隊伍。</div>`;
    const d = g.deck;
    const v = d.simPay || {};
    const score = out.input.objective === "score";
    const what = out.simulated ? "模擬" : "估計";
    const value = score
      ? `平均${what}激奏分數 <span class="points">${fmt(Math.round(v.value))}</span>`
      : `<span class="points">${fmt(Math.round(v.points))} pt</span>${v.cp ? ` · <span class="cp">${fmt(Math.round(v.cp * 10) / 10)} CP</span>` : ""} · <span class="items">${fmt(Math.round(v.items))} 道具</span>`;
    const est = score ? `搜尋估計 ${fmt(Math.round(d.estScore))}` : `搜尋估計 ${fmt(d.points)} pt · ${fmt(d.items)} 道具`;
    return `<div class="result">
      <div class="result-head">
        <div class="rank-badge" title="${esc(t.name)}">${esc(t.badge)}</div>
        <div><div class="big">${out.input.arena ? `抽到哪首都用這隊（${g.musicIds.length} 首）` : `「${esc(t.name)}」的歌（${g.musicIds.length} 首）用這隊`}</div>
          <div class="small">${value}${score ? "（依你的準度）" : "（每場平均，" + what + "）"}；${est}</div>
          ${!score && out.input.objective !== "items" && v.cp && out.input.cpValue ? `<div class="small">CP 換算後合計約 <b class="points">${fmt(Math.round(v.points + v.cp * out.input.cpValue))} pt</b></div>` : ""}
          ${out.input.arena ? arenaEventLine(d.eventPay) : ""}
          <div class="muted small">綜合力 ${fmt(d.displayPower)}（${out.input.arena ? "不含歌曲加成，抽到歌後的編成畫面會加上" : "激奏編成畫面，不含歌曲加成"}）${score ? "" : ` · 點數加成 +${pct(d.pointBonus)} · 道具加成 +${pct(d.itemBonus)}`} · 比較了 ${g.pool.length} 支候選</div></div>
      </div>
      <div class="slots">${slotsHtml(d, score)}</div>
      <details class="small"><summary>這組的歌</summary><p>${titles.map(esc).join("、")}</p></details>
    </div>`;
  }

  // 激奏舞台: what the deck earns in the event per live (worker arenaEventPay), shown under its score.
  function arenaEventLine(e) {
    if (!e) return `<div class="small muted">現在不在活動期間，激奏舞台不會拿到活動 pt。</div>`;
    const rank = e.rankDist.filter(([, p]) => p >= 0.005).map(([rk, p]) => `${RANK_LABEL[rk] || rk}${p < 0.995 ? ` ${Math.round(p * 100)}%` : ""}`).join("、");
    return `<div class="small">活動（加成道具 ${e.boosts} 個）：每場平均 <span class="points">${fmt(Math.round(e.points))} pt</span>${e.cp > 0 ? ` · <span class="cp">${fmt(Math.round(e.cp * 10) / 10)} CP</span>` : ""} · <span class="items">${fmt(Math.round(e.items))} 道具</span>
      <span class="muted">（點數加成 +${pct(e.pointBonus)} · 道具加成 +${pct(e.itemBonus)}；房間評級 ${esc(rank)}）</span></div>`;
  }

  // Song lookup: the saved deck a drawn song takes, and what the song's own best deck would add.
  function renderSavedSongs(out) {
    const el = $("#saved-songs");
    if (!el) return;
    const order = [1, 2, 3, 0];
    const q = savedView.q.trim().toLowerCase();
    const rows = (out.songs || [])
      .map((x) => {
        const sv = savedValue(x.saved.simPay, out);
        const bv = x.best ? savedValue(x.best.simPay, out) : sv;
        return { x, title: musicTitle(x.musicId), sv, bv, gap: sv > 0 ? bv / sv - 1 : 0 };
      })
      .filter((r) => !q || r.title.toLowerCase().includes(q));
    if (savedView.sort === "gap") rows.sort((a, b) => b.gap - a.gap);
    else rows.sort((a, b) => order.indexOf(a.x.type) - order.indexOf(b.x.type) || a.title.localeCompare(b.title));
    const body = rows
      .map((r) => {
        const d = r.x.saved;
        const t = GEKISOU_TYPES[r.x.type] || { name: "?" };
        const rank = !(out.input.objective === "score") && d.simPay && d.simPay.rankDist
          ? d.simPay.rankDist.filter(([, p]) => p >= 0.005).map(([rk, p]) => `${RANK_LABEL[rk] || rk}${p < 0.995 ? ` ${Math.round(p * 100)}%` : ""}`).join("、")
          : "";
        return `<tr class="song-row ${r.x.musicId === savedView.selected ? "sel" : ""}" data-id="${r.x.musicId}">
          <td><b>${esc(r.title)}</b> <span class="muted small">${DIFF_NAMES[d.chart.difficulty]} Lv${d.chart.level}</span></td>
          <td class="small">${esc(missionsOf(d, out))}</td>
          <td>${esc(t.name)}</td>
          <td class="num"><b>${fmt(Math.round(r.sv))}</b>${rank ? `<br><span class="muted small">${esc(rank)}</span>` : ""}</td>
          <td class="num">${fmt(Math.round(r.bv))}</td>
          <td class="num ${r.gap > 0.03 ? "warn" : r.gap <= 0.001 ? "muted" : ""}">${r.gap > 0.001 ? "+" + (r.gap * 100).toFixed(1) + "%" : "已是最佳"}</td>
        </tr>`;
      })
      .join("");
    const intro = out.input.arena
      ? `<h2>各首歌的分數</h2>
      <p class="note">共用的隊打每首歌，和該首歌自己的最佳隊（${out.simulated ? "模擬" : "估計"}的激奏分數，依你的準度）。點一列可看兩支隊伍打這首歌的細節。</p>`
      : `<h2>抽到的歌 → 用哪一隊</h2>
      <p class="note">每首歌用哪一組的預存隊，以及${out.simulated ? "模擬" : "估計"}的${out.input.objective === "score" ? "激奏分數（依你的準度）" : "每場收益"}。「該歌最佳隊」是候選隊伍與難度比較後最好的結果（包含預存隊）；差距大的歌可以多存一隊。點一列可看兩支隊伍打這首歌的細節。</p>`;
    el.innerHTML = `${intro}
      <div class="row" style="margin-bottom:8px">
        <label class="field"><span>搜尋歌名</span><input type="text" id="savedQ" value="${esc(savedView.q)}" placeholder="歌名" style="width:180px"></label>
        <div class="field"><span>排序</span><div class="chips">
          <label><input type="radio" name="savedSort" value="type" ${savedView.sort !== "gap" ? "checked" : ""}>依組別</label>
          <label><input type="radio" name="savedSort" value="gap" ${savedView.sort === "gap" ? "checked" : ""}>依差距</label>
        </div></div>
      </div>
      <div class="table-scroll"><table class="rules songs">
        <thead><tr><th>歌曲</th><th>激奏三段</th><th>用哪一隊</th><th class="num">${out.input.arena ? "共用的隊" : "預存隊"}${savedWhat(out) ? `（${savedWhat(out)}）` : ""}</th><th class="num">該歌最佳隊</th><th class="num">差距</th></tr></thead>
        <tbody>${body}</tbody></table></div>`;
    const qEl = $("#savedQ");
    qEl.oninput = (e) => {
      savedView.q = e.target.value;
      renderSavedSongs(out);
      const again = $("#savedQ");
      again.focus();
      again.setSelectionRange(again.value.length, again.value.length);
    };
    el.querySelectorAll("input[name=savedSort]").forEach((r) => (r.onchange = () => ((savedView.sort = r.value), renderSavedSongs(out))));
    el.querySelectorAll(".song-row").forEach((tr) => (tr.onclick = () => {
      const id = Number(tr.dataset.id);
      savedView.selected = savedView.selected === id ? null : id;
      renderSavedSongs(out);
    }));
    renderSavedDeck(out);
  }

  function renderSavedDeck(out) {
    const el = $("#saved-deck");
    if (!el) return;
    const x = (out.songs || []).find((r) => r.musicId === savedView.selected);
    if (!x) {
      el.innerHTML = "";
      return;
    }
    const title = musicTitle(x.musicId);
    const t = GEKISOU_TYPES[x.type] || { name: "?" };
    const decks = new Map([["sv", x.saved]]);
    let html = deckCard(x.saved, out.input.arena ? `全部歌共用的隊打 ${title}` : `「${t.name}」組的預存隊打 ${title}`, "sv", resultUnit(out), out);
    if (x.best) {
      decks.set("sb", x.best);
      html += deckCard(x.best, `${title} 的最佳隊`, "sb", resultUnit(out), out);
    }
    el.innerHTML = html;
    fillSims(el, decks, out);
  }
  const mmss = (sec) => {
    const t = Math.round(sec);
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
  };
  const SONG_LIMIT = 15;

  function renderSongs(out) {
    if (out.input.objective === "score") return renderScoreSongs(out);
    const el = $("#songs");
    const s = state.settings;
    const items = out.input.objective === "items";
    const value = (d) => (items ? (d.expectedItems ?? d.items) : (d.expectedPoints ?? d.points) + (d.cpPoints || 0));
    const perMin = (d) => (d.chart.lengthSec ? (value(d) * 60) / (d.chart.lengthSec + s.songOverhead) : null);
    const rows = out.songs.map((d, k) => ({ d, k, v: value(d), pm: perMin(d) }));
    const byLive = rows.slice().sort((a, b) => b.v - a.v || (b.pm || 0) - (a.pm || 0));
    const byMin = rows.slice().sort((a, b) => (b.pm || 0) - (a.pm || 0) || b.v - a.v);
    const list = s.songSort === "minute" ? byMin : byLive;
    const bestLive = byLive[0].v;
    const bestMin = byMin[0].pm;
    const shown = songView.showAll ? list : list.slice(0, SONG_LIMIT);
    if (songView.selected !== null && !shown.some((r) => r.k === songView.selected)) {
      const sel = list.find((r) => r.k === songView.selected);
      if (sel) shown.push(sel);
    }
    const u = items ? "道具" : "pt";
    const body = shown
      .map((r) => {
        const d = r.d;
        const margin = d.needDisplayPower > 0 ? d.displayPower / d.needDisplayPower - 1 : null;
        const len = d.chart.lengthSec;
        const parts = !items && d.cp ? `<br><span class="muted small">${fmt(d.points)} pt + ${fmt(d.cp)} CP</span>` : "";
        const tags = out.random ? "" :
          (r.v === bestLive ? '<span class="song-best">每場最佳</span>' : "") +
          (r.pm !== null && r.pm === bestMin ? '<span class="song-best">每分鐘最佳</span>' : "");
        return `<tr class="song-row ${r.k === songView.selected ? "sel" : ""}" data-k="${r.k}">
          <td class="num">${list.indexOf(r) + 1}</td>
          <td><b>${esc(musicTitle(d.chart.musicId))}</b> <span class="muted small">${DIFF_NAMES[d.chart.difficulty]} Lv${d.chart.level}</span>${tags}</td>
          <td>${esc(d.rankName)}${d.rankChance !== null && d.rankChance !== undefined && d.rankChance < 0.995 ? ` <span class="muted small">${Math.round(d.rankChance * 100)}%</span>` : ""}</td>
          <td class="num"><b>${fmt(Math.round(r.v))}</b>${parts}</td>
          <td class="num">${len ? mmss(len) : "—"}</td>
          <td class="num">${r.pm !== null ? fmt(Math.round(r.pm)) : "—"}</td>
          <td class="num">${margin === null ? "—" : `<span class="${margin < 0.03 ? "warn" : ""}">${(margin * 100).toFixed(1)}%</span>`}</td>
          <td class="num muted">${d.nextRankName ? `${esc(d.nextRankName)}：${fmt(d.nextNeedDisplayPower)}` : "—"}</td>
        </tr>`;
      })
      .join("");
    el.innerHTML = `<h2>歌曲比較</h2>
      <p class="note">${
        out.random
          ? `推薦第 1 名的隊伍打每一首歌的房間評級和收益（${esc(resultUnit(out))}）。同一支隊伍，歌曲的屬性和標籤加成不同，綜合力也不同。激奏的歌是抽出來的，選不了歌；這張表只是讓你知道抽到哪些歌拿得到哪個評級。點一列可看這支隊伍打那首歌的模擬分數。`
          : `每首歌各自配出最佳隊伍後的收益（${esc(resultUnit(out))}）。活動點數只看評級和加成、不看分數多寡，所以「每場」最高的通常是評級門檻相對低、最容易衝上高一級的歌。
      LB 會用完的話看「每場」；時間有限、LB 用不完的話看「每分鐘」＝每場 ÷（歌曲長度＋每場額外時間）。點一列可看那首歌的隊伍。`
      }</p>
      <div class="row" style="margin-bottom:8px">
        <div class="field"><span>排序</span><div class="chips">
          <label><input type="radio" name="songSort" value="live" ${s.songSort !== "minute" ? "checked" : ""}>每場</label>
          <label><input type="radio" name="songSort" value="minute" ${s.songSort === "minute" ? "checked" : ""}>每分鐘</label>
        </div></div>
        <label class="field"><span>每場額外時間（載入＋結算，秒）</span>
          <input type="number" id="songOverhead" min="0" max="300" value="${s.songOverhead}" style="width:80px">${out.input.perMinute ? '<span class="muted small">（上方推薦隊伍要重新計算才會套用）</span>' : ""}</label>
      </div>
      <div class="table-scroll"><table class="rules songs">
        <thead><tr><th>#</th><th>歌曲</th><th>評級</th><th class="num">每場（${u}）</th><th class="num">長度</th><th class="num">每分鐘（${u}）</th><th class="num">餘裕</th><th class="num">下一級需要</th></tr></thead>
        <tbody>${body}</tbody></table></div>
      ${list.length > SONG_LIMIT ? `<p><button class="ghost small" id="songMore">${songView.showAll ? `只顯示前 ${SONG_LIMIT} 首` : `顯示全部 ${list.length} 首`}</button></p>` : ""}`;
    el.querySelectorAll("input[name=songSort]").forEach((r) => (r.onchange = () => {
      s.songSort = r.value;
      saveSettings();
      renderSongs(out);
    }));
    $("#songOverhead").onchange = (e) => {
      s.songOverhead = clamp(Number(e.target.value), 0, 300);
      saveSettings();
      renderSongs(out);
    };
    const more = $("#songMore");
    if (more) more.onclick = () => ((songView.showAll = !songView.showAll), renderSongs(out));
    el.querySelectorAll(".song-row").forEach((tr) => (tr.onclick = () => {
      const k = Number(tr.dataset.k);
      songView.selected = songView.selected === k ? null : k;
      renderSongs(out);
    }));
    renderSongDeck(out);
  }

  // Score objective: each song's highest expected score.
  function renderScoreSongs(out) {
    const el = $("#songs");
    const multi = out.input.multi;
    const list = out.songs.map((d, k) => ({ d, k })).sort((a, b) => b.d.score - a.d.score);
    const shown = songView.showAll ? list : list.slice(0, SONG_LIMIT);
    if (songView.selected !== null && !shown.some((r) => r.k === songView.selected)) {
      const sel = list.find((r) => r.k === songView.selected);
      if (sel) shown.push(sel);
    }
    const body = shown
      .map((r) => {
        const d = r.d;
        return `<tr class="song-row ${r.k === songView.selected ? "sel" : ""}" data-k="${r.k}">
          <td class="num">${list.indexOf(r) + 1}</td>
          <td><b>${esc(musicTitle(d.chart.musicId))}</b> <span class="muted small">${DIFF_NAMES[d.chart.difficulty]} Lv${d.chart.level}</span>${
            d.approx ? '<span class="song-best muted" title="沒算快照技能，實際約高 5%">粗估</span>' : ""
          }</td>
          <td class="num"><b>${fmt(d.estScore)}</b></td>
          ${multi ? "" : `<td>${esc(d.rankName)}</td>`}
          <td class="num small">${skillParts(d, true)}</td>
          <td class="num">${fmt(d.displayPower)}</td>
        </tr>`;
      })
      .join("");
    el.innerHTML = `<h2>歌曲比較</h2>
      <p class="note">每首歌各自配出分數最高的隊伍後的預估分數（同一首歌只列分數最高的難度；依你的準度的期望值）。點一列可看那首歌的隊伍和模擬分數。</p>
      <div class="table-scroll"><table class="rules songs">
        <thead><tr><th>#</th><th>歌曲</th><th class="num">預估分數</th>${multi ? "" : `<th title="這首歌的評級門檻和預估分數比">評級</th>`}<th class="num">組成</th><th class="num">綜合力</th></tr></thead>
        <tbody>${body}</tbody></table></div>
      ${list.length > SONG_LIMIT ? `<p><button class="ghost small" id="songMore">${songView.showAll ? `只顯示前 ${SONG_LIMIT} 首` : `顯示全部 ${list.length} 首`}</button></p>` : ""}`;
    const more = $("#songMore");
    if (more) more.onclick = () => ((songView.showAll = !songView.showAll), renderSongs(out));
    el.querySelectorAll(".song-row").forEach((tr) => (tr.onclick = () => {
      const k = Number(tr.dataset.k);
      songView.selected = songView.selected === k ? null : k;
      renderSongs(out);
    }));
    renderSongDeck(out);
  }

  function renderSongDeck(out) {
    const el = $("#song-deck");
    const d = songView.selected !== null ? out.songs[songView.selected] : null;
    if (!d) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML = deckCard(d, out.random ? `推薦 #1 打 ${musicTitle(d.chart.musicId)}` : `${musicTitle(d.chart.musicId)} 的最佳隊伍`, "s", resultUnit(out), out);
    fillSims(el, new Map([["s", d]]), out);
  }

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
          <span>等級</span><div class="lv"><input type="number" class="c-level" min="1" max="${lim.limit(awake)}" value="${rosterLevel(own.level)}">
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
        own.level = clamp(Number($(".c-level", tile).value), 1, lim.limit(own.awake));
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
          <span>等級</span><div class="lv"><input type="number" class="c-level" min="1" max="${Engine.snapLimit(m, sc, rank)}" value="${rosterLevel(own.level)}">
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
        own.level = clamp(Number($(".c-level", tile).value), 1, Engine.snapLimit(m, sc, own.rank));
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

  // --- trial helper tab ---

  const TRIAL_GOALS = [
    { key: "just", label: "JUST 激奏", hint: "放 JUST 獲得量↑ 的成員（「每獲得 N 個 JUST」整段有效，最強），再配「JUST 判定範圍↑」「PERFECT 轉 JUST」激奏快照。JUST 數依你的 JUST 率估算。" },
    { key: "combo", label: "COMBO 激奏", hint: "放激奏 COMBO 獲得量↑ 的成員。GREAT、GOOD 不會斷激奏 COMBO，所以全 PERFECT 時快照加不了數量；快照只在 MISS（或 BAD）時保住激奏 COMBO（「MISS 不斷激奏 COMBO」「BAD 以下轉 GOOD」）。" },
    { key: "luck", label: "LUCK 激奏", hint: "「LUCKY RUSH 中選時 LUCK pt＋」和「抽選量條累積↑」的成員會互相放大，兩種都要放；快照的保底抽選和 NO LUCK 補量條效果小。" },
    { key: "mixed", label: "JUST＋COMBO＋LUCK 一次過", hint: "選三段激奏剛好是 JUST、COMBO、LUCK 各一段的歌（混合型），一場同時累積三種激奏任務。隊伍以三種合計能過的關卡最多來配；設了目標時先求三種都達標。前期的低等關卡通常一場就能三種一起過。JUST、LUCK 的成員和快照照各自的效果算，激奏 COMBO 只看成員；用不到的快照格放「MISS 不斷激奏 COMBO」這類保住激奏 COMBO 的快照。" },
    { key: "life", label: "殘餘 LIFE", hint: "BAD 扣 50、MISS 扣 100 LIFE。帶「演出技能發動時回復 LIFE」的快照（配對成員發動演出技能時回復，整場 1 次；配同團成員回復量加倍，可回復到超過 1000），和 #75「BAD 以下轉 GOOD」（GOOD 不扣 LIFE）。成員本身的技能都不影響 LIFE。" },
    { key: "judge", label: "判定（GREAT／GOOD 以下）", hint: "帶「演出技能發動時 5 秒內 GREAT 轉 PERFECT」的快照：每位成員整場只發動 1 次演出技能，所以每張快照只救那 5 秒內的失誤；配同團成員時 GOOD 也會轉。「GOOD 以下」的關卡只有轉 GOOD 有用，一定要配同團。選判定音符少的歌。" },
    { key: "fc", label: "FULL COMBO／最大 COMBO", hint: "只有 #75「BAD 以下轉 GOOD」有用（GOOD 不斷 COMBO，配同團次數加倍）；GREAT 本來就不斷 COMBO，其他快照都不影響。最大 COMBO 數的關卡只要選音符夠多、打得穩的歌。" },
  ];
  const TRIAL_GEKISOU = { just: "JUST 數", combo: "激奏 COMBO", luck: "LUCK pt" };

  function trialSlotHtml(slot) {
    const m = state.master;
    const s = state.settings;
    const mem = slot.member;
    const sn = slot.snap;
    const mc = mem ? m.memberCards.get(mem.id) : null;
    const sc = sn ? m.snaps.get(sn.id) : null;
    const mj = mc ? `data-jump="member" data-id="${mem.id}" title="到「成員卡」查看這張卡"` : "";
    const sj = sc ? `data-jump="snap" data-id="${sn.id}" title="到「快照」查看這張快照"` : "";
    const memOwn = mem && mem.owned
      ? `<span class="good">已持有 Lv${mem.level}${!mem.filler ? ` · 激奏技${mem.skillLevel}` : ""}</span>`
      : `<span class="muted">未持有（圖鑑${mem && !mem.filler ? `，激奏技${mem.skillLevel}` : ""}）</span>`;
    const snOwn = sn && sn.owned
      ? `<span class="good">已持有 Lv${sn.level} · 上限${sn.rank}</span>`
      : `<span class="muted">未持有（上限5）</span>`;
    const bandMatchHtml = sn && sn.matchBandIds && sn.matchBandIds.length
      ? (slot.bandMatched
        ? `<div class="small good">✓ 已觸發同團加成</div>`
        : `<div class="small muted">需 ${esc(sn.matchBandIds.map(bandName).filter(Boolean).join("・"))} 才有同團加成</div>`)
      : "";
    return `<div class="slot">
      ${mem && mem.filler ? `<span class="leader" style="background:var(--muted)">${esc(mem.fillerLabel || "補位")}</span>` : ""}
      ${mc ? `<img class="m-img" loading="lazy" src="${Data.memberThumb(s.region, mc._assetID)}" alt="" ${mj}>
        <div class="nm" ${mj}>${typeDot(mc._cardType)} ${esc(cardName(mc))}<br><span class="muted">${rarityName(mc._rarity)} ${esc(memberTitle(mc))}</span><br>${memOwn}</div>
        <div class="small muted">${(mem.effects || []).map(esc).join("<br>")}</div>` : `<div class="nm muted">（無成員）</div>`}
      ${sc ? `<img class="s-img" loading="lazy" src="${Data.snapThumb(s.region, sc._assetID)}" alt="" ${sj}>
        <div class="nm" ${sj}>${typeDot(sc._cardType)} ${esc(cardName(sc))}${sn.filler ? ` <span class="muted small">[${esc(sn.fillerLabel || "補位")}]</span>` : ""}<br><span class="muted">${rarityName(sc._rarity)} ${esc(snapTitle(sc))}</span><br>${snOwn}</div>
        ${bandMatchHtml}
        <div class="small muted">${(sn.effects || []).map(esc).join("<br>")}</div>` : `<div class="nm muted small" style="margin-top:6px">（快照自由：放什麼都不影響這個任務，可放活動加成）</div>`}
    </div>`;
  }

  // `gain`: the column of each card's estimated gain on the deck's chart (Gekisou goals).
  function trialAllTable(list, kind, gain) {
    if (!list.length) return "";
    const m = state.master;
    const isMember = kind === "member";
    const rows = list.map((card, idx) => {
      const raw = isMember ? m.memberCards.get(card.id) : m.snaps.get(card.id);
      const sub = raw ? (isMember ? memberTitle(raw) : snapTitle(raw)) : "";
      const own = card.owned ? `<span class="good">✓ Lv${card.level}</span>` : `<span class="muted">未持有</span>`;
      return `<tr>
        <td class="num">${idx + 1}</td>
        <td><a href="#" data-jump="${card.kind}" data-id="${card.id}">${raw ? `${typeDot(raw._cardType)} ${esc(cardName(raw))}「${esc(sub)}」` : `#${card.id}`}</a></td>
        <td>${raw ? rarityName(raw._rarity) : ""}</td>
        <td>${own}</td>
        ${gain ? `<td class="num">${card.score > 0 ? `+${fmt(Math.round(card.score))}` : "0"}${card.gainGoal ? ` <span class="muted small">${esc(TRIAL_GEKISOU[card.gainGoal])}</span>` : ""}</td>` : ""}
        <td>${card.effects.map(esc).join("；")}</td>
      </tr>`;
    }).join("");
    return `<details class="small" style="margin-top:10px"><summary>查看全部 ${list.length} 張符合條件的${isMember ? "成員卡" : "快照"}</summary>
      <div class="table-scroll" style="margin-top:6px"><table class="rules">
        <thead><tr><th>#</th><th>卡片</th><th>稀有度</th><th>狀態</th>${gain ? `<th class="num">${esc(gain)}</th>` : ""}<th>技能效果</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div></details>`;
  }

  function trialMissionLabel(ms) {
    const lv = `${ms.isEx ? "EX " : ""}Lv${ms.level}`;
    const conds = [
      ms.tryMusicOnly ? "試煉曲限定" : "",
      ms.bandId ? bandName(ms.bandId) : "",
      ms.minLevel ? `Lv${ms.minLevel}以上` : "",
      ms.difficulties ? `${DIFF_NAMES[ms.difficulties[0]]}${ms.difficulties.length > 1 ? "以上" : ""}` : "",
    ].filter(Boolean);
    const goalText = ms.tryType === 2
      ? `LIFE ${ms.count}以上`
      : ms.tryType === 3
        ? `${ms.notesJudgement === 3 ? "GOOD" : "GREAT"}以下 ≤${ms.count}`
        : ms.tryType === 6
          ? `單區 JUST ${fmt(ms.count)}以上`
          : ms.tryType === 7
            ? `單區激奏 COMBO ${fmt(ms.count)}以上`
            : ms.tryType === 8
              ? `單區 LUCK pt ${fmt(ms.count)}以上`
              : ms.isFullCombo ? "FULL COMBO" : `COMBO ${ms.count}以上`;
    return `${lv}｜${goalText}${conds.length ? `（${conds.join("・")}）` : ""}`;
  }

  function renderTrial() {
    const el = $("#tab-trial");
    const m = state.master;
    if (!el || !m) return;
    const t = state.trial;
    const s = state.settings;
    const ev = currentEvent();
    const mixed = t.goal === "mixed";
    const gekisouGoal = t.goal === "just" || t.goal === "combo" || t.goal === "luck" || mixed;
    const missions = ev ? Engine.trialMissions(m, ev, t.goal) : [];
    const activeMission = missions.find((ms) => ms.id === t.missionId) || null;
    if (!activeMission && t.missionId) {
      t.missionId = 0;
      t.tryOnly = false;
      t.minNotes = 0;
    }
    const tryMusicIds = t.tryOnly && ev ? (Engine.eventSpecialSongs(m, ev, "try") || []).map((r) => r.musicId) : null;
    const members = Object.entries(state.roster.members).map(([id, o]) => ({
      id: Number(id), level: o.level, awake: o.awake || 1, rank: o.rank || 1, skillLevel: o.skillLevel || 1, gekisouSkillLevel: o.gekisouSkillLevel || 1,
    }));
    const snaps = Object.entries(state.roster.snaps).map(([id, o]) => ({ id: Number(id), level: o.level, rank: o.rank || 1 }));
    const justRate = clamp(Number(s.multiJustRate), 0, 100) / 100;
    const perfectRate = clamp(Number(s.perfectRate), 0, 100) / 100;
    // Owned cards only unless asked otherwise (or nothing is registered yet); the 計算 tab's max level unless set here.
    const hasRoster = members.length > 0 || snaps.length > 0;
    const ownedOnly = t.ownedOnly == null ? hasRoster : t.ownedOnly;
    const maxLevel = t.maxLevel == null ? Math.max(s.maxLevel, t.minLevel) : t.maxLevel;
    const res = Engine.trialHelper({
      master: m, goal: t.goal, ownedOnly, members, snaps,
      battle: state.battle, chartNotes: state.chartNotes, lengths: state.lengths,
      minLevel: t.minLevel, maxLevel, difficulties: t.difficulties, bandId: t.bandId,
      musicIds: tryMusicIds, minNotes: t.minNotes, justRate, scoreId: t.scoreId || 0,
      notesJudgement: activeMission ? activeMission.notesJudgement : 0,
      count: activeMission ? activeMission.count : 0,
      perfectRate,
      eventId: ev ? ev._id : 0,
      targets: t.mixTargets,
    });
    const meta = TRIAL_GOALS.find((g) => g.key === res.goal) || TRIAL_GOALS[0];
    const bands = m.t.MasterBand.map((b) => `<option value="${b._id}" ${String(b._id) === String(t.bandId) ? "selected" : ""}>${esc(T(b._nameTextID))}</option>`).join("");
    const diffChips = Object.keys(DIFF_NAMES)
      .map((d) => `<label><input type="checkbox" name="trialDiff" value="${d}" ${t.difficulties.includes(d) ? "checked" : ""}>${DIFF_NAMES[d]}</label>`)
      .join("");
    const CHART_LIMIT = 15;
    const perDiffBalanced = !gekisouGoal && !t.showAllCharts && !activeMission && t.minLevel <= 1 && t.difficulties.length > 1;
    let shownCharts;
    if (perDiffBalanced) {
      shownCharts = [];
      for (const d of ["expert", "hard", "normal", "easy"]) {
        if (t.difficulties.includes(d)) shownCharts.push(...res.charts.filter((c) => c.difficulty === d).slice(0, 4));
      }
    } else {
      shownCharts = t.showAllCharts ? res.charts : res.charts.slice(0, CHART_LIMIT);
    }
    const what = TRIAL_GEKISOU[res.goal];
    const target = gekisouGoal && activeMission ? activeMission.count : 0;
    const deck = res.deckChart;
    // The highest mission level a count reaches.
    const reached = (v) => {
      let best = null;
      for (const ms of missions) if (v >= ms.count && (!best || ms.level > best.level)) best = ms;
      return best;
    };
    // JUST＋COMBO＋LUCK: per goal the levels (res.levels) a count clears, as shown (rounded).
    const MIX_GOALS = ["just", "combo", "luck"];
    const lvName = (x) => `${x.isEx ? "EX " : ""}Lv${x.level}`;
    const mixReached = (g, v) => ((res.levels && res.levels[g]) || []).filter((x) => v >= x.count);
    const mixCleared = (est) => MIX_GOALS.reduce((a, g) => a + mixReached(g, Math.round(est.byGoal[g].max)).length, 0);
    const mixCell = (g, est) => {
      const v = Math.round(est.byGoal[g].max);
      const want = res.targets && res.targets[g];
      const top = mixReached(g, v).pop();
      return `<b>${fmt(v)}</b> ${want ? (v >= want ? `<span class="good">✓</span>` : `<span class="muted">✗</span>`) : `<span class="muted small">${top ? lvName(top) : "—"}</span>`}`;
    };
    const mixedRows = () => shownCharts.map((r, idx) => {
      const isDeck = deck && r.scoreId === deck.scoreId;
      return `<tr${isDeck ? ` style="background:var(--accent-soft)"` : ""}>
      <td class="num">${idx + 1}</td>
      <td><b>${esc(musicTitle(r.musicId))}</b> <span class="muted small">${esc(r.bandIds.map(bandName).filter(Boolean).join("・"))}</span></td>
      <td>${DIFF_NAMES[r.difficulty]} Lv${r.level}</td>
      ${MIX_GOALS.map((g) => `<td class="num">${r.estimate ? mixCell(g, r.estimate) : "—"}</td>`).join("")}
      <td class="num">${r.estimate ? `${mixCleared(r.estimate)} 關` : "—"}</td>
      <td class="num muted">${r.lengthSec != null ? mmss(r.lengthSec) : "—"}</td>
      <td>${isDeck ? `<span class="small good">目前配隊</span>` : r.estimate ? `<button type="button" class="ghost small" data-trial-chart="${r.scoreId}">用這首配隊</button>` : ""}</td>
    </tr>`;
    }).join("");
    const col1 = gekisouGoal ? `預估單區最高${what}` : "判定音符數";
    const col2 = res.goal === "just" ? "單區最多 JUST 音符" : gekisouGoal ? "單區最多音符" : "總音符數";
    // GREAT以下 missions: the expected count at the 計算 tab's Perfect rate, less what the deck's snaps convert.
    const judgeEst = res.goal === "judge" && res.charts.some((c) => c.estimate != null);
    const judgeTarget = res.goal === "judge" && activeMission ? activeMission.count : 0;
    const chartRows = mixed ? mixedRows() : shownCharts.map((r, idx) => {
      const isDeck = deck && r.scoreId === deck.scoreId;
      const judgeCount = judgeEst && r.estimate != null ? Math.round(r.estimate) : null;
      const ok = target && r.primary != null
        ? (r.primary >= target ? ` <span class="good">✓</span>` : ` <span class="muted">✗</span>`)
        : judgeTarget && judgeCount != null
          ? (judgeCount <= judgeTarget ? ` <span class="good">✓</span>` : ` <span class="muted">✗</span>`)
          : "";
      return `<tr${isDeck ? ` style="background:var(--accent-soft)"` : ""}>
      <td class="num">${idx + 1}</td>
      <td><b>${esc(musicTitle(r.musicId))}</b> <span class="muted small">${esc(r.bandIds.map(bandName).filter(Boolean).join("・"))}</span></td>
      <td>${DIFF_NAMES[r.difficulty]} Lv${r.level}</td>
      <td class="num"><b>${r.primary != null ? fmt(r.primary) : gekisouGoal ? `${r.sections} 區` : "—"}</b>${gekisouGoal ? ok : ""}</td>
      ${judgeEst ? `<td class="num">${judgeCount != null ? `約 ${fmt(judgeCount)}` : "—"}${ok}</td>` : ""}
      <td class="num muted">${gekisouGoal ? (r.rangeMax != null ? fmt(r.rangeMax) : "—") : (r.totalNotes != null ? fmt(r.totalNotes) : "—")}</td>
      <td class="num muted">${r.lengthSec != null ? mmss(r.lengthSec) : "—"}</td>
      ${gekisouGoal ? `<td>${isDeck ? `<span class="small good">目前配隊</span>` : r.primary != null ? `<button type="button" class="ghost small" data-trial-chart="${r.scoreId}">用這首配隊</button>` : ""}</td>` : ""}
    </tr>`;
    }).join("");
    const noNotesWarn = !state.chartNotes || !state.chartNotes.size ? `<p class="note warn">譜面詳細音符數（music-data）未載入；已改用譜面表的音符數與激奏類型排列${gekisouGoal ? "，也無法估算激奏數量" : ""}。</p>` : "";
    const missionSelect = missions.length
      ? `<label class="field"><span>試煉關卡條件</span><select id="trialMission"><option value="0">${gekisouGoal ? "不指定（顯示可達到的關卡）" : "自由篩選（各難度推薦）"}</option>${
          missions.map((ms) => `<option value="${ms.id}" ${ms.id === t.missionId ? "selected" : ""}>${esc(trialMissionLabel(ms))}</option>`).join("")
        }</select></label>`
      : "";
    const chartSubNote = t.tryOnly
      ? `<p class="note">已套用 <b>${esc(trialMissionLabel(activeMission))}</b>：僅列出目前活動的試煉樂曲。</p>`
      : t.minNotes
        ? `<p class="note">已套用 <b>${esc(trialMissionLabel(activeMission))}</b>：已過濾判定音符數不足 ${t.minNotes} 的譜面。</p>`
        : perDiffBalanced
          ? `<p class="note">未指定關卡條件時，各難度顯示音符最少的前 4 首（從上方選「試煉關卡條件」可直接帶入該關卡限制）。</p>`
          : mixed
            ? `<p class="note">只列三段激奏剛好是 JUST、COMBO、LUCK 各一段的譜面。各譜面的數字是上方這組隊伍在各自那一段的估算（每首都用同一組；按「用這首配隊」改成以該譜面重新配隊），${
              MIX_GOALS.some((g) => res.targets && res.targets[g]) ? "✓ 表示達到設定的目標" : "旁邊是約可過到的關卡"
            }；「可過關卡」是三種合計的關數。</p>`
            : gekisouGoal
              ? `<p class="note">各譜面的數字是上方這組隊伍的估算（每首都用同一組；按「用這首配隊」改成以該譜面重新配隊）。${target ? `✓ 表示達到 ${fmt(target)}。` : ""}</p>`
              : "";

    let deckHead;
    let deckNote = "";
    if (mixed) {
      deckHead = `推薦配隊（成員核心 ${res.coreMemberCount}/5、快照核心 ${res.coreSnapCount}/5）`;
      if (deck && deck.estimate) {
        const parts = MIX_GOALS.map((g) => {
          const e = deck.estimate.byGoal[g];
          const v = Math.round(e.max);
          const at = e.ranges.findIndex((x) => x != null) + 1;
          const want = res.targets && res.targets[g];
          const top = mixReached(g, v).pop();
          const tail = want
            ? (v >= want ? `，<span class="good">達到 ${fmt(want)}</span>` : `，<span class="warn">未達 ${fmt(want)}</span>`)
            : top ? `，約可過 ${lvName(top)}` : "";
          return `第 ${at} 區 ${TRIAL_GEKISOU[g]} <b>${fmt(v)}</b>${tail}`;
        });
        deckNote = `<p class="note">以 <b>${esc(musicTitle(deck.musicId))} ${DIFF_NAMES[deck.difficulty]} Lv${deck.level}</b> 配隊：預估${parts.join("；")}。三種合計約可過 <b>${mixCleared(deck.estimate)}</b> 關。</p>`;
      } else if (!state.battle) {
        deckNote = `<p class="note warn">music-data 未載入，無法估算激奏數量；成員依技能描述排列。</p>`;
      }
      if (res.levels && (!ev || res.levels.eventId !== ev._id)) {
        deckNote += `<p class="note small muted">${res.levels.eventId ? "目前的活動沒有激奏試煉任務，關卡門檻沿用最近一次試煉活動的。" : "沒有試煉任務的資料，改以三種數量都高的隊伍排序。"}</p>`;
      }
    } else if (gekisouGoal) {
      deckHead = `推薦配隊（成員核心 ${res.coreMemberCount}/5、快照核心 ${res.coreSnapCount}/5）`;
      if (deck && deck.estimate) {
        const v = Math.round(deck.estimate.max);
        const best = reached(v);
        const per = deck.estimate.ranges.map((x, i) => (x == null ? null : `第 ${i + 1} 區 ${fmt(Math.round(x))}`)).filter(Boolean).join("、");
        deckNote = `<p class="note">以 <b>${esc(musicTitle(deck.musicId))} ${DIFF_NAMES[deck.difficulty]} Lv${deck.level}</b> 配隊：預估單區最高 <b>${fmt(v)}</b> ${what}（${per}）${
          target ? (v >= target ? `，<span class="good">達到 ${fmt(target)}</span>` : `，<span class="warn">未達 ${fmt(target)}</span>`) : best ? `，約可過 ${esc(trialMissionLabel(best))}` : ""
        }。</p>`;
      } else if (!state.battle) {
        deckNote = `<p class="note warn">music-data 未載入，無法估算激奏數量；成員依技能描述排列。</p>`;
      }
    } else {
      deckHead = `推薦配隊（有用的快照 ${res.coreSnapCount} 張，已配上能觸發同團效果的成員）`;
      const v = res.snapSummary;
      if (v) {
        const lines = [];
        if (res.goal === "life") {
          const need = activeMission ? activeMission.count : 1000;
          lines.push(`快照回復 LIFE 合計 <b>+${fmt(v.heal)}</b>（每張在配對成員發動演出技能時回復 1 次，最多到 2000）${v.conv ? `，BAD・MISS 轉 GOOD <b>${v.conv}</b> 次` : ""}${v.guard ? `，第一次 BAD 以下後 ${v.guard} 秒不扣 LIFE` : ""}。`);
          lines.push(`要以 LIFE ${fmt(need)} 以上通關，大約可以有 <b>${v.tolerable}</b> 個 MISS（BAD 算半個）。${v.heal ? "這是回復都在失誤之前、LIFE 最多到 2000 的算法：失誤夾在幾次回復之間時可以更多，LIFE 先掉到 0 就不會再回復。" : ""}`);
        } else if (res.goal === "judge") {
          const good = activeMission && activeMission.notesJudgement === 3;
          const wins = v.windows.filter((w) => !good || w.good);
          const goods = wins.filter((w) => w.good).length;
          lines.push(wins.length
            ? `${wins.length} 張快照會在配對成員的演出技能發動後 5 秒內把 ${good ? "GOOD" : `GREAT${goods ? `（其中 ${goods} 張連 GOOD）` : ""}`}轉成 PERFECT，合計最多 ${wins.reduce((a, w) => a + w.lim, 0)} 次。整場只有 5 次演出技能，其他時間的失誤照算。`
            : `沒有${ownedOnly ? "持有" : ""}能把 ${good ? "GOOD" : "GREAT"} 轉成 PERFECT 的快照${good ? "（GOOD 要配同團成員才會轉）" : ""}，只能靠準度。`);
          if (judgeEst) lines.push(perfectRate >= 1
            ? `Perfect 率填 100% 時預估都是 0：在上方填你平常的 Perfect 率，下方才會估算 GREAT 以下的數量。`
            : `下方「預估 GREAT 以下」依 Perfect 率 ${+(perfectRate * 100).toFixed(1)}% 估算（失誤平均分布在整首歌）。`);
        } else if (res.goal === "fc") {
          lines.push(v.conv
            ? `BAD・MISS 轉 GOOD 合計 <b>${v.conv}</b> 次：整場 BAD＋MISS 在 ${v.conv} 次以內仍是 FULL COMBO。`
            : `沒有${ownedOnly ? "持有" : ""}「BAD 以下轉 GOOD」的快照（#75 爽世&愛音），FULL COMBO 只能靠自己打${ownedOnly ? "（取消「只看已持有」可看要抽哪張）" : ""}。`);
        }
        deckNote = lines.map((x) => `<p class="note">${x}</p>`).join("");
      }
    }
    const gekisouNote = gekisouGoal
      ? `<p class="note small">激奏任務只在多人的激奏演出（激奏舞台也算）中計算，看單一激奏區間的數量${mixed ? "；三段各是一種任務的歌，一場可以同時算 JUST、COMBO、LUCK 三種任務" : ""}。估算假設全 PERFECT、LIFE 全滿${res.goal === "just" || mixed ? `，JUST 照你的 JUST 率 ${Math.round(justRate * 100)}% 打在可 JUST 的音符上（「JUST 判定範圍 UP」假設時機誤差呈常態分佈換算）` : ""}，音符在區間內平均分布，與逐格模擬約差 5% 內${res.goal === "luck" || mixed ? "（LUCK 還會隨抽選運氣上下浮動）" : ""}。公開房的歌是抽的，要打指定的歌請開私人房；激奏舞台當天規則會讓三段都變成同一種任務，但只能用該樂團的成員，這裡沒有算進去。</p>`
      : "";
    const mixFields = mixed && res.levels
      ? MIX_GOALS.map((g) => `<label class="field"><span>${TRIAL_GEKISOU[g]} 目標</span><select data-mix-target="${g}"><option value="0">不指定</option>${
          (res.levels[g] || []).map((x) => `<option value="${x.level}" ${x.level === (t.mixTargets[g] || 0) ? "selected" : ""}>${lvName(x)}（${fmt(x.count)}）</option>`).join("")
        }</select></label>`).join("")
      : "";
    const justField = res.goal === "just" || mixed
      ? `<label class="field"><span>你的 JUST 率（%，與計算頁共用）</span><input type="number" id="trialJustRate" min="0" max="100" step="1" value="${s.multiJustRate}" style="width:80px"></label>`
      : res.goal === "judge"
        ? `<label class="field"><span>你的 Perfect 率（%，與計算頁共用）</span><input type="number" id="trialPerfectRate" min="50" max="100" step="0.1" value="${s.perfectRate}" style="width:80px"></label>`
        : "";

    el.innerHTML = `
      <div class="panel">
        <h2>試煉輔助（Beta）</h2>
        <div class="row">
          <div class="field"><span>試煉目標</span>
            <div class="chips">${TRIAL_GOALS.map((g) => `<label><input type="radio" name="trialGoal" value="${g.key}" ${g.key === res.goal ? "checked" : ""}>${g.label}</label>`).join("")}</div>
          </div>
          <div class="chips" style="margin-top:16px"><label><input type="checkbox" id="trialOwned" ${ownedOnly ? "checked" : ""}> 只看已持有</label></div>
          ${justField}
          ${mixFields}
        </div>
        <p class="note" style="margin-top:8px">${esc(meta.hint)}</p>
        ${gekisouNote}
        <p class="note small muted">分數試煉（單人分數、多人分數）不在這裡：到「計算」分頁把「優先」改成「最高分數」（多人分數再把遊玩方式改成多人激奏）找分數最高的隊伍。${!hasRoster ? "還沒登錄卡片，下面列的是全部圖鑑。" : ""}</p>
      </div>
      <div class="panel">
        <h2>${deckHead}</h2>
        ${deckNote}
        ${res.slots.length
          ? `<div class="slots">${res.slots.map(trialSlotHtml).join("")}</div>`
          : `<p class="note">目前的條件下沒有符合的卡片。</p>`}
        ${res.allMembers.length > res.coreMemberCount ? trialAllTable(res.allMembers, "member", gekisouGoal && deck ? "單獨放入" : "") : ""}
        ${res.allSnaps.length > res.coreSnapCount ? trialAllTable(res.allSnaps, "snap", gekisouGoal && deck && res.goal !== "combo" ? "搭配此隊" : "") : ""}
      </div>
      <div class="panel">
        <h2>推薦譜面（共 ${res.charts.length} 個符合條件的譜面）</h2>
        <div class="row" style="margin-bottom:8px">
          ${missionSelect}
          <div class="field"><span>等級</span>
            <div class="row" style="gap:6px">
              <input type="number" id="trialMinLv" min="1" max="40" value="${t.minLevel}" style="width:60px">
              <span>～</span>
              <input type="number" id="trialMaxLv" min="1" max="40" value="${maxLevel}" style="width:60px" title="預設是「計算」分頁的可穩定打的最高等級">
            </div>
          </div>
          <div class="field"><span>難度</span><div class="chips">${diffChips}</div></div>
          <label class="field"><span>樂團</span><select id="trialBand"><option value="">全部</option>${bands}</select></label>
        </div>
        ${chartSubNote}
        ${noNotesWarn}
        ${res.charts.length
          ? `<div class="table-scroll"><table class="rules">
              <thead><tr><th>#</th><th>歌曲</th><th>難度</th>${mixed
                ? `${MIX_GOALS.map((g) => `<th class="num">${TRIAL_GEKISOU[g]}</th>`).join("")}<th class="num">可過關卡</th>`
                : `<th class="num">${col1}</th>${judgeEst ? `<th class="num" title="依「計算」分頁的 Perfect 率 ${+(perfectRate * 100).toFixed(1)}%，扣掉這組快照轉成 PERFECT 的數量">預估 GREAT 以下</th>` : ""}<th class="num">${col2}</th>`}<th class="num">曲長</th>${gekisouGoal ? "<th></th>" : ""}</tr></thead>
              <tbody>${chartRows}</tbody>
            </table></div>
            ${res.charts.length > shownCharts.length || t.showAllCharts ? `<p><button type="button" class="ghost small" id="trialMoreCharts">${t.showAllCharts ? `收合回精選推薦` : `顯示全部 ${res.charts.length} 個譜面`}</button></p>` : ""}`
          : `<p class="muted">目前的條件下沒有符合的譜面，請放寬等級或難度篩選。</p>`}
      </div>`;

    const resetFilters = () => {
      t.missionId = 0;
      t.tryOnly = false;
      t.minNotes = 0;
      t.showAllCharts = false;
    };
    el.querySelectorAll("input[name=trialGoal]").forEach((r) => (r.onchange = () => {
      t.goal = r.value;
      resetFilters();
      t.minLevel = 1;
      t.maxLevel = null;
      t.difficulties = ["easy", "normal", "hard", "expert"];
      t.bandId = "";
      t.scoreId = 0;
      renderTrial();
    }));
    $("#trialOwned", el).onchange = (e) => {
      t.ownedOnly = e.target.checked;
      renderTrial();
    };
    el.querySelectorAll("[data-mix-target]").forEach((sel) => (sel.onchange = (e) => {
      t.mixTargets = { ...t.mixTargets, [sel.dataset.mixTarget]: Number(e.target.value) || 0 };
      renderTrial();
    }));
    const jr = $("#trialJustRate", el);
    if (jr) jr.onchange = (e) => {
      s.multiJustRate = clamp(Number(e.target.value), 0, 100);
      saveSettings();
      const calc = $("#multiJustRate");
      if (calc) calc.value = s.multiJustRate;
      renderTrial();
    };
    const pr = $("#trialPerfectRate", el);
    if (pr) pr.onchange = (e) => {
      s.perfectRate = clamp(Number(e.target.value), 50, 100);
      saveSettings();
      const calc = $("#perfectRate");
      if (calc) calc.value = s.perfectRate;
      renderTrial();
    };
    const mSel = $("#trialMission", el);
    if (mSel) mSel.onchange = (e) => {
      const id = Number(e.target.value) || 0;
      const ms = missions.find((x) => x.id === id);
      t.showAllCharts = false;
      if (gekisouGoal) {
        // Gekisou missions set no chart conditions: only the count to reach.
        t.missionId = ms ? ms.id : 0;
        renderTrial();
        return;
      }
      if (ms) {
        t.missionId = ms.id;
        t.minLevel = ms.minLevel || 1;
        t.maxLevel = null;
        t.difficulties = ms.difficulties ? ms.difficulties.slice() : ["easy", "normal", "hard", "expert"];
        t.bandId = ms.bandId ? String(ms.bandId) : "";
        t.tryOnly = !!ms.tryMusicOnly;
        t.minNotes = ms.minNotes || 0;
      } else {
        resetFilters();
        t.minLevel = 1;
        t.maxLevel = null;
        t.difficulties = ["easy", "normal", "hard", "expert"];
        t.bandId = "";
      }
      renderTrial();
    };
    // Chart filters drop a chart-setting mission (LIFE, judgements, FC); a Gekisou mission's count stays.
    const filterChanged = () => {
      if (!gekisouGoal) resetFilters();
      t.showAllCharts = false;
    };
    $("#trialMinLv", el).onchange = (e) => {
      filterChanged();
      t.minLevel = clamp(Math.round(Number(e.target.value) || 1), 1, 40);
      if (t.maxLevel != null && t.minLevel > t.maxLevel) t.maxLevel = t.minLevel;
      renderTrial();
    };
    $("#trialMaxLv", el).onchange = (e) => {
      filterChanged();
      t.maxLevel = clamp(Math.round(Number(e.target.value) || 40), 1, 40);
      if (t.maxLevel < t.minLevel) t.minLevel = t.maxLevel;
      renderTrial();
    };
    el.querySelectorAll("input[name=trialDiff]").forEach((c) => (c.onchange = () => {
      filterChanged();
      const next = [...el.querySelectorAll("input[name=trialDiff]:checked")].map((x) => x.value);
      t.difficulties = next.length ? next : [c.value];
      renderTrial();
    }));
    $("#trialBand", el).onchange = (e) => {
      filterChanged();
      t.bandId = e.target.value;
      renderTrial();
    };
    el.querySelectorAll("[data-trial-chart]").forEach((b) => (b.onclick = () => {
      t.scoreId = Number(b.dataset.trialChart) || 0;
      renderTrial();
      el.querySelector(".slots")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }));
    const more = $("#trialMoreCharts", el);
    if (more) more.onclick = () => {
      t.showAllCharts = !t.showAllCharts;
      renderTrial();
    };
  }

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

  // --- screenshot import ---

  // Cards read from screenshots, waiting for review ("member:12" -> entry), and thumbnail features per kind.
  const imp = { found: new Map(), shots: [], refs: {}, refsKey: null, busy: false, removeMissing: false, msg: "" };
  const saveImp = { preview: null, busy: false, message: "", token: 0 };
  const saveKeyStorage = "deckcalc:saveKey"; // Deliberately outside settings/roster exports.

  // Android scans have independent previews. They never use importMaxLevel or removeMissing.
  function newAndroidScan() {
    return { mode: "both", limit: 0, busy: false, stop: false, rows: [], message: "", warning: false };
  }
  let android = newAndroidScan();

  function reviewAndroidRow(row) {
    const list = row.kind === "member" ? state.roster.members : state.roster.snaps;
    const existing = list[row.id];
    if (row.include && existing && Object.keys(AndroidScan.fields[row.kind]).some((k) => existing[k] > row[k])) {
      row.warning = "數值比目前清單低，請核對";
      row.include = false;
    }
    return row;
  }

  async function androidRequest(body) {
    const res = await fetch("/api/android", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      cache: "no-store", signal: AbortSignal.timeout(60000),
    });
    if (res.status === 404 || res.status === 501) throw new Error("請用 start.cmd 啟動或重新啟動本機 DeckCalc。");
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || "無法連上本機掃描服務。");
    return result;
  }

  async function startAndroid() {
    const job = android;
    if (job.busy) return;
    job.busy = true;
    job.warning = job.stop = false;
    job.message = "正在確認手機連線及遊戲畫面…";
    renderAndroid();
    const stopped = () => job !== android || job.stop;
    const status = (s) => {
      if (stopped()) return;
      job.message = s;
      const el = $("#android-status");
      if (el) el.textContent = s;
    };
    let refs;
    try {
      await AndroidScan.scan({
        mode: job.mode, limit: job.limit || 500, request: androidRequest, stopped,
        onCard: async (card, count) => {
          let feature;
          if (card.kind === "snap") {
            if (!refs) {
              const result = await thumbRefs("snap", (d, n) => status(`正在準備快照縮圖 ${d} / ${n}`), stopped);
              if (stopped()) return;
              refs = result.refs;
            }
            const img = await loadThumb(card.preview);
            try {
              feature = AndroidScan.snapFeatures(pixels(img, img.width, img.height));
            } finally {
              img.close();
            }
          }
          if (stopped()) return;
          const row = reviewAndroidRow(AndroidScan.match(state.master, card, refs, feature));
          // A continuation from the same card need not duplicate an already reviewed row.
          const duplicate = row.id && !row.warning && job.rows.find((r) => r.kind === row.kind && r.id === row.id && !r.warning);
          if (!duplicate) job.rows.push(row);
          const c = (row.kind === "member" ? state.master.memberCards : state.master.snaps).get(row.id);
          const name = c ? (row.kind === "member" ? cardName(c) : snapTitle(c)) : "請確認";
          status(`已讀取${KIND_LABEL[row.kind]} ${count} 張 · ${name} Lv.${row.level || "?"} · 預覽共 ${job.rows.length} 張`);
        },
      });
      job.message = job.stop ? "已停止，已讀取的結果保留在下方。" : "掃描結束，請核對下方結果。";
    } catch (err) {
      job.message = err.message + (job.rows.length ? " 已保留先前讀取的卡片。" : "");
      job.warning = true;
    } finally {
      job.busy = false;
      if (job === android) renderAndroid();
    }
  }

  function androidRow(row, index) {
    const member = row.kind === "member";
    const cards = member ? state.master.memberCards : state.master.snaps;
    const c = cards.get(row.id);
    const name = (v) => `${rarityName(v._rarity)} · ${cardName(v)} · ${member ? memberTitle(v) : snapTitle(v)}`;
    const max = AndroidScan.limits(state.master, row);
    const img = c && (member ? Data.memberThumb : Data.snapThumb)(state.settings.region, c._assetID);
    const select = row.warning || row.edit;
    const options = select ? [...new Set([...row.candidates, ...cards.keys()])].map((id) => {
      const opt = cards.get(id);
      return opt ? `<option value="${id}" ${id === row.id ? "selected" : ""}>${esc(name(opt))}</option>` : "";
    }).join("") : "";
    return `<div class="android-row ${row.kind}" data-row="${index}">
      <input type="checkbox" data-include aria-label="套用第 ${index+1} 張" ${row.include ? "checked" : ""}>
      ${img ? `<img src="${img}" loading="lazy" alt="比對卡圖">` : "<span>？</span>"}
      <div class="android-name">
        ${select ? `<select data-pick aria-label="選擇卡片"><option value="">請選擇卡片</option>${options}</select>`
          : `<button class="android-change" title="更換卡片">${esc(name(c))} ▾</button>`}
        ${row.warning ? `<span class="warn">${esc(row.warning)}</span>` : ""}
        ${row.preview ? `<details><summary>查看手機截圖</summary><img src="${row.preview}" alt="手機上的卡名或快照"></details>` : ""}
      </div>
      <div class="android-values">${Object.entries(AndroidScan.fields[row.kind]).map(([k, label]) =>
        `<label>${label}<input type="number" min="1" step="1" max="${max[k] || 1}" data-value="${k}" value="${row[k] || ""}" placeholder="?"></label>`).join("")}</div>
    </div>`;
  }

  function renderAndroid() {
    const panel = $("#android-panel");
    if (!panel || typeof AndroidScan === "undefined") return;
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    const job = android;
    const busy = job.busy;
    const counts = ["member", "snap"].map((kind) => job.rows.filter((r) => r.kind === kind).length);
    const review = job.rows.filter((r) => r.warning).length;
    panel.innerHTML = `<h2>Android 自動掃描</h2>
      ${local ? `<p class="note">連接一台已允許 USB 偵錯的手機，開啟繁中版遊戲（19.5:9 橫向全螢幕）。兩類一起掃描請從「樂團 TOP」開始，單類也可以從清單頂端或第一張詳情開始。請先清除遊戲篩選，掃描時保持解鎖並避免操作手機。</p>
      <div class="row">
        <label>掃描範圍 <select id="android-mode" ${busy ? "disabled" : ""}>${[["both","團員＋快照"],["member","僅團員"],["snap","僅快照"]].map(([v,t]) =>
          `<option value="${v}" ${job.mode === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label>每類最多 <input id="android-limit" type="number" min="0" max="500" value="${job.limit}" ${busy ? "disabled" : ""}> 張（0 掃到底）</label>
        ${busy ? '<button id="android-stop">停止掃描</button>' : '<button id="android-start">開始掃描</button>'}
      </div>
      <p class="note">由本機 ADB 翻卡並辨識，截圖不會上傳。掃描期間自動保持螢幕喚醒，不修改鎖屏設定。遇到重複畫面或無法辨識的頁面會停止。切換分頁會停止掃描，切換設定檔或重新整理會清除預覽。</p>`
      : '<p class="note">掃描需要電腦上的 ADB 和本機服務，請在專案資料夾執行 start.cmd。</p>'}
      ${!busy && !job.rows.length ? '<button class="ghost small" id="android-load">載入掃描結果 JSON</button><input hidden type="file" id="android-file" accept=".json,application/json">' : ""}
      <div role="status" id="android-status" class="${job.warning ? "warn" : "muted"}">${esc(job.message)}</div>
      ${!busy && job.rows.length ? `
        <h3>團員 ${counts[0]} 張 · 快照 ${counts[1]} 張${review ? ` · <span class="warn">${review} 張請確認</span>` : ""}</h3>
        <p class="note">數值可直接修改，未勾選的項目不會套用。只會更新「${esc(activeProfile().name)}」中勾選的卡片，保留其他卡片和玩家設定。</p>
        <div class="android-list">${job.rows.map(androidRow).join("")}</div>
        <div class="row imp-actions"><button id="android-apply"></button>
          <button class="ghost" id="android-export">匯出勾選的掃描結果</button>
          <button class="ghost" id="android-clear">清除預覽</button>
          <span class="warn" id="android-error"></span>
        </div>` : ""}`;
    if (busy) {
      $("#android-stop").onclick = (ev) => {
        job.stop = true;
        ev.currentTarget.disabled = true;
        $("#android-status").textContent = "正在停止，等待目前步驟結束…";
      };
      return;
    }
    if (local) {
      $("#android-mode").onchange = (ev) => { job.mode = ev.target.value; };
      $("#android-start").onclick = () => {
        const limit = $("#android-limit");
        if (!limit.reportValidity()) return;
        job.limit = Number(limit.value);
        startAndroid();
      };
    }
    if (!job.rows.length) {
      $("#android-load").onclick = () => $("#android-file").click();
      $("#android-file").onchange = async (ev) => {
        const file = ev.target.files[0];
        if (!file) return;
        try {
          if (file.size > 1024 * 1024) throw new Error("掃描結果檔過大。");
          const json = JSON.parse(await file.text());
          if (job !== android || job.busy || job.rows.length) return;
          job.rows = AndroidScan.importScan(state.master, state.settings.region, json).map(reviewAndroidRow);
          job.message = "已載入掃描檔，請核對後套用。";
          job.warning = false;
        } catch (err) {
          job.message = err.message;
          job.warning = true;
        }
        if (job === android) renderAndroid();
      };
      return;
    }
    const apply = $("#android-apply");
    const download = $("#android-export");
    download.onclick = () => {
      const doc = AndroidScan.exportScan(state.master, state.settings.region, job.rows);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }));
      a.download = "deckcalc-android-" + doc.region + ".json";
      a.click();
      URL.revokeObjectURL(a.href);
    };
    const check = () => {
      const selected = job.rows.filter((r) => r.include);
      apply.disabled = !selected.length;
      apply.textContent = `套用 ${selected.length} 張到清單`;
      $("#android-error").textContent = "";
      if (selected.length) {
        try {
          AndroidScan.merge(state.master, state.roster, selected);
        } catch (err) {
          apply.disabled = true;
          $("#android-error").textContent = err.message;
        }
      }
      download.disabled = apply.disabled;
    };
    panel.querySelectorAll("[data-row]").forEach((el) => {
      const row = job.rows[Number(el.dataset.row)];
      const update = () => {
        const max = AndroidScan.limits(state.master, row);
        el.querySelectorAll("[data-value]").forEach((input) => { input.max = max[input.dataset.value] || 1; });
        check();
      };
      $("[data-include]", el).onchange = (ev) => { row.include = ev.target.checked; check(); };
      el.querySelectorAll("[data-value]").forEach((input) => {
        input.oninput = () => { row[input.dataset.value] = Number(input.value); update(); };
      });
      const pick = $("[data-pick]", el);
      if (pick) pick.onchange = () => {
        row.id = Number(pick.value);
        row.include = false;
        renderAndroid();
      };
      else $(".android-change", el).onclick = () => { row.edit = true; renderAndroid(); };
    });
    check();
    $("#android-clear").onclick = () => { job.rows = []; job.message = ""; renderAndroid(); };
    apply.onclick = () => {
      if (job !== android || job.busy || apply.disabled) return;
      const merged = AndroidScan.merge(state.master, state.roster, job.rows);
      state.roster = merged.roster;
      saveRoster();
      state.lastResults = null;
      job.message = `已套用，新增 ${merged.added} 張、更新 ${merged.updated} 張。`;
      job.warning = false;
      job.rows = job.rows.filter((row) => !row.include);
      renderAll();
    };
  }

  function savePanel() {
    const p = saveImp.preview;
    const count = (v) => Object.keys(v).length;
    return `<div class="panel" id="save-panel"><h2>遊戲存檔匯入</h2>
      <p class="note">選取原始存檔，或帳號資料夾內的多個檔案。也支援已解密的 _player JSON / .gz。資料只在瀏覽器處理。
      原始存檔需先在「設定」輸入金鑰。請先選好目前設定檔的區服：${esc(regionLabel(state.settings.region))}。</p>
      <label class="drop ${saveImp.busy ? "busy" : ""}" id="save-drop"><input type="file" id="save-files" multiple hidden ${saveImp.busy ? "disabled" : ""}>
      <strong>${saveImp.busy ? "正在讀取存檔…" : "選擇存檔或拖曳檔案到這裡"}</strong></label>
      <p role="status" class="note">${esc(saveImp.message)}</p>
      ${p ? `<h3>匯入預覽：${esc(p.name)} ${esc(p.profileId)}</h3>
      <p>${esc(p.file)} · 成員卡 ${count(p.members)} 張 · 快照 ${count(p.snaps)} 張 · 角色 ${count(p.characterRanks)} 位 · 樂團道具 ${count(p.bandItems)} 件</p>
      <p class="note">套用至「${esc(activeProfile().name)}」：完整取代卡片清單、角色等級和樂團道具；不在存檔中的卡片會移除。
      T.G.W CARD 等級與計算設定保留。請確認帳號與區服正確，可先到設定匯出 JSON 備份。</p>
      ${p.issues.length ? `<p class="warn">有 ${p.issues.length} 個欄位無法對應，請檢查區服或更新資料後重試；無法套用。</p><ul>${p.issues.slice(0, 10).map((v) => `<li>${esc(v)}</li>`).join("")}</ul>` : ""}
      <details><summary>檢查卡片等級與技能</summary><div class="save-preview"><table><thead><tr><th>卡片</th><th>等級</th><th>特訓</th><th>覺醒／開放</th><th>演出技能</th><th>激奏技能</th></tr></thead><tbody>
      ${Object.entries(p.members).map(([id, v]) => `<tr><td>${esc(cardName(state.master.memberCards.get(Number(id))))} #${id}</td><td>${v.level}</td><td>${v.awake}</td><td>${v.rank}</td><td>${v.skillLevel}</td><td>${v.gekisouSkillLevel}</td></tr>`).join("")}
      ${Object.entries(p.snaps).map(([id, v]) => `<tr><td>${esc(snapTitle(state.master.snaps.get(Number(id))))} #${id}</td><td>${v.level}</td><td>—</td><td>${v.rank}</td><td>—</td><td>—</td></tr>`).join("")}</tbody></table></div></details>
      <details><summary>檢查角色與樂團道具</summary><div class="save-preview"><table><tbody>
      ${Object.entries(p.characterRanks).map(([id, v]) => `<tr><td>${esc(charName(Number(id)))}</td><td>Lv.${v}</td></tr>`).join("")}
      ${Object.entries(p.bandItems).map(([id, v]) => `<tr><td>${esc(T(state.master.t.MasterBandItem.find((r) => r._id === Number(id))._nameTextId))}</td><td>Lv.${v}</td></tr>`).join("")}</tbody></table></div></details>
      <div class="row"><button id="save-apply" ${p.issues.length ? "disabled" : ""}>套用存檔至目前清單</button><button class="ghost" id="save-cancel">取消</button></div>` : ""}</div>`;
  }

  function bindSavePanel() {
    $("#save-files").onchange = (e) => importSaveFiles(e.target.files);
    const drop = $("#save-drop");
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); importSaveFiles(e.dataTransfer.files); };
    if ($("#save-cancel")) $("#save-cancel").onclick = () => { saveImp.preview = null; renderImport(); };
    if ($("#save-apply")) $("#save-apply").onclick = () => {
      const p = saveImp.preview;
      if (!p || p.issues.length || p.profile !== profiles.active || p.master !== state.master) return;
      state.roster = { ...state.roster, members: p.members, snaps: p.snaps,
        player: { ...state.roster.player, characterRanks: p.characterRanks, bandItems: p.bandItems } };
      state.lastResults = null;
      saveRoster();
      saveImp.preview = null;
      saveImp.message = "已套用存檔。可到成員卡、快照及設定檢查。";
      renderAll();
    };
  }

  async function importSaveFiles(files) {
    if (saveImp.busy || !files.length) return;
    const list = Array.from(files);
    saveImp.preview = null;
    if (list.length > 100) { saveImp.message = "請只選帳號資料夾內的檔案（最多 100 個）。"; renderImport(); return; }
    const token = ++saveImp.token, master = state.master, profile = profiles.active;
    saveImp.busy = true;
    saveImp.message = "";
    renderImport();
    const found = [], errors = [];
    // Yield before CPU work so the busy state is painted.
    await new Promise((r) => setTimeout(r, 30));
    for (const file of list) {
      if (token !== saveImp.token) return;
      try {
        if (file.size > SaveFile.MAX_BYTES) throw new Error("檔案超過 32 MiB。");
        const p = await SaveFile.decode(new Uint8Array(await file.arrayBuffer()), Data.safeGet(saveKeyStorage) || "");
        found.push({ p, file });
      } catch (e) { errors.push(file.name + "：" + e.message); }
      await new Promise((r) => setTimeout(r, 0));
    }
    if (token !== saveImp.token) return;
    try {
      if (!found.length) throw new Error(errors.slice(0, 3).join("；"));
      const ids = new Set(found.map(({ p }) => String(p._profileId || "")));
      if (ids.size > 1) throw new Error("選到多個帳號，請一次只選一個帳號的存檔。");
      found.sort((a, b) => b.file.lastModified - a.file.lastModified || Number(a.file.name.endsWith("_bk")) - Number(b.file.name.endsWith("_bk")));
      const selected = found[0];
      saveImp.preview = { ...SaveFile.mapPlayer(selected.p, master), file: selected.file.name, master, profile };
      saveImp.message = `找到 ${found.length} 份玩家存檔，選用修改時間最新的一份；略過 ${errors.length} 個其他檔案。`;
    } catch (e) { saveImp.message = e.message; }
    saveImp.busy = false;
    renderImport();
  }
  const KIND_LABEL = { member: "成員卡", snap: "快照" };

  /**
   * Downloads and decodes a thumbnail. Resolves to null when the server has no such file (a card not released in
   * this region); throws after a few tries when the download itself fails.
   */
  async function loadThumb(src) {
    for (let attempt = 0; ; attempt++) {
      try {
        // assets.bdon.moe sends Access-Control-Allow-Origin only to requests with an Origin header and without
        // "Vary: Origin", so a copy cached by a plain <img> elsewhere in the page fails CORS. Bypass the cache.
        const res = await fetch(src, { cache: "reload" });
        if (res.status === 403 || res.status === 404) return null;
        if (!res.ok) throw new Error(res.status + " " + src);
        return await createImageBitmap(await res.blob());
      } catch (e) {
        if (attempt >= 2) throw e;
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
    }
  }

  function pixels(source, w, h) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  }

  /**
   * Features of every official thumbnail of one kind, downloaded once per masterdata version. Returns {refs, failed}:
   * a list with failed downloads is not kept, so the next screenshot tries those thumbnails again.
   */
  async function thumbRefs(kind, onProgress, stopped = () => false) {
    const key = state.settings.region + ":" + state.version.version;
    if (imp.refsKey !== key) {
      imp.refs = {};
      imp.refsKey = key;
    }
    if (imp.refs[kind]) return { refs: imp.refs[kind], failed: 0 };
    const m = state.master;
    const region = state.settings.region;
    const list =
      kind === "member"
        ? m.t.MasterMemberCard.map((c) => ({ id: c._id, url: Data.memberThumb(region, c._assetID) }))
        : m.t.MasterSupportCard.map((s) => ({ id: s._id, url: Data.snapThumb(region, s._assetID) }));
    const refs = [];
    let next = 0, done = 0, failed = 0;
    const fetchNext = async () => {
      while (next < list.length && !stopped()) {
        const it = list[next++];
        try {
          const img = await loadThumb(it.url);
          if (img) {
            const data = pixels(img, img.width, img.height);
            const extra = kind === "snap" ? AndroidScan.snapReference(data, m.snaps.get(it.id)._rarity) : {};
            refs.push({ id: it.id, feat: Recognize.thumbFeature(data, kind), ...extra });
            if (img.close) img.close();
          }
        } catch (e) {
          console.warn("thumbnail", e);
          failed++;
        }
        onProgress(++done, list.length);
      }
    };
    await Promise.all(Array.from({ length: 8 }, fetchNext));
    if (!failed && !stopped() && imp.refsKey === key) imp.refs[kind] = refs;
    return { refs, failed };
  }

  /** A small picture of the card as it appears in the screenshot. */
  function cropPreview(bmp, cell) {
    const w = 96, h = Math.round((w * cell.h) / cell.w);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d").drawImage(bmp, cell.x, cell.y, cell.w, cell.h, 0, 0, w, h);
    return c.toDataURL("image/jpeg", 0.8);
  }

  function levelRange(kind, id) {
    const m = state.master;
    if (kind === "member") {
      const lim = Engine.memberLimits(m, m.memberCards.get(id));
      return lim.limit(lim.maxAwake);
    }
    return Engine.snapLimit(m, m.snaps.get(id), 5);
  }

  function addFound(kind, card, bmp) {
    const level = card.level ? card.level.level : null;
    const entry = {
      kind,
      id: card.id,
      candidates: [card.id, ...card.alternatives],
      sure: card.sure,
      dist: card.dist,
      level,
      levelSure: !!(card.level && card.level.sure && level >= 1 && level <= levelRange(kind, card.id)),
      preview: cropPreview(bmp, card.cell),
    };
    entry.include = entry.sure;
    const key = kind + ":" + card.id;
    const old = imp.found.get(key);
    if (!old) return void imp.found.set(key, entry);
    // Seen in more than one screenshot: keep the more certain reading.
    const score = (e) => (e.sure ? 4 : 0) + (e.levelSure ? 2 : 0) - e.dist;
    const keep = score(entry) > score(old) ? entry : old;
    if (old.levelSure && entry.levelSure && old.level !== entry.level) {
      keep.level = Math.max(old.level, entry.level);
      keep.levelSure = false;
    }
    keep.include = old.include || entry.include;
    imp.found.set(key, keep);
  }

  function setImportStatus(text) {
    const el = $("#imp-status");
    if (el) el.textContent = text;
  }

  /** Reads one decoded screenshot into imp.found; returns its summary line ({kind, count} or {error}). */
  async function readShot(bmp, of) {
    const data = pixels(bmp, bmp.width, bmp.height);
    const grid = Recognize.detectGrid(data);
    if (!grid) return { error: "找不到卡片格子" };
    const { refs, failed } = await thumbRefs(grid.kind, (d, n) => setImportStatus(`下載${KIND_LABEL[grid.kind]}縮圖 ${d}/${n}（只有第一次需要）`));
    setImportStatus("辨識中" + of);
    await new Promise((r) => setTimeout(r)); // let the status paint
    const out = Recognize.analyze(data, { [grid.kind]: refs }, grid);
    const warn = failed ? `有 ${failed} 張官方縮圖下載失敗，這些卡會認不出來，請再匯入一次這張截圖` : "";
    if (!out.cards.length) return { error: warn || "沒有辨識到卡片（請用團員名單或快照清單畫面）" };
    for (const card of out.cards) addFound(grid.kind, card, bmp);
    return { kind: grid.kind, count: out.cards.length, warn };
  }

  async function importFiles(files) {
    const images = [...files].filter((f) => f.type.startsWith("image/"));
    if (!images.length || imp.busy) return;
    imp.busy = true;
    imp.msg = "";
    renderImport();
    try {
      for (let i = 0; i < images.length; i++) {
        const file = images[i];
        const of = images.length > 1 ? `（${i + 1}/${images.length}）` : "";
        setImportStatus("讀取截圖" + of);
        let bmp;
        try {
          bmp = await createImageBitmap(file);
        } catch (e) {
          imp.shots.push({ name: file.name, error: "無法讀取這個圖檔" });
          continue;
        }
        try {
          imp.shots.push({ name: file.name, ...(await readShot(bmp, of)) });
        } finally {
          if (bmp.close) bmp.close();
        }
      }
    } catch (e) {
      console.error(e);
      imp.msg = "辨識失敗：" + e.message;
    } finally {
      imp.busy = false;
      renderImport();
    }
  }

  /**
   * What applying an import entry writes: {level, awake} for a member, {level, rank} for a snap, or null to leave a
   * registered card alone. Awakening and snap rank are raised only as far as the level read needs (they are not
   * visible in the list screens); with "importMaxLevel" the level then goes to the cap of that awakening/rank.
   */
  function importTarget(e) {
    const m = state.master;
    const toMax = state.settings.importMaxLevel;
    if (e.kind === "member") {
      const lim = Engine.memberLimits(m, m.memberCards.get(e.id));
      const own = state.roster.members[e.id];
      if (own && !e.level && !toMax) return null;
      let awake = own ? own.awake || 1 : 1;
      while (awake < lim.maxAwake && lim.limit(awake) < (e.level || 1)) awake++;
      const level = toMax ? lim.limit(awake) : e.level || 1;
      return own && own.level === level && (own.awake || 1) === awake ? null : { level, awake };
    }
    const sc = m.snaps.get(e.id);
    const own = state.roster.snaps[e.id];
    if (own && !e.level && !toMax) return null;
    let rank = own ? own.rank || 1 : 1;
    while (rank < 5 && Engine.snapLimit(m, sc, rank) < (e.level || 1)) rank++;
    const level = toMax ? Engine.snapLimit(m, sc, rank) : e.level || 1;
    return own && own.level === level && (own.rank || 1) === rank ? null : { level, rank };
  }

  function importStatus(e) {
    const own = e.kind === "member" ? state.roster.members[e.id] : state.roster.snaps[e.id];
    const t = importTarget(e);
    if (!own) return `<span class="good">新增${t.level !== e.level ? ` Lv ${t.level}` : ""}</span>`;
    if (t && own.level !== t.level) return `<span class="warn">Lv ${rosterLevel(own.level)} → ${t.level}</span>`;
    return '<span class="muted">已登錄</span>';
  }

  function renderImportRow(key, e) {
    const m = state.master;
    const card = e.kind === "member" ? m.memberCards.get(e.id) : m.snaps.get(e.id);
    const thumb = e.kind === "member" ? Data.memberThumb(state.settings.region, card._assetID) : Data.snapThumb(state.settings.region, card._assetID);
    const title = e.kind === "member" ? memberTitle(card) : snapTitle(card);
    const pick = e.sure
      ? ""
      : `<select class="i-id" title="最接近的幾張">${e.candidates
          .map((id) => {
            const c = e.kind === "member" ? m.memberCards.get(id) : m.snaps.get(id);
            return c ? `<option value="${id}" ${id === e.id ? "selected" : ""}>${esc(cardName(c))} ${rarityName(c._rarity)} ${esc(e.kind === "member" ? memberTitle(c) : snapTitle(c))}</option>` : "";
          })
          .join("")}</select>`;
    return `<div class="imp-row ${e.kind} ${e.include ? "" : "off"}" data-key="${esc(key)}">
      <input type="checkbox" class="i-inc" ${e.include ? "checked" : ""} title="套用這張">
      <img class="i-shot" src="${e.preview}" alt="截圖">
      <img class="i-thumb" src="${thumb}" alt="">
      <div class="i-info">
        <div class="nm">${typeDot(card._cardType)} ${esc(cardName(card))} <span class="muted">${rarityName(card._rarity)}</span>
          ${e.sure ? "" : '<span class="warn">請確認是哪一張</span>'}</div>
        <div class="st muted">${esc(title)}</div>
        ${pick}
      </div>
      <label class="i-lv">Lv <input type="number" class="i-level" min="1" max="${levelRange(e.kind, e.id)}" value="${e.level || ""}" placeholder="?">
        ${e.levelSure ? "" : '<span class="warn">請確認</span>'}</label>
      <div class="i-st">${importStatus(e)}</div>
    </div>`;
  }

  function renderImport() {
    const el = $("#tab-import");
    if (!el || !state.master) return;
    const entries = [...imp.found.entries()];
    const groups = ["member", "snap"]
      .map((kind) => {
        const rows = entries.filter(([, e]) => e.kind === kind);
        if (!rows.length) return "";
        const unsure = rows.filter(([, e]) => !e.sure || !e.levelSure).length;
        return `<h3>${KIND_LABEL[kind]} ${rows.length} 張${unsure ? `，<span class="warn">${unsure} 張請確認</span>` : ""}</h3>
          <div class="imp-list">${rows.map(([k, e]) => renderImportRow(k, e)).join("")}</div>`;
      })
      .join("");
    const shots = imp.shots
      .map((s) => `<li>${esc(s.name)}：${s.error ? `<span class="warn">${esc(s.error)}</span>` : `${KIND_LABEL[s.kind]} ${s.count} 張${s.warn ? `，<span class="warn">${esc(s.warn)}</span>` : ""}`}</li>`)
      .join("");
    const chosen = entries.filter(([, e]) => e.include).length;
    el.innerHTML = '<div id="android-panel" class="panel"></div>' + savePanel() + `
      <div class="panel">
        <h2>從遊戲截圖匯入</h2>
        <p class="note">在遊戲的「團員名單」或「快照清單」畫面截圖，排序方式不限。可以一次選多張，辨識完會先列出結果讓你檢查，按「套用」才會寫入清單。
          辨識只在這個瀏覽器裡進行，截圖不會上傳。</p>
        <label class="drop ${imp.busy ? "busy" : ""}" id="imp-drop">
          <input type="file" id="imp-file" accept="image/*" multiple hidden>
          <span><strong>選擇截圖</strong>，或把圖片拖到這裡，也可以直接貼上（Ctrl+V）</span>
          <span id="imp-status" class="muted">${imp.busy ? "處理中…" : ""}</span>
        </label>
        ${imp.msg ? `<p class="good">${esc(imp.msg)}</p>` : ""}
        ${shots ? `<ul class="shots note">${shots}</ul>` : ""}
        <p class="note">看不到等級的卡片（被畫面邊緣切到）會略過，請捲動後再截一張。特訓次數、覺醒和開放上限在清單畫面上看不到，請之後在「成員卡」「快照」分頁調整。</p>
      </div>
      ${
        entries.length
          ? `<div class="panel">
        <h2>辨識結果</h2>
        ${groups}
        <div class="row imp-actions">
          <button id="imp-apply" ${chosen ? "" : "disabled"}>套用 ${chosen} 張到清單</button>
          <label><input type="checkbox" id="imp-max" ${state.settings.importMaxLevel ? "checked" : ""}> 等級直接設成上限（目前特訓／開放上限能升到的最高等，方便先排隊伍再升級）</label>
          <label><input type="checkbox" id="imp-remove" ${imp.removeMissing ? "checked" : ""}> 同時移除清單裡、截圖中沒出現的${[...new Set(imp.shots.filter((s) => s.kind).map((s) => KIND_LABEL[s.kind]))].join("和")}（截圖涵蓋全部持有卡時才勾）</label>
          <button class="ghost" id="imp-clear">清除結果</button>
        </div>
      </div>`
          : ""
      }`;
    renderAndroid();
    bindSavePanel();
    $("#imp-file", el).onchange = (ev) => importFiles(ev.target.files);
    const drop = $("#imp-drop", el);
    drop.ondragover = (ev) => (ev.preventDefault(), drop.classList.add("over"));
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = (ev) => {
      ev.preventDefault();
      drop.classList.remove("over");
      importFiles(ev.dataTransfer.files);
    };
    if (!entries.length) return;
    el.querySelectorAll(".imp-row").forEach((row) => {
      const key = row.dataset.key;
      const e = imp.found.get(key);
      $(".i-inc", row).onchange = (ev) => ((e.include = ev.target.checked), renderImport());
      $(".i-level", row).onchange = (ev) => {
        const v = Math.round(Number(ev.target.value));
        e.level = v >= 1 ? Math.min(v, levelRange(e.kind, e.id)) : null;
        e.levelSure = !!e.level;
        renderImport();
      };
      const pick = $(".i-id", row);
      if (pick)
        pick.onchange = (ev) => {
          e.id = Number(ev.target.value);
          e.sure = true; // chosen by the player
          e.include = true;
          renderImport();
        };
    });
    $("#imp-max", el).onchange = (ev) => {
      state.settings.importMaxLevel = ev.target.checked;
      saveSettings();
      renderImport();
    };
    $("#imp-remove", el).onchange = (ev) => (imp.removeMissing = ev.target.checked);
    $("#imp-apply", el).onclick = applyImport;
    $("#imp-clear", el).onclick = () => {
      imp.found.clear();
      imp.shots = [];
      imp.msg = "";
      renderImport();
    };
  }

  function applyImport() {
    const chosen = [...imp.found.values()].filter((e) => e.include);
    const seen = { member: new Set(), snap: new Set() };
    let added = 0, updated = 0, removed = 0;
    for (const e of chosen) {
      seen[e.kind].add(e.id);
      const list = e.kind === "member" ? state.roster.members : state.roster.snaps;
      const t = importTarget(e);
      if (!list[e.id]) {
        list[e.id] = e.kind === "member" ? { ...t, rank: 1 } : t;
        added++;
      } else if (t) {
        Object.assign(list[e.id], t);
        delete list[e.id].guess;
        updated++;
      }
    }
    if (imp.removeMissing) {
      const scanned = new Set(imp.shots.filter((s) => s.kind).map((s) => s.kind));
      for (const kind of scanned) {
        const own = kind === "member" ? state.roster.members : state.roster.snaps;
        for (const id of Object.keys(own))
          if (!seen[kind].has(Number(id))) {
            delete own[id];
            removed++;
          }
      }
    }
    saveRoster();
    imp.found.clear();
    imp.shots = [];
    imp.removeMissing = false;
    imp.msg = `已套用：新增 ${added} 張、更新 ${updated} 張` + (removed ? `、移除 ${removed} 張` : "") + "。";
    renderMembers();
    renderSnaps();
    renderCalc();
    renderImport();
  }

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
    const regionOptions = (sel) => Object.entries(Data.REGIONS)
      .map(([k, v]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${esc(v.label)}</option>`)
      .join("");
    el.innerHTML = `
      <div class="panel">
        <h2>存檔金鑰</h2><p class="note">原始存檔使用 64 位十六進位金鑰。金鑰只儲存在此瀏覽器，不包含在清單匯出或同步檔案內。</p>
        <label class="field"><span>解密金鑰</span><input id="save-key" type="password" autocomplete="off" spellcheck="false" maxlength="64"></label>
        <div class="row"><button id="save-key-store">儲存金鑰</button><button class="ghost" id="save-key-clear">清除金鑰</button><span id="save-key-status" role="status"></span></div>
      </div>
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
              .map((c) => `<label>${esc(T(c._nameTextID))}<input type="number" min="1" max="50" data-char="${c._id}" placeholder="1"></label>`)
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
    $("#save-key").value = Data.safeGet(saveKeyStorage) || "";
    $("#save-key-store").onclick = () => {
      try {
        const key = $("#save-key").value.trim();
        SaveFile.hexKey(key);
        Data.safeSet(saveKeyStorage, key);
        $("#save-key-status").textContent = Data.safeGet(saveKeyStorage) === key ? "已儲存" : "無法儲存，請檢查瀏覽器儲存空間。";
      } catch (e) { $("#save-key-status").textContent = e.message; }
    };
    $("#save-key-clear").onclick = () => {
      Data.safeRemove(saveKeyStorage);
      $("#save-key").value = "";
      $("#save-key-status").textContent = "已清除";
    };
    renderBackupHint();
    $("#profileName").onchange = (e) => {
      const name = e.target.value.trim();
      if (!name) return void (e.target.value = prof.name);
      prof.name = name;
      saveProfiles();
      renderProfileSelect();
    };
    $("#profileRegion").onchange = (e) => {
      // Card ids are shared by the regions, so the roster stays; the event list is per region.
      state.settings.region = e.target.value;
      state.settings.eventId = null;
      state.lastResults = null;
      saveSettings();
      loadAll(false);
    };
    if ($("#deleteProfile")) $("#deleteProfile").onclick = () => {
      if (Date.now() - pendingConfirm < 4000) {
        pendingConfirm = 0;
        return deleteProfile();
      }
      pendingConfirm = Date.now();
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
        const v = rosterLevel(inp.value, 0);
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
      if (Object.keys(state.roster.members).length && !confirmReplace()) return;
      try {
        const res = await fetch("presets/my-roster.json", { cache: "no-store" });
        importRoster(await res.json());
      } catch (e) {
        alertBox("無法讀取 presets/my-roster.json：" + e.message);
      }
    };
    if (local) $("#syncRoster").onclick = async () => {
      const msg = $("#syncMsg");
      msg.textContent = "同步中…";
      try {
        const body = { ...exportRoster(), profileId: profiles.active, settings: state.settings, syncedAt: new Date().toISOString() };
        const res = await fetch("api/roster", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(res.status === 501 ? "伺服器不支援，請關掉後重新執行 start.cmd" : out.error || "HTTP " + res.status);
        msg.innerHTML = `<span class="good">已存到 ${esc(out.saved)}（${new Date().toLocaleTimeString()}）</span>`;
        markBackedUp();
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
      try {
        importRoster(JSON.parse(await file.text()));
        markBackedUp(); // the file is the backup
      } catch (err) {
        alertBox("匯入失敗：" + err.message);
      }
    };
    $("#clearRoster").onclick = () => {
      if (!confirmReplace()) return;
      state.roster.members = {};
      state.roster.snaps = {};
      saveRoster();
      renderAll();
    };
    $("#clearCache").onclick = async () => {
      await Data.clearAll();
      loadAll(true);
    };
  }

  // Inline confirmation (no browser dialogs): a second click within 4 s confirms.
  let pendingConfirm = 0;
  function confirmReplace() {
    if (Date.now() - pendingConfirm < 4000) {
      pendingConfirm = 0;
      return true;
    }
    pendingConfirm = Date.now();
    alertBox("這會取代目前的卡片清單，4 秒內再按一次確認。");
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
    if (name !== "import" && android.busy) android.stop = true;
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x.dataset.tab === name));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + name));
    if (name === "trial") renderTrial();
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
