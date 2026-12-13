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
