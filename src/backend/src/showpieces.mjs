/**
 * The showpieces the crowd can vote for: the organizer's list, designed in the
 * organizer view's pattern designer. Each one says what phones do while it
 * plays (colours taking turns, one per pulse; a pulse every 1, 2 or 4 beats; how
 * bright) and what music it suits (calm to intense, and optionally a feeling),
 * so the AI's reading of the music can pick two of the ones switched on.
 *
 * Brands the organizer invited (brands.mjs) add their own: those carry the
 * brand's name, arrive "pending" and switched off, and only the organizer's
 * approval lets the AI offer them. A brand's later change waits for approval again.
 */

import { checkMoves, PatternError } from "./patterns.mjs";
import { presetMoves } from "./pattern-presets.mjs";

export class ShowpieceError extends Error {}

export const FEELINGS = Object.freeze(["joyful", "epic", "dark", "calm", "tender"]);
const COLOR = /^#[\da-f]{6}$/i;
const MAX = 24;
const PER_BRAND = 5;

export const DEFAULT_SHOWPIECES = Object.freeze([
  // Fireworks and Ocean move across the crowd, made only of what the pattern creator offers (pattern-presets.mjs)
  { id: "fireworks", label: "Fireworks", icon: "\u{1F386}", colors: ["#FF6A3D", "#FFD23D"], beats: 1, brightness: 1, energy: 0.9, feel: "epic", on: true, moves: presetMoves("fireworks", ["#FF6A3D", "#FFD23D"]) },
  { id: "ocean", label: "Ocean", icon: "\u{1F30A}", colors: ["#2D7FF9", "#38D6C4"], beats: 2, brightness: 0.6, energy: 0.5, feel: null, on: true, moves: presetMoves("ocean", ["#2D7FF9", "#38D6C4"]) },
  { id: "lighters", label: "Lighters", icon: "\u{1F525}", colors: ["#FFC857"], beats: 4, brightness: 0.5, energy: 0.2, feel: "tender", on: true },
].map((s) => Object.freeze({ ...s, brand: null, brandId: null, status: "approved", colors: Object.freeze(s.colors) })));

/** The 0-1 speed the fan app reads from a vote option: 1 beat -> 0.8, 2 -> 0.4, 4 -> 0.2. */
export const speedOf = (beats) => ({ 1: 0.8, 2: 0.4, 4: 0.2 })[beats];

function check(input, id) {
  if (!input || typeof input !== "object") throw new ShowpieceError("A showpiece must be an object.");
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label || label.length > 24) throw new ShowpieceError("Give the showpiece a name of at most 24 characters.");
  const icon = typeof input.icon === "string" ? input.icon.trim() : "";
  if ([...icon].length > 4) throw new ShowpieceError("The icon is one emoji.");
  if (!Array.isArray(input.colors) || input.colors.length < 1 || input.colors.length > 3 || !input.colors.every((c) => typeof c === "string" && COLOR.test(c))) {
    throw new ShowpieceError("Pick 1 to 3 colours.");
  }
  if (![1, 2, 4].includes(input.beats)) throw new ShowpieceError("A pulse comes every 1, 2 or 4 beats.");
  if (!Number.isFinite(input.brightness) || input.brightness < 0.2 || input.brightness > 1) throw new ShowpieceError("Brightness must be from 0.2 to 1.");
  if (!Number.isFinite(input.energy) || input.energy < 0 || input.energy > 1) throw new ShowpieceError("The music it suits must be from 0 (calm) to 1 (intense).");
  const feel = input.feel ?? null;
  // a moving crowd pattern (patterns.mjs): its colours are its moves' colours
  let moves;
  if (input.moves !== undefined && input.moves !== null) {
    try { moves = checkMoves(input.moves); } catch (e) { if (e instanceof PatternError) throw new ShowpieceError(e.message); throw e; }
    input = { ...input, colors: [...new Set(moves.map((m) => m.color))].slice(0, 3) };
  }
  if (feel !== null && !FEELINGS.includes(feel)) throw new ShowpieceError(`The feeling must be one of: ${FEELINGS.join(", ")}.`);
  return {
    id,
    label,
    icon,
    colors: input.colors.map((c) => c.toUpperCase()),
    beats: input.beats,
    brightness: input.brightness,
    energy: input.energy,
    feel,
    on: input.on !== false,
    brand: null,
    brandId: null,
    status: "approved",
    ...(moves ? { moves } : {}),
  };
}

