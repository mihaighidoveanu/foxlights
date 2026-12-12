import { nextBarAtOrAfter, tempoAt } from "./beat.mjs";

/**
 * Room time a cue should fire at: the first bar line at least `lead` ms
 * after `now`, on whichever tempo segment is in force then.
 * Immediate cues (blackout) fire now.
 */
export function cueTime(segments, now, { lead = 1_500, immediate = false } = {}) {
  if (immediate) return now;
  const earliest = now + lead;
  return nextBarAtOrAfter(tempoAt(segments, earliest), earliest);
}
