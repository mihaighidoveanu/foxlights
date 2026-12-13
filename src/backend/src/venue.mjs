/**
 * The venue library: built-in demo venues plus the ones the organizer makes, one of them active.
 *
 * The organizer draws the crowd area's outline on the map and marks the stage. The server lays a fine
 * grid over it, turned to face the stage: one square per `cellM` metres (how far apart phone location can
 * tell two people), row 0 by the stage, column 0 on the crowd's left. Brand patterns use that grid as is.
 * Fans only ever see 3 x 3 zones (Front left ... Back right, ids FL ... BR); every square belongs to the
 * zone its middle falls in, whatever the grid's size. Phones turn their location into a square and the
 * square into a zone; only the zone id leaves the phone. Indoor venues have no outline: just the 3 x 3
 * zones, and fans pick theirs.
 *
 * The active venue's zones are the room's areas ({id, name, landmark, outline, delayMs, map}).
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
/**
 * The smallest square allowed. A phone's best location fix, under open sky, is within about 5 m
 * (gps.gov), so two people's fixes only stop overlapping about 10 m apart. Closer than that, location
 * can't tell them apart. In a crowd between buildings fixes are worse, hence the 30 m default.
 */
export const MIN_CELL_M = 10;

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

const ZONE_ROWS = [["F", "Front"], ["M", "Middle"], ["B", "Back"]];
const ZONE_COLS = [["L", "left"], ["C", "centre"], ["R", "right"]];
const toRad = (d) => (d * Math.PI) / 180;

/** Local metres (east, north) around an origin, and back. */
const metres = (o, p) => ({ e: (p.lng - o.lng) * M_PER_DEG * Math.cos(toRad(o.lat)), n: (p.lat - o.lat) * M_PER_DEG });
const latLng = (o, e, n) => ({ lat: o.lat + n / M_PER_DEG, lng: o.lng + e / (M_PER_DEG * Math.cos(toRad(o.lat))) });

function insidePolygon(p, poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const a = poly[i], b = poly[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat) && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) hit = !hit;
  }
  return hit;
}

/**
 * The grid frame for a drawn crowd outline: the crowd faces from the outline's middle towards the stage,
 * and the grid is the smallest rectangle, turned that way, around the outline.
 */
export function placeFromOutline(outline, stage) {
  const o = { lat: outline.reduce((s, p) => s + p.lat, 0) / outline.length, lng: outline.reduce((s, p) => s + p.lng, 0) / outline.length };
  const st = metres(o, stage);
  const bearing = ((Math.atan2(st.e, st.n) * 180) / Math.PI + 360) % 360;
  const t = toRad(bearing);
  const pts = outline.map((p) => { const m = metres(o, p); return { u: m.e * Math.sin(t) + m.n * Math.cos(t), v: m.e * Math.cos(t) - m.n * Math.sin(t) }; });
  const uMin = Math.min(...pts.map((p) => p.u)), uMax = Math.max(...pts.map((p) => p.u));
  const vMin = Math.min(...pts.map((p) => p.v)), vMax = Math.max(...pts.map((p) => p.v));
  const uc = (uMin + uMax) / 2, vc = (vMin + vMax) / 2;
  const centre = latLng(o, uc * Math.sin(t) + vc * Math.cos(t), uc * Math.cos(t) - vc * Math.sin(t));
  return { lat: centre.lat, lng: centre.lng, widthM: Math.max(5, vMax - vMin), depthM: Math.max(5, uMax - uMin), bearingDeg: bearing };
}

/** The fine grid's squares inside the outline (all of them without one), grouped into the 3 x 3 zones fans see. */
function zonesFor(rows, cols, inside) {
  const zones = new Map();
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) {
    if (!inside(r, c)) continue;
    const zr = Math.min(2, Math.floor(((r + 0.5) / rows) * 3)), zc = Math.min(2, Math.floor(((c + 0.5) / cols) * 3));
    const id = `${ZONE_ROWS[zr][0]}${ZONE_COLS[zc][0]}`;
    if (!zones.has(id)) zones.set(id, { id, name: `${ZONE_ROWS[zr][1]} ${ZONE_COLS[zc][1]}`, landmark: "", zone: [zr, zc], cells: [] });
    zones.get(id).cells.push([r, c]);
  }
  return [...zones.values()].sort((a, b) => a.zone[0] - b.zone[0] || a.zone[1] - b.zone[1]).map(({ zone, ...a }) => a);
}

const checkPoint = (p, what) => {
  if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lng) || Math.abs(p.lat) > 85 || Math.abs(p.lng) > 180) throw new VenueError(`${what} must be a {lat, lng} point.`);
  return { lat: p.lat, lng: p.lng };
};

/**
 * A venue from what the organizer gives: a name, the crowd area's outline drawn on the map, the stage's spot,
 * and how far apart location tells people (cellM). The fine grid and the fans' 3 x 3 zones follow.
 * Without an outline (indoors), the venue is just the 3 x 3 zones and fans pick theirs.
 */
