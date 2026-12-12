import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { createRoomClock } from "./src/clock.mjs";
import { createRoom } from "./src/room.mjs";
import { createPolls, PollError } from "./src/poll.mjs";

/**
 * Foxlight backend: one process, one room, state in memory.
 * Deliverable 1: phones sync to a predetermined beat set by configuration.
 */
export async function startServer({
  port = Number(process.env.PORT ?? 3000),
  host = "0.0.0.0",
  bpm = Number(process.env.BPM ?? 120),
  stageKey = process.env.STAGE_KEY ?? "local-demo-key",
  heartbeatMs = 15_000,
  lead = 1_500,
  pollDurationMs = 15_000,
} = {}) {
  const roomNow = createRoomClock();
  const room = createRoom({ roomNow, bpm, lead });
  const polls = createPolls({ now: roomNow, durationMs: pollDurationMs });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16_384 });

  const sendJson = (res, status, data) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
  };

  async function readBody(req) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 2_048) throw new PollError(413, "Request body is too large.");
      chunks.push(chunk);
    }
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      if (body === null || typeof body !== "object" || Array.isArray(body)) throw new Error();
      return body;
    } catch {
      throw new PollError(400, "Request body must be a JSON object.");
    }
  }

  const pollRoutes = { "/api/poll/reinitialize": "reinitialize", "/api/poll/status": "status", "/api/poll/vote": "vote" };

  const http = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pollAction = req.method === "POST" ? pollRoutes[url.pathname] : undefined;
    if (pollAction) {
      readBody(req).then((body) => sendJson(res, 200, polls[pollAction](body))).catch((error) => {
        if (error instanceof PollError) sendJson(res, error.status, { error: error.message });
        else sendJson(res, 500, { error: "The poll service encountered an internal error." });
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true }));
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
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found." }));
  });

  http.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const role = url.searchParams.get("role");
    if (url.pathname !== "/ws" || (role !== null && role !== "stage")) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    if (role === "stage" && url.searchParams.get("key") !== stageKey) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, role ?? "fan"));
  });

  wss.on("connection", (ws, role) => {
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

  const timer = setInterval(() => room.heartbeat(), heartbeatMs);
  timer.unref();
  room.scheduleBeats();
  const beatTimer = setInterval(() => room.scheduleBeats(), 100);
  beatTimer.unref();

  await new Promise((resolve) => http.listen(port, host, resolve));
  const actualPort = http.address().port;

  return {
    room: Object.assign(room, { machineTimeFor: (t) => t + roomNow.start }),
    httpUrl: `http://127.0.0.1:${actualPort}`,
    wsUrl: `ws://127.0.0.1:${actualPort}/ws`,
    async close() {
      clearInterval(timer);
      clearInterval(beatTimer);
      for (const ws of wss.clients) ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => http.close(resolve));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const srv = await startServer();
  console.log(`Foxlight backend on ${srv.httpUrl} (beat ${srv.room.tempo().bpm} BPM)`);
}
