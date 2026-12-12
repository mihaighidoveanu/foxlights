import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../server.mjs";
import { openSocket, nextMessage } from "./helpers.mjs";

let srv;
before(async () => { srv = await startServer({ port: 0, stageKey: "stage", organizerKey: "org" }); });
after(async () => { await srv.close(); });

const call = (method, path, body, headers = {}) => fetch(`${srv.httpUrl}${path}`, {
  method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
});
const org = { "X-Organizer-Key": "org" };
const stage = { "X-Stage-Key": "stage" };

test("organizer endpoints need the organizer key", async () => {
  assert.equal((await call("GET", "/api/organizer/settings")).status, 401);
  assert.equal((await call("PUT", "/api/organizer/venue", { areas: [] }, stage)).status, 401);
});

test("GET /api/venue returns the areas phones match their location against", async () => {
  const v = await (await call("GET", "/api/venue")).json();
  assert.equal(v.areas.length, 9);
  assert.deepEqual(Object.keys(v.areas[0]).sort(), ["delayMs", "id", "landmark", "map", "name", "outline"]);
});

test("the organizer draws areas; fans join and change by area id", async () => {
  const areas = [
    { id: "pit", name: "Front of stage", landmark: "By the barrier",
      outline: [{ lat: 44.43, lng: 26.1 }, { lat: 44.431, lng: 26.1 }, { lat: 44.431, lng: 26.101 }] },
    { id: "lawn", name: "Back lawn", landmark: "Near the food trucks", delayMs: 180 },
  ];
  const put = await call("PUT", "/api/organizer/venue", { areas }, org);
  assert.equal(put.status, 200);
  assert.deepEqual((await put.json()).areas.map((a) => a.id), ["pit", "lawn"]);
  assert.equal((await call("PUT", "/api/organizer/venue", { areas: [{ id: "x" }] }, org)).status, 400);

  const w = await (await call("POST", "/api/fans", { areaId: "lawn" })).json();
  assert.equal(w.area, "lawn");
  assert.equal(w.delayMs, 180);
  assert.equal((await call("POST", "/api/fans", { areaId: "nope" })).status, 400);
  const moved = await call("PUT", `/api/fans/${w.deviceId}/area`, { areaId: "pit" });
  assert.deepEqual(await moved.json(), { deviceId: w.deviceId, area: "pit", square: null, delayMs: 0 });
});

test("settings: read and change the vote timer", async () => {
  const s = await (await call("GET", "/api/organizer/settings", undefined, org)).json();
  assert.equal(s.listenMs, 10_000);
  const next = await (await call("PUT", "/api/organizer/settings", { voteEveryMs: 300_000 }, org)).json();
  assert.equal(next.voteEveryMs, 300_000);
  assert.equal((await call("PUT", "/api/organizer/settings", { voteEveryMs: 5 }, org)).status, 400);
});

test("operator: area-only cue, calm mode on and off, tap tempo", async () => {
  const cue = await call("POST", "/api/stage/cues", { fx: "solid", p: { color: "#FF806E" }, areas: ["pit"] }, stage);
  assert.equal(cue.status, 201);
  assert.deepEqual((await cue.json()).areas, ["pit"]);

  const ws = await openSocket(srv.wsUrl);
  await call("POST", "/api/stage/calm", { on: false }, stage);
  const calmMsg = nextMessage(ws, (m) => m.t === "cue" && m.fx === "calm");
  const on = await (await call("POST", "/api/stage/calm", { on: true }, stage)).json();
  assert.equal(on.calm, true);
  assert.equal(on.cue.fx, "calm");
  assert.equal((await calmMsg).id, on.cue.id);
  assert.equal((await (await call("GET", "/api/show")).json()).calm, true);
  await call("POST", "/api/stage/calm", { on: false }, stage);
  assert.equal((await (await call("GET", "/api/show")).json()).calm, false);
  ws.close();

  const now = srv.room.roomNow();
  let r;
  for (let i = 0; i < 4; i += 1) r = await (await call("POST", "/api/stage/tap", { at: now + i * 500 }, stage)).json();
  assert.equal(r.taps, 4);
  assert.equal(r.tempo.bpm, 120);
});

test("a vote with the phone's device id counts toward its area's glow", async () => {
  await call("PUT", "/api/organizer/settings", { listenMs: 0 }, org);
  await call("POST", "/api/organizer/votes", {}, org);
  await new Promise((r) => setTimeout(r, 400));
  const w = await (await call("POST", "/api/fans", { areaId: "pit" })).json();
  const p = await (await call("POST", "/api/poll/reinitialize", { voterId: "voter-zzzz" })).json();
  const ws = await openSocket(srv.wsUrl);
  ws.send(JSON.stringify({ t: "hello", deviceId: w.deviceId }));
  await nextMessage(ws, (m) => m.t === "welcome");
  const glow = nextMessage(ws, (m) => m.t === "cue" && m.fx === "glow");
  await call("POST", "/api/poll/vote", { pollId: p.pollId, voterId: "voter-zzzz", deviceId: w.deviceId, optionIndex: 1 });
  const g = await glow;
  assert.deepEqual(g.areas, ["pit"]);
  assert.equal(g.p.color, p.options[1].color);
  ws.close();
});
