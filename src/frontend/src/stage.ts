import QRCode from "qrcode";
import { ClockSync } from "./clock-sync";

interface StageClient {
  cid: string;
  pixel: number;
  x: number;
  y: number;
}

interface StageCue {
  id: string;
  at: number;
  dur: number;
  fx: string;
  p: { color?: string; colors?: string[] };
}

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("App root not found");

const key = new URLSearchParams(location.search).get("key") ?? "";
if (!key) {
  app.innerHTML = `
    <main class="stage-auth">
      <form class="stage-auth-card" id="stage-auth">
        <h1>FoxLight operator</h1>
        <label>Stage key <input id="stage-key" type="password" autocomplete="current-password" required /></label>
        <button type="submit">Open master view</button>
      </form>
    </main>
  `;
  document.querySelector<HTMLFormElement>("#stage-auth")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const enteredKey = document.querySelector<HTMLInputElement>("#stage-key")?.value.trim();
    if (!enteredKey) return;
    const url = new URL(location.href);
    url.searchParams.set("key", enteredKey);
    location.assign(url);
  });
} else {
  renderStage();
}

function renderStage() {
  app!.innerHTML = `
    <main class="stage-screen">
      <header class="stage-header">
        <div><p class="eyebrow">FoxLight · Master view</p><h1>Room control</h1></div>
        <div class="stage-count"><strong id="client-count">0</strong><span>connected</span></div>
      </header>
      <section class="stage-layout">
        <aside class="stage-join-card">
          <canvas id="join-qr" aria-label="QR code to join FoxLight"></canvas>
          <p>One QR code for everyone</p>
          <a id="join-url" href="/"></a>
        </aside>
        <section class="stage-crowd">
          <h2>Live crowd</h2>
          <canvas id="crowd-grid" aria-label="Live audience positions"></canvas>
          <p id="stage-status" role="status">Connecting to room…</p>
        </section>
        <section class="stage-controls" id="stage-controls" aria-labelledby="controls-title">
          <h2 id="controls-title">Room control</h2>
          <label>Effect
            <select id="cue-effect">
              <option value="solid">Solid</option>
              <option value="gradient">Custom gradient</option>
              <option value="glow">Glow</option>
              <option value="pulse">Pulse</option>
              <option value="strobe">Strobe (max 2 Hz)</option>
            </select>
          </label>
          <label>Start color <input id="cue-color" type="color" value="#7cf5c4" /></label>
          <label id="gradient-end-field" hidden>End color <input id="cue-end-color" type="color" value="#6fd3ff" /></label>
          <div class="cue-preview" id="cue-preview" aria-label="Cue color preview"></div>
          <label>Duration (seconds) <input id="cue-duration" type="number" min="1" max="60" value="6" /></label>
          <button id="apply-cue" type="button">Apply cue on next bar</button>
          <p class="control-status" id="cue-status" role="status">Cue changes apply when you change a field.</p>
          <label>Tempo (BPM) <input id="tempo-bpm" type="number" min="60" max="180" value="124" /></label>
          <button id="tap-tempo" type="button">Tap tempo</button>
          <p class="control-status" id="tempo-status" role="status">Change the value to update tempo.</p>
          <button id="calm-toggle" type="button" aria-pressed="false">Enable calm mode</button>
          <section class="poll-controls" aria-labelledby="poll-controls-title">
            <h3 id="poll-controls-title">Crowd poll</h3>
            <p>Fans vote on music-driven choices; votes are one per phone and the result waits for a breakdown.</p>
            <p>Manual start needs the separate organizer key (shown in backend logs when it is not configured).</p>
            <label>Organizer key <input id="organizer-key" type="password" autocomplete="current-password" /></label>
            <button id="start-poll" type="button">Start a crowd poll</button>
            <p class="control-status" id="poll-status" role="status">Uses the organizer key configured for this server.</p>
          </section>
          <button class="blackout-button" id="blackout" type="button">BLACKOUT</button>
        </section>
      </section>
    </main>
  `;

  const fanUrl = `${location.origin}/`;
  const joinUrl = document.querySelector<HTMLAnchorElement>("#join-url");
  if (joinUrl) {
    joinUrl.href = fanUrl;
    joinUrl.textContent = fanUrl;
  }
  const qr = document.querySelector<HTMLCanvasElement>("#join-qr");
  if (qr) {
    void QRCode.toCanvas(qr, fanUrl, { width: 240, margin: 2, color: { dark: "#1e1b2e", light: "#ffffff" } })
      .catch((error: unknown) => {
        console.error("Could not generate the join QR code:", error);
        const status = document.querySelector<HTMLElement>("#stage-status");
        if (status) status.textContent = "Could not generate the join QR code.";
      });
  }

  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${protocol}//${location.host}/ws?role=stage&key=${encodeURIComponent(key)}`);
  const clock = new ClockSync(socket);
  const clients = new Map<string, StageClient>();
  const cues: StageCue[] = [];
  const status = document.querySelector<HTMLElement>("#stage-status");
  const crowdCanvas = document.querySelector<HTMLCanvasElement>("#crowd-grid");
  const context = crowdCanvas?.getContext("2d");
  const controlStatus = document.querySelector<HTMLElement>("#cue-status");
  const tempoStatus = document.querySelector<HTMLElement>("#tempo-status");
  let roomReady = false;
  let clockFailed = false;
  let tapTimes: number[] = [];

  function setControlsEnabled(enabled: boolean) {
    document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("#stage-controls input, #stage-controls select, #stage-controls button")
      .forEach((control) => { control.disabled = !enabled; });
  }

  function updateCuePreview() {
    const color = document.querySelector<HTMLInputElement>("#cue-color")?.value ?? "#7cf5c4";
    const endColor = document.querySelector<HTMLInputElement>("#cue-end-color")?.value ?? "#6fd3ff";
    const effect = document.querySelector<HTMLSelectElement>("#cue-effect")?.value;
    const preview = document.querySelector<HTMLElement>("#cue-preview");
    const endField = document.querySelector<HTMLElement>("#gradient-end-field");
    if (preview) preview.style.background = effect === "gradient" ? `linear-gradient(135deg, ${color}, ${endColor})` : color;
    if (endField) endField.hidden = effect !== "gradient";
  }

  function applyCue() {
    const effect = document.querySelector<HTMLSelectElement>("#cue-effect")?.value ?? "solid";
    const color = document.querySelector<HTMLInputElement>("#cue-color")?.value;
    const endColor = document.querySelector<HTMLInputElement>("#cue-end-color")?.value;
    const durationSeconds = Number(document.querySelector<HTMLInputElement>("#cue-duration")?.value);
    if (!color || !Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 60) {
      if (controlStatus) controlStatus.textContent = "Choose a duration between 1 and 60 seconds.";
      return;
    }
    if (socket.readyState !== WebSocket.OPEN) {
      if (controlStatus) controlStatus.textContent = "Room disconnected; cue was not sent.";
      return;
    }
    const p: StageCue["p"] = { color };
    if (effect === "gradient" && endColor) p.colors = [color, endColor];
    socket.send(JSON.stringify({ t: "cue.fire", fx: effect, dur: durationSeconds * 1_000, p }));
    if (controlStatus) controlStatus.textContent = "Cue sent; it will begin on the next bar.";
  }

  function setCalmMode(enabled: boolean) {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ t: "calm.set", on: enabled }));
    const calmButton = document.querySelector<HTMLButtonElement>("#calm-toggle");
    if (calmButton) {
      calmButton.textContent = enabled ? "Disable calm mode" : "Enable calm mode";
      calmButton.setAttribute("aria-pressed", String(enabled));
    }
  }

  socket.addEventListener("open", () => {
    setControlsEnabled(true);
    status && (status.textContent = "Clock syncing…");
    void clock.synchronize().catch((error: unknown) => {
      clockFailed = true;
      if (status) status.textContent = error instanceof Error ? error.message : "Clock synchronization failed.";
    });
    socket.send(JSON.stringify({ t: "room.state" }));
  });
  socket.addEventListener("message", (event) => {
    let message: unknown;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    if (message.t === "room.state" || message.t === "clients") {
      if (Array.isArray(message.clients)) {
        clients.clear();
        for (const value of message.clients) {
          if (!isRecord(value)
            || typeof value.cid !== "string"
            || typeof value.pixel !== "number"
            || typeof value.x !== "number"
            || typeof value.y !== "number") continue;
          clients.set(value.cid, {
            cid: value.cid,
            pixel: value.pixel,
            x: value.x,
            y: value.y,
          });
        }
        const count = document.querySelector<HTMLElement>("#client-count");
        if (count) count.textContent = String(clients.size);
      }
      if (Array.isArray(message.cues)) {
        cues.splice(0, cues.length, ...message.cues.filter(isStageCue));
      }
      if (message.t === "room.state" && isRecord(message.tempo) && typeof message.tempo.bpm === "number") {
        const bpm = document.querySelector<HTMLInputElement>("#tempo-bpm");
        if (bpm) bpm.value = String(message.tempo.bpm);
      }
      if (message.t === "room.state" && typeof message.calm === "boolean") {
        const calmButton = document.querySelector<HTMLButtonElement>("#calm-toggle");
        if (calmButton) {
          calmButton.textContent = message.calm ? "Disable calm mode" : "Enable calm mode";
          calmButton.setAttribute("aria-pressed", String(message.calm));
        }
      }
      roomReady = true;
      return;
    }
    if (message.t === "cue" && isStageCue(message)) {
      const previousIndex = cues.findIndex((cue) => cue.id === message.id);
      if (previousIndex >= 0) cues[previousIndex] = message;
      else cues.push(message);
      if (controlStatus) controlStatus.textContent = `${message.fx} cue scheduled.`;
      return;
    }
    if (message.t === "tempo" && typeof message.bpm === "number") {
      const bpm = document.querySelector<HTMLInputElement>("#tempo-bpm");
      if (bpm) bpm.value = String(message.bpm);
      if (tempoStatus) tempoStatus.textContent = `Tempo updated to ${message.bpm} BPM.`;
    }
    if (message.t === "error" && typeof message.error === "string" && status) {
      if (controlStatus) controlStatus.textContent = message.error;
    }
  });
  socket.addEventListener("close", () => {
    clock.close();
    setControlsEnabled(false);
    if (status) status.textContent = "Disconnected. Check the stage key and reload.";
  });

  document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#cue-effect, #cue-color, #cue-end-color, #cue-duration")
    .forEach((control) => control.addEventListener("change", () => {
      updateCuePreview();
      applyCue();
    }));
  document.querySelector("#apply-cue")?.addEventListener("click", applyCue);
  updateCuePreview();
  setControlsEnabled(false);

  document.querySelector("#tempo-bpm")?.addEventListener("change", () => {
    const bpm = Number(document.querySelector<HTMLInputElement>("#tempo-bpm")?.value);
    if (socket.readyState === WebSocket.OPEN && Number.isFinite(bpm) && bpm >= 60 && bpm <= 180) {
      socket.send(JSON.stringify({ t: "tempo.set", bpm }));
      if (tempoStatus) tempoStatus.textContent = "Tempo change queued for the next bar.";
    } else if (tempoStatus) {
      tempoStatus.textContent = "Enter a tempo between 60 and 180 BPM.";
    }
  });
  document.querySelector("#tap-tempo")?.addEventListener("click", () => {
    if (socket.readyState !== WebSocket.OPEN || !clock.synchronized) {
      if (tempoStatus) tempoStatus.textContent = "Wait for clock synchronization before tapping tempo.";
      return;
    }
    const at = clock.roomNow();
    if (tapTimes.length && at - tapTimes[tapTimes.length - 1] > 2_000) tapTimes = [];
    tapTimes.push(at);
    tapTimes = tapTimes.slice(-8);
    socket.send(JSON.stringify({ t: "tap", at }));
    if (tempoStatus) tempoStatus.textContent = `${tapTimes.length} tap${tapTimes.length === 1 ? "" : "s"} · tap in time to set tempo.`;
  });
  const calmToggle = document.querySelector<HTMLButtonElement>("#calm-toggle");
  calmToggle?.addEventListener("click", () => {
    setCalmMode(calmToggle.getAttribute("aria-pressed") !== "true");
  });
  document.querySelector("#blackout")?.addEventListener("click", () => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "blackout" }));
  });
  document.querySelector("#start-poll")?.addEventListener("click", () => {
    void startCrowdPoll();
  });

  async function startCrowdPoll() {
    const organizerKey = document.querySelector<HTMLInputElement>("#organizer-key")?.value.trim();
    const pollStatus = document.querySelector<HTMLElement>("#poll-status");
    const button = document.querySelector<HTMLButtonElement>("#start-poll");
    if (!organizerKey) {
      if (pollStatus) pollStatus.textContent = "Enter the organizer key to start a poll.";
      return;
    }
    if (button) button.disabled = true;
    if (pollStatus) pollStatus.textContent = "Starting music-driven vote…";
    try {
      const response = await fetch("/api/organizer/votes", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Organizer-Key": organizerKey },
        body: JSON.stringify({}),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const error = isRecord(result) && typeof result.error === "string" ? result.error : `Request failed (${response.status}).`;
        throw new Error(error);
      }
      const phase = isRecord(result) && typeof result.phase === "string" ? result.phase : "listening";
      if (pollStatus) pollStatus.textContent = `Vote started (${phase}); fans will see it when listening completes.`;
    } catch (error) {
      if (pollStatus) pollStatus.textContent = error instanceof Error ? error.message : "Could not start the crowd poll.";
    } finally {
      if (button) button.disabled = socket.readyState !== WebSocket.OPEN;
    }
  }

  function resize() {
    if (!crowdCanvas || !context) return;
    const bounds = crowdCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    crowdCanvas.width = Math.max(1, Math.round(bounds.width * dpr));
    crowdCanvas.height = Math.max(1, Math.round(bounds.height * dpr));
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  window.addEventListener("resize", resize);

  function draw() {
    if (crowdCanvas && context) {
      const width = crowdCanvas.clientWidth;
      const height = crowdCanvas.clientHeight;
      const now = clock.roomNow();
      context.clearRect(0, 0, width, height);
      context.fillStyle = "#1e1b2e";
      context.fillRect(0, 0, width, height);
      context.strokeStyle = "rgba(245,240,255,.12)";
      context.lineWidth = 1;
      for (let column = 1; column < 3; column += 1) {
        context.beginPath();
        context.moveTo((width * column) / 3, 0);
        context.lineTo((width * column) / 3, height);
        context.stroke();
      }
      for (let row = 1; row < 3; row += 1) {
        context.beginPath();
        context.moveTo(0, (height * row) / 3);
        context.lineTo(width, (height * row) / 3);
        context.stroke();
      }
      const activeCues = cues.filter((item) => item.at <= now && now < item.at + item.dur);
      const cue = activeCues.find((item) => item.fx === "blackout") ?? activeCues.at(-1);
      let cueColor: string | CanvasGradient = cue?.fx === "blackout" ? "#000000" : cue?.p.color ?? "#7cf5c4";
      let shadowColor = typeof cueColor === "string" ? cueColor : "#7cf5c4";
      if (cue?.fx === "gradient" && cue.p.colors && cue.p.colors.length >= 2) {
        const colors = cue.p.colors;
        const gradient = context.createLinearGradient(0, 0, width, height);
        colors.forEach((stop, index) => {
          gradient.addColorStop(index / (colors.length - 1), stop);
        });
        cueColor = gradient;
        shadowColor = colors[0];
      }
      for (const client of clients.values()) {
        context.beginPath();
        context.fillStyle = cueColor;
        context.shadowBlur = cue ? 16 : 7;
        context.shadowColor = shadowColor;
        context.arc(client.x * width, client.y * height, 5, 0, Math.PI * 2);
        context.fill();
      }
      context.shadowBlur = 0;
      if (status && roomReady && socket.readyState === WebSocket.OPEN && !clockFailed) {
        status.textContent = clock.synchronized
          ? `Room clock offset ${clock.offset.toFixed(1)} ms · RTT ${Number.isFinite(clock.rtt) ? clock.rtt.toFixed(1) : "—"} ms`
          : "Clock syncing…";
      }
    }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}

function isStageCue(value: unknown): value is StageCue {
  return isRecord(value)
    && typeof value.id === "string"
    && typeof value.at === "number"
    && typeof value.dur === "number"
    && typeof value.fx === "string"
    && isRecord(value.p)
    && (value.p.colors === undefined
      || (Array.isArray(value.p.colors) && value.p.colors.length >= 2 && value.p.colors.length <= 5
        && value.p.colors.every((color) => typeof color === "string" && /^#[\da-f]{6}$/i.test(color))));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
