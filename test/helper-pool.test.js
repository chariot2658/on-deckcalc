// A nested Worker can fail to load before its first task (or between two batches).
// Both cases have to fall back instead of silently posting to an already dead worker.
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { read } = require("./scripts.js");

function fixture(cores = 8) {
  const workers = [];
  class Helper {
    constructor() {
      workers.push(this);
      this.sent = [];
    }
    postMessage(msg) {
      this.sent.push(msg.id);
      if (this.dead) return; // posting to a closed browser Worker is a silent no-op
      if (msg.throw) throw new Error("post failed");
      setImmediate(() => {
        if (msg.fail) this.fail();
        else if (msg.bad) this.onmessageerror?.({});
        else {
          this.onmessage({ data: { type: "progress", done: 1 } });
          this.onmessage({ data: { type: "done", out: msg.id } });
        }
      });
    }
    fail() {
      this.dead = true;
      this.onerror?.({ message: "load failed", preventDefault: () => { this.handled = true; } });
    }
    terminate() { this.closed = true; }
  }
  const ctx = vm.createContext({ self: { navigator: { hardwareConcurrency: cores } }, Worker: Helper,
    Engine: { plainDeck: (d) => d }, importScripts() {}, console });
  vm.runInContext(read("worker.js"), ctx);
  return { workers, pool: ctx.helperPool(8), split: ctx.splitRateWork, ctx };
}
const noop = () => {};
async function checkReplayHelper() {
  const replies = [];
  let loads = 0;
  const helper = vm.createContext({
    self: { postMessage: (msg) => replies.push(msg) }, importScripts() {},
    Simulate: {
      loadReplay: async () => { loads++; return {}; },
      chartRunner: (_s, id) => {
        if (!id) throw new Error("missing chart");
        return () => 7;
      },
      orderScores: (_s, _id, _power, _perf, _g, run) => run(),
      rewardScores: require("../simulate.js").rewardScores,
    },
  });
  vm.runInContext(read("simworker.js"), helper);
  const send = (type, scoreId) => helper.self.onmessage({ data: { type, scoreId, replay: {} } });
  await send("orderScores", 0);
  await send("orderScores", 1);
  assert.deepEqual(replies.map((r) => [r.type, r.out]), [["done", null], ["done", 7]]);
  assert.equal(loads, 1, "a missing chart must not discard the session");
  // The message chooses a cache key, never the callable. A non-function
  // must be replaced before rewardScores passes it to sampleScores.
  const cache = vm.runInContext("runners", helper);
  const key = cache.keys().next().value;
  cache.set(key, { invalid: true });
  await helper.self.onmessage({ data: { type: "rewardScores", scoreId: 1, samples: 2, job: 0, replay: {} } });
  assert.equal(replies.at(-1).type, "done", replies.at(-1).message);
  assert.equal(replies.at(-1).job, 0);
  assert.deepEqual(replies.at(-1).out.scores, [7, 7]);
  assert.equal(typeof cache.get(key), "function");
  assert.equal(loads, 1);
  await send("samples", 0);
  assert.match(replies.at(-1).message, /missing chart/);
  await send("unknown", 1);
  assert.match(replies.at(-1).message, /unknown/);
}

async function checkEarlyReplays() {
  const { workers, pool, ctx } = fixture(4);
  const cx = { key: "" };
  const tasks = [1, 2, 3, 4, 5, 6].map((scoreId) => ({ type: "rewardScores", scoreId, power: 10 }));
  const sim = (mean) => ({ mean, scores: [mean] });
  const reply = (h, msg) => h.onmessage({ data: { type: "done", job: msg.job, out: sim(msg.scoreId) } });
  const queue = pool.prefetch();
  for (const h of workers) h.postMessage = (msg) => h.sent.push(msg);
  for (const t of [...tasks, tasks[0]]) queue.send(ctx.replayKey(cx, t), t);
  assert.deepEqual(workers.map((h) => h.sent.length), [2, 2, 2]);
  workers[0].fail();
  const retried = [];
  for (const h of workers.slice(1)) {
    for (const msg of h.sent.reverse()) reply(h, msg);
    h.postMessage = (msg) => {
      retried.push(msg.scoreId);
      setImmediate(() => reply(h, msg));
    };
  }
  // A different final power must miss even with an identical scoreId.
  const final = [tasks[3], tasks[1], { ...tasks[4], power: 11 }, tasks[0], tasks[1]];
  const out = await ctx.replayTasks(final, cx, null, pool, queue);
  assert.deepEqual(Array.from(out, (s) => s.mean), [4, 2, 5, 1, 2]);
  assert.deepEqual(retried, [4, 5, 1]);
  pool.close();
}

