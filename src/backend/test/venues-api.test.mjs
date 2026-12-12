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

const M = 111_320;
const at = (e, n) => ({ lat: 44.4 + n / M, lng: 26.1 + e / (M * Math.cos((44.4 * Math.PI) / 180)) });
// 60 x 60 m, stage to the east: 2 x 2 squares of 30 m
const field = {
  name: "Back garden",
  locate: true,
  outline: [at(-30, 30), at(30, 30), at(30, -30), at(-30, -30)],
  stage: at(60, 0),
};

test("the venue library needs the organizer key", async () => {
  assert.equal((await call("GET", "/api/organizer/venues")).status, 401);
  assert.equal((await call("PUT", "/api/organizer/venues/active", { id: "hackstage" })).status, 401);
});

test("GET /api/venue also gives phones the grid to place themselves on", async () => {
  const v = await (await call("GET", "/api/venue")).json();
  assert.equal(v.venue.id, "hackstage");
  assert.equal(v.venue.locate, false);
  assert.deepEqual(v.venue.cells[1], ["ML", "MC", "MR"]);
});

test("the organizer lists venues, saves one, and puts it in use; phones are told", async () => {
  const list = await (await call("GET", "/api/organizer/venues", undefined, org)).json();
  assert.equal(list.activeId, "hackstage");
  assert.ok(list.venues.length >= 3);

  const created = await call("POST", "/api/organizer/venues", field, org);
  assert.equal(created.status, 201);
  const saved = await created.json();
  assert.equal(saved.name, "Back garden");

  const fan = await (await call("POST", "/api/fans", { areaId: "MC" })).json();
  assert.equal(fan.area, "MC");
  const ws = await openSocket(srv.wsUrl);
  ws.send(JSON.stringify({ t: "hello", areaId: "BR" }));
  await nextMessage(ws, (m) => m.t === "welcome");

  const told = nextMessage(ws, (m) => m.t === "venue");
  const put = await call("PUT", "/api/organizer/venues/active", { id: saved.id }, org);
  assert.equal(put.status, 200);
  const body = await put.json();
  assert.equal(body.venue.id, saved.id);
  assert.deepEqual(body.areas.map((a) => a.id), ["FL", "FR", "BL", "BR"]);
  assert.equal((await told).id, saved.id);

  const pub = await (await call("GET", "/api/venue")).json();
  assert.equal(pub.venue.id, saved.id);
  assert.deepEqual(pub.venue.cells, [["FL", "FR"], ["BL", "BR"]]);
  const moved = await call("PUT", `/api/fans/${fan.deviceId}/area`, { areaId: "BR" });
  assert.equal((await moved.json()).area, "BR");
  ws.close();

  assert.equal((await call("DELETE", `/api/organizer/venues/${saved.id}`, undefined, org)).status, 400, "in use");
  await call("PUT", "/api/organizer/venues/active", { id: "hackstage" }, org);
  assert.equal((await call("DELETE", `/api/organizer/venues/${saved.id}`, undefined, org)).status, 200);
});

test("built-in venues are copied on save, and bad venues get a reason", async () => {
  const { venues } = await (await call("GET", "/api/organizer/venues", undefined, org)).json();
  const arena = venues.find((v) => v.id !== "hackstage" && v.builtIn);
  const res = await call("PUT", `/api/organizer/venues/${arena.id}`, { ...arena, name: "My copy" }, org);
  assert.equal(res.status, 200);
  const copy = await res.json();
  assert.notEqual(copy.id, arena.id);
  assert.equal(copy.builtIn, false);
  const bad = await call("POST", "/api/organizer/venues", { ...field, cellM: 1 }, org);
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /cellM/);
  assert.equal((await call("PUT", "/api/organizer/venues/active", { id: "nope" }, org)).status, 400);
});

test("phones placed by location send their square; the REST answer carries it", async () => {
  const fan = await (await call("POST", "/api/fans", { square: [2, 1] })).json();
  assert.deepEqual(fan.square, [2, 1]);
  assert.equal(fan.area, "BC");
  const moved = await (await call("PUT", `/api/fans/${fan.deviceId}/area`, { areaId: "FL" })).json();
  assert.equal(moved.square, null);
  assert.equal((await call("POST", "/api/fans", { square: [7, 0] })).status, 400);
});
