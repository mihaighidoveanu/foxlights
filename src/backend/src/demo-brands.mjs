/**
 * Demo brands, so the brand flow can be shown without inviting anyone first.
 * Made-up names and colours only near (never equal to) the brands they nod to.
 * Two arrive approved and in votes; two wait for approval, to show that step.
 * Their private links are new on every start: copy them from the organizer's Brands panel.
 *
 * Each one is a showcase crowd pattern in its brand's image, one phrase (32 beats)
 * long, made to be seen on a big open-air grid (patterns.mjs explains the moves).
 * Positions: x 0-1 across the crowd from its left, y 0-1 from the stage to the back.
 */

const r3 = (v) => Math.round(v * 1000) / 1000;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

/** A move along points [x, y] spread evenly over `beats`. */
function along(color, at, beats, pts, { size = 0.14, trail = 1 } = {}) {
  const n = pts.length - 1;
  return { color, at, size, trail, path: pts.map(([x, y], i) => ({ t: r3((beats * i) / n), x: r3(clamp01(x)), y: r3(clamp01(y)) })) };
}

/** A burst: a click on the crowd. */
const burst = (color, at, x, y, size = 0.2, trail = 2) => ({ color, at, size, trail, path: [{ t: 0, x: r3(x), y: r3(y) }] });

/** A firework: a small light shoots up from the back of the crowd, then bursts. */
const rocket = (shell, spark, at, x, y, size = 0.28) => [
  along(shell, at, 1.5, [[x, 1], [x, y]], { size: 0.06, trail: 0.5 }),
  burst(spark, at + 1.5, x, y, size, 2.5),
];

/** Points on a circle round (cx, cy), from angle a0 to a1 (turns; 0 = towards the stage). */
const arc = (cx, cy, r, a0, a1, n = 24) => Array.from({ length: n + 1 }, (_, i) => {
  const a = (a0 + ((a1 - a0) * i) / n) * Math.PI * 2;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
});

/** A swell that rolls across the whole crowd, side to side as it goes. */
const swell = (color, at, beats, fromY, toY, sway, size = 0.32, trail = 2.5) =>
  along(color, at, beats, Array.from({ length: 9 }, (_, i) => [0.5 + sway * Math.sin((i / 8) * Math.PI * 2), fromY + ((toY - fromY) * i) / 8]), { size, trail });

// ColaCoca: a red tide rolls in, the cap pops, white fizz rises to the stage, red ribbons cross, and a final white pop
const CC_RED = "#D8142A", CC_WHITE = "#FFF4F0";
const fizz = [[0.18, 0.95], [0.42, 0.9], [0.7, 0.97], [0.86, 0.88], [0.3, 0.8], [0.58, 0.85]];
const colaCoca = [
  swell(CC_RED, 0, 6, 1, 0, 0.12, 0.34, 2),
  burst(CC_WHITE, 6, 0.5, 0.15, 0.6, 3), // the cap pops at the stage
  ...fizz.map(([x, y], i) => along(CC_WHITE, 8 + i * 0.75, 6, [[x, y], [x + 0.05, y - 0.35], [x - 0.04, y - 0.7], [x, y - 0.9]], { size: 0.11, trail: 1.5 })),
  along(CC_RED, 18, 6, [[0, 0], [1, 1]], { size: 0.2, trail: 2 }),
  along(CC_RED, 18, 6, [[1, 0], [0, 1]], { size: 0.2, trail: 2 }),
  burst(CC_RED, 25, 0.5, 0.5, 0.35, 2),
  burst(CC_WHITE, 28, 0.5, 0.5, 0.6, 4),
];

// Pizza Hat: a cheesy cutter runs round the crowd, red slices cut out from the middle, toppings pop, and the whole pie glows
const PH_RED = "#DC3A2C", PH_GOLD = "#F7B21E";
const pizzaHat = [
  along(PH_GOLD, 0, 8, arc(0.5, 0.5, 0.38, 0, 1, 32), { size: 0.16, trail: 3 }),
  ...[0, 1, 2, 3, 4, 5].map((k) => along(PH_RED, 8 + k, 2, [[0.5, 0.5], arc(0.5, 0.5, 0.5, k / 6, k / 6, 1)[0]], { size: 0.1, trail: 2 })),
  ...[[0.3, 0.3], [0.7, 0.35], [0.62, 0.72], [0.28, 0.66], [0.5, 0.5]].map(([x, y], i) => burst(i % 2 ? PH_GOLD : PH_RED, 14 + i * 1.2, x, y, 0.24, 3)),
  along(PH_RED, 20, 6, arc(0.5, 0.5, 0.2, 0, 1.5, 36), { size: 0.15, trail: 2 }),
  burst(PH_GOLD, 26, 0.5, 0.5, 0.5, 3),
  burst(PH_RED, 29, 0.5, 0.5, 0.6, 3),
];

