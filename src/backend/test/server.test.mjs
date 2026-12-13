import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../server.mjs";
import { openSocket, nextMessage } from "./helpers.mjs";

let srv;
before(async () => { srv = await startServer({ port: 0, bpm: 120, stageKey: "test-key", heartbeatMs: 200 }); });
after(async () => { await srv.close(); });

test("health check answers", async () => {
  const res = await fetch(`${srv.httpUrl}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("the beat test page is served", async () => {
  const res = await fetch(`${srv.httpUrl}/demo`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /FoxLights beat test/);
});

test("pong echoes id and t0, with t1 <= t2 on the room clock", async () => {
  const ws = await openSocket(srv.wsUrl);
  const pong = nextMessage(ws, (m) => m.t === "pong");
  ws.send(JSON.stringify({ t: "ping", id: 7, t0: 123.5 }));
  const msg = await pong;
  assert.equal(msg.id, 7);
  assert.equal(msg.t0, 123.5);
  assert.ok(msg.t1 <= msg.t2);
  assert.ok(msg.t2 - msg.t1 < 5, "server holds a ping for under 5 ms");
  const now = srv.room.roomNow();
  assert.ok(msg.t2 <= now && msg.t2 > now - 2_000);
  ws.close();
});

test("malformed pings and messages are ignored or answered with an error, never crash", async () => {
  const ws = await openSocket(srv.wsUrl);
  ws.send("not json");
  const err = await nextMessage(ws, (m) => m.t === "error");
  assert.equal(typeof err.error, "string");
  ws.send(JSON.stringify({ t: "ping", id: "x", t0: "y" }));
  const pong = nextMessage(ws, (m) => m.t === "pong");
  ws.send(JSON.stringify({ t: "ping", id: 1, t0: 1 }));
  assert.equal((await pong).id, 1, "the bad ping got no pong; the good one did");
  ws.close();
});

test("a phone that says hello gets a welcome with the predetermined beat", async () => {
  const ws = await openSocket(srv.wsUrl);
  const welcome = nextMessage(ws, (m) => m.t === "welcome");
  ws.send(JSON.stringify({ t: "hello", zone: { c: "C", r: "M" } }));
  const w = await welcome;
  assert.equal(w.tempo.bpm, 120);
  assert.equal(w.calm, false);
  assert.ok(Array.isArray(w.cues));
  ws.close();
});

test("stage connection needs the right key", async () => {
  await assert.rejects(openSocket(`${srv.wsUrl}?role=stage&key=wrong`), (e) => e.status === 401);
  const ok = await openSocket(`${srv.wsUrl}?role=stage&key=test-key`);
  const statePromise = nextMessage(ok, (m) => m.t === "room.state");
  ok.send(JSON.stringify({ t: "room.state" }));
  const state = await statePromise;
  assert.equal(state.tempo.bpm, 120);
  ok.close();
});

test("heartbeat reaches connected phones on the configured interval", async () => {
  const ws = await openSocket(srv.wsUrl);
  const hb = await nextMessage(ws, (m) => m.t === "heartbeat", 1_000);
  assert.equal(typeof hb.roomTime, "number");
  ws.close();
});

test("without a configured organizer key, the default is random, not guessable", async () => {
  const a = await startServer({ port: 0 });
  const b = await startServer({ port: 0 });
  try {
    if (!process.env.ORGANIZER_KEY) {
      assert.notEqual(a.organizerKey, b.organizerKey);
      assert.notEqual(a.organizerKey, "local-organizer-key");
      const res = await fetch(`${a.httpUrl}/api/organizer/settings`, { headers: { "X-Organizer-Key": "local-organizer-key" } });
      assert.equal(res.status, 401);
    }
  } finally { await a.close(); await b.close(); }
});

test("the beat laptop can send its analysis over the stage socket; phones get the new tempo", async () => {
  const fan = await openSocket(srv.wsUrl);
  const welcome = nextMessage(fan, (m) => m.t === "welcome");
  fan.send(JSON.stringify({ t: "hello", zone: { c: "C", r: "M" }, calm: false }));
  await welcome;
  const laptop = await openSocket(`${srv.wsUrl}?role=stage&key=test-key`);
  const tempo = nextMessage(fan, (m) => m.t === "tempo" && m.bpm === 131);
  laptop.send(JSON.stringify({ t: "analysis", bpm: 131, downbeatAt: srv.room.roomNow() }));
  assert.equal((await tempo).bpm, 131);
  const err = nextMessage(laptop, (m) => m.t === "error");
  laptop.send(JSON.stringify({ t: "analysis", bpm: 131 }));
  assert.match((await err).error, /downbeatAt/);
  fan.send(JSON.stringify({ t: "analysis", bpm: 90, downbeatAt: 0 }));
  assert.match((await nextMessage(fan, (m) => m.t === "error")).error, /stage/i);
  laptop.close(); fan.close();
});

test("the organizer screen joins with the organizer key and hears the laptop's reading; phones don't", async () => {
  const org = await startServer({ port: 0, bpm: 120, stageKey: "s-key", organizerKey: "o-key" });
  try {
    await assert.rejects(openSocket(`${org.wsUrl}?role=organizer&key=s-key`));
    const screen = await openSocket(`${org.wsUrl}?role=organizer&key=o-key`);
    const statePromise = nextMessage(screen, (m) => m.t === "room.state");
    screen.send(JSON.stringify({ t: "room.state" }));
    const state = await statePromise;
    assert.equal(state.music.insight, null);
    const fan = await openSocket(org.wsUrl);
    const laptop = await openSocket(`${org.wsUrl}?role=stage&key=s-key`);
    const insight = { feeling: "joyful", heard: [1, 2, 3] };
    let fanGotMusic = false;
    fan.on("message", (raw) => { if (JSON.parse(String(raw)).t === "music") fanGotMusic = true; });
    const music = nextMessage(screen, (m) => m.t === "music");
    laptop.send(JSON.stringify({ t: "analysis", mood: { energy: 0.6, brightness: 0.5, palette: ["#112233"] }, insight }));
    const m = await music;
    assert.deepEqual(m.insight, insight);
    assert.deepEqual(m.mood.palette, ["#112233"]);
    assert.equal(typeof m.lastAt, "number");
    laptop.send(JSON.stringify({ t: "analysis", insight: "x".repeat(10) }));
    assert.match((await nextMessage(laptop, (x) => x.t === "error")).error, /insight/);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(fanGotMusic, false);
    for (const ws of [screen, fan, laptop]) ws.close();
  } finally { await org.close(); }
});
