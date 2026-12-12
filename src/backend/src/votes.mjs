/**
 * Showpiece votes, on the organizer's timer.
 *
 *   idle --timer or startNow--> listening (listenMs) --> open --locksAt--> idle
 *
 * When the vote opens, it offers two showpieces: the AI's picks from the beat
 * laptop if it sent them, otherwise two chosen from the music's mood. The
 * winner plays at the next breakdown (predicted by the laptop) or on the
 * phrase line at the end of the organizer's longest wait. Votes can change
 * until 10 s before it plays.
 *
 * HTTP shape: the /api/poll/* responses the frontend already reads.
 */

export const LOCK_BEFORE_PLAY_MS = 10_000;
const GRACE_MS = 500;

export const SHOWPIECES = Object.freeze({
  fireworks: { label: "Fireworks", color: "#FF6A3D", speed: 0.8, intensity: 1, strobeOrder: [0, 2, 1] },
  ocean: { label: "Ocean", color: "#2D7FF9", speed: 0.4, intensity: 0.6, strobeOrder: [1, 0, 2] },
  lighters: { label: "Lighters", color: "#FFC857", speed: 0.2, intensity: 0.5, strobeOrder: [2, 1, 0] },
});

export class VoteError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const validVoter = (v) => typeof v === "string" && v.length >= 8 && v.length <= 128;
const COLOR = /^#[\da-f]{6}$/i;
const unit = (v, d) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : d);

function optionFrom(pick) {
  const base = SHOWPIECES[pick.id];
  return {
    id: pick.id,
    label: base.label,
    color: typeof pick.color === "string" && COLOR.test(pick.color) ? pick.color : base.color,
    speed: unit(pick.speed, base.speed),
    intensity: unit(pick.intensity, base.intensity),
    strobeOrder: [...base.strobeOrder],
  };
}

/** Two options: the AI's picks if valid (fromAi), otherwise from the mood. */
function chooseOptions(music) {
  const picks = Array.isArray(music?.picks)
    ? music.picks.filter((p) => p && SHOWPIECES[p.id]).slice(0, 2)
    : [];
  if (picks.length === 2 && picks[0].id !== picks[1].id) return { options: picks.map(optionFrom), fromAi: true };
  const energy = music?.mood?.energy;
  const ids = !Number.isFinite(energy) ? ["fireworks", "lighters"]
    : energy >= 0.5 ? ["fireworks", "ocean"] : ["lighters", "ocean"];
  return { options: ids.map((id) => optionFrom({ id })), fromAi: false };
}

