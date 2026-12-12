/**
 * The showpieces the crowd can vote for: the organizer's list, designed in the
 * organizer view's pattern designer. Each one says what phones do while it
 * plays (colours taking turns, one per pulse; a pulse every 1, 2 or 4 beats; how
 * bright) and what music it suits (calm to intense, and optionally a feeling),
 * so the AI's reading of the music can pick two of the ones switched on.
 */

export class ShowpieceError extends Error {}

export const FEELINGS = Object.freeze(["joyful", "epic", "dark", "calm", "tender"]);
const COLOR = /^#[\da-f]{6}$/i;
const MAX = 24;

export const DEFAULT_SHOWPIECES = Object.freeze([
  { id: "fireworks", label: "Fireworks", icon: "\u{1F386}", colors: ["#FF6A3D", "#FFD23D"], beats: 1, brightness: 1, energy: 0.9, feel: "epic", on: true },
  { id: "ocean", label: "Ocean", icon: "\u{1F30A}", colors: ["#2D7FF9", "#38D6C4"], beats: 2, brightness: 0.6, energy: 0.5, feel: null, on: true },
  { id: "lighters", label: "Lighters", icon: "\u{1F525}", colors: ["#FFC857"], beats: 4, brightness: 0.5, energy: 0.2, feel: "tender", on: true },
].map((s) => Object.freeze({ ...s, colors: Object.freeze(s.colors) })));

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
  };
}

export function createShowpieces() {
  let list = DEFAULT_SHOWPIECES.map((s) => ({ ...s, colors: [...s.colors] }));
  let count = 0;
  const copy = (s) => ({ ...s, colors: [...s.colors] });
  const enabled = () => list.filter((s) => s.on);

  return {
    list: () => list.map(copy),
    get: (id) => { const s = list.find((x) => x.id === id); return s ? copy(s) : null; },
    enabled: () => enabled().map(copy),
    /** Create (no id) or replace one; refuses to leave fewer than two switched on. */
    save(input, id) {
      const existing = id ? list.find((x) => x.id === id) : null;
      if (id && !existing) throw new ShowpieceError("No showpiece with that id.");
      if (!existing && list.length >= MAX) throw new ShowpieceError(`At most ${MAX} showpieces.`);
      let newId = id;
      if (!newId) do newId = `custom-${++count}`; while (list.some((x) => x.id === newId));
      const next = check(input, newId);
      const after = existing ? list.map((x) => (x.id === id ? next : x)) : [...list, next];
      if (after.filter((s) => s.on).length < 2) throw new ShowpieceError("Keep at least two showpieces switched on, so the crowd has a choice.");
      list = after;
      return copy(next);
    },
    remove(id) {
      if (!list.some((x) => x.id === id)) throw new ShowpieceError("No showpiece with that id.");
      const after = list.filter((x) => x.id !== id);
      if (after.filter((s) => s.on).length < 2) throw new ShowpieceError("Keep at least two showpieces switched on, so the crowd has a choice.");
      list = after;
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
