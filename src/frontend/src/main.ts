import "./style.css";
import { ClockSync } from "./clock-sync";
import { isPhoneDevice } from "./device";

if (window.location.pathname === "/stage" || window.location.pathname === "/stage/") {
  void import("./stage");
}
// the organizer screen is a page of its own (organizer.html, a second Vite page)
if (window.location.pathname === "/organizer" || window.location.pathname === "/organizer/") {
  window.location.replace(`/organizer.html${window.location.search}`);
}
// so is the page where an invited brand designs its showpieces (brand.html)
if (window.location.pathname === "/brand" || window.location.pathname === "/brand/") {
  window.location.replace(`/brand.html${window.location.search}`);
}

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("App root not found");

document.documentElement.dataset.deviceType = isPhoneDevice() ? "phone" : "desktop";

type Column = "Left" | "Center" | "Right";
type Row = "Front" | "Middle" | "Back";
type Screen = "join" | "ready" | "show";
type ShowPhase = "loading" | "waiting" | "poll" | "pulse" | "error";

interface PollOption {
  label: string;
  color: string;
  speed: number;
  brand?: string; // a brand's showpiece: fans see "by <brand>"
}

interface PollData {
  pollId: string;
  question: string;
  options: PollOption[];
  counts: number[];
  closesAt: number;
  remainingMs: number;
  receivedAt: number;
  status: "open" | "closing" | "closed";
  winnerIndex: number | null;
  myVoteIndex: number | null;
}

interface RoomCue {
  id: string;
  at: number;
  dur: number;
  fx: string;
  p: { color?: string; colors?: string[]; hz?: number; speed?: number; intensity?: number; showpiece?: boolean };
}

interface VenueArea {
  id: string;
  name: string;
  outline: { lat: number; lng: number }[] | null;
  map: { x: number; y: number };
}

interface TempoSegment {
  bpm: number;
  b0: number;
  bpb: number;
}

const state = {
  screen: "join" as Screen,
  phase: "loading" as ShowPhase,
  column: "Center" as Column,
  row: "Middle" as Row,
  areaId: null as string | null,
  locationMessage: "Location is optional. Only the matched area is shared; you can choose a spot manually.",
  calm: true,
  operatorColor: null as string | null,
  bpm: 120,
  tempos: [] as TempoSegment[],
  pixel: 347,
  wakeLock: null as WakeLockSentinel | null,
  poll: null as PollData | null,
  pollVisible: true,
  voteBusy: false,
  statusBusy: false,
  error: "",
  pulseBeats: 1,
  winnerLabel: "",
  roomSocket: null as WebSocket | null,
  clockSync: null as ClockSync | null,
  cues: [] as RoomCue[],
};

const palette = {
  night: "#1E1B2E",
  plum: "#3A2F5B",
  dusk: "#5B4B8A",
  mist: "#F5F0FF",
  pink: "#FF7AC6",
  sky: "#6FD3FF",
  mint: "#7CF5C4",
  lemon: "#FFE66D",
  peach: "#FFB38A",
};

const pulseDurationMs = 8_000;
const voterIdKey = "foxlight-voter-id";

let pollTimer: number | undefined;
let pollRetryTimer: number | undefined;
let pulseTimer: number | undefined;
let reconnectTimer: number | undefined;
let readyTimer: number | undefined;

function getVoterId() {
  let voterId = window.localStorage.getItem(voterIdKey);
  if (!voterId) {
    voterId = createVoterId();
    window.localStorage.setItem(voterIdKey, voterId);
  }
  return voterId;
}

