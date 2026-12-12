interface PingSample {
  rtt: number;
  offset: number;
}

interface PendingPing {
  t0: number;
  resync: boolean;
}

export class ClockSync {
  private readonly pending = new Map<number, PendingPing>();
  private readonly samples: PingSample[] = [];
  private nextId = 0;
  private burstResponses = 0;
  private currentOffset = 0;
  private bestRtt = Number.POSITIVE_INFINITY;
  private latestRtt = Number.POSITIVE_INFINITY;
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
    return this.burstResponses === 8;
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

    await Promise.race([
      this.readyPromise,
      new Promise<void>((resolve) => window.setTimeout(resolve, 3_000)),
    ]);
    if (this.burstResponses !== 8) throw new Error("Clock synchronization timed out.");

    this.resyncTimer = window.setInterval(() => this.sendPing(true), 20_000);
  }

  close() {
    this.socket.removeEventListener("message", this.onMessage);
    window.clearInterval(this.resyncTimer);
  }

  private sendPing(resync: boolean) {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    const id = ++this.nextId;
    const t0 = performance.now();
    this.pending.set(id, { t0, resync });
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
      this.resolveReady();
    }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
