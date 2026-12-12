/**
 * Client-side clock sync maths. Mirrors the frontend's clock-sync.ts so the
 * tests and the load simulator use the same algorithm as real phones.
 */

/** Round trip and offset (room time minus local time) from one ping/pong. */
export function sampleFromPong({ t0, t1, t2, t3 }) {
  const rtt = (t3 - t0) - (t2 - t1);
  const offset = ((t1 - t0) + (t2 - t3)) / 2;
  return { rtt, offset };
}

export class SyncEstimator {
  constructor({ burst = 8, keep = 3, resyncRttFactor = 1.5, maxStepMs = 5, jumpMs = 50 } = {}) {
    Object.assign(this, { burst, keep, resyncRttFactor, maxStepMs, jumpMs });
    this.samples = [];
    this.count = 0;
    this.offset = 0;
    this.bestRtt = Number.POSITIVE_INFINITY;
    this.ready = false;
  }

  addBurstSample({ rtt, offset }) {
    if (!Number.isFinite(rtt) || rtt < 0 || !Number.isFinite(offset)) return;
    this.samples.push({ rtt, offset });
    this.samples.sort((a, b) => a.rtt - b.rtt);
    if (this.samples.length > this.keep) this.samples.length = this.keep;
    this.bestRtt = Math.min(this.bestRtt, rtt);
    this.count += 1;
    if (this.count >= this.burst) {
      const offsets = this.samples.map((s) => s.offset).sort((a, b) => a - b);
      this.offset = offsets[Math.floor(offsets.length / 2)];
      this.ready = true;
    }
  }

  considerResync({ rtt, offset }) {
    if (!(rtt <= this.resyncRttFactor * this.bestRtt)) return false;
    const diff = offset - this.offset;
    this.offset = Math.abs(diff) < this.jumpMs
      ? this.offset + Math.max(-this.maxStepMs, Math.min(this.maxStepMs, diff))
      : offset;
    this.bestRtt = Math.min(this.bestRtt, rtt);
    return true;
  }

  localTimeFor(roomTime) { return roomTime - this.offset; }
  roomTimeFor(localTime) { return localTime + this.offset; }
}
