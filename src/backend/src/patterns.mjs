/**
 * Crowd patterns: moving pictures drawn across the whole audience, such as a wave
 * rolling back from the stage or fireworks bursting in a few spots.
 *
 * A pattern is a few recorded moves. Each move is a light the designer dragged
 * across a crowd map (stage at the top): a path of points in time. Positions are
 * 0-1 across the crowd (x, from the crowd's left) and 0-1 from the stage to the
 * back (y), so one pattern plays at any venue. Times are in beats, so it stays on
 * the music at any tempo. A move that is a single point (a click) is a burst.
 *
 * Every phone stands in an area, and an area is a point on the same map: when a
 * move's light passes over that point, the area's phones light up in its colour,
 * fading out along the move's trail. This file is shared by the server (which
 * turns a pattern into timed cues per area) and the brand page (its live preview).
 */

export class PatternError extends Error {}

export const MAX_MOVES = 24;
export const MAX_BEATS = 32; // one phrase of 8 bars in 4/4
export const MAX_POINTS = 240;
export const MAX_TRAIL = 16; // beats a light can linger after it passes, long enough for a slow wave
export const STEP_BEATS = 0.25; // phones change light at most four times a beat
const COLOR = /^#[\da-f]{6}$/i;
const BURST_GROW_BEATS = 1; // a burst opens to its full size over one beat

const inRange = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;

/** Checks a list of moves and returns a clean copy, or throws a PatternError. */
export function checkMoves(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_MOVES) throw new PatternError(`A pattern has 1 to ${MAX_MOVES} moves.`);
  return input.map((m, i) => {
    const n = i + 1;
    if (!m || typeof m !== "object") throw new PatternError(`Move ${n} must be an object.`);
    if (typeof m.color !== "string" || !COLOR.test(m.color)) throw new PatternError(`Move ${n} needs a colour.`);
    if (!inRange(m.at, 0, MAX_BEATS)) throw new PatternError(`Move ${n} must start within the ${MAX_BEATS} beats of a pattern.`);
    if (!inRange(m.size, 0.05, 0.6)) throw new PatternError(`Move ${n}: size must be from 0.05 to 0.6 of the crowd.`);
    if (!inRange(m.trail, 0, MAX_TRAIL)) throw new PatternError(`Move ${n}: the trail must be 0 to ${MAX_TRAIL} beats.`);
    if (!Array.isArray(m.path) || m.path.length < 1 || m.path.length > MAX_POINTS) throw new PatternError(`Move ${n} needs 1 to ${MAX_POINTS} points.`);
    let last = 0;
    const path = m.path.map((p) => {
      if (!p || !inRange(p.t, 0, MAX_BEATS) || !inRange(p.x, 0, 1) || !inRange(p.y, 0, 1) || p.t < last) {
        throw new PatternError(`Move ${n} has a point off the crowd or out of order.`);
      }
      last = p.t;
      return { t: p.t, x: p.x, y: p.y };
    });
    if (m.at + last > MAX_BEATS) throw new PatternError(`Move ${n} runs past the ${MAX_BEATS} beats of a pattern.`);
    return { color: m.color.toUpperCase(), at: m.at, size: m.size, trail: m.trail, path };
  });
}

/** How long a pattern lasts, in beats, trails included (at least one beat). */
export function lengthOf(moves) {
  return Math.max(1, ...moves.map((m) => m.at + m.path.at(-1).t + (m.path.length === 1 ? Math.max(m.trail, BURST_GROW_BEATS) : m.trail)));
}

/** Where a move's light is at s beats into the move. */
function headAt(path, s) {
  if (s <= path[0].t) return path[0];
  for (let i = 1; i < path.length; i += 1) {
    const b = path.at(i);
    if (s <= b.t) {
      const a = path.at(i - 1);
      const k = b.t === a.t ? 1 : (s - a.t) / (b.t - a.t);
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
    }
  }
  return path.at(-1);
}

