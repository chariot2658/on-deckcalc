// Runs the deck search and the live simulation off the main thread.
importScripts("core/power.js", "core/gekisou.js", "core/accuracy.js", "search/assignment.js", "search/budget.js", "search/protection.js", "search/sets.js", "search/room.js", "search/score.js", "search/skip.js", "search/trial.js", "engine.js", "charts.js", "simulate.js");

let master = null;
let masterLang = null;
let perPower = null;
let lengths = null;
let skillWeights = null;
let battle = null; // Engine.battleFromMusicData: multiplayer lives with Gekisou
let replay = null; // {musicDataUrl, pointer}
let session = null; // Promise of a ReplaySession, loaded on the first simulation

// Decks go back without engine views.
const slim = Engine.plainDeck;

// Searches share mutable measurement caches and each owns a helper pool.
// Run one at a time. Preview and trial requests can still interleave.
let searchQueue = Promise.resolve();

self.onmessage = (e) => {
  const msg = e.data;
  try {
    if (msg.type === "init") {
      master = Engine.buildMaster(msg.raw, msg.lang);
      masterLang = msg.lang;
      perPower = new Map(msg.perPower);
      lengths = new Map(msg.lengths || []);
      skillWeights = msg.skillWeights
        ? {
          kinds: msg.skillWeights.kinds, byScore: new Map(msg.skillWeights.byScore.map(([k, w]) => [k, Float64Array.from(w)])),
          noteRate: new Map(msg.skillWeights.noteRate || []),
          windows: new Map(msg.skillWeights.windows || []),
        }
        : null;
      battle = msg.battle || null;
      replay = msg.replay || null;
      session = null;
      arenaSessions.clear();
      arenaBattles.clear();
      levelFactors.clear();
      supportFactors.clear();
      comboShares.clear();
      comboRanks.clear();
      snapRates.clear();
      replayRuns = new Map();
      savedSamples.clear();
      savedResults = new Map();
      searchResults = new Map();
      recordCache = null;
      self.postMessage({ type: "ready" });
    } else if (msg.type === "search" || msg.type === "saved") {
      const job = msg.type === "search" ? search : savedDecks;
      searchQueue = searchQueue.then(() => job(msg)).catch((err) => {
        self.postMessage({ type: "error", id: msg.id, message: String(err.message || err) });
      });
      return searchQueue;
    } else if (msg.type === "simulate") {
      simulate(msg);
    } else if (msg.type === "trialReplay") {
      trialReplay(msg);
    }
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, message: String((err && err.stack) || err) });
  }
};

// Count simultaneous hits in the same replay. Never multiply separate per-mission averages.
async function trialReplay({ id, scoreId, members, snaps, justRate, targets }) {
  try {
    const chart = battle.byScore.get(scoreId);
    const s = await replaySession();
    const tpl = JSON.parse(s.template(scoreId, 600000, 60));
    const perf = Simulate.performers(master, members, snaps);
    const mv = members.map((o) => Engine.memberView(master, o, {}));
    const sv = snaps.map((o) => o && Engine.snapView(master, o));
    const justBoost = Engine.justTimeline(Engine.deckJustProfile(master, mv, sv), justRate);
    const seeds = Simulate.luckSeeds(chart.replaySeeds || [], 128);
    const fields = { just: "justCount", combo: "combo", luck: "luckPoints" };
    const goals = Object.entries(targets).map(([goal, count]) => ({
      field: fields[goal], count, at: Engine.trialRanges(battle, scoreId, goal)[0].index,
    }));
    let hits = 0;
    for (const seed of seeds) {
      const req = Simulate.gekisouRequest(s, tpl, scoreId, { ranks: [3, 3, 3], justRate, justTypes: master.justTypes, seeds: [seed], justBoost });
      const { ranges } = JSON.parse(s.run(JSON.stringify({ ...req, performers: perf, skillOrder: [0, 1, 2, 3, 4] })));
      if (goals.every(({ field, count, at }) => ranges[at][field] >= count)) hits++;
    }
    self.postMessage({ type: "trialReplay", id, hits, total: seeds.length });
  } catch (err) {
    session = null;
    self.postMessage({ type: "error", id, message: String(err.message || err) });
  }
}

const replaySession = () => {
  if (!replay) throw new Error("music-data.json has no replay data");
  if (!session) {
    const load = Simulate.loadReplay(replay.musicDataUrl, replay.pointer);
    session = load;
    load.catch(() => { if (session === load) session = null; });
  }
  return session;
};

// 激奏舞台 (input.arena): replays whose songs all play a day's missions (Simulate.patchDeck, with the live skills that
// measure music-data's kinds) and the charts measured on them (Simulate.measureBattleChart), by missions ("222").
const arenaSessions = new Map();
const arenaBattles = new Map();
// Seeds a LUCK day's charts are measured on: the LUCKY RUSH support gains, a third of the score, come within about
// 10% of music-data's expectation on 16 (3% on 64, for 4 times as long); every deck on a chart shares that error. The
// live skill weights come within 0.4% of music-data's on the first 4.
const ARENA_LUCK_SEEDS = 16;
const ARENA_KIND_SEEDS = 4;
const arenaPatch = (missions) => ({ missions, probes: Engine.kindProbes(battle.kinds) });
const arenaKey = (missions) => missions.join("");
function arenaSession(missions) {
  if (!replay) throw new Error("music-data.json has no replay data");
  const key = arenaKey(missions);
  if (!arenaSessions.has(key)) {
    const load = Simulate.loadReplay(replay.musicDataUrl, replay.pointer, arenaPatch(missions));
    arenaSessions.set(key, load);
    load.catch(() => { if (arenaSessions.get(key) === load) arenaSessions.delete(key); });
  }
  return arenaSessions.get(key);
}

// The Gekisou data and replay a search plays: music-data's and the published replay, or for 激奏舞台 the charts measured
// with the day's missions and a replay whose songs play them. `patch` goes to the helpers with each task.
function gekisouCtx(input) {
  const missions = input && input.arena ? input.arena.missions : null;
  if (!missions) return { battle, session: replaySession, patch: null, key: "" };
  const key = arenaKey(missions);
  return { battle: input.battle || arenaBattles.get(key) || null, session: () => arenaSession(missions), patch: arenaPatch(missions), key: key + "|" };
}

// The cache stores measurements by mission and chart. The request supplies the charts for each search.
async function arenaBattleOf(input, chartIds, id, pool = null) {
  const missions = input.arena.missions;
  const key = arenaKey(missions);
  if (!arenaBattles.has(key)) {
    arenaBattles.set(key, {
      power: battle.power, kinds: battle.kinds, shapes: battle.shapes, supportShapes: battle.supportShapes, shapeList: battle.shapeList,
      byScore: new Map(),
    });
  }
  const ab = arenaBattles.get(key);
  const searchBattle = () => ({ ...ab, byScore: new Map(chartIds.map((sid) => [sid, ab.byScore.get(sid)])) });
  const todo = chartIds.filter((sid) => !ab.byScore.has(sid));
  if (!todo.length) return searchBattle();
  const spec = Simulate.battleSpec(master, battle, missions, {
    percents: Engine.rankBonusPercents(master, missions),
    probes: Engine.kindProbes(battle.kinds),
    seeds: missions.includes(2) ? Simulate.luckSeeds([], ARENA_LUCK_SEEDS) : [0],
    kindSeeds: ARENA_KIND_SEEDS,
  });
  let done = 0;
  const report = () => self.postMessage({ type: "progress", id, stage: "arena", done, total: todo.length });
  report();
  const helpers = todo.length > 1 ? pool || helperPool(todo.length) : null;
  try {
    if (helpers) {
      await helpers.run(
        todo.map((sid) => ({ type: "arena", scoreId: sid, spec, patch: arenaPatch(missions) })),
        (k, out) => {
          ab.byScore.set(todo[k], out);
          done++;
          report();
        },
        () => {},
      );
    }
  } catch (err) {
    console.warn("arena helpers failed", err);
  } finally {
    if (helpers && helpers !== pool) helpers.close();
  }
  const left = todo.filter((sid) => !ab.byScore.has(sid));
  if (left.length) {
    const s = await arenaSession(missions);
    for (const sid of left) {
      ab.byScore.set(sid, Simulate.measureBattleChart(s, sid, spec));
      done++;
      report();
    }
  }
  return searchBattle();
}