function buildVenue(v) {
  if (!v || typeof v !== "object") throw new VenueError("The venue must be an object.");
  if (typeof v.name !== "string" || !v.name.trim() || v.name.length > 80) throw new VenueError("The venue needs a name (at most 80 characters).");
  const locate = Boolean(v.locate);
  if (v.outline == null) {
    if (locate) throw new VenueError("Draw the crowd area on the map before phones can find their spot by location.");
    return { name: v.name.trim(), locate, outline: null, stage: null, cellM: null, place: null, rows: 3, cols: 3, areas: zonesFor(3, 3, () => true) };
  }
  if (!Array.isArray(v.outline) || v.outline.length < 3 || v.outline.length > 100) throw new VenueError("The crowd area's outline needs 3-100 points.");
  const outline = v.outline.map((p) => checkPoint(p, "Each outline point"));
  if (v.stage == null) throw new VenueError("Mark where the stage is, so the grid knows which way is the front.");
  const stage = checkPoint(v.stage, "The stage");
  const cellM = v.cellM ?? DEFAULT_CELL_M;
  if (!Number.isFinite(cellM) || cellM < MIN_CELL_M || cellM > 200) throw new VenueError(`cellM (how far apart location can tell people) must be ${MIN_CELL_M}-200 m.`);
  const place = placeFromOutline(outline, stage);
  if (place.widthM > 3_000 || place.depthM > 3_000) throw new VenueError("The crowd area is too big (at most 3 km across).");
  const { rows, cols } = gridFor(place, cellM);
  const inside = (r, c) => insidePolygon(cellCorner(place, { rows, cols }, r + 0.5, c + 0.5), outline);
  let areas = zonesFor(rows, cols, inside);
  if (!areas.length) { // an outline smaller than one square: the square under its middle
    const [r, c] = cellAt(place, { rows, cols }, place.lat, place.lng) ?? [0, 0];
    areas = zonesFor(rows, cols, (rr, cc) => rr === r && cc === c);
  }
  return { name: v.name.trim(), locate, outline, stage, cellM, place: { ...place, bearingDeg: Math.round(place.bearingDeg * 10) / 10 }, rows, cols, areas };
}

/** A demo outline from a shape in metres around a centre: [right, towards the stage] pairs, stage straight ahead. */
function demoShape(centre, bearingDeg, shape, stageAheadM) {
  const t = toRad(bearingDeg);
  const at = (v, u) => latLng(centre, u * Math.sin(t) + v * Math.cos(t), u * Math.cos(t) - v * Math.sin(t));
  return { outline: shape.map(([v, u]) => at(v, u)), stage: at(0, stageAheadM) };
}

export const BUILT_IN_VENUES = Object.freeze([
  { id: HACKSTAGE, name: "Hackstage hall", locate: false }, // indoors: GPS can't tell rows apart, so fans pick on the map
  { id: "arena-nationala", name: "Arena Națională, Bucharest (pitch)", locate: true,
    ...demoShape({ lat: 44.43735, lng: 26.15245 }, 0, [[-34, 50], [34, 50], [34, -50], [-34, -50]], 60) },
  { id: "piata-constitutiei", name: "Piața Constituției, Bucharest", locate: true,
    ...demoShape({ lat: 44.4302, lng: 26.0893 }, 190, [[-60, 75], [60, 75], [100, 10], [90, -75], [-90, -75], [-100, 10]], 90) },
  // a plain field, the size the brand page shows: 330 m wide, 270 m deep, stage on the north side
  { id: "festival-field", name: "Open-air festival field", locate: true,
    ...demoShape({ lat: 44.4705, lng: 26.0605 }, 0, [[-165, 135], [165, 135], [165, -135], [-165, -135]], 155) },
].map(({ id, ...v }) => ({ id, builtIn: true, ...buildVenue(v) })));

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
    /** The area id of square [row, col] of the active grid; undefined if it is off the grid or outside the drawn area. */
    squareArea(square) {
      const v = active();
      if (!Array.isArray(square) || square.length !== 2 || !square.every(Number.isInteger)) return undefined;
      const [r, c] = square;
      if (r < 0 || c < 0 || r >= v.rows || c >= v.cols) return undefined;
      return v.areas.find((a) => a.cells.some(([ar, ac]) => ar === r && ac === c))?.id;
    },
    /** Area id from {areaId} or a 3 x 3 {zone}; null if neither. */
    resolve({ areaId, zone } = {}) {
      if (areaId !== undefined && areaId !== null) {
        if (!areas.some((a) => a.id === areaId)) throw new VenueError(`Unknown area: ${areaId}`);
        return areaId;
      }
      if (zone && typeof zone === "object") {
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
      library.set(DRAWN, { id: DRAWN, name: "Drawn areas", builtIn: false, locate: checked.some((a) => a.outline), outline: null, stage: null, cellM: null, place: null, rows: 1, cols: 1, areas: [], drawnAreas: checked });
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
      return { id: v.id, name: v.name, locate: v.locate, outline: v.outline ? v.outline.map((p) => ({ ...p })) : null, stage: v.stage ? { ...v.stage } : null,
        place: v.place && { ...v.place }, cellM: v.cellM ?? null, rows: v.rows, cols: v.cols, ...size, cells };
    },
    /** Save a venue; a built-in or new one becomes a new custom venue. Returns the saved venue. */
    saveVenue(input, id) {
      const checked = buildVenue(input);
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