export function createShowpieces() {
  let count = 0;
  const copy = (s) => ({ ...s, colors: [...s.colors], ...(s.moves ? { moves: s.moves.map((m) => ({ ...m, path: m.path.map((p) => ({ ...p })) })) } : {}) });
  let list = DEFAULT_SHOWPIECES.map(copy);
  const enabled = () => list.filter((s) => s.on && s.status === "approved");

  const atLeastTwo = (after) => {
    if (after.filter((s) => s.on).length < 2) throw new ShowpieceError("Keep at least two showpieces switched on, so the crowd has a choice.");
  };
  const newId = (prefix) => { let id; do id = `${prefix}-${++count}`; while (list.some((x) => x.id === id)); return id; };

  return {
    list: () => list.map(copy),
    get: (id) => { const s = list.find((x) => x.id === id); return s ? copy(s) : null; },
    enabled: () => enabled().map(copy),
    /**
     * The organizer creates (no id) or replaces one; refuses to leave fewer than two
     * switched on. A brand's pattern keeps its credit, and stays off until approved.
     */
    save(input, id) {
      const existing = id ? list.find((x) => x.id === id) : null;
      if (id && !existing) throw new ShowpieceError("No showpiece with that id.");
      if (!existing && list.length >= MAX) throw new ShowpieceError(`At most ${MAX} showpieces.`);
      const next = check(input, existing ? id : newId("custom"));
      if (existing) {
        Object.assign(next, { brand: existing.brand, brandId: existing.brandId, status: existing.status });
        if (existing.status === "pending") next.on = false;
      }
      const after = existing ? list.map((x) => (x.id === id ? next : x)) : [...list, next];
      atLeastTwo(after);
      list = after;
      return copy(next);
    },
    remove(id) {
      if (!list.some((x) => x.id === id)) throw new ShowpieceError("No showpiece with that id.");
      const after = list.filter((x) => x.id !== id);
      atLeastTwo(after);
      list = after;
    },
    /** The organizer lets the crowd see a brand's pattern: approved and switched on. */
    approve(id) {
      const existing = list.find((x) => x.id === id);
      if (!existing) throw new ShowpieceError("No showpiece with that id.");
      const next = { ...existing, colors: [...existing.colors], status: "approved", on: true };
      list = list.map((x) => (x.id === id ? next : x));
      return copy(next);
    },
    /** A brand's own patterns, newest last. */
    ofBrand: (brandId) => list.filter((x) => x.brandId === brandId).map(copy),
    /** A brand designs a new pattern (no id) or changes one of its own; either way it waits for approval. */
    submit(input, brand, id) {
      const existing = id ? list.find((x) => x.id === id) : null;
      if (id && (!existing || existing.brandId !== brand.id)) throw new ShowpieceError("No pattern of yours with that id.");
      if (!existing) {
        if (list.filter((x) => x.brandId === brand.id).length >= PER_BRAND) throw new ShowpieceError(`A brand can have at most ${PER_BRAND} (five) patterns.`);
        if (list.length >= MAX) throw new ShowpieceError("The organizer's list is full; ask them to make room.");
      }
      const next = { ...check(input, existing ? id : newId("brand-piece")), brand: brand.name, brandId: brand.id, status: "pending", on: false };
      const after = existing ? list.map((x) => (x.id === id ? next : x)) : [...list, next];
      atLeastTwo(after);
      list = after;
      return copy(next);
    },
    /** A brand takes back one of its own patterns. */
    withdraw(id, brandId) {
      const existing = list.find((x) => x.id === id);
      if (!existing || existing.brandId !== brandId) throw new ShowpieceError("No pattern of yours with that id.");
      const after = list.filter((x) => x.id !== id);
      atLeastTwo(after);
      list = after;
    },
    /** A brand was removed: its waiting patterns go, approved ones stay with the organizer. */
    dropBrand(brandId) {
      list = list.filter((x) => !(x.brandId === brandId && x.status === "pending"));
    },
    /**
     * The two the next vote offers, from those switched on: the beat laptop AI's
     * own picks first when they are on the list, then the closest fit to its
     * reading of the music (how intense it is, and how it feels).
     */
    choose(music) {
      const on = enabled();
      const energy = music?.mood?.energy;
      const feelings = music?.feelings && typeof music.feelings === "object" ? music.feelings : {};
      const aiIds = Array.isArray(music?.picks) ? music.picks.map((p) => p?.id) : [];
      const fit = (s) => {
        const ai = aiIds.indexOf(s.id);
        if (ai >= 0) return 10 - ai; // the AI's own picks, in its order
        if (!Number.isFinite(energy)) return -on.indexOf(s); // nothing heard: the list's order
        const feel = s.feel && Number.isFinite(feelings[s.feel]) ? feelings[s.feel] : 0;
        return 1 - Math.abs(s.energy - energy) + 0.5 * feel;
      };
      const pair = [...on].sort((a, b) => fit(b) - fit(a)).slice(0, 2);
      const fromAi = pair.every((s) => aiIds.includes(s.id));
      return { pair: pair.map(copy), fromAi, heard: Number.isFinite(energy) };
    },
  };
}
