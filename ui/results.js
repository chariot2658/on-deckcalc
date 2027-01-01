// Render one calculation snapshot. Sorting and the selected song are local to the view.
function createResultView(deps) {
  "use strict";
  const {
    $, esc, fmt, pct, DIFF_NAMES, RANK_LABEL, state, saveSettings, cardName, memberTitle, snapTitle, bandName,
    musicTitle, typeDot, cardBonus, simulateDecks, wan, searchHint, arenaTypeText, arenaMissionText, arenaTierNames,
    clamp, mmss, GEKISOU_TYPES,
  } = deps;
  const compare = createDeckComparison(deps);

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
        const p = Engine.rewardModel(input, d.chart, d.breakLimit)(d.samples || [d.score], d.pb, d.ib, d.greatScale);
        v += out.input.objective === "items" ? p.items : p.points + p.cp * (input.cpValue || 0);
      }
      return v / Math.max(1, decks.length);
    });
  }
  const othersLine = (out, vals) =>
    `對手強弱的影響：其他人平均 ${SHOW_OTHERS.map(wan).join("／")} 時約 ${vals.map((v) => fmt(Math.round(v))).join("／")} ${out.input.objective === "items" ? "道具" : "pt"}`;

  // One deck's slots: each member (the leader in slot 2) and its snap, with their event bonuses outside the score
  // objective.
  function slotsHtml(d, scoreMode, out) {
    const s = out.settings;
    const event = state.master.events.get(out.eventId);
    const m = state.master;
    return d.members
      .map((v, k) => {
        const c = m.memberCards.get(v.id);
        const sn = d.snaps[k];
        const sc = sn ? m.snaps.get(sn.id) : null;
        const b = cardBonus("member", v.id, v, event);
        const sb = sn ? cardBonus("snap", sn.id, sn, event) : null;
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

  // The saved-song ranking is based on matched samples, not the preliminary
  // search estimate. Leave the estimate available for the skill breakdown.
  function displayDeck(d, out) {
    if (!d.simPay || out.input.objective === "score") return d;
    const v = compare.outcome(d, out);
    return {
      ...d, rank: v.rank, rankName: RANK_LABEL[v.rank] || d.rankName, rankDist: v.dist,
      points: Math.round(v.points), items: Math.round(v.items), cp: Math.round(v.cp * 10) / 10,
      cpPoints: v.cpPoints, expectedPoints: v.points, expectedItems: v.items, expectedCp: v.cp,
    };
  }

  function scoreParts(d, delta) {
    return skillParts(d, true) + (delta
      ? `，回放與估分差 ${delta > 0 ? "+" : ""}${fmt(delta)}` : "");
  }

  // One deck and its five slots. The key locates its simulation line in the DOM.
  function deckCard(d, label, key, unit, out) {
    d = displayDeck(d, out);
    const multi = out.input.multi;
    const scoreMode = out.input.objective === "score";
    const slots = slotsHtml(d, scoreMode, out);
    const totals = compare.outcome(d, out);
    // Use the same sample set as the ranking, even if another preview has been requested.
    const shown = totals.shown;
    const head = scoreMode
      ? `${multi ? "" : `<div class="rank-badge" title="${d.medianRank !== undefined ? "開紀錄的目標評級" : "這個分數在該曲的評級"}">${esc(d.rankName)}</div>`}
        <div><div class="big">預估${out.gekisou ? "激奏" : ""}分數 <span class="points">${fmt(shown)}</span></div>
          <div class="small">${scoreParts(d, totals.correction)}</div>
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
            out.cpPlan && totals.cp
              ? `<div class="small">CP 換算約 ${fmt(Math.round(totals.cpPoints))} pt，合計約 <b class="points">${fmt(Math.round(totals.points + totals.cpPoints))} pt</b></div>`
              : ""
          }
          ${
            d.minutes
              ? `<div class="small">每分鐘約 <b>${fmt(Math.round(totals.value))} ${
                  out.input.objective === "items" ? "道具" : "pt"
                }</b>（一場約 ${mmss(d.minutes * 60)}，含載入＋結算 ${fmt(out.input.perMinute.overhead)} 秒）</div>`
              : ""
          }
          <div class="muted small">${esc(label)} · ${unit} · 點數加成 +${pct(d.pointBonus)} · 道具加成 +${pct(d.itemBonus)}</div></div>`}
        <div style="margin-left:auto;text-align:right">${d.skip ? skipSide(d, out) : d.random ? randomSide(d, out) : scoreMode ? scoreSide(d, key, out) : chartSide(d, key, out)}</div>
      </div>
      ${d.breakLimit ? `<div class="small good">BAD／MISS 轉 GOOD 最多 ${d.breakLimit} 次，估計每場少斷 ${Math.min(d.breakLimit, out.input.accuracy.breaks)} 次 combo，基礎分數約多 ${fmt(d.breakScore)} 分。</div>` : ""}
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
    if (out.saved && d.simPay) {
      const { shown } = compare.outcome(d, out);
      return `<div><b>${esc(musicTitle(d.chart.musicId))}</b> ${DIFF_NAMES[d.chart.difficulty]} Lv${d.chart.level}</div>
        <div class="small">綜合力 <b>${fmt(d.displayPower)}</b> · ${out.simulated ? "回放" : "預估"}平均 ${fmt(shown)} 分</div>
        <div class="small muted">搜尋估分 ${fmt(d.estScore)}${skillParts(d)}</div>
        ${state.worker && state.replay ? `<div class="small sim" data-sim="${key}">模擬中…</div>` : ""}`;
    }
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
      ${auto ? `<div class="small muted">${othersLine(out, payoffByOthers(out, [{ chart: d.chart, score: d.estScore / (d.accuracy || 1), samples: d.sim?.scores, pb: d.pointBonus, ib: d.itemBonus, greatScale: d.greatScale, breakLimit: d.breakLimit }]))}</div>` : ""}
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
    if (snap > 0) parts.push(`快照技能${d.snapRough ? "（粗估）" : ""} +${fmt(snap)}` +
      (d.greatScore ? `（含 Great 轉 Perfect 約 +${fmt(d.greatScore)}）` : ""));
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
    out.input.objective === "score" ? "每場" : out.mode === "challenge" ? `每次（${out.input.boosts} CP）` : `每場（${out.input.boosts} 個加成道具，倍率 ×${out.rate ?? Engine.boostRate(state.master, out.input.mode, out.input.boosts || 0)}）`;

  function searchStats(out) {
    if (out.stats?.cached) return `沿用相同條件的搜尋結果，讀取耗時 ${out.stats.ms} ms。`;
    if (out.stats?.protectionBranches) return `比較 ${out.stats.protectionBranches} 種斷 combo 轉判條件，共檢查 ${fmt(out.stats.sets)} 次成員組合，耗時 ${out.stats.ms} ms。`;
    return `搜尋了 ${fmt(out.stats?.sets || 0)} 種成員組合，耗時 ${out.stats?.ms ?? "?"} ms。`;
  }

  function searchCaption(out) {
    if (out.skip && !out.skipAuto) return "";
    const b = Engine.searchBudget(out.input.searchMode);
    const unavailable = !state.worker || !state.replay;
    const notice = unavailable ? '<span class="warn">缺少背景計算或模擬資料，僅用估算。</span>' : "";
    const cached = out.stats?.cached ? "（沿用相同條件的結果）" : out.stats?.recordCached ? "（沿用開紀錄隊）" : "";
    return `<p class="small search-caption"><b>${b.label}搜尋</b>${cached}　${searchHint(out.settings)}${notice}</p>`;
  }

  function renderResults(out) {
    const el = $("#results");
    if (!el) return;
    if (out.saved && !out.error) return renderSaved(out);
    if (out.error === "no-charts") {
      const gap = chartGap(out);
      const filters = "沒有符合條件的譜面，請放寬等級或難度。";
      const message = !state.perPower.size ? "尚未載入歌曲計分資料，請按「更新資料」重試。"
        : [gap?.text, !gap?.all && filters].filter(Boolean).join("<br>");
      el.innerHTML = `<div class="panel warn">${message}</div>`;
      return;
    }
    if (out.error === "not-enough-characters") {
      el.innerHTML = `<div class="panel warn">持有的成員卡不足 5 位不同角色。</div>`;
      return;
    }
    const s = out.settings;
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
        parts.push(`跳過報酬只看該曲歷史最高評級與目前隊伍的活動加成，綜合力不影響跳過獎勵（僅在加成相同時用來排序）。${searchStats(out)}`);
        return `<p class="note">${parts.join("<br>")}</p>`;
      })()
      : null;
    const note = autoSkip
      ? autoSkipNote
      : out.skip
        ? `<p class="note">跳過模式（Ver.1.2.0 起）：不需打歌，直接依該曲<b>已達成的歷史最高分數等級（${esc(skipRankLabel)}）</b>結算，並套用目前編隊的活動加成（綜合力不影響跳過獎勵，僅在加成相同時用來比較順位）。<br>注意事項：未遊玩過的樂曲直接跳過僅給予 C 等級報酬；挑戰演出的最高分數等級每期活動重置、不繼承；${out.input.mode === "try" ? "試煉樂曲有自己的最高分紀錄（和一般 Live 的同一首歌分開），跳過的活動 pt 和道具和一般 Live 一樣算；" : ""}跳過不會視為通關，也不會刷新最高分紀錄。建議先用高分隊手動打出高評級，再切換為此純加成隊使用跳過。<br>${searchStats(out)}</p>`
        : out.input.objective === "score" ? scoreNote(out, hasSongs) : null;
    const gaps = note ? "" : gapNote(out);
    const showLimits = out.snapError || out.rewardError || out.recordError || gaps || note?.includes('class="warn"');
    const recordSection = autoSkip
      ? `<h3 style="margin:14px 0 8px;font-size:14px">開紀錄隊（目標 ${esc(skipRankLabel)}）</h3>${deckCard(out.recordDeck, "開紀錄", "rec", "每場", recordOut)}<h3 style="margin:14px 0 8px;font-size:14px">跳過隊（該曲已有 ${esc(skipRankLabel)} 紀錄時）</h3>`
      : "";
    el.innerHTML = `<div class="panel">
        <h2>結果</h2>
        ${searchCaption(out)}
        ${compare.panel(out)}
        <details class="calc-notes" ${showLimits || autoSkip ? "open" : ""}><summary>計算條件與限制</summary>
        ${note || `<p class="note">預估分數＝全 Perfect 的計分資料加上演出技能和快照技能的期望加分（發動順序每場隨機），再依準度（Perfect 率 ${s.perfectRate}%、每場轉判前斷 combo ${s.comboBreaks} 次）打折。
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
        }${gaps ? "<br>" + gaps + "<br>" : ""}${hasSongs ? "各首歌的比較在下方「歌曲比較」。" : ""}${searchStats(out)}</p>`}
        </details>
      </div>${recordSection}${cards || '<div class="panel">沒有結果。</div>'}${hasSongs ? `<div class="panel" id="songs"></div><div id="song-deck"></div>` : ""}`;
    compare.bind(out);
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
  // A new event song can appear in masterdata before its charts are measured.
  // Only report missing songs that were actually requested.
  function chartGap(out) {
    const m = state.master;
    const { mode, musicIds } = out.input;
    const ids = musicIds || Engine.eventSpecialSongs(m, m.events.get(out.eventId), mode)?.map((r) => r.musicId);
    if (!ids?.length) return null;
    const missing = ids.filter((id) => {
      const mu = m.musics.get(id);
      return !mu || !["_easyID", "_normalID", "_hardID", "_expertID"].some((key) => state.perPower.has(mu[key]));
    });
    if (!missing.length) return null;
    const kind = mode === "try" ? "試煉曲" : mode === "challenge" ? "挑戰曲" : "歌曲";
    const titles = missing.map((id) => `「${esc(musicTitle(id))}」`).join("、");
    return { all: missing.length === ids.length, text: `${kind}${titles}還沒有計分資料，這次未列入計算。請稍後按「更新資料」再試。` };
  }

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
    scan("member", out.input.members.map((v) => v.id));
    scan("snap", out.input.snaps.map((v) => v.id));
    const notes = [];
    if (items.length) notes.push(`<span class="warn">有卡片的技能沒計入計算，用到這些卡的隊伍預估可能偏低：${items.join("；")}。</span>`);
    const gap = chartGap(out);
    if (gap) notes.push(`<span class="warn">${gap.text}</span>`);
    return notes.join("<br>");
  }

  // The explanation above the score objective's results.
  function scoreNote(out, hasSongs) {
    const s = out.settings;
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
      `預估分數＝全 Perfect 的無技能分數＋演出技能＋快照技能的期望加分，再依準度（Perfect 率 ${s.perfectRate}%、每場轉判前斷 combo ${s.comboBreaks} 次）打折。出場順序每場隨機，所以技能加分取 120 種順序的平均。`,
      out.snapSkills
        ? `快照技能（演出技能延長等）會影響分數好幾 %：搜尋前先用 ournotes-deck 的整場模擬量過每種「成員×快照」組合在這首歌的加分（同一資料版本只量一次），配快照時一起算。這套算法和 ournotes-deck 的精確搜尋比對過，最佳隊伍相同。`
        : `<span class="warn">這次沒能模擬快照技能${out.snapError ? `（${esc(out.snapError)}）` : ""}，缺少部分技能加分，可能漏掉分數更高的隊伍。</span>`,
      `「模擬分數」逐格模擬整場，列出 120 種出場順序的平均和最高分（全 Perfect），以及依你的準度的平均。排行榜記錄的是你打過最高的一次，要靠全 Perfect 加上好的出場順序。`,
    ];
    if (out.scoreError) parts.push(`<span class="warn">候選隊伍模擬不完整（${esc(out.scoreError)}），本次全部依搜尋估分排名。</span>`);
    if (multi) {
      parts.push(`多人（激奏）：用<b>開激奏</b>的分數（JUST 率 ${Math.round((out.gekisou ? out.gekisou.justRate : multi.justRate) * 100)}%、三段都${rankText(out.gekisou, multi)}），也就是房間合計用的分數。
        成員的激奏技能會觸發搭配快照的激奏技能，而且各成員之間會互相影響、不能逐對相加，所以${out.random ? "公開房一隊打全部依各曲的平均估分排名。" : out.snapSkills && !out.scoreError ? `先選出最多 ${Math.max(out.input.topK || 5, Engine.searchBudget(out.input.searchMode).replayPool)} 支總榜候選隊伍，連同入圍歌曲的估分第一名一起回放排名。候選之外可能還有更好的隊伍。` : "本次依搜尋估分排名。"}
        快照的「JUST 判定範圍 UP」讓 JUST 區間開始後幾秒（滿級是整段）的 JUST 判定範圍變寬：假設你按的時間誤差呈常態分佈，判定範圍合計 UP N% 時 JUST 率從 j 變成 erf((1+N%)·erfinv(j))（JUST 率低時約 1+N% 倍），搜尋和模擬都照這個 JUST 率算；這是對打法的假設，實際看你的時機分佈。
        結算畫面大字的 SCORE（存成最高分）不含激奏，和單人一樣，請用「單人」計算。`);
    }
    if (out.measuredSongs && out.songs.some((d) => d.approx)) {
      parts.push(`從全部歌曲找：先不含快照技能估每首歌，只精算最好的 ${out.measuredSongs.length} 首；「歌曲比較」裡標「粗估」的歌沒算快照技能（約少 5%），想精算請在上方「歌曲」選那首歌。`);
    }
    const gaps = gapNote(out);
    if (gaps) parts.push(gaps);
    if (hasSongs) parts.push(challenge ? "各首挑戰曲的最佳隊伍在下方「歌曲比較」。" : isTry ? "各首試煉曲的最佳隊伍在下方「歌曲比較」。" : "各首歌的最高分在下方「歌曲比較」。");
    parts.push(`${searchStats(out)}`);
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
    const shares = Engine.playShares(state.master, d.chart.scoreId, acc, d.breakLimit);
    if (d.greatScale) for (const row of shares) row[0] *= d.greatScale;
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
    const share = d.accuracy ?? Engine.accuracyFactor(state.master, d.chart.scoreId, out.input.accuracy || null, d.breakLimit);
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
      // Do not replace samples used for ranking with a fresh preview.
      const missing = entries.filter((e) => !e.d.sim);
      if (missing.length) {
        const sims = await simulateDecks(missing.map((e) => e.d), out.gekisou, out.input.arena, out.input.searchMode);
        missing.forEach((e, i) => { e.preview = sims[i]; });
      }
      entries.forEach((e) => {
        // A preview is separate from the samples and estimates that determined the ranking.
        const line = out.input.objective === "score" ? scoreSimLine : simLine;
        if (e.box && e.box.isConnected) e.box.innerHTML = line(e.d, out, e.d.sim || e.preview);
      });
    } catch (err) {
      console.warn(err);
      for (const e of entries) if (e.box && e.box.isConnected) e.box.innerHTML = `<span class="muted">無法模擬：${esc(err.message)}</span>`;
    }
  }

  // --- song comparison ---

  let songView, savedView;
  function resetResultView() {
    songView = { showAll: false, selected: null };
    savedView = { q: "", sort: "type", selected: null };
  }
  resetResultView();

  // --- saved decks (public rooms) ---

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
    const s = out.settings;
    const score = out.input.objective === "score";
    const b = Engine.searchBudget(out.input.searchMode);
    const u = savedUnit(out);
    const groups = out.groups || [];
    if (out.comparing) {
      el.innerHTML = `<div class="panel" role="status">
        <h2>預存隊伍（公開房）</h2>
        <p>${groups.length} 組預存隊伍已完成模擬，可以先在遊戲內編組。逐曲最佳隊與一隊打全部的比較完成後會自動顯示。</p>
      </div>${groups.map((g) => savedCard(g, out)).join("")}`;
      return;
    }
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
      `每組選出平均估計值在第 1 名 ${Math.round((1 - b.savedFloor) * 100)}% 以內的候選，最多 ${b.savedPool} 組成員。${!score && s.perfectRate < 100 ? "若有轉判快照，會為估計第一名的成員再比較一套接近的快照配置。" : ""}再逐首模擬 ${out.runs?.rank ?? b.rankRuns} 局，依平均結果排名。每局換出場順序，5 局剛好每人每個位置各一次。LUCK 歌所有隊伍用同一批種子，顯示的分數採用 ${out.runs?.show ?? b.showRuns} 局。`,
      `每隊也會模擬估計分數接近的可玩難度，再依目前目標選分數或收益較好的。「該歌最佳隊」會比較最多 ${b.savedPool} 支估計接近的候選，並納入該歌的預存隊與一隊打全部；表示這批候選中最好，候選以外仍可能有更好的隊伍。`,
      `激奏${score ? "分數" : ""}的條件：每段${rankText(gk, out.input.multi)}、JUST 率 ${Math.round((gk ? gk.justRate : s.multiJustRate / 100) * 100)}%${score ? `，依你的準度（Perfect 率 ${s.perfectRate}%、轉判前斷 combo ${s.comboBreaks} 次）打折` : `；收益看房間評級（自己的模擬分數＋${othersText(out.input.multi)}），依你的準度算各評級的機率`}。${out.input.multi.auto ? `對手不確定：選的是在各種對手和名次下平均最好的隊伍，不會因為猜錯一個數字而偏掉。` : ""}`,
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
              chart: x.saved.chart, score: x.saved.simPay.score, samples: x.saved.simPay.samples, pb: x.saved.pointBonus, ib: x.saved.itemBonus, greatScale: x.saved.greatScale, breakLimit: x.saved.breakLimit,
            }))))}（預存隊，每場平均）。</p>`
            : ""
        }`
      : "";
    el.innerHTML = `<div class="panel">
        <h2>預存隊伍（公開房）</h2>
        ${searchCaption(out)}
        ${summary}
        <details class="calc-notes" ${notes.some((s) => s.includes('class="warn"')) ? "open" : ""}>
          <summary>預存與模擬方式</summary><p class="note">${notes.join("<br>")}</p>
        </details>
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
    const s = out.settings;
    const a = out.input.arena;
    const m = state.master;
    const songs = out.songs || [];
    const band = bandName(a.bandId);
    const lp = Engine.arenaPlacePoints(m, s.arenaTier, out.input.multi.players);
    const notes = [
      `${esc(band)} 聯賽、${esc(arenaMissionText(a.missions))}、歌曲屬性 ${esc(arenaTypeText(a.musicType))}。先依今日規則量測這個聯賽 ${songs.length} 首歌的所有允許難度，再用模擬為每支候選隊比較各首歌的譜面。初步量測 LUCK 使用 16 個種子。`,
      `歌是從房間裡每個人選的歌一起抽，事先不知道是哪首，所以主要的隊伍依<b>全部歌的平均激奏分數</b>排名；下表也列出每首歌自己的最佳隊，抽到歌後如果來得及換隊，或自己選歌時可以參考。`,
      `激奏分數的條件：每段的名次在 ${out.input.multi.players} 人房的各名次平均、JUST 率 ${Math.round((gk ? gk.justRate : s.multiJustRate / 100) * 100)}%，依你的準度（Perfect 率 ${s.perfectRate}%、轉判前斷 combo ${s.comboBreaks} 次）打折。名次看分數高低，分數越高名次越前（${esc(arenaTierNames()[s.arenaTier] || "")} ${out.input.multi.players} 人房：${lp.map((p, i) => `第 ${i + 1} 名 ${p > 0 ? "+" : ""}${p} LP`).join("、")}）。`,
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
        ${searchCaption(out)}
        ${summary}
        <details class="calc-notes" ${notes.some((s) => s.includes('class="warn"')) ? "open" : ""}>
          <summary>聯賽規則、名次與模擬方式</summary><p class="note">${notes.join("<br>")}</p>
        </details>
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
      <div class="slots">${slotsHtml(d, score, out)}</div>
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
      <div class="table-scroll" tabindex="0" role="region" aria-label="預存隊與該歌最佳隊"><table class="rules songs">
        <thead><tr><th>歌曲</th><th>激奏三段</th><th>用哪一隊</th><th class="num">${out.input.arena ? "共用的隊" : "預存隊"}${savedWhat(out) ? `（${savedWhat(out)}）` : ""}</th><th class="num">該歌最佳隊</th><th class="num">差距</th></tr></thead>
        <tbody id="saved-rows"></tbody></table></div>`;
    // Keep the input attached while the user composes a Chinese or Japanese title.
    $("#savedQ").oninput = e => {
      savedView.q = e.target.value;
      renderSavedRows(el, out);
    };
    el.querySelectorAll("input[name=savedSort]").forEach(r => r.onchange = () => {
      savedView.sort = r.value;
      renderSavedRows(el, out);
    });
    renderSavedRows(el, out);
  }

  function renderSavedRows(el, out) {
    const order = [1, 2, 3, 0];
    const q = savedView.q.trim().toLowerCase();
    const shown = (deck, value) => out.input.objective === "score" ? compare.outcome(deck, out).shown : Math.round(value);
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
        const rank = out.input.objective !== "score" && d.simPay && d.simPay.rankDist
          ? d.simPay.rankDist.filter(([, p]) => p >= 0.005).map(([rk, p]) => `${RANK_LABEL[rk] || rk}${p < 0.995 ? ` ${Math.round(p * 100)}%` : ""}`).join("、")
          : "";
        return `<tr class="song-row ${r.x.musicId === savedView.selected ? "sel" : ""}" data-id="${r.x.musicId}">
          <td><b>${esc(r.title)}</b> <span class="muted small">${DIFF_NAMES[d.chart.difficulty]} Lv${d.chart.level}</span></td>
          <td class="small">${esc(missionsOf(d, out))}</td>
          <td>${esc(t.name)}</td>
          <td class="num"><b>${fmt(shown(d, r.sv))}</b>${rank ? `<br><span class="muted small">${esc(rank)}</span>` : ""}</td>
          <td class="num">${fmt(shown(r.x.best || d, r.bv))}</td>
          <td class="num ${r.gap > 0.03 ? "warn" : r.gap <= 0.001 ? "muted" : ""}">${r.gap > 0.001 ? "+" + (r.gap * 100).toFixed(1) + "%" : r.bv > r.sv ? "略高" : "已是最佳"}</td>
        </tr>`;
      })
      .join("");
    $("#saved-rows", el).innerHTML = body || '<tr><td colspan="6" class="muted">沒有符合的歌曲。</td></tr>';
    el.querySelectorAll(".song-row").forEach((tr) => (tr.onclick = () => {
      const id = Number(tr.dataset.id);
      savedView.selected = savedView.selected === id ? null : id;
      renderSavedRows(el, out);
    }));
    renderSavedDeck(out, rows.find(r => r.x.musicId === savedView.selected)?.x);
  }

  function renderSavedDeck(out, x) {
    const el = $("#saved-deck");
    if (!el) return;
    if (!x) {
      el.innerHTML = "";
      return;
    }
    const title = musicTitle(x.musicId);
    const t = GEKISOU_TYPES[x.type] || { name: "?" };
    const decks = new Map([["sv", x.saved]]);
    const diff = x.best && compare.formation(x.saved, x.best);
    const identical = diff?.sameLeader && !diff.changes.length && x.best.chart.scoreId === x.saved.chart.scoreId;
    let html = "";
    if (x.best) {
      const label = out.input.arena ? "共用隊" : "預存隊";
      html = identical ? `<p class="panel"><b>${esc(title)}</b> 的${label}就是這首歌的最佳候選，成員、隊長、快照與難度都相同。</p>`
        : `<section class="panel"><h2>${esc(title)} · 隊伍比較</h2>
        ${compare.table(x.best, x.saved, out, "該歌最佳隊", label)}</section>`;
    }
    html += deckCard(x.saved, out.input.arena ? `全部歌共用的隊打 ${title}` : `「${t.name}」組的預存隊打 ${title}`, "sv", resultUnit(out), out);
    if (x.best && !identical) {
      decks.set("sb", x.best);
      html += deckCard(x.best, `${title} 的最佳隊`, "sb", resultUnit(out), out);
    }
    el.innerHTML = html;
    fillSims(el, decks, out);
  }

  const SONG_LIMIT = 15;

  function renderSongs(out) {
    if (out.input.objective === "score") return renderScoreSongs(out);
    const el = $("#songs");
    const s = state.settings;
    const items = out.input.objective === "items";
    const value = (d) => compare.outcome(d, out).perLive;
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
    const replayed = out.songs.some((d) => d.sim);
    const list = out.songs.map((d, k) => {
      const { score, shown, correction } = compare.outcome(d, out);
      return { d, k, score, shown, correction };
    }).sort((a, b) => b.score - a.score);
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
            d.approx ? '<span class="song-best muted" title="尚未量測快照技能">粗估</span>'
              : d.sim ? '<span class="song-best">回放</span>'
              : replayed ? '<span class="song-best muted">估分</span>' : ""
          }</td>
          <td class="num"><b>${fmt(r.shown)}</b></td>
          ${multi ? "" : `<td>${esc(d.rankName)}</td>`}
          <td class="score-parts small">${scoreParts(d, r.correction)}</td>
          <td class="num">${fmt(d.displayPower)}</td>
        </tr>`;
      })
      .join("");
    el.innerHTML = `<h2>歌曲比較</h2>
      <p class="note">${out.random ? "同一隊打各首歌的預估分數。" : "每首歌列出依你的準度預計得分最高的候選隊伍與難度。"}${replayed ? "標示「回放」的歌曲採用本次候選的回放平均分數，其餘用搜尋估分。" : ""}點一列可看隊伍和模擬分數。</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="歌曲比較"><table class="rules songs">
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
    const comparison = !out.random && !d.approx && out.results?.length && out.results[0].chart.scoreId !== d.chart.scoreId
      ? `<details class="panel"><summary>和推薦 #1 比較</summary>${compare.table(d, out.results[0], out, "本曲隊伍", "推薦 #1")}</details>` : "";
    el.innerHTML = comparison + deckCard(d, out.random ? `推薦 #1 打 ${musicTitle(d.chart.musicId)}` : `${musicTitle(d.chart.musicId)} 的最佳隊伍`, "s", resultUnit(out), out);
    fillSims(el, new Map([["s", d]]), out);
  }

  function resetResultSelection() {
    songView.selected = null;
    savedView.selected = null;
  }

  return { renderResults, resetResultSelection, resetResultView };
}
