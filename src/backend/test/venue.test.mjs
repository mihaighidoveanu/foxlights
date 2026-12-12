import { test } from "node:test";
import assert from "node:assert/strict";
import { createVenue, DEFAULT_SETTINGS } from "../src/venue.mjs";

test("the default venue is the 3 x 3 grid, ids row then column", () => {
  const v = createVenue();
  const ids = v.areas().map((a) => a.id);
  assert.deepEqual(ids, ["FL", "FC", "FR", "ML", "MC", "MR", "BL", "BC", "BR"]);
  const fl = v.area("FL");
  assert.equal(fl.name, "Front left");
  assert.equal(fl.delayMs, 0);
  assert.ok(fl.map.x < 0.5 && fl.map.y < 0.5);
});

test("an area comes from an area id, or from the 3 x 3 grid zone, or is null", () => {
  const v = createVenue();
  assert.equal(v.resolve({ areaId: "BR" }), "BR");
  assert.equal(v.resolve({ zone: { c: "L", r: "M" } }), "ML");
  assert.equal(v.resolve({}), null);
  assert.throws(() => v.resolve({ areaId: "nope" }), /Unknown area/);
});

test("the organizer can replace the areas with drawn ones", () => {
  const v = createVenue();
  v.setAreas([
    { id: "pit", name: "Front of stage", landmark: "By the barrier", delayMs: 0,
      outline: [{ lat: 44.43, lng: 26.1 }, { lat: 44.431, lng: 26.1 }, { lat: 44.431, lng: 26.101 }],
      map: { x: 0.5, y: 0.1 } },
    { id: "lawn", name: "Back lawn", landmark: "Near the food trucks", delayMs: 180 },
  ]);
  assert.deepEqual(v.areas().map((a) => a.id), ["pit", "lawn"]);
  assert.equal(v.area("lawn").delayMs, 180);
  assert.deepEqual(v.area("lawn").map, { x: 0.5, y: 0.5 }, "default map position");
  assert.equal(v.resolve({ areaId: "pit" }), "pit");
  assert.equal(v.resolve({ zone: { c: "L", r: "F" } }), null, "the grid only applies to the grid venue");
});

test("bad area lists are refused whole", () => {
  const v = createVenue();
  assert.throws(() => v.setAreas([]), /at least one/);
  assert.throws(() => v.setAreas([{ id: "a", name: "A" }, { id: "a", name: "B" }]), /unique/);
  assert.throws(() => v.setAreas([{ id: "a", name: "A", delayMs: 5_000 }]), /delayMs/);
  assert.throws(() => v.setAreas([{ id: "a", name: "A", outline: [{ lat: 1, lng: 2 }] }]), /outline/);
  assert.equal(v.areas().length, 9, "unchanged after a refusal");
});

test("settings hold the vote timer and have safe defaults", () => {
  const v = createVenue();
  assert.deepEqual(v.settings(), DEFAULT_SETTINGS);
  assert.equal(DEFAULT_SETTINGS.voteEveryMs, 900_000);
  assert.equal(DEFAULT_SETTINGS.listenMs, 10_000);
  const s = v.setSettings({ voteEveryMs: 120_000, maxBreakdownWaitMs: 45_000 });
  assert.equal(s.voteEveryMs, 120_000);
  assert.equal(s.maxBreakdownWaitMs, 45_000);
  assert.equal(s.listenMs, 10_000, "untouched fields keep their value");
  assert.equal(v.setSettings({ voteEveryMs: 0 }).voteEveryMs, 0, "0 turns timed votes off");
  assert.throws(() => v.setSettings({ voteEveryMs: 1_000 }), /voteEveryMs/);
  assert.throws(() => v.setSettings({ maxBreakdownWaitMs: 5_000 }), /maxBreakdownWaitMs/);
});