// Level factors of member Gekisou skills and of snaps' Gekisou support skills, by rank and Just rate
// ("rank:justRate" -> Map), simulated once each.
const levelFactors = new Map();
const supportFactors = new Map();
async function gekisouLevels(input) {
  const multi = input.multi;
  const cx = gekisouCtx(input);
  const battle = cx.battle;
  if (!multi || !battle || !battle.power || !replay) return { levels: null, supportLevels: null };
  const bt = Engine.battleRates(battle, Engine.gekisouRanks(multi), multi.justRate);
  // Arena level factors are sampled from this request's charts, so cache them for that exact set.
  const key = cx.key + Engine.gekisouKey(bt) + (input.arena ? "|" + [...battle.byScore.keys()].join(",") : "");
  if (!levelFactors.has(key)) levelFactors.set(key, new Map());
  if (!supportFactors.has(key)) supportFactors.set(key, new Map());
  const known = levelFactors.get(key);
  const knownSupport = supportFactors.get(key);
  // Levels music-data's gekisou-levels.json measured on every chart need no factor (Engine.memberGekisouInc and
  // gekisouSupportTerms take their own increments). 激奏舞台's charts are measured apart, with the top levels only.
  const measured = (shapes, id, level) => !!battle.levelsMeasured && shapes.has(id + ":" + level);
  const pairs = [];
  for (const o of input.members) {
    const v = Engine.memberView(master, o, {});
    if (v && v.gekisouSkillId && !known.has(v.gekisouSkillId + ":" + v.gekisouSkillLevel) && !measured(battle.shapes, v.gekisouSkillId, v.gekisouSkillLevel)) pairs.push([v.gekisouSkillId, v.gekisouSkillLevel]);
  }
  // Support skills below the top level that Engine.gekisouSupportLevelRatio cannot scale, for either member match
  // (the per-Just score-ups are modelled instead).
  const triples = [];
  for (const o of input.snaps) {
    const s = Engine.snapView(master, o);
    for (const [id, level] of (s && s.gekisouSupportSkills) || []) {
      if (level >= (master.gekisouSupportSkillMaxLevel.get(id) || 1) || Engine.gekisouSupportLevelRatio(master, id, level) !== null) continue;
      if (measured(battle.supportShapes, id, level)) continue;
      for (const match of [0, 1]) {
        const k = id + ":" + level + ":" + match;
        if (Engine.gekisouSupportJustStack(master, id, level, match)) continue;
        if (!knownSupport.has(k) && !triples.some((t) => t.join(":") === k)) triples.push([id, level, match]);
      }
    }
  }
  if (pairs.length || triples.length) {
    const s = await cx.session();
    for (const [k, f] of Simulate.gekisouLevelFactors(s, master, battle, bt, pairs)) known.set(k, f);
    for (const [k, f] of Simulate.gekisouSupportLevelFactors(s, master, battle, bt, triples)) knownSupport.set(k, f);
    // A triple the simulation could not measure (no chart where it gains) stays at 0.
    for (const t of triples) if (!knownSupport.has(t.join(":"))) knownSupport.set(t.join(":"), 0);
  }
  return { levels: known, supportLevels: knownSupport };
}

// The engine input of a search or saved-deck message, with the Gekisou level factors and the COMBO count-up shares
// measured first (on `pool`'s helpers, or helpers of its own). 激奏舞台 first measures its charts (arenaBattleOf) and
// becomes a multiplayer score search (Engine.arenaInput) on them.
async function engineInput(msg, pool = null) {
  const event = master.events.get(msg.eventId) || null;
  let input = {
    ...msg.input, master, event, perPowerByScore: perPower, skillWeights, battle, lengthByScore: lengths, now: new Date(msg.now),
  };
  if (input.arena) {
    input = Engine.arenaInput(input);
    const chartIds = Engine.charts(master, perPower, input).map((c) => c.scoreId);
    input.battle = await arenaBattleOf(input, chartIds, msg.id, pool);
  }
  let levels = { levels: null, supportLevels: null };
  let prepareFailed = false;
  try {
    levels = await gekisouLevels(input);
  } catch (err) {
    prepareFailed = true;
    session = null;
    console.warn("Gekisou level factors unavailable", err);
  }
  input.gekisouLevels = levels.levels;
  input.gekisouSupportLevels = levels.supportLevels;
  try {
    input.comboBoost = await comboBoostOf(input, msg.id, pool);
  } catch (err) {
    prepareFailed = true;
    session = null;
    console.warn("COMBO count-up shares unavailable", err);
  }
  try {
    input.comboRank = await comboRankOf(input, msg.id, pool);
  } catch (err) {
    prepareFailed = true;
    session = null;
    console.warn("COMBO range ranks unavailable", err);
  }
  if (prepareFailed) input.prepareFailed = true;
  return input;
}

// Keep about one full catalogue per measurement cache. A search retains
// its own references, so evicting a chart never truncates the active scope.
const CHART_CACHE_LIMIT = 512;

// COMBO count-up shares (Simulate.comboBoosts) by "scoreId|rank:justRate", measured once per chart and key.
const comboShares = new Map();
// Engine search input `comboBoost` for a multiplayer live: {byScore, byMusic}, or null. Progress: stage "combo". The
// charts go to helpers (`pool`, or its own) when there are two or more.
async function comboBoostOf(input, id, pool = null) {
  const multi = input.mode === "normal" && input.multi && input.multi.players >= 1 ? input.multi : null;
  const cx = gekisouCtx(input);
  const battle = cx.battle;
  if (!multi || !battle || !battle.power || !replay) return null;
  const scope = Engine.comboScope(input);
  if (!scope) return null;
  const bt = Engine.battleRates(battle, Engine.gekisouRanks(multi), multi.justRate);
  const keyOf = (sid) => cx.key + sid + "|" + Engine.gekisouKey(bt);
  const byScore = new Map(scope.scoreIds.map((sid) => [sid, recent(comboShares, keyOf(sid))]));
  const todo = scope.scoreIds.filter((sid) => {
    const e = byScore.get(sid);
    return !e || scope.keys.some((k) => !e.b.has(k));
  });
  // The rank as Simulate.comboBoostsWith takes it, with the chart's bonus percents for averaged ranks.
  const btOf = (sid) => ({ rank: bt.rank, ranks: bt.ranks, justRate: bt.justRate, percents: battle.byScore.get(sid).percents });
  if (todo.length && !cx.patch && replay.pointer?.sha256 && Simulate.comboSamples) {
    const ctx = Simulate.comboContext(master, scope.keys, scope.support, scope.idle);
    const samples = await Simulate.comboSamples(replay.pointer.sha256, Engine.gekisouKey(bt), ctx);
    if (samples) for (const sid of todo) {
      if (!byScore.get(sid)) byScore.set(sid, samples(sid, btOf(sid).percents, scope.keys));
    }
  }
  let done = 0;
  const measured = new Set();
  const finish = (sid, entry) => {
    const previous = comboShares.get(keyOf(sid));
    if (previous && previous !== entry) {
      // Helpers return a structured clone. Keep both the measured boosts
      // and their per-skill timeline rows when extending an existing chart.
      for (const [k, v] of previous.b) if (!entry.b.has(k)) entry.b.set(k, v);
      for (const [k, v] of previous.timeline?.rows || []) if (!entry.timeline.rows.has(k)) entry.timeline.rows.set(k, v);
    }
    byScore.set(sid, entry);
    remember(comboShares, keyOf(sid), entry, CHART_CACHE_LIMIT);
    measured.add(sid);
    self.postMessage({ type: "progress", id, stage: "combo", done: ++done, total: todo.length });
  };
  const helpers = todo.length > 1 ? pool || helperPool(todo.length) : null;
  try {
    if (helpers) {
      await helpers.run(
        todo.map((sid) => {
          const entry = byScore.get(sid);
          const ctx = Simulate.comboContext(master, scope.keys.concat(entry ? [...entry.b.keys()] : []), scope.support, scope.idle);
          return { type: "combo", scoreId: sid, ctx, bt: btOf(sid), keys: scope.keys, entry, patch: cx.patch };
        }),
        (k, out) => finish(todo[k], out),
        () => {},
      );
    }
  } catch (err) {
    console.warn("COMBO count-up helpers failed", err);
  } finally {
    if (helpers && helpers !== pool) helpers.close();
  }
  const left = todo.filter((sid) => !measured.has(sid));
  const s = left.length ? await cx.session() : null;
  for (const sid of left) finish(sid, Simulate.comboBoosts(s, master, btOf(sid), sid, scope.keys, scope.support, scope.idle, byScore.get(sid)));
  return { byScore, byMusic: new Map([...scope.byMusic].map(([mid, sid]) => [mid, byScore.get(sid)])) };
}

// What ranks a public room's COMBO ranges by mission pt (Simulate.comboRankChart), by chart, the arena's missions and
// the opponents' cards (every card, or an arena league's band): {tl: {ranges}, ranges: [{i, lo, hi}]}.
const comboRanks = new Map();
// Engine search input `comboRank` for a public room (multi.auto): {players, byScore: scoreId -> {tl: {rows (the owned
// COMBO count-up keys' rows), ranges}, ranges}}, or null. Progress: stage "rank". The charts go to helpers (`pool`, or its
// own) when there are two or more. A card whose COMBO count-up skill Simulate.comboContext does not take is left out
// of the opponents' (and the owned members count no COMBO for it), with a warning.
async function comboRankOf(input, id, pool = null) {
  const scope = replay ? Engine.comboRankScope(input) : null;
  if (!scope) return null;
  const cx = gekisouCtx(input);
  const supported = (k) => {
    try {
      Simulate.comboContext(master, [k], scope.support, scope.idle);
      return true;
    } catch (err) {
      console.warn("COMBO count-up skill left out of the range ranks", k, err);
      return false;
    }
  };
  const poolKeys = [...new Set(scope.pool.map((c) => c.key))].filter(supported);
  const opp = scope.pool.filter((c) => poolKeys.includes(c.key));
  const own = scope.keys.filter(supported);
  const keyOf = (sid) => cx.key + sid + "|" + (input.arena ? input.arena.bandId : 0);
  const charts = new Map(scope.scoreIds.map((sid) => [sid, recent(comboRanks, keyOf(sid))]));
  const todo = scope.scoreIds.filter((sid) => !charts.get(sid));
  let done = 0;
  const finish = (sid, out) => {
    const entry = { tl: { ranges: out.tl.ranges }, ranges: out.ranges };
    charts.set(sid, entry);
    remember(comboRanks, keyOf(sid), entry, CHART_CACHE_LIMIT);
    self.postMessage({ type: "progress", id, stage: "rank", done: ++done, total: todo.length });
  };
  if (todo.length) {
    const ctx = Simulate.comboContext(master, poolKeys, scope.support, scope.idle);
    const helpers = todo.length > 1 ? pool || helperPool(todo.length) : null;
    try {
      if (helpers) {
        await helpers.run(todo.map((sid) => ({ type: "comboRank", scoreId: sid, ctx, pool: opp, patch: cx.patch })), (k, out) => finish(todo[k], out), () => {});
      }
    } catch (err) {
      console.warn("COMBO range rank helpers failed", err);
    } finally {
      if (helpers && helpers !== pool) helpers.close();
    }
    const left = todo.filter((sid) => !charts.get(sid));
    const s = left.length ? await cx.session() : null;
    for (const sid of left) finish(sid, Simulate.comboRankChart(s, ctx, sid, opp));
  }
  const rows = own.length ? Simulate.comboContext(master, own, scope.support, scope.idle).countRows : new Map();
  const byScore = new Map();
  for (const sid of scope.scoreIds) {
    const e = charts.get(sid);
    byScore.set(sid, { tl: { rows, ranges: e.tl.ranges }, ranges: e.ranges });
  }
  return { players: scope.players, byScore };
}

