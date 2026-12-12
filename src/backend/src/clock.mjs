import { performance } from "node:perf_hooks";

/**
 * Room clock: milliseconds since the room started, from a monotonic source.
 * Never wall-clock time, and never moves backwards.
 * @param {() => number} [source] monotonic time source in ms
 * @returns {() => number}
 */
export function createRoomClock(source = () => performance.now()) {
  const start = source();
  let last = 0;
  const roomNow = () => {
    const t = source() - start;
    if (t > last) last = t;
    return last;
  };
  roomNow.start = start;
  return roomNow;
}
