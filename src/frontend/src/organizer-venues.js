import { withStage } from "./stage-param";
// The organizer's Venues tab: pick the venue in use, draw the crowd area on the map and mark the stage.
// The fine grid (what brand patterns use) and the 3 x 3 zones fans see are made from that, here for the
// preview and on the server for real (src/backend/src/venue.mjs). Kept apart from organizer.html.
import L from "leaflet";
import "leaflet/dist/leaflet.css";

const M_PER_DEG = 111_320;
const CELL_M = 30; // how far apart phone location can tell two people outdoors (the server's default too)
const MIN_CELL_M = 10; // the closest phone location can ever tell two people apart, under open sky (the server's minimum too)
const MAX_GRID = 20;
const ZONE_ROWS = [["F", "Front"], ["M", "Middle"], ["B", "Back"]];
const ZONE_COLS = [["L", "left"], ["C", "centre"], ["R", "right"]];
const ZONE_COLORS = {
  FL: "#ff7ac6", FC: "#7cf5c4", FR: "#6fd3ff",
  ML: "#b9a7ff", MC: "#ffe66d", MR: "#8ef0ff",
  BL: "#ffb38a", BC: "#a3e635", BR: "#ff8f9c",
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const clone = (v) => JSON.parse(JSON.stringify(v));
const $ = (id) => document.getElementById(id);
const rad = (d) => (d * Math.PI) / 180;

// ------------------------------------------------------------ the grid, as the server makes it
const metres = (o, p) => ({ e: (p.lng - o.lng) * M_PER_DEG * Math.cos(rad(o.lat)), n: (p.lat - o.lat) * M_PER_DEG });
const latLng = (o, e, n) => ({ lat: o.lat + n / M_PER_DEG, lng: o.lng + e / (M_PER_DEG * Math.cos(rad(o.lat))) });

function placeFromOutline(outline, stage) {
  const o = { lat: outline.reduce((s, p) => s + p.lat, 0) / outline.length, lng: outline.reduce((s, p) => s + p.lng, 0) / outline.length };
  const st = metres(o, stage);
  const bearing = ((Math.atan2(st.e, st.n) * 180) / Math.PI + 360) % 360;
  const t = rad(bearing);
  const pts = outline.map((p) => { const m = metres(o, p); return { u: m.e * Math.sin(t) + m.n * Math.cos(t), v: m.e * Math.cos(t) - m.n * Math.sin(t) }; });
  const uMin = Math.min(...pts.map((p) => p.u)), uMax = Math.max(...pts.map((p) => p.u));
  const vMin = Math.min(...pts.map((p) => p.v)), vMax = Math.max(...pts.map((p) => p.v));
  const uc = (uMin + uMax) / 2, vc = (vMin + vMax) / 2;
  const c = latLng(o, uc * Math.sin(t) + vc * Math.cos(t), uc * Math.cos(t) - vc * Math.sin(t));
  return { lat: c.lat, lng: c.lng, widthM: Math.max(5, vMax - vMin), depthM: Math.max(5, uMax - uMin), bearingDeg: bearing };
}

function gridPoint(place, grid, row, col) {
  const t = rad(place.bearingDeg);
  const toStage = place.depthM / 2 - (row / grid.rows) * place.depthM;
  const right = (col / grid.cols) * place.widthM - place.widthM / 2;
  return latLng(place, toStage * Math.sin(t) + right * Math.cos(t), toStage * Math.cos(t) - right * Math.sin(t));
}

function insidePolygon(p, poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const a = poly[i], b = poly[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat) && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) hit = !hit;
  }
  return hit;
}

const zoneOf = (r, c, rows, cols) => {
  const zr = Math.min(2, Math.floor(((r + 0.5) / rows) * 3)), zc = Math.min(2, Math.floor(((c + 0.5) / cols) * 3));
  return `${ZONE_ROWS[zr][0]}${ZONE_COLS[zc][0]}`;
};
const zoneName = (id) => `${ZONE_ROWS.find((z) => z[0] === id[0])[1]} ${ZONE_COLS.find((z) => z[0] === id[1])[1]}`;