// A public room's random song (multi without pickSong): decks by the mean over the songs.
const randomRoom = (input) => !!(input.mode === "normal" && input.multi && input.multi.players >= 1 && !input.multi.pickSong);

// Keep the last few complete results of each kind, including the CP valuation search.
// A new request ID or another second on the clock doesn't change the computation.
// A newly released chart, a different event or any change to a search input does.
let savedResults = new Map();
let searchResults = new Map();
const RESULT_LIMIT = 4;
function resultKey(msg) {
  let settings = { ...msg.input, master, now: new Date(msg.now) };
  if (settings.arena) settings = Engine.arenaInput(settings);
  const multi = !settings.arena && settings.mode === "normal" && settings.multi?.players >= 1;
  const available = multi && battle?.power ? new Map([...perPower, ...[...battle.byScore.keys()].map((sid) => [sid, 1])]) : perPower;
  const chartIds = Engine.charts(master, available, settings).map((c) => c.scoreId);
  // An arena formation can span the event boundary without a change
  // of regulation or available charts. Its event payoff cannot.
  const eventPay = !!settings.arena && Engine.eventActive(master.events.get(msg.eventId), settings.now);
  return JSON.stringify([msg.eventId, msg.input, chartIds, eventPay]);
}

function recent(cache, key) {
  const value = cache.get(key);
  if (value !== undefined) {
    cache.delete(key);
    cache.set(key, value);
  }
  return value;
}

function remember(cache, key, value, limit) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) cache.delete(cache.keys().next().value);
}

// Keep only the last successful record search. Boosts and the skip objective affect the
// bonus team and settlement, never the solo performance that sets the song's record.
let recordCache = null;
async function search(msg) {
  const pool = replay ? lazyPool() : null;
  try {
    const started = Date.now();
    const budget = Engine.searchBudget(msg.input.searchMode);
    if (msg.input && msg.input.skip) {
      const event = master.events.get(msg.eventId) || null;
      if (msg.input.skipRank > 0) {
        const out = Engine.searchSkip({ ...msg.input, master, event });
        self.postMessage({
          type: "result", id: msg.id, error: out.error || null, results: (out.results || []).map(slimResult),
          songs: [], rate: out.rate, gekisou: null, random: false, skip: true, skipRank: out.skipRank,
          stats: { ...out.stats, ms: Date.now() - started },
          snapSkills: false, snapError: null, rewardError: null, replayedRewards: false, measuredSongs: null,
        });
        return;
      }
      let recIn = {
        ...msg.input, master, event, perPowerByScore: perPower, skillWeights, battle: null,
        lengthByScore: lengths, now: new Date(msg.now),
        // The record is set on the song skipped: a challenge or try song keeps its own mode (its songs, its music
        // type and the event parameter bonus).
        mode: msg.input.mode === "challenge" || msg.input.mode === "try" ? msg.input.mode : "normal",
        objective: "score", multi: null, perMinute: null, boosts: 0, cpValue: 0,
        skip: false, musicIds: null, compareSongs: true, topK: 1,
      };
      const chartIds = Engine.charts(master, perPower, recIn).map((c) => c.scoreId);
      const key = JSON.stringify([msg.eventId, { ...msg.input, boosts: 0, objective: "score", topK: 1 }, chartIds]);
      const cached = recordCache?.key === key ? recordCache : null;
      let snapError = null;
      try {
        if (!cached) ({ input: recIn } = await scoreInput(recIn, msg.id, false, pool, true));
      } catch (err) {
        session = null;
        snapError = String((err && err.message) || err);
        console.warn("snap skill rates unavailable", err);
      }
      const recOut = cached ? null : Engine.search({ ...recIn, songTopK: budget.recordPool });
      if (recOut && (recOut.error || !recOut.results.length)) {
        self.postMessage({
          type: "result", id: msg.id, error: recOut.error || "no-charts", results: [], songs: [],
          skip: true, skipAuto: true, stats: { ...(recOut.stats || {}), ms: Date.now() - started },
        });
        return;
      }
      const candidates = cached ? cached.candidates : recOut.songCandidates?.length ? recOut.songCandidates : recOut.songs;
      let simulations = cached ? cached.simulations : [];
      let recordError = null;
      if (!cached && replay) {
        try {
          const tasks = candidates.map((d) => {
            const { members, snaps } = slim(d);
            return {
              type: "rewardScores", patch: null, scoreId: d.chart.scoreId, power: d.displayPower,
              perf: Simulate.performers(master, members, snaps), gekisou: null,
            };
          });
          simulations = await replayTasks(tasks, gekisouCtx(recIn), msg.id, pool);
          if (!snapError && simulations.every(usableReplay)) {
            recordCache = { key, candidates, simulations, snapSkills: !!recIn.snapSkill };
          }
        } catch (err) {
          session = null;
          recordError = String((err && err.message) || err);
          console.warn("auto skip record simulation unavailable", err);
        }
      }
      const out = Engine.searchAutoSkip({ ...msg.input, master, event }, candidates, simulations);
      self.postMessage({
        type: "result", id: msg.id, error: out.error || null, results: out.results.map(slimResult),
        songs: [], rate: out.rate, gekisou: null, random: false, skip: true, skipRank: out.skipRank, skipAuto: true,
        recordDeck: out.recordDeck ? slimResult(out.recordDeck) : null, recordSongCount: out.recordSongCount,
        medianSkip: out.medianSkip, unplayedSkip: out.unplayedSkip,
        stats: { ...out.stats, ms: Date.now() - started, recordCached: !!cached },
        snapSkills: cached ? cached.snapSkills : !!recIn.snapSkill, snapError, recordError, rewardError: null, replayedRewards: false, measuredSongs: null,
      });
      return;
    }
    const cache = searchResults;
    const key = resultKey(msg);
    const cached = recent(cache, key);
    if (cached) {
      self.postMessage({ ...cached, id: msg.id, stats: { ...cached.stats, ms: Date.now() - started, cached: true } });
      return;
    }
    let input = await engineInput(msg, pool);
    let approx = [];
    let snapError = null;
    // Points and items in a challenge live or try live (its few songs) also take measured snap skill rates, in place of
    // roughSnapRate's estimate: the rank decides the payoff and decks sit within 1–3% of SS, where the estimate's error
    // (1.37× the replay on 怪物 EXPERT, 2026-11-07) showed an S deck as SS. Without them the search keeps the estimate.
    if (input.objective === "score" || input.mode === "challenge" || input.mode === "try") {
      try {
        ({ input, approx } = await scoreInput(input, msg.id, randomRoom(input), pool));
      } catch (err) {
        session = null;
        snapError = String((err && err.message) || err);
        console.warn("snap skill rates unavailable", err);
      }
    }
    // With Gekisou, members' Gekisou skills and the snaps' Gekisou support skills interact (not pair by pair), so the
    // search only estimates them: a wider pool is simulated whole and ranked by the simulated mean (on its song; decks
    // for a random song keep the estimate, see savedDecks).
    const eventReplay = replay && input.event && input.objective !== "score";
    const random = randomRoom(input);
    const scoreReplay = input.objective === "score" && input.snapSkill && gekisouOn(input) && !randomRoom(input);
    const topK = input.topK || 5;
    const smallScope = input.mode === "challenge" || input.mode === "try" || (input.musicIds && input.musicIds.length <= 4);
    const opts = eventReplay ? {
      ...input, replayPayoff: true, topK: Math.max(random ? budget.savedPool : budget.replayPool, topK), compareSongs: input.compareSongs || smallScope,
      songTopK: smallScope ? budget.replayPool : budget.songPool, chartCandidateMargin: input.perMinute || smallScope ? 1 : budget.chartMargin,
    } : scoreReplay ? { ...input, topK: Math.max(budget.replayPool, topK) } : input;
    // For a large private room the next song can be searched while the
    // previous song's candidates play. Keep one search and its full scope.
    const early = eventReplay && pool && !smallScope && opts.compareSongs && input.mode === "normal" &&
      input.multi?.pickSong && input.multi.auto && !input.accuracy?.breaks ? pool.prefetch() : null;
    if (early) {
      const cx = gekisouCtx(input);
      opts.onSongCandidates = (decks, gekisou) => {
        try {
          for (const d of decks) for (const c of d.chartCandidates || [d]) {
            const task = rewardTask(c, gekisou, false, cx, budget);
            const key = replayKey(cx, task);
            if (!replayRuns.has(key)) early.send(key, task);
          }
        } catch (err) {
          // Preparation errors still belong to rerankRewards, where the
          // estimated decks are available as a fallback.
          opts.onSongCandidates = null;
          console.warn("early replay unavailable", err);
        }
      };
    }
    const out = Engine.search(opts);
    let rewardError = null;
    if (eventReplay && out.results.length) {
      try {
        Object.assign(out, await rerankRewards(input, out, msg.id, pool, early));
      } catch (err) {
        session = null;
        rewardError = String((err && err.message) || err);
        console.warn("replay rewards unavailable", err);
      }
    }
    let scoreError = null;
    if (scoreReplay && out.results.length) {
      const cx = gekisouCtx(input);
      try {
        // The overall list keeps each member set on only its best song.
        // Defend the incumbent on every song challenged by that list. The
        // replay batch also deduplicates equal formations in distinct objects.
        const represented = new Set(out.results.map((d) => d.chart.musicId));
        const incumbents = input.compareSongs ? (out.songs || []).filter((d) => represented.has(d.chart.musicId)) : [];
        const candidates = [...new Set([...out.results, ...incumbents])];
        const tasks = candidates.map((d) => {
          const { members, snaps } = slim(d);
          const gekisou = { ...out.gekisou, justBoost: Engine.deckJustBoost(d, out.gekisou.justRate) };
          return orderTask(cx, { scoreId: d.chart.scoreId, power: d.displayPower, members, snaps,
            gekisou, rankModel: d.rankModel, searchMode: input.searchMode });
        });
        const sims = await replayTasks(tasks, cx, msg.id, pool);
        requireReplays(tasks, sims);
        // Only change the ranking once every candidate has comparable scores.
        candidates.forEach((d, i) => { d.sim = sims[i]; });
        const score = (d) => d.sim.mean * d.accuracy;
        candidates.sort((a, b) => score(b) - score(a));
        out.results = bestByMembers(candidates);
        if (incumbents.length) {
          const winners = new Map(incumbents.map((d) => [d.chart.musicId, d]));
          for (const d of candidates) {
            const previous = winners.get(d.chart.musicId);
            if (previous && score(d) > score(previous)) winners.set(d.chart.musicId, d);
          }
          out.songs = out.songs.map((d) => winners.get(d.chart.musicId) || d);
        }
      } catch (err) {
        session = null;
        scoreError = String(err.message || err);
        console.warn("score replays unavailable", err);
      }
    }
    const results = out.results.slice(0, topK).map(slimResult);
    const songs = (input.compareSongs ? out.songs || [] : []).map(slimResult).concat(approx.map((d) => ({ ...slim(d), approx: true })));
    const result = {
      type: "result", id: msg.id, error: out.error || null, results, songs, rate: out.rate, gekisou: out.gekisou, random: !!out.random,
      stats: { ...out.stats, ms: Date.now() - started },
      snapSkills: !!input.snapSkill, snapError, rewardError, replayedRewards: !!out.replayedRewards,
      measuredSongs: input.snapSkill ? input.musicIds || null : null,
      ...(scoreError ? { scoreError } : {}),
    };
    if (!out.error && results.length && !input.prepareFailed && !snapError && !rewardError &&
        (!eventReplay || out.replayedRewards) && !scoreError) {
      remember(cache, key, result, RESULT_LIMIT);
    }
    self.postMessage(result);
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, message: String((err && err.stack) || err) });
  } finally {
    pool?.close();
  }
}

