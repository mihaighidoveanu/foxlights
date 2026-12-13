import { test } from "node:test";
import assert from "node:assert/strict";
import { createVotes, SHOWPIECES, LOCK_BEFORE_PLAY_MS } from "../src/votes.mjs";
import { DEFAULT_SETTINGS } from "../src/venue.mjs";

// A vote driven by a fake clock: phrase boundaries every 16 s (8 bars at 120 BPM).
function setup(overrides = {}) {
  const clock = { t: 0 };
  const played = [];
  const leans = [];
  const ctx = {
    music: { mood: null, picks: null, nextBreakdownAt: null },
  };
  const votes = createVotes({
    now: () => clock.t,
    settings: () => ({ ...DEFAULT_SETTINGS, voteEveryMs: 60_000, maxBreakdownWaitMs: 60_000, ...overrides }),
    music: () => ctx.music,
    nextPhraseAtOrAfter: (t) => Math.ceil(t / 16_000) * 16_000,
    phraseMs: () => 16_000,
    areaOf: (deviceId) => ({ d1: "FL", d2: "FL", d3: "BR" })[deviceId] ?? null,
    onPlay: (cue) => played.push(cue),
    onLean: (lean) => leans.push(lean),
  });
  const run = (until, step = 250) => { for (; clock.t <= until; clock.t += step) votes.tick(); clock.t -= step; };
  return { clock, votes, played, leans, ctx, run };
}

const body = (o) => ({ voterId: "voter-0001", ...o });

test("no vote before the organizer's timer fires", () => {
  const { votes, run } = setup();
  run(59_000);
  assert.equal(votes.current(), null);
  assert.throws(() => votes.reinitialize(body()), (e) => e.status === 404);
});

test("the timer fires, the laptop listens for 10 s, then the vote opens", () => {
  const { votes, run } = setup();
  run(60_000);
  assert.equal(votes.phase(), "listening");
  assert.equal(votes.current(), null);
  run(69_750);
  assert.equal(votes.current(), null, "still listening");
  run(70_000);
  const p = votes.reinitialize(body());
  assert.equal(p.status, "open");
  assert.equal(p.options.length, 2);
});

test("each vote offers two of the three showpieces, as the AI picked them", () => {
  const { votes, run, ctx } = setup();
  ctx.music.picks = [
    { id: "lighters", color: "#FFC857", speed: 0.3, intensity: 0.6 },
    { id: "ocean", color: "#2D7FF9", speed: 0.4, intensity: 0.5 },
  ];
  votes.startNow();
  run(10_000);
  const p = votes.reinitialize(body());
  assert.deepEqual(p.options.map((o) => o.id), ["lighters", "ocean"]);
  assert.equal(p.options[1].color, "#2D7FF9");
  for (const o of p.options) {
    assert.equal(typeof o.label, "string");
    assert.ok(Array.isArray(o.strobeOrder), "kept for the current frontend");
  }
});

test("without AI picks, the mood decides: calm songs get Lighters and Ocean, loud ones Fireworks and Ocean", () => {
  const calm = setup();
  calm.ctx.music.mood = { energy: 0.2, brightness: 0.3 };
  calm.votes.startNow();
  calm.run(10_000);
  assert.deepEqual(calm.votes.current().options.map((o) => o.id), ["lighters", "ocean"]);

  const loud = setup();
  loud.ctx.music.mood = { energy: 0.9, brightness: 0.8 };
  loud.votes.startNow();
  loud.run(10_000);
  assert.deepEqual(loud.votes.current().options.map((o) => o.id), ["fireworks", "ocean"]);
  assert.deepEqual(Object.keys(SHOWPIECES).sort(), ["fireworks", "lighters", "ocean"]);
});

