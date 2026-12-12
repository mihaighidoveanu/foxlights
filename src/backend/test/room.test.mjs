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

test("calm mode starts enabled for the operator and phones", () => {
  const room = createRoom({ roomNow: fakeClock().now, bpm: 120 });
  assert.equal(room.roomState().calm, true);
  assert.equal(room.cues().filter((cue) => cue.fx === "calm").length, 1);
  const fan = fakeConn();
  assert.equal(join(room, fan).calm, true);
});

test("beat pulses go out ahead of time with smooth one-beat timing", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500 });
  const fan = fakeConn();
  join(room, fan);
  const { b0 } = room.tempo();
  for (clock.t = 0; clock.t <= 6_000; clock.t += 250) room.scheduleBeats();
  const pulses = fan.sent.filter((m) => m.t === "cue" && m.fx === "beat");
  const times = pulses.map((cue) => cue.at);
  assert.deepEqual(times.slice(0, 4), [b0, b0 + 500, b0 + 1_000, b0 + 1_500]);
  assert.equal(new Set(times).size, times.length, "each beat pulse is sent once");
  for (const cue of pulses) {
    assert.equal(cue.dur, 500, "the fade spans the beat interval");
    assert.match(cue.p.color, /^#[\da-f]{6}$/i);
  }
  // Sent at least the lead time ahead: the last pulse is no later than now + lead.
  assert.ok(times.at(-1) < 6_000 + 1_500);
  assert.ok(times.at(-1) >= 6_000 + 1_500 - 500);
});

test("beat pulses default to white", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120 });
  const fan = fakeConn();
  join(room, fan);
  for (clock.t = 0; clock.t <= 4_000; clock.t += 250) room.scheduleBeats();
  const colors = fan.sent.filter((m) => m.fx === "beat").map((cue) => cue.p.color);
  assert.ok(colors.length > 0);
  assert.deepEqual(new Set(colors), new Set(["#FFFFFF"]));
});

test("beat fades follow a tempo change from its first bar", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500 });
  const fan = fakeConn();
  join(room, fan);
  const stage = fakeConn("stage");
  room.addConnection(stage);
  for (clock.t = 0; clock.t <= 3_000; clock.t += 250) room.scheduleBeats();
  room.handleMessage(stage, { t: "tempo.set", bpm: 100 });
  const change = fan.last("tempo");
  for (; clock.t <= 9_000; clock.t += 250) room.scheduleBeats();
  const times = fan.sent.filter((m) => m.fx === "beat").map((m) => m.at);
  const before = times.filter((t) => t < change.b0);
  const after = times.filter((t) => t >= change.b0);
  assert.equal(after[0], change.b0);
  assert.equal(after[1] - after[0], 600);
  assert.equal(before.at(-1), change.b0 - 500);
});

test("manual stage tempo overrides music analysis until music-following is restored", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500 });
  const stage = fakeConn("stage");
  room.addConnection(stage);

  room.handleMessage(stage, { t: "tempo.set", bpm: 100 });
  const manual = stage.last("tempo");
  assert.equal(room.roomState().operatorTempoOverride, true);
  assert.equal(stage.last("tempo.mode").manual, true);
  room.applyAnalysis({ bpm: 150, downbeatAt: 0 });
  assert.equal(room.tempoAt(manual.b0 + 1).bpm, 100);

  room.handleMessage(stage, { t: "tempo.follow" });
  assert.equal(room.roomState().operatorTempoOverride, false);
  assert.equal(stage.last("tempo.mode").manual, false);
  room.applyAnalysis({ bpm: 150, downbeatAt: 0 });
  assert.equal(room.tempoAt(2_000).bpm, 150);
});

test("beat fades pause while an operator colour or blackout is showing", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500 });
  const fan = fakeConn();
  join(room, fan);
  const stage = fakeConn("stage");
  room.addConnection(stage);
  clock.t = 2_000;
  room.handleMessage(stage, { t: "cue.fire", fx: "solid", dur: 4_000, p: { color: "#FF806E" } });
  const solid = fan.last("cue");
  for (; clock.t <= 12_000; clock.t += 250) room.scheduleBeats();
  const during = fan.sent.filter((m) => m.fx === "beat" && m.at >= solid.at && m.at < solid.at + solid.dur);
  assert.equal(during.length, 0);
  assert.ok(fan.sent.some((m) => m.fx === "beat" && m.at >= solid.at + solid.dur), "beat comes back after");
});

test("fast songs space smooth beat pulses at or below 2 per second", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 180 });
  const fan = fakeConn();
  join(room, fan);
  for (clock.t = 0; clock.t <= 8_000; clock.t += 250) room.scheduleBeats();
  const times = fan.sent.filter((m) => m.fx === "beat").map((m) => m.at);
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= 500 - 1e-6);
});

test("600 BPM smooth beat pulses remain capped at 2 Hz", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 600 });
  const fan = fakeConn();
  join(room, fan);
  for (clock.t = 0; clock.t <= 8_000; clock.t += 50) room.scheduleBeats();
  const times = fan.sent.filter((message) => message.fx === "beat").map((cue) => cue.at);
  assert.ok(times.length > 0);
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= 500 - 1e-6);
});

