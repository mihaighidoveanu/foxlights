import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2" };
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { createRoomClock } from "./src/clock.mjs";
import { createRoom, RoomError } from "./src/room.mjs";
import { createVotes, optionFrom } from "./src/votes.mjs";
import { VenueError } from "./src/venue.mjs";
import { createShowpieces, ShowpieceError } from "./src/showpieces.mjs";
import { createBrands, BrandError } from "./src/brands.mjs";
import { seedDemoBrands } from "./src/demo-brands.mjs";

/**
 * FoxLights backend: one process, one room, state in memory.
 * Deliverable 1: phones sync to a predetermined beat set by configuration.
 */
const PATTERN_BODY = 256_000; // a showpiece with a recorded crowd pattern (up to 24 moves of 240 points)

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function startServer({
  port = Number(process.env.PORT ?? 3000),
  host = "0.0.0.0",
  bpm = Number(process.env.BPM ?? 120),
  stageKey = process.env.STAGE_KEY ?? "local-demo-key",
  // no guessable default: without ORGANIZER_KEY a random key is made and printed at startup
  organizerKey = process.env.ORGANIZER_KEY || randomUUID(), // no guessable default: the organizer screen is on the internet
  staticDir = process.env.STATIC_DIR, // the built fan app (src/frontend/dist), served in deploys
  heartbeatMs = 15_000,
  demoBrands = process.env.DEMO_BRANDS !== "0", // a few made-up brands and their showpieces, for demos
  demoStages = process.env.DEMO_STAGES !== "0", // two more festival stages beside the main one, for the dashboard
  lead = 1_500,
} = {}) {
  const STATIC_DIR = staticDir ? normalize(staticDir) : null;
  const roomNow = createRoomClock();
  const showpieces = createShowpieces();
  const brands = createBrands();
  if (demoBrands) seedDemoBrands(brands, showpieces);
  // a festival's stages: each has its own crowd, beat, venue and votes; the showpieces and brands are shared.
  // The first is the main stage, used whenever a request names no stage (the beat laptop, older links).
  const stages = new Map();
  function addStage(id, name, { stageBpm = bpm, venueId } = {}) {
    const room = createRoom({ roomNow, bpm: stageBpm, lead });
    if (venueId) room.activateVenue(venueId);
    const votes = createVotes({
      showpieces,
      now: roomNow,
      settings: () => room.venue.settings(),
      music: () => room.music(),
      nextPhraseAtOrAfter: (t) => room.nextPhraseAtOrAfter(t),
      phraseMs: (at) => room.phraseMs(at),
      areaOf: (deviceId) => room.areaOf(deviceId),
      // a moving crowd pattern lights area by area; a simple showpiece pulses every phone alike
      onPlay: (cue) => { const piece = showpieces.get(cue.fx); return piece?.moves ? room.playPattern(cue, piece) : room.playShowpiece(cue); },
      onLean: (lean) => room.showLean(lean),
    });
    stages.set(id, { id, name, room, votes, play: (cue) => { const piece = showpieces.get(cue.fx); return piece?.moves ? room.playPattern(cue, piece) : room.playShowpiece(cue); } });
  }
  // the demo stages put on a showpiece by themselves now and then, so a demo shows one without a vote:
  // the first `firstMs` after start, then again `cooldownMs` after each one ends (each lasts a phrase, like a vote's)
  const demoTimers = new Map(); // stage id -> its next showpiece timer
  function repeatShowpiece(stageId, pieceId, firstMs, cooldownMs) {
    const s = stages.get(stageId);
    const run = () => {
      const piece = showpieces.get(pieceId);
      let wait = cooldownMs;
      if (piece) {
        const o = optionFrom(piece), at = roomNow() + lead, dur = s.room.phraseMs(at);
        s.play({ id: `demo-${pieceId}-${Math.round(at)}`, fx: o.id, at, dur,
          p: { showpiece: true, label: o.label, color: o.color, ...(o.colors.length > 1 ? { colors: [...o.colors] } : {}), speed: o.speed, intensity: o.intensity } });
        wait = Math.max(0, at + dur - roomNow()) + cooldownMs;
      }
      demoTimers.set(stageId, setTimeout(run, wait));
    };
    demoTimers.set(stageId, setTimeout(run, firstMs));
  }
  addStage("main", "Main stage");
  if (demoStages) {
    addStage("forest", "Forest stage", { stageBpm: 100, venueId: "festival-field" });
    addStage("beach", "Beach stage", { stageBpm: 128, venueId: "piata-constitutiei" });
    repeatShowpiece("beach", "lighters", 10_000, 60_000);
    repeatShowpiece("forest", "lighters", 20_000, 5 * 60_000);
  }
  const main = stages.get("main");
  /** The stage a request is for (?stage=id); the main stage when it names none. */
  const stageOf = (url) => {
    const id = url.searchParams.get("stage");
    return !id ? main : stages.get(id) ?? fail(404, "Unknown stage.");
  };
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16_384 });

  const sendJson = (res, status, data) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
  };

  async function readBody(req, limit = 2_048) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new HttpError(413, "Request body is too large.");
      chunks.push(chunk);
    }
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      if (body === null || typeof body !== "object" || Array.isArray(body)) throw new Error();
      return body;
    } catch {
      throw new HttpError(400, "Request body must be a JSON object.");
    }
  }

  const VENUE_BODY = 64 * 1024; // a 20 x 20 grid with names and landmarks
  const pollRoutes = { "/api/poll/reinitialize": "reinitialize", "/api/poll/status": "status", "/api/poll/vote": "vote" };
  const fail = (status, message) => { throw new HttpError(status, message); };
  // the organizer's key opens everything the stage key does, so an organizer needs only their own key
  const requireStage = (req) => {
    const k = req.headers["x-stage-key"];
    if (k !== stageKey && k !== organizerKey && req.headers["x-organizer-key"] !== organizerKey) fail(401, "A valid X-Stage-Key header is required.");
  };

  const requireOrganizer = (req) => {
    if (req.headers["x-organizer-key"] !== organizerKey) fail(401, "A valid X-Organizer-Key header is required.");
  };

  const requireBrand = (req) => brands.byKey(req.headers["x-brand-key"]) ?? fail(401, "This brand link is not valid any more. Ask the organizer for a new one.");

  /** REST routes. Each returns [status, body]; see docs/openapi.yaml. */
  async function route(req, url, receivedAt) {
    const { pathname } = url;
    const method = req.method;
    if (method === "GET" && pathname === "/api/health") return [200, { ok: true }];
    if (method === "GET" && pathname === "/api/time") {
      const t0 = Number(url.searchParams.get("t0"));
      if (!url.searchParams.has("t0") || !Number.isFinite(t0)) fail(400, "t0 must be a number.");
      return [200, { t0, t1: receivedAt, t2: roomNow() }];
    }
    // the festival's stages, for the fan app's stage picker and the organizer's dashboard
    if (method === "GET" && pathname === "/api/stages") return [200, { stages: [...stages.values()].map(({ id, name }) => ({ id, name })) }];
    if (method === "GET" && pathname === "/api/organizer/stages") {
      requireOrganizer(req);
      return [200, { roomTime: roomNow(), stages: [...stages.values()].map(({ id, name, room: r, votes: v }) => {
        const { t, seq, clients, ...state } = r.roomState();
        return { id, name, phones: clients.length, clients: clients.map(({ x, y, area }) => ({ x, y, area })), ...state, vote: { phase: v.phase(), poll: v.current() }, venue: r.venue.publicVenue() };
      }) }];
    }
    const { room, votes } = pathname.startsWith("/api/brand") ? main : stageOf(url);
    if (method === "POST" && pollRoutes[pathname]) return [200, votes[pollRoutes[pathname]](await readBody(req))];
    if (method === "GET" && pathname === "/api/venue") return [200, { areas: room.venue.areas(), venue: room.venue.publicVenue() }];
    if (method === "POST" && pathname === "/api/fans") return [201, room.join(await readBody(req))];
    const area = pathname.match(/^\/api\/fans\/([^/]+)\/area$/);
    if (method === "PUT" && area) {
      const deviceId = decodeURIComponent(area[1]);
      const moved = room.setArea(deviceId, await readBody(req));
      if (moved === null) fail(404, "Unknown device id.");
      return [200, { deviceId, ...moved }];
    }
    if (method === "GET" && pathname === "/api/show") return [200, room.showState(url.searchParams.get("deviceId"))];
    if (pathname.startsWith("/api/stage/")) {
      requireStage(req);
      if (method === "GET" && pathname === "/api/stage/state") {
        const { t, ...state } = room.roomState();
        return [200, state];
      }
      if (method === "POST" && pathname === "/api/stage/cues") return [201, room.fireCue(await readBody(req))];
      if (method === "POST" && pathname === "/api/stage/tempo") return [200, room.setTempo((await readBody(req)).bpm)];
      if (method === "POST" && pathname === "/api/stage/analysis") return [200, room.receiveAnalysis(await readBody(req))];
      if (method === "POST" && pathname === "/api/stage/blackout") return [201, room.blackout()];
      if (method === "POST" && pathname === "/api/stage/calm") {
        const cue = room.setCalm(Boolean((await readBody(req)).on));
        return [200, { calm: room.showState().calm, cue }];
      }
      if (method === "POST" && pathname === "/api/stage/tap") {
        const { at } = await readBody(req);
        return [200, room.tap(at ?? receivedAt)];
      }
    }
    // a brand's own page (/brand?key=...): its patterns, which wait for the organizer's approval
    if (pathname === "/api/brand" || pathname.startsWith("/api/brand/")) {
      const me = requireBrand(req);
      if (method === "GET" && pathname === "/api/brand") return [200, { brand: { id: me.id, name: me.name }, showpieces: showpieces.ofBrand(me.id) }];
      if (method === "POST" && pathname === "/api/brand/showpieces") return [201, showpieces.submit(await readBody(req, PATTERN_BODY), me)];
      const own = pathname.match(/^\/api\/brand\/showpieces\/([^/]+)$/);
      if (own && method === "PUT") return [200, showpieces.submit(await readBody(req, PATTERN_BODY), me, decodeURIComponent(own[1]))];
      if (own && method === "DELETE") { showpieces.withdraw(decodeURIComponent(own[1]), me.id); return [200, { ok: true }]; }
      return [404, { error: "Not found." }];
    }
    if (pathname.startsWith("/api/organizer/")) {
      requireOrganizer(req);
      if (method === "PUT" && pathname === "/api/organizer/venue") return [200, { areas: room.setAreas((await readBody(req)).areas) }];
      // the venue library: built-in demo venues and the organizer's own grids; one is in use
      if (method === "GET" && pathname === "/api/organizer/venues") return [200, room.venues()];
      if (method === "POST" && pathname === "/api/organizer/venues") return [201, room.saveVenue(await readBody(req, VENUE_BODY))];
      if (method === "PUT" && pathname === "/api/organizer/venues/active") {
        const { id } = await readBody(req);
        return [200, { activeId: id, venue: room.activateVenue(id), areas: room.venue.areas() }];
      }
      const venueId = pathname.match(/^\/api\/organizer\/venues\/([^/]+)$/);
      if (venueId && method === "PUT") return [200, room.saveVenue(await readBody(req, VENUE_BODY), decodeURIComponent(venueId[1]))];
      if (venueId && method === "DELETE") { room.deleteVenue(decodeURIComponent(venueId[1])); return [200, { ok: true }]; }
      if (method === "GET" && pathname === "/api/organizer/settings") return [200, room.venue.settings()];
      if (method === "PUT" && pathname === "/api/organizer/settings") return [200, room.venue.setSettings(await readBody(req))];
      // the showpieces the crowd can vote for (the pattern designer), and the two the next vote would offer
      if (method === "GET" && pathname === "/api/organizer/showpieces") {
        const { pair, fromAi, heard } = votes.preview();
        return [200, { showpieces: showpieces.list(), next: { ids: pair.map((x) => x.id), fromAi, heard } }];
      }
      if (method === "POST" && pathname === "/api/organizer/showpieces") return [201, showpieces.save(await readBody(req, PATTERN_BODY))];
      const piece = pathname.match(/^\/api\/organizer\/showpieces\/([^/]+)$/);
      if (piece && method === "PUT") return [200, showpieces.save(await readBody(req, PATTERN_BODY), decodeURIComponent(piece[1]))];
      if (piece && method === "DELETE") { showpieces.remove(decodeURIComponent(piece[1])); return [200, { ok: true }]; }
      const approve = pathname.match(/^\/api\/organizer\/showpieces\/([^/]+)\/approve$/);
      if (approve && method === "POST") return [200, showpieces.approve(decodeURIComponent(approve[1]))];
      // brands the organizer invited to design showpieces, each with a private link key
      if (method === "GET" && pathname === "/api/organizer/brands") {
        return [200, { brands: brands.list().map((b) => {
          const mine = showpieces.ofBrand(b.id);
          return { ...b, waiting: mine.filter((p) => p.status === "pending").length, approved: mine.filter((p) => p.status === "approved").length };
        }) }];
      }
      if (method === "POST" && pathname === "/api/organizer/brands") return [201, brands.add(await readBody(req))];
      const brand = pathname.match(/^\/api\/organizer\/brands\/([^/]+)$/);
      if (brand && method === "DELETE") {
        const id = decodeURIComponent(brand[1]);
        brands.remove(id);
        showpieces.dropBrand(id);
        return [200, { ok: true }];
      }
      if (method === "POST" && pathname === "/api/organizer/votes") {
        votes.startNow();
        return [202, { phase: votes.phase() }];
      }
    }
    return [404, { error: "Not found." }];
  }

  const http = createServer((req, res) => {
    const receivedAt = roomNow();
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && STATIC_DIR && !url.pathname.startsWith("/api/") && url.pathname !== "/demo") {
      // deploy: serve the built fan app; unknown paths (e.g. /stage) fall back to index.html
      let decoded;
      try { decoded = decodeURIComponent(url.pathname); } catch { sendJson(res, 400, { error: "Malformed address." }); return; }
      const rel = normalize(decoded).replace(/^([/\\])+/, "");
      const file = join(STATIC_DIR, rel);
      const send = (path) => readFile(path).then((body) => {
        const type = MIME[extname(path)] ?? "application/octet-stream";
        const cache = path.includes(`${sep}assets${sep}`) ? "public, max-age=31536000, immutable" : "no-store";
        res.writeHead(200, { "Content-Type": type, "Cache-Control": cache });
        res.end(body);
      });
      const inside = file === STATIC_DIR || file.startsWith(STATIC_DIR.endsWith(sep) ? STATIC_DIR : STATIC_DIR + sep);
      const safe = inside && rel !== "" ? file : join(STATIC_DIR, "index.html");
      send(safe).catch(() => send(join(STATIC_DIR, "index.html"))).catch(() => { res.writeHead(404); res.end(); });
      return;
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/demo")) {
      // test page for deliverable 1; the real fan app lives on the frontend branch
      readFile(fileURLToPath(new URL("./public/demo.html", import.meta.url))).then((html) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(html);
      }, () => { res.writeHead(500); res.end(); });
      return;
    }
    route(req, url, receivedAt).then(([status, body]) => sendJson(res, status, body), (error) => {
      if (Number.isInteger(error?.status)) sendJson(res, error.status, { error: error.message });
      else if (error instanceof RoomError || error instanceof VenueError || error instanceof ShowpieceError || error instanceof BrandError) sendJson(res, 400, { error: error.message });
      else { console.error(error); sendJson(res, 500, { error: "Internal error." }); }
    });
  });

  http.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const role = url.searchParams.get("role");
    const stage = url.searchParams.get("stage") ? stages.get(url.searchParams.get("stage")) : main;
    if (url.pathname !== "/ws" || !stage || (role !== null && role !== "stage" && role !== "organizer")) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    if (role === "stage" && url.searchParams.get("key") !== stageKey && url.searchParams.get("key") !== organizerKey) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    if (role === "organizer" && url.searchParams.get("key") !== organizerKey) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    // the organizer screen (/organizer.html) sees and steers the room as the stage does, with the organizer key
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, role === "organizer" ? "stage" : role ?? "fan", stage.room));
  });

  wss.on("connection", (ws, role, room) => {
    const conn = {
      role,
      send(msg) {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (ws.bufferedAmount > 1_000_000) return; // slow consumer: drop, it resyncs on the next state
        ws.send(JSON.stringify(msg));
      },
    };
    room.addConnection(conn);

    ws.on("message", (data) => {
      const t1 = roomNow(); // stamped before anything else, for clock sync
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        conn.send({ t: "error", error: "WebSocket message must be valid JSON." });
        return;
      }
      if (!msg || typeof msg !== "object" || typeof msg.t !== "string") {
        conn.send({ t: "error", error: "WebSocket message must contain a message type." });
        return;
      }
      if (msg.t === "ping") {
        if (!Number.isInteger(msg.id) || !Number.isFinite(msg.t0)) return;
        ws.send(JSON.stringify({ t: "pong", id: msg.id, t0: msg.t0, t1, t2: roomNow() }));
        return;
      }
      room.handleMessage(conn, msg);
    });
    ws.on("close", () => room.removeConnection(conn));
    ws.on("error", () => {});
  });

  const timer = setInterval(() => { for (const s of stages.values()) s.room.heartbeat(); }, heartbeatMs);
  timer.unref();
  for (const s of stages.values()) s.room.scheduleBeats();
  const beatTimer = setInterval(() => {
    for (const { room, votes } of stages.values()) {
      room.scheduleBeats();
      votes.tick();
      room.checkSource();
    }
  }, 100);
  beatTimer.unref();

  await new Promise((resolve) => http.listen(port, host, resolve));
  const actualPort = http.address().port;

  return {
    organizerKey,
    room: Object.assign(main.room, { machineTimeFor: (t) => t + roomNow.start }),
    stages,
    httpUrl: `http://127.0.0.1:${actualPort}`,
    wsUrl: `ws://127.0.0.1:${actualPort}/ws`,
    async close() {
      clearInterval(timer);
      clearInterval(beatTimer);
      for (const t of demoTimers.values()) clearTimeout(t);
      for (const ws of wss.clients) ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => http.close(resolve));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const srv = await startServer();
  console.log(`FoxLights backend on ${srv.httpUrl} (beat ${srv.room.tempo().bpm} BPM)`);
  if (!process.env.ORGANIZER_KEY) console.log(`ORGANIZER_KEY is not set; this run's organizer key is ${srv.organizerKey}`);
}
