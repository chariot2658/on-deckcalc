// Generate roster-independent challenge snap rates and COMBO measurements with the same replay as the site.
// node tools/combo-samples.js uses the verified local test replay.
const fs = require("node:fs");
const path = require("node:path");
const E = require("../engine.js");
const S = require("../simulate.js");
const loadReplay = require("../test/replay.js");
async function build({ masterDir, musicFile, replayDir, out, replayHash } = {}) {
  if (!masterDir) require("../test/verify-data.js")();
  const root = path.resolve(__dirname, "../..");
  const raw = Object.fromEntries(E.TABLES.map((t) => [t, JSON.parse(fs.readFileSync(
    path.join(masterDir || path.join(root, "moenotes-masterdata/hk-tw-mo"), t + ".json"), "utf8"))]));
  const m = E.buildMaster(raw, "_traditionalChinese");
  const md = JSON.parse(fs.readFileSync(musicFile || path.join(root, "data/music-data.json"), "utf8"));
  const file = out || path.resolve(__dirname, "../music-data/combo-samples.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const session = await loadReplay(replayDir);
  const replay = replayHash || md.replay.sha256;
  buildChallenge(m, md, session, replay, path.join(path.dirname(file), "challenge-samples.json"));
  const battle = E.battleFromMusicData(md);
  const members = [...m.memberCards.keys()].map((id) => ({ id, level: 1, gekisouSkillLevel: 5 }));
  const scope = E.comboScope({ master: m, mode: "normal", battle, members, multi: { players: 5, auto: true } });
  if (!scope) return;
  const keys = [...m.gekisouSkillEffects.keys()].filter((k) => {
    if (!E.comboCountOf(m, ...k.split(":").map(Number))) return false;
    try {
      S.comboContext(m, [k], scope.support, scope.idle);
      return true;
    } catch (e) {
      if (!e.message.startsWith("Unsupported COMBO count skill ")) throw e;
      console.warn(e.message);
      return false;
    }
  }).sort();
  const ctx = S.comboContext(m, keys, scope.support, scope.idle);
  const bt = E.battleRates(battle, [1, 2, 3, 4, 5], 0.5);
  const rows = {};
  for (const [sid, chart] of battle.byScore) {
    if (!chart.missions.includes(1)) continue;
    const entry = S.comboBoostsWith(session, ctx, { ...bt, percents: chart.percents }, sid, keys);
    rows[sid] = [chart.percents, keys.map((k) => entry.b.get(k))];
  }
  const data = { replay, setting: E.gekisouKey(bt), support: ctx.support, top: ctx.top, idle: ctx.idle,
    bandId: ctx.bandId, characterId: ctx.characterId, justTypes: [...ctx.justTypes], hosts: ctx.rows, keys, rows };
  fs.writeFileSync(file, JSON.stringify(data) + "\n");
  console.log(Object.keys(rows).length, "charts,", keys.length, "skills");
}
// Limit build time and download size as the event catalogue grows. The
// remaining charts still use the same measureSnapJobs path on demand.
function buildChallenge(m, md, session, replay, file) {
  const events = [...m.events.values()].filter(E.eventHasChallenge)
    .sort((a, b) => b._startAt.localeCompare(a._startAt)).slice(0, 3);
  const musicIds = events.flatMap((e) => E.eventSpecialSongs(m, e, "challenge").map((s) => s.musicId));
  if (!musicIds.length) return;
  const members = [...m.memberCards.keys()].flatMap((id) =>
    Array.from({ length: m.liveSkillMaxLevel.get(m.memberCards.get(id)._liveSkillID) || 1 },
      (_, i) => ({ id, level: 1, skillLevel: i + 1 })));
  const snaps = [...m.snaps.keys()].flatMap((id) => Array.from({ length: 5 }, (_, i) => ({ id, level: 1, rank: i + 1 })));
  const { scoreIds, pairs } = E.scoreScope({ master: m, mode: "challenge", objective: "points", members, snaps,
    perPowerByScore: E.perPowerFromMusicData(md), musicIds, now: new Date("2100-01-01T00:00:00Z") });
  const keys = {};
  pairs.forEach((p, i) => { for (const key of p.keys) keys[key] = i; });
  const jobs = S.snapSkillJobs(m, pairs.map((p, i) => ({ ...p, keys: [i] })));
  const rows = {};
  for (const sid of scoreIds) {
    const rates = S.measureSnapJobs(session, sid, jobs, null);
    rows[sid] = jobs.map((_, i) => rates.get(i));
  }
  fs.writeFileSync(file, JSON.stringify({ replay, keys, rows }) + "\n");
  console.log(scoreIds.length, "challenge charts,", pairs.length, "pairing classes");
}
module.exports = build;
if (require.main === module) build().catch((e) => { console.error(e); process.exitCode = 1; });
