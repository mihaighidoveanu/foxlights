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

test("a festival has several stages; the main one is used when none is named", async () => {
  const { stages } = await (await call("GET", "/api/stages")).json();
  assert.deepEqual(stages.map((s) => s.id), ["main", "forest", "beach"]);
  assert.equal((await call("GET", "/api/venue?stage=nope")).status, 404);
  const forest = await (await call("POST", "/api/fans?stage=forest", {})).json();
  assert.equal(srv.stages.get("forest").room.roomState().clients.length, 1);
  assert.equal(srv.room.roomState().clients.some((c) => c.cid === forest.cid && c.pixel === forest.pixel), false);
});

test("the dashboard needs the organizer key and lists every stage with its crowd", async () => {
  assert.equal((await call("GET", "/api/organizer/stages")).status, 401);
  const body = await (await call("GET", "/api/organizer/stages", undefined, org)).json();
  assert.equal(body.stages.length, 3);
  for (const s of body.stages) {
    assert.equal(typeof s.phones, "number");
    assert.ok(Array.isArray(s.tempos) && Array.isArray(s.cues));
    assert.ok(s.venue.rows >= 1 && Array.isArray(s.venue.cells));
  }
});

test("the organizer key opens the stage screen and the stage routes", async () => {
  assert.equal((await call("GET", "/api/stage/state", undefined, { "X-Stage-Key": "org" })).status, 200);
  assert.equal((await call("GET", "/api/stage/state", undefined, { "X-Stage-Key": "wrong" })).status, 401);
  const ws = await openSocket(`${srv.wsUrl}?role=stage&key=org&stage=beach`);
  ws.send(JSON.stringify({ t: "room.state" }));
  const state = await nextMessage(ws, (m) => m.t === "room.state");
  assert.equal(state.tempo.bpm, 128);
  ws.close();
  await assert.rejects(openSocket(`${srv.wsUrl}?stage=nope`), (e) => e.status === 404);
});
