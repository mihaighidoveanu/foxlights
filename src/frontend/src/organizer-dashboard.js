import { dotSize, drawPhone, drawSquares, simulatedPhones, simulatedSong } from "./crowd-dots.js";
// The organizer's Dashboard tab: every stage of the festival at once, each crowd lit as its phones are
// right now, sized so all of them fit on one screen without scrolling. Clicking a stage opens its room control.

const SHOW_OF = { fireworks: "Fireworks", ocean: "Ocean", lighters: "Lighters" };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const HEX = /^#[\da-f]{6}$/i;
const scaled = (h, i) => `rgb(${hex(HEX.test(h) ? h : "#ffffff").map((v) => Math.round(v * Math.max(0, Math.min(1, i)))).join(",")})`;

/** What one spot of a stage's crowd shows at room time `now` (the fan app's reading of the show, as the room control draws it). */
function lookAt(st, now, spot) {
  const act = st.cues.filter((c) => c.at <= now && now < c.at + c.dur);
  const t = st.tempos.filter((s) => s.b0 <= now).at(-1) || st.tempos[0];
  const bpm = t ? t.bpm : 120, b0 = t ? t.b0 : 0, bpb = t ? t.bpb : 4;
  const calm = act.some((c) => c.fx === "calm");
  const pulse = (beats, maxHz, peak) => {
    const per = Math.max(beats, Math.ceil(bpm / (60 * maxHz))), period = (60000 / bpm) * per;
    return peak * (0.5 - 0.5 * Math.cos(((Math.max(0, now - b0) % period) / period) * Math.PI * 2));
  };
  if (act.some((c) => c.fx === "blackout")) return { color: "#000000", i: 0 };
  // the AI's mood colours on the beat, one per bar, while the beat laptop is heard
  const m = st.music, pal = m && m.mood && Array.isArray(m.mood.palette) ? m.mood.palette.filter((c) => HEX.test(c)) : [];
  const heard = m && m.lastAt != null && now - m.lastAt < (m.timeoutMs || 4000);
  const bar = Math.floor(Math.max(0, now - b0) / ((60000 / bpm) * bpb));
  const beatColor = st.operatorColor || (heard && pal.length ? pal[bar % pal.length] : "#ffffff");
  const calmColor = st.operatorColor || "#6E5BA8";
  const inSquare = (c) => c.squares && c.squares.some(([r, k]) => r === spot.square[0] && k === spot.square[1]);
  const sel = act.filter((c) => (c.areas && c.areas.includes(spot.area || "")) || inSquare(c)).at(-1) || act.filter((c) => !c.areas && !c.squares).at(-1);
  if (!sel || sel.fx === "calm") return calm ? { color: calmColor, i: pulse(4, 0.5, 0.3) } : { color: beatColor, i: pulse(1, 2, 1) };
  if (sel.p && (sel.p.showpiece === true || SHOW_OF[sel.fx])) {
    const s = sel.p.speed, beats = s === undefined ? 1 : s >= 0.6 ? 1 : s >= 0.3 ? 2 : 4, maxHz = calm ? 1 : 2;
    const turns = sel.p.colors || [sel.p.color || "#FFFFFF"];
    const n = Math.floor(Math.max(0, now - b0) / ((60000 / bpm) * Math.max(beats, Math.ceil(bpm / (60 * maxHz)))));
    return { color: st.operatorColor || turns[n % turns.length], i: pulse(beats, maxHz, (calm ? 0.4 : 1) * (sel.p.intensity ?? 1)) };
  }
  if (sel.fx === "pulse" || sel.fx === "strobe") return { color: sel.p.color || beatColor, i: pulse(1, calm ? 1 : 2, calm ? 0.4 : 1) };
  return { color: (sel.p && sel.p.color) || "#000000", i: 1 };
}