// A repeated search can reuse the replay outcomes even if the user changes the reward target or boosts.
let replayRuns = new Map();
const REPLAY_RUN_LIMIT = 4096;
const gekisouOn = (input) => {
  const b = gekisouCtx(input).battle;
  return !!(input.mode === "normal" && input.multi && input.multi.players >= 1 && b && b.power);
};

function replayGekisou(scoreId, gekisou, bat, rank, seedCount) {
  if (!gekisou) return null;
  const b = bat && bat.byScore.get(scoreId);
  const seeds = b?.luck ? Simulate.luckSeeds(b.replaySeeds, seedCount) : [b?.seeds?.[0]?.seed || 0];
  const gk = Simulate.gekisouPlay(gekisou, b && b.percents, master.justTypes, seeds, rank);
  if (gekisou.justBoost && gekisou.justBoost.length) gk.justBoost = gekisou.justBoost;
  return gk;
}

// Private-room rankings and the UI preview use all 120 orders. On a LUCK chart
// orderScores shifts all orders by the seed mean. Reward settlement uses individual
// runs instead, even if the inputs happen to contain the exact same seeds.
function orderTask(cx, { scoreId, power, members, snaps, gekisou, rankModel, searchMode }) {
  return {
    type: "orderScores", patch: cx.patch, scoreId, power,
    perf: Simulate.performers(master, members, snaps),
    gekisou: replayGekisou(scoreId, gekisou, cx.battle, rankModel, Engine.searchBudget(searchMode).scoreSeeds),
  };
}

function usableReplay(sim) {
  return sim?.scores?.length && Number.isFinite(sim.mean) && sim.scores.every(Number.isFinite);
}

function requireReplays(tasks, sims) {
  const missing = sims.findIndex((sim) => !usableReplay(sim));
  if (missing >= 0) throw new Error(`譜面 ${tasks[missing].scoreId} 缺少可用的回放分數`);
}

function slimResult(d) {
  // Internal chart alternatives carry member/snap views and often duplicate decks sent elsewhere in the result.
  const { chartCandidates: _charts, ...result } = d;
  return slim(result);
}