function createVoterId() {
  const browserCrypto = typeof crypto === "undefined" ? undefined : crypto;
  if (browserCrypto && typeof browserCrypto.randomUUID === "function") return browserCrypto.randomUUID();

  const bytes = new Uint8Array(16);
  if (browserCrypto && typeof browserCrypto.getRandomValues === "function") {
    browserCrypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function renderJoin() {
  app!.innerHTML = `
    <main class="join-screen">
      <section class="join-card" aria-labelledby="join-title">
        <header class="brand">
          <img class="brand-mascot" src="/val.svg" alt="Val, the FoxLight mascot" />
          <div>
            <p class="eyebrow"><span class="brand-mark" aria-hidden="true">F</span>FoxLight</p>
            <h1 id="join-title">Turn your phone into a light</h1>
          </div>
        </header>
        ${document.documentElement.dataset.deviceType === "phone" ? "" : `<p class="subtitle">Pick where you're standing so your phone becomes one pixel of the show.</p>`}
  
        <div class="picker" aria-label="Choose your seat zone">
          <div class="picker-heading">
            <span>Choose your spot</span>
            <button class="secondary-button" id="skip-seat" type="button">Skip</button>
          </div>
          <button class="secondary-button location-button" id="use-location" type="button">Use my location</button>
          <p class="picker-hint" id="location-status" role="status">${escapeHtml(state.locationMessage)}</p>
          <p class="picker-hint">Tap a square. The mint dot shows your selected spot.</p>
          <div class="seat-map">
            <div class="seat-axis" aria-hidden="true">
              <span>Front</span><span>Middle</span><span>Back</span>
            </div>
            <div class="seat-map-area">
              <div class="stage-edge" aria-hidden="true"><span>STAGE</span></div>
              <div class="seat-grid" role="radiogroup" aria-label="Seat position">
                ${(["Front", "Middle", "Back"] as Row[]).map((row) =>
                  (["Left", "Center", "Right"] as Column[]).map((column) => `
                <button
                  class="seat ${state.column === column && state.row === row ? "selected" : ""}"
                  type="button"
                  role="radio"
                  aria-checked="${state.column === column && state.row === row}"
                  data-column="${column}"
                  data-row="${row}"
                  aria-label="${column}, ${row}"
                >
                  ${state.column === column && state.row === row ? '<span class="seat-dot" aria-hidden="true"></span>' : ""}
                </button>
              `).join("")
                ).join("")}
              </div>
              <div class="column-labels" aria-hidden="true">
                <span>Left</span><span>Center</span><span>Right</span>
              </div>
            </div>
          </div>
        </div>

        <aside class="join-options">
          <div class="notice">
            <span class="notice-icon" aria-hidden="true">i</span>
            <p>The stage operator controls calm mode. The show uses smooth light fades; skip it if you are sensitive to changing light.</p>
          </div>

          <button class="join-button" id="join-button" type="button">
            <span>Join the show</span>
            <span aria-hidden="true">→</span>
          </button>
          ${state.error ? `<p class="join-error" role="alert">${escapeHtml(state.error)}</p>` : ""}
        </aside>
      </section>
    </main>
  `;

  document.querySelectorAll<HTMLButtonElement>("[data-column]").forEach((button) => {
    button.addEventListener("click", () => {
      state.column = button.dataset.column as Column;
      state.row = button.dataset.row as Row;
      state.areaId = null;
      state.locationMessage = "Using your manually selected spot.";
      renderJoin();
    });
  });

  document.querySelector("#skip-seat")?.addEventListener("click", () => {
    state.column = "Center";
    state.row = "Middle";
    state.areaId = null;
    state.locationMessage = "Using the center spot.";
    renderJoin();
  });

  document.querySelector("#use-location")?.addEventListener("click", () => {
    void locateArea();
  });

  document.querySelector("#join-button")?.addEventListener("click", joinShow);
}

async function locateArea() {
  const button = document.querySelector<HTMLButtonElement>("#use-location");
  const status = document.querySelector<HTMLElement>("#location-status");
  const pickerButtons = document.querySelectorAll<HTMLButtonElement>("#skip-seat, [data-column], #join-button");
  if (button) button.disabled = true;
  pickerButtons.forEach((pickerButton) => { pickerButton.disabled = true; });
  if (status) status.textContent = "Finding your area…";
  try {
    const position = await currentPosition();
    const response = await fetch("/api/venue");
    const payload: unknown = await response.json();
    if (!response.ok) {
      const message = isRecord(payload) && typeof payload.error === "string" ? payload.error : `Venue request failed (${response.status}).`;
      throw new Error(message);
    }
    const areas = readVenueAreas(payload);
    const area = areas.find((candidate) => candidate.outline
      && containsLocation(position.coords.latitude, position.coords.longitude, candidate.outline));
    if (!area) {
      state.areaId = null;
      state.locationMessage = "No drawn area contains this location. Choose a spot manually.";
    } else {
      state.areaId = area.id;
      state.column = area.map.x < 1 / 3 ? "Left" : area.map.x > 2 / 3 ? "Right" : "Center";
      state.row = area.map.y < 1 / 3 ? "Front" : area.map.y > 2 / 3 ? "Back" : "Middle";
      state.locationMessage = `Matched ${area.name}. Only this area ID will be sent.`;
    }
  } catch (error) {
    state.areaId = null;
    state.locationMessage = `${error instanceof Error ? error.message : "Location could not be determined."} Choose a spot manually instead.`;
  } finally {
    if (status) status.textContent = state.locationMessage;
    if (button) button.disabled = false;
    pickerButtons.forEach((pickerButton) => { pickerButton.disabled = false; });
  }
}

function currentPosition(): Promise<GeolocationPosition> {
  if (!navigator.geolocation) return Promise.reject(new Error("Location is unavailable in this browser."));
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, (error) => {
      const message = error.code === error.PERMISSION_DENIED ? "Location permission was denied."
        : error.code === error.POSITION_UNAVAILABLE ? "Your location is unavailable."
          : "Location lookup timed out.";
      reject(new Error(message));
    }, { enableHighAccuracy: false, maximumAge: 30_000, timeout: 10_000 });
  });
}

function readVenueAreas(value: unknown): VenueArea[] {
  if (!isRecord(value) || !Array.isArray(value.areas)) throw new Error("The venue API returned invalid areas.");
  const areas: VenueArea[] = [];
  for (const area of value.areas) {
    if (!isRecord(area) || typeof area.id !== "string" || typeof area.name !== "string"
      || !isRecord(area.map) || typeof area.map.x !== "number" || !Number.isFinite(area.map.x)
      || typeof area.map.y !== "number" || !Number.isFinite(area.map.y)) {
      throw new Error("The venue API returned an invalid area.");
    }
    let outline: VenueArea["outline"] = null;
    if (area.outline !== null) {
      if (!Array.isArray(area.outline) || area.outline.length < 3) {
        throw new Error(`Area ${area.name} has an invalid outline.`);
      }
      const points: { lat: number; lng: number }[] = [];
      for (const point of area.outline) {
        if (!isVenuePoint(point)) throw new Error(`Area ${area.name} has an invalid outline.`);
        points.push({ lat: point.lat, lng: point.lng });
      }
      outline = points;
    }
    areas.push({ id: area.id, name: area.name, outline, map: { x: area.map.x, y: area.map.y } });
  }
  if (areas.length === 0 || !areas.some((area) => area.outline)) {
    throw new Error("No mapped area outlines are configured.");
  }
  return areas;
}

function containsLocation(lat: number, lng: number, outline: { lat: number; lng: number }[]) {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i, i += 1) {
    const current = outline[i];
    const previous = outline[j];
    const cross = (lng - current.lng) * (previous.lat - current.lat)
      - (lat - current.lat) * (previous.lng - current.lng);
    if (Math.abs(cross) < 1e-10
      && lng >= Math.min(current.lng, previous.lng) && lng <= Math.max(current.lng, previous.lng)
      && lat >= Math.min(current.lat, previous.lat) && lat <= Math.max(current.lat, previous.lat)) return true;
    const crosses = (current.lat > lat) !== (previous.lat > lat)
      && lng < ((previous.lng - current.lng) * (lat - current.lat)) / (previous.lat - current.lat) + current.lng;
    if (crosses) inside = !inside;
  }
  return inside;
}

function isVenuePoint(value: unknown): value is { lat: number; lng: number } {
  return isRecord(value)
    && typeof value.lat === "number" && Number.isFinite(value.lat) && Math.abs(value.lat) <= 90
    && typeof value.lng === "number" && Number.isFinite(value.lng) && Math.abs(value.lng) <= 180;
}

async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator) {
      state.wakeLock = await navigator.wakeLock.request("screen");
    }
  } catch {
    // The join copy provides the Auto-Lock fallback.
  }
}

async function joinShow() {
  void requestWakeLock();

  try {
    if (document.documentElement.requestFullscreen && /Android/i.test(navigator.userAgent)) {
      await document.documentElement.requestFullscreen();
    }
  } catch {
    // Fullscreen is optional on unsupported browsers.
  }

  try {
    await connectToRoom();
  } catch (error) {
    state.error = error instanceof Error ? error.message : "Could not connect to the show.";
    renderJoin();
    return;
  }

  state.error = "";
  state.phase = "poll";
  state.screen = "ready";
  renderReady();
  scheduleReadyTransition();
}

function renderReady() {
  app!.innerHTML = `
    <main class="ready-screen">
      ${renderShowMenu()}
      <section class="ready-card">
        <img class="ready-mascot" src="/val.svg" alt="" />
        <div class="ready-ring" role="img" aria-label="Your assigned pixel ${state.pixel}">
          <span>Your pixel</span>
          <strong>#${state.pixel}</strong>
        </div>
        <h1>You're in!</h1>
        <div class="ready-status">
          <span class="connection-pill" role="status"><i class="connection-dot" aria-hidden="true"></i><span id="connection-label">Connected · Waiting for cue</span></span>
          <span class="calm-status-pill">Calm mode: <span class="calm-state">${state.calm ? "On" : "Off"}</span></span>
        </div>
        <ul class="ready-tips">
          <li><span aria-hidden="true">01</span>Keep this page open</li>
          <li><span aria-hidden="true">02</span>Keep your screen bright</li>
          <li><span aria-hidden="true">03</span>Hold it up when Val says so</li>
        </ul>
      </section>
    </main>
  `;
  attachShowMenu();
}

function renderShow() {
  app!.innerHTML = `
    <main class="show-screen">
      <canvas id="light-canvas" aria-hidden="true"></canvas>
      <div id="poll-root"></div>
      <button class="reopen-poll" id="reopen-poll" type="button" hidden>Vote now</button>
      <p class="phase-message" id="phase-message" role="status" aria-live="polite"></p>
      <button class="retry-poll" id="retry-poll" type="button" hidden>Retry</button>
      <div class="show-topbar">${renderShowMenu()}</div>
    </main>
  `;

  startLightCanvas();
  updatePollUI();
  attachShowMenu();

  document.querySelector("#reopen-poll")?.addEventListener("click", () => {
    state.pollVisible = true;
    updatePollUI();
  });

  document.querySelector("#retry-poll")?.addEventListener("click", () => {
    void initializePoll();
  });

  void initializePoll();
}

function renderShowMenu() {
  return `
    <button class="menu-button" id="menu-button" type="button" aria-label="Show options" title="Show options" aria-expanded="false">•••</button>
    <aside class="quick-menu" id="quick-menu" aria-label="Show options" hidden>
      <div class="menu-seat-picker">
        <span class="menu-seat-title">Change your spot</span>
        <div class="menu-seat-grid">
          ${(["Front", "Middle", "Back"] as Row[]).map((row) =>
            (["Left", "Center", "Right"] as Column[]).map((column) => `
              <button
                class="menu-seat-button ${state.column === column && state.row === row ? "selected" : ""}"
                type="button"
                data-menu-column="${column}"
                data-menu-row="${row}"
                aria-label="${column}, ${row}"
                aria-pressed="${state.column === column && state.row === row}"
              >${column}<small>${row}</small></button>
            `).join("")
          ).join("")}
        </div>
      </div>
      <button id="leave-button" type="button">Leave show</button>
    </aside>
  `;
}

function attachShowMenu() {
  const menuButton = document.querySelector<HTMLButtonElement>("#menu-button");
  const quickMenu = document.querySelector<HTMLElement>("#quick-menu");
  menuButton?.addEventListener("click", () => {
    if (!quickMenu || !menuButton) return;
    quickMenu.hidden = !quickMenu.hidden;
    menuButton.setAttribute("aria-expanded", String(!quickMenu.hidden));
    if (state.screen === "ready") {
      if (quickMenu.hidden) scheduleReadyTransition();
      else {
        window.clearTimeout(readyTimer);
        readyTimer = undefined;
      }
    }
  });

  document.querySelectorAll<HTMLButtonElement>("[data-menu-column]").forEach((button) => {
    button.addEventListener("click", () => {
      const column = button.dataset.menuColumn as Column;
      const row = button.dataset.menuRow as Row;
      void changeSpot(column, row);
    });
  });

  document.querySelector("#leave-button")?.addEventListener("click", leaveShow);
}

function scheduleReadyTransition() {
  window.clearTimeout(readyTimer);
  readyTimer = window.setTimeout(() => {
    readyTimer = undefined;
    if (state.screen !== "ready") return;
    state.screen = "show";
    renderShow();
  }, 900);
}

function setCalmState(enabled: boolean) {
  state.calm = enabled;
  document.querySelectorAll<HTMLElement>(".calm-state").forEach((label) => {
    label.textContent = enabled ? "On" : "Off";
  });
}

async function changeSpot(column: Column, row: Row) {
  const menu = document.querySelector<HTMLElement>("#quick-menu");
  const menuButton = document.querySelector<HTMLButtonElement>("#menu-button");
  if (menu) menu.hidden = true;
  menuButton?.setAttribute("aria-expanded", "false");
  if (state.column === column && state.row === row && !state.areaId) {
    updateMenuSeatSelection();
    if (state.screen === "ready") scheduleReadyTransition();
    return;
  }

  state.column = column;
  state.row = row;
  state.areaId = null;
  state.locationMessage = "Using your manually selected spot.";
  const previousSocket = state.roomSocket;
  state.clockSync?.close();
  state.clockSync = null;
  state.roomSocket = null;
  previousSocket?.close();
  updateReadyConnection(false);
  updateMenuSeatSelection();

  try {
    await connectToRoom();
    updateReadyConnection(true);
    if (state.screen === "ready") {
      renderReady();
      scheduleReadyTransition();
    } else {
      updateMenuSeatSelection();
      updatePollUI();
    }
  } catch (error) {
    state.error = error instanceof Error ? error.message : "Could not update your spot.";
    updateReadyConnection(false, state.error);
    if (state.screen === "show") updatePollUI();
    if (state.screen === "ready") scheduleReadyTransition();
  }
}

function updateMenuSeatSelection() {
  document.querySelectorAll<HTMLButtonElement>("[data-menu-column]").forEach((button) => {
    const selected = button.dataset.menuColumn === state.column && button.dataset.menuRow === state.row;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
}

function updateReadyConnection(connected: boolean, message?: string) {
  const label = document.querySelector<HTMLElement>("#connection-label");
  const dot = document.querySelector<HTMLElement>(".connection-dot");
  if (label) label.textContent = message ?? (connected ? "Connected · Waiting for cue" : "Reconnecting…");
  dot?.classList.toggle("offline", !connected);
}

function leaveShow() {
  window.clearInterval(pollTimer);
  window.clearTimeout(pollRetryTimer);
  window.clearTimeout(pulseTimer);
  window.clearTimeout(reconnectTimer);
  window.clearTimeout(readyTimer);
  reconnectTimer = undefined;
  pollRetryTimer = undefined;
  readyTimer = undefined;
  state.screen = "join";
  state.clockSync?.close();
  const socket = state.roomSocket;
  state.clockSync = null;
  state.roomSocket = null;
  socket?.close();
  document.documentElement.style.background = palette.night;
  document.body.style.background = palette.night;
  renderJoin();
}

async function connectToRoom() {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${protocol}//${location.host}/ws`);
  const clock = new ClockSync(socket);
  state.roomSocket = socket;
  state.clockSync = clock;

  const opened = new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error("Timed out connecting to the show.")), 5_000);
    socket.addEventListener("open", () => {
      window.clearTimeout(timeout);
      resolve();
    }, { once: true });
    socket.addEventListener("error", () => {
      window.clearTimeout(timeout);
      reject(new Error("Could not connect to the show server."));
    }, { once: true });
  });
  try {
    await opened;
  } catch (error) {
    clock.close();
    socket.close();
    if (state.roomSocket === socket) state.roomSocket = null;
    if (state.screen !== "join") scheduleRoomReconnect();
    throw error;
  }
  socket.send(JSON.stringify({
    t: "hello",
    zone: {
      c: state.column === "Left" ? "L" : state.column === "Right" ? "R" : "C",
      r: state.row === "Front" ? "F" : state.row === "Back" ? "B" : "M",
    },
    ...(state.areaId ? { areaId: state.areaId } : {}),
  }));

  const welcomed = new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error("The room did not send a welcome message.")), 3_500);
    const onMessage = (event: MessageEvent) => {
      const message = parseRoomMessage(event.data);
      if (message?.t === "welcome") {
        window.clearTimeout(timeout);
        socket.removeEventListener("message", onMessage);
        resolve();
      }
    };
    socket.addEventListener("message", onMessage);
  });
  socket.addEventListener("message", onRoomMessage);
  socket.addEventListener("close", () => onRoomClose(socket));

  try {
    await Promise.all([welcomed, clock.synchronize()]);
    state.error = "";
    updateReadyConnection(true);
    if (state.screen === "show") updatePollUI();
  } catch (error) {
    clock.close();
    socket.close();
    if (state.roomSocket === socket) state.roomSocket = null;
    if (state.screen !== "join") scheduleRoomReconnect();
    throw error;
  }
}

