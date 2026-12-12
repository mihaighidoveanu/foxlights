import { test } from "node:test";
import assert from "node:assert/strict";
import { createRoom, OPEN_ENDED_MS } from "../src/room.mjs";

function fakeClock(start = 0) {
  const clock = { t: start, now: () => clock.t };
  return clock;
}

function fakeConn(role = "fan") {
  return { role, sent: [], send(msg) { this.sent.push(msg); }, last(t) { return this.sent.filter((m) => m.t === t).at(-1); } };
}

function join(room, conn, hello = {}) {
  room.addConnection(conn);
  room.handleMessage(conn, { t: "hello", zone: { c: "C", r: "M" }, ...hello });
  return conn.last("welcome");
}

test("the room starts with the configured beat, first bar at least the lead time ahead", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 128, lead: 1_500 });
  const tempo = room.tempo();
  assert.equal(tempo.bpm, 128);
  assert.equal(tempo.bpb, 4);
  assert.ok(tempo.b0 >= 1_500);
});

test("a running heartbeat cue makes the beat visible from the first bar", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120 });
  const beat = room.cues().find((c) => c.fx === "heartbeat");
  assert.ok(beat, "heartbeat cue exists");
  assert.equal(beat.at, room.tempo().b0);
  assert.equal(beat.dur, OPEN_ENDED_MS);
  assert.equal(typeof beat.p.color, "string");
});

test("welcome carries room time, tempo and the running cues", () => {
  const clock = fakeClock(10_000);
  const room = createRoom({ roomNow: clock.now, bpm: 120 });
  clock.t = 12_345;
  const conn = fakeConn();
  const w = join(room, conn);
  assert.equal(w.roomTime, 12_345);
  assert.deepEqual(w.tempo, room.tempo());
  assert.ok(Array.isArray(w.tempos) && w.tempos.length >= 1);
  assert.ok(w.cues.some((c) => c.fx === "heartbeat"));
  assert.equal(typeof w.cid, "string");
  assert.equal(typeof w.deviceId, "string");
  assert.equal(w.cfg.maxFlashHz, 2);
});

test("expired cues are pruned and not sent to late joiners", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120 });
  const stage = fakeConn("stage");
  room.addConnection(stage);
  room.handleMessage(stage, { t: "cue.fire", fx: "solid", dur: 1_000, p: { color: "#7CF5C4" } });
  const solid = room.cues().find((c) => c.fx === "solid");
  assert.ok(solid);
  clock.t = solid.at + solid.dur + 1;
  assert.equal(room.cues().some((c) => c.fx === "solid"), false);
  const w = join(room, fakeConn());
  assert.equal(w.cues.some((c) => c.fx === "solid"), false);
});

test("a reload with the same device id gets the same identity and area back", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now });
  const first = fakeConn();
  const w1 = join(room, first, { zone: { c: "L", r: "F" } });
  room.removeConnection(first);
  const again = fakeConn();
  const w2 = join(room, again, { deviceId: w1.deviceId, zone: { c: "R", r: "B" } });
  assert.equal(w2.cid, w1.cid);
  assert.equal(w2.area, w1.area);
  assert.equal(w2.area, "FL");
});

test("Change: an explicit area update replaces the remembered area", () => {
  const room = createRoom({ roomNow: fakeClock().now });
  const conn = fakeConn();
  const w = join(room, conn, { zone: { c: "L", r: "F" } });
  room.handleMessage(conn, { t: "area.set", zone: { c: "R", r: "B" } });
  room.removeConnection(conn);
  const w2 = join(room, fakeConn(), { deviceId: w.deviceId });
  assert.equal(w2.area, "BR");
});

test("a new phone gets a new device id", () => {
  const room = createRoom({ roomNow: fakeClock().now });
  const a = join(room, fakeConn());
  const b = join(room, fakeConn());
  assert.notEqual(a.deviceId, b.deviceId);
  assert.notEqual(a.cid, b.cid);
});

test("operator cue lands on the first bar line at least 1500 ms ahead and reaches every phone", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500 });
  const fans = [fakeConn(), fakeConn(), fakeConn()];
  fans.forEach((f) => join(room, f));
  const stage = fakeConn("stage");
  room.addConnection(stage);
  clock.t = 4_321;
  room.handleMessage(stage, { t: "cue.fire", fx: "solid", dur: 6_000, p: { color: "#FF806E" } });
  for (const f of fans) {
    const cue = f.last("cue");
    assert.ok(cue, "fan got the cue");
    assert.ok(cue.at >= 4_321 + 1_500);
    const { b0 } = room.tempo();
    assert.equal((cue.at - b0) % 2_000, 0, "on a bar line");
  }
});

test("blackout reaches every phone immediately", () => {
  const clock = fakeClock(2_000);
  const room = createRoom({ roomNow: clock.now });
  const fan = fakeConn();
  join(room, fan);
  const stage = fakeConn("stage");
  room.addConnection(stage);
  room.handleMessage(stage, { t: "blackout" });
  assert.equal(fan.last("cue").fx, "blackout");
  assert.equal(fan.last("cue").at, 2_000);
});

test("tempo change is broadcast for a future bar and earlier beats stay put", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500 });
  const before = room.tempo();
  const fan = fakeConn();
  join(room, fan);
  const stage = fakeConn("stage");
  room.addConnection(stage);
  clock.t = 5_000;
  room.handleMessage(stage, { t: "tempo.set", bpm: 140 });
  const msg = fan.last("tempo");
  assert.equal(msg.bpm, 140);
  assert.ok(msg.b0 >= 6_500);
  assert.equal((msg.b0 - before.b0) % 2_000, 0, "starts on an old bar line");
  assert.deepEqual(room.tempoAt(msg.b0 - 1), before);
});

test("fans cannot send operator commands", () => {
  const room = createRoom({ roomNow: fakeClock().now });
  const fan = fakeConn();
  join(room, fan);
  const other = fakeConn();
  join(room, other);
  room.handleMessage(fan, { t: "cue.fire", fx: "solid", dur: 1_000, p: { color: "#FF806E" } });
  room.handleMessage(fan, { t: "tempo.set", bpm: 60 });
  room.handleMessage(fan, { t: "blackout" });
  assert.equal(other.sent.filter((m) => m.t === "cue" || m.t === "tempo").length, 0);
  assert.equal(room.tempo().bpm, 120);
});

test("heartbeat goes to every connected client", () => {
  const room = createRoom({ roomNow: fakeClock().now });
  const fans = [fakeConn(), fakeConn()];
  fans.forEach((f) => join(room, f));
  const stage = fakeConn("stage");
  room.addConnection(stage);
  room.heartbeat();
  for (const c of [...fans, stage]) assert.ok(c.last("heartbeat"));
});

test("strobe is clamped to 2 Hz", () => {
  const room = createRoom({ roomNow: fakeClock().now });
  const stage = fakeConn("stage");
  room.addConnection(stage);
  room.handleMessage(stage, { t: "cue.fire", fx: "strobe", dur: 4_000, p: { color: "#FFFFFF", hz: 10 } });
  assert.equal(room.cues().find((c) => c.fx === "strobe").p.hz, 2);
});
