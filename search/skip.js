// Shared by the browser, workers and Node. engine.js supplies the dependencies.
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory;
  else root.createSkipSearch = factory;
})(typeof self !== "undefined" ? self : this, function (deps) {
  "use strict";
  const {
    LEADER_SLOT, RANK_NAMES, rosterViews, eventHasChallenge, accumulate, leaderBonuses, pctOf,
    memberBase, slotF, slotG, scoreRankOf, rankProgress, payoff, boostRate, eventPoints,
    eventItems, snapStates, pickToSnaps, rewardModel,
  } = deps;

  /**
   * Exact search for Live Skip (Ver.1.2.0+): rewards come from the song's highest historical score rank and the active
   * deck's event bonuses alone (deck power never affects skip rewards, only breaks ties). A try song (試煉樂曲) can be
   * skipped too and pays like a normal live (results/IMG_0199–0204: SS, 10 LB, 61781 pt / 76950 items); mode "try"
   * keeps the parameter bonus in the power that breaks ties and earns no CP, as a played try live.
   */
  function searchSkip(input) {
    const t0 = Date.now();
    const m = input.master;
    const event = input.event;
    if (!event) return { error: "no-event", results: [] };
    const mode = input.mode === "challenge" || input.mode === "try" ? input.mode : "normal";
    const skipRank = Math.min(7, Math.max(2, Math.round(Number(input.skipRank) || 7)));
    const topK = Math.max(1, input.topK || 5);
    const { members, snaps: snapsAll, ctx } = rosterViews(input, mode);

    const pay = payoff(m, event, mode);
    const rate = boostRate(m, mode, input.boosts || 0);
    const cpValue = mode === "normal" && eventHasChallenge(event) ? input.cpValue || 0 : 0;
    const W = input.objective === "items" ? { point: 1, item: 1e6 } : { point: 1e6, item: 1 };
    const ptVal = pay.points.get(skipRank) || 0;
    const itCnt = pay.items.get(skipRank) || 0;
    const cp = (pay.cp.get(skipRank) || 0) * rate;
    const cpPoints = cp * cpValue;

    // Leader skill percentage upper bounds per stat for tie-breaking power.
    const maxLP = [0, 0, 0];
    for (const L of members) {
      const acc = [0, 0, 0];
      for (const e of m.leaderEffects.get(L.leaderSkillId + ":" + L.leaderSkillLevel) || []) {
        let n = 1;
        const cum = (e._skillEffectType & ~3) === 1500 && m.cumulative.get(e._skillCumulativeConditionID);
        if (cum) n = Math.max(1, cum._maxCumulativeCount < 1 ? 5 : Math.min(5, cum._maxCumulativeCount));
        accumulate(e._skillEffectType, Math.max(0, e._effectValue) * n, acc);
      }
      for (let i = 0; i < 3; i++) if (acc[i] > maxLP[i]) maxLP[i] = acc[i];
    }

    // Pre-filter snaps by exact global 5-dominance and sort highest bonus first.
    const snapMeta = snapsAll.map((s) => {
      const eb = ctx.snapBonus.get(s);
      let minG = Infinity;
      let maxG = 0;
      for (const v of members) {
        const g = slotG(m, v, s, ctx);
        if (g < minG) minG = g;
        if (g > maxG) maxG = g;
      }
      if (!members.length) minG = 0;
      return { s, pt: eb.point, it: eb.item, w: eb.point * W.point + eb.item * W.item, minG, maxG };
    });
    snapMeta.sort((a, b) => b.w - a.w || b.maxG - a.maxG || a.s.id - b.s.id);
    const eligSnapMeta = snapMeta.filter((a, j) => {
      let dom = 0;
      for (let k = 0; k < snapMeta.length && dom < 5; k++) {
        if (k === j) continue;
        const b = snapMeta[k];
        if (b.pt >= a.pt && b.it >= a.it && b.minG >= a.maxG && (k < j || !(a.pt >= b.pt && a.it >= b.it && a.minG >= b.maxG))) dom++;
      }
      return dom < 5;
    });
    const snaps = eligSnapMeta.map((x) => x.s);
    const snapPoint = eligSnapMeta.map((x) => x.pt);
    const snapItem = eligSnapMeta.map((x) => x.it);
    const topSum = (arr) => [...arr].sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + Math.max(0, b), 0);
    const maxSnapPt = topSum(snapPoint);
    const maxSnapIt = topSum(snapItem);
    const maxSnapW = topSum(eligSnapMeta.map((x) => x.w));

    // Member per-card upper bounds & exact same-character dominance pruning.
    const memMeta = new Map();
    const Gm = new Map();
    for (const v of members) {
      const eb = ctx.memberBonus.get(v);
      const b = memberBase(m, v, ctx);
      const fNo = slotF(m, v, [0, 0, 0], null, ctx);
      const maxF = fNo + pctOf(b[0], maxLP[0]) + pctOf(b[1], maxLP[1]) + pctOf(b[2], maxLP[2]);
      const gRow = snaps.map((s) => slotG(m, v, s, ctx));
      Gm.set(v, gRow);
      const bestG = gRow.length ? Math.max(0, ...gRow) : 0;
      memMeta.set(v, {
        v, pt: eb.point, it: eb.item, w: eb.point * W.point + eb.item * W.item,
        fNo, powUB: maxF + bestG, b,
      });
    }
    const byChar = new Map();
    for (const v of members) {
      if (!byChar.has(v.characterId)) byChar.set(v.characterId, []);
      byChar.get(v.characterId).push(v);
    }
    if (byChar.size < 5) return { error: "not-enough-characters", results: [] };

    const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
    const leaderAsGood = (b, a) => b.leaderSkillId === a.leaderSkillId && b.leaderSkillLevel >= a.leaderSkillLevel;
    const dominates = (b, a) => {
      const ma = memMeta.get(a);
      const mb = memMeta.get(b);
      if (mb.pt < ma.pt || mb.it < ma.it || b.cardType !== a.cardType || !sameList(b.tags, a.tags) || !leaderAsGood(b, a)) return false;
      // These categories can change which members receive a leader bonus.
      if (!sameList(b.liveSkillCategories, a.liveSkillCategories) || !sameList(b.gekisouSkillCategories, a.gekisouSkillCategories) ||
          b.gekisouMissionType !== a.gekisouMissionType) return false;
      if (mb.b.some((x, i) => x < ma.b[i]) || b.bandItemPct.some((x, i) => x < a.bandItemPct[i])) return false;
      const gt = mb.pt > ma.pt || mb.it > ma.it || mb.b.some((x, i) => x > ma.b[i]) ||
        b.bandItemPct.some((x, i) => x > a.bandItemPct[i]) || b.leaderSkillLevel > a.leaderSkillLevel;
      return gt || b.id < a.id;
    };

    const groups = [];
    for (const list of byChar.values()) {
      const kept = list.filter((a) => !list.some((b) => b !== a && dominates(b, a))).map((v) => memMeta.get(v));
      kept.sort((a, b) => b.w - a.w || b.powUB - a.powUB || a.v.id - b.v.id);
      groups.push({
        cards: kept,
        maxPt: Math.max(...kept.map((x) => x.pt)),
        maxIt: Math.max(...kept.map((x) => x.it)),
        maxW: Math.max(...kept.map((x) => x.w)),
        maxPow: Math.max(...kept.map((x) => x.powUB)),
      });
    }
    groups.sort((a, b) => b.maxW - a.maxW || b.maxPow - a.maxPow);

    const G = groups.length;
    const suffixTop = (field) => {
      const tbl = Array.from({ length: G + 1 }, () => new Float64Array(6));
      for (let i = G - 1; i >= 0; i--) {
        const vals = groups.slice(i).map((g) => g[field]).sort((a, b) => b - a);
        for (let k = 1; k <= 5; k++) tbl[i][k] = vals.slice(0, k).reduce((a, b) => a + b, 0);
      }
      return tbl;
    };
    const sufPt = suffixTop("maxPt");
    const sufIt = suffixTop("maxIt");
    const sufW = suffixTop("maxW");
    const sufPow = suffixTop("maxPow");

    const snapSlotCache = new WeakMap();
    const chosen = new Array(5);
    const best = [];
    let evaluated = 0;

    const cmpDeck = (a, b) => b.score - a.score || b.bonusW - a.bonusW || b.power - a.power;
    const evalLeaf = () => {
      evaluated++;
      const vs = chosen.map((c) => c.v);
      let bestF = -1;
      let bestL = 0;
      for (let L = 0; L < 5; L++) {
        const order = vs.slice();
        [order[L], order[LEADER_SLOT]] = [order[LEADER_SLOT], order[L]];
        const lead = leaderBonuses(m, order, LEADER_SLOT, null);
        let f = 0;
        for (let i = 0; i < 5; i++) f += slotF(m, order[i], lead[i], null, ctx);
        if (f > bestF) {
          bestF = f;
          bestL = L;
        }
      }
      const order = vs.slice();
      [order[bestL], order[LEADER_SLOT]] = [order[LEADER_SLOT], order[bestL]];
      const states = snapStates(order.map((v) => Gm.get(v)), snapPoint, snapItem, snaps.length, null, snapSlotCache, null);
      let memPt = 0;
      let memIt = 0;
      for (let i = 0; i < 5; i++) {
        memPt += chosen[i].pt;
        memIt += chosen[i].it;
      }
      let win = null;
      for (const st of states) {
        const pb = memPt + st.pt;
        const ib = memIt + st.it;
        const points = eventPoints(pb, rate, ptVal);
        const items = eventItems(itCnt, ib, rate);
        const sc = (points + cpPoints) * W.point + items * W.item;
        const bonusW = pb * W.point + ib * W.item;
        const power = bestF + st.power;
        if (!win || sc > win.score || (sc === win.score && (bonusW > win.bonusW || (bonusW === win.bonusW && power > win.power)))) {
          win = { st, pb, ib, points, items, score: sc, bonusW, power };
        }
      }
      const snapObjs = pickToSnaps(win.st.pick).map((j) => (j === null ? null : snaps[j]));
      const deck = {
        members: order,
        snaps: snapObjs,
        power: win.power,
        displayPower: Math.floor(win.power),
        pointBonus: win.pb,
        itemBonus: win.ib,
        rank: skipRank,
        rankName: RANK_NAMES[skipRank] || String(skipRank),
        points: win.points,
        items: win.items,
        cp: Math.round(cp),
        cpPoints,
        score: win.score,
        bonusW: win.bonusW,
        chart: null,
        skip: true,
        estScore: 0,
        baseScore: 0,
        accuracy: 1,
      };
      best.push(deck);
      best.sort(cmpDeck);
      if (best.length > topK) best.length = topK;
    };

    const dfs = (ci, k, curPt, curIt, curW, curPow) => {
      if (k === 5) {
        evalLeaf();
        return;
      }
      const rem = 5 - k;
      if (ci + rem > G) return;
      if (best.length === topK) {
        const worst = best[topK - 1];
        const ubPt = curPt + sufPt[ci][rem] + maxSnapPt;
        const ubIt = curIt + sufIt[ci][rem] + maxSnapIt;
        const ubSc = (eventPoints(ubPt, rate, ptVal) + cpPoints) * W.point + eventItems(itCnt, ubIt, rate) * W.item;
        if (ubSc < worst.score) return;
        if (ubSc === worst.score) {
          const ubBw = curW + sufW[ci][rem] + maxSnapW;
          if (ubBw < worst.bonusW) return;
          if (ubBw === worst.bonusW && curPow + sufPow[ci][rem] <= worst.power) return;
        }
      }
      const grp = groups[ci];
      for (const c of grp.cards) {
        chosen[k] = c;
        dfs(ci + 1, k + 1, curPt + c.pt, curIt + c.it, curW + c.w, curPow + c.powUB);
      }
      if (ci + 1 + rem <= G) dfs(ci + 1, k, curPt, curIt, curW, curPow);
    };
    dfs(0, 0, 0, 0, 0, 0);

    return {
      results: best,
      songs: [],
      rate,
      payoff: pay,
      ctx,
      skip: true,
      skipRank,
      stats: { sets: evaluated, ms: Date.now() - t0 },
    };
  }

  /**
   * Choose a record team by its highest modeled rank, then by the chance of reaching it in one play.
   * Keep the median as a separate payoff, and show the unplayed C reward only as a conditional result.
   */
  function searchAutoSkip(input, candidates, simulations = []) {
    // A skip record uses the solo thresholds, even if the caller was
    // previously comparing multiplayer rooms.
    const solo = { ...input, multi: null };
    let recordDeck = null;
    let bestProgress = -Infinity;
    for (const [i, candidate] of candidates.entries()) {
      const { chart, accuracy, power } = candidate;
      const replay = simulations[i];
      const sim = replay?.scores?.length && Number.isFinite(replay.mean) && replay.scores.every(Number.isFinite) ? replay : null;
      const estimated = candidate.estScore / (accuracy || 1);
      const { rankDist } = rewardModel(solo, chart, candidate.breakLimit)(sim ? sim.scores : [estimated], 0, 0, candidate.greatScale);
      const [rank, rankChance] = rankDist.find(([, p]) => p > 1e-9) || rankDist[0];
      const meanScore = sim ? sim.mean * accuracy : candidate.estScore;
      const progress = rankProgress(chart.thresholds, meanScore);
      const chanceDiff = recordDeck ? rankChance - recordDeck.rankChance : 0;
      if (recordDeck && (rank < recordDeck.rank || (rank === recordDeck.rank &&
        (chanceDiff < -1e-9 || (Math.abs(chanceDiff) <= 1e-9 && progress <= bestProgress))))) continue;

      let cumulative = 0;
      const [medianRank] = rankDist.find(([, p]) => (cumulative += p) >= 0.5 - 1e-9) || rankDist.at(-1);
      const next = chart.thresholds.find(([r]) => r > rank);
      recordDeck = {
        ...candidate, sim, rank, rankName: RANK_NAMES[rank], rankChance, medianRank,
        nextRankName: next ? RANK_NAMES[next[0]] : null,
        nextNeedDisplayPower: next && meanScore > 0 ? Math.ceil((next[1] * power) / meanScore) : null,
        allPerfectRank: sim ? scoreRankOf(chart.thresholds, sim.scores.at(-1)) : null,
      };
      bestProgress = progress;
    }
    if (!recordDeck) return { error: "no-charts", results: [], songs: [], skip: true, skipAuto: true };

    const out = searchSkip({ ...input, skipRank: recordDeck.rank });
    const bestAt = (rank) => searchSkip({ ...input, skipRank: rank, topK: 1 }).results[0];
    const payoffAt = (rank) => {
      const deck = rank === out.skipRank ? out.results[0] : bestAt(rank);
      return deck ? { points: deck.points, items: deck.items, cp: deck.cp } : null;
    };
    return {
      ...out, skipAuto: true, recordDeck,
      recordSongCount: new Set(candidates.map((d) => d.chart.musicId)).size,
      medianSkip: recordDeck.medianRank < recordDeck.rank ? payoffAt(recordDeck.medianRank) : null,
      unplayedSkip: recordDeck.medianRank < 3 ? payoffAt(3) : null,
    };
  }

  return { searchSkip, searchAutoSkip };
});
