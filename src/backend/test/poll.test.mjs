import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../server.mjs";

// The frontend branch calls these three endpoints; shapes must match its PollData.
let srv;
before(async () => { srv = await startServer({ port: 0, stageKey: "k", pollDurationMs: 300 }); });
after(async () => { await srv.close(); });

const post = (path, body) => fetch(`${srv.httpUrl}${path}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

function assertPollShape(p) {
  assert.equal(typeof p.pollId, "string");
  assert.equal(typeof p.question, "string");
  assert.ok(Array.isArray(p.options) && p.options.length >= 2);
  for (const o of p.options) {
    assert.equal(typeof o.label, "string");
    assert.match(o.color, /^#[\da-f]{6}$/i);
    assert.ok(Array.isArray(o.strobeOrder));
  }
  assert.equal(p.counts.length, p.options.length);
  for (const k of ["closesAt", "serverNow", "remainingMs"]) assert.equal(typeof p[k], "number");
  assert.ok(["open", "closing", "closed"].includes(p.status));
}

test("reinitialize opens a poll the frontend can render", async () => {
  const res = await post("/api/poll/reinitialize", { voterId: "voter-aaaa" });
  assert.equal(res.status, 200);
  const p = await res.json();
  assertPollShape(p);
  assert.equal(p.status, "open");
  assert.equal(p.myVoteIndex, null);
  assert.equal(p.winnerIndex, null);
});

test("a phone can change its vote until the vote locks", async () => {
  const { pollId } = await (await post("/api/poll/reinitialize", { voterId: "voter-bbbb" })).json();
  const first = await post("/api/poll/vote", { pollId, voterId: "voter-bbbb", optionIndex: 1 });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).myVoteIndex, 1);
  const again = await post("/api/poll/vote", { pollId, voterId: "voter-bbbb", optionIndex: 0 });
  assert.equal(again.status, 200);
  const p = await again.json();
  assert.equal(p.myVoteIndex, 0);
  assert.deepEqual(p.counts.slice(0, 2), [1, 0], "the old vote is moved, not added");
  const status = await (await post("/api/poll/status", { pollId, voterId: "voter-bbbb" })).json();
  assert.equal(status.myVoteIndex, 0);
});

test("the poll says when votes lock and when the showpiece plays, 10 s apart", async () => {
  const p = await (await post("/api/poll/reinitialize", { voterId: "voter-ffff" })).json();
  assert.equal(p.locksAt, p.closesAt);
  assert.equal(p.playsAt - p.locksAt, 10_000);
});

test("bad requests get 400, an old poll id gets 404", async () => {
  assert.equal((await post("/api/poll/vote", { pollId: "x" })).status, 400);
  assert.equal((await post("/api/poll/status", { pollId: "nope", voterId: "voter-cccc" })).status, 404);
});

test("after closing, the poll reports a winner and a new one can start", async () => {
  const { pollId } = await (await post("/api/poll/reinitialize", { voterId: "voter-dddd" })).json();
  await post("/api/poll/vote", { pollId, voterId: "voter-dddd", optionIndex: 2 });
  await new Promise((r) => setTimeout(r, 900));
  const closed = await (await post("/api/poll/status", { pollId, voterId: "voter-dddd" })).json();
  assert.equal(closed.status, "closed");
  assert.equal(typeof closed.winnerIndex, "number");
  const late = await post("/api/poll/vote", { pollId, voterId: "voter-eeee", optionIndex: 0 });
  assert.equal(late.status, 409);
  const change = await post("/api/poll/vote", { pollId, voterId: "voter-dddd", optionIndex: 0 });
  assert.equal(change.status, 409, "votes are final once locked");
  const next = await (await post("/api/poll/reinitialize", { voterId: "voter-dddd" })).json();
  assert.notEqual(next.pollId, pollId);
});
