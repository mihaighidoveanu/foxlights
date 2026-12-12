// The organizer's Venues tab: pick the venue in use, place it on the map, paint grid squares into areas.
// Kept apart from organizer.html so the other organizer tabs stay untouched.
import L from "leaflet";
import "leaflet/dist/leaflet.css";

const COLORS = ["#7cf5c4", "#ff7ac6", "#6fd3ff", "#ffe66d", "#ffb38a", "#b9a7ff", "#a3e635", "#ff8f9c", "#8ef0ff", "#f0abfc"];
const M_PER_DEG = 111_320;
const DEFAULT_SIZE = { widthM: 60, depthM: 40, bearingDeg: 0 };
const CELL_M = 30; // how far apart phone location can tell two people outdoors (the server's default too)
const MAX_GRID = 20;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const clone = (v) => JSON.parse(JSON.stringify(v));
const $ = (id) => document.getElementById(id);

/** A point on the venue grid, in squares from the stage-left corner, as a map location. */
function gridPoint(place, grid, row, col) {
  const t = (place.bearingDeg * Math.PI) / 180;
  const toStage = place.depthM / 2 - (row / grid.rows) * place.depthM;
  const right = (col / grid.cols) * place.widthM - place.widthM / 2;
  const east = toStage * Math.sin(t) + right * Math.cos(t);
  const north = toStage * Math.cos(t) - right * Math.sin(t);
  return [place.lat + north / M_PER_DEG, place.lng + east / (M_PER_DEG * Math.cos((place.lat * Math.PI) / 180))];
}

const colorOf = (venue, areaId) => {
  const i = venue.areas.findIndex((a) => a.id === areaId);
  return i < 0 ? null : venue.areas[i].color || COLORS[i % COLORS.length];
};

const TEMPLATE = `
  <section class="venues">
    <aside class="card">
      <h2>Venues</h2>
      <p class="note">The one in use decides the areas fans are placed in. The built-in ones are demos: changing one saves your own copy.</p>
      <div id="vList"></div>
      <button class="btn secondary" id="vNew" type="button" style="width:100%">+ New venue</button>
    </aside>
    <section class="card">
      <div class="v-head"><h2 id="vTitle">Venue</h2><span class="tag-on" id="vInUse"></span></div>
      <form class="form" id="vForm" autocomplete="off">
        <label>Name<input type="text" id="vName" maxlength="80" required></label>
        <label class="check"><input type="checkbox" id="vLocate"> Phones find their area by location</label>
        <p class="note" id="vLocateNote"></p>
        <div id="vPlaceBox">
          <div id="vMap"></div>
          <div class="v-row">
            <button class="btn secondary" id="vHere" type="button">Put it where I am</button>
            <button class="btn secondary" id="vCentre" type="button">Move it to the map's centre</button>
          </div>
          <p class="note">Drag the white dot to move the venue. The thick edge is the stage.</p>
          <div class="v-sliders">
            <label>Width <span class="hint2" id="vWidthTxt"></span><input type="range" id="vWidth" min="10" max="600" step="5"></label>
            <label>Depth, from the stage back <span class="hint2" id="vDepthTxt"></span><input type="range" id="vDepth" min="10" max="600" step="5"></label>
            <label>Turn <span class="hint2" id="vTurnTxt"></span><input type="range" id="vTurn" min="0" max="359" step="1"></label>
            <label>One square every <span class="hint2" id="vCellTxt"></span><input type="range" id="vCell" min="10" max="100" step="5">
              <span class="hint2">How far apart phone location can tell two people. About 30 m in an outdoor crowd; the grid follows it.</span></label>
          </div>
        </div>
      </form>
    </section>
    <aside class="card">
      <h2>Areas</h2>
      <p class="note">Pick an area, then click or drag across squares to paint it. The stage is at the top.</p>
      <p class="note" id="vSizeNote"></p>
      <div class="v-size">
        <label>Rows<select id="vRows"></select></label>
        <label>Columns<select id="vCols"></select></label>
      </div>
      <div class="v-stage">STAGE</div>
      <div id="vGrid"></div>
      <div id="vAreas"></div>
      <div class="v-row">
        <button class="btn secondary" id="vAddArea" type="button">+ Add area</button>
        <button class="btn secondary" id="vEraser" type="button">Eraser</button>
      </div>
      <p class="note" id="vStatus"></p>
      <div class="v-actions">
        <button class="btn secondary" id="vDelete" type="button">Delete</button>
        <button class="btn secondary" id="vSave" type="button">Save</button>
        <button class="btn" id="vUse" type="button">Use for the show</button>
      </div>
    </aside>
  </section>`;

