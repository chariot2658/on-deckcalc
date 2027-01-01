// Page side of the search and replay protocol. A profile change invalidates
// both pending requests and the associated per-deck preview cache.
function createWorkerClient(state, Engine) {
  "use strict";

  // Requests to the worker by id: search and simulate replies may interleave.
  const pending = new Map();
  let workerSeq = 0;
  let rejectReady = null;
  async function workerCall(msg, onProgress) {
    const worker = state.worker;
    if (!worker) throw new Error("背景計算無法使用，請重新整理頁面再試。");
    if (rejectReady) await state.workerReady;
    if (worker !== state.worker) throw workerRestarted;
    return new Promise((resolve, reject) => {
      const id = ++workerSeq;
      pending.set(id, { resolve, reject, onProgress });
      try {
        worker.postMessage({ ...msg, id });
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
  }

  const workerRestarted = new Error("背景計算已重新啟動，請重新計算。");
  function stopWorker(error = workerRestarted) {
    const worker = state.worker;
    state.worker = null;
    worker?.terminate();
    state.simCache.clear();
    rejectReady?.(error);
    rejectReady = null;
    state.workerReady = null;
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  }

  function startWorker(raw, lang) {
    stopWorker();
    const slim = {};
    for (const k of Object.keys(raw)) if (k !== "MasterText") slim[k] = raw[k];
    const sw = state.skillWeights;
    try {
      const worker = state.worker = new Worker("worker.js");
      state.workerReady = new Promise((resolve, reject) => {
        rejectReady = reject;
        worker.onmessage = (e) => {
          if (worker !== state.worker) return;
          const d = e.data;
          if (d.type === "ready") {
            rejectReady = null;
            return resolve();
          }
          if (d.type === "error" && d.id == null) return worker.onerror(new Error(d.message));
          const p = pending.get(d.id);
          if (!p) return;
          if (d.type === "progress") {
            if (p.onProgress) p.onProgress(d.done, d.total, d.stage, d.groups);
            return;
          }
          pending.delete(d.id);
          if (d.type === "error") p.reject(new Error(d.message));
          else p.resolve(d);
        };
        worker.onerror = worker.onmessageerror = (e) => {
          const error = new Error(e.message || "背景計算失敗，請重新整理頁面再試。");
          if (worker === state.worker) stopWorker(error);
        };
      });
      state.workerReady.catch((err) => {
        if (err !== workerRestarted) console.warn("worker unavailable", err);
      });
      state.worker.postMessage({
        type: "init", raw: slim, lang, perPower: [...state.perPower], lengths: [...state.lengths], replay: state.replay, battle: state.battle,
        skillWeights: sw ? { kinds: sw.kinds, byScore: [...sw.byScore].map(([k, w]) => [k, Array.from(w)]), noteRate: [...sw.noteRate], windows: [...sw.windows] } : null,
      });
    } catch (e) {
      console.warn("worker unavailable, searching on the main thread", e);
      stopWorker();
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
          skip: false, musicIds: null, compareSongs: true, topK: 1, songTopK: Engine.searchBudget(input.searchMode).recordPool,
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
          recordDeck: out.recordDeck ? Engine.plainDeck(out.recordDeck) : null, medianSkip: out.medianSkip, unplayedSkip: out.unplayedSkip,
          results: out.results.map(Engine.plainDeck), songs: [],
        };
      }
      const out = Engine.search({ ...input, master: state.master, event, perPowerByScore: state.perPower, skillWeights: state.skillWeights, battle: state.battle, lengthByScore: state.lengths, now: new Date(now) });
      return { error: out.error, stats: out.stats, rate: out.rate, gekisou: out.gekisou, random: !!out.random, results: out.results.map(Engine.plainDeck), songs: (out.songs || []).map(Engine.plainDeck) };
    }
    return workerCall({ type: "search", eventId, input, now }, onProgress);
  }

  // Saved decks for a public room (worker only: they are ranked by the simulation).
  async function runSaved(input, eventId, onProgress) {
    if (!state.worker) throw new Error("預存隊伍要在背景執行緒（Web Worker）計算，這個瀏覽器無法使用");
    return workerCall({ type: "saved", eventId, input, now: Date.now() }, onProgress);
  }

  // The simulated order scores of decks (worker only), cached per deck and chart. `gekisou` ({rank, justRate}, from a
  // multiplayer search) plays with Gekisou on, and with the deck's Just windows (Engine.deckJustBoost).
  async function simulateDecks(decks, gekisou, arena, searchMode) {
    if (!state.worker || !state.replay) return decks.map(() => null);
    const worker = state.worker;
    await state.workerReady;
    if (worker !== state.worker) return decks.map(() => null);
    const reqs = decks.map((d) => ({
      scoreId: d.chart.scoreId,
      searchMode: gekisou ? searchMode : undefined,
      power: d.displayPower,
      members: d.members.map((v) => ({ id: v.id, skillLevel: v.skillLevel || 1, gekisouSkillLevel: v.gekisouSkillLevel || 1 })),
      snaps: d.snaps.map((x) => (x ? { id: x.id, rank: x.rank || 1 } : null)),
      gekisou: gekisou ? { ...gekisou, justBoost: Engine.deckJustBoost(d, gekisou.justRate) } : null,
      arena: arena ? { missions: arena.missions } : null,
      rankModel: d.rankModel || null,
    }));
    const keys = reqs.map((r) => JSON.stringify(r));
    const cache = state.simCache;
    const ready = new Map();
    const missing = new Map();
    keys.forEach((key, i) => {
      const existing = cache.get(key);
      if (existing) {
        ready.set(key, existing);
        cache.delete(key);
        cache.set(key, existing);
      } else missing.set(key, reqs[i]);
    });
    if (missing.size) {
      const batch = workerCall({ type: "simulate", decks: [...missing.values()] });
      // Remember promises before yielding so concurrent views share the same batch.
      [...missing.keys()].forEach((key, i) => {
        const pending = batch.then((res) => res.out[i]);
        ready.set(key, pending);
        cache.set(key, pending);
        const retry = () => { if (cache.get(key) === pending) cache.delete(key); };
        pending.then((sim) => { if (!sim) retry(); }, retry);
        if (cache.size > 256) cache.delete(cache.keys().next().value);
      });
    }
    return Promise.all(keys.map((key) => ready.get(key)));
  }

  return { startWorker, stopWorker, workerCall, runSearch, runSaved, simulateDecks };
}
