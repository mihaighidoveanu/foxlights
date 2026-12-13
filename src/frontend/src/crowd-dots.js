// Crowd previews draw phones, not squares: each dot is one phone, standing somewhere in its square,
// lit as that phone would be. Where no real phones are around (the pattern designer, the brand page),
// a made-up crowd stands in: the same dots every time, scattered over the venue's squares.

const made = new Map();

/** A made-up crowd of about `total` phones over the venue's squares ({x, y} in 0..1 across, and its square). */
export function madeUpCrowd(rows, cols, cells, total = 420) {
  const inside = (r, c) => !(Array.isArray(cells) && cells[r] && cells[r][c] == null);
  const key = `${rows}x${cols}:${Array.isArray(cells) ? cells.map((row) => row.map((z) => (z == null ? 0 : 1)).join("")).join("|") : "all"}:${total}`;
  if (made.has(key)) return made.get(key);
  const squares = [];
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) if (inside(r, c)) squares.push([r, c]);
  const per = Math.max(2, Math.min(40, Math.round(total / Math.max(1, squares.length))));
  let seed = 7;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const dots = [];
  for (const [r, c] of squares) for (let i = 0; i < per; i += 1) {
    dots.push({ x: (c + 0.08 + 0.84 * rand()) / cols, y: (r + 0.08 + 0.84 * rand()) / rows, square: [r, c] });
  }
  made.set(key, dots);
  return dots;
}

/** How big a phone's dot is, so `n` of them fill a w x h crowd without crowding (as on Room control). */
export const dotSize = (w, h, n) => Math.max(3, Math.min(12, Math.sqrt((w * h * 0.5) / Math.max(1, n)) * 0.6));

/** One phone: a dot in `fill`, glowing in `glow` as bright as `k` (0..1). */
export function drawPhone(g, x, y, size, fill, glow, k) {
  g.fillStyle = fill; g.shadowColor = glow || "transparent"; g.shadowBlur = glow ? 10 * k : 0;
  g.beginPath(); g.arc(x, y, size / 2, 0, Math.PI * 2); g.fill();
  g.shadowBlur = 0;
}

/** The venue's squares, faintly, so the crowd's shape shows behind the phones. */
export function drawSquares(g, rows, cols, cells, { left, top, right, bottom }) {
  const cw = (right - left) / cols, ch = (bottom - top) / rows, pad = Math.min(cw, ch) > 14 ? 1 : 0.5;
  g.fillStyle = "#1A1613";
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) {
    if (Array.isArray(cells) && cells[r] && cells[r][c] == null) continue;
    g.fillRect(left + c * cw + pad, top + r * ch + pad, cw - pad * 2, ch - pad * 2);
  }
}

// ------------------------------------------------------------------ ?debug=true: simulated phones
// For trying the organizer view without a crowd: with ?debug=true in the address, the Forest and Beach
// stages get made-up phones standing all over their venue. The Main stage is kept for the demo, so it
// only ever shows real phones. Nothing is sent to the show: the phones exist only on this screen.

export const DEBUG = new URLSearchParams(location.search).get("debug") === "true";
const SIMULATED_STAGES = new Set(["forest", "beach"]);

/** Made-up phones for stage `stageId` on its venue ({rows, cols, cells}), as the room lists real ones. None outside debug or on Main. */
export function simulatedPhones(stageId, venue) {
  if (!DEBUG || !SIMULATED_STAGES.has(stageId)) return [];
  const rows = venue && Number.isInteger(venue.rows) ? venue.rows : 3, cols = venue && Number.isInteger(venue.cols) ? venue.cols : 3;
  const cells = venue && Array.isArray(venue.cells) ? venue.cells : null;
  const total = stageId === "forest" ? 140 : 90; // a different crowd on each stage
  let seed = stageId === "forest" ? 11 : 23;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const squares = [];
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) if (!cells || (cells[r] && cells[r][c] != null)) squares.push([r, c]);
  if (!squares.length) return [];
  const phones = [];
  for (let i = 0; i < total; i += 1) {
    // crowds bunch up towards the stage: favour the front rows
    const [r, c] = squares[Math.floor(Math.pow(rand(), 1.4) * squares.length)];
    phones.push({ cid: `sim-${stageId}-${i}`, simulated: true, x: (c + 0.1 + 0.8 * rand()) / cols, y: (r + 0.1 + 0.8 * rand()) / rows,
      area: cells ? cells[r][c] : null, square: [r, c] });
  }
  return phones;
}

// With ?debug=true the Forest and Beach stages also play a song, as if the beat laptop were listening to
// "Strength of the Titans" (Kevin MacLeod, CC BY): its tempo, and the colours and mood our beat and mood AI
// gave it (src/laptop/tools/visualise.py on visualiser/Strength of the Titans.mp3: 125 BPM in 4, intense and
// dark, CLAP: dark). Only on this screen, like the phones.
const TITANS = {
  bpm: 125, bpb: 4,
  palette: ["#522183", "#78289f", "#bc2fad"],
  insight: { name: "intense and dark", source: "Strength of the Titans (simulated)", showpieces: ["Fireworks", "Lighters"],
    reason: "Intense and dark: Fireworks or Lighters", loudness: 0.8, intensity: 0.87, brightness: 0.7, energy: 0.85,
    feelings: { joyful: 0.07, epic: 0.14, dark: 0.78, calm: 0, tender: 0.01 }, barKnown: true, thinkMs: 200 },
};

/** The simulated song's beat and mood for stage `stageId`, shaped as the room sends them; null outside debug or on Main. */
export function simulatedSong(stageId) {
  if (!DEBUG || !SIMULATED_STAGES.has(stageId)) return null;
  return {
    tempos: [{ bpm: TITANS.bpm, b0: 0, bpb: TITANS.bpb }],
    music: { seen: true, lastAt: Infinity, timeoutMs: 4000, bpm: TITANS.bpm, mood: { palette: TITANS.palette, feeling: "dark" }, insight: { ...TITANS.insight } },
  };
}
