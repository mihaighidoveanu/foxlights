import { test } from "node:test";
import assert from "node:assert/strict";
import { createVenue, BUILT_IN_VENUES, cellAt, cellCorner, gridFor, placeFromOutline, DEFAULT_CELL_M } from "../src/venue.mjs";

const M = 111_320;
const north = (m) => m / M;
const east = (m) => m / (M * Math.cos((44.4 * Math.PI) / 180));
const at = (e, n) => ({ lat: 44.4 + north(n), lng: 26.1 + east(e) });
// a 60 m wide, 90 m deep field, stage to the north: 30 m squares make 3 rows x 2 columns
const field = (over = {}) => ({
  name: "Test field",
  locate: true,
  outline: [at(-30, 45), at(30, 45), at(30, -45), at(-30, -45)],
  stage: at(0, 60),
  ...over,
});

test("the library starts with the built-in demo venues, Hackstage hall active", () => {
  const v = createVenue();
  const list = v.venues();
  assert.ok(list.length >= 3);
  assert.deepEqual(list.map((x) => x.id), BUILT_IN_VENUES.map((x) => x.id));
  assert.ok(list.every((x) => x.builtIn));
  assert.equal(v.activeId(), "hackstage");
  assert.equal(list[0].locate, false, "indoors: phones pick their area");
  assert.ok(list.slice(1).every((x) => x.locate && x.outline && x.stage), "outdoor demos are drawn on the map");
});

test("the public venue has the grid as a table of zone ids", () => {
  const v = createVenue();
  const pub = v.publicVenue();
  assert.equal(pub.id, "hackstage");
  assert.equal(pub.rows, 3);
  assert.deepEqual(pub.cells[0], ["FL", "FC", "FR"]);
  assert.deepEqual(pub.cells[2], ["BL", "BC", "BR"]);
});

test("the grid frame faces the stage and wraps the outline", () => {
  const p = placeFromOutline(field().outline, field().stage);
  assert.ok(Math.abs(p.bearingDeg) < 0.5 || Math.abs(p.bearingDeg - 360) < 0.5, "stage to the north");
  assert.ok(Math.abs(p.widthM - 60) < 0.5 && Math.abs(p.depthM - 90) < 0.5);
  const east = placeFromOutline(field().outline, at(70, 0));
  assert.ok(Math.abs(east.bearingDeg - 90) < 0.5, "stage to the east");
  assert.ok(Math.abs(east.widthM - 90) < 0.5 && Math.abs(east.depthM - 60) < 0.5);
});

test("a drawn venue gets a fine grid; fans see it as 3 x 3 zones", () => {
  const v = createVenue();
  const saved = v.saveVenue(field());
  assert.equal(saved.builtIn, false);
  assert.deepEqual([saved.rows, saved.cols, saved.cellM], [3, 2, 30]);
  v.activate(saved.id);
  // 2 columns: the left one is the left zone, the right one the right zone
  assert.deepEqual(v.areas().map((a) => a.id), ["FL", "FR", "ML", "MR", "BL", "BR"]);
  assert.equal(v.area("FL").name, "Front left");
  assert.equal(v.area("FL").delayMs, 44, "15 m from the front: sound takes ~44 ms");
  assert.equal(v.area("BR").delayMs, 219, "75 m from the front");
  assert.deepEqual(v.publicVenue().cells, [["FL", "FR"], ["ML", "MR"], ["BL", "BR"]]);
  assert.equal(v.resolve({ zone: { r: "F", c: "L" } }), "FL");
});

test("a big grid maps onto the 3 x 3 zones by thirds", () => {
  const v = createVenue();
  const big = v.saveVenue(field({ outline: [at(-90, 150), at(90, 150), at(90, -150), at(-90, -150)], stage: at(0, 200) }));
  assert.deepEqual([big.rows, big.cols], [10, 6]);
  v.activate(big.id);
  const cells = v.publicVenue().cells;
  assert.deepEqual(cells[0], ["FL", "FL", "FC", "FC", "FR", "FR"]);
  assert.deepEqual(cells.map((row) => row[0]), ["FL", "FL", "FL", "ML", "ML", "ML", "ML", "BL", "BL", "BL"]);
  assert.equal(v.areas().length, 9);
});

test("squares outside the outline belong to no zone", () => {
  const v = createVenue();
  // a triangle: wide at the back, a point at the front
  const tri = v.saveVenue(field({ outline: [at(0, 45), at(45, -45), at(-45, -45)], cellM: 15 }));
  v.activate(tri.id);
  const cells = v.publicVenue().cells;
  assert.equal(cells[0][0], null, "front corner is outside");
  assert.equal(cells.at(-1)[0] !== null || cells.at(-1)[1] !== null, true, "back corners are inside");
});

