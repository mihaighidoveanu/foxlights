import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleFromPong, SyncEstimator } from "../src/sync-client.mjs";

test("offset and round trip from the four timestamps", () => {
  // client clock is 1000 ms behind room time; 20 ms each way; server holds 2 ms
  const s = sampleFromPong({ t0: 0, t1: 1_020, t2: 1_022, t3: 42 });
  assert.equal(s.rtt, 40);
  assert.equal(s.offset, 1_000);
});

test("uneven delays bias the offset by half the difference", () => {
  // 30 ms up, 10 ms down: error = (30 - 10) / 2 = 10 ms
  const s = sampleFromPong({ t0: 0, t1: 1_030, t2: 1_030, t3: 40 });
  assert.equal(s.offset - 1_000, 10);
});

test("after the burst, offset is the median of the 3 fastest samples", () => {
  const est = new SyncEstimator({ burst: 8 });
  const samples = [
    { rtt: 80, offset: 1_030 }, { rtt: 12, offset: 1_001 }, { rtt: 60, offset: 980 },
    { rtt: 10, offset: 999 }, { rtt: 90, offset: 1_050 }, { rtt: 11, offset: 1_003 },
    { rtt: 70, offset: 960 }, { rtt: 50, offset: 1_020 },
  ];
  for (const s of samples) est.addBurstSample(s);
  assert.equal(est.ready, true);
  assert.equal(est.offset, 1_001);
  assert.equal(est.bestRtt, 10);
});

test("not ready until the burst is complete", () => {
  const est = new SyncEstimator({ burst: 8 });
  est.addBurstSample({ rtt: 10, offset: 5 });
  assert.equal(est.ready, false);
});

test("resync: slow samples are ignored, small drifts move at most 5 ms, big jumps are taken", () => {
  const est = new SyncEstimator({ burst: 1 });
  est.addBurstSample({ rtt: 10, offset: 1_000 });
  est.considerResync({ rtt: 16, offset: 1_020 }); // > 1.5 x best: ignored
  assert.equal(est.offset, 1_000);
  est.considerResync({ rtt: 12, offset: 1_020 }); // drift of 20 ms: step 5
  assert.equal(est.offset, 1_005);
  est.considerResync({ rtt: 11, offset: 1_003 }); // drift of -2 ms: take it
  assert.equal(est.offset, 1_003);
  est.considerResync({ rtt: 11, offset: 1_300 }); // >= 50 ms: jump
  assert.equal(est.offset, 1_300);
});

test("local time for a room time uses the offset", () => {
  const est = new SyncEstimator({ burst: 1 });
  est.addBurstSample({ rtt: 10, offset: 1_000 });
  assert.equal(est.localTimeFor(5_000), 4_000);
  assert.equal(est.roomTimeFor(4_000), 5_000);
});
