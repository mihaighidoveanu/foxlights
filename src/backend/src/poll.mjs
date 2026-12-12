/**
 * Poll API used by the frontend branch (/api/poll/reinitialize, status, vote).
 * Same response shape as its temporary server. A vote can be changed until
 * the poll locks (closesAt = locksAt), 10 s before the showpiece plays.
 * The options are placeholders until the showpiece vote (deliverable 4).
 */

const QUESTIONS = [
  "Which color sequence should lead the strobe?",
  "Pick the opening color for the next flash.",
  "Choose the first light in the sequence.",
];
const OPTIONS = [
  { label: "Coral → Mint → Lemon", color: "#FF806E", strobeOrder: [0, 1, 2] },
  { label: "Mint → Lemon → Coral", color: "#7CF5C4", strobeOrder: [1, 2, 0] },
  { label: "Lemon → Coral → Mint", color: "#FFE66D", strobeOrder: [2, 0, 1] },
];

export class PollError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const validVoter = (v) => typeof v === "string" && v.length >= 8 && v.length <= 128;

export const LOCK_BEFORE_PLAY_MS = 10_000;

export function createPolls({ now, durationMs = 15_000, graceMs = 500 }) {
  let active = null;
  let count = 0;

  function open() {
    count += 1;
    active = {
      id: `poll-${count}`,
      question: QUESTIONS[(count - 1) % QUESTIONS.length],
      options: OPTIONS.map((o) => ({ ...o, strobeOrder: [...o.strobeOrder] })),
      counts: OPTIONS.map(() => 0),
      votes: new Map(),
      closesAt: now() + durationMs,
    };
    return active;
  }

  function view(poll, voterId) {
    const t = now();
    const status = t >= poll.closesAt + graceMs ? "closed" : t >= poll.closesAt ? "closing" : "open";
    const winnerIndex = status === "closed"
      ? poll.counts.reduce((w, c, i) => (c > poll.counts[w] ? i : w), 0)
      : null;
    return {
      pollId: poll.id,
      question: poll.question,
      options: poll.options,
      counts: [...poll.counts],
      closesAt: poll.closesAt,
      locksAt: poll.closesAt,
      playsAt: poll.closesAt + LOCK_BEFORE_PLAY_MS,
      serverNow: t,
      remainingMs: Math.max(0, poll.closesAt - t),
      status,
      winnerIndex,
      myVoteIndex: voterId ? poll.votes.get(voterId) ?? null : null,
    };
  }

  function current(pollId) {
    if (!active || active.id !== pollId) throw new PollError(404, "This poll is no longer active.");
    return active;
  }

  return {
    reinitialize(body) {
      if (body?.voterId !== undefined && !validVoter(body.voterId)) {
        throw new PollError(400, "Voter id must contain 8–128 characters.");
      }
      const poll = !active || now() >= active.closesAt + graceMs ? open() : active;
      return view(poll, body?.voterId ?? null);
    },
    status(body) {
      if (typeof body?.pollId !== "string" || !validVoter(body?.voterId)) {
        throw new PollError(400, "Poll id and voter id are required.");
      }
      return view(current(body.pollId), body.voterId);
    },
    vote(body) {
      if (typeof body?.pollId !== "string" || !validVoter(body?.voterId) || !Number.isInteger(body?.optionIndex)) {
        throw new PollError(400, "Poll id, voter id, and option index are required.");
      }
      const poll = current(body.pollId);
      if (now() > poll.closesAt + graceMs) throw new PollError(409, "Voting has closed; votes are final.");
      if (body.optionIndex < 0 || body.optionIndex >= poll.options.length) {
        throw new PollError(400, "That voting option does not exist.");
      }
      const previous = poll.votes.get(body.voterId);
      if (previous !== undefined) poll.counts[previous] -= 1;
      poll.votes.set(body.voterId, body.optionIndex);
      poll.counts[body.optionIndex] += 1;
      return view(poll, body.voterId);
    },
  };
}