/** The grid for a draft: its frame, rows x cols, and each square's zone (null outside the outline). */
function gridOf(v) {
  if (!v.outline || v.outline.length < 3 || !v.stage) {
    return { place: null, rows: 3, cols: 3, cells: [0, 1, 2].map((r) => [0, 1, 2].map((c) => zoneOf(r, c, 3, 3))) };
  }
  const place = placeFromOutline(v.outline, v.stage);
  const cell = v.cellM || CELL_M;
  const fit = (m) => Math.max(1, Math.min(MAX_GRID, Math.round(m / cell)));
  const rows = fit(place.depthM), cols = fit(place.widthM);
  const cells = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) =>
    (insidePolygon(gridPoint(place, { rows, cols }, r + 0.5, c + 0.5), v.outline) ? zoneOf(r, c, rows, cols) : null)));
  if (!cells.some((row) => row.some(Boolean))) cells[Math.floor(rows / 2)][Math.floor(cols / 2)] = zoneOf(Math.floor(rows / 2), Math.floor(cols / 2), rows, cols);
  return { place, rows, cols, cells };
}

const TEMPLATE = `
  <section class="venues">
    <aside class="card">
      <h2>Venues</h2>
      <p class="note">The one in use is where fans are placed. The built-in ones are demos: changing one saves your own copy.</p>
      <div id="vList"></div>
      <button class="btn secondary" id="vNew" type="button" style="width:100%">+ New venue</button>
    </aside>
    <section class="card">
      <div class="v-head"><h2 id="vTitle">Venue</h2><span class="tag-on" id="vInUse"></span></div>
      <form class="form" id="vForm" autocomplete="off" onsubmit="return false">
        <label>Name<input type="text" id="vName" maxlength="80" required></label>
        <label class="check"><input type="checkbox" id="vLocate"> Phones find their zone by location</label>
        <div class="v-tools">
          <button class="btn secondary" id="vDraw" type="button">Draw the crowd area</button>
          <button class="btn secondary" id="vStage" type="button">Mark the stage</button>
          <button class="btn secondary" id="vHere" type="button">Go to where I am</button>
        </div>
        <p class="v-hint" id="vHint"></p>
        <div id="vMap"></div>
        <label>One square every <span class="hint2" id="vCellTxt"></span><input type="range" id="vCell" min="${MIN_CELL_M}" max="100" step="5">
          <span class="hint2">How far apart phone location can tell two people. 30 m suits an outdoor crowd; ${MIN_CELL_M} m is the closest phones can ever tell people apart, and only under open sky. The grid follows it.</span></label>
      </form>
    </section>
    <aside class="card">
      <h2>What fans see</h2>
      <p class="note">Fans pick, or are placed in, one of these zones. Each zone is a third of the area from the stage back, and a third from left to right.</p>
      <div class="v-stage">STAGE</div>
      <div id="vZones"></div>
      <h2 style="margin-top:18px">The grid behind it</h2>
      <p class="note" id="vGridNote"></p>
      <div class="v-stage" id="vGridStage">STAGE</div>
      <div id="vGrid"></div>
      <p class="note" id="vStatus"></p>
      <div class="v-actions">
        <button class="btn secondary" id="vDelete" type="button">Delete</button>
        <button class="btn secondary" id="vSave" type="button">Save</button>
        <button class="btn" id="vUse" type="button">Use for the show</button>
      </div>
    </aside>
  </section>`;

