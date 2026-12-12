import { test } from "node:test";
import assert from "node:assert/strict";
import { cueTime } from "../src/schedule.mjs";

const t120 = { bpm: 120, b0: 1_000, bpb: 4 };

test("a cue fires on the first bar line at least the lead time ahead", () => {
  assert.equal(cueTime([t120], 2_000, { lead: 1_500 }), 5_000);
  assert.equal(cueTime([t120], 1_500, { lead: 1_500 }), 3_000);
});

test("a cue never fires sooner than the lead time", () => {
  for (let now = 0; now < 10_000; now += 137) {
    const at = cueTime([t120], now, { lead: 1_500 });
    assert.ok(at >= now + 1_500, `cue at ${at} for now ${now}`);
    assert.ok(at < now + 1_500 + 2_000, "and no later than one bar after that");
  }
});

test("a cue after a tempo change follows the new grid", () => {
  const fast = { bpm: 150, b0: 9_000, bpb: 4 }; // bar = 1600 ms
  const at = cueTime([t120, fast], 8_000, { lead: 1_500 });
  // 8000 + 1500 = 9500 lies in the 150 BPM segment: next bar at 10600
  assert.equal(at, 10_600);
});

test("blackout fires immediately", () => {
  assert.equal(cueTime([t120], 2_345, { lead: 1_500, immediate: true }), 2_345);
});
