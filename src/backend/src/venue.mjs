/**
 * The venue library: built-in demo venues plus the ones the organizer makes, one of them active.
 *
 * A venue is a grid laid over the real place: `place` pins its centre, size and the direction
 * the crowd faces (towards the stage), and `rows` x `cols` squares split it, row 0 by the stage
 * and column 0 on the crowd's left. The organizer paints squares into named areas. Phones turn
 * their location into a square, and the square into an area; only the area id leaves the phone.
 * Indoor venues have `locate: false`: phones pick their area on the map instead.
 *
 * The active venue's areas are what the room uses ({id, name, landmark, outline, delayMs, map}).
 * The old way, PUT /api/organizer/venue with a list of drawn areas, still works: it makes a
 * "Drawn areas" venue with those areas and makes it active.
 */

export class VenueError extends Error {}

export const DEFAULT_SETTINGS = Object.freeze({
  voteEveryMs: 900_000,       // open a vote every 15 minutes by default
  listenMs: 10_000,           // the beat laptop listens this long before the vote opens
  voteOpenMinMs: 20_000,      // a vote stays open at least this long
  maxBreakdownWaitMs: 60_000, // longest wait from the timer for a breakdown
});

const SPEED_OF_SOUND = 343; // m/s: back areas light a little later, in step with the sound reaching them
const M_PER_DEG = 111_320;
const MAX_GRID = 20;
const HACKSTAGE = "hackstage";
/** How far apart phone location can tell two people, outdoors in a crowd: one grid square per this many metres. */
export const DEFAULT_CELL_M = 30;

/** The grid a placed venue gets: as many squares as location can tell apart across its width and depth. */
export function gridFor(place, cellM = DEFAULT_CELL_M) {
  const fit = (m) => Math.max(1, Math.min(MAX_GRID, Math.round(m / cellM)));
  return { rows: fit(place.depthM), cols: fit(place.widthM) };
}
const DRAWN = "drawn";

/** The grid square [row, col] under a location, or null outside the venue. */
export function cellAt(place, grid, lat, lng) {
  const t = (place.bearingDeg * Math.PI) / 180;
  const east = (lng - place.lng) * M_PER_DEG * Math.cos((place.lat * Math.PI) / 180);
  const north = (lat - place.lat) * M_PER_DEG;
  const toStage = east * Math.sin(t) + north * Math.cos(t);
  const right = east * Math.cos(t) - north * Math.sin(t);
  const row = Math.floor(((place.depthM / 2 - toStage) / place.depthM) * grid.rows);
  const col = Math.floor(((right + place.widthM / 2) / place.widthM) * grid.cols);
  return row >= 0 && row < grid.rows && col >= 0 && col < grid.cols ? [row, col] : null;
}

/** The location of a point on the grid, in squares: (0, 0) is the stage-left corner. */
export function cellCorner(place, grid, row, col) {
  const t = (place.bearingDeg * Math.PI) / 180;
  const toStage = place.depthM / 2 - (row / grid.rows) * place.depthM;
  const right = (col / grid.cols) * place.widthM - place.widthM / 2;
  const east = toStage * Math.sin(t) + right * Math.cos(t);
  const north = toStage * Math.cos(t) - right * Math.sin(t);
  return {
    lat: place.lat + north / M_PER_DEG,
    lng: place.lng + east / (M_PER_DEG * Math.cos((place.lat * Math.PI) / 180)),
  };
}

