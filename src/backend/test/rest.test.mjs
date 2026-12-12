import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../server.mjs";
import { openSocket, nextMessage } from "./helpers.mjs";

// REST interface: everything a phone or the stage needs, over plain HTTP.
let srv;
before(async () => { srv = await startServer({ port: 0, bpm: 120, stageKey: "test-key" }); });
after(async () => { await srv.close(); });

const call = (method, path, body, headers = {}) => fetch(`${srv.httpUrl}${path}`, {
  method,
  headers: { "Content-Type": "application/json", ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const stage = { "X-Stage-Key": "test-key" };

test("GET /api/time stamps receive and send times for clock sync", async () => {
  const res = await call("GET", "/api/time?t0=42.5");
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.equal(b.t0, 42.5);
  assert.ok(b.t1 <= b.t2);
  assert.ok(b.t2 <= srv.room.roomNow());
  assert.equal((await call("GET", "/api/time?t0=abc")).status, 400);
});

test("POST /api/fans joins and returns the same welcome as the socket", async () => {
  const res = await call("POST", "/api/fans", { zone: { c: "L", r: "F" } });
  assert.equal(res.status, 201);
  const w = await res.json();
  for (const k of ["cid", "deviceId", "pixel", "x", "y", "roomTime", "tempo", "tempos", "cues", "cfg"]) assert.ok(k in w, k);
  assert.equal(w.area, "FL");
  assert.equal(w.tempo.bpm, 120);
  const again = await (await call("POST", "/api/fans", { deviceId: w.deviceId, zone: { c: "R", r: "B" } })).json();
  assert.equal(again.cid, w.cid, "a reload keeps its identity");
  assert.equal(again.area, "FL", "and its area");
});

test("PUT /api/fans/{deviceId}/area changes the area; unknown devices get 404", async () => {
  const w = await (await call("POST", "/api/fans", { zone: { c: "C", r: "M" } })).json();
  const res = await call("PUT", `/api/fans/${w.deviceId}/area`, { zone: { c: "R", r: "F" } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { deviceId: w.deviceId, area: "FR", square: null, delayMs: 0 });
  assert.equal((await call("PUT", "/api/fans/nope/area", { zone: { c: "R", r: "F" } })).status, 404);
});

test("GET /api/show gives the beat grid, running cues and the next beat flashes", async () => {
  const res = await call("GET", "/api/show");
  assert.equal(res.status, 200);
  const s = await res.json();
  assert.equal(s.tempo.bpm, 120);
  assert.ok(Array.isArray(s.tempos) && Array.isArray(s.cues) && Array.isArray(s.beats));
  assert.equal(typeof s.cfg.pollMs, "number");
  const horizon = s.roomTime + s.cfg.pollMs + s.cfg.leadMs;
  for (const b of s.beats) {
    assert.equal(b.fx, "beat");
    assert.ok(b.at >= s.roomTime && b.at < horizon, "beats cover the next poll interval plus the lead time");
  }
  assert.ok(s.beats.length >= 1);
});

test("operator endpoints need the stage key", async () => {
  assert.equal((await call("GET", "/api/stage/state")).status, 401);
  assert.equal((await call("POST", "/api/stage/blackout", {}, { "X-Stage-Key": "wrong" })).status, 401);
});

test("operator: fire a cue, set the tempo, black out; phones see it in /api/show and on sockets", async () => {
  const ws = await openSocket(srv.wsUrl);
  const cueMsg = nextMessage(ws, (m) => m.t === "cue" && m.fx === "solid");
  const cueRes = await call("POST", "/api/stage/cues", { fx: "solid", dur: 3_000, p: { color: "#FF806E" } }, stage);
  assert.equal(cueRes.status, 201);
  const cue = await cueRes.json();
  assert.ok(cue.at >= srv.room.roomNow() + 1_000);
  assert.equal((await cueMsg).id, cue.id);
  const show = await (await call("GET", "/api/show")).json();
  assert.ok(show.cues.some((c) => c.id === cue.id));

  const bad = await call("POST", "/api/stage/cues", { fx: "solid", p: { color: "red" } }, stage);
  assert.equal(bad.status, 400);

  const tempo = await (await call("POST", "/api/stage/tempo", { bpm: 100 }, stage)).json();
  assert.equal(tempo.bpm, 100);
  const after = await (await call("GET", "/api/show")).json();
  assert.ok(after.tempos.some((t) => t.bpm === 100 && t.b0 === tempo.b0));

  const black = await call("POST", "/api/stage/blackout", {}, stage);
  assert.equal(black.status, 201);
  assert.equal((await black.json()).fx, "blackout");
  ws.close();
});

test("GET /api/stage/state lists phones that joined over REST and keep polling", async () => {
  const w = await (await call("POST", "/api/fans", { zone: { c: "C", r: "B" } })).json();
  await call("GET", `/api/show?deviceId=${w.deviceId}`);
  const res = await call("GET", "/api/stage/state", undefined, stage);
  assert.equal(res.status, 200);
  const s = await res.json();
  assert.ok(s.clients.some((c) => c.cid === w.cid));
  assert.equal(s.tempo.bpm > 0, true);
});

test("unknown API routes get a JSON 404", async () => {
  const res = await call("GET", "/api/nope");
  assert.equal(res.status, 404);
  assert.equal(typeof (await res.json()).error, "string");
});

test("POST /api/stage/analysis: the beat laptop moves the beat; needs the stage key; bad input is a 400", async () => {
  assert.equal((await call("POST", "/api/stage/analysis", { bpm: 126, downbeatAt: 0 })).status, 401);
  // an earlier test set the tempo by hand, which overrides the music until the operator asks to follow it again
  srv.room.handleMessage({ role: "stage", send() {} }, { t: "tempo.follow" });
  const now = srv.room.roomNow();
  const res = await call("POST", "/api/stage/analysis", { bpm: 126, downbeatAt: now, mood: { energy: 0.7, brightness: 0.4 } }, stage);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.tempo.bpm, 126);
  assert.deepEqual(body.music.mood, { energy: 0.7, brightness: 0.4 });
  assert.equal(srv.room.tempoAt(now + 10_000).bpm, 126);
  for (const bad of [{ bpm: "fast", downbeatAt: now }, { bpm: 126 }, { bpm: 126, downbeatAt: now, section: "chorus" }, { mood: { energy: "high" } }]) {
    assert.equal((await call("POST", "/api/stage/analysis", bad, stage)).status, 400, JSON.stringify(bad));
  }
});

test("POST /api/stage/analysis keeps the mood's palette and feeling, and the AI's picks", async () => {
  const body = { mood: { energy: 0.8, brightness: 0.6, palette: ["#451f7c", "#722699", "#b52db4"], feeling: "dark" },
    picks: [{ id: "fireworks", color: "#b52db4", speed: 0.8, intensity: 0.9 }, { id: "lighters", color: "#722699", speed: 0.8, intensity: 0.9 }] };
  const res = await call("POST", "/api/stage/analysis", body, stage);
  assert.equal(res.status, 200);
  const { music } = await res.json();
  assert.deepEqual(music.mood, body.mood);
  assert.deepEqual(music.picks, body.picks);
  for (const bad of [{ mood: { energy: 0.5, brightness: 0.5, palette: ["red"] } }, { mood: { energy: 0.5, brightness: 0.5, feeling: 7 } }]) {
    assert.equal((await call("POST", "/api/stage/analysis", bad, stage)).status, 400, JSON.stringify(bad));
  }
});
