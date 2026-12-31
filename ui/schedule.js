// Use one set of song choices for the selector, the submitted query and the
// calculation snapshot. Explicit event songs have their own availability rules.
function createCalcSchedule(Engine) {
  "use strict";
  const cache = new WeakMap();
  function index(m) {
    if (cache.has(m)) return cache.get(m);
    const dates = new Set();
    const songs = (m.t.MasterLiveMusic || []).map((row) => {
      const start = row._startAt ? +Engine.parseTime(row._startAt) : -Infinity;
      if (Number.isFinite(start)) dates.add(start);
      return { id: row._id, start };
    }).sort((a, b) => b.id - a.id);
    for (const table of ["MasterEvent", "MasterArenaSeason", "MasterArenaLeague", "MasterArenaLeagueRegulation"]) {
      for (const row of m.t[table] || []) {
        if (row._startAt) dates.add(+Engine.parseTime(row._startAt));
        // The final second named by the master is an inclusive instant.
        if (row._endAt) dates.add(+Engine.parseTime(row._endAt) + 1);
      }
    }
    const value = { songs, dates: [...dates].sort((a, b) => a - b) };
    cache.set(m, value);
    return value;
  }

  function choices(m, settings, event, now = new Date()) {
    const special = Engine.eventSpecialSongs(m, event, settings.mode);
    if (special) return special.map((row) => row.musicId);
    return index(m).songs.filter((row) => row.start <= now).map((row) => row.id);
  }

  function selected(m, settings, event, now = new Date()) {
    const id = settings.scoreSong;
    return id && choices(m, settings, event, now).includes(id) ? id : 0;
  }

  // Changes at a release, a switch of the automatic event, or a league rule
  // boundary. A pinned, playable song does not go stale when another opens.
  function scope(m, settings, event, now = new Date()) {
    const key = [event?._id];
    if (settings.mode === "arena") {
      const rule = Engine.arenaRule(m, settings.arenaLeague, now);
      if (rule) key.push(rule.season._id, rule.regulation._id, Engine.eventActive(event, now), Engine.arenaSongs(m, rule.bandId, now));
    } else if (settings.mode === "normal") {
      const score = settings.objective === "score";
      const saved = settings.multi && settings.multiSong !== "pick";
      const song = score && !saved && selected(m, settings, event, now);
      if (song) key.push(song);
      else if (score || !settings.skip || !(settings.skipRank > 0)) key.push(choices(m, settings, event, now));
    }
    return key;
  }

  // Wake only at a boundary. A suspended tab can miss a timer or resume after
  // the system clock was adjusted, so re-check on visibility changes as well.
  function watch(m, refresh, win, doc, clock = Date.now) {
    const { dates } = index(m);
    const next = (t) => dates.find((d) => d > t);
    let boundary = next(clock()), timer, stopped = false;
    function arm() {
      if (boundary != null) timer = win.setTimeout(check, Math.min(2147483647, Math.max(1, boundary - clock())));
    }
    function check() {
      if (stopped) return;
      if (timer != null) win.clearTimeout(timer);
      const previous = boundary;
      boundary = next(clock());
      arm();
      if (boundary !== previous) refresh();
    }
    arm();
    doc.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      if (timer != null) win.clearTimeout(timer);
      doc.removeEventListener("visibilitychange", check);
    };
  }

  return { choices, selected, scope, watch };
}

if (typeof module !== "undefined" && module.exports) module.exports = createCalcSchedule;
