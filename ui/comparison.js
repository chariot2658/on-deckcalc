// The values used to compare two formations belong to the original calculation.
// In particular, a later order preview must never replace a saved deck's matched samples.
function createDeckComparison(deps) {
  "use strict";
  const { esc, state, cardName, memberTitle, snapTitle, musicTitle, DIFF_NAMES, RANK_LABEL } = deps;
  const amount = (x) => x.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const close = (a, b) => Math.abs(a - b) < 1e-8;
  const diffText = (a, b) => close(a, b) ? "0"
    : (a < b ? "−" : "+") + (Math.abs(a - b) < 0.005 ? "<0.01" : amount(Math.abs(a - b)));
  const scoreShown = (d, value) => d.sim || d.simPay ? Math.round(value) : Math.floor(value);
  // Compare the same rounded replay score that appears on the deck. A
  // missing replay is not a measured correction of zero.
  const replayDelta = (d, shown) => (d.sim || d.simPay) && Number.isFinite(shown) && Number.isFinite(d.estScore)
    ? shown - d.estScore : null;
  const liveValue = (v, objective) => objective === "items" ? v.items : v.points + v.cpPoints;

  // simPay.rankDist is an array of [rank, probability]. Search and settled single-song
  // results have {rank, p} objects. Store a copy so rendering leaves the ranking untouched.
  function outcome(d, out) {
    const { objective, cpValue } = out.input;
    const pay = d.simPay;
    const scoreMode = objective === "score";
    const points = pay?.points ?? d.expectedPoints ?? d.points ?? 0;
    const items = pay?.items ?? d.expectedItems ?? d.items ?? 0;
    const cp = pay?.cp ?? d.expectedCp ?? d.cp ?? 0;
    const cpPoints = pay ? cp * (cpValue || 0) : (d.cpPoints ?? cp * (cpValue || 0));
    const dist = (pay?.rankDist || d.rankDist || []).map((x) => {
      const [rank, p] = Array.isArray(x) ? x : [x.rank, x.p];
      return { rank, rankName: RANK_LABEL[rank] || String(rank), p };
    }).sort((a, b) => b.rank - a.rank);
    let mass = 0;
    const rank = dist.find((x) => (mass += x.p) >= 0.5 - 1e-9)?.rank ?? d.rank;
    const replayScore = pay?.score ?? d.sim?.mean;
    const score = scoreMode && pay ? pay.value
      : replayScore != null ? replayScore * (d.accuracy ?? 1)
      : scoreMode ? (d.score ?? d.estScore) : d.estScore;
    const perLive = liveValue({ points, items, cpPoints }, objective);
    return {
      points, items, cp, cpPoints, dist, rank, score, perLive,
      correction: scoreMode ? replayDelta(d, scoreShown(d, score)) : null,
      value: scoreMode ? score : perLive / (d.minutes || 1),
    };
  }

  function metric(out) {
    const input = out.input;
    if (input.objective === "score") return { title: input.multi ? "激奏分數" : "預估分數", unit: "分" };
    const items = input.objective === "items";
    const unit = items ? "道具" : "pt";
    const title = (input.perMinute ? "每分鐘" : "每場") + (items ? "道具" : "點數") + (!items && input.cpValue ? "（含 CP）" : "");
    return { title, unit };
  }

  function explain(a, b, out, left, right) {
    const x = outcome(a, out);
    const { title, unit } = metric(out);
    const scoreMode = out.input.objective === "score";
    const items = out.input.objective === "items";
    if (!b) return `${left} 的${title}為 ${amount(scoreMode ? scoreShown(a, x.value) : x.value)} ${unit}。`;
    const y = outcome(b, out);
    const delta = Math.abs(x.value - y.value);
    const shownDelta = Math.abs(scoreShown(a, x.value) - scoreShown(b, y.value));
    const val = scoreMode ? (shownDelta ? amount(shownDelta) : "不到 1") : delta < 0.005 ? "不到 0.01" : amount(delta);
    const more = x.value > y.value;
    const lead = more ? left : right;
    const other = more ? right : left;
    const [hi, lo] = more ? [x, y] : [y, x];
    const [first, second] = more ? [a, b] : [b, a];
    const notes = [];
    if (close(x.value, y.value)) {
      notes.push(`${left} 和 ${right} 的${title}相同。`);
      const secondKey = items ? "points" : "items";
      const secondary = (v, d) => v[secondKey] / (d.minutes || 1);
      const l = secondary(x, a), r = secondary(y, b);
      if (!scoreMode && !close(l, r)) {
        notes.push(`${l > r ? left : right} 的${items ? "活動點數" : "道具收益"}較高。`);
      } else if (a.skip && a.bonusW !== b.bonusW) {
        notes.push("跳過的收益相同，先比較活動加成。");
      } else if (a.displayPower !== b.displayPower) {
        notes.push(`${a.displayPower > b.displayPower ? left : right} 的綜合力較高。`);
      }
    } else {
      notes.push(`${lead} 的${title}比 ${other} 多 ${val} ${unit}。`);
      if (out.input.perMinute && hi.perLive <= lo.perLive && first.minutes < second.minutes) {
        notes.push("單場收益沒有增加，優勢來自每場用時較短。");
      } else if (!scoreMode && !items && hi.cpPoints > lo.cpPoints && hi.points <= lo.points) {
        notes.push("把 CP 換算成挑戰演出點數後才領先。");
      } else if (!scoreMode) {
        const bonus = items ? "itemBonus" : "pointBonus";
        const label = items ? "道具" : "點數";
        const gap = (first[bonus] - second[bonus]) / 100;
        if (gap > 0) notes.push(`${lead} 的${label}加成高 ${amount(gap)} 個百分點。`);
        else if (!first.skip && !out.input.perMinute) notes.push(`兩隊的${out.input.multi ? "房間" : ""}評級收益不同。`);
      } else if (first.displayPower < second.displayPower) {
        notes.push(`${lead} 的綜合力較低，每點綜合力換得的分數較高。`);
      }
    }
    if (scoreMode && a.chart && a.chart.scoreId === b.chart?.scoreId && a.baseScore && b.baseScore && !close(x.value, y.value)) {
      const base = first.baseScore - second.baseScore;
      const skills = first.estScore - second.estScore - base;
      const change = (n) => n > 0 ? "多 " + amount(n) + " 分" : n < 0 ? "少 " + amount(-n) + " 分" : "相同";
      notes.push(`在這張譜面的搜尋估分中，${lead} 的無技能分數${change(base)}，技能加分${change(skills)}。`);
      if (hi.correction != null && lo.correction != null) {
        const shift = hi.correction - lo.correction;
        if (first.estScore < second.estScore) notes.push(`搜尋時 ${lead} 落後 ${amount(second.estScore - first.estScore)} 分，回放後反超。`);
        else if (first.estScore === second.estScore) notes.push(`兩隊搜尋估分相同，回放後由 ${lead} 領先。`);
        else if (shift) notes.push(`回放後，領先幅度${shift > 0 ? "增加" : "縮小"} ${amount(Math.abs(shift))} 分。`);
      }
    }
    if (a.chart && b.chart && a.chart.scoreId !== b.chart.scoreId) {
      notes.push("兩隊的譜面不同，差距也包含選曲或難度的影響。");
    }
    return notes.join("");
  }

  // Match identical cards first, then alternate cards of the same character. Slot
  // permutations alone are immaterial. Leader and snap bindings are significant.
  function formation(a, b) {
    const free = new Set(b.members.map((_, i) => i));
    const right = Array(5).fill(-1);
    const character = (v) => state.master.memberCards.get(v.id)?._characterID;
    const match = (same) => a.members.forEach((v, i) => {
      if (right[i] >= 0) return;
      for (const j of free) if (same(v, b.members[j])) {
        right[i] = j;
        free.delete(j);
        break;
      }
    });
    match((v, w) => v.id === w.id);
    match((v, w) => character(v) != null && character(v) === character(w));
    match(() => true);
    const pairs = right.map((j, i) => ({
      i, j, member: a.members[i].id !== b.members[j].id,
      snap: a.snaps[i]?.id !== b.snaps[j]?.id,
    }));
    return {
      sameLeader: a.members[2].id === b.members[2].id,
      members: pairs.filter((p) => p.member).length,
      snaps: pairs.filter((p) => p.snap).length,
      changes: pairs.filter((p) => p.member || p.snap),
    };
  }

  function name(kind, slot) {
    if (!slot) return "無快照";
    const member = kind === "member";
    const c = (member ? state.master.memberCards : state.master.snaps).get(slot.id);
    if (!c) return "#" + slot.id;
    const title = member ? memberTitle(c) : snapTitle(c);
    return cardName(c) + (title ? "「" + title + "」" : "");
  }

  function card(kind, slot) {
    const text = esc(name(kind, slot));
    return slot ? `<button type="button" class="compare-card" data-jump="${kind}" data-id="${slot.id}">${text}</button>` : text;
  }
  const chart = (d) => d.chart
    ? `${musicTitle(d.chart.musicId)} ${DIFF_NAMES[d.chart.difficulty]} Lv${d.chart.level}`
    : d.random ? `隨機選歌（${d.songCount} 首）` : "跳過";
  const chance = (x, rank) => x.dist.length ? x.dist.reduce((s, e) => s + (e.rank >= rank ? e.p : 0), 0)
    : Number(x.rank >= rank);

  function table(a, b, out, left, right) {
    const x = outcome(a, out), y = outcome(b, out);
    const { title, unit } = metric(out);
    const scoreMode = out.input.objective === "score";
    const rows = [];
    const row = (label, v, w, delta = "—") => {
      rows.push(`<tr><th scope="row">${esc(label)}</th><td>${esc(v)}</td><td>${esc(w)}</td><td>${esc(delta)}</td></tr>`);
    };
    const numbers = (label, v, w, suffix = "", diffSuffix = suffix) => {
      if (!Number.isFinite(v) || !Number.isFinite(w)) return;
      row(label, amount(v) + suffix, amount(w) + suffix, diffText(v, w) + diffSuffix);
    };
    if (scoreMode) numbers(title, scoreShown(a, x.value), scoreShown(b, y.value));
    else numbers(title, x.value, y.value, " " + unit);
    if (a.chart || b.chart) row("歌曲與難度", chart(a), chart(b));
    if (out.input.perMinute) {
      numbers("每場秒數", a.minutes * 60, b.minutes * 60);
      numbers("每場收益", x.perLive, y.perLive, " " + unit);
    }
    if (!scoreMode) {
      const which = a.skip ? "歷史評級" : out.input.multi ? "房間評級" : "評級";
      const rank = Math.max(x.rank, y.rank);
      row(which + (x.dist.length > 1 || y.dist.length > 1 ? "（中位）" : ""), RANK_LABEL[x.rank] || "—", RANK_LABEL[y.rank] || "—");
      if (rank && !a.skip && (x.dist.length || y.dist.length)) {
        numbers(`${RANK_LABEL[rank]} 以上機率`, chance(x, rank) * 100, chance(y, rank) * 100, "%", " 個百分點");
      }
      if (out.input.objective === "items" || out.input.cpValue) numbers("每場活動點數", x.points, y.points, " pt");
      if (x.cp || y.cp) numbers("每場 CP", x.cp, y.cp);
      if (out.input.cpValue && (x.cp || y.cp)) numbers("CP 換算", x.cpPoints, y.cpPoints, " pt");
      if (out.input.objective !== "items") numbers("每場道具", x.items, y.items);
      numbers("點數加成", a.pointBonus / 100, b.pointBonus / 100, "%", " 個百分點");
      numbers("道具加成", a.itemBonus / 100, b.itemBonus / 100, "%", " 個百分點");
      if (!a.skip) numbers(out.gekisou ? "激奏分數" : "預估分數", Math.round(x.score), Math.round(y.score));
    }
    numbers("綜合力", a.displayPower, b.displayPower);
    if (!a.skip && a.baseScore && b.baseScore) {
      numbers("無技能估分", a.baseScore, b.baseScore);
      numbers("技能估計加分", a.estScore - a.baseScore, b.estScore - b.baseScore);
      if (a.greatScore || b.greatScore) numbers("其中轉判加分", a.greatScore || 0, b.greatScore || 0);
      if (a.breakLimit || b.breakLimit) {
        numbers("BAD／MISS 轉 GOOD 上限", a.breakLimit || 0, b.breakLimit || 0, " 次");
        numbers("保住的基礎分數", a.breakScore || 0, b.breakScore || 0);
      }
    }
    if (x.correction != null || y.correction != null) {
      const signed = (v) => v == null ? "—" : diffText(v, 0);
      row("回放與估分差", signed(x.correction), signed(y.correction),
        x.correction != null && y.correction != null ? diffText(x.correction, y.correction) : "—");
    }
    const diff = formation(a, b);
    const leader = diff.sameLeader ? "隊長相同" : "隊長不同";
    const paired = (d, k, p) => `<div>
      ${p.member ? card("member", d.members[k]) : `<span class="muted">${esc(name("member", d.members[k]))}</span>`}
      ${p.snap ? `<div class="small">快照　${card("snap", d.snaps[k])}</div>` : ""}
    </div>`;
    const details = diff.changes.map((p) => `<div class="compare-pair">${paired(a, p.i, p)}${paired(b, p.j, p)}</div>`).join("");
    const note = a.skip ? "跳過依歷史評級和加成結算，綜合力只用於同分且加成相同時的排序。"
      : out.saved && out.simulated ? "兩隊用同一批回放條件比較。技能分項是搜尋時的估計，另算的出場順序預覽不影響排名。"
      : a.random ? "收益依所有可用歌曲取平均，編成綜合力不含歌曲加成。"
      : scoreMode ? "技能分項是搜尋時的估計，回放分數可能略有不同。"
      : "先依評級與加成結算，分數較高的隊伍不一定獲得更多報酬。";
    return `<p class="compare-reason">${esc(explain(a, b, out, left, right))}</p>
      <div class="table-scroll"><table class="rules comparison" aria-label="兩隊數值">
        <thead><tr><th scope="col">指標</th><th scope="col">${esc(left)}</th><th scope="col">${esc(right)}</th><th scope="col">左減右</th></tr></thead>
        <tbody>${rows.join("")}</tbody>
      </table></div>
      <p class="note">${note}</p>
      <h3 class="compare-title">${leader} · 更換 ${diff.members} 張成員卡 · ${diff.snaps} 處快照不同</h3>
      ${diff.sameLeader ? `<div class="small">隊長　${card("member", a.members[2])}</div>` : ""}
      ${!diff.sameLeader || details ? `<div class="compare-pair compare-labels"><b>${esc(left)}</b><b>${esc(right)}</b></div>
        ${diff.sameLeader ? "" : `<div class="compare-pair"><div>隊長　${card("member", a.members[2])}</div><div>隊長　${card("member", b.members[2])}</div></div>`}
        ${details}` : ""}`;
  }

  // Picking the other team swaps the selections without moving keyboard focus.
  function panel(out) {
    const ds = out.results;
    if (!ds.length) return "";
    const lead = explain(ds[0], ds[1], out, "#1", "#2");
    const label = out.skipAuto ? "比較跳過隊" : "比較隊伍";
    const { unit } = metric(out);
    const value = (d) => {
      const v = outcome(d, out).value;
      return amount(out.input.objective === "score" ? scoreShown(d, v) : v);
    };
    const select = (side, initial, title) => `<label>${title}
      <select id="compare-${side}">${ds.map((d, i) => `<option value="${i}" ${i === initial ? "selected" : ""}>#${i + 1} · ${value(d)} ${unit} · ${esc(name("member", d.members[2]))}</option>`).join("")}</select></label>`;
    return `<section class="team-comparison">
      <p class="compare-reason"><b>${out.skipAuto ? "跳過隊" : "推薦理由"}</b>　${esc(lead)}</p>
      ${ds.length < 2 ? "" : `<details id="compare-panel">
        <summary>${label}與卡片差異</summary>
        <div class="compare-inputs">${select("left", 0, "左隊")}${select("right", 1, "右隊")}</div>
        <div id="comparison-body" aria-live="polite"></div>
      </details>`}
    </section>`;
  }

  function bind(out) {
    if (out.results.length < 2) return;
    const $ = deps.$;
    const details = $("#compare-panel");
    if (!details) return;
    const left = $("#compare-left"), right = $("#compare-right");
    let i = 0, j = 1;
    const update = () => {
      $("#comparison-body").innerHTML = table(out.results[i], out.results[j], out, "#" + (i + 1), "#" + (j + 1));
    };
    left.onchange = () => {
      if (Number(left.value) === j) right.value = String(j = i);
      i = Number(left.value);
      update();
    };
    right.onchange = () => {
      if (Number(right.value) === i) left.value = String(i = j);
      j = Number(right.value);
      update();
    };
    details.ontoggle = () => { if (details.open) update(); };
  }

  return { outcome, replayDelta, metric, explain, formation, table, panel, bind };
}

if (typeof module !== "undefined" && module.exports) module.exports = createDeckComparison;