test("a timed vote locks 10 s before a predicted breakdown, and the winner plays on it", () => {
  const { votes, run, ctx, played } = setup();
  ctx.music.nextBreakdownAt = 108_000; // the timer fires at 60 s and the vote opens at 70 s
  run(70_000);
  const p = votes.reinitialize(body());
  assert.equal(p.playsAt, 108_000);
  assert.equal(p.locksAt, 108_000 - LOCK_BEFORE_PLAY_MS);
  assert.equal(p.closesAt, p.locksAt);
  votes.vote(body({ pollId: p.pollId, optionIndex: 1 }));
  run(108_000);
  assert.equal(played.length, 1);
  const cue = played[0];
  assert.equal(cue.fx, p.options[1].id);
  assert.equal(cue.at, 108_000);
  assert.equal(cue.dur, 16_000, "one phrase");
  assert.equal(typeof cue.p.color, "string");
  assert.equal(typeof cue.p.speed, "number");
  assert.equal(typeof cue.p.intensity, "number");
});

test("a breakdown too soon to give the vote its minimum time is ignored", () => {
  const { votes, run, ctx } = setup();
  ctx.music.nextBreakdownAt = 85_000; // a timed vote opens at 70 s; needs >= 70 + 20 + 10 s
  run(70_000);
  const p = votes.current();
  assert.notEqual(p.playsAt, 85_000);
});

test("a timed vote with no breakdown predicted plays on the phrase line at the end of the longest wait", () => {
  const { votes, run } = setup({ maxBreakdownWaitMs: 50_000 });
  run(70_000); // the timer fires at 60 s, so the wait ends at 110 s; next phrase line is 112 s
  const p = votes.current();
  assert.equal(p.playsAt, 112_000);
  assert.equal(p.locksAt, 102_000);
});

test("a vote the organizer calls opens at once and its winner plays 25 s after they press", () => {
  const { votes, ctx } = setup();
  ctx.music.nextBreakdownAt = 40_000; // ignored: the organizer asked for it now
  votes.startNow();
  const p = votes.current();
  assert.ok(p, "open straight away, no listening wait");
  assert.equal(p.playsAt, 25_000);
  assert.equal(p.locksAt, 15_000);
});

test("fans can change their vote until it locks; after that votes are final", () => {
  const { votes, run, ctx } = setup();
  ctx.music.nextBreakdownAt = 48_000;
  votes.startNow();
  run(10_000);
  const { pollId } = votes.current();
  votes.vote(body({ pollId, optionIndex: 0 }));
  const changed = votes.vote(body({ pollId, optionIndex: 1 }));
  assert.deepEqual(changed.counts, [0, 1]);
  run(38_600);
  assert.throws(() => votes.vote(body({ pollId, optionIndex: 0 })), (e) => e.status === 409);
  const final = votes.status(body({ pollId }));
  assert.equal(final.status, "closed");
  assert.equal(final.winnerIndex, 1);
});

test("after a vote closes, there is no vote until the next timer", () => {
  const { votes, run, ctx } = setup();
  ctx.music.nextBreakdownAt = 48_000;
  votes.startNow();
  run(40_000);
  assert.throws(() => votes.reinitialize(body()), (e) => e.status === 404);
});

test("each area leans toward the option most of its phones picked", () => {
  const { votes, run, leans } = setup();
  votes.startNow();
  run(10_000);
  const { pollId, options } = votes.current();
  votes.vote({ voterId: "voter-0001", deviceId: "d1", pollId, optionIndex: 0 });
  votes.vote({ voterId: "voter-0002", deviceId: "d2", pollId, optionIndex: 0 });
  votes.vote({ voterId: "voter-0003", deviceId: "d3", pollId, optionIndex: 1 });
  votes.vote({ voterId: "voter-0004", pollId, optionIndex: 1 }); // no device id: counts, no area
  const last = leans.at(-1);
  assert.equal(last.pollId, pollId);
  assert.deepEqual(last.areas, { FL: options[0], BR: options[1] });
  assert.deepEqual(votes.current().counts, [2, 2]);
});

test("the organizer's timer repeats", () => {
  const { votes, run, ctx } = setup({ voteEveryMs: 60_000 });
  ctx.music.nextBreakdownAt = null;
  run(60_000);
  assert.equal(votes.phase(), "listening");
  run(119_750);
  run(120_000);
  assert.ok(["listening", "open"].includes(votes.phase()));
});
