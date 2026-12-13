import { randomUUID } from "node:crypto";
import { barMs, beatMs, changeTempo, MAX_BPM, MIN_BPM, tempoAt } from "./beat.mjs";
import { areaCues, limitFlashes } from "./patterns.mjs";
import { cueTime } from "./schedule.mjs";
import { createVenue, VenueError } from "./venue.mjs";

/** Duration used for cues that run until replaced (JSON has no Infinity). */
export const OPEN_ENDED_MS = 24 * 60 * 60 * 1_000;
export const MAX_FLASH_HZ = 2;
/** How often a polling phone should call GET /api/show. */
export const SHOW_POLL_MS = 1_000;
/** A phrase is 8 bars: palette changes and showpieces line up on phrase lines. */
export const PHRASE_BARS = 8;

const COLOR = /^#[\da-f]{6}$/i;
const SECTIONS = ["intro", "groove", "buildup", "drop", "breakdown"];
/** How long a phone that polls over REST counts as present after its last request. */
const REST_SEEN_MS = 30_000;
const TAP_RESET_MS = 2_000;
const MIN_TAPS = 4;
/** Effects the operator can fire. Showpieces and calm come from the show itself. */
const OPERATOR_EFFECTS = new Set(["solid", "gradient", "pulse", "strobe", "glow"]);

/** A request the room refuses (bad input): maps to HTTP 400 or a socket error. */
const INSIGHT_MAX = 6_000;

export class RoomError extends Error {}

function hash(value) {
  let h = 2_166_136_261;
  for (let i = 0; i < value.length; i += 1) h = Math.imul(h ^ value.charCodeAt(i), 16_777_619);
  return h >>> 0;
}

const venueCall = (fn) => {
  try { return fn(); } catch (e) { if (e instanceof VenueError) throw new RoomError(e.message); throw e; }
};

/**
 * The show room: clients, beat grid and running cues. It owns no sockets;
 * each connection is an object with `role` ("fan" | "stage") and `send(msg)`.
 */
