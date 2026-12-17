// Playwright CLI run-code --filename=test/browser-smoke.js (see docs/development.md).
// The supplied tab stays untouched. Never use the player's profile, server or card list.
async tab => {
  const context = await tab.context().browser().newContext({
    timezoneId: "Asia/Taipei", viewport: { width: 1280, height: 920 },
  });
  try {
    const page = await context.newPage();
    const root = "http://127.0.0.1:8776/";
    const master = "https://raw.githubusercontent.com/StarMoe-org/moenotes-masterdata/main/";
    const errors = [];
    let helpers = 0;
    let failVersion = false;
    const check = (ok, msg) => {
      if (!ok) throw new Error(msg + (errors.length ? "\n" + errors.join("\n") : ""));
    };
    const $ = selector => page.locator(selector);
    const choose = (name, value) => $('input[name="' + name + '"][value="' + value + '"]').check();
    const open = name => $('button[data-tab="' + name + '"]').click();
    const loaded = () => $("#loading").waitFor({ state: "hidden" });
    const edit = async (locator, value, expected = value) => {
      await locator.fill(value);
      await locator.press("Tab");
      check(await locator.inputValue() === expected, value + " 未顯示採用值 " + expected);
    };
    const stale = () => $("#result-status").isVisible();
    const song = id => $('#scoreSong option[value="' + id + '"]').count();
    const jump = async date => page.clock.fastForward(Date.parse(date) - await page.evaluate(() => Date.now()));
    const run = async label => {
      await $("#run").click();
      await $("#run:enabled").waitFor({ timeout: 45000 });
      check(await $("#results .result").count() && !(await stale()), label + "未產生有效結果");
      check((await $("#results").innerText()).includes(label + "搜尋"), label + "搜尋標示不符");
    };
    const resize = async width => {
      await page.setViewportSize({ width, height: 900 });
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), width + "px 頁面超寬");
    };

    page.on("worker", w => { if (w.url() === root + "simworker.js") helpers++; });
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => {
      if (!["error", "warning"].includes(m.type())) return;
      if (failVersion && /current_version\.json: HTTP 503|status of 503/.test(m.text())) return;
      errors.push(m.text().slice(0, 200));
    });
    await context.route("**/*", async route => {
      const url = route.request().url().split("?")[0];
      if (url.startsWith(root)) return route.continue();
      const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
      if (url.startsWith(master)) {
        const file = url.slice(master.length);
        if (failVersion && file === "current_version.json") return route.fulfill({ headers, status: 503, body: "offline" });
        if (/^(?:current_version|hk-tw-mo\/[\w-]+)\.json$/.test(file)) {
          return route.fulfill({ headers, path: "../moenotes-masterdata/" + file, contentType: "application/json" });
        }
      }
      if (url.startsWith("https://assets.bdon.moe/")) {
        return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="110"/>' });
      }
      errors.push("Unexpected " + url);
      return route.abort();
    });
    await page.addInitScript(() => {
      if (location.origin !== "http://127.0.0.1:8776" || localStorage.getItem("deckcalc:profiles")) return;
      const members = [1, 6, 12, 18, 21, 3].map(id => [id, {
        level: id === 21 ? 28 : 30, rank: 1, awake: 1, skillLevel: 1, gekisouSkillLevel: 1,
      }]);
      const snaps = [60, 54, 34, 63, 40, 75].map(id => [id, { level: 40, rank: 1 }]);
      localStorage.setItem("deckcalc:roster:hk-tw-mo", JSON.stringify({
        members: Object.fromEntries(members), snaps: Object.fromEntries(snaps), player: {},
      }));
      localStorage.setItem("deckcalc:settings", JSON.stringify({
        region: "hk-tw-mo", eventId: 1, mode: "normal", multi: true, multiSong: "pick", objective: "score",
        perfectRate: 98, comboBreaks: 2, searchMode: "fast", difficulties: ["expert"], maxLevel: 35, scoreSong: 100054,
      }));
    });
    await page.clock.install({ time: Date.parse("2026-12-16T14:30:00+08:00") });
    await page.goto(root);
    await loaded();

    // A single real replay must agree in all three result views.
    await edit($("#perfectRate"), "106", "100");
    await edit($("#perfectRate"), "98");
    await edit($("#multiPlayers"), "9", "5");
    await edit($("#comboBreaks"), "0.5");
    await edit($("#comboBreaks"), "2");
    await run("快速");
    const first = $("#results .result").first();
    const score = await first.locator(".points").innerText();
    const summary = await first.innerText();
    const delta = summary.match(/回放與估分差 [+-][\d,]+/)?.[0];
    check(delta && summary.includes("依你的準度平均 " + score) && summary.includes("BAD／MISS 轉 GOOD 最多 2 次"), "回放明細不符");
    const row = $("#songs .song-row").first();
    const songText = await row.innerText();
    check(songText.includes(score) && songText.includes(delta) && await row.locator(".song-best").innerText() === "回放", "歌曲表不符");
    await row.click();
    const detail = await $("#song-deck").innerText();
    check(detail.includes(score) && detail.includes(delta), "逐曲詳情不符");

    // Compare the displayed integers. A missing replay must not be read as zero.
    await $("#compare-panel summary").click();
    const table = $("#comparison-body");
    await table.locator("table").waitFor();
    const gap = label => table.locator("tbody tr").filter({ hasText: label }).locator("td").last()
      .evaluate(e => Number(e.textContent.replaceAll(",", "").replace("−", "-")));
    const diff = await gap("激奏分數");
    check(diff > 0 && diff === await gap("無技能估分") + await gap("技能估計加分") + await gap("回放與估分差"), "分項與分差不符");
    await $("#compare-left").selectOption("1");
    check(await $("#compare-right").inputValue() === "0" && await gap("激奏分數") === -diff, "交換隊伍後分差未反轉");
    const compared = await table.innerText();
    await resize(390);
    check(!(await song(100121)) && !(await song(100120)), "新曲提早開放");
    await $("#comboBreaks").focus();
    await jump("2026-12-16T15:00:01+08:00");
    check(await song(100121) && await $("#scoreSong").inputValue() === "100054" && !(await stale()), "指定曲目被重設或誤報過期");
    check(await $("#comboBreaks:focus").count() && await table.innerText() === compared &&
      await $("#song-deck").innerText() === detail && await table.isVisible(), "新曲開放打斷比較或編輯");

    // Jump to the different member, edit its level, then undo the edit.
    const card = $(".compare-card[data-jump=member]").last();
    const id = await card.getAttribute("data-id");
    await card.click();
    const level = $('#tab-members .tile[data-id="' + id + '"] .c-level:focus');
    const widths = [320, 360, 390, 430, 442, 480, 540, 561, 640, 641, 768, 1280];
    for (const width of widths) {
      await resize(width);
      check(await level.evaluate(e => e.clientWidth >= 36 && e.scrollWidth <= e.clientWidth), width + "px 等級欄截字");
      check(await $(".tabs").evaluate(e => e.scrollWidth <= e.clientWidth), width + "px 分頁超寬");
    }
    const original = await level.inputValue();
    const field = $('#tab-members .tile[data-id="' + id + '"] .c-level');
    await edit(field, "88", "30");
    await edit(field, "27.5", "28");
    for (const value of [String(Number(original) - 1), original]) {
      await edit(field, value);
      await $("#jump-back").click();
      check(await stale() === (value !== original), "變更卡片等級後結果狀態不符");
      if (value !== original) await card.click();
    }
    for (const [value, label] of [["standard", "標準"], ["precise", "精確"]]) {
      await choose("searchMode", value);
      check(await stale(), label + "搜尋缺少過期提示");
      await run(label);
      check((await $("#results").innerText()).includes(await $("#searchHint").innerText()), label + "搜尋範圍不符");
    }
    await page.reload();
    await loaded();
    check(await $('input[name="searchMode"]:checked').inputValue() === "precise", "重載後搜尋模式未保存");

    // Keep the all-song search small. The new track is EXPERT Lv19.
    await choose("multi", "solo");
    await choose("searchMode", "fast");
    await $("#scoreSong").selectOption("0");
    await $("#maxLevel").fill("22");
    await $("#maxLevel").press("Tab");
    await run("快速");
    check(await $("#songs .song-row").count() > 1 && !(await song(100120)), "全曲範圍不符");
    await jump("2026-12-18T15:00:02+08:00");
    check(await stale() && await song(100120), "全曲結果應過期");
    await $("#scoreSong").selectOption("100120");
    await run("快速");
    check(await $("#songs .song-row").count() === 1 && (await row.innerText()).includes(await $("#scoreSong option:checked").innerText()), "未搜尋剛開放的歌曲");

    // The song filter must not leave an unrelated formation on screen.
    await choose("multi", "multi");
    await choose("multiSong", "saved");
    await run("快速");
    await choose("savedSort", "gap");
    const savedRows = $("#saved-songs .song-row");
    await savedRows.first().click();
    const selection = $("#saved-deck .result");
    const teams = await selection.count();
    const query = await $("#savedQ").elementHandle();
    await $("#savedQ").fill("no such song 123456");
    check(teams > 0 && !(await savedRows.count()) && !(await selection.count()), "篩選後保留了無關的隊伍");
    await $("#savedQ").fill("");
    check(await selection.count() === teams && await query.evaluate(e => e.isConnected), "清除搜尋字後未還原選擇或輸入框被替換");

    await $("#savedQ").fill("old profile");

    // A mixed trial is one simultaneous result per chart. Changing the chart
    // must keep the explicit choice and clear the previous replay.
    await resize(320);
    await open("trial");
    await choose("trialGoal", "mixed");
    await $("#trialMaxLv").fill("35");
    await $("#trialMaxLv").press("Tab");
    for (const goal of ["just", "combo", "luck"]) {
      await $('[data-mix-target="' + goal + '"]').selectOption({ index: 1 });
    }
    await $("#trialReplay").click();
    const runs = $("#trialReplayResult li");
    await runs.first().waitFor({ timeout: 45000 });
    const charts = await runs.allInnerTexts();
    check(charts.length === 3 && charts.every(s => /\d+／128 場/.test(s)), "試煉同場回放不完整");
    const next = $("[data-trial-chart]").first();
    const title = await next.evaluate(e => e.closest("tr").cells[1].innerText);
    await next.click();
    check((await $("#tab-trial tr").filter({ hasText: "目前配隊" }).innerText()).includes(title) &&
      !(await runs.count()), "試煉換歌後仍沿用舊回放");
    for (const name of ["trial", "members", "snaps", "import", "settings"]) {
      await open(name);
      await resize(320);
    }

    // Copy this disposable profile. Inject one failed version download and
    // make sure neither the old controls nor old results remain editable.
    await $("#newProfileName").fill("測試用的長名稱".repeat(5));
    await $("#newProfileRegion").selectOption("hk-tw-mo");
    await $("#copyProfile").click();
    await loaded();
    await resize(320);
    const copy = await $("#profile").inputValue();
    check(copy !== "hk-tw-mo" && !(await $("#results .result").count()), "複製設定檔帶入舊結果");
    await open("trial");
    check(await $('input[name="trialGoal"]:checked').inputValue() === "just", "副本沿用了舊試煉條件");
    await open("calc");
    await run("快速");
    check(await $("#savedQ").inputValue() === "" && await $('input[name="savedSort"]:checked').inputValue() === "type" &&
      await savedRows.count() > 0 && !(await selection.count()), "副本沿用了原設定檔的逐曲篩選或選取");
    await choose("searchMode", "standard");
    await $("#profile").selectOption("hk-tw-mo");
    await loaded();
    check(await $('input[name="searchMode"]:checked').inputValue() === "fast", "修改副本影響原設定檔");
    await open("settings");
    failVersion = true;
    await $("#profile").selectOption(copy);
    await loaded();
    check((await $("#tab-calc").innerText()).includes("503") && await $("#tab-calc").isVisible(), "未提示載入失敗");
    check(!(await $(".c-level,#profileName,#syncRoster,#run").count()) && await $(".tabs").isHidden(), "載入失敗仍能操作舊清單");
    failVersion = false;
    await $("#reload").click();
    await loaded();
    check(await $('input[name="searchMode"]:checked').inputValue() === "standard" &&
      await $("#tab-members .owned").count() === 6 && await $("#profile").inputValue() === copy, "重試未還原正確設定檔");

    // Exercise the review UI in this disposable copy. Use synthetic readings
    // so the test never needs a player's screenshots or the thumbnail host.
    await open("import");
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 16;
      const src = canvas.toDataURL();
      Data.memberThumb = Data.snapThumb = () => src;
      const shots = [{ kind: "member", ids: [1, 3, 12, 18, 21] }, { kind: "snap", ids: [54] }];
      Recognize.detectGrid = () => shots.shift();
      Recognize.thumbFeature = () => [];
      Recognize.analyze = (_data, _refs, grid) => ({
        cards: grid.ids.map(id => ({
          id, sure: true, dist: 0, alternatives: [], level: { level: 12, sure: id !== 1 },
          cell: { x: 0, y: 0, w: 16, h: 16 },
        })),
      });
      const files = new DataTransfer();
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      for (const shot of shots) files.items.add(new File([blob], shot.kind + ".png", { type: "image/png" }));
      const input = document.querySelector("#imp-file");
      input.files = files.files;
      input.dispatchEvent(new Event("change"));
    });
    await $("#imp-apply:enabled").waitFor();
    const warning = $(".imp-row .i-lv").filter({ hasText: "請確認" });
    await resize(320);
    check(await warning.evaluate(e => e.scrollWidth <= e.clientWidth), "待確認的等級文字超出卡片");
    await $('.imp-row[data-key="member:1"] .i-inc').uncheck();
    await $('.imp-row[data-key="snap:54"] .i-inc').uncheck();
    const removal = await $("#imp-remove").locator("..").innerText();
    check(removal.includes("成員卡 1 張") && !removal.includes("快照"), "移除預覽不符");
    await $("#imp-remove").check();
    await $("#imp-apply").click();
    check(await $("#tab-members .owned").count() === 5 && await $("#tab-snaps .owned").count() === 6 &&
      !(await $('#tab-members .owned[data-id="6"]').count()) &&
      await $('#tab-members [data-id="1"] .c-level').inputValue() === "30" &&
      await $('#tab-members [data-id="3"] .c-level').inputValue() === "12", "套用匯入時誤刪或改動未勾選的卡片");
    check(!errors.length, "瀏覽器執行錯誤");
    return { score, delta, diff, helpers, widths, charts, profiles: "OK", releases: "OK", review: "OK", savedTeams: teams };
  } finally {
    await context.close();
  }
}
