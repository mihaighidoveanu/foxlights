import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { WebSocket, WebSocketServer } from "ws";

const port = Number(process.env.PORT ?? 3000);
const stageKey = process.env.STAGE_KEY ?? "local-demo-key";
const voteGraceMs = 500;
const pollDurationMs = 15_000;
const roomStartedAt = performance.now();
const roomNow = () => performance.now() - roomStartedAt;
const questions = [
  "Which color sequence should lead the strobe?",
  "Pick the opening color for the next flash.",
  "Choose the first light in the sequence.",
];
const options = [
  { label: "Coral → Mint → Lemon", color: "#FF806E", strobeOrder: [0, 1, 2] },
  { label: "Mint → Lemon → Coral", color: "#7CF5C4", strobeOrder: [1, 2, 0] },
  { label: "Lemon → Coral → Mint", color: "#FFE66D", strobeOrder: [2, 0, 1] },
];

let activePoll = null;
let pollNumber = 0;
let pixelNumber = 0;
let cueNumber = 0;
let eventSequence = 0;
let tempo = { bpm: 124, b0: 0, bpb: 4 };
const roomClients = new Map();
const activeCues = [];
const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 16_384 });

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, data) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(data));
}

function makePoll() {
  const now = Date.now();
  pollNumber += 1;
  activePoll = {
    id: `poll-${pollNumber}`,
    question: questions[(pollNumber - 1) % questions.length],
    options: options.map((option) => ({ ...option, strobeOrder: [...option.strobeOrder] })),
    counts: options.map(() => 0),
    votes: new Map(),
    closesAt: now + pollDurationMs,
  };
  return activePoll;
}

function pollView(poll, now, voterId) {
  const status = now >= poll.closesAt + voteGraceMs
    ? "closed"
    : now >= poll.closesAt ? "closing" : "open";
  let winnerIndex = null;

  if (status === "closed") {
    winnerIndex = poll.counts.reduce(
      (winner, count, index) => count > poll.counts[winner] ? index : winner,
      0,
    );
  }

  return {
    pollId: poll.id,
    question: poll.question,
    options: poll.options,
    counts: poll.counts,
    closesAt: poll.closesAt,
    serverNow: now,
    remainingMs: Math.max(0, poll.closesAt - now),
    status,
    winnerIndex,
    myVoteIndex: voterId ? poll.votes.get(voterId) ?? null : null,
  };
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2048) throw new HttpError(413, "Request body is too large.");
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "Request body must be valid JSON.");
  }
}

function requireCurrentPoll(pollId) {
  if (!activePoll || activePoll.id !== pollId) {
    throw new HttpError(404, "This poll is no longer active.");
  }
  return activePoll;
}

function sendSocket(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function broadcast(message, mustDeliver = false) {
  const encoded = JSON.stringify({ ...message, seq: ++eventSequence });
  for (const socket of webSocketServer.clients) {
    if (socket.readyState !== WebSocket.OPEN) continue;
    if (socket.bufferedAmount > 1_000_000) {
      if (mustDeliver) socket.close(1013, "Slow consumer");
      continue;
    }
    socket.send(encoded);
  }
}

function hashClientId(value) {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16_777_619);
  }
  return hash >>> 0;
}

function coordinatesFor(clientId, zone = {}) {
  const columns = { L: 0.18, C: 0.5, R: 0.82 };
  const rows = { F: 0.15, M: 0.5, B: 0.85 };
  const column = String(zone.c ?? "C").slice(0, 1).toUpperCase();
  const row = String(zone.r ?? "M").slice(0, 1).toUpperCase();
  const hash = hashClientId(clientId);
  const jitterX = ((hash & 0xffff) / 0xffff - 0.5) * 0.12;
  const jitterY = (((hash >>> 16) & 0xffff) / 0xffff - 0.5) * 0.12;
  return {
    x: Math.max(0, Math.min(1, (columns[column] ?? columns.C) + jitterX)),
    y: Math.max(0, Math.min(1, (rows[row] ?? rows.M) + jitterY)),
  };
}

