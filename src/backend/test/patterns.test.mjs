import { test } from "node:test";
import assert from "node:assert/strict";
import { checkMoves, lightAt, lengthOf, areaCues, PatternError } from "../src/patterns.mjs";
import { createShowpieces } from "../src/showpieces.mjs";
import { createBrands } from "../src/brands.mjs";
import { startServer } from "../server.mjs";
import { WebSocket } from "ws";

// a wave dragged from the stage (top) to the back over 8 beats, the full width of the crowd
const wave = { color: "#2d7ff9", at: 0, size: 0.6, trail: 1, path: [{ t: 0, x: 0.5, y: 0 }, { t: 8, x: 0.5, y: 1 }] };
// a firework: a click on the crowd's left at beat 8
const burst = { color: "#FF6A3D", at: 8, size: 0.2, trail: 2, path: [{ t: 0, x: 0.2, y: 0.5 }] };

test("moves are checked: colour, timing within one phrase, points on the crowd in order", () => {
  const ok = checkMoves([wave, burst]);
  assert.equal(ok[0].color, "#2D7FF9");
  assert.throws(() => checkMoves([]), PatternError);
  assert.throws(() => checkMoves([{ ...wave, color: "blue" }]), PatternError);
  assert.throws(() => checkMoves([{ ...wave, at: 30 }]), /runs past/);
  assert.throws(() => checkMoves([{ ...wave, path: [{ t: 2, x: 0, y: 0 }, { t: 1, x: 0, y: 0 }] }]), PatternError);
  assert.throws(() => checkMoves([{ ...wave, path: [{ t: 0, x: 1.5, y: 0 }] }]), PatternError);
  assert.throws(() => checkMoves(Array(25).fill(wave)), PatternError);
});

test("a wave lights the front first and the back later, fading behind it", () => {
  const moves = checkMoves([wave]);
  assert.equal(lightAt(moves, 1, 0.5, 0.1).k > 0, true, "front is lit early");
  assert.equal(lightAt(moves, 1, 0.5, 0.9).k, 0, "back is dark early");
  assert.equal(lightAt(moves, 7.5, 0.5, 0.9).k > 0, true, "back is lit late");
  assert.equal(lightAt(moves, 7.5, 0.5, 0.1).k, 0, "front has gone dark again");
  const fresh = lightAt(moves, 4, 0.5, 0.5).k, older = lightAt(moves, 4.5, 0.5, 0.5).k;
  assert.ok(fresh >= older, "the trail fades");
});

test("a click is a burst that opens where it was clicked and then fades", () => {
  const moves = checkMoves([burst]);
  assert.equal(lightAt(moves, 7, 0.2, 0.5).k, 0, "nothing before it starts");
  assert.ok(lightAt(moves, 8.5, 0.2, 0.5).k > 0, "lit at its centre");
  assert.equal(lightAt(moves, 8.5, 0.8, 0.5).k, 0, "the other side of the crowd stays dark");
  assert.equal(lightAt(moves, 11, 0.2, 0.5).k, 0, "gone after its trail");
  assert.equal(lengthOf(moves), 10);
});

test("stacked moves play together and sequenced moves one after the other", () => {
  const corner = { ...burst, path: [{ t: 0, x: 0.05, y: 0.95 }] }; // far from where the wave is early on
  const stacked = checkMoves([wave, { ...corner, at: 0 }]);
  assert.equal(lightAt(stacked, 0.5, 0.05, 0.95).color, "#FF6A3D", "the burst plays during the wave");
  const sequenced = checkMoves([wave, corner]);
  assert.equal(lightAt(sequenced, 0.5, 0.05, 0.95).k, 0, "the burst waits for the wave");
  assert.equal(lengthOf(sequenced), 10);
});

