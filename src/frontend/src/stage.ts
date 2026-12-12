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
  p: { color?: string };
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
          <p>Scan to join the show</p>
          <a id="join-url" href="/"></a>
        </aside>
        <section class="stage-crowd">
          <h2>Live crowd</h2>
          <canvas id="crowd-grid" aria-label="Live audience positions"></canvas>
          <p id="stage-status" role="status">Connecting to room…</p>
        </section>
        <aside class="stage-controls">
          <h2>Operator controls</h2>
          <label>Color <input id="cue-color" type="color" value="#7cf5c4" /></label>
          <button id="fire-cue" type="button">Fire synchronized cue</button>
          <label>BPM <input id="tempo-bpm" type="number" min="60" max="180" value="124" /></label>
          <button id="set-tempo" type="button">Set tempo</button>
          <button class="blackout-button" id="blackout" type="button">BLACKOUT</button>
        </aside>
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
  let roomReady = false;
  let clockFailed = false;

  socket.addEventListener("open", () => {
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
      roomReady = true;
      return;
    }
    if (message.t === "cue" && isStageCue(message)) {
      cues.push(message);
      return;
    }
    if (message.t === "tempo" && typeof message.bpm === "number") {
      const bpm = document.querySelector<HTMLInputElement>("#tempo-bpm");
      if (bpm) bpm.value = String(message.bpm);
    }
    if (message.t === "error" && typeof message.error === "string" && status) {
      status.textContent = message.error;
    }
  });
  socket.addEventListener("close", () => {
    clock.close();
    if (status) status.textContent = "Disconnected. Check the stage key and reload.";
  });

  document.querySelector("#fire-cue")?.addEventListener("click", () => {
    const color = document.querySelector<HTMLInputElement>("#cue-color")?.value;
    if (socket.readyState === WebSocket.OPEN && color) {
      socket.send(JSON.stringify({ t: "cue.fire", fx: "solid", dur: 6_000, p: { color } }));
    }
  });
  document.querySelector("#set-tempo")?.addEventListener("click", () => {
    const bpm = Number(document.querySelector<HTMLInputElement>("#tempo-bpm")?.value);
    if (socket.readyState === WebSocket.OPEN && Number.isFinite(bpm)) {
      socket.send(JSON.stringify({ t: "tempo.set", bpm }));
    }
  });
  document.querySelector("#blackout")?.addEventListener("click", () => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "blackout" }));
  });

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
      const cueColor = cue?.fx === "blackout" ? "#000000" : cue?.p.color ?? "#7cf5c4";
      for (const client of clients.values()) {
        context.beginPath();
        context.fillStyle = cueColor;
        context.shadowBlur = cue ? 16 : 7;
        context.shadowColor = cueColor;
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
    && isRecord(value.p);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
