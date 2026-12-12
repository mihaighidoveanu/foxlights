/**
 * Demo brands, so the brand flow can be shown without inviting anyone first.
 * Made-up names and colours only near (never equal to) the brands they nod to.
 * Two arrive approved and in votes; two wait for approval, to show that step.
 * Their private links are new on every start: copy them from the organizer's Brands panel.
 */
export const DEMO_BRANDS = Object.freeze([
  {
    name: "ColaCoca",
    approved: true,
    // a moving crowd pattern: a red wave rolls back from the stage, then white bursts fizz up on the drop
    piece: {
      label: "Fizz Rush", icon: "\u{1F964}", colors: ["#D8142A"], beats: 1, brightness: 0.95, energy: 0.8, feel: "joyful",
      moves: [
        { color: "#D8142A", at: 0, size: 0.3, trail: 1.5, path: [{ t: 0, x: 0.5, y: 0 }, { t: 8, x: 0.5, y: 1 }] },
        { color: "#FFF4F0", at: 8, size: 0.25, trail: 2, path: [{ t: 0, x: 0.25, y: 0.35 }] },
        { color: "#FFF4F0", at: 10, size: 0.25, trail: 2, path: [{ t: 0, x: 0.75, y: 0.6 }] },
        { color: "#FFF4F0", at: 12, size: 0.3, trail: 2, path: [{ t: 0, x: 0.5, y: 0.45 }] },
      ],
    },
  },
  {
    name: "Pizza Hat",
    approved: true,
    piece: { label: "Hot Slice", icon: "\u{1F355}", colors: ["#DC3A2C", "#F7B21E"], beats: 2, brightness: 0.75, energy: 0.55, feel: "joyful" },
  },
  {
    name: "Bull Wings",
    approved: false,
    // a moving crowd pattern: a gold spotlight zig-zags from the back up to the stage
    piece: {
      label: "Wings Up", icon: "\u{26A1}", colors: ["#F5C51A"], beats: 1, brightness: 1, energy: 0.95, feel: "epic",
      moves: [
        { color: "#F5C51A", at: 0, size: 0.22, trail: 1, path: [{ t: 0, x: 0.1, y: 0.95 }, { t: 3, x: 0.9, y: 0.7 }, { t: 6, x: 0.1, y: 0.4 }, { t: 9, x: 0.9, y: 0.15 }, { t: 11, x: 0.5, y: 0 }] },
        { color: "#D3123F", at: 11, size: 0.6, trail: 3, path: [{ t: 0, x: 0.5, y: 0.1 }] },
      ],
    },
  },
  {
    name: "Fantasia",
    approved: false,
    piece: { label: "Orange Burst", icon: "\u{1F34A}", colors: ["#F57E0A", "#1A4FB0"], beats: 2, brightness: 0.85, energy: 0.7, feel: "joyful" },
  },
]);

export function seedDemoBrands(brands, showpieces) {
  for (const demo of DEMO_BRANDS) {
    const brand = brands.add({ name: demo.name });
    const piece = showpieces.submit(demo.piece, brand);
    if (demo.approved) showpieces.approve(piece.id);
  }
}
