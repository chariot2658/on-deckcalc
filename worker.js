// Runs the deck search and the live simulation off the main thread.
importScripts("engine.js", "charts.js", "simulate.js");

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
      rewardRuns = new Map();
      savedSamples.clear();
      savedResults.clear();
      self.postMessage({ type: "ready" });
    } else if (msg.type === "search") {
      search(msg);
    } else if (msg.type === "saved") {
      savedDecks(msg);
    } else if (msg.type === "simulate") {
      simulate(msg);
    }
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, message: String((err && err.stack) || err) });
  }
};

const replaySession = () => {
  if (!replay) throw new Error("music-data.json has no replay data");
  if (!session) session = Simulate.loadReplay(replay.musicDataUrl, replay.pointer);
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
  if (!arenaSessions.has(key)) arenaSessions.set(key, Simulate.loadReplay(replay.musicDataUrl, replay.pointer, arenaPatch(missions)));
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
  const own = pool ? null : helperPool(todo.length);
  const helpers = pool || own;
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
    if (own) own.close();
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

// COMBO count-up shares (Simulate.comboBoosts) by "scoreId|rank:justRate", measured once per chart and key.
const comboShares = new Map();
// Engine search input `comboBoost` for a multiplayer live: {byScore, byMusic}, or null. Progress: stage "combo". The
// charts go to helpers (`pool`, or its own) when there are any.
async function comboBoostOf(input, id, pool = null) {
  const multi = input.mode === "normal" && input.multi && input.multi.players >= 1 ? input.multi : null;
  const cx = gekisouCtx(input);
  const battle = cx.battle;
  if (!multi || !battle || !battle.power || !replay) return null;
  const scope = Engine.comboScope(input);
  if (!scope) return null;
  const bt = Engine.battleRates(battle, Engine.gekisouRanks(multi), multi.justRate);
  const byScore = new Map();
  const keyOf = (sid) => cx.key + sid + "|" + Engine.gekisouKey(bt);
  const todo = scope.scoreIds.filter((sid) => {
    const e = comboShares.get(keyOf(sid));
    return !e || scope.keys.some((k) => !e.b.has(k));
  });
  // The rank as Simulate.comboBoostsWith takes it, with the chart's bonus percents for averaged ranks.
  const btOf = (sid) => ({ rank: bt.rank, ranks: bt.ranks, justRate: bt.justRate, percents: battle.byScore.get(sid).percents });
  let done = 0;
  const measured = new Set();
  const finish = (sid, entry) => {
    comboShares.set(keyOf(sid), entry);
    measured.add(sid);
    self.postMessage({ type: "progress", id, stage: "combo", done: ++done, total: todo.length });
  };
  const own = pool ? null : helperPool(todo.length);
  const helpers = pool || own;
  try {
    if (helpers && todo.length) {
      await helpers.run(
        todo.map((sid) => {
          const entry = comboShares.get(keyOf(sid));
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
    if (own) own.close();
  }
  const left = todo.filter((sid) => !measured.has(sid));
  const s = left.length ? await cx.session() : null;
  for (const sid of left) finish(sid, Simulate.comboBoosts(s, master, btOf(sid), sid, scope.keys, scope.support, scope.idle, comboShares.get(keyOf(sid))));
  for (const sid of scope.scoreIds) byScore.set(sid, comboShares.get(keyOf(sid)));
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
  const todo = scope.scoreIds.filter((sid) => !comboRanks.has(keyOf(sid)));
  let done = 0;
  const finish = (sid, out) => {
    comboRanks.set(keyOf(sid), { tl: { ranges: out.tl.ranges }, ranges: out.ranges });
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
    const left = todo.filter((sid) => !comboRanks.has(keyOf(sid)));
    const s = left.length ? await cx.session() : null;
    for (const sid of left) finish(sid, Simulate.comboRankChart(s, ctx, sid, opp));
  }
  const rows = own.length ? Simulate.comboContext(master, own, scope.support, scope.idle).countRows : new Map();
  const byScore = new Map();
  for (const sid of scope.scoreIds) {
    const e = comboRanks.get(keyOf(sid));
    byScore.set(sid, { tl: { rows, ranges: e.tl.ranges }, ranges: e.ranges });
  }
  return { players: scope.players, byScore };
}

// A public room's random song (multi without pickSong): decks by the mean over the songs.
const randomRoom = (input) => !!(input.mode === "normal" && input.multi && input.multi.players >= 1 && !input.multi.pickSong);

async function search(msg) {
  try {
    const started = Date.now();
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
      let snapError = null;
      try {
        ({ input: recIn } = await scoreInput(recIn, msg.id, false, null, true));
      } catch (err) {
        session = null;
        snapError = String((err && err.message) || err);
        console.warn("snap skill rates unavailable", err);
      }
      const recOut = Engine.search({ ...recIn, compareSongs: true, topK: 1 });
      if (recOut.error || !recOut.results.length) {
        self.postMessage({
          type: "result", id: msg.id, error: recOut.error || "no-charts", results: [], songs: [],
          skip: true, skipAuto: true, stats: { ...(recOut.stats || {}), ms: Date.now() - started },
        });
        return;
      }
      const cands = (recOut.songs && recOut.songs.length ? recOut.songs : recOut.results)
        .slice()
        .sort((a, b) => Engine.rankProgress(b.chart.thresholds, b.estScore) - Engine.rankProgress(a.chart.thresholds, a.estScore))
        .slice(0, 3);
      let recordDeck = cands[0];
      let maxAllPerfectRank = null;
      let meanAllPerfectRank = null;
      if (replay) {
        try {
          const s = await replaySession();
          const simCands = cands.map((cand) => {
            const members = cand.members.map((v) => ({ id: v.id, skillLevel: v.liveSkillLevel, gekisouSkillLevel: v.gekisouSkillLevel }));
            const snaps = cand.snaps.map((x) => (x ? { id: x.id, rank: x.rank } : null));
            const sim = simulateDeck(s, cand.chart.scoreId, cand.displayPower, members, snaps, null);
            const p = Engine.rewardModel({ ...recIn, objective: "points" }, cand.chart)(sim.scores, 0, 0);
            const rs = rankSummary(p.rankDist);
            const chanceAtLeast = rs.rankDist.filter((x) => x.rank >= rs.rank).reduce((a, x) => a + x.p, 0);
            const rate = (sim.mean * cand.accuracy) / cand.power;
            const nx = cand.chart.thresholds.filter(([r]) => r > rs.rank).sort((a, b) => a[0] - b[0])[0];
            return {
              ...cand, sim, ...rs, chanceAtLeast,
              nextRank: nx ? nx[0] : null,
              nextRankName: nx ? Engine.RANK_NAMES[nx[0]] || String(nx[0]) : null,
              nextNeedDisplayPower: nx && rate > 0 ? Math.ceil(nx[1] / rate) : null,
              maxAllPerfectRank: Engine.scoreRankOf(cand.chart.thresholds, sim.scores[sim.scores.length - 1]),
              meanAllPerfectRank: Engine.scoreRankOf(cand.chart.thresholds, sim.mean),
            };
          });
          simCands.sort((a, b) =>
            b.rank - a.rank ||
            b.chanceAtLeast - a.chanceAtLeast ||
            Engine.rankProgress(b.chart.thresholds, b.sim.mean * b.accuracy) - Engine.rankProgress(a.chart.thresholds, a.sim.mean * a.accuracy),
          );
          recordDeck = simCands[0];
          maxAllPerfectRank = recordDeck.maxAllPerfectRank;
          meanAllPerfectRank = recordDeck.meanAllPerfectRank;
        } catch (err) {
          session = null;
          console.warn("auto skip record simulation unavailable", err);
        }
      }
      const achievedRank = recordDeck.rank || 2;
      const effectiveRank = Math.max(3, achievedRank);
      const unplayedFallback = achievedRank < 3;
      const skipOut = Engine.searchSkip({ ...msg.input, master, event, skipRank: effectiveRank });
      self.postMessage({
        type: "result", id: msg.id, error: skipOut.error || null,
        results: (skipOut.results || []).map(slimResult),
        songs: [], rate: skipOut.rate, gekisou: null, random: false,
        skip: true, skipRank: effectiveRank, skipAuto: true, unplayedFallback,
        recordDeck: slimResult(recordDeck),
        maxAllPerfectRank, meanAllPerfectRank,
        stats: { ...skipOut.stats, ms: Date.now() - started },
        snapSkills: !!recIn.snapSkill, snapError, rewardError: null, replayedRewards: false, measuredSongs: null,
      });
      return;
    }
    let input = await engineInput(msg);
    let approx = [];
    let snapError = null;
    // Points and items in a challenge live or try live (its few songs) also take measured snap skill rates, in place of
    // roughSnapRate's estimate: the rank decides the payoff and decks sit within 1–3% of SS, where the estimate's error
    // (1.37× the replay on 怪物 EXPERT, 2026-11-07) showed an S deck as SS. Without them the search keeps the estimate.
    if (input.objective === "score" || input.mode === "challenge" || input.mode === "try") {
      try {
        ({ input, approx } = await scoreInput(input, msg.id, randomRoom(input)));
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
      ...input, replayPayoff: true, topK: Math.max(random ? SAVED_POOL : REPLAY_POOL, topK), compareSongs: input.compareSongs || smallScope,
      songTopK: smallScope ? REPLAY_POOL : 4, chartCandidateMargin: input.perMinute || smallScope ? 1 : 0.10,
    } : scoreReplay ? { ...input, topK: Math.max(REPLAY_POOL, topK) } : input;
    const out = Engine.search(opts);
    let rewardError = null;
    if (eventReplay && out.results.length) {
      try {
        Object.assign(out, await rerankRewards(input, out, msg.id));
      } catch (err) {
        session = null;
        rewardError = String((err && err.message) || err);
        console.warn("replay rewards unavailable", err);
      }
    }
    if (scoreReplay && out.results.length) {
      const cx = gekisouCtx(input);
      const s = await cx.session();
      for (const d of out.results) {
        const members = d.members.map((v) => ({ id: v.id, skillLevel: v.liveSkillLevel, gekisouSkillLevel: v.gekisouSkillLevel }));
        const gekisou = { ...out.gekisou, justBoost: Engine.deckJustBoost(d, out.gekisou.justRate) };
        d.sim = simulateDeck(s, d.chart.scoreId, d.displayPower, members, d.snaps.map((x) => (x ? { id: x.id, rank: x.rank } : null)), gekisou, cx.battle, d.rankModel);
      }
      const mean = (d) => (d.sim ? d.sim.mean * d.accuracy : d.estScore);
      out.results.sort((a, b) => mean(b) - mean(a));
    }
    const results = out.results.slice(0, topK).map(slimResult);
    const songs = (input.compareSongs ? out.songs || [] : []).map(slimResult).concat(approx.map((d) => ({ ...slim(d), approx: true })));
    self.postMessage({
      type: "result", id: msg.id, error: out.error || null, results, songs, rate: out.rate, gekisou: out.gekisou, random: !!out.random,
      stats: { ...out.stats, ms: Date.now() - started },
      snapSkills: !!input.snapSkill, snapError, rewardError, replayedRewards: !!out.replayedRewards,
      measuredSongs: input.snapSkill ? input.musicIds || null : null,
    });
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, message: String((err && err.stack) || err) });
  }
}

// Widen the estimate's candidate pool before replay. Replay orders can change the ranking inside it.
const REPLAY_POOL = 15;
// A repeated search can reuse the replay outcomes even if the user changes the reward target or boosts.
let rewardRuns = new Map();
const REWARD_RUN_LIMIT = 4096;
const gekisouOn = (input) => {
  const b = gekisouCtx(input).battle;
  return !!(input.mode === "normal" && input.multi && input.multi.players >= 1 && b && b.power);
};

// Seeds a chart with a LUCK range is played on (Simulate.luckSeeds): the mean of a strong LUCK deck is then within about
// 1% (8 seeds: 3%), for about 0.5 s more per deck.
const LUCK_SEEDS = 64;

function replayGekisou(scoreId, gekisou, bat, rank, seedCount) {
  if (!gekisou) return null;
  const b = bat && bat.byScore.get(scoreId);
  const seeds = b?.luck ? Simulate.luckSeeds(b.replaySeeds, seedCount) : [b?.seeds?.[0]?.seed || 0];
  const gk = Simulate.gekisouPlay(gekisou, b && b.percents, master.justTypes, seeds, rank);
  if (gekisou.justBoost && gekisou.justBoost.length) gk.justBoost = gekisou.justBoost;
  return gk;
}

// Simulate.orderScores of one deck; gekisou ({rank, ranks, justRate}, a search's, with the deck's `justBoost` when it has
// Just windows: Engine.deckJustBoost) plays with Gekisou on: a chart with a LUCK range on LUCK_SEEDS seeds, others on
// their first published seed (nothing else draws from the seed). `bat`: the Gekisou data of the live (gekisouCtx).
function simulateDeck(s, scoreId, power, members, snaps, gekisou, bat = battle, rank = null) {
  return Simulate.orderScores(s, scoreId, power, Simulate.performers(master, members, snaps), replayGekisou(scoreId, gekisou, bat, rank, LUCK_SEEDS));
}

function slimResult(d) {
  // Internal chart alternatives carry member/snap views and often duplicate decks sent elsewhere in the result.
  const { chartCandidates: _charts, ...result } = d;
  return slim(result);
}

function rankSummary(dist) {
  const rankDist = dist.map(([rank, chance]) => ({ rank, rankName: Engine.RANK_NAMES[rank] || String(rank), p: chance }));
  let rankChance = 0;
  const median = rankDist.find((r) => (rankChance += r.p) >= 0.5 - 1e-9) || rankDist[rankDist.length - 1];
  return { rank: median.rank, rankName: median.rankName, rankChance, rankDist };
}

function settleDeck(input, d, sim, pay) {
  const p = pay(sim.scores, d.pointBonus, d.itemBonus);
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

async function rerankRewards(input, out, id) {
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
  const tasks = decks.map((d) => {
    const sid = d.chart.scoreId;
    const members = d.members.map((v) => ({ id: v.id, skillLevel: v.liveSkillLevel, gekisouSkillLevel: v.gekisouSkillLevel }));
    const snaps = d.snaps.map((x) => x ? { id: x.id, rank: x.rank } : null);
    const gk = out.gekisou && { ...out.gekisou, justBoost: Engine.deckJustBoost(d, out.gekisou.justRate) };
    const samples = out.random ? (cx.battle?.byScore.get(sid)?.luck ? SHOW_RUNS : RANK_RUNS) : undefined;
    return {
      type: "rewardScores", patch: cx.patch, scoreId: sid, power: d.displayPower,
      perf: Simulate.performers(master, members, snaps), gekisou: replayGekisou(sid, gk, cx.battle, d.rankModel, samples || 120), samples,
    };
  });
  const sims = await replayRewardTasks(tasks, cx, id);
  const missing = sims.findIndex((sim) => !sim || !sim.scores?.length || !Number.isFinite(sim.mean) || !sim.scores.every(Number.isFinite));
  if (missing >= 0) throw new Error(`譜面 ${tasks[missing].scoreId} 缺少可用的回放分數`);
  const models = new Map();
  const scored = new Map([...candidates.keys()].map((key, i) => {
    const d = decks[i];
    const sid = d.chart.scoreId;
    if (!models.has(sid)) models.set(sid, Engine.rewardModel(input, d.chart));
    return [key, settleDeck(input, d, sims[i], models.get(sid))];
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
      return { songs, deck: {
        ...out.results[i], ...rankSummary([...dist].sort((a, b) => b[0] - a[0])),
        points: Math.round(mean("expectedPoints", "points")), items: Math.round(mean("expectedItems", "items")),
        cp: Math.round(10 * mean("expectedCp", "cp")) / 10, cpPoints: mean("cpPoints"), score: mean("score"),
      } };
    }).sort((a, b) => cmp(a.deck, b.deck));
    return { results: results.map((r) => r.deck), songs: results[0].songs, replayedRewards };
  }
  const ranked = [...scored.values()].sort(cmp);
  const seen = new Set();
  const results = ranked.filter((d) => {
    const id = d.members.map((v) => v.id).sort().join(",");
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  seen.clear();
  const songs = input.compareSongs ? ranked.filter((d) => {
    if (seen.has(d.chart.musicId)) return false;
    seen.add(d.chart.musicId);
    return true;
  }) : [];
  return { results, songs, replayedRewards };
}

async function replayRewardTasks(tasks, cx, id) {
  const cache = rewardRuns;
  const keys = tasks.map(({ scoreId, power, perf, gekisou, samples }) => JSON.stringify([cx.key, scoreId, power, perf, gekisou, samples]));
  const sims = keys.map((key) => {
    const sim = cache.get(key);
    if (sim) { cache.delete(key); cache.set(key, sim); }
    return sim;
  });
  const missing = keys.map((_, i) => i).filter((i) => !sims[i]);
  if (!missing.length) return sims;
  let done = 0;
  const report = () => self.postMessage({ type: "progress", id, stage: "rewards", done, total: missing.length });
  const finish = (i, sim) => {
    sims[i] = sim;
    if (sim) {
      cache.set(keys[i], sim);
      if (cache.size > REWARD_RUN_LIMIT) cache.delete(cache.keys().next().value);
    }
    done++;
    report();
  };
  report();
  const helpers = helperPool(missing.length);
  if (helpers) {
    try {
      await helpers.run(missing.map((i) => tasks[i]), (j, sim) => finish(missing[j], sim), () => {});
    } catch (err) {
      console.warn("replay rewards helpers failed", err);
    } finally {
      helpers.close();
    }
  }
  const left = missing.filter((i) => sims[i] === undefined);
  if (left.length) {
    const s = await cx.session();
    for (const i of left) {
      const t = tasks[i];
      finish(i, Simulate.rewardScores(s, t.scoreId, t.power, t.perf, t.gekisou, t.samples));
    }
  }
  return sims;
}

// Snap skill rates measured on the replay, "scoreId|gekisou" -> Map(Engine.snapSkillKey -> rate). Pairing keys do not
// depend on the roster, so they stay valid until the data is reloaded.
const snapRates = new Map();
// With every song allowed, a search without snap skills ranks the songs, each with a rough snap skill estimate for its
// best deck (Engine.roughSnapRate), and only those within SCORE_MARGIN of the best (at most SCORE_SONGS) are measured;
// the other songs keep that search's estimate. Snap skills add 6–9% and the songs' best scores are often within 1%.
const SCORE_SONGS = 10;
const SCORE_MARGIN = 0.97;

// The score objective's input with snap skill rates (Simulate.snapSkillRates on the charts Engine.scoreScope names), and
// the songs left unmeasured. `every`: every song is played (a public room's random song), on one chart each. Progress
// goes to the page as {type: "progress", id, stage: "rates", done, total}. `pool`: helpers (helperPool) to measure on, or
// null for helpers of its own.
async function scoreInput(base, id, every, pool = null, rankByProgress = false) {
  if (!replay) return { input: base, approx: [] };
  let input = base;
  let approx = [];
  const multi = base.mode === "normal" && base.multi && base.multi.players >= 1 ? base.multi : null;
  const cx = gekisouCtx(base);
  const battle = cx.battle;
  const gk = multi && battle && battle.power ? Engine.battleRates(battle, Engine.gekisouRanks(multi), multi.justRate) : null;
  if (!every && base.mode !== "challenge" && base.mode !== "try" && !(base.musicIds && base.musicIds.length)) {
    const pre = Engine.search({ ...base, compareSongs: true, topK: 1 });
    if (pre.error || !pre.songs.length) return { input: base, approx: [] };
    // The live skill weights of the live played (with Gekisou, at its rank and Just rate).
    const sw = gk ? { kinds: battle.kinds, byScore: gk.weights, noteRate: skillWeights && skillWeights.noteRate } : skillWeights;
    const rough = new Map(pre.songs.map((d) => [d, d.score * (1 + (Engine.roughSnapRate(master, d.members, d.snaps, d.chart.scoreId, sw) * d.accuracy) / d.scoreRate)]));
    let picked;
    if (rankByProgress) {
      const ranked = pre.songs.slice().sort((a, b) => Engine.rankProgress(b.chart.thresholds, rough.get(b)) - Engine.rankProgress(a.chart.thresholds, rough.get(a)));
      picked = ranked.slice(0, 5).map((d) => d.chart.musicId);
    } else {
      const ranked = pre.songs.slice().sort((a, b) => rough.get(b) - rough.get(a));
      const top = rough.get(ranked[0]);
      picked = ranked.filter((d) => rough.get(d) >= top * SCORE_MARGIN).slice(0, SCORE_SONGS).map((d) => d.chart.musicId);
    }
    input = { ...base, musicIds: picked };
    approx = pre.songs.filter((d) => !picked.includes(d.chart.musicId));
  }
  const gkKey = gk ? cx.key + Engine.gekisouKey(gk) : "solo";
  const scope = Engine.scoreScope(input, every ? (input.chartCandidateMargin || 0) : undefined);
  const todo = scope.scoreIds.map((sid) => {
    const k = sid + "|" + gkKey;
    if (!snapRates.has(k)) snapRates.set(k, new Map());
    const have = snapRates.get(k);
    return { sid, have, pairs: scope.pairs.filter((p) => p.keys.some((k) => !have.has(k))) };
  });
  const work = todo.filter((t) => t.pairs.length).map((t) => {
    const b = gk && battle.byScore.get(t.sid);
    const gekisou = gk ? Simulate.gekisouPlay(gk, b && b.percents, master.justTypes, b ? [b.seeds[0].seed] : [0]) : null;
    return { t, gekisou, jobs: Simulate.snapSkillJobs(master, t.pairs), done: 0 };
  });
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
    const helpers = pool || own;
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
    const left = work.filter((w) => w.t.pairs.some((p) => p.keys.some((k) => !w.t.have.has(k))));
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

// Helpers (simworker.js, a replay each) for snap skill rates and saved-deck simulations, a chart at a time each: the
// cores but one, at most 6. helperPool(n) starts up to n of them; null without workers here (Node) or for fewer than two.
const HELPERS = Math.max(1, Math.min(6, ((self.navigator && self.navigator.hardwareConcurrency) || 2) - 1));
function helperPool(n) {
  n = typeof Worker === "undefined" ? 0 : Math.min(HELPERS, n);
  if (n < 2) return null;
  const helpers = [];
  const failedHelpers = new Set();
  try {
    for (let i = 0; i < n; i++) helpers.push(new Worker("simworker.js"));
  } catch (err) {
    for (const h of helpers) h.terminate();
    console.warn("no helpers", err);
    return null;
  }
  return {
    // Sends each task (a simworker.js message) to the next free helper: onDone(k, out) with task k's reply,
    // onProgress(k, done) meanwhile. A helper's failure rejects, leaving the tasks not done to the caller.
    async run(tasks, onDone, onProgress, concurrency = helpers.length) {
      const active = helpers.filter((h) => !failedHelpers.has(h)).slice(0, concurrency);
      if (!active.length) throw new Error("no working helpers");
      let next = 0;
      let failed = false;
      const settled = await Promise.allSettled(active.map(async (h) => {
        while (!failed && next < tasks.length) {
          const k = next++;
          try {
            const out = await new Promise((resolve, reject) => {
              h.onmessage = (e) => {
                const m = e.data;
                if (m.type === "progress") onProgress(k, m.done);
                else if (m.type === "done") resolve(m.out);
                else reject(new Error(m.message));
              };
              h.onerror = (e) => reject(new Error(e.message || "simworker.js failed"));
              h.postMessage({ ...tasks[k], replay });
            });
            onDone(k, out);
          } catch (err) {
            failed = true;
            failedHelpers.add(h);
            h.terminate();
            throw err;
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
// by the mean over that type's songs: the search's best decks within SAVED_MARGIN of its best estimate (at most
// SAVED_POOL) are simulated on every song of the type and ranked by the simulated mean. For comparison, each song's own
// candidates and the best deck for every song alike are simulated too, including their nearby chart choices.
const SAVED_POOL = 8;
const SAVED_MARGIN = 0.95;
const SAVED_CHART_MARGIN = 0.10;
// Runs per deck and chart (Simulate.meanScore): five put every member at every position once. A chart with a LUCK range
// plays a new seed each run, the same seeds for every deck: one deck varies 10% from seed to seed but two decks' paired
// difference 0.3%, so RANK_RUNS rank them, and the scores shown take SHOW_RUNS (±3% on one song).
const RANK_RUNS = 5;
const SHOW_RUNS = 10;
// Exact replay samples shared by ranking, comparisons and subsequent calculations. The init message clears them
// when the master/replay changes; keys include the play assumptions, power and every performer effect. Bounded LRU.
const savedSamples = new Map();
const SAVED_SAMPLE_LIMIT = 4096;
const savedResults = new Map(); // last four complete, successfully simulated calculations

// 激奏舞台 also pays event pt, items and CP by the room's rank, as a normal multiplayer live (results/IMG_0153): the
// expected payoff of `deck` at the boosts set, from its replay outcomes on each selected chart. The opponents
// follow the same model as in an ordinary room. Shown only, decks are ranked by score. Null outside the event.
function arenaEventPay(input, deck, selected) {
  const b = Engine.deckEventBonus(master, input.event, input.player, deck.members, deck.snaps, input.now);
  if (!b || !selected.length) return null;
  const pin = { ...input, objective: "points" };
  const pays = selected.map(({ d, pay, samples }) => Engine.rewardModel(pin, d.chart)(samples || [pay.score], b.point, b.item));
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
    const t0 = Date.now();
    // Key the clock by playable chart IDs, rather than by the click's timestamp: a newly released song invalidates
    // the result immediately, while identical settings can reuse it. All other data are fixed until init clears us.
    let settings = { ...msg.input, master, now: new Date(msg.now) };
    if (settings.arena) settings = Engine.arenaInput(settings);
    const available = !settings.arena && battle && battle.power ? new Map([...perPower, ...[...battle.byScore.keys()].map((sid) => [sid, 1])]) : perPower;
    const chartIds = Engine.charts(master, available, settings).map((c) => c.scoreId);
    const resultKey = JSON.stringify([msg.eventId, msg.input, chartIds]);
    const cached = savedResults.get(resultKey);
    if (cached) {
      savedResults.delete(resultKey);
      savedResults.set(resultKey, cached);
      self.postMessage({ ...cached, id: msg.id, stats: { ms: Date.now() - t0, runs: 0, cached: true } });
      return;
    }
    helpers = replay ? helperPool(HELPERS) : null;
    let input = await engineInput(msg, helpers);
    input = { ...input, multi: { ...input.multi, pickSong: false }, chartCandidateMargin: SAVED_CHART_MARGIN };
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
      ...groups.map((g) => ({ musicIds: g.musicIds, compareSongs: false, topK: SAVED_POOL })),
      { musicIds: allIds, compareSongs: false, topK: 1 },
      { musicIds: allIds, multi: { ...input.multi, pickSong: true }, compareSongs: true, topK: 1, songTopK: SAVED_POOL },
    ];
    const searched = new Array(queries.length);
    let searchedCount = 0;
    const finishSearch = (i, out) => {
      searched[i] = out;
      progress("search", ++searchedCount, queries.length);
    };
    if (helpers) {
      const { master: _master, ...serialInput } = input;
      // The two whole-roster comparisons first. Each query keeps its full song scope for chart-dependent pruning.
      // Limit concurrent searches to two: all-card set buffers are large.
      const order = [groups.length + 1, groups.length, ...groups.map((_, i) => i)];
      try {
        await helpers.run(
          order.map((i) => ({ type: "search", master: { raw: master.t, lang: masterLang }, input: { ...serialInput, ...queries[i] } })),
          (k, out) => finishSearch(order[k], out),
          () => {},
          2,
        );
      } catch (err) {
        console.warn("search helpers failed", err);
      }
    }
    for (let i = 0; i < queries.length; i++) {
      if (!searched[i]) finishSearch(i, Engine.search({ ...input, ...queries[i] }));
    }
    const pools = groups.map((g, i) => {
      const out = searched[i];
      if (out.error || !out.results.length) return { ...g, error: out.error || "no-results", pool: [] };
      const top = out.results[0].score;
      const pool = out.results.map((deck, k) => ({ deck, perSong: out.perSong[k] })).filter((x) => x.deck.score >= top * SAVED_MARGIN);
      return { ...g, pool, gekisou: out.gekisou };
    });
    const allOut = searched[groups.length];
    const bestOut = searched[groups.length + 1];
    const bestBySong = new Map();
    for (const d of bestOut.songCandidates || bestOut.songs || []) {
      const id = d.chart.musicId;
      if (!bestBySong.has(id)) bestBySong.set(id, []);
      bestBySong.get(id).push(d);
    }
    for (const [id, list] of bestBySong) {
      const top = Math.max(...list.map((d) => d.score));
      bestBySong.set(id, list.filter((d) => d.score >= top * SAVED_MARGIN));
    }
    const gkOut = allOut.gekisou || (pools.find((p) => p.gekisou) || {}).gekisou || null;

    // Simulation: use the mean for score, and settle individual outcomes for event rewards.
    const sim = replay && gkOut ? await cx.session() : null;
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
    const runners = new Map();
    const runnerOf = (sid, boost = []) => {
      const key = sid + "|" + JSON.stringify(boost);
      if (!runners.has(key)) runners.set(key, Simulate.chartRunner(sim, sid, gkRun(sid, boost)));
      return runners.get(key);
    };
    const luckOf = (sid) => !!(gb.byScore.get(sid) || {}).luck;
    const seedsOf = (sid) => {
      const b = gb.byScore.get(sid);
      return !b ? [0] : b.luck ? Simulate.luckSeeds(b.replaySeeds, SHOW_RUNS) : [b.seeds[0].seed];
    };
    const perfOf = (d) => Simulate.performers(
      master,
      d.members.map((v) => ({ id: v.id, skillLevel: v.liveSkillLevel, gekisouSkillLevel: v.gekisouSkillLevel })),
      d.snaps.map((x) => (x ? { id: x.id, rank: x.rank } : null)),
    );
    let runs = 0;
    let runsTotal = 0;
    // Individual runs of per-song decks, reqs [{d, n}]: over `n` runs (5 off LUCK charts), reusing cached prefixes.
    // On the helpers one task per chart and JUST profile, else here.
    const simulateAll = async (reqs) => {
      runsTotal += reqs.reduce((n, r) => n + runsFor(r.d.chart.scoreId, r.n), 0);
      const items = reqs.map((r) => {
        const sid = r.d.chart.scoreId;
        return { ...r, sid, total: runsFor(sid, r.n) };
      });
      const unique = new Map();
      let requested = 0;
      for (const it of items) {
        requested += it.total;
        const perf = perfOf(it.d);
        const boost = boostOf(it.d);
        const key = JSON.stringify([cx.key, gkOut, it.sid, it.d.displayPower, perf, boost, rankOf(it.sid)]);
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
      runsTotal -= requested - jobs.reduce((n, it) => n + it.total - it.from, 0);
      const bySid = new Map(); // chart and boost -> jobs
      jobs.forEach((it) => {
        const k = it.sid + "|" + JSON.stringify(it.boost);
        if (!bySid.has(k)) bySid.set(k, []);
        bySid.get(k).push(it);
      });
      const tasks = [...bySid.values()].map((js) => [js[0].sid, js]);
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
            tasks.map(([sid, js]) => ({
              type: "samples", scoreId: sid, gekisou: gkRun(sid, js[0].boost), patch: cx.patch,
              items: js.map((it) => ({ power: it.power, perf: it.perf, seeds: seedsOf(sid), total: it.total, from: it.from })),
            })),
            (k, out) => {
              tasks[k][1].forEach((it, t) => it.scores.push(...out[t]));
              busy[k] = 0;
              for (const it of tasks[k][1]) runs += it.total - it.from;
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
      const sid = d.chart.scoreId;
      if (!models.has(sid)) models.set(sid, Engine.rewardModel(input, d.chart));
      const p = models.get(sid)(samples, d.pointBonus, d.itemBonus);
      return { value: p.sc, score, samples, points: p.points, items: p.items, cp: p.cp, rankDist: p.rankDist };
    };
    const runsFor = (sid, n) => (luckOf(sid) ? n : RANK_RUNS);
    // Without the replay: the search's estimate (all Perfect for `score`).
    const estOf = (d) => ({ value: d.score, score: d.estScore / (d.accuracy || 1), points: d.points, items: d.items, cp: d.cp });
    const choices = (d) => d.chartCandidates || [d];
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

    // Rank each group's pool by the simulated mean over the group's songs (the estimate without the replay).
    const live = pools.filter((p) => p.pool.length);
    const first = await rankChoices(live.flatMap((p) => p.pool.flatMap((x) => x.perSong.map(choices))), RANK_RUNS);
    let q = 0;
    for (const p of live) {
      for (const x of p.pool) {
        x.vals = x.perSong.map(() => first[q++][0].pay);
        x.mean = x.vals.reduce((a, v) => a + v.value, 0) / x.vals.length;
      }
      p.order = p.pool.slice().sort((a, b) => b.mean - a.mean);
    }
    // Then on SHOW_RUNS: the winners, each song's own best deck and one deck for every song, on the same seeds.
    const allPer = allOut.results && allOut.results.length ? allOut.perSong[0] : [];
    const allBySong = new Map(allPer.map((d) => [d.chart.musicId, d]));
    const winningSongs = live.flatMap((p) => p.order[0].perSong);
    // Include the saved and universal formations even if the estimate excluded them. Their same charts and samples
    // participate in the final comparison, so the displayed best can never be worse than either included formation.
    const bestLists = winningSongs.map((d) => [
      ...(bestBySong.get(d.chart.musicId) || []), d, allBySong.get(d.chart.musicId),
    ].filter(Boolean).flatMap(choices));
    const second = await rankChoices([
      ...winningSongs.map(choices), ...bestLists, ...allPer.map(choices),
    ], SHOW_RUNS);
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
      runs: { rank: RANK_RUNS, show: SHOW_RUNS }, stats: { ms: Date.now() - t0, runs },
    };
    if (sim && !snapError && !input.prepareFailed && pools.every((p) => !p.error)) {
      savedResults.set(resultKey, result);
      if (savedResults.size > 4) savedResults.delete(savedResults.keys().next().value);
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
    const out = [];
    for (const d of msg.decks) {
      const cx = gekisouCtx(d);
      out.push(simulateDeck(await cx.session(), d.scoreId, d.power, d.members, d.snaps, d.gekisou, cx.battle, d.rankModel));
    }
    self.postMessage({ type: "sim", id: msg.id, out });
  } catch (err) {
    session = null;
    self.postMessage({ type: "error", id: msg.id, message: String((err && err.message) || err) });
  }
}
