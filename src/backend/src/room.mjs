import { randomUUID } from "node:crypto";
import { beatMs, changeTempo, tempoAt } from "./beat.mjs";
import { cueTime } from "./schedule.mjs";

/** Duration used for cues that run until replaced (JSON has no Infinity). */
export const OPEN_ENDED_MS = 24 * 60 * 60 * 1_000;
export const MAX_FLASH_HZ = 2;

const COLOR = /^#[\da-f]{6}$/i;
/** How long a phone that polls over REST counts as present after its last request. */
const REST_SEEN_MS = 30_000;
/** How often a polling phone should call GET /api/show. */
export const SHOW_POLL_MS = 1_000;

/** A request the room refuses (bad input): maps to HTTP 400 or a socket error. */
export class RoomError extends Error {}
const EFFECTS = new Set(["solid", "pulse", "strobe", "heartbeat"]);
const COLUMNS = { L: 0.18, C: 0.5, R: 0.82 };
const ROWS = { F: 0.15, M: 0.5, B: 0.85 };

function zoneToArea(zone) {
  if (!zone || typeof zone !== "object") return null;
  const c = String(zone.c ?? "").slice(0, 1).toUpperCase();
  const r = String(zone.r ?? "").slice(0, 1).toUpperCase();
  if (!(c in COLUMNS) || !(r in ROWS)) return null;
  return `${r}${c}`;
}

function hash(value) {
  let h = 2_166_136_261;
  for (let i = 0; i < value.length; i += 1) h = Math.imul(h ^ value.charCodeAt(i), 16_777_619);
  return h >>> 0;
}

/** Position on the stage map: the area's centre plus a stable per-phone jitter. */
function coordinates(cid, area) {
  const [r, c] = area ? [area[0], area[1]] : ["M", "C"];
  const h = hash(cid);
  const jx = ((h & 0xffff) / 0xffff - 0.5) * 0.12;
  const jy = (((h >>> 16) & 0xffff) / 0xffff - 0.5) * 0.12;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  return { x: clamp(COLUMNS[c] + jx), y: clamp(ROWS[r] + jy) };
}

/**
 * The show room: clients, beat grid and running cues. It owns no sockets;
 * each connection is an object with `role` ("fan" | "stage") and `send(msg)`.
 */