const STYLE = `
  .venues { display: grid; grid-template-columns: minmax(240px, 290px) minmax(320px, 1fr) minmax(280px, 340px); gap: 16px; max-width: 1440px; margin: 0 auto; align-items: start; }
  @media (max-width: 1100px) { .venues { grid-template-columns: 1fr 1fr; } .venues > :first-child { grid-column: 1 / -1; } }
  @media (max-width: 700px) { .venues { grid-template-columns: 1fr; } }
  /* the venue list, in the pattern designer's look (its own class: the designer binds every .piece) */
  .v-item { display: grid; grid-template-columns: 34px 1fr auto; gap: 10px; align-items: center; width: 100%; text-align: left; border: 1px solid var(--line); border-radius: 4px; padding: 10px; margin: 8px 0; background: var(--black); color: var(--text); }
  .v-item.sel { border-color: var(--mint); }
  .v-item .ico { font-size: 22px; text-align: center; } .v-item .nm { font-weight: 800; } .v-item .sub2 { color: var(--dim); font-size: 12px; }
  .v-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 12px; }
  .v-tools { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; }
  .v-tools .btn.on { border-color: var(--mint); color: var(--mint); background: rgba(124, 245, 196, .1); }
  .v-hint { margin: 0; min-height: 20px; color: #ffe66d; font-size: 13px; }
  #vMap { height: 420px; border-radius: 4px; background: var(--inset); }
  #vMap.drawing { cursor: crosshair; }
  .v-stage { background: #3A332D; color: var(--dim); text-align: center; font-size: 11px; font-weight: 800; letter-spacing: .1em; border-radius: 0; padding: 3px; margin: 10px auto 0; }
  #vZones { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; }
  #vZones span { min-height: 46px; border-radius: 0; display: grid; place-items: center; text-align: center; color: #14110F; font-size: 12px; font-weight: 800; padding: 4px; }
  #vZones span.none { background: rgba(239, 232, 220, .05); color: var(--dim); font-weight: 500; }
  #vGrid { display: grid; gap: 1px; margin: 0 auto; }
  #vGrid i { aspect-ratio: 1; border-radius: 2px; background: rgba(239, 232, 220, .05); }
  .v-actions { display: grid; grid-template-columns: auto 1fr 1.4fr; gap: 8px; margin-top: 10px; }
  #vStatus.bad { color: var(--bad); }
  .leaflet-container { font: 12px system-ui; }
`;

/**
 * Sets up the Venues tab inside `root`.
 * `key` is the organizer key; `onChange` runs when the venue in use changes or is saved.
 * Returns refresh() and drawCrowdGrid(ctx, box), which shades the live crowd map with the zones in use.
 */