const STYLE = `
  .venues { display: grid; grid-template-columns: minmax(240px, 290px) minmax(320px, 1fr) minmax(280px, 360px); gap: 16px; max-width: 1440px; margin: 0 auto; align-items: start; }
  @media (max-width: 1100px) { .venues { grid-template-columns: 1fr 1fr; } .venues > :first-child { grid-column: 1 / -1; } }
  @media (max-width: 700px) { .venues { grid-template-columns: 1fr; } }
  /* the venue list, in the pattern designer's look (its own class: the designer binds every .piece) */
  .v-item { display: grid; grid-template-columns: 34px 1fr auto; gap: 10px; align-items: center; width: 100%; text-align: left; border: 1px solid var(--line); border-radius: 14px; padding: 10px; margin: 8px 0; background: rgba(30, 27, 46, .4); color: var(--text); }
  .v-item.sel { border-color: var(--mint); }
  .v-item .ico { font-size: 22px; text-align: center; } .v-item .nm { font-weight: 800; } .v-item .sub2 { color: var(--dim); font-size: 12px; }
  .v-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 12px; }
  #vMap { height: 360px; border-radius: 14px; margin-bottom: 10px; background: var(--inset); }
  .v-row { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0; } .v-row .btn { flex: 1; }
  .v-sliders { display: grid; gap: 10px; margin-top: 10px; }
  .v-size { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 10px 0; }
  .v-size label { display: grid; gap: 4px; font-size: 13px; font-weight: 750; color: #dcd4ef; }
  .v-size select { min-height: 36px; border: 1px solid rgba(245, 240, 255, 0.18); border-radius: 10px; background: var(--inset); color: var(--text); padding: 0 8px; }
  .v-stage { background: #3a2f5b; color: var(--dim); text-align: center; font-size: 11px; font-weight: 800; letter-spacing: .1em; border-radius: 8px 8px 0 0; padding: 3px; }
  #vGrid { display: grid; gap: 2px; max-width: 100%; margin-inline: auto; user-select: none; touch-action: none; margin-bottom: 12px; }
  #vGrid button { aspect-ratio: 1; min-height: 0; border: 1px solid rgba(245, 240, 255, .14); border-radius: 4px; padding: 0; background: rgba(30, 27, 46, .6); cursor: crosshair; }
  .v-area { display: grid; grid-template-columns: 26px 1fr 26px; gap: 6px; align-items: center; border: 1px solid var(--line); border-radius: 12px; padding: 6px; margin: 6px 0; }
  .v-area.sel { border-color: var(--mint); background: rgba(124, 245, 196, .06); }
  .v-area .dot { width: 22px; height: 22px; border-radius: 50%; border: 0; padding: 0; }
  .v-area input { min-width: 0; min-height: 30px; border: 1px solid rgba(245, 240, 255, 0.14); border-radius: 8px; background: var(--inset); color: var(--text); padding: 0 8px; font-size: 13px; }
  .v-area .fields { display: grid; gap: 4px; }
  .v-area .x { border: 0; background: none; color: var(--dim); font-size: 16px; padding: 0; }
  .v-area .n { font-size: 11px; color: var(--dim); }
  #vEraser.on { border-color: var(--mint); color: var(--mint); }
  .v-actions { display: grid; grid-template-columns: auto 1fr 1.4fr; gap: 8px; }
  #vStatus.bad { color: var(--bad); }
  .leaflet-container { font: 12px system-ui; }
  .leaflet-tooltip.v-lbl { font-size: 10px; padding: 1px 5px; }
  .v-stage-label { background: #3a2f5b; color: #f5f0ff; border: 0; font-weight: 800; letter-spacing: .1em; box-shadow: none; }
`;

/**
 * Sets up the Venues tab inside `root`.
 * `key` is the organizer key; `onChange` runs when the venue in use changes or is saved.
 * Returns refresh() and drawCrowdGrid(ctx, box), which shades the live crowd map with the areas in use.
 */
