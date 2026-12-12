import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 3000);
const voteGraceMs = 500;
const pollDurationMs = 15_000;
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

server.listen(port, "0.0.0.0", () => {
  console.log(`FoxLight temporary poll API listening on port ${port}`);
});