// Bull Wings: gold lightning strikes from the back, wings open from the middle to both sides, beat twice, and the crowd lifts off
const BW_NAVY = "#1C2A5E", BW_RED = "#D3123F", BW_GOLD = "#F5C51A";
const wing = (side, at) => along(BW_GOLD, at, 3, [[0.5, 0.7], [0.5 + side * 0.2, 0.5], [0.5 + side * 0.38, 0.32], [0.5 + side * 0.5, 0.4]], { size: 0.17, trail: 2 });
const bullWings = [
  swell(BW_NAVY, 0, 4, 0, 1, 0, 0.5, 2), // the crowd dims to night blue
  along(BW_GOLD, 3, 2, [[0.55, 1], [0.4, 0.75], [0.6, 0.5], [0.42, 0.25], [0.5, 0]], { size: 0.1, trail: 1 }), // lightning
  burst(BW_RED, 5, 0.5, 0.05, 0.45, 2.5),
  wing(-1, 8), wing(1, 8),
  wing(-1, 13), wing(1, 13),
  ...[[0.2, 0.5], [0.8, 0.5], [0.3, 0.25], [0.7, 0.25], [0.5, 0.1]].map(([x, y], i) => burst(i % 2 ? BW_RED : BW_GOLD, 17 + i * 1.6, x, y, 0.27, 2.5)),
  swell(BW_GOLD, 26, 4, 1, 0, 0, 0.45, 2), // lift off: gold rolls to the stage
];

// Fantasia: orange fireworks over a blue sea of bubbles, rings of orange spreading like a sliced orange
const FA_ORANGE = "#F57E0A", FA_BLUE = "#1A4FB0";
const fantasia = [
  swell(FA_BLUE, 0, 8, 0, 1, 0.25, 0.3, 3),
  ...rocket(FA_ORANGE, FA_ORANGE, 6, 0.25, 0.35),
  ...rocket(FA_ORANGE, "#FFD08A", 8, 0.75, 0.3),
  ...rocket(FA_ORANGE, FA_ORANGE, 10, 0.5, 0.2, 0.28),
  ...[0.15, 0.3, 0.45, 0.6].map((s, i) => burst(i % 2 ? FA_BLUE : FA_ORANGE, 14 + i * 1.5, 0.5, 0.5, Math.min(0.6, s + 0.05), 2.5)),
  swell(FA_BLUE, 23, 5, 1, 0, -0.25, 0.3, 2),
  burst(FA_ORANGE, 28, 0.5, 0.45, 0.6, 4),
];

export const DEMO_BRANDS = Object.freeze([
  {
    name: "ColaCoca",
    approved: true,
    piece: { label: "Fizz Rush", icon: "\u{1F964}", colors: [CC_RED, CC_WHITE], beats: 1, brightness: 0.95, energy: 0.8, feel: "joyful", moves: colaCoca },
  },
  {
    name: "Pizza Hat",
    approved: true,
    piece: { label: "Hot Slice", icon: "\u{1F355}", colors: [PH_RED, PH_GOLD], beats: 2, brightness: 0.85, energy: 0.55, feel: "joyful", moves: pizzaHat },
  },
  {
    name: "Bull Wings",
    approved: false,
    piece: { label: "Wings Up", icon: "\u{26A1}", colors: [BW_GOLD, BW_RED, BW_NAVY], beats: 1, brightness: 1, energy: 0.95, feel: "epic", moves: bullWings },
  },
  {
    name: "Fantasia",
    approved: false,
    piece: { label: "Orange Burst", icon: "\u{1F34A}", colors: [FA_ORANGE, FA_BLUE], beats: 2, brightness: 0.9, energy: 0.7, feel: "joyful", moves: fantasia },
  },
]);

export function seedDemoBrands(brands, showpieces) {
  for (const demo of DEMO_BRANDS) {
    const brand = brands.add({ name: demo.name });
    const piece = showpieces.submit(demo.piece, brand);
    if (demo.approved) showpieces.approve(piece.id);
  }
}