export function setupVenues({ root, key, onChange = () => {} }) {
  const style = document.createElement("style");
  style.textContent = STYLE;
  document.head.append(style);
  root.innerHTML = TEMPLATE;

  let venues = [], activeId = null, draft = null, brush = null, dirty = false, painting = false;
  const headers = { "Content-Type": "application/json", "X-Organizer-Key": key };
  async function api(path, method = "GET", body) {
    const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `The server said ${res.status}.`);
    return data;
  }
  const status = (text, bad = false) => { $("vStatus").textContent = text; $("vStatus").classList.toggle("bad", bad); };

  for (const id of ["vRows", "vCols"]) $(id).innerHTML = Array.from({ length: 12 }, (_, i) => `<option>${i + 1}</option>`).join("");

  // ------------------------------------------------------------ the map
  const map = L.map($("vMap"), { zoomControl: true, attributionControl: true }).setView([44.4268, 26.1025], 13);
  const streets = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" });
  const photo = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Imagery &copy; Esri" });
  photo.addTo(map);
  L.control.layers({ "Satellite": photo, "Streets": streets }, {}, { position: "topright" }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  const centre = L.marker([0, 0], {
    draggable: true,
    icon: L.divIcon({ className: "", html: '<div style="width:16px;height:16px;border-radius:50%;background:#fff;border:3px solid #1e1b2e;box-shadow:0 0 6px #000"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }),
  });
  centre.on("drag", () => { const p = centre.getLatLng(); draft.place.lat = p.lat; draft.place.lng = p.lng; touched(false); drawMap(); });

  function drawMap(fit = false) {
    layer.clearLayers();
    if (!draft?.place) { centre.remove(); return; }
    if (fit) map.invalidateSize(); // the map may just have been shown
    const p = draft.place, grid = { rows: draft.rows, cols: draft.cols };
    const owner = cellOwners();
    for (let r = 0; r < draft.rows; r += 1) for (let c = 0; c < draft.cols; c += 1) {
      const color = owner[r][c] && colorOf(draft, owner[r][c]);
      L.polygon([gridPoint(p, grid, r, c), gridPoint(p, grid, r, c + 1), gridPoint(p, grid, r + 1, c + 1), gridPoint(p, grid, r + 1, c)], {
        color: "#ffffff", weight: 0.6, opacity: 0.6, fillColor: color || "#1e1b2e", fillOpacity: color ? 0.45 : 0.15, interactive: false,
      }).addTo(layer);
    }
    for (const a of draft.areas) {
      if (!a.cells.length) continue;
      const r = a.cells.reduce((s, x) => s + x[0] + 0.5, 0) / a.cells.length, c = a.cells.reduce((s, x) => s + x[1] + 0.5, 0) / a.cells.length;
      L.tooltip({ permanent: true, direction: "center", className: "v-lbl", opacity: 0.85 }).setLatLng(gridPoint(p, grid, r, c)).setContent(esc(a.name)).addTo(layer);
    }
    L.polyline([gridPoint(p, grid, 0, 0), gridPoint(p, grid, 0, draft.cols)], { color: "#ff7ac6", weight: 7, interactive: false }).addTo(layer)
      .bindTooltip("STAGE", { permanent: true, direction: "center", className: "v-stage-label" });
    centre.setLatLng([p.lat, p.lng]).addTo(map);
    if (fit) map.fitBounds(L.latLngBounds([gridPoint(p, grid, 0, 0), gridPoint(p, grid, draft.rows, draft.cols), gridPoint(p, grid, 0, draft.cols), gridPoint(p, grid, draft.rows, 0)]).pad(0.4));
  }

  // ------------------------------------------------------------ the venue list
  function renderList() {
    $("vList").innerHTML = venues.map((v) => `
      <button class="v-item${draft && v.id === draft.id ? " sel" : ""}" type="button" data-venue="${esc(v.id)}">
        <span class="ico">${v.locate ? "\u{1F4CD}" : "\u{1F3E0}"}</span>
        <span><span class="nm">${esc(v.name)}</span><br><span class="sub2">${v.areas.length} area${v.areas.length === 1 ? "" : "s"} · ${v.locate ? "found by location" : "fans pick on the map"}${v.builtIn ? " · demo" : ""}</span></span>
        <span class="tag-on">${v.id === activeId ? "in use" : ""}</span>
      </button>`).join("");
    $("vList").querySelectorAll("[data-venue]").forEach((b) => { b.onclick = () => select(b.dataset.venue); });
  }

  function select(id) {
    if (dirty && !confirm("Leave this venue without saving your changes?")) return;
    const v = venues.find((x) => x.id === id);
    if (!v) return;
    draft = clone(v);
    brush = draft.areas[0]?.id ?? null;
    dirty = false;
    status(v.builtIn ? "A built-in demo venue. Your changes are saved as your own copy." : "");
    renderAll(true);
  }

  // ------------------------------------------------------------ the editor
  function cellOwners() {
    const owner = Array.from({ length: draft.rows }, () => Array(draft.cols).fill(null));
    for (const a of draft.areas) for (const [r, c] of a.cells) if (r < draft.rows && c < draft.cols) owner[r][c] = a.id;
    return owner;
  }

  function renderForm() {
    const v = draft;
    $("vTitle").textContent = v.id ? v.name : "New venue";
    $("vInUse").textContent = v.id && v.id === activeId ? "in use" : "";
    $("vName").value = v.name;
    $("vLocate").checked = v.locate;
    $("vPlaceBox").hidden = !v.locate;
    $("vLocateNote").textContent = v.locate
      ? "Fans tap once to share their location; the phone works out their area and only the area is sent. If it can't tell, they pick on the map."
      : "Fans pick their area on a small map of the venue. Best indoors, where phone location is not precise enough.";
    $("vRows").value = String(v.rows); $("vCols").value = String(v.cols);
    $("vRows").disabled = $("vCols").disabled = Boolean(v.locate);
    $("vCell").value = String(v.cellM || CELL_M); $("vCellTxt").textContent = `${v.cellM || CELL_M} m`;
    $("vSizeNote").textContent = v.locate && v.place
      ? `${v.rows} × ${v.cols} squares, each about ${Math.round(v.place.depthM / v.rows)} × ${Math.round(v.place.widthM / v.cols)} m: as fine as phone location can tell people apart.`
      : "";
    const p = v.place || DEFAULT_SIZE;
    $("vWidth").value = String(p.widthM); $("vWidthTxt").textContent = `${Math.round(p.widthM)} m`;
    $("vDepth").value = String(p.depthM); $("vDepthTxt").textContent = `${Math.round(p.depthM)} m`;
    $("vTurn").value = String(Math.round(p.bearingDeg)); $("vTurnTxt").textContent = `the crowd faces ${compass(p.bearingDeg)}`;
    $("vDelete").disabled = !v.id || v.builtIn || v.id === activeId;
    $("vUse").textContent = v.id && v.id === activeId && !dirty ? "In use for the show" : dirty || !v.id ? "Save and use for the show" : "Use for the show";
    $("vUse").disabled = Boolean(v.id && v.id === activeId && !dirty);
    $("vSave").disabled = !dirty;
  }

  function renderGrid() {
    const owner = cellOwners();
    const g = $("vGrid");
    g.style.gridTemplateColumns = `repeat(${draft.cols}, 1fr)`;
    g.style.width = `${Math.min(100, draft.cols * 13)}%`;
    g.previousElementSibling.style.width = g.style.width; g.previousElementSibling.style.marginInline = "auto";
    g.innerHTML = owner.map((row, r) => row.map((id, c) => {
      const color = id && colorOf(draft, id);
      return `<button type="button" data-r="${r}" data-c="${c}" title="${esc(id ? draft.areas.find((a) => a.id === id).name : "No area")}" style="${color ? `background:${color}` : ""}"></button>`;
    }).join("")).join("");
  }

  function renderAreas() {
    $("vAreas").innerHTML = draft.areas.map((a) => `
      <div class="v-area${a.id === brush ? " sel" : ""}" data-area="${esc(a.id)}">
        <button class="dot" type="button" data-brush="${esc(a.id)}" style="background:${colorOf(draft, a.id)}" aria-label="Paint ${esc(a.name)}"></button>
        <span class="fields">
          <input type="text" data-name="${esc(a.id)}" value="${esc(a.name)}" maxlength="80" aria-label="Area name">
          <input type="text" data-landmark="${esc(a.id)}" value="${esc(a.landmark || "")}" maxlength="120" placeholder="Landmark fans will recognise" aria-label="Landmark">
          <span class="n">${a.cells.length} square${a.cells.length === 1 ? "" : "s"}</span>
        </span>
        <button class="x" type="button" data-remove="${esc(a.id)}" aria-label="Remove ${esc(a.name)}">&times;</button>
      </div>`).join("") || '<p class="note">No areas yet. Add one, then paint it on the grid.</p>';
    $("vEraser").classList.toggle("on", brush === null);
    $("vAreas").querySelectorAll("[data-brush]").forEach((b) => { b.onclick = () => { brush = b.dataset.brush; renderAreas(); }; });
    $("vAreas").querySelectorAll(".v-area").forEach((d) => { d.onfocusin = () => { if (brush !== d.dataset.area) { brush = d.dataset.area; d.classList.add("sel"); $("vAreas").querySelectorAll(".v-area").forEach((o) => o !== d && o.classList.remove("sel")); $("vEraser").classList.remove("on"); } }; });
    $("vAreas").querySelectorAll("[data-name]").forEach((i) => { i.oninput = () => { draft.areas.find((a) => a.id === i.dataset.name).name = i.value; touched(); renderGrid(); drawMap(); }; });
    $("vAreas").querySelectorAll("[data-landmark]").forEach((i) => { i.oninput = () => { draft.areas.find((a) => a.id === i.dataset.landmark).landmark = i.value; touched(); }; });
    $("vAreas").querySelectorAll("[data-remove]").forEach((b) => { b.onclick = () => {
      draft.areas = draft.areas.filter((a) => a.id !== b.dataset.remove);
      if (brush === b.dataset.remove) brush = draft.areas[0]?.id ?? null;
      touched(); renderAll();
    }; });
  }

  /** With location on, the grid follows the venue's size and how precise location is; squares outside it are let go. */
  function regrid() {
    if (!draft.locate || !draft.place) return;
    const cell = draft.cellM || (draft.cellM = CELL_M);
    const fit = (m) => Math.max(1, Math.min(MAX_GRID, Math.round(m / cell)));
    const rows = fit(draft.place.depthM), cols = fit(draft.place.widthM);
    if (rows === draft.rows && cols === draft.cols) return;
    // keep the painting where it was on the ground: each new square takes the area under its middle
    for (const a of draft.areas) {
      const old = new Set(a.cells.map(([r, c]) => `${r},${c}`));
      a.cells = [];
      for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) {
        if (old.has(`${Math.floor(((r + 0.5) / rows) * draft.rows)},${Math.floor(((c + 0.5) / cols) * draft.cols)}`)) a.cells.push([r, c]);
      }
    }
    draft.rows = rows; draft.cols = cols;
  }

  function renderAll(fit = false) { renderList(); renderForm(); renderGrid(); renderAreas(); drawMap(fit); }
  function touched(form = true) { dirty = true; if (form) renderForm(); else { $("vSave").disabled = false; renderForm(); } }

  // painting squares
  function paint(target) {
    const r = Number(target?.dataset?.r), c = Number(target?.dataset?.c);
    if (!Number.isInteger(r) || !Number.isInteger(c)) return;
    const owner = cellOwners()[r][c];
    if (owner === brush) return;
    for (const a of draft.areas) a.cells = a.cells.filter(([ar, ac]) => ar !== r || ac !== c);
    const a = draft.areas.find((x) => x.id === brush);
    if (a) a.cells.push([r, c]);
    touched();
    renderGrid(); renderAreas(); drawMap();
  }
  $("vGrid").addEventListener("pointerdown", (e) => { if (!draft) return; painting = true; paint(e.target); e.preventDefault(); });
  $("vGrid").addEventListener("pointermove", (e) => { if (painting) paint(document.elementFromPoint(e.clientX, e.clientY)); });
  window.addEventListener("pointerup", () => { painting = false; });

  $("vAddArea").onclick = () => {
    let n = draft.areas.length + 1, id;
    do { id = `area-${n++}`; } while (draft.areas.some((a) => a.id === id));
    draft.areas.push({ id, name: `Area ${draft.areas.length + 1}`, landmark: "", cells: [] });
    brush = id; touched(); renderAreas();
    $("vAreas").querySelector(`[data-name="${id}"]`)?.select();
  };
  $("vEraser").onclick = () => { brush = null; renderAreas(); };
  $("vName").oninput = () => { draft.name = $("vName").value; touched(); };
  $("vLocate").onchange = () => {
    draft.locate = $("vLocate").checked;
    if (draft.locate && !draft.place) placeAt(map.getCenter());
    regrid(); touched(); renderGrid(); renderAreas();
    if (draft.locate) { map.invalidateSize(); drawMap(true); }
  };
  const resize = (dim, n) => {
    draft[dim] = n;
    for (const a of draft.areas) a.cells = a.cells.filter(([r, c]) => r < draft.rows && c < draft.cols);
    touched(); renderGrid(); renderAreas(); drawMap();
  };
  $("vRows").onchange = () => resize("rows", Number($("vRows").value));
  $("vCols").onchange = () => resize("cols", Number($("vCols").value));
  const slider = (id, field) => { $(id).oninput = () => {
    if (!draft.place) placeAt(map.getCenter());
    draft.place[field] = Number($(id).value);
    const before = `${draft.rows}x${draft.cols}`;
    regrid(); touched();
    if (`${draft.rows}x${draft.cols}` !== before) { renderGrid(); renderAreas(); }
    drawMap();
  }; };
  slider("vWidth", "widthM"); slider("vDepth", "depthM"); slider("vTurn", "bearingDeg");
  $("vCell").oninput = () => {
    draft.cellM = Number($("vCell").value);
    regrid(); touched(); renderGrid(); renderAreas(); drawMap();
  };

  function placeAt(latlng) {
    draft.place = { ...(draft.place || DEFAULT_SIZE), lat: latlng.lat, lng: latlng.lng };
    regrid(); touched(); renderGrid(); renderAreas(); drawMap(true);
  }
  $("vCentre").onclick = () => placeAt(map.getCenter());
  $("vHere").onclick = () => {
    if (!navigator.geolocation) { status("This browser can't share its location.", true); return; }
    status("Finding where you are...");
    navigator.geolocation.getCurrentPosition(
      (pos) => { placeAt({ lat: pos.coords.latitude, lng: pos.coords.longitude }); status(`Placed around you (to within ${Math.round(pos.coords.accuracy)} m). Save to keep it.`); },
      (err) => status(err.code === err.PERMISSION_DENIED ? "Location permission was denied in this browser." : "Your location could not be found.", true),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 10_000 },
    );
  };

  $("vNew").onclick = () => {
    if (dirty && !confirm("Leave this venue without saving your changes?")) return;
    draft = { id: null, name: "New venue", builtIn: false, locate: true, place: null, cellM: CELL_M, rows: 2, cols: 2,
      areas: [{ id: "front", name: "Front", landmark: "", cells: [[0, 0], [0, 1]] }, { id: "back", name: "Back", landmark: "", cells: [] }] };
    brush = "back"; dirty = true;
    placeAt(map.getCenter());
    status("Move the venue onto the place, then paint the areas.");
    renderAll(true);
  };

  async function save() {
    const body = { name: draft.name, locate: draft.locate, place: draft.place, ...(draft.locate ? { cellM: draft.cellM || CELL_M } : {}), rows: draft.rows, cols: draft.cols,
      areas: draft.areas.map((a) => ({ id: a.id, name: a.name, landmark: a.landmark || "", cells: a.cells, ...(a.color ? { color: a.color } : {}) })) };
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
      status("In use. Phones already in the show look for their area again.");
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
      const keepBrush = brush;
      draft = clone(pick);
      brush = draft.areas.some((a) => a.id === keepBrush) ? keepBrush : draft.areas[0]?.id ?? null;
      renderAll(true);
    } else renderList();
  }

  // a hidden tab has no size: redraw the map when the tab is shown
  new MutationObserver(() => { if (root.classList.contains("on")) { map.invalidateSize(); drawMap(true); } }).observe(root, { attributes: true, attributeFilter: ["class"] });

  load().catch((e) => status(e.message, true));

  return {
    refresh: () => load().catch(() => {}),
    /** Shade the live crowd map with the areas of the venue in use. */
    drawCrowdGrid(x, { top, bottom, left, right }) {
      const v = venues.find((y) => y.id === activeId);
      if (!v) return false;
      const cw = (right - left) / v.cols, ch = (bottom - top) / v.rows;
      for (const a of v.areas) {
        const color = colorOf(v, a.id);
        x.fillStyle = `${color}22`;
        for (const [r, c] of a.cells) x.fillRect(left + c * cw + 1, top + r * ch + 1, cw - 2, ch - 2);
      }
      x.font = "11px system-ui"; x.textAlign = "center";
      for (const a of v.areas) {
        if (!a.cells.length) continue;
        const r = a.cells.reduce((s, y) => s + y[0] + 0.5, 0) / a.cells.length, c = a.cells.reduce((s, y) => s + y[1] + 0.5, 0) / a.cells.length;
        x.fillStyle = "rgba(245,240,255,.35)";
        x.fillText(a.name, left + c * cw, top + r * ch);
      }
      return true;
    },
  };
}

function compass(deg) {
  const names = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  return names[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}
