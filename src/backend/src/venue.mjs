/**
 * The venue: the organizer's areas and show settings.
 * Until the organizer draws areas, the venue is the 3 x 3 grid used at Hackstage.
 */

export class VenueError extends Error {}

export const DEFAULT_SETTINGS = Object.freeze({
  voteEveryMs: 0,             // how often a vote opens; 0 = only when the organizer starts one
  listenMs: 10_000,           // the beat laptop listens this long before the vote opens
  voteOpenMinMs: 20_000,      // a vote stays open at least this long
  maxBreakdownWaitMs: 60_000, // longest wait from the timer for a breakdown
});

const ROWS = [["F", "Front", 0.15], ["M", "Middle", 0.5], ["B", "Back", 0.85]];
const COLS = [["L", "left", 0.18], ["C", "centre", 0.5], ["R", "right", 0.82]];

function gridAreas() {
  return ROWS.flatMap(([r, rowName, y]) => COLS.map(([c, colName, x]) => ({
    id: `${r}${c}`, name: `${rowName} ${colName}`, landmark: "", outline: null, delayMs: 0, map: { x, y },
  })));
}

function checkArea(a) {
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

const SETTING_RULES = {
  voteEveryMs: (v) => v === 0 || (v >= 30_000 && v <= 3_600_000),
  listenMs: (v) => v >= 0 && v <= 30_000,
  voteOpenMinMs: (v) => v >= 0 && v <= 300_000,
  maxBreakdownWaitMs: (v) => v >= 10_000 && v <= 600_000,
};

export function createVenue() {
  let areas = gridAreas();
  let isGrid = true;
  let settings = { ...DEFAULT_SETTINGS };
  const copy = (a) => ({ ...a, map: { ...a.map }, outline: a.outline && a.outline.map((p) => ({ ...p })) });

  return {
    areas: () => areas.map(copy),
    area: (id) => {
      const a = areas.find((x) => x.id === id);
      return a ? copy(a) : null;
    },
    /** Area id from {areaId} or, on the grid venue, a 3 x 3 {zone}; null if neither. */
    resolve({ areaId, zone } = {}) {
      if (areaId !== undefined && areaId !== null) {
        if (!areas.some((a) => a.id === areaId)) throw new VenueError(`Unknown area: ${areaId}`);
        return areaId;
      }
      if (isGrid && zone && typeof zone === "object") {
        const id = `${String(zone.r ?? "").slice(0, 1).toUpperCase()}${String(zone.c ?? "").slice(0, 1).toUpperCase()}`;
        if (areas.some((a) => a.id === id)) return id;
      }
      return null;
    },
    setAreas(list) {
      if (!Array.isArray(list) || list.length === 0 || list.length > 100) throw new VenueError("Send at least one area (at most 100).");
      const checked = list.map(checkArea);
      if (new Set(checked.map((a) => a.id)).size !== checked.length) throw new VenueError("Area ids must be unique.");
      areas = checked;
      isGrid = false;
      return this.areas();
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
