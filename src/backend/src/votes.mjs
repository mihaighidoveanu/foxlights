import { createShowpieces, speedOf, DEFAULT_SHOWPIECES } from "./showpieces.mjs";

/**
 * Showpiece votes, on the organizer's timer.
 *
 *   idle --timer or startNow--> listening (listenMs) --> open --locksAt--> idle
 *
 * When the vote opens, it offers two of the organizer's showpieces that are
 * switched on: the beat laptop AI's picks if they are among them, otherwise the
 * two that best fit the AI's reading of the music (showpieces.mjs). The
 * winner plays at the next breakdown (predicted by the laptop) or on the
 * phrase line at the end of the organizer's longest wait. Votes can change
 * until 10 s before it plays.
 *
 * HTTP shape: the /api/poll/* responses the frontend already reads.
 */

export const LOCK_BEFORE_PLAY_MS = 10_000;
const GRACE_MS = 500;

/** The showpieces every show starts with (the organizer can change the list). */
export const SHOWPIECES = Object.freeze(Object.fromEntries(DEFAULT_SHOWPIECES.map((s) => [s.id, s])));

export class VoteError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const validVoter = (v) => typeof v === "string" && v.length >= 8 && v.length <= 128;

/** A vote option from one of the organizer's showpieces (the fan app reads label, color, speed). */
export function optionFrom(s) {
  return {
    id: s.id,
    label: s.label,
    icon: s.icon,
    color: s.colors[0],
    colors: [...s.colors],
    beats: s.beats,
    speed: speedOf(s.beats),
    intensity: s.brightness,
    strobeOrder: [0, 1, 2],
    ...(s.brand ? { brand: s.brand } : {}),
  };
}

export function createVotes({ now, settings, music, nextPhraseAtOrAfter, phraseMs, areaOf, onPlay, onLean, showpieces = createShowpieces() }) {
  let phase = "idle";
  let triggeredAt = null;
  let lastTriggerAt = null;
  let poll = null; // the latest poll, any status
  let count = 0;

  let manual = false; // the organizer called this one: no waiting beyond what fans need to vote
  function trigger(byOrganizer = false) {
    manual = byOrganizer;
    phase = "listening";
    triggeredAt = now();
    lastTriggerAt = triggeredAt;
  }

  function playTime(openAt) {
    const s = settings();
    const earliest = openAt + s.voteOpenMinMs + LOCK_BEFORE_PLAY_MS;
    // a vote the organizer calls plays as soon as fans have had time to vote: at a breakdown the AI
    // predicts within the next phrase, or on the next phrase line; a timed one may wait for a breakdown
    const latest = manual ? earliest + phraseMs(earliest) : triggeredAt + s.maxBreakdownWaitMs;
    const predicted = music()?.nextBreakdownAt;
    if (Number.isFinite(predicted) && predicted >= earliest && predicted <= latest) return predicted;
    return nextPhraseAtOrAfter(manual ? earliest : Math.max(latest, earliest));
  }

  function open() {
    const t = now();
    const { pair, fromAi } = showpieces.choose(music());
    const options = pair.map(optionFrom);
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
      fx: winner.id, // phones play any cue marked showpiece the same way, built-in or designed
      at: poll.playsAt,
      dur: phraseMs(poll.playsAt),
      // as designed in the organizer's pattern designer: colours take turns, one per pulse
      p: { showpiece: true, label: winner.label, color: winner.color, ...(winner.colors.length > 1 ? { colors: [...winner.colors] } : {}), speed: winner.speed, intensity: winner.intensity, ...(winner.brand ? { brand: winner.brand } : {}) },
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
    /** The two showpieces a vote opened now would offer. */
    preview: () => showpieces.choose(music()),
    /** Advance the timer; call often (the server calls it every 100 ms). */
    tick() {
      const t = now();
      const s = settings();
      if (phase === "idle" && s.voteEveryMs > 0) {
        const due = lastTriggerAt === null ? s.voteEveryMs : lastTriggerAt + s.voteEveryMs;
        if (t >= due) trigger();
      }
      // the beat laptop listens all along, so a vote the organizer calls opens at once
      if (phase === "listening" && (manual || t >= triggeredAt + s.listenMs)) open();
      if (phase === "open" && t >= poll.locksAt) lock();
    },
    /** Organizer: start a vote now: it opens at once and plays as soon as fans have voted. */
    startNow() {
      if (phase !== "idle") throw new VoteError(409, "A vote is already under way.");
      trigger(true);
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
