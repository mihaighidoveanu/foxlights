import { test } from "node:test";
import assert from "node:assert/strict";
import { createVenue, BUILT_IN_VENUES, cellAt, cellCorner, gridFor, DEFAULT_CELL_M } from "../src/venue.mjs";

const square = (over = {}) => ({
  name: "Test field",
  locate: true,
  place: { lat: 44.4, lng: 26.1, widthM: 60, depthM: 90, bearingDeg: 0 }, // 30 m squares: 3 rows x 2 columns
  rows: 3,
  cols: 2,
  areas: [
    { id: "front", name: "Front", landmark: "By the barrier", cells: [[0, 0], [0, 1]] },
    { id: "back", name: "Back", cells: [[2, 0], [2, 1]] },
  ],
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
  assert.ok(list.slice(1).some((x) => x.locate && x.place), "an outdoor demo venue uses location");
});

test("every built-in venue is valid: cells in range and in at most one area", () => {
  for (const venue of BUILT_IN_VENUES) {
    const seen = new Set();
    for (const a of venue.areas) for (const [r, c] of a.cells) {
      assert.ok(r >= 0 && r < venue.rows && c >= 0 && c < venue.cols, `${venue.id} ${a.id}`);
      assert.ok(!seen.has(`${r},${c}`), `${venue.id}: cell ${r},${c} twice`);
      seen.add(`${r},${c}`);
    }
  }
});

test("the public venue has the grid as a table of area ids", () => {
  const v = createVenue();
  const pub = v.publicVenue();
  assert.equal(pub.id, "hackstage");
  assert.equal(pub.rows, 3);
  assert.deepEqual(pub.cells[0], ["FL", "FC", "FR"]);
  assert.deepEqual(pub.cells[2], ["BL", "BC", "BR"]);
});

test("the organizer saves a new venue; areas come from its grid squares", () => {
  const v = createVenue();
  const saved = v.saveVenue(square());
  assert.equal(saved.builtIn, false);
  assert.match(saved.id, /^[\w-]+$/);
  v.activate(saved.id);
  assert.equal(v.activeId(), saved.id);
  assert.deepEqual(v.areas().map((a) => a.id), ["front", "back"]);
  const front = v.area("front");
  assert.equal(front.name, "Front");
  assert.equal(front.landmark, "By the barrier");
  assert.deepEqual(front.map, { x: 0.5, y: 1 / 6 });
  assert.equal(front.delayMs, 44, "15 m from the stage: sound takes ~44 ms");
  assert.equal(v.area("back").delayMs, 219, "75 m from the stage");
  assert.equal(v.resolve({ zone: { r: "F", c: "L" } }), null, "the 3 x 3 zone only applies to Hackstage hall");
  assert.deepEqual(v.publicVenue().cells, [["front", "front"], [null, null], ["back", "back"]]);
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
  const s = v.saveVenue(square());
  const edited = v.saveVenue(square({ name: "Renamed" }), s.id);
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
  assert.throws(() => v.saveVenue(square({ name: "" })), /name/);
  assert.throws(() => v.saveVenue(square({ locate: false, rows: 0 })), /rows/);
  assert.throws(() => v.saveVenue(square({ locate: false, cols: 30 })), /cols/);
  assert.throws(() => v.saveVenue(square({ cellM: 1 })), /cellM/);
  assert.throws(() => v.saveVenue(square({ areas: [] })), /at least one area/);
  assert.throws(() => v.saveVenue(square({ areas: [{ id: "a", name: "A", cells: [[5, 0]] }] })), /outside/);
  assert.throws(() => v.saveVenue(square({ areas: [{ id: "a", name: "A", cells: [[0, 0]] }, { id: "b", name: "B", cells: [[0, 0]] }] })), /two areas/);
  assert.throws(() => v.saveVenue(square({ areas: [{ id: "a", name: "A", cells: [] }] })), /square/);
  assert.throws(() => v.saveVenue(square({ locate: true, place: null })), /place/);
  assert.throws(() => v.saveVenue(square({ place: { lat: 95, lng: 0, widthM: 10, depthM: 10, bearingDeg: 0 } })), /place/);
  assert.equal(v.venues().length, n);
  assert.throws(() => v.activate("nope"), /Unknown venue/);
});

test("a location falls into the grid square under it, row 0 by the stage", () => {
  const place = { lat: 44.4, lng: 26.1, widthM: 100, depthM: 60, bearingDeg: 0 }; // facing north: stage at the north edge
  const grid = { rows: 3, cols: 2 };
  const north = (m) => m / 111_320;
  const east = (m) => m / (111_320 * Math.cos((44.4 * Math.PI) / 180));
  assert.deepEqual(cellAt(place, grid, place.lat + north(25), place.lng - east(30)), [0, 0]);
  assert.deepEqual(cellAt(place, grid, place.lat - north(25), place.lng + east(30)), [2, 1]);
  assert.equal(cellAt(place, grid, place.lat + north(40), place.lng), null, "beyond the stage edge");
  assert.equal(cellAt(place, grid, place.lat, place.lng + east(60)), null, "off to the side");

  const facingEast = { ...place, bearingDeg: 90 }; // stage at the east edge; the crowd's left is north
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

test("with location, the grid has one square per distance location can tell apart", () => {
  assert.equal(DEFAULT_CELL_M, 30);
  assert.deepEqual(gridFor({ widthM: 68, depthM: 100 }), { rows: 3, cols: 2 });
  assert.deepEqual(gridFor({ widthM: 180, depthM: 150 }, 15), { rows: 10, cols: 12 });
  assert.deepEqual(gridFor({ widthM: 3000, depthM: 10 }), { rows: 1, cols: 20 }, "at least 1, at most 20");
  const v = createVenue();
  const saved = v.saveVenue(square({ rows: 7, cols: 7, place: { lat: 44.4, lng: 26.1, widthM: 120, depthM: 60, bearingDeg: 0 },
    areas: [{ id: "a", name: "All", cells: [[0, 0], [1, 3]] }] }));
  assert.equal(saved.cellM, 30);
  assert.deepEqual([saved.rows, saved.cols], [2, 4], "rows and columns come from the size, not the request");
  const indoor = v.saveVenue(square({ locate: false, place: null, rows: 3, cols: 2 }));
  assert.equal(indoor.cellM, null);
  assert.deepEqual([indoor.rows, indoor.cols], [3, 2], "indoors the organizer picks them");
  v.activate(saved.id);
  const pub = v.publicVenue();
  assert.equal(pub.cellM, 30);
  assert.equal(pub.cellWidthM, 30);
  assert.equal(pub.cellDepthM, 30);
  for (const b of BUILT_IN_VENUES.filter((x) => x.locate)) {
    assert.deepEqual({ rows: b.rows, cols: b.cols }, gridFor(b.place, b.cellM), b.id);
  }
});
