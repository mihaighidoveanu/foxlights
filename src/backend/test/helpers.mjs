import { WebSocket } from "ws";
import { performance } from "node:perf_hooks";
import { sampleFromPong, SyncEstimator } from "../src/sync-client.mjs";

export function openSocket(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
    ws.once("unexpected-response", (_req, res) => reject(Object.assign(new Error("rejected"), { status: res.statusCode })));
  });
}

export function nextMessage(ws, predicate = () => true, timeoutMs = 2_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off("message", onMessage); reject(new Error("timeout")); }, timeoutMs);
    function onMessage(data) {
      const msg = JSON.parse(String(data));
      if (!predicate(msg)) return;
      clearTimeout(timer);
      ws.off("message", onMessage);
      resolve(msg);
    }
    ws.on("message", onMessage);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A simulated phone: its own clock (skewed from the machine clock) and
 * artificial network delays added to every message in each direction.
 */
export class SimPhone {
  constructor({ url, skewMs, upMs, downMs }) {
    this.url = url;
    this.skewMs = skewMs;
    this.upMs = upMs;     // () => delay for each outgoing message
    this.downMs = downMs; // () => delay for each incoming message
    this.est = new SyncEstimator({ burst: 8 });
    this.pending = new Map();
    this.messages = [];
    this.nextId = 0;
  }

  localNow() { return performance.now() + this.skewMs; }

  async connect() {
    this.ws = await openSocket(this.url);
    this.ws.on("message", (data) => {
      setTimeout(() => this.receive(JSON.parse(String(data))), this.downMs());
    });
  }

  send(msg) {
    setTimeout(() => this.ws.send(JSON.stringify(msg)), this.upMs());
  }

  receive(msg) {
    if (msg.t === "pong") {
      const t0 = this.pending.get(msg.id);
      if (t0 === undefined) return;
      this.pending.delete(msg.id);
      this.est.addBurstSample(sampleFromPong({ t0, t1: msg.t1, t2: msg.t2, t3: this.localNow() }));
      return;
    }
    this.messages.push(msg);
  }

  async sync() {
    for (let i = 0; i < 8; i += 1) {
      const id = ++this.nextId;
      const t0 = this.localNow();
      this.pending.set(id, t0);
      this.send({ t: "ping", id, t0 });
      await sleep(100);
    }
    const deadline = performance.now() + 3_000;
    while (!this.est.ready && performance.now() < deadline) await sleep(10);
    if (!this.est.ready) throw new Error("sync timed out");
  }

  close() { this.ws?.close(); }
}