function onRoomMessage(event: MessageEvent) {
  const message = parseRoomMessage(event.data);
  if (!message) return;

  if (message.t === "welcome") {
    if (typeof message.pixel === "number" && Number.isInteger(message.pixel)) state.pixel = message.pixel;
    state.operatorColor = isHexColor(message.operatorColor) ? message.operatorColor : null;
    if (isRecord(message.tempo) && typeof message.tempo.bpm === "number"
      && Number.isFinite(message.tempo.bpm) && message.tempo.bpm > 0) {
      state.bpm = message.tempo.bpm;
    }
    if (Array.isArray(message.tempos)) state.tempos = message.tempos.filter(isTempoSegment);
    if (Array.isArray(message.cues)) state.cues = message.cues.filter(isRoomCue);
    if (typeof message.calm === "boolean") setCalmState(message.calm);
    else setCalmState(state.cues.some((cue) => cue.fx === "calm"));
  } else if (message.t === "cue" && isRoomCue(message)) {
    const now = state.clockSync?.roomNow() ?? performance.now();
    state.cues = [...state.cues.filter((cue) => cue.id !== message.id && cue.at + cue.dur >= now), message];
    if (message.fx === "calm") {
      setCalmState(state.cues.some((cue) => cue.fx === "calm" && cue.at <= now && now < cue.at + cue.dur));
    }
  } else if (message.t === "tempo" && isTempoSegment(message)) {
    state.bpm = message.bpm;
    const now = state.clockSync?.roomNow() ?? performance.now();
    state.tempos = [...state.tempos.filter((segment) => segment.b0 <= now), message];
  } else if (message.t === "operator.color" && isHexColor(message.color)) {
    state.operatorColor = message.color;
  } else if (message.t === "operator.color.reset") {
    state.operatorColor = null;
    state.cues = state.cues.filter((cue) => cue.fx !== "pulse" && cue.fx !== "strobe");
  } else if (message.t === "error" && typeof message.error === "string") {
    state.error = message.error;
    if (state.screen === "show") updatePollUI();
  }
}