async function checkRoomParts() {
  const { ctx, pool } = fixture();
  pool.close();
  const musicIds = Array.from({ length: 64 }, (_, i) => i + 1);
  const input = { objective: "points", multi: { auto: true }, accuracy: { perfectRate: 1 } };
  const result = (id) => ({ results: [{ id }], perSong: [[{ chart: { musicId: 1 }, score: 1 }]] });
  let reply, fail = false, retries = 0;
  ctx.self.postMessage = (msg) => { reply = msg; };
  ctx.console = { warn() {} };
  vm.runInContext("replay = {}; master = { t: {} };", ctx);
  ctx.engineInput = async () => input;
  ctx.resultKey = () => "room";
  ctx.gekisouCtx = () => ({});
  ctx.Engine.searchBudget = () => ({});
  ctx.Engine.gekisouSongGroups = () => [{ musicIds }];
  ctx.Engine.search = (query) => {
    retries++;
    assert.equal(query.roomPart, undefined);
    assert.equal(query.multi.pickSong, false);
    return result("retry");
  };
  ctx.lazyPool = () => ({
    close() {},
    run(tasks, finish) {
      // The later reply wins an exact tie. A lower sum loses even if
      // its enumeration index is smaller and the displayed scores tie.
      for (const [k, task] of tasks.entries()) if (!task.input.roomPart) finish(k, { results: [] });
      for (let k = tasks.length - 1; k >= 0; k--) {
        const part = tasks[k].input.roomPart;
        if (!part) continue;
        if (fail && part.index === 0) throw new Error("lost part");
        finish(k, { ...result(part.index), roomBest: {
          sum: part.index === 0 ? 0.9999 : 1, e: part.index,
        } });
      }
    },
  });
  await ctx.savedDecks({ input });
  assert.equal(reply.all.deck.id, 1);
  assert.equal(retries, 0);
  fail = true;
  await ctx.savedDecks({ input });
  assert.equal(reply.all.deck.id, "retry");
  assert.equal(retries, 1);
}

async function check() {
  await checkRoomParts();
  await checkReplayHelper();
  await checkEarlyReplays();
  assert.equal(fixture(2).pool, null);
  const recycled = fixture(4);
  await recycled.pool.run([{ id: 8 }], noop, noop, 1, true);
  assert.ok(recycled.workers[0].closed);
  assert.equal(recycled.workers.length, 4);
  await recycled.pool.run([{ id: 9 }], noop, noop, 1);
  assert.deepEqual(recycled.workers[3].sent, [9]);
  recycled.pool.close();
  const dynamic = fixture(4);
  const work = [{ id: 12, type: "search" }, { id: 13, type: "search" }];
  const done = [];
  const pending = dynamic.pool.run(work, (k, result) => {
    done.push(result);
    if (k === 1) work.push({ id: 14, type: "samples" }, { id: 15, type: "samples" });
  }, noop, 3, true);
  dynamic.workers[2].fail(); // awaiting the first search reply, no pending request
  await pending;
  assert.deepEqual(dynamic.workers[2].sent, []);
  assert.deepEqual(done.sort(), [12, 13, 14, 15]);
  assert.ok(dynamic.workers.slice(0, 2).every((worker) => worker.closed && worker.sent.length === 1));
  dynamic.pool.close();
  const { pool, workers, split } = fixture();
  assert.equal(workers.length, 6);

  const jobs = Array.from({ length: 123 }, (_, id) => ({ without: id % 14, id }));
  const charts = [{ jobs, done: 0 }];
  const chunks = split(charts, 6);
  assert.equal(chunks.length, 6);
  assert.deepEqual([...chunks.flatMap((chunk) => chunk.jobs)].sort((a, b) => a.id - b.id), jobs);
  const classes = (part) => new Set(part.jobs.map((job) => job.without)).size;
  assert.equal(chunks.reduce((n, chunk) => n + classes(chunk), 0), classes(charts[0]),
    "the same bare performer must never be measured in two chunks");
  assert.equal(split(charts, 1), charts);
  assert.equal(split([{ jobs: jobs.slice(0, 15) }], 6).length, 1);
  assert.equal(split([{ jobs: jobs.map((job) => ({ ...job, without: 0 })) }], 6).length, 1);
  const results = [], progress = [];
  const run = (tasks, n) => pool.run(tasks, (k, v) => results.push([k, v]), (k, v) => progress.push([k, v]), n);
  workers[4].fail();
  await run([{ id: 1 }]);
  workers[0].fail(); // failed after finishing a previous batch
  await run([2, 3, 4, 5].map((id) => ({ id })));
  assert.deepEqual(workers[4].sent, []);
  assert.deepEqual(workers[0].sent, [1]);
  assert.ok(workers[0].handled && workers[4].handled);
  assert.deepEqual(results, [[0, 1], [0, 2], [1, 3], [2, 4], [3, 5]]);
  assert.equal(progress.length, 5);

  await assert.rejects(run([{ id: 6, fail: true }, { id: 7 }, { id: 8 }], 2), /load failed/);
  assert.deepEqual(results.at(-1), [1, 7], "finish in-flight tasks before returning to the caller");
  assert.ok(!workers.some((w) => w.sent.includes(8)));
  await assert.rejects(run([{ id: 9, bad: true }]), /message/i);
  await assert.rejects(run([{ id: 10, throw: true }]), /post failed/);
  await run([{ id: 11 }]);
  assert.deepEqual(results.at(-1), [0, 11]);
  workers[5].fail();
  await assert.rejects(pool.run([{ id: 12 }], noop, noop), /no working helpers/);
  pool.close();
  assert.ok(workers.every((w) => w.closed));
}
const guard = setTimeout(() => { throw new Error("helper pool stuck after a worker failed"); }, 1500);
check().then(() => console.log("helper startup, idle, message and active failures, retry and shutdown OK"))
  .finally(() => clearTimeout(guard));