function currentClients() {
  return [...roomClients.values()].map(({ cid, pixel, x, y }) => ({ cid, pixel, x, y }));
}

function currentCues() {
  const now = roomNow();
  for (let index = activeCues.length - 1; index >= 0; index -= 1) {
    if (activeCues[index].at + activeCues[index].dur < now) activeCues.splice(index, 1);
  }
  return [...activeCues];
}

function sendRoomState(socket) {
  sendSocket(socket, {
    t: "room.state",
    roomTime: roomNow(),
    tempo,
    cues: currentCues(),
    clients: currentClients(),
    seq: eventSequence,
  });
}

function broadcastClients() {
  const encoded = JSON.stringify({
    t: "clients",
    clients: currentClients(),
    seq: ++eventSequence,
  });
  for (const socket of webSocketServer.clients) {
    if (socket.foxlightRole === "stage" && socket.readyState === WebSocket.OPEN) {
      socket.send(encoded);
    }
  }
}

function sendSocketError(socket, message) {
  sendSocket(socket, { t: "error", error: message });
}

function fireCue(message) {
  const color = message.p?.color;
  if (typeof color !== "string" || !/^#[\da-f]{6}$/i.test(color)) {
    throw new HttpError(400, "Cue color must be a six-digit hex value.");
  }
  const duration = Number.isInteger(message.dur) ? Math.max(500, Math.min(message.dur, 30_000)) : 6_000;
  const cue = {
    t: "cue",
    id: `cue-${++cueNumber}`,
    at: roomNow() + 1_500,
    fx: "solid",
    dur: duration,
    p: { color },
  };
  currentCues();
  activeCues.push(cue);
  broadcast(cue, true);
}

function handleOperatorMessage(socket, message) {
  try {
    if (message.t === "cue.fire") {
      fireCue(message);
      return;
    }
    if (message.t === "blackout") {
      const cue = { t: "cue", id: `cue-${++cueNumber}`, at: roomNow(), fx: "blackout", dur: 30_000, p: {} };
      currentCues();
      activeCues.push(cue);
      broadcast(cue, true);
      return;
    }
    if (message.t === "tempo.set" && Number.isFinite(message.bpm)) {
      tempo = { bpm: Math.max(60, Math.min(180, message.bpm)), b0: roomNow() + 1_500, bpb: 4 };
      broadcast({ t: "tempo", ...tempo }, true);
      return;
    }
    if (message.t === "room.state") {
      sendRoomState(socket);
      return;
    }
    sendSocketError(socket, "Unsupported stage command.");
  } catch (error) {
    sendSocketError(socket, error instanceof Error ? error.message : "Invalid stage command.");
  }
}

function handleFanMessage(socket, message) {
  if (message.t !== "hello") {
    sendSocketError(socket, "Send hello before other fan messages.");
    return;
  }
  if (socket.foxlightClientId) return;

  const cid = `c_${++pixelNumber}`;
  const { x, y } = coordinatesFor(cid, message.zone);
  const client = {
    cid,
    pixel: pixelNumber,
    x,
    y,
    socket,
    calm: Boolean(message.calm),
    lastSeen: roomNow(),
  };
  socket.foxlightClientId = cid;
  roomClients.set(cid, client);
  sendSocket(socket, {
    t: "welcome",
    cid,
    pixel: client.pixel,
    x,
    y,
    roomTime: roomNow(),
    tempo,
    cues: currentCues(),
    poll: null,
    cfg: { pingMs: 20_000, maxFlashHz: 2 },
    seq: eventSequence,
  });
  broadcastClients();
}

