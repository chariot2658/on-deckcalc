// Review and apply recognized cards. The page owns profile and roster persistence.
function createImportTab(deps) {
  "use strict";
  const {
    $, esc, state, saveSettings, saveRoster, rosterLevel, cardName, memberTitle, snapTitle, rarityName, typeDot,
    renderCalc, renderMembers, renderSnaps,
  } = deps;

  // --- screenshot import ---

  // Cards read from screenshots, waiting for review ("member:12" -> entry), and thumbnail features per kind.
  const imp = { found: new Map(), shots: [], refs: {}, refsKey: null, busy: false, msg: "" };
  // A profile switch, master reload or "clear" invalidates every in-flight screenshot.
  let generation = 0;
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
  async function thumbRefs(kind, onProgress, current) {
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
      while (current() && next < list.length) {
        const it = list[next++];
        try {
          const img = await loadThumb(it.url);
          if (img) {
            try {
              if (!current()) return;
              refs.push({ id: it.id, feat: Recognize.thumbFeature(pixels(img, img.width, img.height), kind) });
            } finally {
              if (img.close) img.close();
            }
          }
        } catch (e) {
          console.warn("thumbnail", e);
          failed++;
        }
        if (current()) onProgress(++done, list.length);
      }
    };
    await Promise.all(Array.from({ length: 8 }, fetchNext));
    if (current() && !failed) imp.refs[kind] = refs;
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
      levelSure: !!card.level?.sure,
      preview: cropPreview(bmp, card.cell),
    };
    entry.include = entry.sure;
    mergeEntry(entry);
  }

  // Manual corrections and repeated screenshots must use the same card key.
  function mergeEntry(entry) {
    const key = entry.kind + ":" + entry.id;
    // An uncertain thumbnail can have a lower cap than the real card.
    // Keep the reading out of the applied value until a new ID validates it.
    if (entry.pendingLevel) {
      Object.assign(entry, entry.pendingLevel);
      delete entry.pendingLevel;
    }
    if (!(entry.level >= 1 && entry.level <= levelRange(entry.kind, entry.id))) {
      if (entry.level) entry.pendingLevel = { level: entry.level, levelSure: entry.levelSure };
      entry.level = null;
      entry.levelSure = entry.levelConflict = false;
    }
    const old = imp.found.get(key);
    if (!old) return void imp.found.set(key, entry);
    // Seen in more than one screenshot: keep the more certain reading.
    const score = (e) => (e.sure ? 4 : 0) + (e.levelSure ? 2 : 0) - e.dist;
    const keep = score(entry) > score(old) ? entry : old;
    // A third screenshot must not resolve a conflict by replacing the flagged reading.
    if (old.levelConflict || entry.levelConflict || (old.levelSure && entry.levelSure && old.level !== entry.level)) {
      const confirmed = (e) => e.levelSure || e.levelConflict ? e.level : 0;
      keep.level = Math.max(confirmed(old), confirmed(entry));
      keep.levelSure = false;
      keep.levelConflict = true;
    }
    keep.include = old.include || entry.include;
    imp.found.set(key, keep);
  }

  function setImportStatus(text) {
    const el = $("#imp-status");
    if (el) el.textContent = text;
  }

  /** Reads one decoded screenshot into imp.found; returns its summary line ({kind, count} or {error}). */
  async function readShot(bmp, of, current) {
    const data = pixels(bmp, bmp.width, bmp.height);
    const grid = Recognize.detectGrid(data);
    if (!grid) return { error: "找不到卡片格子" };
    const { refs, failed } = await thumbRefs(grid.kind, (d, n) => setImportStatus(`下載${KIND_LABEL[grid.kind]}縮圖 ${d}/${n}（只有第一次需要）`), current);
    if (!current()) return;
    setImportStatus("辨識中" + of);
    await new Promise((r) => setTimeout(r)); // let the status paint
    if (!current()) return;
    const out = Recognize.analyze(data, { [grid.kind]: refs }, grid);
    const warn = failed ? `有 ${failed} 張官方縮圖下載失敗，這些卡會認不出來，請再匯入一次這張截圖` : "";
    if (!out?.cards.length) return { error: warn || "沒有辨識到卡片（請用團員名單或快照清單畫面）" };
    for (const card of out.cards) addFound(grid.kind, card, bmp);
    return { kind: grid.kind, count: out.cards.length, warn };
  }

  async function importFiles(files) {
    const images = [...files].filter((f) => f.type.startsWith("image/"));
    if (!images.length || imp.busy) return;
    const run = ++generation;
    const current = () => generation === run;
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
          if (!current()) return;
          imp.shots.push({ name: file.name, error: "無法讀取這個圖檔" });
          continue;
        }
        try {
          if (!current()) return;
          const shot = await readShot(bmp, of, current);
          if (!current()) return;
          imp.shots.push({ name: file.name, ...shot });
        } catch (e) {
          if (!current()) return;
          console.error(e);
          imp.shots.push({ name: file.name, error: "辨識失敗，" + e.message });
        } finally {
          if (bmp.close) bmp.close();
        }
      }
    } finally {
      if (current()) {
        imp.busy = false;
        renderImport();
      }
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
    if (!e.include) return `<span class="muted">${own ? "保留 Lv " + rosterLevel(own.level) : "略過"}</span>`;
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

  // Omitting a card from the update does not mean it was absent from the screenshots.
  // Only offer removal for a kind with active rows, and apply exactly the previewed IDs.
  function removalPlan() {
    const ids = [], counts = [];
    if (imp.shots.some((s) => s.error || s.warn)) {
      return { ids, label: "有截圖或縮圖讀取失敗，這次只新增或更新。若要移除舊卡，請清除結果後重新匯入完整截圖。" };
    }
    for (const kind of Object.keys(KIND_LABEL)) {
      const rows = [...imp.found.values()].filter((e) => e.kind === kind);
      if (!rows.some((e) => e.include)) continue;
      const seen = new Set(rows.map((e) => e.id));
      const own = kind === "member" ? state.roster.members : state.roster.snaps;
      const missing = Object.keys(own).filter((id) => !seen.has(Number(id)));
      if (!missing.length) continue;
      counts.push(KIND_LABEL[kind] + " " + missing.length + " 張");
      for (const id of missing) ids.push({ kind, id });
    }
    const label = ids.length
      ? "同時移除截圖中沒出現的" + counts.join("、") + "（截圖涵蓋全部持有卡時才勾，未勾選的卡片保留）"
      : "沒有需要移除的卡片。整類都沒勾選時會保留該類清單。";
    return { ids, label };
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
    const removal = removalPlan();
    el.innerHTML = `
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
          <button id="imp-apply" ${chosen && !imp.busy ? "" : "disabled"}>套用 ${chosen} 張到清單</button>
          <label><input type="checkbox" id="imp-max" ${state.settings.importMaxLevel ? "checked" : ""}> 等級直接設成上限（目前特訓／開放上限能升到的最高等，方便先排隊伍再升級）</label>
          <label><input type="checkbox" id="imp-remove" ${!imp.busy && removal.ids.length ? "" : "disabled"}> ${removal.label}</label>
          <button class="ghost" id="imp-clear">清除結果</button>
        </div>
      </div>`
          : ""
      }`;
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
        delete e.pendingLevel;
        e.level = v >= 1 ? Math.min(v, levelRange(e.kind, e.id)) : null;
        e.levelSure = !!e.level;
        e.levelConflict = false;
        renderImport();
      };
      const pick = $(".i-id", row);
      if (pick)
        pick.onchange = (ev) => {
          imp.found.delete(key);
          e.id = Number(ev.target.value);
          e.sure = true; // chosen by the player
          e.include = true;
          mergeEntry(e);
          renderImport();
        };
    });
    $("#imp-max", el).onchange = (ev) => {
      state.settings.importMaxLevel = ev.target.checked;
      saveSettings();
      renderImport();
    };
    const remove = $("#imp-remove", el);
    $("#imp-apply", el).onclick = () => applyImport(remove.checked ? removal.ids : []);
    $("#imp-clear", el).onclick = () => {
      clearImport();
      renderImport();
    };
  }

  function applyImport(removals) {
    if (imp.busy) return;
    const chosen = [...imp.found.values()].filter((e) => e.include);
    if (!chosen.length) return;
    let added = 0, updated = 0, removed = 0;
    for (const e of chosen) {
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
    for (const { kind, id } of removals) {
      const list = kind === "member" ? state.roster.members : state.roster.snaps;
      if (list[id]) {
        delete list[id];
        removed++;
      }
    }
    saveRoster();
    imp.found.clear();
    imp.shots = [];
    imp.msg = `已套用：新增 ${added} 張、更新 ${updated} 張` + (removed ? `、移除 ${removed} 張` : "") + "。";
    renderMembers();
    renderSnaps();
    renderCalc();
    renderImport();
  }

  function clearImport() {
    generation++;
    imp.busy = false;
    imp.msg = "";
    imp.found.clear();
    imp.shots = [];
  }

  return { importFiles, renderImport, clearImport };
}