export const BUILT_IN_VENUES = Object.freeze([
  {
    id: HACKSTAGE,
    name: "Hackstage hall",
    locate: false, // indoors: GPS can't tell rows apart, so fans pick on the map
    place: null,
    rows: 3,
    cols: 3,
    areas: [["F", "Front"], ["M", "Middle"], ["B", "Back"]].flatMap(([r, rowName], ri) =>
      [["L", "left"], ["C", "centre"], ["R", "right"]].map(([c, colName], ci) => ({
        id: `${r}${c}`, name: `${rowName} ${colName}`, landmark: "", cells: [[ri, ci]],
      }))),
  },
  {
    id: "arena-nationala",
    name: "Arena Națională, Bucharest (pitch)",
    locate: true,
    place: { lat: 44.43735, lng: 26.15245, widthM: 68, depthM: 100, bearingDeg: 0 },
    cellM: DEFAULT_CELL_M, // 3 rows x 2 columns
    areas: [
      { id: "front-left", name: "Front left", landmark: "At the barrier, under the left screen", cells: [[0, 0]] },
      { id: "front-right", name: "Front right", landmark: "At the barrier, under the right screen", cells: [[0, 1]] },
      { id: "mid-left", name: "Middle left", landmark: "Left of the sound desk", cells: [[1, 0]] },
      { id: "mid-right", name: "Middle right", landmark: "Right of the sound desk", cells: [[1, 1]] },
      { id: "back-left", name: "Back left", landmark: "By the left bars", cells: [[2, 0]] },
      { id: "back-right", name: "Back right", landmark: "By the right bars and toilets", cells: [[2, 1]] },
    ],
  },
  {
    id: "piata-constitutiei",
    name: "Piața Constituției, Bucharest",
    locate: true,
    place: { lat: 44.4302, lng: 26.0893, widthM: 180, depthM: 150, bearingDeg: 190 },
    cellM: DEFAULT_CELL_M, // 5 rows x 6 columns
    areas: [
      { id: "front", name: "Front of stage", landmark: "At the barrier, facing the Palace", cells: [[0, 1], [0, 2], [0, 3], [0, 4]] },
      { id: "left-wing", name: "Left wing", landmark: "Towards Izvor", cells: [[0, 0], [1, 0], [2, 0]] },
      { id: "right-wing", name: "Right wing", landmark: "Towards Unirii", cells: [[0, 5], [1, 5], [2, 5]] },
      { id: "centre", name: "Centre", landmark: "Around the sound desk", cells: [[1, 1], [1, 2], [1, 3], [1, 4], [2, 1], [2, 2], [2, 3], [2, 4]] },
      { id: "back", name: "Back", landmark: "By the fountain and the food stands", cells: [3, 4].flatMap((r) => [0, 1, 2, 3, 4, 5].map((c) => [r, c])) },
    ],
  },
].map((v) => ({ ...v, ...(v.cellM ? gridFor(v.place, v.cellM) : {}), builtIn: true })));

function checkPlace(p) {
  const ok = p && typeof p === "object"
    && Number.isFinite(p.lat) && Math.abs(p.lat) <= 85 && Number.isFinite(p.lng) && Math.abs(p.lng) <= 180
    && Number.isFinite(p.widthM) && p.widthM >= 5 && p.widthM <= 3_000
    && Number.isFinite(p.depthM) && p.depthM >= 5 && p.depthM <= 3_000
    && Number.isFinite(p.bearingDeg);
  if (!ok) throw new VenueError("The venue's place needs a centre (lat, lng), a width and depth of 5-3000 m, and a direction.");
  return { lat: p.lat, lng: p.lng, widthM: p.widthM, depthM: p.depthM, bearingDeg: ((p.bearingDeg % 360) + 360) % 360 };
}

const COLOR = /^#[0-9a-f]{6}$/i;

/** A checked copy of a grid venue from the organizer, or a VenueError. */
function checkVenue(v) {
  if (!v || typeof v !== "object") throw new VenueError("The venue must be an object.");
  if (typeof v.name !== "string" || !v.name.trim() || v.name.length > 80) throw new VenueError("The venue needs a name (at most 80 characters).");
  const locate = Boolean(v.locate);
  const place = v.place == null ? null : checkPlace(v.place);
  if (locate && !place) throw new VenueError("Put the venue in its place on the map before phones can find their area by location.");
  // with location, the squares are as small as location can tell people apart; without, the organizer picks rows and columns
  let cellM = null;
  if (locate) {
    cellM = v.cellM ?? DEFAULT_CELL_M;
    if (!Number.isFinite(cellM) || cellM < 5 || cellM > 200) throw new VenueError("cellM (how far apart location can tell people) must be 5-200 m.");
    Object.assign(v = { ...v }, gridFor(place, cellM));
  }
  for (const k of ["rows", "cols"]) {
    if (!Number.isInteger(v[k]) || v[k] < 1 || v[k] > MAX_GRID) throw new VenueError(`${k} must be 1-${MAX_GRID}.`);
  }
  if (!Array.isArray(v.areas) || v.areas.length === 0 || v.areas.length > 100) throw new VenueError("Make at least one area (at most 100).");
  const taken = new Map();
  const areas = v.areas.map((a) => {
    if (!a || typeof a !== "object") throw new VenueError("Each area must be an object.");
    if (typeof a.id !== "string" || !/^[\w-]{1,40}$/.test(a.id)) throw new VenueError("Area id must be 1-40 letters, digits, - or _.");
    if (typeof a.name !== "string" || !a.name.trim() || a.name.length > 80) throw new VenueError(`Area ${a.id} needs a name.`);
    if (!Array.isArray(a.cells) || a.cells.length === 0) throw new VenueError(`Area "${a.name}" needs at least one square.`);
    const cells = a.cells.map((cell) => {
      const [r, c] = Array.isArray(cell) ? cell : [];
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= v.rows || c >= v.cols) {
        throw new VenueError(`Area "${a.name}" has a square outside the grid.`);
      }
      const key = `${r},${c}`;
      if (taken.has(key) && taken.get(key) !== a.id) throw new VenueError(`A square can't be in two areas ("${a.name}" and another).`);
      taken.set(key, a.id);
      return [r, c];
    });
    return {
      id: a.id,
      name: a.name.trim(),
      landmark: typeof a.landmark === "string" ? a.landmark.slice(0, 120) : "",
      ...(typeof a.color === "string" && COLOR.test(a.color) ? { color: a.color } : {}),
      cells: [...new Map(cells.map((x) => [x.join(), x])).values()],
    };
  });
  if (new Set(areas.map((a) => a.id)).size !== areas.length) throw new VenueError("Area ids must be unique.");
  return { name: v.name.trim(), locate, place, cellM, rows: v.rows, cols: v.cols, areas };
}

