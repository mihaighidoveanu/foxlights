import "./style.css";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("App root not found");

type Column = "Left" | "Center" | "Right";
type Row = "Front" | "Middle" | "Back";
type Screen = "join" | "ready" | "show";

const state = {
  screen: "join" as Screen,
  column: "Center" as Column,
  row: "Middle" as Row,
  calm: false,
  pixel: 347,
  wakeLock: null as WakeLockSentinel | null,
  pollOpen: true,
  selectedOption: 1,
  countdown: 15,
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

const strobeColors = [
  { r: 255, g: 128, b: 110 },
  { r: 124, g: 245, b: 196 },
  { r: 255, g: 230, b: 109 },
];

function renderJoin() {
  app!.innerHTML = `
    <main class="join-screen">
      <section class="join-card" aria-labelledby="join-title">
        <header class="brand">
          <img class="brand-mascot" src="/val.svg" alt="Val, the FoxLight mascot" />
          <div>
            <p class="eyebrow">FoxLight</p>
            <h1 id="join-title">Turn your phone into a light</h1>
          </div>
        </header>

        <p class="subtitle">Pick where you're standing. Your phone becomes one pixel of the show.</p>

        <div class="picker" aria-label="Choose your seat zone">
          <div class="picker-heading">
            <span>Choose your spot</span>
            <button class="text-button" id="skip-seat" type="button">Skip</button>
          </div>

          <div class="seat-grid" role="radiogroup" aria-label="Seat position">
            ${(["Left", "Center", "Right"] as Column[]).map((column) =>
              (["Front", "Middle", "Back"] as Row[]).map((row) => `
                <button
                  class="seat ${state.column === column && state.row === row ? "selected" : ""}"
                  type="button"
                  role="radio"
                  aria-checked="${state.column === column && state.row === row}"
                  data-column="${column}"
                  data-row="${row}"
                  aria-label="${column}, ${row}"
                >
                  ${column === "Center" && row === "Middle" ? '<span class="seat-dot"></span>' : ""}
                </button>
              `).join("")
            ).join("")}
          </div>

          <div class="seat-labels" aria-hidden="true">
            <span>Back</span><span>Middle</span><span>Front</span>
          </div>
          <div class="column-labels" aria-hidden="true">
            <span>Left</span><span>Center</span><span>Right</span>
          </div>
        </div>

        <label class="calm-row">
          <span>
            <strong>Calm mode</strong>
            <small>Soft fades, no flashing</small>
          </span>
          <input id="calm-toggle" type="checkbox" ${state.calm ? "checked" : ""} />
          <span class="toggle" aria-hidden="true"></span>
        </label>

        <div class="notice">
          <span class="notice-icon" aria-hidden="true">i</span>
          <p>This show uses flashing lights. If you have photosensitive epilepsy or are sensitive to flashing, turn on Calm mode or skip this one.</p>
        </div>

        <button class="join-button" id="join-button" type="button">
          <span>Join the show</span>
          <span aria-hidden="true">→</span>
        </button>
      </section>
    </main>
  `;

  document.querySelectorAll<HTMLButtonElement>("[data-column]").forEach((button) => {
    button.addEventListener("click", () => {
      state.column = button.dataset.column as Column;
      state.row = button.dataset.row as Row;
      renderJoin();
    });
  });

  document.querySelector("#skip-seat")?.addEventListener("click", () => {
    state.column = "Center";
    state.row = "Middle";
    renderJoin();
  });

  const calmToggle = document.querySelector<HTMLInputElement>("#calm-toggle");
  calmToggle?.addEventListener("change", () => {
    state.calm = calmToggle.checked;
  });

  document.querySelector("#join-button")?.addEventListener("click", joinShow);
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
  await requestWakeLock();

  try {
    if (document.documentElement.requestFullscreen && /Android/i.test(navigator.userAgent)) {
      await document.documentElement.requestFullscreen();
    }
  } catch {
    // Fullscreen is optional on unsupported browsers.
  }

  state.screen = "ready";
  renderReady();
  window.setTimeout(() => {
    state.screen = "show";
    renderShow();
  }, 900);
}

function renderReady() {
  app!.innerHTML = `
    <main class="ready-screen">
      <img class="ready-mascot" src="/val.svg" alt="" />
      <div class="ready-ring" aria-hidden="true">
        <span>Pixel #${state.pixel}</span>
      </div>
      <h1>You're in!</h1>
      <p>Keep this page open, screen on, brightness up.</p>
      <p class="hold-copy">Hold your phone up when Val says so.</p>
    </main>
  `;
}

function renderShow() {
  app!.innerHTML = `
    <main class="show-screen">
      <canvas id="light-canvas" aria-hidden="true"></canvas>
      ${state.pollOpen ? renderPoll() : ""}
      <button class="menu-button" id="menu-button" type="button" aria-label="Open menu">•••</button>
      <aside class="quick-menu" id="quick-menu" aria-label="Show menu" hidden>
        <label class="menu-calm">
          <span>Calm mode</span>
          <input id="menu-calm" type="checkbox" ${state.calm ? "checked" : ""} />
        </label>
        <button id="leave-button" type="button">Leave show</button>
      </aside>
    </main>
  `;

  startLightCanvas();
  bindPoll();

  const menuButton = document.querySelector("#menu-button");
  const quickMenu = document.querySelector<HTMLElement>("#quick-menu");
  menuButton?.addEventListener("click", () => {
    if (quickMenu) quickMenu.hidden = !quickMenu.hidden;
  });

  const menuCalm = document.querySelector<HTMLInputElement>("#menu-calm");
  menuCalm?.addEventListener("change", () => {
    state.calm = menuCalm.checked;
  });

  document.querySelector("#leave-button")?.addEventListener("click", () => {
    state.screen = "join";
    state.pollOpen = true;
    renderJoin();
  });
}

function renderPoll() {
  const options = [
    { label: "Ocean Wave", color: palette.sky, votes: 120 },
    { label: "Fire Pulse", color: palette.peach, votes: 84 },
    { label: "Neon Flash", color: palette.pink, votes: 67 },
  ];
  const total = options.reduce((sum, option) => sum + option.votes, 0);

  return `
    <section class="poll-card" aria-labelledby="poll-title">
      <div class="poll-topline">
        <img src="/val.svg" alt="" />
        <div>
          <span>Val asks</span>
          <h2 id="poll-title">Next drop vibe?</h2>
        </div>
        <time id="poll-countdown">${state.countdown}s</time>
      </div>
      <div class="poll-options">
        ${options.map((option, index) => {
          const percent = Math.round((option.votes / total) * 100);
          return `
            <button class="poll-option ${state.selectedOption === index ? "selected" : ""}" type="button" data-option="${index}">
              <span class="option-fill" style="width:${percent}%; background:${option.color}"></span>
              <span class="option-label">${option.label}</span>
              <strong>${percent}%</strong>
            </button>
          `;
        }).join("")}
      </div>
    </section>
  `;
}

function bindPoll() {
  document.querySelectorAll<HTMLButtonElement>("[data-option]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedOption = Number(button.dataset.option);
      document.querySelectorAll("[data-option]").forEach((option) => option.classList.remove("selected"));
      button.classList.add("selected");
    });
  });

  const countdown = document.querySelector("#poll-countdown");
  state.countdown = 15;
  const countdownTimer = window.setInterval(() => {
    state.countdown -= 1;
    if (countdown) countdown.textContent = `${Math.max(state.countdown, 0)}s`;
    if (state.countdown <= 0) {
      window.clearInterval(countdownTimer);
      window.setTimeout(() => {
        document.querySelector(".poll-card")?.remove();
        state.pollOpen = false;
      }, 500);
    }
  }, 1000);
}

