/* Browser-side scan logic. The local Python service reads numbers, never roster data or card IDs. */
(function (root) {
  "use strict";
  const node = typeof module !== "undefined" && module.exports;
  const engine = node ? require("./engine.js") : root.Engine;
  const recognize = node ? require("./recognize.js") : root.Recognize;
  const inRange = (value, max) => Number.isInteger(value) && value > 0 && value <= max;
  const fields = {
    member: { level: "等級", awake: "特訓", rank: "覺醒", skillLevel: "演出", gekisouSkillLevel: "激奏" },
    snap: { level: "等級", rank: "開放上限" },
  };

  function limits(m, row) {
    const c = (row.kind === "member" ? m.memberCards : m.snaps).get(row.id);
    if (!c) return {};
    if (row.kind === "snap") {
      return { level: engine.snapLimit(m, c, row.rank), rank: 5 };
    }
    const lim = engine.memberLimits(m, c);
    return {
      level: lim.limit(row.awake), awake: lim.maxAwake, rank: 5,
      skillLevel: m.liveSkillMaxLevel.get(c._liveSkillID) || 1,
      gekisouSkillLevel: m.gekisouSkillMaxLevel.get(c._gekisouSkillID) || 1,
    };
  }

  function valid(m, row) {
    if (!fields[row.kind] || !row.id) return false;
    const max = limits(m, row);
    return Object.keys(fields[row.kind]).every((key) => inRange(row[key], max[key]));
  }

  function values(row) {
    return Object.fromEntries(Object.keys(fields[row.kind]).map((key) => [key, row[key]]));
  }

  function snapReference(img, rarity) {
    // R snaps share backgrounds and zoom only the character on the thumbnail.
    // EX illustrations can be cropped on either side of the comparison.
    if (rarity === 2) return { portrait: recognize.snapCrop(img, 88, 6, 80, 116) };
    if (rarity === 10) return { inset: recognize.snapCrop(img, 28, 1, 200, 113) };
    return {};
  }

  function snapFeatures(img) {
    const portraits = [];
    for (let x = 97; x <= 105; x += 2) for (const y of [6, 8, 10]) {
      portraits.push(recognize.snapCrop(img, x, y, 54, 78));
    }
    return { portraits, feat: recognize.thumbFeature(img, "snap"), inset: recognize.snapCrop(img, 22, 14, 212, 119) };
  }

  function snapDistance(query, ref) {
    if (ref.portrait) return Math.min(...query.portraits.map((f) => recognize.distance(f, ref.portrait)));
    const full = recognize.distance(query.feat, ref.feat);
    return ref.inset ? Math.min(full, recognize.distance(query.feat, ref.inset), recognize.distance(query.inset, ref.feat)) : full;
  }

  // The three detail stats exclude player/team buffs. Totals alone are not unique.
  function match(m, card, refs = [], feature = null) {
    const member = card.kind === "member";
    const cards = member ? m.memberCards : m.snaps;
    const hits = [];
    const row = { kind: card.kind, ...values(card), preview: card.preview };
    // A missing slash denominator on a snap is redundant: the matched art +
    // filled petals determine the cap. Reject a *conflicting* visible cap.
    const complete = inRange(card.level, !member && card.cap == null ? 99 : card.cap) && inRange(card.rank, 5) &&
      (!member || inRange(card.awake, 5)) && card.stats.length === 3 && card.stats.every(Number.isInteger);
    if (complete) for (const [id, c] of cards) {
      const cap = member ? engine.memberLimits(m, c).limit(card.awake) : engine.snapLimit(m, c, card.rank);
      if (card.level > cap || (card.cap != null && card.cap !== cap)) continue;
      const owned = { ...row, id };
      const v = member ? engine.memberView(m, owned) : engine.snapView(m, owned);
      if (!v || !(member ? v.power : v.pct).every((n, i) => n === card.stats[i])) continue;
      if (member && (card.total !== v.power.reduce((s, n) => s + n, 0) ||
                     (card.leader != null && v.leaderSkillLevel !== card.leader))) continue;
      hits.push(id);
    }
    const art = feature ? refs.map((ref) => ({ id: ref.id, dist: snapDistance(feature, ref) }))
      .sort((a, b) => a.dist - b.dist) : [];
    const best = art[0];
    const sureArt = best && best.dist < 0.22 && (!art[1] || art[1].dist > best.dist * 1.8);
    row.candidates = [...new Set([...hits, ...art.slice(0, 3).map((a) => a.id)])];
    row.id = (sureArt && best.id) || row.candidates[0] || 0;
    if (member ? hits.length !== 1 : !sureArt || !hits.includes(row.id)) {
      row.warning = !hits.length ? "數值未對上，請核對卡片及區服" : "請核對卡圖";
    } else if (!valid(m, row)) {
      row.warning = "請補齊或更正數值";
    } else {
      row.warning = "";
    }
    row.include = !row.warning;
    return row;
  }

  function merge(m, roster, rows) {
    const members = { ...roster.members }, snaps = { ...roster.snaps }, seen = new Set();
    let added = 0, updated = 0;
    for (const row of rows) {
      if (!row.include) continue;
      if (!valid(m, row)) throw new Error("勾選的卡片有空白或超出上限的數值，請更正後再套用。");
      const key = row.kind + ":" + row.id;
      if (seen.has(key)) throw new Error("有重複勾選的卡片，請只保留一筆。");
      seen.add(key);
      const list = row.kind === "member" ? members : snaps;
      const previous = list[row.id];
      const data = values(row);
      if (!previous) added++;
      else if (previous.guess || Object.keys(data).some((k) => previous[k] !== data[k])) updated++;
      list[row.id] = { ...previous, ...data };
      delete list[row.id].guess;
    }
    return { roster: { ...roster, members, snaps }, added, updated };
  }

  // Portable review files contain only the selected card IDs and their numeric fields.
  // Do not include screenshots, account information, other cards, or settings.
  function exportScan(m, region, rows) {
    merge(m, { members: {}, snaps: {} }, rows);
    return {
      format: "deckcalc-android/1", region,
      cards: rows.filter((r) => r.include).map((r) => ({ kind: r.kind, id: r.id, ...values(r) })),
    };
  }

  function importScan(m, region, doc) {
    if (doc?.format !== "deckcalc-android/1" || !Array.isArray(doc.cards) ||
        !doc.cards.length || doc.cards.length > 1000) throw new Error("請選取 Android 掃描結果 JSON。");
    if (doc.region !== region) throw new Error("掃描檔的區服不同，請切換至對應設定檔。");
    const rows = doc.cards.map((c) => {
      if (!c || !["member", "snap"].includes(c.kind) || !Number.isSafeInteger(c.id) || !valid(m, c))
        throw new Error("有不符合目前資料的卡片或數值，請先更新資料並確認區服。");
      return { kind: c.kind, id: c.id, ...values(c), include: true, warning: "", candidates: [c.id] };
    });
    merge(m, { members: {}, snaps: {} }, rows);
    return rows;
  }

  function repeated(seen, signature) {
    const mark = atob(signature);
    for (const old of seen) {
      let diff = 0;
      for (let i = 0; i < mark.length; i++) diff += Math.abs(mark.charCodeAt(i) - old.charCodeAt(i));
      if (diff < mark.length * 1.5) return true;
    }
    seen.push(mark);
    return false;
  }

  // One browser request per navigation step. Stop on a full turn even when the
  // thumbnail server is offline, or on a stationary last page (no blind retries).
  async function scan({ mode, limit, request, onCard, stopped }) {
    const kinds = mode === "both" ? ["member", "snap"] : [mode];
    let frame;
    for (const kind of kinds) {
      const step = async (action) => {
        if (stopped()) return false;
        frame = await request({ action, kind, ticket: frame?.ticket });
        return !stopped();
      };
      if (!frame && !(await step("read"))) return;
      const home = frame.page === "home";
      if (mode === "both" && !home) throw new Error("掃描兩類請先回到遊戲的「樂團 TOP」。");
      if (home && !(await step("open"))) return;
      if (frame.page === kind + "s" && !(await step("open"))) return;
      const seen = [];
      while (!stopped() && !frame.unchanged) {
        if (frame.page !== kind || !frame.card || !frame.signature) throw new Error("未讀到卡片詳情，掃描已停止。");
        if (repeated(seen, frame.signature)) break;
        // Ordinary navigation refreshes Android's idle timer. Long thumbnail
        // downloads need a heartbeat, scoped to this page and current ticket.
        let pending, failed;
        const timer = setInterval(() => {
          if (pending || stopped() || failed) return;
          pending = request({ action: "keep", kind, ticket: frame.ticket })
            .catch((e) => { failed = e; }).finally(() => { pending = null; });
        }, 10000);
        try {
          await onCard(frame.card, seen.length);
        } finally {
          clearInterval(timer);
          if (pending) await pending;
        }
        if (failed) throw failed;
        if (seen.length >= limit) break;
        if (!(await step("next"))) return;
      }
      if (home) {
        if (!(await step("back"))) return;
        if (!(await step("back"))) return;
      }
    }
  }

  const api = { fields, snapReference, snapFeatures, match, limits, valid, merge, exportScan, importScan, scan };
  if (node) module.exports = api;
  else root.AndroidScan = api;
})(typeof self !== "undefined" ? self : this);
