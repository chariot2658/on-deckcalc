// Trial tab. The application owns settings, roster and the worker connection.
function createTrialTab(deps) {
  "use strict";
  const {
    $, esc, fmt, DIFF_NAMES, state, saveSettings, T, cardName, memberTitle, snapTitle, bandName,
    musicTitle, rarityName, typeDot, currentEvent, clamp, mmss, workerCall,
  } = deps;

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
      <div class="trial-member">
        ${mem && mem.filler ? `<span class="leader" style="background:var(--muted)">${esc(mem.fillerLabel || "補位")}</span>` : ""}
        ${mc ? `<img class="m-img" loading="lazy" src="${Data.memberThumb(s.region, mc._assetID)}" alt="" ${mj}>
          <div class="nm" ${mj}>${typeDot(mc._cardType)} ${esc(cardName(mc))}<br><span class="muted">${rarityName(mc._rarity)} ${esc(memberTitle(mc))}</span><br>${memOwn}</div>
          <div class="small muted">${(mem.effects || []).map(esc).join("<br>")}</div>` : `<div class="nm muted">（無成員）</div>`}
      </div>
      <div class="trial-snap">
        ${sc ? `<img class="s-img" loading="lazy" src="${Data.snapThumb(s.region, sc._assetID)}" alt="" ${sj}>
          <div class="nm" ${sj}>${typeDot(sc._cardType)} ${esc(cardName(sc))}${sn.filler ? ` <span class="muted small">[${esc(sn.fillerLabel || "補位")}]</span>` : ""}<br><span class="muted">${rarityName(sc._rarity)} ${esc(snapTitle(sc))}</span><br>${snOwn}</div>
          ${bandMatchHtml}
          <div class="small muted">${(sn.effects || []).map(esc).join("<br>")}</div>` : `<div class="nm muted small" style="margin-top:6px">（快照自由：放什麼都不影響這個任務，可放活動加成）</div>`}
      </div>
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
        ${mixed && deck && Object.keys(res.targets).length && res.slots.length === 5 && state.worker && state.replay
          ? `<p><button type="button" class="ghost small" id="trialReplay">比較這隊的達標率</button></p>
             <div id="trialReplayResult" class="small" role="status">目前譜面和最多兩張其他推薦譜面各模擬 128 場。固定全 PERFECT、滿 LIFE 和技能順序。</div>` : ""}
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

    const replayButton = $("#trialReplay", el);
    if (replayButton) replayButton.onclick = async () => {
      const status = $("#trialReplayResult", el);
      replayButton.disabled = true;
      try {
        status.textContent = "準備模擬…";
        await state.workerReady;
        const input = {
          type: "trialReplay", justRate, targets: res.targets,
          members: res.slots.map(({ member }) => ({
            id: member.id, level: member.level || 1, gekisouSkillLevel: member.skillLevel,
            skillLevel: state.roster.members[member.id]?.skillLevel || 1,
          })),
          snaps: res.slots.map(({ snap }) => snap && ({ id: snap.id, level: snap.level || 1, rank: snap.rank })),
        };
        const charts = [deck, ...res.charts.filter((c) => c.estimate && c.scoreId !== deck.scoreId).slice(0, 2)];
        const runs = [];
        for (const chart of charts) {
          if (!replayButton.isConnected) return;
          status.textContent = `正在模擬第 ${runs.length + 1}／${charts.length} 張譜面…`;
          const { hits, total } = await workerCall({ ...input, scoreId: chart.scoreId });
          runs.push({ chart, hits, total });
        }
        if (!replayButton.isConnected) return;
        runs.sort((a, b) => b.hits - a.hits);
        status.innerHTML = `<b>這支隊伍同時達成指定目標的場次</b><ol>${runs.map(({ chart, hits, total }) =>
          `<li>${esc(musicTitle(chart.musicId))} ${DIFF_NAMES[chart.difficulty]} Lv${chart.level}${chart === deck ? "（目前配隊）" : ""} · ${hits}／${total} 場（${(100 * hits / total).toFixed(1)}%）</li>`
        ).join("")}</ol>固定全 PERFECT、滿 LIFE 和技能順序。只比較上列譜面，實戰可能不同。`;
      } catch (err) {
        status.textContent = "模擬失敗，仍可參考估算值。" + err.message;
        replayButton.disabled = false;
      }
    };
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

  return renderTrial;
}
