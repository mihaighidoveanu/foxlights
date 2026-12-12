import QRCode from "qrcode";
import { ClockSync } from "./clock-sync";

interface StageClient {
  cid: string;
  pixel: number;
  x: number;
  y: number;
  area?: string | null;
  square?: [number, number] | null;
}

interface StageCue {
  id: string;
  at: number;
  dur: number;
  fx: string;
  areas?: string[];
  squares?: [number, number][];
  p: { color?: string; colors?: string[]; hz?: number; speed?: number; showpiece?: boolean };
}

interface StageTempo {
  bpm: number;
  b0: number;
  bpb: number;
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
              <option value="pulse" selected>Pulse (smooth, music-synced)</option>
              <option value="strobe">Fast pulse (smooth fade, max 2 Hz)</option>
            </select>
          </label>
          <label>Background
            <span class="fixed-black"><i aria-hidden="true"></i>Black (#000000), fixed</span>
          </label>
          <label>Pulse color <input id="cue-color" type="color" value="#ffffff" /></label>
          <button class="secondary-button" id="reset-pulse-color" type="button">Reset pulse color</button>
          <label id="strobe-rate-field" hidden>Maximum pulse rate
            <select id="cue-hz">
              <option value="1">1 Hz</option>
              <option value="2">2 Hz</option>
            </select>
          </label>
          <div class="cue-preview" id="cue-preview" aria-label="Cue color preview"></div>
          <p class="control-status">Default pulse: black → white → black, on the crowd's chosen rhythm. A selected color overrides white until reset. BPM supports 60–600; calm mode is operator-controlled and enabled by default.</p>
          <label>Duration (seconds) <input id="cue-duration" type="number" min="1" max="60" value="6" /></label>
          <button id="apply-cue" type="button">Apply cue on next bar</button>
          <p class="control-status" id="cue-status" role="status">Cue changes apply when you change a field.</p>
          <label>Tempo / BPM
            <output class="tempo-readout" id="tempo-readout" aria-live="polite">124 BPM</output>
            <span class="tempo-inputs">
              <input id="tempo-range" type="range" min="60" max="600" step="0.1" value="124" aria-label="Tempo slider" />
              <input id="tempo-bpm" type="number" min="60" max="600" step="0.1" value="124" aria-label="Tempo in BPM" />
            </span>
          </label>
          <button class="secondary-button" id="follow-music-tempo" type="button">Follow music tempo</button>
          <button id="tap-tempo" type="button">Tap tempo</button>
          <p class="control-status" id="tempo-status" role="status">Set a BPM to override music tempo.</p>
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
  let tempos: StageTempo[] = [];
  const status = document.querySelector<HTMLElement>("#stage-status");
  const crowdCanvas = document.querySelector<HTMLCanvasElement>("#crowd-grid");
  const context = crowdCanvas?.getContext("2d");
  const controlStatus = document.querySelector<HTMLElement>("#cue-status");
  const tempoStatus = document.querySelector<HTMLElement>("#tempo-status");
  let roomReady = false;
  let operatorColor: string | null = null;
  let calmMode = true;
  let manualTempoOverride = false;
  let clockFailed = false;
  let tapTimes: number[] = [];

  function setControlsEnabled(enabled: boolean) {
    document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("#stage-controls input, #stage-controls select, #stage-controls button")
      .forEach((control) => { control.disabled = !enabled; });
  }

  function updateTempoControls(bpm: number, source: "number" | "range" | "server" = "server") {
    if (!Number.isFinite(bpm) || bpm < 60 || bpm > 600) return;
    const value = String(Number(bpm.toFixed(1)));
    const numberInput = document.querySelector<HTMLInputElement>("#tempo-bpm");
    const rangeInput = document.querySelector<HTMLInputElement>("#tempo-range");
    const readout = document.querySelector<HTMLOutputElement>("#tempo-readout");
    if (source !== "number" && numberInput) numberInput.value = value;
    if (source !== "range" && rangeInput) rangeInput.value = value;
    if (readout) readout.textContent = `${value} BPM`;
  }

  function sendTempo(bpm: number) {
    const value = Number(bpm.toFixed(1));
    if (socket.readyState === WebSocket.OPEN && Number.isFinite(value) && value >= 60 && value <= 600) {
      updateTempoControls(value);
      socket.send(JSON.stringify({ t: "tempo.set", bpm: value }));
      if (tempoStatus) tempoStatus.textContent = "Sending manual tempo for the next bar…";
    } else if (tempoStatus) {
      tempoStatus.textContent = "Enter a tempo between 60 and 600 BPM.";
    }
  }

  function updateCuePreview() {
    const color = document.querySelector<HTMLInputElement>("#cue-color")?.value ?? "#ffffff";
    const effect = document.querySelector<HTMLSelectElement>("#cue-effect")?.value;
    const preview = document.querySelector<HTMLElement>("#cue-preview");
    const rateField = document.querySelector<HTMLElement>("#strobe-rate-field");
    if (preview) {
      preview.style.background = effect === "gradient" || effect === "pulse" || effect === "strobe"
        ? `linear-gradient(135deg, #000000, ${color})`
        : color;
    }
    if (rateField) rateField.hidden = effect !== "strobe";
  }

  function applyCue() {
    const effect = document.querySelector<HTMLSelectElement>("#cue-effect")?.value ?? "pulse";
    const color = document.querySelector<HTMLInputElement>("#cue-color")?.value;
    const hz = Number(document.querySelector<HTMLSelectElement>("#cue-hz")?.value);
    const durationSeconds = Number(document.querySelector<HTMLInputElement>("#cue-duration")?.value);
    if (!color || !Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 60) {
      if (controlStatus) controlStatus.textContent = "Choose a duration between 1 and 60 seconds.";
      return;
    }
    if (effect === "strobe" && hz !== 1 && hz !== 2) {
      if (controlStatus) controlStatus.textContent = "Choose a maximum pulse rate of 1 or 2 Hz.";
      return;
    }
    if (socket.readyState !== WebSocket.OPEN) {
      if (controlStatus) controlStatus.textContent = "Room disconnected; cue was not sent.";
      return;
    }
    const p: StageCue["p"] = { color };
    if (effect === "gradient") p.colors = ["#000000", color];
    if (effect === "strobe") p.hz = hz;
    socket.send(JSON.stringify({ t: "cue.fire", fx: effect, dur: durationSeconds * 1_000, p }));
    if (controlStatus) controlStatus.textContent = "Cue sent; it will begin on the next bar.";
  }

  function resetPulseColor() {
    if (socket.readyState !== WebSocket.OPEN) {
      if (controlStatus) controlStatus.textContent = "Room disconnected; pulse color was not reset.";
      return;
    }
    socket.send(JSON.stringify({ t: "operator.color.reset" }));
    if (controlStatus) controlStatus.textContent = "Pulse color reset to white; the crowd rhythm is unchanged.";
  }

  function setCalmMode(enabled: boolean) {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ t: "calm.set", on: enabled }));
    calmMode = enabled;
    updateCalmControl(enabled);
  }

  function updateCalmControl(enabled: boolean) {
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
            area: typeof value.area === "string" ? value.area : null,
            square: Array.isArray(value.square) && value.square.length === 2 ? [Number(value.square[0]), Number(value.square[1])] : null,
          });
        }
        const count = document.querySelector<HTMLElement>("#client-count");
        if (count) count.textContent = String(clients.size);
      }
      if (Array.isArray(message.cues)) {
        cues.splice(0, cues.length, ...message.cues.filter(isStageCue));
      }
      if (message.t === "room.state") {
        tempos = Array.isArray(message.tempos) ? message.tempos.filter(isStageTempo) : [];
        const latestTempo = Array.isArray(message.tempos) ? message.tempos.filter(isStageTempo).at(-1) : undefined;
        const currentTempo = isRecord(message.tempo) && typeof message.tempo.bpm === "number"
          ? message.tempo.bpm
          : undefined;
        if (latestTempo) updateTempoControls(latestTempo.bpm);
        else if (currentTempo !== undefined) updateTempoControls(currentTempo);
        calmMode = message.calm === true;
        updateCalmControl(calmMode);
      }
      if (message.t === "room.state") {
        manualTempoOverride = message.operatorTempoOverride === true;
        const followButton = document.querySelector<HTMLButtonElement>("#follow-music-tempo");
        if (followButton) followButton.disabled = !manualTempoOverride;
        if (tempoStatus) tempoStatus.textContent = manualTempoOverride
          ? "Manual tempo override is active."
          : "Following music tempo; set a BPM to override.";
      }
      if (message.t === "room.state" && (isHexColor(message.operatorColor) || message.operatorColor === null)) {
        operatorColor = isHexColor(message.operatorColor) ? message.operatorColor : null;
        const color = document.querySelector<HTMLInputElement>("#cue-color");
        if (color) color.value = operatorColor ?? "#ffffff";
        updateCuePreview();
      }
      roomReady = true;
      return;
    }
    if (message.t === "operator.color" && isHexColor(message.color)) {
      operatorColor = message.color;
      const color = document.querySelector<HTMLInputElement>("#cue-color");
      if (color) color.value = message.color;
      updateCuePreview();
    }
    if (message.t === "operator.color.reset") {
      operatorColor = null;
      const color = document.querySelector<HTMLInputElement>("#cue-color");
      if (color) color.value = "#ffffff";
      for (let index = cues.length - 1; index >= 0; index -= 1) {
        if (cues[index].fx === "pulse" || cues[index].fx === "strobe") cues.splice(index, 1);
      }
      updateCuePreview();
    }
    if (message.t === "cue" && isStageCue(message)) {
      const now = clock.roomNow();
      cues.splice(0, cues.length, ...cues.filter((cue) => cue.id !== message.id && cue.at + cue.dur >= now), message);
      if (message.fx === "calm") {
        calmMode = cues.some((cue) => cue.fx === "calm" && cue.at <= now && now < cue.at + cue.dur);
        updateCalmControl(calmMode);
      }
      if (controlStatus) controlStatus.textContent = `${message.fx} cue scheduled.`;
      return;
    }
    if (message.t === "tempo" && typeof message.bpm === "number") {
      if (isStageTempo(message)) tempos = [...tempos.filter((segment) => segment.b0 < message.b0), message];
      updateTempoControls(message.bpm);
      if (tempoStatus) tempoStatus.textContent = manualTempoOverride
        ? `Manual tempo set to ${message.bpm} BPM; it starts on the next bar.`
        : `Music tempo updated to ${message.bpm} BPM.`;
    }
    if (message.t === "tempo.mode" && typeof message.manual === "boolean") {
      manualTempoOverride = message.manual;
      const followButton = document.querySelector<HTMLButtonElement>("#follow-music-tempo");
      if (followButton) followButton.disabled = !manualTempoOverride;
      if (tempoStatus) tempoStatus.textContent = manualTempoOverride
        ? "Manual tempo override is active."
        : "Following music tempo; it updates on the next analysis.";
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

  document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#cue-effect, #cue-color, #cue-hz, #cue-duration")
    .forEach((control) => control.addEventListener("change", () => {
      updateCuePreview();
      applyCue();
    }));
  document.querySelector("#apply-cue")?.addEventListener("click", applyCue);
  document.querySelector("#reset-pulse-color")?.addEventListener("click", resetPulseColor);
  updateCuePreview();
  setControlsEnabled(false);

  const tempoInput = document.querySelector<HTMLInputElement>("#tempo-bpm");
  const tempoRange = document.querySelector<HTMLInputElement>("#tempo-range");
  tempoInput?.addEventListener("input", () => updateTempoControls(Number(tempoInput.value), "number"));
  tempoInput?.addEventListener("change", () => sendTempo(Number(tempoInput.value)));
  tempoRange?.addEventListener("input", () => updateTempoControls(Number(tempoRange.value), "range"));
  tempoRange?.addEventListener("change", () => sendTempo(Number(tempoRange.value)));
  document.querySelector("#follow-music-tempo")?.addEventListener("click", () => {
    if (socket.readyState !== WebSocket.OPEN) {
      if (tempoStatus) tempoStatus.textContent = "Room disconnected; music tempo was not restored.";
      return;
    }
    socket.send(JSON.stringify({ t: "tempo.follow" }));
    if (tempoStatus) tempoStatus.textContent = "Following music tempo after its next analysis.";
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
      const blackout = activeCues.find((item) => item.fx === "blackout");
      const calmActive = calmMode || activeCues.some((item) => item.fx === "calm");
      const tempo = tempos.filter((segment) => segment.b0 <= now).at(-1) ?? tempos[0];
      const bpm = tempo?.bpm ?? 120;
      const beatStart = tempo?.b0 ?? 0;
      const pulse = (beats: number, maxHz: number, peak: number) => {
        const beatsPerPulse = Math.max(beats, Math.ceil(bpm / (60 * maxHz)));
        const period = (60_000 / bpm) * beatsPerPulse;
        const phase = (Math.max(0, now - beatStart) % period) / period;
        return peak * (0.5 - 0.5 * Math.cos(phase * Math.PI * 2));
      };
      const beatColor = operatorColor ?? "#ffffff";
      const calmColor = operatorColor ?? "#6E5BA8";
      const calmIntensity = pulse(4, 0.5, 0.3);
      const gradients = new Map<string, CanvasGradient>();
      const gradient = (cue: StageCue) => {
        const colors = cue.p.colors;
        if (!colors || colors.length < 2) return "#000000";
        const existing = gradients.get(cue.id);
        if (existing) return existing;
        const fill = context.createLinearGradient(0, 0, width, height);
        colors.forEach((stop, index) => fill.addColorStop(index / (colors.length - 1), stop));
        gradients.set(cue.id, fill);
        return fill;
      };
      const drawCue = (cue: StageCue | undefined, client: StageClient): { color: string | CanvasGradient; shadow: string; intensity: number } => {
        if (blackout) return { color: "#000000", shadow: "#000000", intensity: 0 };
        const areaCue = activeCues.filter((item) => item.areas?.includes(client.area ?? "")
          || Boolean(client.square && item.squares?.some(([r, c]) => r === client.square![0] && c === client.square![1]))).at(-1);
        const selected = areaCue ?? cue;
        if (!selected) {
          return calmActive
            ? { color: scaleFromBlack(calmColor, calmIntensity), shadow: calmColor, intensity: calmIntensity }
            : { color: scaleFromBlack(beatColor, pulse(1, 2, 1)), shadow: beatColor, intensity: 1 };
        }
        if (selected.fx === "gradient") return { color: gradient(selected), shadow: selected.p.colors?.[0] ?? "#000000", intensity: 1 };
        if (selected.fx === "calm") return { color: scaleFromBlack(calmColor, calmIntensity), shadow: calmColor, intensity: calmIntensity };
        if (selected.fx === "beat") {
          const color = selected.p.color ?? beatColor;
          const peak = calmActive ? 0.4 : 1;
          const intensity = peak * (0.5 - 0.5 * Math.cos(Math.max(0, now - selected.at) / Math.max(1, selected.dur) * Math.PI * 2));
          return { color: scaleFromBlack(color, intensity), shadow: color, intensity };
        }
        if (selected.p.showpiece === true || ["fireworks", "ocean", "lighters"].includes(selected.fx)) {
          const color = operatorColor ?? selected.p.color ?? "#FFFFFF";
          const beats = selected.p.speed === undefined ? 1 : selected.p.speed >= 0.6 ? 1 : selected.p.speed >= 0.3 ? 2 : 4;
          const intensity = pulse(beats, calmActive ? 1 : 2, calmActive ? 0.4 : 1);
          return { color: scaleFromBlack(color, intensity), shadow: color, intensity };
        }
        if (selected.fx === "pulse" || selected.fx === "strobe") {
          const color = selected.p.color ?? beatColor;
          const maxHz = selected.fx === "strobe"
            ? Math.min(selected.p.hz ?? 2, calmActive ? 1 : 2)
            : calmActive ? 1 : 2;
          const intensity = pulse(1, maxHz, calmActive ? 0.4 : 1);
          return { color: scaleFromBlack(color, intensity), shadow: color, intensity };
        }
        const color = selected.p.color ?? "#000000";
        return { color, shadow: color, intensity: 1 };
      };
      const globalCue = blackout ?? activeCues.filter((item) => !item.areas && !item.squares).at(-1);
      for (const client of clients.values()) {
        const rendered = drawCue(globalCue, client);
        context.beginPath();
        context.fillStyle = rendered.color;
        context.shadowBlur = rendered.intensity > 0 ? 16 * rendered.intensity : 0;
        context.shadowColor = rendered.shadow;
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
    && (value.areas === undefined || (Array.isArray(value.areas) && value.areas.every((area) => typeof area === "string")))
    && (value.fx === "blackout" || (typeof value.p.color === "string" && /^#[\da-f]{6}$/i.test(value.p.color)))
    && (value.p.hz === undefined || (typeof value.p.hz === "number" && Number.isFinite(value.p.hz) && value.p.hz > 0 && value.p.hz <= 2))
    && (value.p.speed === undefined || (typeof value.p.speed === "number" && Number.isFinite(value.p.speed) && value.p.speed >= 0 && value.p.speed <= 1))
    && (value.p.colors === undefined
      || (Array.isArray(value.p.colors) && value.p.colors.length >= 2 && value.p.colors.length <= 5
        && value.p.colors.every((color) => typeof color === "string" && /^#[\da-f]{6}$/i.test(color))));
}

function isStageTempo(value: unknown): value is StageTempo {
  return isRecord(value)
    && typeof value.bpm === "number" && Number.isFinite(value.bpm) && value.bpm > 0
    && typeof value.b0 === "number" && Number.isFinite(value.b0)
    && typeof value.bpb === "number" && Number.isFinite(value.bpb) && value.bpb > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
}

function scaleFromBlack(color: string, intensity: number) {
  const scale = Math.max(0, Math.min(1, intensity));
  const channels = [1, 3, 5].map((offset) => Math.round(Number.parseInt(color.slice(offset, offset + 2), 16) * scale));
  return `rgb(${channels[0]}, ${channels[1]}, ${channels[2]})`;
}
