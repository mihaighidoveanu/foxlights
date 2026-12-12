import { test } from "node:test";
import assert from "node:assert/strict";
import {
  beatMs, barMs, beatTime, beatIndexAt, nextBarAtOrAfter,
  tempoAt, changeTempo,
} from "../src/beat.mjs";

const t120 = { bpm: 120, b0: 1_000, bpb: 4 };

test("beat n lands at b0 + n * 60000 / bpm", () => {
  assert.equal(beatMs(t120), 500);
  assert.equal(barMs(t120), 2_000);
  assert.equal(beatTime(t120, 0), 1_000);
  assert.equal(beatTime(t120, 3), 2_500);
  assert.equal(beatTime(t120, -2), 0);
});

test("beat index at a time counts whole beats since b0", () => {
  assert.equal(beatIndexAt(t120, 1_000), 0);
  assert.equal(beatIndexAt(t120, 1_499), 0);
  assert.equal(beatIndexAt(t120, 1_500), 1);
  assert.equal(beatIndexAt(t120, 999), -1);
});

test("next bar line at or after a time", () => {
  assert.equal(nextBarAtOrAfter(t120, 1_000), 1_000);
  assert.equal(nextBarAtOrAfter(t120, 1_001), 3_000);
  assert.equal(nextBarAtOrAfter(t120, 5_000), 5_000);
  assert.equal(nextBarAtOrAfter(t120, -500), 1_000);
  assert.equal(nextBarAtOrAfter(t120, -1_000), -1_000);
});

test("tempoAt picks the segment in force at a time", () => {
  const later = { bpm: 140, b0: 9_000, bpb: 4 };
  const segments = [t120, later];
  assert.equal(tempoAt(segments, 8_999), t120);
  assert.equal(tempoAt(segments, 9_000), later);
  assert.equal(tempoAt(segments, 0), t120); // before the first segment, use the first
});

test("a tempo change lands on a bar line at least the lead time ahead", () => {
  const now = 4_200;
  const next = changeTempo([t120], 128, now, 1_500);
  // now + lead = 5700, next bar of the 120 BPM grid at or after it is 7000
  assert.equal(next.b0, 7_000);
  assert.equal(next.bpm, 128);
  assert.equal(next.bpb, 4);
  assert.ok(next.b0 >= now + 1_500);
});

test("a tempo change keeps every earlier beat where it was", () => {
  const segments = [t120];
  const next = changeTempo(segments, 90, 4_200, 1_500);
  const all = [t120, next];
  for (let t = 1_000; t < next.b0; t += 500) {
    const seg = tempoAt(all, t);
    assert.equal(seg, t120, `beat at ${t} must still follow the old tempo`);
  }
  assert.equal(tempoAt(all, next.b0), next);
});

test("tempo is clamped to a safe range", () => {
  assert.equal(changeTempo([t120], 10, 0, 1_500).bpm, 60);
  assert.equal(changeTempo([t120], 800, 0, 1_500).bpm, 600);
  assert.throws(() => changeTempo([t120], Number.NaN, 0, 1_500));
});
