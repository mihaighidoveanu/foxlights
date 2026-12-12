interface PingSample {
  rtt: number;
  offset: number;
}

interface PendingPing {
  t0: number;
  resync: boolean;
  batch?: number;
}

export class ClockSync {
  private readonly pending = new Map<number, PendingPing>();
  private readonly samples: PingSample[] = [];
  private nextId = 0;
  private burstResponses = 0;
  private currentOffset = 0;
  private bestRtt = Number.POSITIVE_INFINITY;
  private latestRtt = Number.POSITIVE_INFINITY;
  private synchronizedValue = false;
  private nextResyncBatch = 0;
  private currentResyncBatch = 0;
  private resyncResponses = 0;
  private readonly resyncBurstTimers = new Set<number>();
  private resyncTimer: number | undefined;
  private readonly readyPromise: Promise<void>;
  private resolveReady!: () => void;

  constructor(private readonly socket: WebSocket) {
    this.readyPromise = new Promise((resolve) => {
      this.resolveReady = resolve;
    });
    socket.addEventListener("message", this.onMessage);
  }

  get ready() {
    return this.readyPromise;
  }

  get synchronized() {
    return this.synchronizedValue;
  }

  get offset() {
    return this.currentOffset;
  }

  get rtt() {
    return this.latestRtt;
  }

  get jitter() {
    if (this.samples.length < 2) return 0;
    const offsets = this.samples.map(({ offset }) => offset);
    return Math.max(...offsets) - Math.min(...offsets);
  }

  roomNow() {
    return performance.now() + this.currentOffset;
  }

  async synchronize() {
    for (let index = 0; index < 8; index += 1) {
      this.sendPing(false);
      if (index < 7) await new Promise((resolve) => window.setTimeout(resolve, 100));
    }

    window.clearInterval(this.resyncTimer);
    this.resyncTimer = window.setInterval(() => this.startResyncBurst(), 15_000);
    await Promise.race([
      this.readyPromise,
      new Promise<void>((resolve) => window.setTimeout(resolve, 3_000)),
    ]);
    this.synchronizedValue ||= this.burstResponses === 8;
  }

  close() {
    this.socket.removeEventListener("message", this.onMessage);
    window.clearInterval(this.resyncTimer);
    for (const timer of this.resyncBurstTimers) window.clearTimeout(timer);
    this.resyncBurstTimers.clear();
  }

  private startResyncBurst() {
    const batch = ++this.nextResyncBatch;
    this.currentResyncBatch = batch;
    this.resyncResponses = 0;
    this.sendPing(true, batch);
    for (let index = 1; index < 3; index += 1) {
      let timer = 0;
      timer = window.setTimeout(() => {
        this.resyncBurstTimers.delete(timer);
        this.sendPing(true, batch);
      }, index * 100);
      this.resyncBurstTimers.add(timer);
    }
  }

  private sendPing(resync: boolean, batch?: number) {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    for (const [id, ping] of this.pending) {
      if (now - ping.t0 > 10_000) this.pending.delete(id);
    }
    const id = ++this.nextId;
    const t0 = now;
    this.pending.set(id, { t0, resync, batch });
    this.socket.send(JSON.stringify({ t: "ping", id, t0 }));
  }

  private readonly onMessage = (event: MessageEvent) => {
    let message: unknown;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (!isRecord(message) || message.t !== "pong" || !Number.isInteger(message.id)) return;
    const ping = this.pending.get(message.id as number);
    if (!ping
      || typeof message.t0 !== "number"
      || typeof message.t1 !== "number"
      || typeof message.t2 !== "number"
      || message.t0 !== ping.t0) return;
    this.pending.delete(message.id as number);

    const t3 = performance.now();
    const rtt = (t3 - ping.t0) - (message.t2 - message.t1);
    const offset = ((message.t1 - ping.t0) + (message.t2 - t3)) / 2;
    if (!Number.isFinite(rtt) || rtt < 0 || !Number.isFinite(offset)) return;
    this.latestRtt = rtt;

    if (ping.resync) {
      if (rtt <= 1.5 * this.bestRtt) {
        this.currentOffset = Math.abs(offset - this.currentOffset) < 50
          ? this.currentOffset + Math.max(-5, Math.min(5, offset - this.currentOffset))
          : offset;
        this.bestRtt = Math.min(this.bestRtt, rtt);
      }
      if (ping.batch === this.currentResyncBatch) {
        this.resyncResponses += 1;
        if (this.resyncResponses >= 3) {
          this.synchronizedValue = true;
          this.resolveReady();
        }
      }
      return;
    }

    this.samples.push({ rtt, offset });
    this.samples.sort((first, second) => first.rtt - second.rtt);
    if (this.samples.length > 3) this.samples.pop();
    this.bestRtt = Math.min(this.bestRtt, rtt);
    this.burstResponses += 1;
    if (this.burstResponses === 8) {
      const offsets = this.samples.map(({ offset }) => offset).sort((a, b) => a - b);
      this.currentOffset = offsets[Math.floor(offsets.length / 2)] ?? 0;
      this.synchronizedValue = true;
      this.resolveReady();
    }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