/** 0-1: how lit one move leaves the crowd point (x, y) at t beats into the pattern. */
function moveLight(m, t, x, y) {
  const s = t - m.at;
  const end = m.path.at(-1).t;
  if (s < 0) return 0;
  if (m.path.length === 1) {
    // a burst: grows to its size over a beat, then fades over its trail
    const p = m.path[0];
    const grow = Math.min(1, (s + STEP_BEATS) / BURST_GROW_BEATS);
    const fadeFor = Math.max(m.trail, BURST_GROW_BEATS);
    if (s > fadeFor) return 0;
    return Math.hypot(x - p.x, y - p.y) <= m.size * grow ? 1 - s / (fadeFor + STEP_BEATS) : 0;
  }
  if (s > end + m.trail) return 0;
  // the most recent moment the light was over this point, within the trail
  const back = Math.min(s, end + m.trail);
  for (let ago = Math.max(0, s - end); ago <= Math.min(m.trail, back) + 1e-9; ago += 1 / 16) {
    const h = headAt(m.path, s - ago);
    if (Math.hypot(x - h.x, y - h.y) <= m.size) return m.trail === 0 ? 1 : 1 - ago / (m.trail + 1 / 16);
  }
  return 0;
}

/** The colour and brightness (0-1) at crowd point (x, y), t beats into the pattern; later moves win ties. */
export function lightAt(moves, t, x, y) {
  let best = { color: null, k: 0 };
  for (const m of moves) {
    const k = moveLight(m, t, x, y);
    if (k > 0 && k >= best.k) best = { color: m.color, k };
  }
  return best;
}

/** A hex colour scaled toward black. */
export function dim(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.round(v * k).toString(16).padStart(2, "0");
  return `#${c((n >> 16) & 255)}${c((n >> 8) & 255)}${c(n & 255)}`.toUpperCase();
}

/**
 * The pattern as timed light for each area: [{area, at, dur, color}], from `at`
 * for `dur` ms, looping the pattern to fill it. Brightness is stepped (four
 * levels, four changes a beat at most) so each phone gets a handful of cues.
 */
/**
 * For people sensitive to flashing light: no spot of the crowd lights up more than `maxHz` times a
 * second, whatever tempo the AI hears. A flash is the light coming on after dark; a light that carries
 * straight on (a fade step) is part of the same flash. A flash that would come too soon after the last
 * one in the same spot is skipped whole, with its fade, and that spot stays dark for it.
 */
export function limitFlashes(lights, maxHz = 2) {
  const gap = 1000 / maxHz, flashAt = new Map(), runEnd = new Map(), skipping = new Map();
  return [...lights].sort((a, b) => a.at - b.at).filter((l) => {
    const continues = runEnd.has(l.area) && Math.abs(runEnd.get(l.area) - l.at) < 1;
    runEnd.set(l.area, l.at + l.dur);
    if (continues) return !skipping.get(l.area);
    const tooSoon = flashAt.has(l.area) && l.at - flashAt.get(l.area) < gap;
    skipping.set(l.area, tooSoon);
    if (!tooSoon) flashAt.set(l.area, l.at);
    return !tooSoon;
  });
}

export function areaCues(moves, areas, { at, dur, beatMs, brightness = 1 }) {
  const len = lengthOf(moves);
  const stepMs = STEP_BEATS * beatMs;
  const steps = Math.max(1, Math.floor(dur / stepMs));
  const out = [];
  for (const area of areas) {
    const { x, y } = area.map;
    let run = null;
    for (let i = 0; i <= steps; i += 1) {
      const t = (i * STEP_BEATS) % len;
      const { color, k } = i < steps ? lightAt(moves, t, x, y) : { color: null, k: 0 };
      const level = Math.ceil(k * 4) / 4;
      const key = color && level > 0 ? dim(color, level * brightness) : null;
      if (run && run.color === key) continue;
      if (run && run.color) out.push({ area: area.id, at: at + run.from * stepMs, dur: (i - run.from) * stepMs, color: run.color });
      run = { from: i, color: key };
    }
  }
  return out;
}