/** An area from the old drawn-areas list (outline in lat/lng, map point, own delay). */
function checkDrawnArea(a) {
  if (!a || typeof a !== "object") throw new VenueError("Each area must be an object.");
  if (typeof a.id !== "string" || !/^[\w-]{1,40}$/.test(a.id)) throw new VenueError("Area id must be 1-40 letters, digits, - or _.");
  if (typeof a.name !== "string" || !a.name.trim() || a.name.length > 80) throw new VenueError(`Area ${a.id} needs a name.`);
  const delayMs = a.delayMs ?? 0;
  if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 2_000) throw new VenueError(`Area ${a.id}: delayMs must be 0-2000.`);
  let outline = null;
  if (a.outline != null) {
    const ok = Array.isArray(a.outline) && a.outline.length >= 3 && a.outline.length <= 200
      && a.outline.every((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180);
    if (!ok) throw new VenueError(`Area ${a.id}: outline must be 3-200 {lat, lng} points.`);
    outline = a.outline.map(({ lat, lng }) => ({ lat, lng }));
  }
  const clamp = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5);
  return {
    id: a.id,
    name: a.name.trim(),
    landmark: typeof a.landmark === "string" ? a.landmark.slice(0, 120) : "",
    outline,
    delayMs,
    map: { x: clamp(a.map?.x), y: clamp(a.map?.y) },
  };
}

/** The room's view of a grid venue's area: map point at the middle of its squares, delay from its distance to the stage. */
function roomArea(venue, a) {
  const n = a.cells.length;
  const y = a.cells.reduce((s, [r]) => s + (r + 0.5) / venue.rows, 0) / n;
  const x = a.cells.reduce((s, [, c]) => s + (c + 0.5) / venue.cols, 0) / n;
  const delayMs = venue.place ? Math.round(((y * venue.place.depthM) / SPEED_OF_SOUND) * 1_000) : 0;
  return { id: a.id, name: a.name, landmark: a.landmark, outline: null, delayMs, map: { x, y } };
}

const clone = (v) => JSON.parse(JSON.stringify(v));

const SETTING_RULES = {
  voteEveryMs: (v) => v === 0 || (v >= 30_000 && v <= 3_600_000),
  listenMs: (v) => v >= 0 && v <= 30_000,
  voteOpenMinMs: (v) => v >= 0 && v <= 300_000,
  maxBreakdownWaitMs: (v) => v >= 10_000 && v <= 600_000,
};