const STATIC_COLOR_CYCLE_TIME = 2400;
const colorCycleTime = STATIC_COLOR_CYCLE_TIME / 2;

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

  let lastFrame = performance.now();
  let time = 0;

  function frame(now: number) {
    const delta = Math.min(Math.max(now - lastFrame, 0), 32);
    lastFrame = now;
    time += delta;

    let color: string;
    if (state.calm) {
      const position = (time / colorCycleTime) % strobeColors.length;
      const current = strobeColors[Math.floor(position)];
      const next = strobeColors[(Math.floor(position) + 1) % strobeColors.length];
      const blend = position % 1;
      const r = Math.round(current.r + (next.r - current.r) * blend);
      const g = Math.round(current.g + (next.g - current.g) * blend);
      const b = Math.round(current.b + (next.b - current.b) * blend);
      color = `rgb(${r}, ${g}, ${b})`;
    } else {
      const periodMs = 500;
      const flashMs = 220;
      const phase = time % periodMs;
      const flash = strobeColors[Math.floor(time / periodMs) % strobeColors.length];
      color = phase < flashMs
        ? `rgb(${flash.r}, ${flash.g}, ${flash.b})`
        : palette.night;
    }

    ctx!.setTransform(1, 0, 0, 1, 0, 0);
    ctx!.fillStyle = color;
    ctx!.fillRect(0, 0, canvas!.width, canvas!.height);
    document.documentElement.style.background = color;
    document.body.style.background = color;
    app?.style.setProperty("--show-color", color);

    if (state.screen === "show") requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.screen !== "join" && state.wakeLock === null) {
    void requestWakeLock();
  }
});

renderJoin();