test("with location, the grid has one square per distance location can tell apart", () => {
  assert.equal(DEFAULT_CELL_M, 30);
  assert.deepEqual(gridFor({ widthM: 68, depthM: 100 }), { rows: 3, cols: 2 });
  assert.deepEqual(gridFor({ widthM: 180, depthM: 150 }, 15), { rows: 10, cols: 12 });
  assert.deepEqual(gridFor({ widthM: 3000, depthM: 10 }), { rows: 1, cols: 20 }, "at least 1, at most 20");
  const v = createVenue();
  const fine = v.saveVenue(field({ cellM: 15 }));
  assert.deepEqual([fine.rows, fine.cols], [6, 4]);
  v.activate(fine.id);
  const pub = v.publicVenue();
  assert.equal(pub.cellM, 15);
  assert.ok(Math.abs(pub.cellWidthM - 15) < 0.2 && Math.abs(pub.cellDepthM - 15) < 0.2);
  assert.ok(pub.outline.length === 4 && pub.stage);
});

test("built-in venues are read-only; saving one with changes makes a copy", () => {
  const v = createVenue();
  const hall = v.venues()[0];
  const copy = v.saveVenue({ ...hall, name: "My hall" }, hall.id);
  assert.notEqual(copy.id, hall.id);
  assert.equal(copy.name, "My hall");
  assert.equal(v.venues()[0].name, hall.name, "the built-in is unchanged");
  assert.throws(() => v.deleteVenue(hall.id), /built-in/i);
});

test("a custom venue can be edited and deleted, but not while it is in use", () => {
  const v = createVenue();
  const s = v.saveVenue(field());
  const edited = v.saveVenue(field({ name: "Renamed" }), s.id);
  assert.equal(edited.id, s.id);
  assert.equal(v.venues().find((x) => x.id === s.id).name, "Renamed");
  v.activate(s.id);
  assert.throws(() => v.deleteVenue(s.id), /in use/);
  v.activate("hackstage");
  v.deleteVenue(s.id);
  assert.equal(v.venues().find((x) => x.id === s.id), undefined);
});

test("bad venues are refused whole", () => {
  const v = createVenue();
  const n = v.venues().length;
  assert.throws(() => v.saveVenue(field({ name: "" })), /name/);
  assert.throws(() => v.saveVenue(field({ outline: [at(0, 0), at(1, 1)] })), /outline/);
  assert.throws(() => v.saveVenue(field({ stage: null })), /stage/);
  assert.throws(() => v.saveVenue(field({ outline: null })), /Draw the crowd area/);
  assert.throws(() => v.saveVenue(field({ cellM: 1 })), /cellM/);
  assert.throws(() => v.saveVenue(field({ cellM: 9 })), /cellM/); // closer than phone location can ever tell people apart
  assert.throws(() => v.saveVenue(field({ stage: { lat: 95, lng: 0 } })), /stage/i);
  assert.equal(v.venues().length, n);
  assert.throws(() => v.activate("nope"), /Unknown venue/);
});

test("a location falls into the grid square under it, row 0 by the stage", () => {
  const place = { lat: 44.4, lng: 26.1, widthM: 100, depthM: 60, bearingDeg: 0 };
  const grid = { rows: 3, cols: 2 };
  assert.deepEqual(cellAt(place, grid, place.lat + north(25), place.lng - east(30)), [0, 0]);
  assert.deepEqual(cellAt(place, grid, place.lat - north(25), place.lng + east(30)), [2, 1]);
  assert.equal(cellAt(place, grid, place.lat + north(40), place.lng), null, "beyond the stage edge");
  const facingEast = { ...place, bearingDeg: 90 };
  assert.deepEqual(cellAt(facingEast, grid, place.lat + north(30), place.lng + east(25)), [0, 0]);
  assert.deepEqual(cellAt(facingEast, grid, place.lat - north(30), place.lng - east(25)), [2, 1]);
});

test("grid corners map back onto the same squares", () => {
  const place = { lat: 46.77, lng: 23.58, widthM: 160, depthM: 120, bearingDeg: 37 };
  const grid = { rows: 4, cols: 5 };
  for (let r = 0; r < 4; r += 1) for (let c = 0; c < 5; c += 1) {
    const a = cellCorner(place, grid, r + 0.5, c + 0.5);
    assert.deepEqual(cellAt(place, grid, a.lat, a.lng), [r, c]);
  }
});

test("the open-air festival field demo is 330 m wide and 270 m deep: 9 rows of 11 squares, all nine zones", () => {
  const v = createVenue();
  v.activate("festival-field");
  const venue = v.publicVenue();
  assert.equal(venue.id, "festival-field");
  assert.equal(venue.rows, 9);
  assert.equal(venue.cols, 11);
  assert.ok(venue.cells.flat().every((id) => id !== null), "a plain rectangle: every square is in");
  assert.equal(v.areas().length, 9);
});