export function createRoom({
  roomNow,
  bpm = 120,
  bpb = 4,
  lead = 1_500,
  beatColor = "#FFFFFF",
  offBeatColor = "#FFFFFF",
  calmColor = "#6E5BA8",
  restSeenMs = REST_SEEN_MS,
  sourceTimeoutMs = 4_000,
  venue = createVenue(),
  newId = randomUUID,
} = {}) {
  if (typeof roomNow !== "function") throw new TypeError("roomNow is required");

  const startAt = roomNow() + lead;
  const segments = [{ bpm, b0: startAt, bpb }];
  // Running cues go to late joiners; beat fades are transient events sent separately.
  const cues = [];
  let lastFlashAt = Number.NEGATIVE_INFINITY;
  const connections = new Set();
  const devices = new Map(); // deviceId -> { cid, pixel, area, lastSeen }
  let pixels = 0;
  let cueCount = 0;
  let seq = 0;
  let operatorColor = null;
  let operatorTempoOverride = false;
  let operatorCalm = null; // the running calm cue the operator turned on
  let sourceCalm = null;   // the calm cue started because the beat laptop went quiet
  let taps = [];
  const music = { seen: false, lastAt: null, bpm: null, mood: null, section: null, picks: null, nextBreakdownAt: null, insight: null };

  const send = (conn, msg) => conn.send(msg);
  const broadcast = (msg, role) => {
    const out = { ...msg, seq: ++seq };
    for (const conn of connections) if (!role || conn.role === role) send(conn, out);
  };
  const sameSquare = (a, b) => a[0] === b[0] && a[1] === b[1];
  /** Whole-crowd cues reach everyone; area and square cues reach the phones there (a phone with only a zone: any square in it). */
  const reaches = (cue, device) => {
    if (!cue.areas && !cue.squares) return true;
    if (device?.area == null) return false;
    if (cue.areas?.includes(device.area)) return true;
    if (!cue.squares) return false;
    return device.square
      ? cue.squares.some((sq) => sameSquare(sq, device.square))
      : cue.squares.some((sq) => venue.squareArea(sq) === device.area);
  };
  const copyCue = (c) => ({ ...c, p: { ...c.p }, ...(c.areas ? { areas: [...c.areas] } : {}), ...(c.squares ? { squares: c.squares.map((sq) => [...sq]) } : {}) });

  /** Send a cue to the stage and to the phones it is for. */
  function deliver(cue) {
    const out = { t: "cue", ...copyCue(cue), seq: ++seq };
    for (const conn of connections) if (conn.role === "stage" || reaches(cue, conn.device)) send(conn, out);
  }

  function addCue(cue) {
    activeCues();
    const i = cues.findIndex((c) => c.id === cue.id);
    if (i >= 0) cues[i] = cue; else cues.push(cue);
    deliver(cue);
    return copyCue(cue);
  }

  function pruneSegments(now) {
    while (segments.length > 1 && segments[1].b0 <= now) segments.shift();
  }

  function activeCues(device) {
    const now = roomNow();
    for (let i = cues.length - 1; i >= 0; i -= 1) {
      if (cues[i].at + cues[i].dur < now) cues.splice(i, 1);
    }
    return cues.filter((c) => device === undefined || reaches(c, device)).map(copyCue);
  }

  function pushSegment(next) {
    const now = roomNow();
    // a later change replaces any change still waiting to start
    while (segments.length > 1 && segments.at(-1).b0 > now) segments.pop();
    segments.push(next);
    broadcast({ t: "tempo", ...next });
    return { ...next };
  }

  /** The next beat strictly after t, across tempo changes. */
  function nextBeatAfter(t) {
    const seg = tempoAt(segments, t);
    let next = t < seg.b0 ? seg.b0 : seg.b0 + (Math.floor((t - seg.b0) / beatMs(seg) + 1e-9) + 1) * beatMs(seg);
    for (const s of segments) if (s.b0 > t && s.b0 < next) next = s.b0;
    return next;
  }

  function nextPhraseAtOrAfter(t) {
    const seg = tempoAt(segments, t);
    const phrase = barMs(seg) * PHRASE_BARS;
    return seg.b0 + Math.ceil((t - seg.b0) / phrase - 1e-9) * phrase;
  }

  function scheduleBeats() {
    const now = roomNow();
    const horizon = now + lead;
    for (let at = nextBeatAfter(lastFlashAt); at < horizon; at = nextBeatAfter(at)) {
      lastFlashAt = at;
      if (at < now) continue;
      const pulse = beatPulse(at);
      if (pulse) broadcast({ t: "cue", ...pulse });
    }
  }

  /** Whole-crowd cues pause the beat; calm, area cues and glows let it run underneath. */
  const pausesBeat = (c) => !c.areas && !c.squares && c.fx !== "glow" && c.fx !== "calm";

  /**
   * The AI's mood colours on the beat: one colour of its palette per bar, in
   * turn (the last ones heard, if the laptop drops). null without a palette (white pulses).
   */
  function moodColor(bar) {
    const palette = music.mood?.palette;
    if (!music.seen || !Array.isArray(palette) || !palette.length) return null; // if the laptop drops, phones keep its last colours
    return palette[((bar % palette.length) + palette.length) % palette.length];
  }

  /** A smooth beat pulse cue, or null when this beat is outside the rate limit. */
  function beatPulse(at) {
    const seg = tempoAt(segments, at);
    const n = Math.round((at - seg.b0) / beatMs(seg));
    const pulseStride = Math.max(1, Math.ceil(seg.bpm / (60 * MAX_FLASH_HZ)));
    if (n % pulseStride !== 0) return null;
    if (cues.some((c) => pausesBeat(c) && c.at <= at && at < c.at + c.dur)) return null;
    const color = operatorColor ?? moodColor(Math.floor(n / seg.bpb)) ?? (n % seg.bpb === 0 ? beatColor : offBeatColor);
    const nextSegmentAt = segments.find((segment) => segment.b0 > at)?.b0 ?? Number.POSITIVE_INFINITY;
    const dur = Math.min(beatMs(seg) * pulseStride, nextSegmentAt - at);
    return { id: `beat-${Math.round(at)}`, at, fx: "beat", dur, p: { color } };
  }

  /** Beat fades from `from` up to `to`, for clients that poll instead of listening. */
  function upcomingBeats(from, to) {
    const out = [];
    for (let at = nextBeatAfter(from - 1e-6); at < to; at = nextBeatAfter(at)) {
      const pulse = beatPulse(at);
      if (pulse) out.push(pulse);
    }
    return out;
  }

  function tempo() {
    const now = roomNow();
    pruneSegments(now);
    return { ...tempoAt(segments, now) };
  }

  /** Position on the stage map: the area's map point plus a stable per-phone jitter. */
  function coordinates(cid, area) {
    const map = (area && venue.area(area)?.map) || { x: 0.5, y: 0.5 };
    const h = hash(cid);
    const clamp = (v) => Math.max(0, Math.min(1, v));
    return {
      x: clamp(map.x + ((h & 0xffff) / 0xffff - 0.5) * 0.12),
      y: clamp(map.y + (((h >>> 16) & 0xffff) / 0xffff - 0.5) * 0.12),
    };
  }

  const delayOf = (area) => (area ? venue.area(area)?.delayMs ?? 0 : 0);

  function clientList() {
    const now = roomNow();
    const live = new Set();
    for (const conn of connections) if (conn.role === "fan" && conn.device) live.add(conn.device);
    for (const d of devices.values()) if (now - d.lastSeen < restSeenMs) live.add(d);
    return [...live].map((d) => ({ cid: d.cid, pixel: d.pixel, area: d.area, square: d.square ? [...d.square] : null, ...coordinates(d.cid, d.area) }));
  }
  const announceClients = () => broadcast({ t: "clients", clients: clientList() }, "stage");

  function roomState() {
    return { t: "room.state", roomTime: roomNow(), tempo: tempo(), tempos: segments.map((s) => ({ ...s })), cues: activeCues(), clients: clientList(), calm: Boolean(operatorCalm || sourceCalm), operatorColor, operatorTempoOverride, music: musicView(), seq };
  }

  function checkAreas(areas) {
    if (areas === undefined || areas === null) return undefined;
    if (!Array.isArray(areas) || areas.length === 0) throw new RoomError("areas must be a non-empty list of area ids.");
    for (const id of areas) if (!venue.area(id)) throw new RoomError(`Unknown area: ${id}`);
    return [...new Set(areas)];
  }

  /** Cue squares: [[row, col], ...] on the venue's grid, at most one per square. */
  function checkSquares(squares) {
    if (squares === undefined || squares === null) return undefined;
    if (!Array.isArray(squares) || squares.length === 0 || squares.length > 400) throw new RoomError("squares must be a list of 1–400 [row, col] squares.");
    const out = [];
    for (const sq of squares) {
      if (venue.squareArea(sq) === undefined) throw new RoomError(`Unknown square: ${JSON.stringify(sq)}`);
      if (!out.some((o) => sameSquare(o, sq))) out.push([sq[0], sq[1]]);
    }
    return out;
  }

  function fireCue(msg) {
    const fx = OPERATOR_EFFECTS.has(msg.fx) ? msg.fx : "solid";
    const color = msg.p?.color;
    if (typeof color !== "string" || !COLOR.test(color)) throw new RoomError("Cue color must be a six-digit hex value.");
    const areas = checkAreas(msg.areas);
    const squares = checkSquares(msg.squares);
    const dur = Number.isInteger(msg.dur) ? Math.max(500, Math.min(msg.dur, 60_000)) : 6_000;
    const p = { color };
    if (fx === "gradient") {
      const colors = msg.p?.colors;
      if (!Array.isArray(colors) || colors.length < 2 || colors.length > 5
        || !colors.every((stop) => typeof stop === "string" && COLOR.test(stop))) {
        throw new RoomError("Gradient cues need 2–5 six-digit hex colors.");
      }
      p.colors = [...colors];
    }
    if (fx === "strobe") p.hz = Math.min(MAX_FLASH_HZ, Number(msg.p?.hz) > 0 ? Number(msg.p.hz) : MAX_FLASH_HZ);
    const cue = { id: `cue-${++cueCount}`, at: cueTime(segments, roomNow(), { lead }), fx, dur, p };
    if (areas) cue.areas = areas;
    if (squares) cue.squares = squares;
    if (fx === "pulse" || fx === "strobe") {
      operatorColor = color;
      broadcast({ t: "operator.color", color });
    }
    return addCue(cue);
  }

  function resetOperatorColor() {
    operatorColor = null;
    for (let i = cues.length - 1; i >= 0; i -= 1) {
      if (cues[i].fx === "pulse" || cues[i].fx === "strobe") cues.splice(i, 1);
    }
    broadcast({ t: "operator.color.reset" });
  }

  function blackout() {
    return addCue({ id: `cue-${++cueCount}`, at: cueTime(segments, roomNow(), { immediate: true }), fx: "blackout", dur: 30_000, p: {} });
  }

  function setTempo(newBpm) {
    if (newBpm === null || newBpm === "" || !Number.isFinite(Number(newBpm))) throw new RoomError("bpm must be a number.");
    operatorTempoOverride = true;
    const segment = pushSegment(changeTempo(segments, Number(newBpm), roomNow(), lead));
    broadcast({ t: "tempo.mode", manual: true }, "stage");
    return segment;
  }

  function followMusicTempo() {
    operatorTempoOverride = false;
    broadcast({ t: "tempo.mode", manual: false }, "stage");
  }

  const startCalm = (id) => addCue({ id, at: roomNow(), fx: "calm", dur: OPEN_ENDED_MS, p: { color: calmColor } });
  function endCalm(cue) {
    cue.dur = Math.max(0, roomNow() - cue.at);
    return addCue(cue);
  }

  /** Operator calm mode: a slow soft glow everywhere until turned off. */
  function setCalm(on) {
    if (on && !operatorCalm) {
      startCalm(`calm-${++cueCount}`);
      operatorCalm = cues.at(-1);
      return copyCue(operatorCalm);
    }
    if (!on && operatorCalm) {
      const ended = endCalm(operatorCalm);
      operatorCalm = null;
      return ended;
    }
    return operatorCalm ? copyCue(operatorCalm) : null;
  }

  // calm mode starts off: phones pulse to the music at once (the organizer can turn it on any time)

  /** Tap tempo: four or more taps set the tempo in phase with the taps. */
  function tap(at = roomNow()) {
    if (!Number.isFinite(at)) throw new RoomError("at must be a room time in ms.");
    if (taps.length && (at - taps.at(-1) > TAP_RESET_MS || at <= taps.at(-1))) taps = [];
    taps.push(at);
    taps = taps.slice(-8);
    if (taps.length < MIN_TAPS) return { taps: taps.length, tempo: null };
    const gaps = taps.slice(1).map((t, i) => t - taps[i]).sort((a, b) => a - b);
    const interval = gaps[Math.floor(gaps.length / 2)];
    const tapBpm = Math.max(MIN_BPM, Math.min(MAX_BPM, 60_000 / interval));
    const beat = 60_000 / tapBpm;
    const last = taps.at(-1);
    const earliest = roomNow() + lead;
    const b0 = last + Math.ceil((earliest - last) / beat - 1e-9) * beat;
    operatorTempoOverride = true;
    const segment = pushSegment({ bpm: tapBpm, b0, bpb: tempo().bpb });
    broadcast({ t: "tempo.mode", manual: true }, "stage");
    return { taps: taps.length, tempo: segment };
  }

  /**
   * Internal hook for the beat laptop's analysis. The laptop hears the song
   * through a cable from the mixer; whatever process runs its analysis calls
   * this about once per bar. Not part of the public API.
   *   bpm, downbeatAt (room time of a bar's first beat), mood {energy, brightness},
   *   section ("groove" | "buildup" | "drop" | "breakdown"), picks (the AI's two
   *   showpieces), nextBreakdownAt (room time)
   */
  function applyAnalysis(a = {}) {
    const now = roomNow();
    music.seen = true;
    music.lastAt = now;
    for (const k of ["mood", "section", "picks", "nextBreakdownAt", "insight"]) if (a[k] !== undefined) music[k] = a[k];
    if (sourceCalm) { endCalm(sourceCalm); sourceCalm = null; }
    if (!Number.isFinite(a.bpm) || !Number.isFinite(a.downbeatAt)) return;
    music.bpm = a.bpm;
    const target = Math.max(MIN_BPM, Math.min(MAX_BPM, a.bpm));
    if (operatorTempoOverride) return;
    const earliest = now + lead;
    const seg = tempoAt(segments, earliest);
    const bar = (60_000 / target) * seg.bpb;
    const musicBar = a.downbeatAt + Math.ceil((earliest - a.downbeatAt) / bar - 1e-9) * bar;
    const segBar = barMs(seg);
    const off = Math.abs(((musicBar - seg.b0) % segBar + segBar) % segBar);
    const phaseError = Math.min(off, segBar - off);
    if (Math.abs(seg.bpm - target) < 0.5 && phaseError < 20) return;
    pushSegment({ bpm: target, b0: musicBar, bpb: seg.bpb });
  }

  /**
   * The beat laptop's analysis as it arrives over the network (stage only):
   * checked, then handed to applyAnalysis. bpm and downbeatAt come together.
   */
  function receiveAnalysis(msg = {}) {
    const a = {};
    const has = (k) => msg[k] !== undefined && msg[k] !== null;
    if (has("bpm") || has("downbeatAt")) {
      if (!Number.isFinite(msg.bpm) || msg.bpm <= 0) throw new RoomError("bpm must be a positive number.");
      if (!Number.isFinite(msg.downbeatAt)) throw new RoomError("downbeatAt must be a room time in ms, sent with bpm.");
      a.bpm = msg.bpm; a.downbeatAt = msg.downbeatAt;
    }
    if (has("mood")) {
      const { energy, brightness } = msg.mood ?? {};
      for (const v of [energy, brightness]) if (!Number.isFinite(v) || v < 0 || v > 1) throw new RoomError("mood.energy and mood.brightness must be numbers from 0 to 1.");
      a.mood = { energy, brightness };
      const { palette, feeling } = msg.mood;
      if (palette !== undefined) {
        if (!Array.isArray(palette) || palette.length < 1 || palette.length > 5 || !palette.every((c) => typeof c === "string" && COLOR.test(c))) {
          throw new RoomError("mood.palette must be a list of 1 to 5 #RRGGBB colours.");
        }
        a.mood.palette = [...palette];
      }
      if (feeling !== undefined) {
        if (typeof feeling !== "string" || feeling.length > 24) throw new RoomError("mood.feeling must be a short word.");
        a.mood.feeling = feeling;
      }
    }
    if (has("section")) {
      if (!SECTIONS.includes(msg.section)) throw new RoomError(`section must be one of: ${SECTIONS.join(", ")}.`);
      a.section = msg.section;
    }
    if (has("nextBreakdownAt")) {
      if (!Number.isFinite(msg.nextBreakdownAt)) throw new RoomError("nextBreakdownAt must be a room time in ms.");
      a.nextBreakdownAt = msg.nextBreakdownAt;
    }
    if (has("picks")) {
      if (!Array.isArray(msg.picks) || msg.picks.length > 3) throw new RoomError("picks must be a list of up to 3 showpieces.");
      a.picks = msg.picks;
    }
    if (has("insight")) {
      // the laptop's own reading, for the organizer screen only (phones never see it)
      let size = Infinity;
      try { size = JSON.stringify(msg.insight).length; } catch { /* not JSON */ }
      if (msg.insight === null || typeof msg.insight !== "object" || Array.isArray(msg.insight) || size > INSIGHT_MAX) {
        throw new RoomError(`insight must be an object of at most ${INSIGHT_MAX} characters as JSON.`);
      }
      a.insight = msg.insight;
    }
    applyAnalysis(a);
    broadcast({ t: "music", ...musicView() }, "stage");
    const { bpm, mood, section, picks, nextBreakdownAt } = music;
    return { tempo: { ...tempoAt(segments, roomNow() + 60_000) }, music: { bpm, mood, section, picks, nextBreakdownAt } };
  }

  /** What the organizer screen shows of the music: the latest analysis, and when it arrived. */
  function musicView() {
    const { bpm, mood, section, picks, nextBreakdownAt, insight, lastAt } = music;
    return { bpm, mood, section, picks, nextBreakdownAt, insight, lastAt, timeoutMs: sourceTimeoutMs };
  }

  /** If the beat laptop has gone quiet, ease every phone into a calm glow. */
  function checkSource() {
    if (!music.seen || sourceCalm) return;
    if (roomNow() - music.lastAt > sourceTimeoutMs) {
      startCalm(`calm-source-${++cueCount}`);
      sourceCalm = cues.at(-1);
    }
  }

  /** Play a showpiece (or any show-driven effect) at a given time. */
  function playShowpiece({ id, fx, at, dur, p }) {
    return addCue({ id: id ?? `show-${++cueCount}`, fx, at, dur, p: { ...p } });
  }

  /**
   * Play a moving crowd pattern (patterns.mjs): the whole crowd goes dark, and each
   * area lights when the pattern passes over it, in time with the beat at `at`.
   */
  function playPattern({ id, fx, at, dur, p }, piece) {
    const base = addCue({ id: id ?? `show-${++cueCount}`, fx: "pattern", at, dur, p: { color: "#000000", label: p?.label ?? piece.label, ...(piece.brand ? { brand: piece.brand } : {}) } });
    const ms = beatMs(tempoAt(segments, at));
    // calm mode keeps it dim, as it does every other light
    const calm = Boolean(operatorCalm || sourceCalm);
    const opts = { at, dur, beatMs: ms, brightness: piece.brightness * (calm ? 0.4 : 1) };
    // on a venue with a grid, every square lights on its own (phones placed by location know their square)
    const grid = typeof venue.publicVenue === "function" ? venue.publicVenue() : null;
    if (grid && Number.isInteger(grid.rows) && Number.isInteger(grid.cols) && Array.isArray(grid.cells) && grid.rows * grid.cols > 9) {
      const squares = [];
      for (let r = 0; r < grid.rows; r += 1) for (let c = 0; c < grid.cols; c += 1) {
        if (grid.cells[r]?.[c] != null) squares.push({ id: `${r},${c}`, rc: [r, c], map: { x: (c + 0.5) / grid.cols, y: (r + 0.5) / grid.rows } });
      }
      // squares lit the same way at the same moment share one cue
      const same = new Map();
      for (const l of limitFlashes(areaCues(piece.moves, squares, opts), MAX_FLASH_HZ)) {
        const key = `${l.at}|${l.dur}|${l.color}`;
        if (!same.has(key)) same.set(key, { at: l.at, dur: l.dur, color: l.color, squares: [] });
        same.get(key).squares.push(squares.find((q) => q.id === l.area).rc);
      }
      [...same.values()].forEach((g, i) => addCue({ id: `${base.id}-sq-${i}`, fx: "pattern", at: g.at, dur: g.dur, squares: g.squares, p: { color: g.color } }));
      return base;
    }
    const lights = limitFlashes(areaCues(piece.moves, venue.areas(), opts), MAX_FLASH_HZ);
    lights.forEach((l, i) => addCue({ id: `${base.id}-${l.area}-${i}`, fx: "pattern", at: l.at, dur: l.dur, areas: [l.area], p: { color: l.color } }));
    return base;
  }

  /** While a vote is open, each area glows in the colour it is leaning toward. */
  function showLean({ pollId, until, areas }) {
    const now = roomNow();
    for (const [area, option] of Object.entries(areas)) {
      if (!venue.area(area)) continue;
      addCue({ id: `glow-${pollId}-${area}`, fx: "glow", at: now, dur: Math.max(0, until - now), areas: [area], p: { color: option.color } });
    }
  }

  /** The areas changed: drop areas that are gone, and tell everyone (phones look for their area again). */
  function venueChanged() {
    for (const d of devices.values()) {
      if (d.area && !venue.area(d.area)) d.area = null;
      d.square = null; // the grid changed: phones placed by location send their new square
    }
    broadcast({ t: "venue", id: venue.activeId() });
    announceClients();
  }

  /** Where a phone is: its square (placed by location) and the zone that holds it, or just a zone. */
  function resolvePlace(msg) {
    if (msg.square !== undefined && msg.square !== null) {
      const area = venue.squareArea(msg.square);
      if (area === undefined) throw new RoomError(`Unknown square: ${JSON.stringify(msg.square)}`);
      return { area, square: [msg.square[0], msg.square[1]] };
    }
    return { area: venueCall(() => venue.resolve({ areaId: msg.areaId, zone: msg.zone })), square: null };
  }

  /** Join or rejoin a phone; returns its device and the welcome payload. */
  function join(msg) {
    let device = typeof msg.deviceId === "string" ? devices.get(msg.deviceId) : undefined;
    let deviceId = msg.deviceId;
    if (!device) {
      const { area, square } = resolvePlace(msg);
      deviceId = newId();
      device = { cid: `c_${++pixels}`, pixel: pixels, area, square, lastSeen: Number.NEGATIVE_INFINITY };
      devices.set(deviceId, device);
    }
    const welcome = {
      t: "welcome",
      cid: device.cid,
      deviceId,
      pixel: device.pixel,
      area: device.area,
      square: device.square ? [...device.square] : null,
      delayMs: delayOf(device.area),
      ...coordinates(device.cid, device.area),
      roomTime: roomNow(),
      tempo: tempo(),
      tempos: segments.map((s) => ({ ...s })),
      cues: activeCues(device),
      calm: Boolean(operatorCalm || sourceCalm),
      operatorColor,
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
    announceClients();
  }

  function touch(deviceId) {
    const d = typeof deviceId === "string" ? devices.get(deviceId) : undefined;
    if (d) d.lastSeen = roomNow();
    return d;
  }

  function moveDevice(device, msg) {
    Object.assign(device, resolvePlace(msg));
    announceClients();
    return { area: device.area, square: device.square ? [...device.square] : null, delayMs: delayOf(device.area) };
  }

  /** Everything a polling phone needs: beat grid, its cues, and beat fades ahead. */
  function showState(device) {
    const now = roomNow();
    return {
      roomTime: now,
      tempo: tempo(),
      tempos: segments.map((s) => ({ ...s })),
      cues: activeCues(device ?? null),
      beats: upcomingBeats(now, now + SHOW_POLL_MS + lead),
      calm: Boolean(operatorCalm || sourceCalm),
      operatorColor,
      cfg: { maxFlashHz: MAX_FLASH_HZ, leadMs: lead, pollMs: SHOW_POLL_MS },
      seq,
    };
  }

  function handleStage(conn, msg) {
    switch (msg.t) {
      case "cue.fire": return fireCue(msg);
      case "operator.color.reset": return resetOperatorColor();
      case "tempo.follow": return followMusicTempo();
      case "blackout": return blackout();
      case "tempo.set": return setTempo(msg.bpm);
      case "calm.set": return setCalm(Boolean(msg.on));
      case "tap": return tap(msg.at ?? roomNow());
      case "room.state": return send(conn, roomState());
      case "analysis": return receiveAnalysis(msg);
      default: throw new RoomError("Unsupported stage command.");
    }
  }

  function handleFan(conn, msg) {
    switch (msg.t) {
      case "hello": return hello(conn, msg);
      case "area.set": {
        if (!conn.device) throw new RoomError("Send hello before other fan messages.");
        return moveDevice(conn.device, msg);
      }
      case "telemetry": return undefined;
      default:
        if (["cue.fire", "operator.color.reset", "blackout", "tempo.set", "tempo.follow", "calm.set", "tap", "analysis"].includes(msg.t)) throw new RoomError("Only the stage can do that.");
        throw new RoomError("Unsupported message.");
    }
  }

  return {
    roomNow,
    tempo,
    tempoAt: (t) => ({ ...tempoAt(segments, t) }),
    cues: () => activeCues(),
    roomState,
    venue,
    addConnection(conn) {
      connections.add(conn);
      if (conn.role === "stage") send(conn, roomState());
    },
    removeConnection(conn) {
      if (connections.delete(conn) && conn.role === "fan" && conn.device) announceClients();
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
      announceClients();
      const { t, ...body } = welcome;
      return body;
    },
    /** Change a phone's area; null if the device id is unknown. */
    setArea(deviceId, msg) {
      const d = touch(deviceId);
      return d ? moveDevice(d, msg ?? {}) : null;
    },
    areaOf: (deviceId) => (typeof deviceId === "string" ? devices.get(deviceId)?.area ?? null : null),
    setAreas(list) {
      const areas = venueCall(() => venue.setAreas(list));
      venueChanged();
      return areas;
    },
    venues: () => ({ activeId: venue.activeId(), venues: venue.venues() }),
    /** Save a venue; when it is the one in use, phones hear about the new areas. */
    saveVenue(input, id) {
      const saved = venueCall(() => venue.saveVenue(input, id));
      if (saved.id === venue.activeId()) venueChanged();
      return saved;
    },
    deleteVenue: (id) => venueCall(() => venue.deleteVenue(id)),
    /** Use another venue: phones whose area is gone lose it and are told to find their area again. */
    activateVenue(id) {
      venueCall(() => venue.activate(id));
      venueChanged();
      return venue.publicVenue();
    },
    showState(deviceId) {
      return showState(touch(deviceId));
    },
    fireCue,
    blackout,
    setTempo,
    setCalm,
    tap,
    applyAnalysis,
    receiveAnalysis,
    checkSource,
    music: () => ({ bpm: music.bpm, mood: music.mood, section: music.section, picks: music.picks, nextBreakdownAt: music.nextBreakdownAt, feelings: music.insight?.feelings ?? null }),
    nextPhraseAtOrAfter,
    phraseMs: (at) => barMs(tempoAt(segments, at)) * PHRASE_BARS,
    playShowpiece,
    playPattern,
    showLean,
    heartbeat() {
      broadcast({ t: "heartbeat", roomTime: roomNow() });
    },
    get size() { return connections.size; },
  };
}
