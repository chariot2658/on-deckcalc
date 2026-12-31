// Whole-live Bad/Miss -> Good support. Each possible limit has its own distribution
// of combo lengths, so it must have its own score bounds and reward thresholds.
(function (root, create) {
  if (typeof module !== "undefined" && module.exports) module.exports = create;
  else root.createProtectedSearch = create;
})(typeof self !== "undefined" ? self : this, function (deps) {
  "use strict";
  const { solve, searchRoster, snapRowHolds } = deps;

  function protectionRows(m, snap) {
    const rows = [];
    for (const [id, level] of snap?.supportSkills || []) {
      for (const e of m.supportSkillEffects.get(id + ":" + level) || []) {
        if (e._skillEffectType !== 12006 || e._effectValue !== 3 || e._activationTimeSecond !== 99999 ||
            e._skillTriggerType !== 1 || e._skillReleaseConditionGroup || !(e._effectLimitCount > 0)) continue;
        const targets = e._skillTargetIDs.map((t) => m.skillTargets.get(t)?._judgement);
        if (!targets.includes(1) || !targets.includes(2)) continue;
        // Only static member conditions can be decided ahead of the play.
        const groups = [e._skillTriggerConditionGroup, e._skillConditionGroup].filter(Boolean);
        if (groups.every((g) => m.conditionSets.get(g)?.every((set) =>
          set._conditionIds.every((c) => m.skillConditions.get(c)?._conditionType === 5000)))) rows.push(e);
      }
    }
    return rows;
  }

  // The assignment DP must retain the matching snap even when five ordinary
  // alternatives give more power. COMBO Great conversions can impose additional
  // restrictions on other snaps, which vary by branch and cannot be cached here.
  function restriction(snaps, selected) {
    const indices = snaps.map((s) => selected.get(s.id));
    const special = indices.map(Boolean);
    const required = indices.map((entry) => !!entry?.limit);
    const allowed = new Map();
    const row = (v) => {
      if (!allowed.has(v.id)) allowed.set(v.id, indices.map((entry) => !entry || entry.members.has(v.id)));
      return allowed.get(v.id);
    };
    return (order, combo) => {
      const slots = order.map(row);
      if (!combo) return { special, required, allowed: slots, stable: true };
      return {
        special: special.map((mark, j) => mark || combo.special[j]),
        required: required.map((mark, j) => mark || combo.required[j]),
        allowed: slots.map((flags, i) => flags.map((flag, j) => flag && combo.allowed[i][j])),
      };
    };
  }

  const compare = (a, b) => b.score - a.score || b.power - a.power;
  const memberKey = (d) => d.members.map((v) => v.id).sort((a, b) => a - b).join(",");
  function merge(input, parts, started) {
    if (parts[0].error) return parts[0];
    const entries = parts.flatMap((part) => part.results.map((deck, i) => ({ deck, perSong: part.perSong?.[i], part })));
    entries.sort((a, b) => compare(a.deck, b.deck));
    const base = entries[0]?.part || parts[0];
    const seen = new Set();
    const chosen = [];
    for (const entry of entries) {
      const key = memberKey(entry.deck);
      if (seen.has(key)) continue;
      seen.add(key);
      chosen.push(entry);
      if (chosen.length >= (input.topK || 5)) break;
    }
    const out = { ...base, results: chosen.map((e) => e.deck) };
    if (base.random) {
      out.perSong = chosen.map((e) => e.perSong);
      out.songs = input.compareSongs && chosen.length ? chosen[0].perSong : [];
      if (input.compareSnapAlternative && chosen.length) {
        const next = entries.find((e) => e !== chosen[0] && memberKey(e.deck) === memberKey(chosen[0].deck));
        if (next && (!out.snapAlternative || compare(next.deck, out.snapAlternative.deck) < 0)) {
          out.snapAlternative = { deck: next.deck, perSong: next.perSong };
        }
      }
    } else {
      const songs = new Set();
      out.songs = parts.flatMap((p) => p.songs).sort(compare).filter((d) => {
        if (songs.has(d.chart.musicId)) return false;
        songs.add(d.chart.musicId);
        return true;
      });
      if (input.songTopK > 1) {
        const counts = new Map();
        out.songCandidates = parts.flatMap((p) => p.songCandidates || []).sort(compare).filter((d) => {
          const count = (counts.get(d.chart.musicId) || 0) + 1;
          counts.set(d.chart.musicId, count);
          return count <= input.songTopK;
        });
      }
    }
    out.stats = { ...base.stats, protectionBranches: parts.length, ms: Date.now() - started };
    for (const key of ["sets", "evaluated"]) out.stats[key] = parts.reduce((sum, p) => sum + p.stats[key], 0);
    return out;
  }

  return function search(input) {
    const started = Date.now();
    const roster = searchRoster(input);
    const breaks = input.accuracy?.breaks;
    if (!(breaks > 0) || !roster.snaps.length) return solve(input, roster);
    const m = input.master;
    const cards = [];
    for (const s of roster.snaps) {
      const rows = protectionRows(m, s);
      if (rows.length) cards.push({ id: s.id, rows });
    }
    if (!cards.length) return solve(input, roster);
    const max = Math.ceil(breaks);
    const options = cards.map(({ id, rows }) => {
      const limits = new Map([[0, new Set()]]);
      const actual = new Map();
      for (const v of roster.members) {
        let limit = 0;
        for (const e of rows) {
          if (!snapRowHolds(m, v, e)) continue;
          const trigger = e._skillTriggerConditionGroup;
          if (trigger && trigger !== e._skillConditionGroup && !snapRowHolds(m, v, { _skillConditionGroup: trigger })) continue;
          limit += e._effectLimitCount;
        }
        actual.set(v.id, limit);
        // Equal outcomes when all possible breaks fit, even across different bands.
        const key = Math.min(max, limit);
        if (!limits.has(key)) limits.set(key, new Set());
        limits.get(key).add(v.id);
      }
      return [...limits].map(([limit, members]) => ({ id, limit, members, actual }));
    });

    const parts = [];
    const selected = new Map();
    function visit(k, cap, required) {
      if (k < options.length) {
        for (const opt of options[k]) {
          if (opt.limit && required >= 5) continue;
          selected.set(opt.id, opt);
          visit(k + 1, cap + opt.limit, required + (opt.limit ? 1 : 0));
        }
        return;
      }
      const snaps = roster.snaps.filter((s) => !selected.has(s.id) || selected.get(s.id).members.size);
      const plan = {
        limit: Math.min(max, cap),
        restrict: (views) => restriction(views, selected),
        actual: (vs, ss) => ss.reduce((sum, s, i) => sum + (s && selected.get(s.id)?.actual.get(vs[i].id) || 0), 0),
      };
      const enabled = snaps.some((s) => selected.has(s.id));
      parts.push(solve(input, { ...roster, snaps }, enabled ? plan : null));
    }
    visit(0, 0, 0);
    return merge(input, parts, started);
  };
});