// One song per five-member set, after comparing all of its replayed
// formations and difficulties. A different song can win after settlement.
function bestByMembers(ranked) {
  const seen = new Set();
  return ranked.filter((d) => {
    const id = d.members.map((v) => v.id).sort().join(",");
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function rankSummary(dist) {
  const rankDist = dist.map(([rank, chance]) => ({ rank, rankName: Engine.RANK_NAMES[rank] || String(rank), p: chance }));
  let rankChance = 0;
  const median = rankDist.find((r) => (rankChance += r.p) >= 0.5 - 1e-9) || rankDist[rankDist.length - 1];
  return { rank: median.rank, rankName: median.rankName, rankChance, rankDist };
}

// A Bad/Miss conversion changes the whole distribution of surviving combo lengths.
function deckRewards(models, input, d) {
  const key = d.breakLimit ? d.chart.scoreId + "|" + d.breakLimit : d.chart.scoreId;
  if (!models.has(key)) models.set(key, Engine.rewardModel(input, d.chart, d.breakLimit));
  return models.get(key);
}

function settleDeck(input, d, sim, pay) {
  const p = pay(sim.scores, d.pointBonus, d.itemBonus, d.greatScale);
  const next = {
    ...d, sim, ...rankSummary(p.rankDist), expectedPoints: p.points, expectedItems: p.items, expectedCp: p.cp,
    points: Math.round(p.points), items: Math.round(p.items), cp: Math.round(p.cp),
    cpPoints: p.cp * (input.mode === "normal" && Engine.eventHasChallenge(input.event) ? input.cpValue || 0 : 0), score: p.sc / (d.minutes || 1),
  };
  const multi = input.mode === "normal" && input.multi;
  if (!(multi && multi.auto)) {
    const th = multi ? d.chart.battle.map(([r, base]) => [Math.max(2, r), Math.max(0, Engine.battleRequiredScore(base, multi.players) - (multi.othersScore || 0))])
      : d.chart.thresholds;
    const rate = sim.mean * d.accuracy / d.power;
    const need = th.find(([r]) => r === next.rank);
    next.needPower = need && rate > 0 ? need[1] / rate : 0;
    next.needDisplayPower = Math.ceil(next.needPower);
    const higher = th.find(([r]) => r > next.rank);
    next.nextRank = higher && rate > 0 ? higher[0] : null;
    next.nextRankName = next.nextRank ? Engine.RANK_NAMES[next.nextRank] : null;
    next.nextNeedDisplayPower = next.nextRank ? Math.ceil(higher[1] / rate) : null;
  }
  return next;
}

function rewardTask(d, gekisou, random, cx, budget) {
  const sid = d.chart.scoreId;
  const members = d.members.map((v) => ({ id: v.id, skillLevel: v.liveSkillLevel, gekisouSkillLevel: v.gekisouSkillLevel }));
  const snaps = d.snaps.map((x) => x ? { id: x.id, rank: x.rank } : null);
  const gk = gekisou && { ...gekisou, justBoost: Engine.deckJustBoost(d, gekisou.justRate) };
  const samples = random ? (cx.battle?.byScore.get(sid)?.luck ? budget.showRuns : budget.rankRuns) : undefined;
  return {
    type: "rewardScores", patch: cx.patch, scoreId: sid, power: d.displayPower,
    perf: Simulate.performers(master, members, snaps), gekisou: replayGekisou(sid, gk, cx.battle, d.rankModel, samples || budget.rewardSeeds), samples,
  };
}

async function rerankRewards(input, out, id, pool, early = null) {
  const budget = Engine.searchBudget(input.searchMode);
  const cx = gekisouCtx(input);
  const candidates = new Map();
  const keyOf = (c) => {
    const slots = c.members.map((v, i) => [v.id, c.snaps[i] ? c.snaps[i].id : null]).sort((a, b) => a[0] - b[0]);
    return JSON.stringify([c.chart.scoreId, c.members[2].id, slots]);
  };
  const groups = out.random ? out.perSong : [[...out.results, ...(out.songCandidates || [])]];
  for (const ds of groups) for (const d of ds) for (const c of d.chartCandidates || [d]) {
    const key = keyOf(c);
    if (!candidates.has(key)) candidates.set(key, c);
  }
  const decks = [...candidates.values()];
  const tasks = decks.map((d) => rewardTask(d, out.gekisou, out.random, cx, budget));
  const sims = await replayTasks(tasks, cx, id, pool, early);
  requireReplays(tasks, sims);
  const models = new Map();
  const scored = new Map([...candidates.keys()].map((key, i) => {
    const d = decks[i];
    return [key, settleDeck(input, d, sims[i], deckRewards(models, input, d))];
  }));
  const cmp = (a, b) => b.score - a.score || b.power - a.power;
  const replayedRewards = true;
  if (out.random) {
    const results = groups.map((ds, i) => {
      const songs = ds.map((d) => (d.chartCandidates || [d]).map((c) => scored.get(keyOf(c))).sort(cmp)[0]);
      const dist = new Map();
      for (const d of songs) for (const { rank, p } of d.rankDist || [{ rank: d.rank, p: 1 }]) {
        dist.set(rank, (dist.get(rank) || 0) + p / songs.length);
      }
      const mean = (name, alternate) => songs.reduce((sum, d) => sum + (d[name] ?? d[alternate]), 0) / songs.length;
      const expectedPoints = mean("expectedPoints", "points");
      const expectedItems = mean("expectedItems", "items");
      const expectedCp = mean("expectedCp", "cp");
      return { songs, deck: {
        ...out.results[i], ...rankSummary([...dist].sort((a, b) => b[0] - a[0])),
        expectedPoints, expectedItems, expectedCp,
        points: Math.round(expectedPoints), items: Math.round(expectedItems),
        cp: Math.round(10 * expectedCp) / 10, cpPoints: mean("cpPoints"), score: mean("score"),
      } };
    }).sort((a, b) => cmp(a.deck, b.deck));
    return { results: results.map((r) => r.deck), songs: results[0].songs, replayedRewards };
  }
  const ranked = [...scored.values()].sort(cmp);
  const results = bestByMembers(ranked);
  const seen = new Set();
  const songs = input.compareSongs ? ranked.filter((d) => {
    if (seen.has(d.chart.musicId)) return false;
    seen.add(d.chart.musicId);
    return true;
  }) : [];
  return { results, songs, replayedRewards };
}

function replayKey(cx, { type, scoreId, power, perf, gekisou, samples }) {
  return JSON.stringify([cx.key, type, scoreId, power, perf, gekisou, samples]);
}

async function replayTasks(tasks, cx, id, pool = null, early = null) {
  const cache = replayRuns;
  const keys = tasks.map((task) => replayKey(cx, task));
  const sims = keys.map((key) => recent(cache, key));
  // Send identical jobs only once, but restore the caller's input order even after LRU eviction.
  const missingByKey = new Map();
  keys.forEach((key, i) => { if (!sims[i] && !missingByKey.has(key)) missingByKey.set(key, i); });
  const missing = [...missingByKey.values()];
  if (!missing.length) return sims;
  let done = 0;
  const stage = tasks[0].type === "orderScores" ? "orders" : "rewards";
  const report = () => {
    if (id != null) self.postMessage({ type: "progress", id, stage, done, total: missing.length });
  };
  const finish = (i, sim) => {
    sims[i] = sim;
    if (usableReplay(sim)) remember(cache, keys[i], sim, REPLAY_RUN_LIMIT);
    done++;
    report();
  };
  report();
  if (early) {
    await early.finish((key, sim) => {
      const i = missingByKey.get(key);
      if (i !== undefined && usableReplay(sim)) finish(i, sim);
    });
  }
  const todo = missing.filter((i) => sims[i] === undefined);
  const helpers = pool || helperPool(todo.length);
  if (helpers && todo.length > 1) {
    try {
      await helpers.run(todo.map((i) => tasks[i]), (j, sim) => finish(todo[j], sim), () => {});
    } catch (err) {
      console.warn("replay helpers failed", err);
    } finally {
      if (!pool) helpers.close();
    }
  }
  const left = missing.filter((i) => sims[i] === undefined);
  if (left.length) {
    const s = await cx.session();
    for (const i of left) {
      const t = tasks[i];
      finish(i, t.type === "orderScores"
        ? Simulate.orderScores(s, t.scoreId, t.power, t.perf, t.gekisou)
        : Simulate.rewardScores(s, t.scoreId, t.power, t.perf, t.gekisou, t.samples));
    }
  }
  return sims.map((sim, i) => sim === undefined ? sims[missingByKey.get(keys[i])] : sim);
}

// Snap skill rates measured on the replay, "scoreId|gekisou" -> Map(Engine.snapSkillKey -> rate). Pairing keys do not
// depend on the roster, so they stay valid until the data is reloaded.
const snapRates = new Map();
// Fast and standard preselect songs with a rough score. Precise measures all permitted songs directly.
// The score objective's input with snap skill rates (Simulate.snapSkillRates on the charts Engine.scoreScope names), and
// the songs left unmeasured. `every`: every song is played (a public room's random song), on one chart each. Progress
// goes to the page as {type: "progress", id, stage: "rates", done, total}. `pool`: helpers (helperPool) to measure on, or
// null for helpers of its own.
async function scoreInput(base, id, every, pool = null, allSongs = false) {
  if (!replay) return { input: base, approx: [] };
  let input = base;
  let approx = [];
  const multi = base.mode === "normal" && base.multi && base.multi.players >= 1 ? base.multi : null;
  const cx = gekisouCtx(base);
  const battle = cx.battle;
  const gk = multi && battle && battle.power ? Engine.battleRates(battle, Engine.gekisouRanks(multi), multi.justRate) : null;
  const budget = Engine.searchBudget(base.searchMode);
  if (Number.isFinite(budget.scoreSongs) && !every && !allSongs && base.mode !== "challenge" && base.mode !== "try" && !(base.musicIds && base.musicIds.length)) {
    const pre = Engine.search({ ...base, compareSongs: true, topK: 1 });
    if (pre.error || !pre.songs.length) return { input: base, approx: [] };
    // The live skill weights of the live played (with Gekisou, at its rank and Just rate).
    const sw = gk ? { kinds: battle.kinds, byScore: gk.weights, noteRate: skillWeights && skillWeights.noteRate } : skillWeights;
    const rough = new Map(pre.songs.map((d) => [d, d.score * (1 + (Engine.roughSnapRate(master, d.members, d.snaps, d.chart.scoreId, sw) * d.accuracy) / d.scoreRate)]));
    const ranked = pre.songs.slice().sort((a, b) => rough.get(b) - rough.get(a));
    const top = rough.get(ranked[0]);
    const picked = ranked.filter((d) => rough.get(d) >= top * budget.scoreFloor).slice(0, budget.scoreSongs).map((d) => d.chart.musicId);
    input = { ...base, musicIds: picked };
    approx = pre.songs.filter((d) => !picked.includes(d.chart.musicId));
  }
  const gkKey = gk ? cx.key + Engine.gekisouKey(gk) : "solo";
  const scope = Engine.scoreScope(input, every ? (input.chartCandidateMargin || 0) : budget.scoreChartMargin);
  const measured = input.mode === "challenge" && masterLang === "_traditionalChinese" &&
    !gk && !cx.patch && replay.pointer?.sha256 && Simulate.challengeSamples
    ? await Simulate.challengeSamples(replay.pointer.sha256) : null;
  const todo = scope.scoreIds.map((sid) => {
    const k = sid + "|" + gkKey;
    let have = recent(snapRates, k);
    if (!have) {
      have = new Map();
      remember(snapRates, k, have, CHART_CACHE_LIMIT);
    }
    const pairs = scope.pairs.filter((p) => {
      if (p.keys.every((key) => have.has(key))) return false;
      const rate = measured?.(sid, p.key);
      if (rate === undefined) return true;
      for (const key of p.keys) have.set(key, rate);
      return false;
    });
    return { sid, have, pairs };
  });
  const charts = todo.filter((t) => t.pairs.length).map((t) => {
    const b = gk && battle.byScore.get(t.sid);
    const gekisou = gk ? Simulate.gekisouPlay(gk, b && b.percents, master.justTypes, b ? [b.seeds[0].seed] : [0]) : null;
    return { t, gekisou, jobs: Simulate.snapSkillJobs(master, t.pairs), done: 0 };
  });
  const work = splitRateWork(charts, typeof Worker === "undefined" ? 1 : HELPERS);
  const total = work.reduce((a, w) => a + w.jobs.length, 0);
  let last = 0;
  const report = (w, n) => {
    w.done = n;
    const now = Date.now();
    if (now - last > 200) {
      last = now;
      self.postMessage({ type: "progress", id, stage: "rates", done: work.reduce((a, x) => a + x.done, 0), total });
    }
  };
  if (work.length) {
    const own = pool ? null : helperPool(work.length);
    const helpers = work.length > 1 ? pool || own : null;
    try {
      if (helpers) {
        await helpers.run(
          work.map((w) => ({ type: "rates", scoreId: w.t.sid, jobs: w.jobs, gekisou: w.gekisou, patch: cx.patch })),
          (k, out) => {
            for (const [key, v] of out) work[k].t.have.set(key, v);
            report(work[k], work[k].jobs.length);
          },
          (k, n) => report(work[k], n),
        );
      }
    } catch (err) {
      console.warn("snap skill rate helpers failed", err);
    } finally {
      if (own) own.close();
    }
    const left = work.filter((w) => w.jobs.some((job) => job.keys.some((k) => !w.t.have.has(k))));
    if (left.length) {
      const s = await cx.session();
      for (const w of left) {
        for (const [k, v] of Simulate.measureSnapJobs(s, w.t.sid, w.jobs, w.gekisou, (n) => report(w, n))) w.t.have.set(k, v);
      }
    }
  }
  const byScore = new Map(todo.map((t) => [t.sid, t.have]));
  return { input: { ...input, snapSkill: { byScore } }, approx };
}

// For a single song or a few charts there may be more helpers than charts. Balance the
// large charts by whole bare-performer classes so measureSnapJobs still runs each bare
// effect only once. Tiny batches cost more to initialise than to measure locally.
function splitRateWork(charts, capacity) {
  if (charts.length >= capacity || !charts.length) return charts;
  const maxChunks = Math.ceil(capacity / charts.length);
  return charts.flatMap((chart) => {
    const count = Math.min(maxChunks, Math.floor(chart.jobs.length / 16));
    if (count < 2) return [chart];
    const buckets = new Map();
    for (const job of chart.jobs) {
      if (!buckets.has(job.without)) buckets.set(job.without, []);
      buckets.get(job.without).push(job);
    }
    const chunks = Array.from({ length: Math.min(count, buckets.size) }, () => ({ ...chart, jobs: [] }));
    for (const group of [...buckets.values()].sort((a, b) => b.length - a.length)) {
      const lightest = chunks.reduce((a, b) => a.jobs.length <= b.jobs.length ? a : b);
      lightest.jobs.push(...group);
    }
    return chunks;
  });
}

// Don't start workers on a cache hit. A cold search can reuse each worker's WASM
// session across preparation, snap rates and the final order or reward simulations.
function lazyPool() {
  if (typeof Worker === "undefined" || HELPERS < 2) return null;
  let pool;
  const get = () => pool === undefined ? (pool = helperPool(HELPERS)) : pool;
  return {
    prefetch: () => get()?.prefetch(),
    run(tasks, ...args) {
      if (!tasks.length) return;
      if (!get()) throw new Error("no working helpers");
      return pool.run(tasks, ...args);
    },
    close() { pool?.close(); },
  };
}

// Helpers (simworker.js, a replay each) for snap skill rates and saved-deck simulations, a chart at a time each: the
// cores but one, at most 6. helperPool(n) starts up to n of them; null without workers here (Node) or for fewer than two.
const HELPERS = Math.max(1, Math.min(6, ((self.navigator && self.navigator.hardwareConcurrency) || 2) - 1));
function helperPool(n) {
  n = typeof Worker === "undefined" ? 0 : Math.min(HELPERS, n);
  if (n < 2) return null;
  const helpers = [];
  const failedHelpers = new Set();
  const pending = new Map();
  const fail = (h, err) => {
    if (failedHelpers.has(h)) return;
    failedHelpers.add(h);
    h.terminate();
    const reject = pending.get(h);
    if (reject) reject(err);
  };
  const create = () => {
    const h = new Worker("simworker.js");
    // Keep error handlers installed between batches. Posting to a dead
    // browser worker would otherwise wait forever for a reply.
    h.onerror = (e) => {
      e.preventDefault?.();
      fail(h, new Error(e.message || "simworker.js failed"));
    };
    h.onmessageerror = () => fail(h, new Error("simworker.js message could not be read"));
    return h;
  };
  try {
    for (let i = 0; i < n; i++) helpers.push(create());
  } catch (err) {
    for (const h of helpers) h.terminate();
    console.warn("no helpers", err);
    return null;
  }
  return {
    // While Engine.search is synchronous the coordinator cannot receive
    // replies. Queue jobs directly on the helpers, tagging replies so that
    // even out-of-order results cannot change a formation's simulation.
    // A failed helper leaves its unfinished keys for replayTasks to retry.
    prefetch() {
      const keys = [];
      const seen = new Set();
      const ready = [];
      let deliver = (key, sim) => ready.push([key, sim]);
      const queues = helpers.filter((h) => !failedHelpers.has(h)).map((h) => {
        const jobs = new Set();
        let complete;
        const drained = new Promise((resolve) => { complete = resolve; });
        pending.set(h, complete);
        h.onmessage = ({ data }) => {
          if (data.type !== "done" || !jobs.delete(data.job)) {
            fail(h, new Error(data.message || "invalid replay reply"));
            return;
          }
          deliver(keys[data.job], data.out);
          if (!jobs.size) complete();
        };
        return { h, jobs, drained };
      });
      let next = 0;
      return {
        send(key, task) {
          if (!queues.length || seen.has(key)) return;
          const job = keys.length;
          const { h, jobs } = queues[next++ % queues.length];
          if (failedHelpers.has(h)) return;
          keys.push(key);
          seen.add(key);
          jobs.add(job);
          try {
            h.postMessage({ ...task, replay, job });
          } catch (err) {
            fail(h, err);
          }
        },
        async finish(onResult) {
          deliver = onResult;
          for (const [key, sim] of ready) deliver(key, sim);
          await Promise.all(queues.map((q) => q.jobs.size ? q.drained : null));
          for (const { h } of queues) {
            pending.delete(h);
            h.onmessage = null;
          }
        },
      };
    },
    // Sends each task (a simworker.js message) to the next free helper: onDone(k, out) with task k's reply,
    // onProgress(k, done) meanwhile. A helper's failure rejects, leaving the tasks not done to the caller.
    async run(tasks, onDone, onProgress, concurrency = helpers.length, release = false) {
      const active = helpers.filter((h) => !failedHelpers.has(h)).slice(0, concurrency);
      if (!active.length) throw new Error("no working helpers");
      let next = 0;
      let failed = false;
      // Search replies can append replay work. Once the last search is
      // assigned, wake idle workers on every reply until all searches
      // have finished. No new samples are appended by a replay reply.
      const initial = tasks.length;
      let remaining = release ? initial : 0;
      const idle = [];
      const wake = () => { while (idle.length) idle.pop()(); };
      const settled = await Promise.allSettled(active.map(async (h) => {
        let searched = false;
        while (!failed) {
          // A worker can fail to load while waiting for new replay work.
          // Leave its unclaimed tasks for the next live helper.
          if (failedHelpers.has(h)) break;
          if (release && searched && next >= initial) {
            h.terminate();
            failedHelpers.add(h);
            const i = helpers.indexOf(h);
            h = helpers[i] = create();
            searched = false;
          }
          if (next >= tasks.length) {
            if (!remaining) break;
            await new Promise((resolve) => idle.push(resolve));
            continue;
          }
          const k = next++;
          if (k < initial) searched = true;
          try {
            const out = await new Promise((resolve, reject) => {
              pending.set(h, reject);
              h.onmessage = (e) => {
                const m = e.data;
                try {
                  if (m.type === "progress") onProgress(k, m.done);
                  else if (m.type === "done") resolve(m.out);
                  else reject(new Error(m.message));
                } catch (err) {
                  reject(err);
                }
              };
              h.postMessage({ ...tasks[k], replay });
            });
            onDone(k, out);
          } catch (err) {
            failed = true;
            fail(h, err);
            throw err;
          } finally {
            pending.delete(h);
            h.onmessage = null;
            if (release && k < initial) remaining--;
            if (release) wake();
          }
        }
      }));
      // Let outstanding tasks finish before a failed batch falls back locally or reuses the helpers for another stage.
      const error = settled.find((s) => s.status === "rejected");
      if (error) throw error.reason;
    },
    close() {
      for (const h of helpers) h.terminate();
    },
  };
}

// Saved decks for a public room (激奏 公開房). Its song is drawn at random, and the deck can still be switched for about
// 10 s after the draw: enough to pick a saved deck, not to build one (the game saves 50 decks, and a card may be in
// several). So one deck is found per Gekisou range type (Engine.gekisouSongGroups: all COMBO, all LUCK, all JUST, mixed)
// by the mean over that type's songs. The budget limits the number of close contenders and nearby difficulties.
// Each song's own candidates and the universal formation are compared on identical samples.
// On LUCK songs, ranking uses a prefix of the displayed seeds, shared by every formation.
// Exact replay samples shared by ranking, comparisons and subsequent calculations. The init message clears them
// when the master/replay changes; keys include the play assumptions, power and every performer effect. Bounded LRU.
const savedSamples = new Map();
const SAVED_SAMPLE_LIMIT = 4096;

// 激奏舞台 also pays event pt, items and CP by the room's rank, as a normal multiplayer live (results/IMG_0153): the
// expected payoff of `deck` at the boosts set, from its replay outcomes on each selected chart. The opponents
// follow the same model as in an ordinary room. Shown only, decks are ranked by score. Null outside the event.
function arenaEventPay(input, deck, selected) {
  const b = Engine.deckEventBonus(master, input.event, input.player, deck.members, deck.snaps, input.now);
  if (!b || !selected.length) return null;
  const pin = { ...input, objective: "points" };
  const pays = selected.map(({ d, pay, samples }) => Engine.rewardModel(pin, d.chart, d.breakLimit)(samples || [pay.score], b.point, b.item, d.greatScale));
  const mean = (f) => pays.reduce((a, x) => a + f(x), 0) / pays.length;
  const dist = new Map();
  for (const x of pays) for (const [r, p] of x.rankDist) dist.set(r, (dist.get(r) || 0) + p / pays.length);
  return {
    pointBonus: b.point, itemBonus: b.item, boosts: input.boosts || 0,
    points: mean((x) => x.points), items: mean((x) => x.items), cp: mean((x) => x.cp), rankDist: [...dist].sort((a, c) => c[0] - a[0]),
  };
}

async function savedDecks(msg) {
  let helpers = null;
  try {
    const budget = Engine.searchBudget(msg.input.searchMode);
    const t0 = Date.now();
    const cache = savedResults;
    const key = resultKey(msg);
    const cached = recent(cache, key);
    if (cached) {
      self.postMessage({ ...cached, id: msg.id, stats: { ms: Date.now() - t0, runs: 0, cached: true } });
      return;
    }
    helpers = replay ? lazyPool() : null;
    let input = await engineInput(msg, helpers);
    input = { ...input, multi: { ...input.multi, pickSong: false }, chartCandidateMargin: budget.chartMargin };
    const cx = gekisouCtx(input);
    const gb = cx.battle;
    const scoreMode = input.objective === "score";
    const groups = Engine.gekisouSongGroups(input);
    if (!groups.length) {
      self.postMessage({ type: "saved", id: msg.id, error: "no-charts" });
      return;
    }
    let snapError = null;
    if (scoreMode) {
      try {
        ({ input } = await scoreInput(input, msg.id, true, helpers));
      } catch (err) {
        session = null;
        snapError = String((err && err.message) || err);
        console.warn("snap skill rates unavailable", err);
      }
    }
    const progress = (stage, done, total) => self.postMessage({ type: "progress", id: msg.id, stage, done, total });
    progress("search", 0, groups.length + 2);
    const allIds = groups.flatMap((g) => g.musicIds);
    const queries = [
      ...groups.map((g) => ({ musicIds: g.musicIds, compareSongs: false, topK: budget.savedPool,
        compareSnapAlternative: !scoreMode && !!replay && input.accuracy?.perfectRate < 1 })),
      { musicIds: allIds, compareSongs: false, topK: 1 },
      { musicIds: allIds, multi: { ...input.multi, pickSong: true }, compareSongs: true, songsOnly: true, topK: 1, songTopK: budget.savedPool },
    ];
    let gkOut = null;
    // A deck with Just windows plays them (justBoost, Engine.deckJustBoost); runners and tasks go by chart and boost.
    const boostOf = (d) => (gkOut ? Engine.deckJustBoost(d, gkOut.justRate) : []);
    // Ranked by mission pt (input.comboRank): the chart's COMBO ranges' rank follows each run's combo.
    const rankOf = (sid) => {
      const e = input.comboRank && input.comboRank.byScore.get(sid);
      return e ? { players: input.comboRank.players, ranges: e.ranges } : null;
    };
    const gkRun = (sid, boost = []) => {
      if (!gkOut) return null;
      const g = Simulate.gekisouPlay(gkOut, (gb.byScore.get(sid) || {}).percents, master.justTypes, undefined, rankOf(sid));
      if (boost.length) g.justBoost = boost;
      return g;
    };
    const luckOf = (sid) => !!(gb.byScore.get(sid) || {}).luck;
    const seedsOf = (sid) => {
      const b = gb.byScore.get(sid);
      return !b ? [0] : b.luck ? Simulate.luckSeeds(b.replaySeeds, budget.showRuns) : [b.seeds[0].seed];
    };
    const perfOf = (d) => Simulate.performers(
      master,
      d.members.map((v) => ({ id: v.id, skillLevel: v.liveSkillLevel, gekisouSkillLevel: v.gekisouSkillLevel })),
      d.snaps.map((x) => (x ? { id: x.id, rank: x.rank } : null)),
    );
    let runs = 0;
    let runsTotal = 0;
    // Individual runs of per-song decks, reqs [{d, n}]: over `n` runs (no extra seeds off LUCK charts), reusing cached prefixes.
    // On the helpers one task per chart and JUST profile, else here.
    const prepareBatch = (reqs, queued = null) => {
      const items = reqs.map((r) => {
        const sid = r.d.chart.scoreId;
        return { ...r, sid, total: runsFor(sid, r.n) };
      });
      const unique = new Map();
      for (const it of items) {
        const perf = perfOf(it.d);
        const boost = boostOf(it.d);
        const key = JSON.stringify([cx.key, gkOut, it.sid, it.d.displayPower, perf, boost, rankOf(it.sid)]);
        if (queued?.has(key)) continue;
        if (!unique.has(key)) {
          const scores = savedSamples.get(key) || [];
          savedSamples.delete(key);
          savedSamples.set(key, scores);
          if (savedSamples.size > SAVED_SAMPLE_LIMIT) savedSamples.delete(savedSamples.keys().next().value);
          unique.set(key, { sid: it.sid, boost, power: it.d.displayPower, perf, scores, total: it.total, from: scores.length });
        }
        it.job = unique.get(key);
        it.job.total = Math.max(it.job.total, it.total);
      }
      const jobs = [...unique.values()].filter((it) => it.from < it.total);
      if (queued) for (const key of unique.keys()) queued.add(key);
      const bySid = new Map(); // chart and boost -> jobs
      jobs.forEach((it) => {
        const k = it.sid + "|" + JSON.stringify(it.boost);
        if (!bySid.has(k)) bySid.set(k, []);
        bySid.get(k).push(it);
      });
      const tasks = [...bySid.values()].map((js) => [js[0].sid, js]);
      return { items, tasks, count: jobs.reduce((n, it) => n + it.total - it.from, 0) };
    };
    const sampleTask = ([sid, js]) => ({
      type: "samples", scoreId: sid, gekisou: gkRun(sid, js[0].boost), patch: cx.patch,
      items: js.map((it) => ({ power: it.power, perf: it.perf, seeds: seedsOf(sid), total: it.total, from: it.from })),
    });
    const storeSamples = ([, jobs], out) => {
      // Seed/order indices are absolute even when a helper fails mid-batch.
      jobs.forEach((it, t) => out[t].forEach((score, i) => { it.scores[it.from + i] = score; }));
      for (const it of jobs) runs += it.total - it.from;
    };
    const runsFor = (sid, n) => (luckOf(sid) ? n : budget.rankRuns);
    const choices = (d) => d.chartCandidates || [d];
    const poolFor = (g, out) => {
      if (out.error || !out.results.length) return { ...g, error: out.error || "no-results", pool: [] };
      const top = out.results[0].score;
      const pool = out.results.map((deck, k) => ({ deck, perSong: out.perSong[k] })).filter((x) => x.deck.score >= top * budget.savedFloor);
      if (out.snapAlternative?.deck.score >= top * budget.savedFloor) pool.push(out.snapAlternative);
      return { ...g, pool, gekisou: out.gekisou };
    };
    const bySong = (bestOut) => {
      const bestBySong = new Map();
      for (const d of bestOut.songCandidates || bestOut.songs || []) {
        const id = d.chart.musicId;
        if (!bestBySong.has(id)) bestBySong.set(id, []);
        bestBySong.get(id).push(d);
      }
      for (const [id, list] of bestBySong) {
        const top = Math.max(...list.map((d) => d.score));
        bestBySong.set(id, list.filter((d) => d.score >= top * budget.savedFloor));
      }
      return bestBySong;
    };
    const searched = new Array(queries.length);
    let searchedCount = 0;
    const finishSearch = (i, out) => {
      searched[i] = out;
      progress("search", ++searchedCount, queries.length);
    };
    // Simulation: use the mean for score, and settle individual outcomes for event rewards.
    let sim = null;
    const runners = new Map();
    const runnerOf = (sid, boost = []) => {
      const key = sid + "|" + JSON.stringify(boost);
      if (!runners.has(key)) runners.set(key, Simulate.chartRunner(sim, sid, gkRun(sid, boost)));
      return runners.get(key);
    };
    const simulateAll = async (reqs) => {
      const { items, tasks, count } = prepareBatch(reqs);
      runsTotal += count;
      if (helpers && tasks.length) {
        const busy = new Array(tasks.length).fill(0);
        let last = 0;
        const report = () => {
          const now = Date.now();
          if (now - last > 200) {
            last = now;
            progress("simulate", runs + busy.reduce((a, b) => a + b, 0), runsTotal);
          }
        };
        try {
          await helpers.run(
            tasks.map(sampleTask),
            (k, out) => {
              storeSamples(tasks[k], out);
              busy[k] = 0;
              report();
            },
            (k, n) => {
              busy[k] = n;
              report();
            },
          );
        } catch (err) {
          console.warn("simulation helpers failed", err);
        }
      }
      for (const [sid, js] of tasks) {
        if (js.every((it) => it.scores.length >= it.total)) continue;
        const run = runnerOf(sid, js[0].boost);
        const counted = (power, perf, order, seed) => {
          if (++runs % 25 === 0) progress("simulate", runs, runsTotal);
          return run(power, perf, order, seed);
        };
        for (const it of js) {
          if (it.scores.length < it.total) it.scores.push(...Simulate.sampleScores(counted, it.power, it.perf, seedsOf(sid), it.total, it.scores.length));
        }
      }
      return items.map((it) => it.job.scores.slice(0, it.total));
    };
    const models = new Map();
    const valueOf = (d, samples) => {
      const score = samples.reduce((sum, x) => sum + x, 0) / samples.length;
      if (scoreMode) return { value: score * d.accuracy, score };
      const p = deckRewards(models, input, d)(samples, d.pointBonus, d.itemBonus, d.greatScale);
      return { value: p.sc, score, samples, points: p.points, items: p.items, cp: p.cp, rankDist: p.rankDist };
    };
    // Without the replay: the search's estimate (all Perfect for `score`).
    const estOf = (d) => ({ value: d.score, score: d.estScore / (d.accuracy || 1), points: d.points, items: d.items, cp: d.cp });
    // Each list is one song, with a fixed formation or a pool of formations. All choices use the same sample count;
    // picking the chart after replay also respects the payoff objective, accuracy and uncertain opponents.
    const rankChoices = async (lists, n) => {
      const ds = lists.flat();
      const outcomes = sim ? await simulateAll(ds.map((d) => ({ d, n }))) : null;
      let q = 0;
      return lists.map((list) => list.map((d) => {
        const samples = outcomes ? outcomes[q++] : null;
        return { d, samples, pay: samples ? valueOf(d, samples) : estOf(d) };
      })
        .sort((a, b) => b.pay.value - a.pay.value || b.d.score - a.d.score || b.d.power - a.d.power));
    };

    // Keep the full chart list for pruning in both split searches.
    const split = !scoreMode && input.multi.auto && input.accuracy?.perfectRate === 1 &&
      !input.accuracy.breaks && allIds.length >= 64 && HELPERS >= 5;
    const count = split ? 3 : 1;
    const lanes = split && HELPERS >= 6 ? 2 : 1;
    const universal = groups.length;
    const searchBatch = async (order) => {
      if (!helpers) return;
      const { master: _master, ...serialInput } = input;
      // Only score searches read comboRank in Engine. Replay still uses
      // the coordinator's original timelines for every objective.
      if (!scoreMode) serialInput.comboRank = null;
      const tasks = order.map((i, k) => {
        const query = { ...serialInput, ...queries[i] };
        // Group searches need only their own charts. Keep the per-music
        // fallback even if its measured difficulty is outside this query.
        if (split && i < universal && query.battle?.power) {
          const { battle, comboBoost, musicIds } = query;
          const scores = Engine.charts(master, battle.byScore, query).map((c) => c.scoreId);
          const subset = (map, ids) => new Map(ids.filter((id) => map.has(id)).map((id) => [id, map.get(id)]));
          query.battle = { ...battle, byScore: subset(battle.byScore, scores) };
          if (comboBoost) query.comboBoost = {
            byScore: subset(comboBoost.byScore, scores),
            byMusic: comboBoost.byMusic && subset(comboBoost.byMusic, musicIds),
          };
        }
        if (split && i === universal) query.roomPart = { index: k - lanes, count };
        if (lanes > 1 && i > universal) query.songPart = { index: k, count: lanes };
        return { type: "search", master: { raw: master.t, lang: masterLang }, input: query };
      });
      // Publish a winner only after every part succeeds. On failure the
      // ordinary unsplit fallback below reruns unfinished comparisons.
      const parts = [];
      const songParts = [], queued = new Set(), batches = [];
      // All three sets of candidates must play, regardless of who wins.
      // Start those samples on free helpers while the other searches run.
      const enqueue = (i, out) => {
        if (!split || !out.gekisou || out.error) return;
        gkOut ||= out.gekisou;
        const decks = i < universal ? poolFor(groups[i], out).pool.flatMap((x) => x.perSong)
          : i === universal ? out.perSong?.[0] || [] : [...bySong(out).values()].flat();
        const n = i < universal ? budget.rankRuns : budget.showRuns;
        const batch = prepareBatch(decks.flatMap(choices).map((d) => ({ d, n })), queued);
        for (const task of batch.tasks) {
          tasks.push(sampleTask(task));
          batches.push(task);
        }
      };
      let finished = 0, played = 0;
      try {
        await helpers.run(tasks, (k, out) => {
          if (k >= order.length) {
            storeSamples(batches[k - order.length], out);
            played++;
            if (finished === order.length && (played % 10 === 0 || played === batches.length)) {
              progress("simulate", played, batches.length);
            }
            return;
          }
          finished++;
          const i = order[k];
          if (split && i === universal) {
            parts.push(out);
            if (parts.length !== count || parts.some((p) => !p.roomBest)) return;
            parts.sort((a, b) => b.roomBest.sum - a.roomBest.sum || a.roomBest.e - b.roomBest.e);
            out = parts[0];
          }
          enqueue(i, out);
          if (lanes > 1 && i > universal) {
            songParts.push(out);
            if (songParts.length !== lanes || songParts.some((p) => p.error)) return;
            out = { songCandidates: songParts.flatMap((p) => p.songCandidates || p.songs || []) };
          }
          finishSearch(i, out);
        }, () => {}, split ? 3 + lanes + 1 : 2, split);
      } catch (err) {
        console.warn("search helpers failed", err);
      } finally {
        runsTotal = runs;
      }
    };
    const rankGroups = async () => {
      const pools = groups.map((g, i) => poolFor(g, searched[i]));
      // Rank each group's pool by the simulated mean over the group's songs (the estimate without the replay).
      const live = pools.filter((p) => p.pool.length);
      const first = await rankChoices(live.flatMap((p) => p.pool.flatMap((x) => x.perSong.map(choices))), budget.rankRuns);
      let q = 0;
      for (const p of live) {
        for (const x of p.pool) {
          x.vals = x.perSong.map(() => first[q++][0].pay);
          x.mean = x.vals.reduce((a, v) => a + v.value, 0) / x.vals.length;
        }
        p.order = p.pool.slice().sort((a, b) => b.mean - a.mean);
      }
      const winningSongs = live.flatMap((p) => p.order[0].perSong);
      const second = await rankChoices(winningSongs.map(choices), budget.showRuns);
      q = 0;
      const outGroups = pools.map((p) => {
        if (!p.pool.length) return { type: p.type, musicIds: p.musicIds, error: p.error };
        const order = p.order;
        const win = order[0];
        const selected = win.perSong.map(() => second[q++][0]);
        win.vals = selected.map((x) => x.pay);
        win.mean = win.vals.reduce((a, v) => a + v.value, 0) / win.vals.length;
        const songs = selected.map(({ d, pay }) => ({ musicId: d.chart.musicId, deck: { ...slim(d), simPay: pay } }));
        const meanOf = (f) => win.vals.reduce((a, v) => a + (f(v) || 0), 0) / win.vals.length;
        return {
          type: p.type,
          musicIds: p.musicIds,
          deck: {
            ...slim(win.deck),
            simPay: { value: win.mean, score: meanOf((v) => v.score), points: meanOf((v) => v.points), items: meanOf((v) => v.items), cp: meanOf((v) => v.cp) },
            eventPay: input.arena ? arenaEventPay(input, win.deck, selected) : null,
          },
          songs,
          pool: order.map((x) => ({ members: x.deck.members.map((v) => v.id), snaps: x.deck.snaps.map((s) => s && s.id), est: x.deck.score, sim: sim ? x.mean : null })),
        };
      });
      return { pools, winningSongs, outGroups };
    };
    const groupOrder = groups.map((_, i) => i);
    if (split) groupOrder.sort((a, b) => groups[b].musicIds.length - groups[a].musicIds.length);
    const comparisons = [...Array(lanes).fill(universal + 1), ...Array(count).fill(universal)];
    // Each group's winner and its replays are independent of both comparisons.
    // In fast mode the ranking samples already cover all display seeds.
    const early = helpers && split && budget.id === "fast";
    let ranked;
    if (early) {
      await searchBatch(groupOrder);
      if (gkOut && groupOrder.every((i) => searched[i]?.results?.length)) {
        sim = await cx.session();
        ranked = await rankGroups();
        self.postMessage({ type: "progress", id: msg.id, stage: "compare", done: 0, total: 2,
          groups: ranked.outGroups, ms: Date.now() - t0 });
      }
    }
    await searchBatch(early ? comparisons : comparisons.concat(groupOrder));
    for (let i = 0; i < queries.length; i++) {
      if (!searched[i]) finishSearch(i, Engine.search({ ...input, ...queries[i] }));
    }
    const allOut = searched[universal];
    const bestBySong = bySong(searched[universal + 1]);
    gkOut = allOut.gekisou || groups.map((_, i) => searched[i].gekisou).find(Boolean) || null;
    if (!sim && replay && gkOut) sim = await cx.session();
    const { pools, winningSongs, outGroups } = ranked || await rankGroups();
    // Then on budget.showRuns: the winners, each song's own best deck and one deck for every song, on the same seeds.
    const allPer = allOut.results && allOut.results.length ? allOut.perSong[0] : [];
    const allBySong = new Map(allPer.map((d) => [d.chart.musicId, d]));
    // Include the saved and universal formations even if the estimate excluded them. Their same charts and samples
    // participate in the final comparison, so the displayed best can never be worse than either included formation.
    const bestLists = winningSongs.map((d) => [
      ...(bestBySong.get(d.chart.musicId) || []), d, allBySong.get(d.chart.musicId),
    ].filter(Boolean).flatMap(choices));
    const second = await rankChoices([
      ...bestLists, ...allPer.map(choices),
    ], budget.showRuns);
    let q = 0;
    const songs = [];
    for (const g of outGroups) {
      for (const s of g.songs || []) {
        const best = second[q++][0];
        songs.push({ musicId: s.musicId, type: g.type, saved: s.deck, best: { ...slim(best.d), simPay: best.pay } });
      }
    }
    let all = null;
    if (allPer.length) {
      const vals = allPer.map(() => second[q++][0].pay);
      const bySong = new Map(allPer.map((d, k) => [d.chart.musicId, vals[k]]));
      for (const s of songs) s.all = bySong.get(s.musicId) || null;
      all = { deck: slim(allOut.results[0]), value: vals.reduce((a, v) => a + v.value, 0) / vals.length };
    }
    const result = {
      type: "saved", id: msg.id, groups: outGroups, songs, all, gekisou: gkOut, simulated: !!sim, snapSkills: !!input.snapSkill, snapError,
      runs: { rank: budget.rankRuns, show: budget.showRuns }, stats: { ms: Date.now() - t0, runs },
    };
    if (sim && !snapError && !input.prepareFailed && pools.every((p) => !p.error)) {
      remember(cache, key, result, RESULT_LIMIT);
    }
    self.postMessage(result);
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, message: String((err && err.stack) || err) });
  } finally {
    if (helpers) helpers.close();
  }
}

// msg.decks: [{scoreId, power, members: [{id, skillLevel, gekisouSkillLevel}], snaps: [{id, rank} | null], gekisou,
// arena}] -> the order scores of each; gekisou ({rank, justRate}, multiplayer lives) plays with Gekisou on, `arena`
// ({missions}, 激奏舞台) with the day's missions on charts measured for them.
async function simulate(msg) {
  try {
    const out = new Array(msg.decks.length);
    const groups = new Map();
    msg.decks.forEach((d, i) => {
      const cx = gekisouCtx(d);
      if (!groups.has(cx.key)) groups.set(cx.key, { cx, tasks: [], indices: [] });
      const group = groups.get(cx.key);
      group.tasks.push(orderTask(cx, d));
      group.indices.push(i);
    });
    for (const { cx, tasks, indices } of groups.values()) {
      const sims = await replayTasks(tasks, cx);
      indices.forEach((index, i) => { out[index] = sims[i]; });
    }
    self.postMessage({ type: "sim", id: msg.id, out });
  } catch (err) {
    session = null;
    self.postMessage({ type: "error", id: msg.id, message: String((err && err.message) || err) });
  }
}
