import { test } from "node:test";
import assert from "node:assert/strict";
import { createRoom } from "../src/room.mjs";
import { createVenue } from "../src/venue.mjs";

function fakeClock(start = 0) {
  const clock = { t: start, now: () => clock.t };
  return clock;
}
function fakeConn(role = "fan") {
  return { role, sent: [], send(m) { this.sent.push(m); }, last(t) { return this.sent.filter((m) => m.t === t).at(-1); } };
}
function join(room, conn, hello) {
  room.addConnection(conn);
  room.handleMessage(conn, { t: "hello", ...hello });
  return conn.last("welcome");
}

test("join by the organizer's area id; welcome carries the area's light delay", () => {
  const venue = createVenue();
  venue.setAreas([{ id: "pit", name: "Pit" }, { id: "lawn", name: "Lawn", delayMs: 180 }]);
  const room = createRoom({ roomNow: fakeClock().now, venue });
  const w = join(room, fakeConn(), { areaId: "lawn" });
  assert.equal(w.area, "lawn");
  assert.equal(w.delayMs, 180);
  const w2 = room.join({ areaId: "pit" });
  assert.equal(w2.area, "pit");
  assert.equal(w2.delayMs, 0);
  assert.throws(() => room.join({ areaId: "nowhere" }), /Unknown area/);
});

test("an area-only cue reaches only phones in those areas, and the stage", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now });
  const front = fakeConn(); join(room, front, { zone: { c: "L", r: "F" } });
  const back = fakeConn(); join(room, back, { zone: { c: "R", r: "B" } });
  const stage = fakeConn("stage"); room.addConnection(stage);
  const cue = room.fireCue({ fx: "glow", dur: 5_000, p: { color: "#FF806E" }, areas: ["FL"] });
  assert.deepEqual(cue.areas, ["FL"]);
  assert.ok(front.sent.some((m) => m.id === cue.id));
  assert.equal(back.sent.some((m) => m.id === cue.id), false);
  assert.ok(stage.sent.some((m) => m.id === cue.id));
  // late joiners and pollers get only their own area's cues
  clock.t = cue.at + 10;
  const lateBack = join(room, fakeConn(), { zone: { c: "R", r: "B" } });
  assert.equal(lateBack.cues.some((c) => c.id === cue.id), false);
  const frontDevice = front.last("welcome").deviceId;
  assert.ok(room.showState(frontDevice).cues.some((c) => c.id === cue.id));
  assert.equal(room.showState().cues.some((c) => c.id === cue.id), false, "unknown phone: whole-crowd cues only");
});

test("area cues with unknown areas are refused", () => {
  const room = createRoom({ roomNow: fakeClock().now });
  assert.throws(() => room.fireCue({ fx: "solid", p: { color: "#FFFFFF" }, areas: ["XX"] }), /Unknown area/);
});

test("a glow in one area does not stop the beat; a whole-crowd colour does", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120 });
  const fan = fakeConn(); join(room, fan, { zone: { c: "L", r: "F" } });
  room.fireCue({ fx: "glow", dur: 20_000, p: { color: "#FF806E" }, areas: ["FL"] });
  for (clock.t = 0; clock.t <= 8_000; clock.t += 250) room.scheduleBeats();
  assert.ok(fan.sent.filter((m) => m.fx === "beat").length >= 8);
});

test("showpiece cues carry their settings and pause the beat while they play", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120 });
  const fan = fakeConn(); join(room, fan, {});
  const show = room.playShowpiece({ fx: "fireworks", at: 6_000, dur: 4_000, p: { color: "#FF6A3D", speed: 0.8, intensity: 1 } });
  assert.equal(fan.last("cue").id, show.id);
  for (clock.t = 0; clock.t <= 12_000; clock.t += 250) room.scheduleBeats();
  const during = fan.sent.filter((m) => m.fx === "beat" && m.at >= 6_000 && m.at < 10_000);
  assert.equal(during.length, 0);
});