function onRoomClose(socket: WebSocket) {
  if (state.roomSocket !== socket) return;
  state.clockSync?.close();
  if (socket.readyState === WebSocket.CLOSED) {
    state.roomSocket = null;
    if (state.screen !== "join") {
      setCalmState(true);
      state.error = "Connection lost. Reconnecting…";
      updateReadyConnection(false);
      updatePollUI();
    }
    scheduleRoomReconnect();
  }
}

function scheduleRoomReconnect() {
  if (state.screen === "join" || reconnectTimer !== undefined) return;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = undefined;
    if (state.screen === "join" || state.roomSocket) return;
    void connectToRoom().catch((error: unknown) => {
      state.error = error instanceof Error ? error.message : "Could not reconnect to the show.";
      updatePollUI();
      scheduleRoomReconnect();
    });
  }, 500 + Math.random() * 1_000);
}

function parseRoomMessage(data: unknown): Record<string, unknown> | null {
  try {
    const message: unknown = JSON.parse(String(data));
    return isRecord(message) && typeof message.t === "string" ? message : null;
  } catch {
    return null;
  }
}

function isRoomCue(value: unknown): value is RoomCue {
  return isRecord(value)
    && typeof value.id === "string"
    && typeof value.at === "number"
    && typeof value.dur === "number"
    && typeof value.fx === "string"
    && isRecord(value.p)
    && (value.fx === "blackout" || (typeof value.p.color === "string" && /^#[\da-f]{6}$/i.test(value.p.color)))
    && (value.p.hz === undefined || (typeof value.p.hz === "number" && Number.isFinite(value.p.hz) && value.p.hz > 0 && value.p.hz <= 2))
    && (value.p.speed === undefined || (typeof value.p.speed === "number" && Number.isFinite(value.p.speed) && value.p.speed >= 0 && value.p.speed <= 1))
    && (value.p.intensity === undefined || (typeof value.p.intensity === "number" && Number.isFinite(value.p.intensity) && value.p.intensity >= 0 && value.p.intensity <= 1))
    && (value.p.colors === undefined
      || (Array.isArray(value.p.colors) && value.p.colors.length >= 2 && value.p.colors.length <= 5
        && value.p.colors.every((color) => typeof color === "string" && /^#[\da-f]{6}$/i.test(color))));
}

function isTempoSegment(value: unknown): value is TempoSegment {
  return isRecord(value)
    && typeof value.bpm === "number" && Number.isFinite(value.bpm) && value.bpm > 0
    && typeof value.b0 === "number" && Number.isFinite(value.b0)
    && typeof value.bpb === "number" && Number.isFinite(value.bpb) && value.bpb > 0;
}

function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
}

function scaleFromBlack(color: string, intensity: number) {
  const scale = Math.max(0, Math.min(1, intensity));
  const channels = [1, 3, 5].map((offset) => Math.round(Number.parseInt(color.slice(offset, offset + 2), 16) * scale));
  return `rgb(${channels[0]}, ${channels[1]}, ${channels[2]})`;
}

function renderPoll() {
  const poll = state.poll;
  if (!poll) return "";
  const remainingMs = Math.max(0, poll.remainingMs - (performance.now() - poll.receivedAt));
  const total = poll.counts.reduce((sum, count) => sum + count, 0);
  const votingOpen = poll.status === "open" && remainingMs > 0;

  return `
    <section class="poll-card" aria-labelledby="poll-title">
      <div class="poll-topline">
        <img src="/val.svg" alt="" />
        <div>
          <span class="poll-eyebrow"><i class="live-dot" aria-hidden="true"></i>Val asks · ${votingOpen ? "Vote for the pulse rhythm" : "Closing"}</span>
          <h2 id="poll-title">${escapeHtml(poll.question)}</h2>
        </div>
        <time
          class="poll-timer"
          id="poll-countdown"
          aria-label="${Math.ceil(remainingMs / 1000)} seconds remaining"
          style="--timer-progress:${Math.max(0, Math.min(100, (remainingMs / 15_000) * 100))}%"
        ><span id="poll-countdown-value">${Math.ceil(remainingMs / 1000)}s</span></time>
      </div>
      <div class="poll-options">
        ${poll.options.map((option, index) => {
          const count = poll.counts[index] ?? 0;
          const percent = total === 0 ? 0 : Math.round((count / total) * 100);
          const selected = poll.myVoteIndex === index;
          return `
            <button class="poll-option ${selected ? "selected" : ""}" type="button" data-option="${index}" aria-pressed="${selected}" style="--option-color:${option.color}" ${!votingOpen || state.voteBusy ? "disabled" : ""}>
              <span class="option-fill" style="width:${percent}%; background:${option.color}"></span>
              <span class="option-copy">
                <span class="option-label">${escapeHtml(option.label)}</span>
                ${option.brand ? `<span class="poll-brand">by ${escapeHtml(option.brand)}</span>` : ""}
                <span class="poll-rhythm">${pulseRhythmLabel(option.speed)}</span>
              </span>
              <span class="vote-check" aria-hidden="true">${selected ? "✓" : ""}</span>
              <strong>${percent}%</strong>
            </button>
          `;
        }).join("")}
      </div>
      <p class="poll-hint">${poll.myVoteIndex === null ? "Choose a rhythm. Your screen will pulse when voting ends." : "Vote saved. Reopen this panel to change your vote before it closes."}</p>
      ${state.error ? `<p class="poll-error" role="alert">${escapeHtml(state.error)}</p>` : ""}
      <button class="hide-poll" id="hide-poll" type="button">Hide voting</button>
    </section>
  `;
}

function updatePollUI() {
  const root = document.querySelector<HTMLElement>("#poll-root");
  if (!root) return;
  root.innerHTML = state.phase === "poll" && state.poll && state.pollVisible ? renderPoll() : "";

  const reopenButton = document.querySelector<HTMLButtonElement>("#reopen-poll");
  const savedVote = state.phase === "poll"
    && state.poll !== null
    && !state.pollVisible
    && state.poll.myVoteIndex !== null;
  if (reopenButton) {
    reopenButton.hidden = state.phase !== "poll" || state.pollVisible;
    reopenButton.textContent = state.poll?.myVoteIndex === null ? "Show voting" : "Vote again";
    reopenButton.classList.toggle("has-vote", savedVote);
  }

  const phaseMessage = document.querySelector<HTMLElement>("#phase-message");
  if (phaseMessage) {
    phaseMessage.classList.toggle("is-vote-saved", savedVote);
    if (state.phase === "waiting") phaseMessage.textContent = "";
    else if (state.phase === "loading") phaseMessage.textContent = "Preparing the next vote…";
    else if (state.phase === "pulse") phaseMessage.textContent = `The crowd chose ${state.winnerLabel}`;
    else if (state.phase === "error") phaseMessage.textContent = state.error;
    else if (state.error) phaseMessage.textContent = state.error;
    else phaseMessage.textContent = state.pollVisible
      ? ""
      : state.poll?.myVoteIndex === null ? "Voting is open." : "Your vote is saved";
  }

  const retryButton = document.querySelector<HTMLButtonElement>("#retry-poll");
  if (retryButton) retryButton.hidden = state.phase !== "error";

  root.querySelectorAll<HTMLButtonElement>("[data-option]").forEach((button) => {
    button.addEventListener("click", () => {
      void submitVote(Number(button.dataset.option));
    });
  });
  root.querySelector("#hide-poll")?.addEventListener("click", () => {
    state.pollVisible = false;
    updatePollUI();
  });
}

async function submitVote(optionIndex: number) {
  if (!state.poll || state.phase !== "poll" || state.voteBusy) return;
  state.voteBusy = true;
  state.error = "";
  updatePollUI();

  try {
    const response = await fetch("/api/poll/vote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pollId: state.poll.pollId,
        voterId: getVoterId(),
        optionIndex,
      }),
    });
    const updatedPoll = await readPollResponse(response);
    if (state.screen !== "show") return;
    state.poll = updatedPoll;
    state.pollVisible = false;
  } catch (error) {
    if (state.screen !== "show") return;
    state.error = error instanceof Error ? error.message : "Could not submit your vote.";
  } finally {
    state.voteBusy = false;
    updatePollUI();
  }
}

async function initializePoll() {
  const wasWaiting = state.phase === "waiting";
  window.clearInterval(pollTimer);
  window.clearTimeout(pollRetryTimer);
  pollRetryTimer = undefined;
  window.clearTimeout(pulseTimer);
  state.phase = wasWaiting ? "waiting" : "loading";
  state.pollVisible = true;
  state.error = "";
  updatePollUI();

  try {
    const response = await fetch("/api/poll/reinitialize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voterId: getVoterId() }),
    });
    if (state.screen !== "show") return;
    if (response.status === 404) {
      state.phase = "waiting";
      state.error = "";
      updatePollUI();
      pollRetryTimer = window.setTimeout(() => void initializePoll(), 5_000);
      return;
    }
    const poll = await readPollResponse(response);
    state.poll = poll;
    state.pollVisible = poll.myVoteIndex === null;
    state.phase = "poll";
    pollTimer = window.setInterval(() => void refreshPollStatus(), 500);
    updatePollUI();
  } catch (error) {
    if (state.screen !== "show") return;
    state.phase = "error";
    state.error = error instanceof Error ? error.message : "Could not start the poll.";
    updatePollUI();
  }
}

