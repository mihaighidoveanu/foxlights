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

const field = {
  name: "Back garden",
  locate: true,
  place: { lat: 44.4, lng: 26.1, widthM: 60, depthM: 60, bearingDeg: 90 },
  rows: 2,
  cols: 2,
  areas: [
    { id: "near", name: "Near the stage", landmark: "By the speakers", cells: [[0, 0], [0, 1]] },
    { id: "far", name: "By the gate", cells: [[1, 0], [1, 1]] },
  ],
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
  assert.deepEqual(body.areas.map((a) => a.id), ["near", "far"]);
  assert.equal((await told).id, saved.id);

  const pub = await (await call("GET", "/api/venue")).json();
  assert.equal(pub.venue.id, saved.id);
  assert.deepEqual(pub.venue.cells, [["near", "near"], ["far", "far"]]);
  const moved = await call("PUT", `/api/fans/${fan.deviceId}/area`, { areaId: "far" });
  assert.equal((await moved.json()).area, "far");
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
