import { withStage } from "./stage-param";
// Where a fan stands: the venue's areas, finding the fan's area from the phone's location,
// and the small venue map fans pick from. Only an area id ever leaves the phone.

export interface VenueArea {
  id: string;
  name: string;
  landmark: string;
  outline: { lat: number; lng: number }[] | null;
  map: { x: number; y: number };
  color: string;
}

export interface Place { lat: number; lng: number; widthM: number; depthM: number; bearingDeg: number }

export interface Venue {
  id: string;
  name: string;
  locate: boolean;
  place: Place | null;
  rows: number;
  cols: number;
  cells: (string | null)[][];
  areas: VenueArea[];
}

/** found: clearly in one area. edge: near a border or a rough fix, with a best guess. outside: not at the venue. */
export type LocateResult =
  | { kind: "found"; areaId: string; square: [number, number] | null }
  | { kind: "edge"; guess: string | null }
  | { kind: "outside" }
  | { kind: "error"; message: string };

// the 3 x 3 zones fans see (FL ... BR), coloured as on the organizer's Venues tab
const ZONE_COLORS: Record<string, string> = {
  FL: "#ff7ac6", FC: "#7cf5c4", FR: "#6fd3ff",
  ML: "#b9a7ff", MC: "#ffe66d", MR: "#8ef0ff",
  BL: "#ffb38a", BC: "#a3e635", BR: "#ff8f9c",
};
const ZONE = /^[FMB][LCR]$/;
const COLORS = ["#7cf5c4", "#ff7ac6", "#6fd3ff", "#ffe66d", "#ffb38a", "#b9a7ff", "#a3e635", "#ff8f9c", "#8ef0ff", "#f0abfc"];
const M_PER_DEG = 111_320;
const TOO_ROUGH_M = 120; // a fix rougher than this can't place anyone in an area

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export async function loadVenue(): Promise<Venue> {
  const res = await fetch(withStage("/api/venue"), { cache: "no-store" });
  if (!res.ok) throw new Error(`Could not load the venue map (${res.status}).`);
  return readVenue(await res.json());
}

function readVenue(body: unknown): Venue {
  if (!isRecord(body) || !Array.isArray(body.areas)) throw new Error("The venue map is not valid.");
  const areas: VenueArea[] = body.areas.flatMap((a, i) => {
    if (!isRecord(a) || typeof a.id !== "string" || typeof a.name !== "string" || !isRecord(a.map) || !num(a.map.x) || !num(a.map.y)) return [];
    const outline = Array.isArray(a.outline) && a.outline.length >= 3 && a.outline.every((p) => isRecord(p) && num(p.lat) && num(p.lng))
      ? (a.outline as { lat: number; lng: number }[]) : null;
    return [{ id: a.id, name: a.name, landmark: typeof a.landmark === "string" ? a.landmark : "", outline, map: { x: a.map.x, y: a.map.y }, color: ZONE_COLORS[a.id] ?? COLORS[i % COLORS.length] }];
  });
  const v = isRecord(body.venue) ? body.venue : {};
  const p = isRecord(v.place) ? v.place : null;
  const place = p && num(p.lat) && num(p.lng) && num(p.widthM) && num(p.depthM) && num(p.bearingDeg)
    ? { lat: p.lat, lng: p.lng, widthM: p.widthM, depthM: p.depthM, bearingDeg: p.bearingDeg } : null;
  const rows = num(v.rows) ? v.rows : 1, cols = num(v.cols) ? v.cols : 1;
  const known = new Set(areas.map((a) => a.id));
  const cells = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => {
    const id = Array.isArray(v.cells) && Array.isArray(v.cells[r]) ? v.cells[r][c] : null;
    return typeof id === "string" && known.has(id) ? id : null;
  }));
  return {
    id: typeof v.id === "string" ? v.id : "venue",
    name: typeof v.name === "string" ? v.name : "The venue",
    locate: v.locate === true || (v.locate === undefined && areas.some((a) => a.outline)),
    place, rows, cols, cells, areas,
  };
}

/** The fine-grid square under a location, or null off the grid (or a venue without a map). */
function squareAt(venue: Venue, lat: number, lng: number): [number, number] | null {
  const p = venue.place;
  if (!p) return null;
  const t = (p.bearingDeg * Math.PI) / 180;
  const east = (lng - p.lng) * M_PER_DEG * Math.cos((p.lat * Math.PI) / 180);
  const north = (lat - p.lat) * M_PER_DEG;
  const toStage = east * Math.sin(t) + north * Math.cos(t);
  const right = east * Math.cos(t) - north * Math.sin(t);
  const r = Math.floor(((p.depthM / 2 - toStage) / p.depthM) * venue.rows);
  const c = Math.floor(((right + p.widthM / 2) / p.widthM) * venue.cols);
  return r >= 0 && r < venue.rows && c >= 0 && c < venue.cols ? [r, c] : null;
}