test("beat pulses are not kept in the running cue list", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now });
  join(room, fakeConn());
  for (clock.t = 0; clock.t <= 4_000; clock.t += 250) room.scheduleBeats();
  assert.equal(room.cues().some((c) => c.fx === "beat"), false);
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

test("operator gradient cues validate and preserve their color stops", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now });
  const fan = fakeConn();
  join(room, fan);
  const stage = fakeConn("stage");
  room.addConnection(stage);
  const colors = ["#FF806E", "#7CF5C4", "#FFE66D"];

  room.handleMessage(stage, { t: "cue.fire", fx: "gradient", dur: 6_000, p: { color: colors[0], colors } });
  assert.deepEqual(fan.last("cue").p.colors, colors);
  assert.throws(
    () => room.fireCue({ fx: "gradient", p: { color: colors[0], colors: ["red"] } }),
    /Gradient cues need 2–5 six-digit hex colors/,
  );
});

test("the operator pulse color persists through other cues and reaches joining phones", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now });
  const fan = fakeConn();
  join(room, fan);
  const stage = fakeConn("stage");
  room.addConnection(stage);
  const color = "#FF806E";

  room.handleMessage(stage, { t: "cue.fire", fx: "pulse", p: { color } });
  assert.ok(fan.sent.some((message) => message.t === "operator.color" && message.color === color));
  assert.equal(room.roomState().operatorColor, color);
  assert.equal(room.showState().operatorColor, color);

  room.handleMessage(stage, { t: "cue.fire", fx: "solid", p: { color: "#7CF5C4" } });
  assert.equal(room.roomState().operatorColor, color);

  clock.t = 61_000;
  room.scheduleBeats();
  const beat = fan.sent.filter((message) => message.fx === "beat").at(-1);
  assert.equal(beat.p.color, color);
  const lateFan = fakeConn();
  join(room, lateFan);
  assert.equal(lateFan.last("welcome").operatorColor, color);
});

test("resetting the operator pulse color clears active pulse cues and restores the default", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now });
  const fan = fakeConn();
  join(room, fan);
  const stage = fakeConn("stage");
  room.addConnection(stage);
  room.handleMessage(stage, { t: "cue.fire", fx: "pulse", p: { color: "#FF806E" } });

  room.handleMessage(stage, { t: "operator.color.reset" });

  assert.equal(room.roomState().operatorColor, null);
  assert.equal(room.cues().some((cue) => cue.fx === "pulse" || cue.fx === "strobe"), false);
  assert.ok(fan.sent.some((message) => message.t === "operator.color.reset"));
  clock.t = 250;
  room.scheduleBeats();
  assert.equal(fan.sent.filter((message) => message.fx === "beat").at(-1).p.color, "#FFFFFF");
  const lateFan = fakeConn();
  join(room, lateFan);
  assert.equal(lateFan.last("welcome").operatorColor, null);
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
  room.handleMessage(fan, { t: "calm.set", on: false });
  assert.equal(other.sent.filter((m) => m.t === "cue" || m.t === "tempo").length, 0);
  assert.equal(room.tempo().bpm, 120);
  assert.equal(room.roomState().calm, true);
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

test("legacy strobe pulse rate is clamped to 2 Hz", () => {
  const room = createRoom({ roomNow: fakeClock().now });
  const stage = fakeConn("stage");
  room.addConnection(stage);
  room.handleMessage(stage, { t: "cue.fire", fx: "strobe", dur: 4_000, p: { color: "#FFFFFF", hz: 10 } });
  assert.equal(room.cues().find((c) => c.fx === "strobe").p.hz, 2);
});

test("beat pulses take the AI's mood colours, one per bar; the operator's colour still wins", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500 });
  const white = room.showState().beats;
  assert.ok(white.length > 0 && white.every((b) => b.p.color === "#FFFFFF"));
  const palette = ["#451f7c", "#722699", "#b52db4"];
  room.applyAnalysis({ bpm: 120, downbeatAt: 0, mood: { energy: 0.8, brightness: 0.5, palette } });
  clock.t = 10_000;
  const seg = room.tempoAt(clock.t);
  for (const b of room.showState().beats) {
    const bar = Math.floor(Math.round((b.at - seg.b0) / (60_000 / seg.bpm)) / seg.bpb);
    assert.equal(b.p.color, palette[((bar % 3) + 3) % 3]);
  }
  room.handleMessage(fakeConn("stage"), { t: "cue.fire", fx: "pulse", dur: 1_000, p: { color: "#00ff00" } });
  assert.ok(room.showState().beats.every((b) => b.p.color === "#00ff00"));
});

test("if the beat laptop drops, phones keep its last mood colours under the calm glow", () => {
  const clock = fakeClock();
  const room = createRoom({ roomNow: clock.now, bpm: 120, lead: 1_500, sourceTimeoutMs: 4_000 });
  const palette = ["#451f7c", "#722699", "#b52db4"];
  room.applyAnalysis({ bpm: 120, downbeatAt: 0, mood: { energy: 0.5, brightness: 0.5, palette } });
  clock.t = 20_000;
  room.checkSource();
  assert.ok(room.cues().some((c) => String(c.id).startsWith("calm-source")));
  const beats = room.showState().beats;
  assert.ok(beats.length > 0 && beats.every((b) => palette.includes(b.p.color)));
  assert.equal(room.roomState().music.lastAt, 0);
});