export function createRoom({
  roomNow,
  bpm = 120,
  bpb = 4,
  lead = 1_500,
  beatColor = "#7CF5C4",
  offBeatColor = "#2E8F6E",
  flashMs = 150,
  restSeenMs = REST_SEEN_MS,
  newId = randomUUID,
} = {}) {
  if (typeof roomNow !== "function") throw new TypeError("roomNow is required");

  const startAt = roomNow() + lead;
  const segments = [{ bpm, b0: startAt, bpb }];
  // Running cues sent to late joiners. The beat itself is not a running cue:
  // the frontend paints any running cue as a solid colour, so the beat goes
  // out as short "beat" flash cues, each sent ahead by at most the lead time.
  const cues = [];
  let lastFlashAt = Number.NEGATIVE_INFINITY;
  const connections = new Set();
  const devices = new Map(); // deviceId -> { cid, pixel, area }
  let pixels = 0;
  let cueCount = 0;
  let seq = 0;

  const send = (conn, msg) => conn.send(msg);
  const broadcast = (msg, role) => {
    const out = { ...msg, seq: ++seq };
    for (const conn of connections) if (!role || conn.role === role) send(conn, out);
  };

  function pruneSegments(now) {
    while (segments.length > 1 && segments[1].b0 <= now) segments.shift();
  }

  function activeCues() {
    const now = roomNow();
    for (let i = cues.length - 1; i >= 0; i -= 1) {
      if (cues[i].at + cues[i].dur < now) cues.splice(i, 1);
    }
    return cues.map((c) => ({ ...c, p: { ...c.p } }));
  }

  /** The next beat strictly after t, across tempo changes. */
  function nextBeatAfter(t) {
    const seg = tempoAt(segments, t);
    let next = t < seg.b0 ? seg.b0 : seg.b0 + (Math.floor((t - seg.b0) / beatMs(seg) + 1e-9) + 1) * beatMs(seg);
    for (const s of segments) if (s.b0 > t && s.b0 < next) next = s.b0;
    return next;
  }

  function scheduleBeats() {
    const now = roomNow();
    const horizon = now + lead;
    for (let at = nextBeatAfter(lastFlashAt); at < horizon; at = nextBeatAfter(at)) {
      lastFlashAt = at;
      if (at < now) continue;
      const flash = beatFlash(at);
      if (flash) broadcast({ t: "cue", ...flash });
    }
  }

  /** The flash cue for a beat at room time `at`, or null if it should not flash. */
  function beatFlash(at) {
    const seg = tempoAt(segments, at);
    const n = Math.round((at - seg.b0) / beatMs(seg));
    const everyOther = beatMs(seg) < 1_000 / MAX_FLASH_HZ - 1e-6;
    if (everyOther && n % 2 !== 0) return null;
    if (cues.some((c) => c.at <= at && at < c.at + c.dur)) return null;
    const color = n % seg.bpb === 0 ? beatColor : offBeatColor;
    return { id: `beat-${Math.round(at)}`, at, fx: "beat", dur: flashMs, p: { color } };
  }

  /** Beat flashes from `from` up to `to`, for clients that poll instead of listening. */
  function upcomingBeats(from, to) {
    const out = [];
    for (let at = nextBeatAfter(from - 1e-6); at < to; at = nextBeatAfter(at)) {
      const flash = beatFlash(at);
      if (flash) out.push(flash);
    }
    return out;
  }

  function tempo() {
    const now = roomNow();
    pruneSegments(now);
    return { ...tempoAt(segments, now) };
  }

  function clientList() {
    const now = roomNow();
    const live = new Set();
    for (const conn of connections) if (conn.role === "fan" && conn.device) live.add(conn.device);
    for (const d of devices.values()) if (now - d.lastSeen < restSeenMs) live.add(d);
    return [...live].map((d) => ({ cid: d.cid, pixel: d.pixel, area: d.area, ...coordinates(d.cid, d.area) }));
  }

  function roomState() {
    return { t: "room.state", roomTime: roomNow(), tempo: tempo(), tempos: segments.map((s) => ({ ...s })), cues: activeCues(), clients: clientList(), seq };
  }

  function fireCue(msg) {
    const fx = EFFECTS.has(msg.fx) ? msg.fx : "solid";
    const color = msg.p?.color;
    if (typeof color !== "string" || !COLOR.test(color)) throw new RoomError("Cue color must be a six-digit hex value.");
    const dur = Number.isInteger(msg.dur) ? Math.max(500, Math.min(msg.dur, 60_000)) : 6_000;
    const p = { color };
    if (fx === "strobe") p.hz = Math.min(MAX_FLASH_HZ, Number(msg.p?.hz) > 0 ? Number(msg.p.hz) : MAX_FLASH_HZ);
    const cue = { id: `cue-${++cueCount}`, at: cueTime(segments, roomNow(), { lead }), fx, dur, p };
    activeCues();
    cues.push(cue);
    broadcast({ t: "cue", ...cue });
    return cue;
  }

  function blackout() {
    const cue = { id: `cue-${++cueCount}`, at: cueTime(segments, roomNow(), { immediate: true }), fx: "blackout", dur: 30_000, p: {} };
    activeCues();
    cues.push(cue);
    broadcast({ t: "cue", ...cue });
    return cue;
  }

  function setTempo(newBpm) {
    const now = roomNow();
    if (!Number.isFinite(Number(newBpm)) || newBpm === null || newBpm === "") throw new RoomError("bpm must be a number.");
    const next = changeTempo(segments, Number(newBpm), now, lead);
    // a later change replaces any change still waiting to start
    while (segments.length > 1 && segments.at(-1).b0 > now) segments.pop();
    segments.push(next);
    broadcast({ t: "tempo", ...next });
    return { ...next };
  }

  /** Join or rejoin a phone; returns its device and the welcome payload. */
  function join(msg) {
    let device = typeof msg.deviceId === "string" ? devices.get(msg.deviceId) : undefined;
    let deviceId = msg.deviceId;
    if (!device) {
      deviceId = newId();
      device = { cid: `c_${++pixels}`, pixel: pixels, area: zoneToArea(msg.zone), lastSeen: Number.NEGATIVE_INFINITY };
      devices.set(deviceId, device);
    }
    device.calm = Boolean(msg.calm);
    const welcome = {
      t: "welcome",
      cid: device.cid,
      deviceId,
      pixel: device.pixel,
      area: device.area,
      ...coordinates(device.cid, device.area),
      roomTime: roomNow(),
      tempo: tempo(),
      tempos: segments.map((s) => ({ ...s })),
      cues: activeCues(),
      poll: null,
      cfg: { pingMs: 20_000, maxFlashHz: MAX_FLASH_HZ, leadMs: lead, pollMs: SHOW_POLL_MS },
      seq,
    };
    return { device, deviceId, welcome };
  }

  function hello(conn, msg) {
    if (conn.device) return;
    const { device, deviceId, welcome } = join(msg);
    conn.device = device;
    conn.deviceId = deviceId;
    send(conn, welcome);
    broadcast({ t: "clients", clients: clientList() }, "stage");
  }

  function touch(deviceId) {
    const d = typeof deviceId === "string" ? devices.get(deviceId) : undefined;
    if (d) d.lastSeen = roomNow();
    return d;
  }

  /** Everything a polling phone needs: beat grid, running cues, beat flashes ahead. */
  function showState() {
    const now = roomNow();
    return {
      roomTime: now,
      tempo: tempo(),
      tempos: segments.map((s) => ({ ...s })),
      cues: activeCues(),
      beats: upcomingBeats(now, now + SHOW_POLL_MS + lead),
      cfg: { maxFlashHz: MAX_FLASH_HZ, leadMs: lead, pollMs: SHOW_POLL_MS },
      seq,
    };
  }

  function handleStage(conn, msg) {
    switch (msg.t) {
      case "cue.fire": return fireCue(msg);
      case "blackout": return blackout();
      case "tempo.set": return setTempo(msg.bpm);
      case "room.state": return send(conn, roomState());
      default: throw new RoomError("Unsupported stage command.");
    }
  }

  function handleFan(conn, msg) {
    switch (msg.t) {
      case "hello": return hello(conn, msg);
      case "area.set": {
        if (!conn.device) throw new RoomError("Send hello before other fan messages.");
        conn.device.area = zoneToArea(msg.zone);
        return broadcast({ t: "clients", clients: clientList() }, "stage");
      }
      case "telemetry": return undefined;
      default:
        if (["cue.fire", "blackout", "tempo.set"].includes(msg.t)) throw new RoomError("Only the stage can do that.");
        throw new RoomError("Unsupported message.");
    }
  }

  return {
    roomNow,
    tempo,
    tempoAt: (t) => ({ ...tempoAt(segments, t) }),
    cues: activeCues,
    roomState,
    addConnection(conn) {
      connections.add(conn);
      if (conn.role === "stage") send(conn, roomState());
    },
    removeConnection(conn) {
      if (connections.delete(conn) && conn.role === "fan" && conn.device) {
        broadcast({ t: "clients", clients: clientList() }, "stage");
      }
    },
    handleMessage(conn, msg) {
      try {
        if (conn.role === "stage") handleStage(conn, msg);
        else handleFan(conn, msg);
      } catch (error) {
        send(conn, { t: "error", error: error instanceof Error ? error.message : "Invalid message." });
      }
    },
    scheduleBeats,
    join(msg) {
      const { device, welcome } = join(msg ?? {});
      device.lastSeen = roomNow();
      broadcast({ t: "clients", clients: clientList() }, "stage");
      const { t, ...body } = welcome;
      return body;
    },
    setArea(deviceId, zone) {
      const d = touch(deviceId);
      if (!d) return null;
      d.area = zoneToArea(zone);
      broadcast({ t: "clients", clients: clientList() }, "stage");
      return d.area;
    },
    showState(deviceId) {
      touch(deviceId);
      return showState();
    },
    fireCue,
    blackout,
    setTempo,
    heartbeat() {
      broadcast({ t: "heartbeat", roomTime: roomNow() });
    },
    get size() { return connections.size; },
  };
}