/** The area under a location, or undefined outside the venue (null: inside, on a square with no area). */
function areaAt(venue: Venue, lat: number, lng: number): string | null | undefined {
  if (venue.place) {
    const p = venue.place;
    const t = (p.bearingDeg * Math.PI) / 180;
    const east = (lng - p.lng) * M_PER_DEG * Math.cos((p.lat * Math.PI) / 180);
    const north = (lat - p.lat) * M_PER_DEG;
    const toStage = east * Math.sin(t) + north * Math.cos(t);
    const right = east * Math.cos(t) - north * Math.sin(t);
    const r = Math.floor(((p.depthM / 2 - toStage) / p.depthM) * venue.rows);
    const c = Math.floor(((right + p.widthM / 2) / p.widthM) * venue.cols);
    return r >= 0 && r < venue.rows && c >= 0 && c < venue.cols ? venue.cells[r][c] : undefined;
  }
  const hit = venue.areas.find((a) => a.outline && inside(lat, lng, a.outline));
  return hit ? hit.id : undefined;
}

function inside(lat: number, lng: number, outline: { lat: number; lng: number }[]) {
  let hit = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i, i += 1) {
    const a = outline[i], b = outline[j];
    if ((a.lat > lat) !== (b.lat > lat) && lng < ((b.lng - a.lng) * (lat - a.lat)) / (b.lat - a.lat) + a.lng) hit = !hit;
  }
  return hit;
}

/**
 * Which area a position is in. Standing in an area places the fan there (a wrong guess costs one tap on Change);
 * the map opens only for a very rough fix, a square with no area, or just outside the venue (with the nearest area as a guess).
 */
export function placeFan(venue: Venue, lat: number, lng: number, accuracyM: number): LocateResult {
  if (accuracyM > TOO_ROUGH_M) return { kind: "edge", guess: null };
  const centre = areaAt(venue, lat, lng);
  if (centre) {
    const square = squareAt(venue, lat, lng);
    return { kind: "found", areaId: centre, square: square && venue.cells[square[0]][square[1]] === centre ? square : null };
  }
  // look around the fix, as far as the phone says it might be off
  const seen = new Map<string, number>();
  let inVenue = centre !== undefined;
  const radius = Math.max(0, accuracyM);
  for (let k = 0; k < 8; k += 1) {
    const a = (k * Math.PI) / 4;
    const dLat = (Math.cos(a) * radius) / M_PER_DEG;
    const dLng = (Math.sin(a) * radius) / (M_PER_DEG * Math.cos((lat * Math.PI) / 180));
    const id = areaAt(venue, lat + dLat, lng + dLng);
    if (id !== undefined) inVenue = true;
    if (id) seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  if (!inVenue || seen.size === 0) return inVenue ? { kind: "edge", guess: null } : { kind: "outside" };
  const best = [...seen.entries()].sort((a, b) => b[1] - a[1])[0][0];
  return { kind: "edge", guess: best };
}

/** Ask the phone where it is (one permission prompt) and place the fan. */
export function locateFan(venue: Venue): Promise<LocateResult> {
  if (!navigator.geolocation) return Promise.resolve({ kind: "error", message: "This browser can't share its location." });
  if (!window.isSecureContext) return Promise.resolve({ kind: "error", message: "Location only works on the secure (https) link." });
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(placeFan(venue, pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy)),
      (err) => resolve({ kind: "error", message: err.code === err.PERMISSION_DENIED ? "Location is turned off for this page." : "Your phone couldn't find its location." }),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 15_000 },
    );
  });
}

/**
 * The map fans tap: always the 3 x 3 zones, stage on top, whatever the venue's real grid is.
 * Zones the venue doesn't have are left blank. (Older hand-drawn areas are just listed.)
 */
export function venueMapHtml(venue: Venue, selected: string | null, opts: { compact?: boolean } = {}) {
  const byId = new Map(venue.areas.map((a) => [a.id, a]));
  if (venue.areas.length && venue.areas.every((a) => ZONE.test(a.id))) {
    const cells = ["F", "M", "B"].flatMap((r) => ["L", "C", "R"].map((c) => {
      const a = byId.get(r + c);
      return a
        ? `<button type="button" class="vmap-zone${a.id === selected ? " on" : ""}${selected && a.id !== selected ? " dim" : ""}" data-area="${esc(a.id)}" style="--c:${a.color}" aria-pressed="${a.id === selected}">${esc(a.name)}</button>`
        : `<span class="vmap-zone empty" aria-hidden="true"></span>`;
    })).join("");
    return `<div class="vmap${opts.compact ? " compact" : ""}"><div class="vmap-stage"><span>STAGE</span></div><div class="vmap-zones">${cells}</div></div>`;
  }
  const list = venue.areas.map((a) => `
    <button type="button" class="vmap-area${a.id === selected ? " on" : ""}" data-area="${esc(a.id)}" aria-pressed="${a.id === selected}">
      <i style="background:${a.color}"></i><span><b>${esc(a.name)}</b>${a.landmark && !opts.compact ? `<small>${esc(a.landmark)}</small>` : ""}</span>
    </button>`).join("");
  return `<div class="vmap${opts.compact ? " compact" : ""}"><div class="vmap-list">${list}</div></div>`;
}

export function bindVenueMap(root: ParentNode, onPick: (areaId: string) => void) {
  root.querySelectorAll<HTMLElement>(".vmap [data-area]").forEach((el) => {
    el.addEventListener("click", () => onPick(el.dataset.area!));
  });
}

export const areaName = (venue: Venue | null, id: string | null) => (id && venue?.areas.find((a) => a.id === id)) || null;