export function createVotes({ now, settings, music, nextPhraseAtOrAfter, phraseMs, areaOf, onPlay, onLean }) {
  let phase = "idle";
  let triggeredAt = null;
  let lastTriggerAt = null;
  let poll = null; // the latest poll, any status
  let count = 0;

  function trigger() {
    phase = "listening";
    triggeredAt = now();
    lastTriggerAt = triggeredAt;
  }

  function playTime(openAt) {
    const s = settings();
    const earliest = openAt + s.voteOpenMinMs + LOCK_BEFORE_PLAY_MS;
    const latest = triggeredAt + s.maxBreakdownWaitMs;
    const predicted = music()?.nextBreakdownAt;
    if (Number.isFinite(predicted) && predicted >= earliest && predicted <= latest) return predicted;
    return nextPhraseAtOrAfter(Math.max(latest, earliest));
  }

  function open() {
    const t = now();
    const { options, fromAi } = chooseOptions(music());
    const playsAt = playTime(t);
    count += 1;
    poll = {
      id: `poll-${count}`,
      question: "What should the crowd light up next?",
      options,
      counts: options.map(() => 0),
      votes: new Map(), // voterId -> optionIndex
      devices: new Map(), // voterId -> deviceId
      openedAt: t,
      locksAt: playsAt - LOCK_BEFORE_PLAY_MS,
      playsAt,
      winnerIndex: null,
      fromAi,
    };
    phase = "open";
  }

  function lock() {
    poll.winnerIndex = poll.counts.reduce((w, c, i) => (c > poll.counts[w] ? i : w), 0);
    const winner = poll.options[poll.winnerIndex];
    onPlay({
      id: `show-${poll.id}`,
      fx: winner.id,
      at: poll.playsAt,
      dur: phraseMs(poll.playsAt),
      // phones show the AI's colour for its picks; without the AI the showpiece pulses white as before
      p: { color: poll.fromAi ? winner.color : "#FFFFFF", speed: winner.speed, intensity: winner.intensity },
    });
    phase = "idle";
  }

  function leanByArea() {
    const tally = new Map(); // area -> counts
    for (const [voter, index] of poll.votes) {
      const area = areaOf(poll.devices.get(voter));
      if (!area) continue;
      if (!tally.has(area)) tally.set(area, poll.options.map(() => 0));
      tally.get(area)[index] += 1;
    }
    const areas = {};
    for (const [area, counts] of tally) {
      areas[area] = poll.options[counts.reduce((w, c, i) => (c > counts[w] ? i : w), 0)];
    }
    return { pollId: poll.id, until: poll.locksAt, areas };
  }

  function view(p, voterId) {
    const t = now();
    const status = t >= p.locksAt + GRACE_MS || p.winnerIndex !== null ? "closed" : t >= p.locksAt ? "closing" : "open";
    return {
      pollId: p.id,
      question: p.question,
      options: p.options.map((o) => ({ ...o, strobeOrder: [...o.strobeOrder] })),
      counts: [...p.counts],
      closesAt: p.locksAt,
      locksAt: p.locksAt,
      playsAt: p.playsAt,
      serverNow: t,
      remainingMs: Math.max(0, p.locksAt - t),
      status,
      winnerIndex: status === "closed" ? p.winnerIndex : null,
      myVoteIndex: voterId ? p.votes.get(voterId) ?? null : null,
    };
  }

  function byId(pollId) {
    if (!poll || poll.id !== pollId) throw new VoteError(404, "This poll is no longer active.");
    return poll;
  }

  return {
    phase: () => phase,
    /** Advance the timer; call often (the server calls it every 100 ms). */
    tick() {
      const t = now();
      const s = settings();
      if (phase === "idle" && s.voteEveryMs > 0) {
        const due = lastTriggerAt === null ? s.voteEveryMs : lastTriggerAt + s.voteEveryMs;
        if (t >= due) trigger();
      }
      if (phase === "listening" && t >= triggeredAt + s.listenMs) open();
      if (phase === "open" && t >= poll.locksAt) lock();
    },
    /** Organizer: start a vote now (listening first). */
    startNow() {
      if (phase !== "idle") throw new VoteError(409, "A vote is already under way.");
      trigger();
      this.tick();
    },
    current: () => (poll && phase === "open" ? view(poll, null) : null),
    reinitialize(body) {
      if (body?.voterId !== undefined && !validVoter(body.voterId)) throw new VoteError(400, "Voter id must contain 8–128 characters.");
      if (!poll || phase !== "open") throw new VoteError(404, "No vote right now.");
      return view(poll, body?.voterId ?? null);
    },
    status(body) {
      if (typeof body?.pollId !== "string" || !validVoter(body?.voterId)) throw new VoteError(400, "Poll id and voter id are required.");
      return view(byId(body.pollId), body.voterId);
    },
    vote(body) {
      if (typeof body?.pollId !== "string" || !validVoter(body?.voterId) || !Number.isInteger(body?.optionIndex)) {
        throw new VoteError(400, "Poll id, voter id, and option index are required.");
      }
      const p = byId(body.pollId);
      if (p.winnerIndex !== null || now() >= p.locksAt) throw new VoteError(409, "Voting has closed; votes are final.");
      if (body.optionIndex < 0 || body.optionIndex >= p.options.length) throw new VoteError(400, "That voting option does not exist.");
      const previous = p.votes.get(body.voterId);
      if (previous !== undefined) p.counts[previous] -= 1;
      p.votes.set(body.voterId, body.optionIndex);
      p.counts[body.optionIndex] += 1;
      if (typeof body.deviceId === "string") p.devices.set(body.voterId, body.deviceId);
      onLean(leanByArea());
      return view(p, body.voterId);
    },
  };
}
