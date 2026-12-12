import { test } from "node:test";
import assert from "node:assert/strict";
import { createShowpieces, ShowpieceError } from "../src/showpieces.mjs";
import { createVotes } from "../src/votes.mjs";
import { DEFAULT_SETTINGS } from "../src/venue.mjs";
import { startServer } from "../server.mjs";

const aurora = { label: "Aurora", icon: "\u{1F30C}", colors: ["#b44dff", "#FF4D9A"], beats: 2, brightness: 0.8, energy: 0.7, feel: "epic" };

test("the organizer's list starts with Fireworks, Ocean and Lighters, all switched on", () => {
  const s = createShowpieces();
  assert.deepEqual(s.list().map((p) => [p.id, p.on]), [["fireworks", true], ["ocean", true], ["lighters", true]]);
});

test("a designed showpiece is checked and kept; at least two must stay switched on", () => {
  const s = createShowpieces();
  const made = s.save(aurora);
  assert.equal(made.id, "custom-1");
  assert.deepEqual(made.colors, ["#B44DFF", "#FF4D9A"]);
  assert.throws(() => s.save({ ...aurora, beats: 3 }), ShowpieceError);
  assert.throws(() => s.save({ ...aurora, colors: [] }), ShowpieceError);
  assert.throws(() => s.save({ ...aurora, label: "" }), ShowpieceError);
  s.save({ ...s.get("ocean"), on: false }, "ocean");
  s.save({ ...s.get("lighters"), on: false }, "lighters");
  assert.throws(() => s.save({ ...s.get("fireworks"), on: false }, "fireworks"), /at least two/);
  assert.throws(() => s.remove("custom-1"), /at least two/);
});

test("the AI picks two of the ones switched on: its own picks if listed, else the best fit to the music", () => {
  const s = createShowpieces();
  s.save(aurora);
  assert.deepEqual(s.choose({ picks: [{ id: "lighters" }, { id: "ocean" }] }).pair.map((p) => p.id), ["lighters", "ocean"]);
  // intense, epic music: Fireworks and the designed Aurora fit best
  assert.deepEqual(s.choose({ mood: { energy: 0.8 }, feelings: { epic: 0.9 } }).pair.map((p) => p.id).sort(), ["custom-1", "fireworks"]);
  // switched off: never offered, even when the AI asked for it
  s.save({ ...s.get("fireworks"), on: false }, "fireworks");
  const pair = s.choose({ mood: { energy: 0.8 }, picks: [{ id: "fireworks" }, { id: "ocean" }] }).pair.map((p) => p.id);
  assert.ok(!pair.includes("fireworks"));
  assert.equal(pair[0], "ocean");
});

test("the winner plays on phones as designed: its colours take turns, at its brightness", () => {
  const showpieces = createShowpieces();
  showpieces.save(aurora);
  showpieces.save({ ...showpieces.get("fireworks"), on: false }, "fireworks");
  showpieces.save({ ...showpieces.get("lighters"), on: false }, "lighters");
  const clock = { t: 0 };
  const played = [];
  const votes = createVotes({
    now: () => clock.t,
    settings: () => ({ ...DEFAULT_SETTINGS, voteEveryMs: 0 }),
    music: () => ({ mood: { energy: 0.7 } }),
    nextPhraseAtOrAfter: (t) => Math.ceil(t / 16_000) * 16_000,
    phraseMs: () => 16_000,
    areaOf: () => null,
    onPlay: (cue) => played.push(cue),
    onLean: () => {},
    showpieces,
  });
  votes.startNow();
  for (; clock.t <= 10_000; clock.t += 250) votes.tick();
  const p = votes.current();
  const index = p.options.findIndex((o) => o.id === "custom-1");
  assert.ok(index >= 0);
  votes.vote({ pollId: p.pollId, voterId: "voter-0001", optionIndex: index });
  for (; clock.t <= p.playsAt; clock.t += 250) votes.tick();
  assert.equal(played.length, 1);
  assert.equal(played[0].fx, "custom-1");
  assert.deepEqual(played[0].p, { showpiece: true, label: "Aurora", color: "#B44DFF", colors: ["#B44DFF", "#FF4D9A"], speed: 0.4, intensity: 0.8 });
});

test("the organizer edits the list over REST with the organizer key", async () => {
  const srv = await startServer({ port: 0, organizerKey: "o-key", stageKey: "s-key", demoBrands: false });
  try {
    const headers = { "X-Organizer-Key": "o-key", "Content-Type": "application/json" };
    assert.equal((await fetch(`${srv.httpUrl}/api/organizer/showpieces`)).status, 401);
    const made = await fetch(`${srv.httpUrl}/api/organizer/showpieces`, { method: "POST", headers, body: JSON.stringify(aurora) });
    assert.equal(made.status, 201);
    const { id } = await made.json();
    const bad = await fetch(`${srv.httpUrl}/api/organizer/showpieces/${id}`, { method: "PUT", headers, body: JSON.stringify({ ...aurora, beats: 5 }) });
    assert.equal(bad.status, 400);
    const list = await (await fetch(`${srv.httpUrl}/api/organizer/showpieces`, { headers })).json();
    assert.equal(list.showpieces.length, 4);
    assert.equal(list.next.ids.length, 2);
    assert.equal((await fetch(`${srv.httpUrl}/api/organizer/showpieces/${id}`, { method: "DELETE", headers })).status, 200);
  } finally {
    await srv.close();
  }
});