test("each area gets its own timed light; the pattern repeats to fill the play time", () => {
  const areas = [{ id: "F", map: { x: 0.5, y: 0.1 } }, { id: "B", map: { x: 0.5, y: 0.9 } }, { id: "far", map: { x: 0.95, y: 0.5 } }];
  const cues = areaCues(checkMoves([wave]), areas, { at: 1000, dur: 2 * 9 * 500, beatMs: 500 });
  const front = cues.filter((c) => c.area === "F"), back = cues.filter((c) => c.area === "B");
  assert.ok(front.length > 0 && back.length > 0);
  assert.ok(front[0].at < back[0].at, "the front lights before the back");
  assert.ok(front.some((c) => c.at >= 1000 + 9 * 500), "it plays a second time");
  assert.ok(cues.every((c) => c.dur > 0 && /^#[0-9A-F]{6}$/.test(c.color)));
  assert.ok(cues.length < 200, "a few cues per phone, not one per frame");
});

test("a brand can send a moving pattern; the AI's options use its colours", () => {
  const s = createShowpieces();
  const brand = createBrands().add({ name: "ColaCoca" });
  const base = { label: "Red wave", icon: "", beats: 1, brightness: 1, energy: 0.8, feel: null };
  const piece = s.submit({ ...base, colors: ["#FF0000"], moves: [wave, burst] }, brand);
  assert.equal(piece.moves.length, 2);
  assert.deepEqual(piece.colors, ["#2D7FF9", "#FF6A3D"], "its colours are the moves' colours");
  assert.throws(() => s.submit({ ...base, colors: ["#FF0000"], moves: [{ ...wave, size: 3 }] }, brand), /size/);
  const simple = s.submit({ ...base, colors: ["#FF0000"] }, brand);
  assert.equal(simple.moves, undefined, "simple patterns stay as they are");
});

test("when a pattern wins, each phone lights when the pattern passes its area", async () => {
  const srv = await startServer({ port: 0, organizerKey: "o-key", stageKey: "s-key", demoBrands: false });
  const org = { "X-Organizer-Key": "o-key", "Content-Type": "application/json" };
  try {
    const made = await fetch(`${srv.httpUrl}/api/organizer/showpieces`, { method: "POST", headers: org, body: JSON.stringify({ label: "Wave", colors: ["#2D7FF9"], beats: 1, brightness: 1, energy: 0.5, moves: [wave] }) });
    assert.equal(made.status, 201);
    const { id } = await made.json();
    const front = await fetch(`${srv.httpUrl}/api/fans`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceId: "phone-front-1", areaId: "FC" }) }).then((r) => r.json());
    assert.ok(front);
    const ws = new WebSocket(srv.wsUrl);
    const got = [];
    await new Promise((resolve) => ws.on("open", resolve));
    ws.on("message", (d) => { const m = JSON.parse(String(d)); if (m.t === "cue") got.push(m); });
    ws.send(JSON.stringify({ t: "hello", deviceId: "phone-back-1", areaId: "BC" }));
    await new Promise((r) => setTimeout(r, 200));
    const at = srv.room.tempo().b0 + 100_000;
    srv.room.playPattern({ id: "win-1", fx: id, at, dur: 8_000, p: { label: "Wave" } }, (await (await fetch(`${srv.httpUrl}/api/organizer/showpieces`, { headers: org })).json()).showpieces.find((p) => p.id === id));
    await new Promise((r) => setTimeout(r, 200));
    const base = got.find((c) => c.id === "win-1");
    assert.ok(base, "the whole crowd goes dark under the pattern");
    assert.equal(base.p.color, "#000000");
    const mine = got.filter((c) => c.areas);
    assert.ok(mine.length > 0, "the back phone gets its own lights");
    assert.ok(mine.every((c) => c.areas.length === 1 && c.areas[0] === "BC"), "only its own area's lights");
    ws.close();
  } finally {
    await srv.close();
  }
});

test("the built-in Fireworks and Ocean are made only of what the pattern creator offers", async () => {
  const { DEFAULT_SHOWPIECES } = await import("../src/showpieces.mjs");
  const { SIZES, TRAILS } = await import("../src/pattern-presets.mjs");
  const { checkMoves: check } = await import("../src/patterns.mjs");
  const sizes = Object.values(SIZES);
  for (const id of ["fireworks", "ocean"]) {
    const piece = DEFAULT_SHOWPIECES.find((s) => s.id === id);
    assert.ok(piece.moves.length > 1, `${id} moves across the crowd`);
    check(piece.moves);
    for (const m of piece.moves) {
      assert.ok(sizes.includes(m.size), `${id}: size ${m.size} is one of the creator's`);
      assert.ok(TRAILS.includes(m.trail), `${id}: trail ${m.trail} is one of the creator's`);
    }
  }
});

test("a trail can last up to 16 beats, long enough for a slow wave", () => {
  const wave = { color: "#FFFFFF", at: 0, size: 0.35, trail: 16, path: [{ t: 0, x: 0.5, y: 0 }, { t: 8, x: 0.5, y: 1 }] };
  assert.equal(checkMoves([wave]).length, 1);
  assert.throws(() => checkMoves([{ ...wave, trail: 17 }]), PatternError);
});

test("no spot flashes more than twice a second, however fast the beat: too-soon flashes are skipped whole", async () => {
  const { limitFlashes } = await import("../src/patterns.mjs");
  // one spot: a flash every 300 ms (200 BPM), each a two-step fade; another spot flashing every 600 ms
  const lights = [];
  for (let k = 0; k < 6; k += 1) {
    lights.push({ area: "A", at: k * 300, dur: 100, color: "#ff0000" }, { area: "A", at: k * 300 + 100, dur: 100, color: "#800000" });
    lights.push({ area: "B", at: k * 600, dur: 200, color: "#00ff00" });
  }
  const kept = limitFlashes(lights, 2);
  const starts = (area) => kept.filter((l) => l.area === area).map((l) => l.at);
  assert.deepEqual(starts("A"), [0, 100, 600, 700, 1200, 1300]); // every other flash, each with its fade step
  assert.deepEqual(starts("B"), [0, 600, 1200, 1800, 2400, 3000]); // already slow enough: untouched
});