export function setupVenues({ root, key, onChange = () => {} }) {
  const style = document.createElement("style");
  style.textContent = STYLE;
  document.head.append(style);
  root.innerHTML = TEMPLATE;

  let venues = [], activeId = null, draft = null, dirty = false, mode = null, pendingFit = false;
  const headers = { "Content-Type": "application/json", "X-Organizer-Key": key };
  async function api(path, method = "GET", body) {
    const res = await fetch(withStage(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `The server said ${res.status}.`);
    return data;
  }
  const status = (text, bad = false) => { $("vStatus").textContent = text; $("vStatus").classList.toggle("bad", bad); };
  const drawn = () => Boolean(draft?.outline && draft.outline.length >= 3 && draft.stage);

  // ------------------------------------------------------------ the map
  const map = L.map($("vMap"), { zoomControl: true, doubleClickZoom: false }).setView([44.4268, 26.1025], 13);
  const streets = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" });
  const photo = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Imagery &copy; Esri" });
  photo.addTo(map);
  L.control.layers({ "Satellite": photo, "Streets": streets }, {}, { position: "topright" }).addTo(map);
  const gridLayer = L.layerGroup().addTo(map);
  const editLayer = L.layerGroup().addTo(map);
  const dot = (color, size) => L.divIcon({ className: "", html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:2px solid #14110F"></div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
  const stageIcon = L.divIcon({ className: "", html: '<div style="transform:translate(-50%,-50%);display:inline-block;padding:3px 8px;border-radius:0;background:#FF4FA3;color:#14110F;font:800 11px Schibsted Grotesk,system-ui;letter-spacing:.1em;white-space:nowrap;cursor:move">STAGE</div>', iconSize: [0, 0] });

  map.on("click", (e) => {
    if (!draft) return;
    if (mode === "draw") {
      draft.outline = [...(draft.outline || []), { lat: e.latlng.lat, lng: e.latlng.lng }];
      changed();
    } else if (mode === "stage") {
      draft.stage = { lat: e.latlng.lat, lng: e.latlng.lng };
      setMode(null);
      changed();
    }
  });

  function drawEdit() {
    editLayer.clearLayers();
    if (!draft) return;
    const o = draft.outline || [];
    if (o.length >= 2) L.polygon(o.map((p) => [p.lat, p.lng]), { color: "#ffffff", weight: 2, dashArray: mode === "draw" ? "6 6" : null, fill: false, interactive: false }).addTo(editLayer);
    o.forEach((p, i) => {
      const m = L.marker([p.lat, p.lng], { draggable: true, icon: dot(i === 0 && mode === "draw" ? "#7cf5c4" : "#ffffff", 14), title: "Drag to move. Double-click to remove." }).addTo(editLayer);
      m.on("drag", () => { const q = m.getLatLng(); draft.outline[i] = { lat: q.lat, lng: q.lng }; touched(); drawGrid(); });
      m.on("dragend", () => changed());
      m.on("click", () => { if (mode === "draw" && i === 0 && o.length >= 3) setMode(null); });
      m.on("dblclick", () => { if (draft.outline.length > 3 || mode === "draw") { draft.outline.splice(i, 1); changed(); } });
    });
    if (draft.stage) {
      const s = L.marker([draft.stage.lat, draft.stage.lng], { draggable: true, icon: stageIcon, title: "The stage. Drag to move." }).addTo(editLayer);
      s.on("drag", () => { const q = s.getLatLng(); draft.stage = { lat: q.lat, lng: q.lng }; touched(); drawGrid(); });
      s.on("dragend", () => changed());
    }
  }

  function drawGrid(fit = false) {
    gridLayer.clearLayers();
    if (!drawn()) return;
    const g = gridOf(draft);
    const grid = { rows: g.rows, cols: g.cols };
    const pt = (r, c) => { const p = gridPoint(g.place, grid, r, c); return [p.lat, p.lng]; };
    for (let r = 0; r < g.rows; r += 1) for (let c = 0; c < g.cols; c += 1) {
      const z = g.cells[r][c];
      L.polygon([pt(r, c), pt(r, c + 1), pt(r + 1, c + 1), pt(r + 1, c)], {
        color: "#ffffff", weight: 0.5, opacity: z ? 0.5 : 0.15, fillColor: z ? ZONE_COLORS[z] : "#000", fillOpacity: z ? 0.35 : 0, interactive: false,
      }).addTo(gridLayer);
    }
    // the thirds that make the fans' zones
    for (const k of [1, 2]) {
      L.polyline([pt((g.rows * k) / 3, 0), pt((g.rows * k) / 3, g.cols)], { color: "#14110F", weight: 2, opacity: 0.7, interactive: false }).addTo(gridLayer);
      L.polyline([pt(0, (g.cols * k) / 3), pt(g.rows, (g.cols * k) / 3)], { color: "#14110F", weight: 2, opacity: 0.7, interactive: false }).addTo(gridLayer);
    }
    L.polyline([pt(0, 0), pt(0, g.cols)], { color: "#ff7ac6", weight: 5, interactive: false }).addTo(gridLayer);
    if (fit && !$("vMap").clientWidth) pendingFit = true; // fit once the map has a size
    else if (fit) {
      pendingFit = false;
      map.invalidateSize({ pan: false });
      map.fitBounds(L.latLngBounds([...draft.outline.map((p) => [p.lat, p.lng]), [draft.stage.lat, draft.stage.lng]]).pad(0.25), { animate: false });
    }
  }

  function setMode(m) {
    mode = m;
    $("vDraw").classList.toggle("on", m === "draw");
    $("vStage").classList.toggle("on", m === "stage");
    $("vDraw").textContent = m === "draw" ? "Done drawing" : draft?.outline?.length ? "Draw it again" : "Draw the crowd area";
    $("vMap").classList.toggle("drawing", Boolean(m));
    setHint(); drawEdit();
  }
  function setHint() {
    const n = draft?.outline?.length || 0;
    $("vHint").textContent = mode === "draw"
      ? (n < 3 ? `Click around the edge of where the crowd stands (${n} point${n === 1 ? "" : "s"} so far).` : "Keep clicking, or click the green first point (or Done drawing) to finish.")
      : mode === "stage" ? "Click where the stage is."
        : !draft ? "" : n < 3 ? (draft.locate ? "Draw the crowd area to start." : "Indoors, drawing is optional: without it fans just pick a zone.")
          : !draft.stage ? "Now mark where the stage is." : "Drag a corner or the stage to adjust; double-click a corner to remove it.";
  }
  /** Something on the map changed: redraw it and the previews. */
  function changed() { touched(); drawEdit(); drawGrid(); renderPreview(); setHint(); }

  $("vDraw").onclick = () => {
    if (mode === "draw") { setMode(null); return; }
    draft.outline = [];
    setMode("draw");
    changed();
  };
  $("vStage").onclick = () => setMode(mode === "stage" ? null : "stage");
  $("vHere").onclick = () => {
    if (!navigator.geolocation) { status("This browser can't share its location.", true); return; }
    status("Finding where you are...");
    navigator.geolocation.getCurrentPosition(
      (pos) => { map.setView([pos.coords.latitude, pos.coords.longitude], 18); status("The map is around you now."); },
      (err) => status(err.code === err.PERMISSION_DENIED ? "Location permission was denied in this browser." : "Your location could not be found.", true),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 10_000 },
    );
  };

  // ------------------------------------------------------------ the venue list
  function renderList() {
    $("vList").innerHTML = venues.map((v) => `
      <button class="v-item${draft && v.id === draft.id ? " sel" : ""}" type="button" data-venue="${esc(v.id)}">
        <span class="ico">${v.locate ? "\u{1F4CD}" : "\u{1F3E0}"}</span>
        <span><span class="nm">${esc(v.name)}</span><br><span class="sub2">${v.outline ? `${v.rows} × ${v.cols} grid` : "3 × 3 zones"} · ${v.locate ? "found by location" : "fans pick"}${v.builtIn ? " · demo" : ""}</span></span>
        <span class="tag-on">${v.id === activeId ? "in use" : ""}</span>
      </button>`).join("");
    $("vList").querySelectorAll("[data-venue]").forEach((b) => { b.onclick = () => select(b.dataset.venue); });
  }

  function select(id) {
    if (dirty && !confirm("Leave this venue without saving your changes?")) return;
    const v = venues.find((x) => x.id === id);
    if (!v) return;
    draft = clone(v); dirty = false;
    status(v.builtIn ? "A built-in demo venue. Your changes are saved as your own copy." : "");
    renderAll(true);
  }

  // ------------------------------------------------------------ the form and previews
  function renderForm() {
    const v = draft;
    $("vTitle").textContent = v.id ? v.name : "New venue";
    $("vInUse").textContent = v.id && v.id === activeId ? "in use" : "";
    if (document.activeElement !== $("vName")) $("vName").value = v.name;
    $("vLocate").checked = v.locate;
    $("vCell").value = String(v.cellM || CELL_M); $("vCellTxt").textContent = `${v.cellM || CELL_M} m`;
    $("vDelete").disabled = !v.id || v.builtIn || v.id === activeId;
    $("vUse").textContent = v.id && v.id === activeId && !dirty ? "In use for the show" : dirty || !v.id ? "Save and use for the show" : "Use for the show";
    $("vUse").disabled = Boolean(v.id && v.id === activeId && !dirty);
    $("vSave").disabled = !dirty;
  }

  function renderPreview() {
    const g = gridOf(draft);
    const count = {};
    for (const row of g.cells) for (const z of row) if (z) count[z] = (count[z] || 0) + 1;
    $("vZones").innerHTML = ZONE_ROWS.map(([r]) => ZONE_COLS.map(([c]) => {
      const id = r + c;
      return count[id] ? `<span style="background:${ZONE_COLORS[id]}">${zoneName(id)}</span>` : `<span class="none">not in the area</span>`;
    }).join("")).join("");
    $("vGridNote").textContent = g.place
      ? `${g.rows} × ${g.cols} squares of about ${Math.round(g.place.depthM / g.rows)} × ${Math.round(g.place.widthM / g.cols)} m. Brand patterns are drawn on these squares; fans see the zones above.`
      : "Without a drawing, the grid is the 3 × 3 zones themselves.";
    const width = `${Math.min(100, Math.max(40, g.cols * 9))}%`;
    $("vGrid").style.gridTemplateColumns = `repeat(${g.cols}, 1fr)`;
    $("vGrid").style.width = width; $("vGridStage").style.width = width;
    $("vGrid").innerHTML = g.cells.map((row) => row.map((z) => `<i${z ? ` style="background:${ZONE_COLORS[z]}"` : ""}></i>`).join("")).join("");
    renderForm();
  }

  function renderAll(fit = false) {
    renderList(); setMode(null); renderPreview(); drawGrid(fit && drawn());
  }
  function touched() { dirty = true; renderForm(); }

  $("vName").oninput = () => { draft.name = $("vName").value; touched(); };
  $("vLocate").onchange = () => { draft.locate = $("vLocate").checked; touched(); setHint(); };
  $("vCell").oninput = () => { draft.cellM = Number($("vCell").value); changed(); };

  $("vNew").onclick = () => {
    if (dirty && !confirm("Leave this venue without saving your changes?")) return;
    draft = { id: null, name: "New venue", builtIn: false, locate: true, outline: [], stage: null, cellM: CELL_M };
    dirty = true;
    status("Move the map to the venue (or Go to where I am), then draw the crowd area.");
    renderAll();
    setMode("draw");
  };

  async function save() {
    const hasOutline = draft.outline && draft.outline.length >= 3;
    if (hasOutline && !draft.stage) throw new Error("Mark where the stage is first.");
    const body = { name: draft.name, locate: draft.locate, outline: hasOutline ? draft.outline : null, stage: hasOutline ? draft.stage : null, cellM: Math.max(MIN_CELL_M, draft.cellM || CELL_M) };
    const wasBuiltIn = draft.builtIn;
    const saved = draft.id ? await api(`/api/organizer/venues/${encodeURIComponent(draft.id)}`, "PUT", body) : await api("/api/organizer/venues", "POST", body);
    dirty = false;
    await load(saved.id);
    status(wasBuiltIn ? `Saved as your own copy, "${saved.name}".` : "Saved.");
    if (saved.id === activeId) onChange();
    return saved;
  }
  $("vSave").onclick = () => save().catch((e) => status(e.message, true));
  $("vUse").onclick = async () => {
    try {
      const saved = dirty || !draft.id ? await save() : draft;
      await api("/api/organizer/venues/active", "PUT", { id: saved.id });
      await load(saved.id);
      status("In use. Phones already in the show find their zone again.");
      onChange();
    } catch (e) { status(e.message, true); }
  };
  $("vDelete").onclick = async () => {
    if (!draft?.id || !confirm(`Delete "${draft.name}"?`)) return;
    try { await api(`/api/organizer/venues/${encodeURIComponent(draft.id)}`, "DELETE"); dirty = false; await load(activeId); status("Deleted."); } catch (e) { status(e.message, true); }
  };

  async function load(selectId) {
    const data = await api("/api/organizer/venues");
    venues = data.venues; activeId = data.activeId;
    if (!dirty) {
      const pick = venues.find((v) => v.id === (selectId ?? draft?.id)) || venues.find((v) => v.id === activeId);
      draft = clone(pick);
      renderAll(true);
    } else renderList();
  }

  // A hidden tab has no size, so Leaflet places everything drawn meanwhile against a 0 x 0 map. When the map
  // gets its size back (the tab is shown, the window or layout changes), redraw both the outline and the grid
  // from their lat/lng, so the drawing sits where it was drawn on the photo.
  let lastSize = "";
  new ResizeObserver(() => {
    const el = $("vMap");
    if (!el.clientWidth || !el.clientHeight) { lastSize = ""; return; } // hidden: redraw when it shows again
    const size = `${el.clientWidth}x${el.clientHeight}`;
    if (size === lastSize) return;
    lastSize = size;
    map.invalidateSize({ pan: false });
    if (draft) { drawEdit(); drawGrid(pendingFit && drawn()); }
  }).observe($("vMap"));

  load().catch((e) => status(e.message, true));

  return {
    refresh: () => load().catch(() => {}),
    /** Shade the live crowd map with the zones of the venue in use (the phones' dots sit on the same grid). */
    drawCrowdGrid(x, { top, bottom, left, right }) {
      const v = venues.find((y) => y.id === activeId);
      if (!v) return false;
      const g = gridOf(v);
      const cw = (right - left) / g.cols, ch = (bottom - top) / g.rows;
      for (let r = 0; r < g.rows; r += 1) for (let c = 0; c < g.cols; c += 1) {
        const z = g.cells[r][c];
        if (!z) continue;
        x.fillStyle = `${ZONE_COLORS[z]}1f`;
        x.fillRect(left + c * cw + 0.5, top + r * ch + 0.5, cw - 1, ch - 1);
      }
      x.font = "11px system-ui"; x.textAlign = "center"; x.fillStyle = "rgba(245,240,255,.35)";
      for (let zr = 0; zr < 3; zr += 1) for (let zc = 0; zc < 3; zc += 1) {
        const id = ZONE_ROWS[zr][0] + ZONE_COLS[zc][0];
        if (g.cells.some((row) => row.includes(id))) x.fillText(zoneName(id), left + ((zc + 0.5) / 3) * (right - left), top + ((zr + 0.5) / 3) * (bottom - top));
      }
      return true;
    },
  };
}
