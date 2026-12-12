/**
 * Ready-made crowd patterns, built only from what the pattern creator on the brand
 * page offers: a drag across the crowd (a straight line here), a click (a burst),
 * its four sizes, its trail lengths, and moves played in sequence or stacked.
 * The built-in showpieces use these, and the creator offers them as starting
 * points, so anyone can make (and change) the defaults with the creator's tools.
 */

/** The creator's sizes and trail lengths (in beats). */
export const SIZES = Object.freeze({ small: 0.12, medium: 0.22, large: 0.35, huge: 0.55 });
export const TRAILS = Object.freeze([0, 1, 2, 4, 8, 16]);

const r3 = (v) => Math.round(v * 1000) / 1000;

/** A drag from a to b over `beats`, as the creator records it (a point every 1/8 of the way). */
export const line = (a, b, beats, n = 8) =>
  Array.from({ length: n + 1 }, (_, i) => ({ t: r3((beats * i) / n), x: r3(a.x + ((b.x - a.x) * i) / n), y: r3(a.y + ((b.y - a.y) * i) / n) }));
/** A click: a burst at one spot. */
export const click = (x, y) => [{ t: 0, x, y }];

/**
 * Each preset gives moves without colours: `colors` picks them in turn.
 * `at` is the start beat counted from the pattern's first beat.
 */
const PRESETS = {
  // a wave rolling back from the stage: three lights side by side, stacked, with a long trail
  wave: () => [0.17, 0.5, 0.83].map((x) => ({ at: 0, size: SIZES.large, trail: 4, path: line({ x, y: 0 }, { x, y: 1 }, 8) })),
  sweep: () => [{ at: 0, size: SIZES.large, trail: 1, path: line({ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, 8) }],
  ripple: () => [
    { at: 0, size: SIZES.small, trail: 1, path: click(0.5, 0.5) },
    { at: 1, size: SIZES.large, trail: 1, path: click(0.5, 0.5) },
    { at: 2, size: SIZES.huge, trail: 2, path: click(0.5, 0.5) },
  ],
  // rockets rise from the back of the crowd and burst over it, one after another, then a finale
  fireworks: () => {
    const shots = [[0.25, 0.3], [0.75, 0.4], [0.5, 0.2], [0.2, 0.6], [0.8, 0.65]];
    const out = [];
    shots.forEach(([x, y], i) => {
      const at = i * 3;
      out.push({ at, size: SIZES.small, trail: 1, path: line({ x, y: 1 }, { x, y }, 1, 4) }); // the rocket: a quick drag up
      out.push({ at: at + 1, size: i % 2 ? SIZES.large : SIZES.huge, trail: 2, path: click(x, y) }); // the burst: a click
    });
    for (const [x, y] of [[0.3, 0.35], [0.7, 0.35], [0.5, 0.6]]) out.push({ at: 16, size: SIZES.huge, trail: 4, path: click(x, y) }); // finale, stacked
    return out;
  },
  // slow swells roll in from the back to the stage, each over most of the crowd, leaving a long glow
  ocean: () => [0, 4, 8, 12].flatMap((at) =>
    [0.25, 0.75].map((x) => ({ at, size: SIZES.huge, trail: 8, path: line({ x, y: 1 }, { x, y: 0 }, 6) })),
  ),
};

export const PRESET_NAMES = Object.freeze(Object.keys(PRESETS));

/** The moves of a preset, coloured in turn from `colors` (each move's colour, cycling). */
export function presetMoves(name, colors, { at = 0 } = {}) {
  const make = PRESETS[name];
  if (!make) throw new Error(`No preset called ${name}.`);
  const ms = make();
  // the wave is one colour; ocean swells and firework shots take turns; the rest per move
  return ms.map((m, i) => ({ color: colors[(name === "wave" ? 0 : name === "ocean" || name === "fireworks" ? Math.floor(i / 2) : i) % colors.length], ...m, at: m.at + at }));
}
