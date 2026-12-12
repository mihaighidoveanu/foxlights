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
    piece: { label: "Fizz Rush", icon: "\u{1F964}", colors: ["#D8142A", "#FFF4F0"], beats: 1, brightness: 0.95, energy: 0.8, feel: "joyful" },
  },
  {
    name: "Pizza Hat",
    approved: true,
    piece: { label: "Hot Slice", icon: "\u{1F355}", colors: ["#DC3A2C", "#F7B21E"], beats: 2, brightness: 0.75, energy: 0.55, feel: "joyful" },
  },
  {
    name: "Bull Wings",
    approved: false,
    piece: { label: "Wings Up", icon: "\u{26A1}", colors: ["#1C2A5E", "#D3123F", "#F5C51A"], beats: 1, brightness: 1, energy: 0.95, feel: "epic" },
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