function handleSocketMessage(socket, data) {
  const receivedAt = roomNow();
  let message;
  try {
    message = JSON.parse(Buffer.isBuffer(data) ? data.toString("utf8") : String(data));
  } catch {
    sendSocketError(socket, "WebSocket message must be valid JSON.");
    return;
  }
  if (!message || typeof message !== "object" || typeof message.t !== "string") {
    sendSocketError(socket, "WebSocket message must contain a message type.");
    return;
  }

  if (message.t === "ping") {
    if (!Number.isInteger(message.id) || !Number.isFinite(message.t0)) return;
    const t2 = roomNow();
    socket.send(JSON.stringify({ t: "pong", id: message.id, t0: message.t0, t1: receivedAt, t2 }));
    return;
  }

  if (socket.foxlightRole === "stage") {
    handleOperatorMessage(socket, message);
    return;
  }
  if (message.t === "telemetry") return;
  handleFanMessage(socket, message);
}

webSocketServer.on("connection", (socket, request) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  socket.foxlightRole = url.searchParams.get("role") === "stage" ? "stage" : "fan";
  socket.on("message", (data) => handleSocketMessage(socket, data));
  socket.on("error", (error) => console.error("WebSocket connection error:", error));
  socket.on("close", () => {
    const cid = socket.foxlightClientId;
    if (cid && roomClients.delete(cid)) broadcastClients();
  });
  if (socket.foxlightRole === "stage") sendRoomState(socket);
});

setInterval(() => {
  broadcast({ t: "heartbeat", roomTime: roomNow() });
}, 15_000);

async function route(request, response) {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);

  if (request.method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/poll/reinitialize") {
    const body = await readJson(request);
    if (body !== null && (typeof body !== "object" || Array.isArray(body))) {
      throw new HttpError(400, "Request body must be an object.");
    }
    if (body?.voterId !== undefined
      && (typeof body.voterId !== "string" || body.voterId.length < 8 || body.voterId.length > 128)) {
      throw new HttpError(400, "Voter id must contain 8–128 characters.");
    }
    const now = Date.now();
    const poll = !activePoll || now >= activePoll.closesAt + voteGraceMs
      ? makePoll()
      : activePoll;
    sendJson(response, 200, pollView(poll, Date.now(), typeof body?.voterId === "string" ? body.voterId : null));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/poll/status") {
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)
      || typeof body.pollId !== "string"
      || typeof body.voterId !== "string"
      || body.voterId.length < 8
      || body.voterId.length > 128) {
      throw new HttpError(400, "Poll id and voter id are required.");
    }
    const poll = requireCurrentPoll(body.pollId);
    sendJson(response, 200, pollView(poll, Date.now(), body.voterId));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/poll/vote") {
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)
      || typeof body.pollId !== "string"
      || typeof body.voterId !== "string"
      || body.voterId.length < 8
      || body.voterId.length > 128
      || !Number.isInteger(body.optionIndex)) {
      throw new HttpError(400, "Poll id, voter id, and option index are required.");
    }

    const poll = requireCurrentPoll(body.pollId);
    const now = Date.now();
    if (now > poll.closesAt + voteGraceMs) {
      throw new HttpError(409, "Voting has closed.");
    }
    if (body.optionIndex < 0 || body.optionIndex >= poll.options.length) {
      throw new HttpError(400, "That voting option does not exist.");
    }

    const previousVote = poll.votes.get(body.voterId);
    if (previousVote !== undefined) poll.counts[previousVote] -= 1;
    poll.votes.set(body.voterId, body.optionIndex);
    poll.counts[body.optionIndex] += 1;
    sendJson(response, 200, pollView(poll, now, body.voterId));
    return;
  }

  sendJson(response, 404, { error: "API route not found." });
}

const server = createServer((request, response) => {
  void route(request, response).catch((error) => {
    if (error instanceof HttpError) {
      sendJson(response, error.status, { error: error.message });
      return;
    }
    console.error("API request failed:", error);
    sendJson(response, 500, { error: "The poll service encountered an internal error." });
  });
});

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  const role = url.searchParams.get("role");
  if (url.pathname !== "/ws" || (role !== null && role !== "stage")) {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  if (role === "stage" && url.searchParams.get("key") !== stageKey) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
    webSocketServer.emit("connection", webSocket, request);
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`FoxLight server listening on port ${port}`);
});
