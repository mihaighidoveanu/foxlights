import { test } from "node:test";
import assert from "node:assert/strict";
import { createRoomClock } from "../src/clock.mjs";

test("room time starts near zero and counts milliseconds since start", () => {
  let fake = 5_000;
  const roomNow = createRoomClock(() => fake);
  assert.equal(roomNow(), 0);
  fake += 250;
  assert.equal(roomNow(), 250);
});

test("room time never goes backwards", () => {
  let fake = 100;
  const roomNow = createRoomClock(() => fake);
  fake = 200;
  const first = roomNow();
  fake = 150; // a misbehaving source must not move room time back
  assert.ok(roomNow() >= first);
});

test("default room clock is monotonic and does not use wall-clock time", () => {
  const roomNow = createRoomClock();
  const a = roomNow();
  const b = roomNow();
  assert.ok(a >= 0 && a < 1_000);
  assert.ok(b >= a);
});