/** What a stage is doing, in a few words. */
function doing(st, now) {
  const act = st.cues.filter((c) => c.at <= now && now < c.at + c.dur);
  if (act.some((c) => c.fx === "blackout")) return "Blackout";
  const piece = act.find((c) => c.p && (c.p.showpiece === true || SHOW_OF[c.fx] || (c.fx === "pattern" && c.p.label)));
  if (piece) return `Playing ${piece.p.label || SHOW_OF[piece.fx] || piece.fx}`;
  const v = st.vote || {};
  if (v.poll) return `Vote open: ${v.poll.options.map((o) => o.label).join(" vs ")}`;
  if (v.phase === "listening") return "Listening before a vote";
  if (v.phase === "locked") return "Vote closed, winner coming up";
  if (act.some((c) => c.fx === "calm")) return "Calm mode";
  return "Pulsing on the beat";
}

export function setupDashboard({ root, key, onOpen }) {
  let stages = [], offset = null, loaded = false, timer = null, frame = 0;
  const tiles = new Map(); // id -> { el, canvas, refs }
  root.innerHTML = '<div class="dash-grid" id="dashGrid"></div><p class="muted dash-empty" id="dashEmpty">Loading the stages...</p>';
  const grid = root.querySelector("#dashGrid");

  // room time, as the phones keep it: the offset from the quickest of a few round trips
  async function syncClock() {
    const best = [];
    for (let k = 0; k < 5; k += 1) {
      const t0 = performance.now();
      try {
        const r = await fetch(`/api/time?t0=${t0}`, { cache: "no-store" }).then((x) => x.json());
        const t3 = performance.now();
        best.push({ rtt: t3 - t0 - (r.t2 - r.t1), off: (r.t1 - t0 + (r.t2 - t3)) / 2 });
      } catch { /* try again on the next round */ }
    }
    if (best.length) offset = best.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;
  }
  const roomNow = () => (offset == null ? null : performance.now() + offset);

  async function load() {
    try {
      const r = await fetch("/api/organizer/stages", { headers: { "X-Organizer-Key": key }, cache: "no-store" });
      if (!r.ok) throw new Error();
      stages = (await r.json()).stages;
      for (const st of stages) { // ?debug=true: made-up phones on Forest and Beach (never Main, kept for the demo)
        const sims = simulatedPhones(st.id, st.venue);
        if (sims.length) { st.clients = [...(st.clients || []), ...sims]; st.phones += sims.length; }
        const song = simulatedSong(st.id); // and the simulated song: Strength of the Titans
        if (song) { st.tempos = song.tempos; st.music = song.music; }
      }
      loaded = true;
      render();
    } catch {
      root.querySelector("#dashEmpty").textContent = "Could not reach the show. Trying again...";
    }
  }

  function layout() {
    // as many columns as make each stage biggest, so they all fit the screen
    const n = Math.max(1, stages.length), top = root.getBoundingClientRect().top;
    const H = Math.max(260, window.innerHeight - top - 24), W = root.clientWidth || window.innerWidth - 48, gap = 16;
    let best = { cols: 1, score: 0 };
    for (let cols = 1; cols <= n; cols += 1) {
      const rows = Math.ceil(n / cols), w = (W - gap * (cols - 1)) / cols, h = (H - gap * (rows - 1)) / rows;
      const score = Math.min(w, h * 1.35);
      if (score > best.score) best = { cols, score };
    }
    root.style.height = `${H}px`;
    grid.style.gridTemplateColumns = `repeat(${best.cols}, minmax(0, 1fr))`;
    grid.style.gridTemplateRows = `repeat(${Math.ceil(n / best.cols)}, minmax(0, 1fr))`;
  }

  function render() {
    root.querySelector("#dashEmpty").hidden = loaded && stages.length > 0;
    for (const id of [...tiles.keys()]) if (!stages.some((s) => s.id === id)) { tiles.get(id).el.remove(); tiles.delete(id); }
    for (const st of stages) {
      let t = tiles.get(st.id);
      if (!t) {
        const el = document.createElement("button");
        el.type = "button"; el.className = "card dash-tile";
        el.innerHTML = `<div class="dash-head"><h2></h2><span class="count"><b></b><span></span></span></div>
          <div class="dash-crowd"><canvas aria-label="This stage's crowd, as its phones light right now"></canvas></div>
          <div class="dash-foot"><span class="dash-doing"></span><span class="dash-ear"><span class="led"></span><span></span></span></div>`;
        el.onclick = () => onOpen(st.id);
        grid.append(el);
        t = { el, canvas: el.querySelector("canvas") };
        tiles.set(st.id, t);
      }
      t.el.querySelector("h2").textContent = st.name;
      t.el.querySelector(".count b").textContent = st.phones;
      t.el.querySelector(".count span").textContent = st.phones === 1 ? "phone" : "phones";
      t.el.title = `Open the room control for ${st.name}`;
    }
    layout();
  }

  function drawTile(st, t, now) {
    const c = t.canvas, box = c.parentElement, dpr = window.devicePixelRatio || 1;
    const w = Math.max(10, box.clientWidth), h = Math.max(10, box.clientHeight);
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#14110F"; g.fillRect(0, 0, w, h);
    const sw = w * 0.5;
    g.fillStyle = "#3A332D"; g.fillRect((w - sw) / 2, 6, sw, 18);
    g.fillStyle = "#A89C8E"; g.font = "700 11px 'Schibsted Grotesk', system-ui"; g.textAlign = "center"; g.fillText("STAGE", w / 2, 19);
    const top = 32, left = 8, right = w - 8, bottom = h - 8;
    const v = st.venue || {}, rows = v.rows || 3, cols = v.cols || 3;
    // the venue's squares faintly, and every phone where its fan stands, lit as that phone is
    drawSquares(g, rows, cols, v.cells, { left, top, right, bottom });
    const phones = st.clients || [], size = dotSize(right - left, bottom - top, phones.length);
    if (!phones.length) {
      g.fillStyle = "#A89C8E"; g.font = "12px 'Schibsted Grotesk', system-ui"; g.textAlign = "center";
      g.fillText("No phones yet", w / 2, (top + bottom) / 2);
    }
    for (const p of phones) {
      const px = Math.max(0, Math.min(1, p.x)), py = Math.max(0, Math.min(1, p.y));
      const r = Math.min(rows - 1, Math.floor(py * rows)), k = Math.min(cols - 1, Math.floor(px * cols));
      const area = p.area ?? (Array.isArray(v.cells) && v.cells[r] ? v.cells[r][k] : null);
      const look = now == null ? { color: "#221D19", i: 1 } : lookAt(st, now, { area, square: [r, k] });
      drawPhone(g, left + px * (right - left), top + py * (bottom - top), size, scaled(look.color, 0.12 + 0.88 * look.i), look.color, look.i);
    }
  }

  function tick() {
    frame = requestAnimationFrame(tick);
    if (!root.classList.contains("on") || !loaded) return;
    const now = roomNow();
    for (const st of stages) {
      const t = tiles.get(st.id); if (!t) continue;
      drawTile(st, t, now);
      t.el.querySelector(".dash-doing").textContent = now == null ? "" : doing(st, now);
      const m = st.music, heard = m && m.lastAt != null && now != null && now - m.lastAt < (m.timeoutMs || 4000);
      const bpm = (st.tempos.filter((s) => now != null && s.b0 <= now).at(-1) || st.tempos[0] || {}).bpm;
      t.el.querySelector(".dash-ear .led").className = `led ${heard ? "ok" : m && m.lastAt != null ? "bad" : ""}`;
      const mood = heard && m.insight && m.insight.name ? `${m.insight.name}, ` : "";
      t.el.querySelector(".dash-ear span:last-child").textContent = `${heard ? mood : m && m.lastAt != null ? "music lost, " : "steady beat, "}${bpm ? Math.round(bpm) : "--"} BPM`;
    }
  }

  return {
    /** Start or stop asking the show for the stages, as the tab opens and closes. */
    show(on) {
      clearInterval(timer); timer = null;
      if (!on) return;
      if (offset == null) syncClock();
      load();
      timer = setInterval(load, 700);
      requestAnimationFrame(layout);
      if (!frame) frame = requestAnimationFrame(tick);
    },
    layout,
    stages: () => stages,
  };
}