test("operator calm mode: a calm glow until it is turned off", () => {
  const clock = fakeClock(1_000);
  const room = createRoom({ roomNow: clock.now });
  const fan = fakeConn(); join(room, fan, {});
  const on = room.setCalm(true);
  assert.equal(on.fx, "calm");
  assert.equal(on.at, 1_000, "starts at once");
  assert.equal(room.showState().calm, true);
  clock.t = 5_000;
  const off = room.setCalm(false);
  assert.equal(off.id, on.id, "same cue id, so the phone replaces it");
  assert.equal(off.at + off.dur, 5_000, "ends now");
  assert.equal(fan.last("cue").id, on.id);
  assert.equal(room.showState().calm, false);
});

test("tap tempo: four taps set the tempo and the beat lands on the taps' grid", () => {
  const clock = fakeClock(10_000);
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500 });
  let r;
  for (const at of [10_000, 10_600, 11_200, 11_800]) { clock.t = at; r = room.tap(at); }
  assert.equal(r.taps, 4);
  assert.equal(r.tempo.bpm, 100);
  assert.ok(r.tempo.b0 >= 11_800 + 1_500);
  assert.equal((r.tempo.b0 - 11_800) % 600, 0, "in phase with the taps");
});

test("tap tempo: fewer than four taps change nothing; a pause starts over", () => {
  const clock = fakeClock(0);
  const room = createRoom({ roomNow: clock.now, bpm: 120 });
  assert.equal(room.tap(0).tempo, null);
  room.tap(600); room.tap(1_200);
  clock.t = 5_000;
  const r = room.tap(5_000);
  assert.equal(r.taps, 1, "more than 2 s since the last tap");
  assert.equal(room.tempo().bpm, 120);
});

test("beat laptop analysis moves the beat to the music's tempo and phase", () => {
  const clock = fakeClock(10_000);
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500 });
  room.applyAnalysis({ bpm: 128, downbeatAt: 9_900, mood: { energy: 0.8, brightness: 0.7 }, section: "groove" });
  const seg = room.tempoAt(20_000);
  assert.equal(seg.bpm, 128);
  const bar = 4 * 60_000 / 128;
  const k = (seg.b0 - 9_900) / bar;
  assert.ok(Math.abs(k - Math.round(k)) < 1e-9, "starts on one of the music's bar lines");
  assert.ok(seg.b0 >= 10_000 + 1_500);
  assert.deepEqual(room.music().mood, { energy: 0.8, brightness: 0.7 });
});

test("analysis that matches the current beat changes nothing", () => {
  const clock = fakeClock(10_000);
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500 });
  const { b0 } = room.tempo();
  const fan = fakeConn(); join(room, fan, {});
  room.applyAnalysis({ bpm: 120.1, downbeatAt: b0 + 2_000 + 3 });
  assert.equal(fan.sent.filter((m) => m.t === "tempo").length, 0);
});

test("if the beat laptop goes quiet, phones ease into a calm glow; it ends when the beat is back", () => {
  const clock = fakeClock(0);
  const room = createRoom({ roomNow: clock.now, bpm: 120, sourceTimeoutMs: 4_000 });
  const fan = fakeConn(); join(room, fan, {});
  room.checkSource();
  assert.equal(fan.sent.some((m) => m.fx === "calm"), false, "no laptop yet: nothing to lose");
  room.applyAnalysis({ bpm: 120, downbeatAt: room.tempo().b0 });
  clock.t = 3_000; room.checkSource();
  assert.equal(fan.sent.some((m) => m.fx === "calm"), false);
  clock.t = 5_000; room.checkSource();
  const calm = fan.last("cue");
  assert.equal(calm.fx, "calm");
  clock.t = 6_000;
  room.applyAnalysis({ bpm: 120, downbeatAt: room.tempo().b0 });
  const end = fan.sent.filter((m) => m.id === calm.id).at(-1);
  assert.ok(end.at + end.dur <= 6_000 + 1_500, "glow ends by the next bar");
});