async function refreshPollStatus() {
  if (!state.poll || state.phase !== "poll" || state.statusBusy || state.voteBusy) return;
  state.statusBusy = true;
  try {
    const response = await fetch("/api/poll/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pollId: state.poll.pollId, voterId: getVoterId() }),
    });
    if (response.status === 404) {
      await initializePoll();
      return;
    }
    const poll = await readPollResponse(response);
    if (state.screen !== "show") return;
    const previousPoll = state.poll;
    const hadError = Boolean(state.error);
    state.poll = poll;
    state.error = "";
    if (previousPoll.myVoteIndex === null && poll.myVoteIndex !== null) {
      state.pollVisible = false;
    }
    if (poll.status === "closed" && poll.winnerIndex !== null) {
      startStrobe(poll);
    } else if (hadError
      || poll.status !== previousPoll.status
      || poll.myVoteIndex !== previousPoll.myVoteIndex
      || poll.counts.some((count, index) => count !== previousPoll.counts[index])) {
      updatePollUI();
    } else {
      updatePollCountdown();
    }
  } catch (error) {
    if (state.screen !== "show") return;
    state.error = error instanceof Error ? error.message : "Could not refresh poll status.";
    updatePollUI();
  } finally {
    state.statusBusy = false;
  }
}

function updatePollCountdown() {
  const timer = document.querySelector<HTMLElement>("#poll-countdown");
  const countdown = document.querySelector<HTMLElement>("#poll-countdown-value");
  if (!timer || !countdown || !state.poll) return;
  const remainingMs = Math.max(0, state.poll.remainingMs - (performance.now() - state.poll.receivedAt));
  countdown.textContent = `${Math.ceil(remainingMs / 1000)}s`;
  timer.setAttribute("aria-label", `${Math.ceil(remainingMs / 1000)} seconds remaining`);
  timer.style.setProperty("--timer-progress", `${Math.max(0, Math.min(100, (remainingMs / 15_000) * 100))}%`);
}

