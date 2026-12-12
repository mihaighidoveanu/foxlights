import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../server.mjs";
import { SimPhone } from "./helpers.mjs";
import { tempoAt, beatTime, beatIndexAt } from "../src/beat.mjs";

const PHONES = 40;
const SPREAD_LIMIT_MS = 30; // spec section 1: phones in one area within 30 ms

let srv;
before(async () => { srv = await startServer({ port: 0, bpm: 120, stageKey: "k", heartbeatMs: 60_000 }); });
after(async () => { await srv.close(); });

// Small deterministic random source so failures can be reproduced.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

test(`${PHONES} phones with wrong clocks and uneven delays flash each beat within ${SPREAD_LIMIT_MS} ms`, async () => {
  const rand = rng(42);
  const phones = Array.from({ length: PHONES }, () => {
    const base = 5 + rand() * 60;           // 5-65 ms path delay, same both ways
    const jitter = () => rand() * 25;       // 0-25 ms queueing jitter per message
    return new SimPhone({
      url: srv.wsUrl,
      skewMs: (rand() - 0.5) * 20_000,      // phone clock up to +-10 s off
      upMs: () => base + jitter(),
      downMs: () => base + jitter(),
    });
  });

  await Promise.all(phones.map((p) => p.connect()));
  // sync in small batches, as phones scanning a QR code arrive over seconds;
  // 40 simultaneous bursts in one test process would mostly measure the test
  // harness's own event-loop delays
  for (let i = 0; i < phones.length; i += 5) await Promise.all(phones.slice(i, i + 5).map((p) => p.sync()));
  for (const p of phones) p.send({ t: "hello", zone: { c: "C", r: "M" } });
  await new Promise((r) => setTimeout(r, 400));

  for (const p of phones) {
    const welcome = p.messages.find((m) => m.t === "welcome");
    assert.ok(welcome, "every phone was welcomed");
    p.tempo = welcome.tempo;
  }

  // Pick a beat a few seconds ahead. Each phone computes the local time it
  // will flash; converted to the shared machine clock, those moments must agree.
  const segments = [phones[0].tempo];
  const target = srv.room.roomNow() + 3_000;
  const n = beatIndexAt(tempoAt(segments, target), target) + 1;
  const beatRoom = beatTime(tempoAt(segments, target), n);

  const fireMachineTimes = phones.map((p) => {
    const tempo = p.tempo;
    assert.deepEqual(tempo, phones[0].tempo, "all phones share one beat grid");
    const localFire = p.est.localTimeFor(beatRoom);
    return localFire - p.skewMs; // back to the machine clock all phones share
  });

  const spread = Math.max(...fireMachineTimes) - Math.min(...fireMachineTimes);
  const truth = srv.room.machineTimeFor(beatRoom);
  const worst = Math.max(...fireMachineTimes.map((t) => Math.abs(t - truth)));
  console.log(`beat ${n}: spread ${spread.toFixed(2)} ms, worst error ${worst.toFixed(2)} ms`);
  assert.ok(spread <= SPREAD_LIMIT_MS, `spread ${spread.toFixed(2)} ms`);

  phones.forEach((p) => p.close());
});

test("a phone that joins late gets the same beat grid as everyone else", async () => {
  const early = new SimPhone({ url: srv.wsUrl, skewMs: 1_234, upMs: () => 10, downMs: () => 10 });
  await early.connect();
  early.send({ t: "hello", zone: { c: "L", r: "F" } });
  await new Promise((r) => setTimeout(r, 1_200));
  const late = new SimPhone({ url: srv.wsUrl, skewMs: -5_678, upMs: () => 40, downMs: () => 40 });
  await late.connect();
  late.send({ t: "hello", zone: { c: "R", r: "B" } });
  await new Promise((r) => setTimeout(r, 300));
  const a = early.messages.find((m) => m.t === "welcome");
  const b = late.messages.find((m) => m.t === "welcome");
  assert.deepEqual(b.tempo, a.tempo);
  assert.deepEqual(b.cues.find((c) => c.fx === "heartbeat"), a.cues.find((c) => c.fx === "heartbeat"));
  early.close(); late.close();
});