export function createVenue() {
  const library = new Map(BUILT_IN_VENUES.map((v) => [v.id, clone(v)]));
  let activeId = HACKSTAGE;
  let areas = [];
  let settings = { ...DEFAULT_SETTINGS };
  let made = 0;

  const active = () => library.get(activeId);
  const copy = (a) => ({ ...a, map: { ...a.map }, outline: a.outline && a.outline.map((p) => ({ ...p })) });
  function recompute() {
    const v = active();
    areas = v.drawnAreas ? v.drawnAreas.map(copy) : v.areas.map((a) => roomArea(v, a));
  }
  recompute();

  const newId = (name) => {
    const base = name.toLowerCase().normalize("NFD").replace(/[^\w]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "venue";
    let id;
    do { id = `${base}-${++made}`; } while (library.has(id));
    return id;
  };
  const summary = (v) => {
    const { drawnAreas, ...rest } = clone(v);
    return drawnAreas ? { ...rest, areas: drawnAreas.map((a) => ({ ...a, cells: [] })) } : rest;
  };

  return {
    areas: () => areas.map(copy),
    area: (id) => {
      const a = areas.find((x) => x.id === id);
      return a ? copy(a) : null;
    },
    /** Area id from {areaId} or, at Hackstage hall, a 3 x 3 {zone}; null if neither. */
    resolve({ areaId, zone } = {}) {
      if (areaId !== undefined && areaId !== null) {
        if (!areas.some((a) => a.id === areaId)) throw new VenueError(`Unknown area: ${areaId}`);
        return areaId;
      }
      if (activeId === HACKSTAGE && zone && typeof zone === "object") {
        const id = `${String(zone.r ?? "").slice(0, 1).toUpperCase()}${String(zone.c ?? "").slice(0, 1).toUpperCase()}`;
        if (areas.some((a) => a.id === id)) return id;
      }
      return null;
    },
    /** The old drawn-areas list: becomes the active "Drawn areas" venue. */
    setAreas(list) {
      if (!Array.isArray(list) || list.length === 0 || list.length > 100) throw new VenueError("Send at least one area (at most 100).");
      const checked = list.map(checkDrawnArea);
      if (new Set(checked.map((a) => a.id)).size !== checked.length) throw new VenueError("Area ids must be unique.");
      library.set(DRAWN, { id: DRAWN, name: "Drawn areas", builtIn: false, locate: checked.some((a) => a.outline), place: null, rows: 1, cols: 1, areas: [], drawnAreas: checked });
      activeId = DRAWN;
      recompute();
      return this.areas();
    },

    venues: () => [...library.values()].map(summary),
    activeId: () => activeId,
    /** What phones need: the active venue's grid, each square holding its area id (or null). */
    publicVenue() {
      const v = active();
      const cells = Array.from({ length: v.rows }, () => Array(v.cols).fill(null));
      for (const a of v.areas) for (const [r, c] of a.cells) cells[r][c] = a.id;
      const size = v.place ? { cellWidthM: v.place.widthM / v.cols, cellDepthM: v.place.depthM / v.rows } : {};
      return { id: v.id, name: v.name, locate: v.locate, place: v.place && { ...v.place }, cellM: v.cellM ?? null, rows: v.rows, cols: v.cols, ...size, cells };
    },
    /** Save a venue; a built-in or new one becomes a new custom venue. Returns the saved venue. */
    saveVenue(input, id) {
      const checked = checkVenue(input);
      const existing = id ? library.get(id) : undefined;
      if (id && !existing) throw new VenueError(`Unknown venue: ${id}`);
      const keep = existing && !existing.builtIn && !existing.drawnAreas;
      const saved = { id: keep ? id : newId(checked.name), builtIn: false, ...checked };
      library.set(saved.id, saved);
      if (saved.id === activeId) recompute();
      return summary(saved);
    },
    deleteVenue(id) {
      const v = library.get(id);
      if (!v) throw new VenueError(`Unknown venue: ${id}`);
      if (v.builtIn) throw new VenueError("Built-in demo venues can't be deleted.");
      if (id === activeId) throw new VenueError("This venue is in use. Switch to another venue first.");
      library.delete(id);
    },
    activate(id) {
      if (!library.has(id)) throw new VenueError(`Unknown venue: ${id}`);
      activeId = id;
      recompute();
      return this.publicVenue();
    },

    settings: () => ({ ...settings }),
    setSettings(patch) {
      if (!patch || typeof patch !== "object") throw new VenueError("Settings must be an object.");
      const next = { ...settings };
      for (const [k, v] of Object.entries(patch)) {
        if (!(k in SETTING_RULES)) throw new VenueError(`Unknown setting: ${k}`);
        if (!Number.isFinite(v) || !SETTING_RULES[k](v)) throw new VenueError(`${k} is out of range.`);
        next[k] = v;
      }
      settings = next;
      return { ...settings };
    },
  };
}