function startStrobe(poll: PollData) {
  window.clearInterval(pollTimer);
  const winnerIndex = poll.winnerIndex;
  if (winnerIndex === null) {
    state.phase = "error";
    state.error = "The poll result is missing its winning option.";
    updatePollUI();
    return;
  }
  const winner = poll.options[winnerIndex];
  if (!winner) {
    state.phase = "error";
    state.error = "The poll result did not contain a valid winning option.";
    updatePollUI();
    return;
  }

  state.pulseBeats = pulseBeatCount(winner.speed);
  state.winnerLabel = winner.label;
  state.phase = "pulse";
  updatePollUI();
  pulseTimer = window.setTimeout(() => void initializePoll(), pulseDurationMs);
}

async function readPollResponse(response: Response): Promise<PollData> {
  const payload: unknown = await response.json();
  if (!response.ok) {
    const message = isRecord(payload) && typeof payload.error === "string"
      ? payload.error
      : `Poll request failed (${response.status}).`;
    throw new Error(message);
  }
  if (!isRecord(payload)
    || typeof payload.pollId !== "string"
    || typeof payload.question !== "string"
    || !Array.isArray(payload.options)
    || !Array.isArray(payload.counts)
    || typeof payload.closesAt !== "number"
    || !Number.isFinite(payload.closesAt)
    || typeof payload.remainingMs !== "number"
    || !Number.isFinite(payload.remainingMs)
    || !["open", "closing", "closed"].includes(String(payload.status))
    || !(payload.winnerIndex === null || (typeof payload.winnerIndex === "number" && Number.isInteger(payload.winnerIndex)))
    || !(payload.myVoteIndex === null || (typeof payload.myVoteIndex === "number" && Number.isInteger(payload.myVoteIndex)))
    || (payload.status === "closed" && payload.winnerIndex === null)
    || (payload.status !== "closed" && payload.winnerIndex !== null)) {
    throw new Error("The poll API returned an invalid response.");
  }

  const options = payload.options.map((option): PollOption => {
    if (!isRecord(option)
      || typeof option.label !== "string"
      || typeof option.color !== "string"
      || !/^#[\da-f]{6}$/i.test(option.color)
      || typeof option.speed !== "number"
      || !Number.isFinite(option.speed)
      || option.speed < 0
      || option.speed > 1) {
      throw new Error("The poll API returned an invalid option.");
    }
    return {
      label: option.label,
      color: option.color,
      speed: option.speed,
      ...(typeof option.brand === "string" && option.brand ? { brand: option.brand.slice(0, 32) } : {}),
    };
  });
  if (options.length < 2 || options.length > 4
    || payload.counts.length !== options.length
    || !payload.counts.every((count) => Number.isInteger(count) && count >= 0)
    || (payload.winnerIndex !== null
      && (typeof payload.winnerIndex !== "number" || payload.winnerIndex < 0 || payload.winnerIndex >= options.length))
    || (payload.myVoteIndex !== null
      && (typeof payload.myVoteIndex !== "number" || payload.myVoteIndex < 0 || payload.myVoteIndex >= options.length))) {
    throw new Error("The poll API returned invalid poll counts.");
  }

  return {
    pollId: payload.pollId,
    question: payload.question,
    options,
    counts: payload.counts as number[],
    closesAt: payload.closesAt,
    remainingMs: Math.max(0, payload.remainingMs),
    receivedAt: performance.now(),
    status: payload.status as PollData["status"],
    winnerIndex: payload.winnerIndex as number | null,
    myVoteIndex: payload.myVoteIndex as number | null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function pulseBeatCount(speed: number) {
  if (speed >= 0.6) return 1;
  if (speed >= 0.3) return 2;
  return 4;
}

function pulseRhythmLabel(speed: number) {
  const beats = pulseBeatCount(speed);
  return beats === 1 ? "Every beat" : `Every ${beats} beats`;
}

function isCalmBeat(cueAt: number) {
  const tempo = state.tempos.filter((segment) => segment.b0 <= cueAt).at(-1) ?? state.tempos[0];
  if (!tempo) return true;
  const beatMs = 60_000 / tempo.bpm;
  const serverStride = beatMs < 500 - 1e-6 ? 2 : 1;
  const calmStride = serverStride * Math.ceil(Math.ceil(tempo.bpm / 60) / serverStride);
  const beatIndex = Math.round((cueAt - tempo.b0) / beatMs);
  return beatIndex % calmStride === 0;
}

function escapeHtml(value: string) {
  const escaped: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (character) => escaped[character] ?? character);
}

function pulseIntensity(
  roomNow: number,
  requestedBeats: number,
  maxHz: number,
  peak: number,
) {
  const tempo = state.tempos.filter((segment) => segment.b0 <= roomNow).at(-1) ?? state.tempos[0];
  const bpm = tempo?.bpm ?? state.bpm;
  const beatsPerPulse = Math.max(requestedBeats, Math.ceil(bpm / (60 * maxHz)));
  const periodMs = (60_000 / bpm) * beatsPerPulse;
  const elapsed = Math.max(0, roomNow - (tempo?.b0 ?? 0));
  const phase = (elapsed % periodMs) / periodMs;
  return peak * (0.5 - 0.5 * Math.cos(phase * Math.PI * 2));
}

/** Which pulse this is (0, 1, 2, ...), on the same grid as pulseIntensity. */
function pulseNumber(roomNow: number, requestedBeats: number, maxHz: number) {
  const tempo = state.tempos.filter((segment) => segment.b0 <= roomNow).at(-1) ?? state.tempos[0];
  const bpm = tempo?.bpm ?? state.bpm;
  const periodMs = (60_000 / bpm) * Math.max(requestedBeats, Math.ceil(bpm / (60 * maxHz)));
  return Math.max(0, Math.floor((roomNow - (tempo?.b0 ?? 0)) / periodMs));
}

function startLightCanvas() {
  const canvas = document.querySelector<HTMLCanvasElement>("#light-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas!.width = window.innerWidth * dpr;
    canvas!.height = window.innerHeight * dpr;
  }

  resize();
  window.addEventListener("resize", resize);

  function frame() {
    const roomNow = state.clockSync?.roomNow() ?? performance.now();
    const activeCues = state.roomSocket?.readyState === WebSocket.OPEN
      ? state.cues.filter((item) => item.at <= roomNow && roomNow < item.at + item.dur)
      : [];
    const calmMode = state.calm || activeCues.some((item) => item.fx === "calm");
    const pulseMaxHz = calmMode ? 1 : 2;
    const pulsePeak = calmMode ? 0.4 : 1;
    let color: string | CanvasGradient = calmMode ? "#000000" : palette.night;
    // the backend colours each beat (the operator's accent, else the AI's mood colour for the bar, else white)
    const beatCueColor = activeCues.filter((item) => item.fx === "beat").at(-1)?.p.color;
    if (state.phase === "pulse") {
      const pulseColor = state.operatorColor ?? beatCueColor ?? "#FFFFFF";
      color = scaleFromBlack(pulseColor, pulseIntensity(roomNow, state.pulseBeats, pulseMaxHz, pulsePeak));
    }

    const cue = activeCues.find((item) => item.fx === "blackout") ?? activeCues.at(-1);
    let background = typeof color === "string" ? color : palette.night;
    if (cue) {
      if (cue.fx === "blackout") {
        color = "#000000";
        background = color;
      } else if (cue.fx === "gradient" && ctx && canvas && cue.p.colors && cue.p.colors.length >= 2) {
        const colors = cue.p.colors;
        const gradient = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
        colors.forEach((stop, index) => {
          gradient.addColorStop(index / (colors.length - 1), stop);
        });
        color = gradient;
        background = `linear-gradient(135deg, ${colors.join(", ")})`;
      } else if (cue.fx === "beat") {
        if (state.phase !== "pulse") {
          const pulseColor = state.operatorColor ?? cue.p.color ?? "#FFFFFF";
          if (calmMode && !isCalmBeat(cue.at)) {
            color = "#000000";
          } else {
            const progress = Math.max(0, Math.min(1, (roomNow - cue.at) / Math.max(1, cue.dur)));
            const intensity = (calmMode ? 0.4 : 1) * (0.5 - 0.5 * Math.cos(progress * Math.PI * 2));
            color = scaleFromBlack(pulseColor, intensity);
          }
        }
        background = typeof color === "string" ? color : "#000000";
      } else if (cue.fx === "calm") {
        const calmColor = state.operatorColor ?? cue.p.color ?? "#6E5BA8";
        color = scaleFromBlack(calmColor, pulseIntensity(roomNow, 4, 0.5, 0.3));
        background = typeof color === "string" ? color : "#000000";
      } else if (cue.p.showpiece === true || cue.fx === "fireworks" || cue.fx === "ocean" || cue.fx === "lighters") {
        // a showpiece from the organizer's pattern designer: its colours take turns, one per pulse, at its brightness
        const beats = cue.p.speed === undefined ? state.pulseBeats : pulseBeatCount(cue.p.speed);
        const turns = cue.p.colors ?? [cue.p.color ?? "#FFFFFF"];
        const pulseColor = state.operatorColor ?? turns[pulseNumber(roomNow, beats, pulseMaxHz) % turns.length];
        color = scaleFromBlack(pulseColor, pulseIntensity(roomNow, beats, pulseMaxHz, pulsePeak * (cue.p.intensity ?? 1)));
        background = typeof color === "string" ? color : "#000000";
      } else if ((cue.fx === "pulse" || cue.fx === "strobe") && cue.p.color) {
        const maxHz = cue.fx === "strobe" ? Math.min(cue.p.hz ?? pulseMaxHz, pulseMaxHz) : pulseMaxHz;
        color = scaleFromBlack(cue.p.color, pulseIntensity(roomNow, state.pulseBeats, maxHz, pulsePeak));
        background = typeof color === "string" ? color : "#000000";
      } else {
        color = cue.p.color ?? color;
        background = typeof color === "string" ? color : palette.night;
      }
    }

    ctx!.setTransform(1, 0, 0, 1, 0, 0);
    ctx!.fillStyle = color;
    ctx!.fillRect(0, 0, canvas!.width, canvas!.height);
    document.documentElement.style.background = background;
    document.body.style.background = background;
    app?.style.setProperty("--show-color", background);

    if (state.screen === "show") requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.screen !== "join" && state.wakeLock === null) {
    void requestWakeLock();
  }
});

if (window.location.pathname !== "/stage" && window.location.pathname !== "/stage/") {
  renderJoin();
}
