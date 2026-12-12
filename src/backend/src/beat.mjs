/**
 * Beat grid. A tempo segment {bpm, b0, bpb} is valid from room time b0 on.
 * Beat n of a segment lands at b0 + n * 60000 / bpm.
 */

export const MIN_BPM = 60;
export const MAX_BPM = 200;

export const beatMs = ({ bpm }) => 60_000 / bpm;
export const barMs = (tempo) => beatMs(tempo) * tempo.bpb;
export const beatTime = (tempo, n) => tempo.b0 + n * beatMs(tempo);
export const beatIndexAt = (tempo, t) => Math.floor((t - tempo.b0) / beatMs(tempo) + 1e-9);

export function nextBarAtOrAfter(tempo, t) {
  const bar = barMs(tempo);
  const n = Math.ceil((t - tempo.b0) / bar - 1e-9);
  return tempo.b0 + n * bar;
}

/** The segment in force at room time t (the first one before any segment starts). */
export function tempoAt(segments, t) {
  let current = segments[0];
  for (const seg of segments) if (seg.b0 <= t) current = seg;
  return current;
}

/**
 * A new tempo that starts on the first bar line of the current grid at least
 * `lead` ms after `now`, so every beat before it stays where it was.
 */
export function changeTempo(segments, bpm, now, lead) {
  if (!Number.isFinite(bpm)) throw new TypeError("bpm must be a number");
  const at = now + lead;
  const current = tempoAt(segments, at);
  return {
    bpm: Math.max(MIN_BPM, Math.min(MAX_BPM, bpm)),
    b0: nextBarAtOrAfter(current, at),
    bpb: current.bpb,
  };
}
