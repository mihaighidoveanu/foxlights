import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../server.mjs";

// The frontend calls these three endpoints; shapes must match its PollData.
// Votes open on the organizer's timer (or when the organizer starts one), after listening.
let srv;
before(async () => { srv = await startServer({ port: 0, stageKey: "k", organizerKey: "org" }); });
after(async () => { await srv.close(); });

const call = (method, path, body, headers = {}) => fetch(`${srv.httpUrl}${path}`, {
  method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
});
const post = (path, body) => call("POST", path, body);
const org = { "X-Organizer-Key": "org" };

function assertPollShape(p) {
  assert.equal(typeof p.pollId, "string");
  assert.equal(typeof p.question, "string");
  assert.equal(p.options.length, 2);
  for (const o of p.options) {
    assert.ok(["fireworks", "ocean", "lighters"].includes(o.id));
    assert.equal(typeof o.label, "string");
    assert.match(o.color, /^#[\da-f]{6}$/i);
    assert.ok(Array.isArray(o.strobeOrder));
  }
  assert.equal(p.counts.length, 2);
  for (const k of ["closesAt", "locksAt", "playsAt", "serverNow", "remainingMs"]) assert.equal(typeof p[k], "number");
  assert.equal(p.playsAt - p.locksAt, 10_000);
  assert.ok(["open", "closing", "closed"].includes(p.status));
}

test("no vote right now: reinitialize answers 404 with an error message", async () => {
  const res = await post("/api/poll/reinitialize", { voterId: "voter-aaaa" });
  assert.equal(res.status, 404);
  assert.equal(typeof (await res.json()).error, "string");
});

test("once the organizer's vote opens, the frontend gets two showpieces and can change its vote", async () => {
  assert.equal((await call("PUT", "/api/organizer/settings", { listenMs: 0 }, org)).status, 200);
  assert.equal((await call("POST", "/api/organizer/votes", {}, org)).status, 202);
  await new Promise((r) => setTimeout(r, 400));
  const res = await post("/api/poll/reinitialize", { voterId: "voter-bbbb" });
  assert.equal(res.status, 200);
  const p = await res.json();
  assertPollShape(p);
  assert.equal(p.status, "open");
  assert.equal(p.myVoteIndex, null);

  assert.equal((await post("/api/poll/vote", { pollId: p.pollId, voterId: "voter-bbbb", optionIndex: 1 })).status, 200);
  const changed = await (await post("/api/poll/vote", { pollId: p.pollId, voterId: "voter-bbbb", optionIndex: 0 })).json();
  assert.equal(changed.myVoteIndex, 0);
  assert.deepEqual(changed.counts, [1, 0]);
  const status = await (await post("/api/poll/status", { pollId: p.pollId, voterId: "voter-bbbb" })).json();
  assert.equal(status.myVoteIndex, 0);
});

test("bad requests get 400, an old poll id gets 404", async () => {
  assert.equal((await post("/api/poll/vote", { pollId: "x" })).status, 400);
  assert.equal((await post("/api/poll/status", { pollId: "nope", voterId: "voter-cccc" })).status, 404);
});
