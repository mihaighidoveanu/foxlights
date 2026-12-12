# Foxlight backend: technical plan

This is the plan for building the backend from [spec.md](../spec.md) test-first. The first deliverable is **phones syncing to a predetermined beat that comes from the server**. Later deliverables swap that fixed beat for the one the beat laptop hears in the music.

## Constraints from the frontend branch

The `frontend` branch already speaks a protocol to a temporary `src/backend/server.mjs`, so the new backend keeps it wire-compatible:

- One WebSocket at `/ws`. The operator connects at `/ws?role=stage&key=…`, and a wrong key gets HTTP 401.
- JSON messages with a `t` field:
  - fan to server: `hello {zone, calm}`, `ping {id, t0}`, `telemetry`
  - server to fan: `welcome {cid, pixel, x, y, roomTime, tempo, cues, poll, cfg, seq}`, `pong {id, t0, t1, t2}`, `cue {id, at, fx, dur, p}`, `tempo {bpm, b0, bpb}`, `heartbeat {roomTime}`, `error {error}`
  - operator to server: `cue.fire`, `blackout`, `tempo.set`, `room.state`
- Polls run over HTTP `/api/poll/*` with a `voterId` that the browser stores in localStorage.
- Same paths and package name (`src/backend`, `foxlight-backend`, entry `server.mjs`), so `Dockerfile.backend` and `compose.yaml` keep working once the branches merge.

Additions are backward-compatible fields: `deviceId` in `hello`, and `area` in `welcome`.

## Architecture

There is one Node 20 process, with `ws` as its only dependency. All state is in memory. The logic is in pure modules with an injected clock, so tests run fast and give the same result every time.

| Module | Job |
|---|---|
| `src/clock.mjs` | Room clock: monotonic ms since start, from `performance.now()`, never wall-clock time. |
| `src/beat.mjs` | Beat grid: `{bpm, b0, bpb}`, beat and bar times, the next bar line at or after a given time, tempo changes that keep the phase continuous. |
| `src/schedule.mjs` | Cue timing: every cue lands on the first bar line at least the lead time (1500 ms) ahead. Blackout fires now. |
| `src/sync-client.mjs` | The client-side sync maths (offset, best-3 median, resync rule), shared by the tests and the load simulator. It mirrors the frontend's `clock-sync.ts`. |
| `src/room.mjs` | Room state: clients, device ids, areas, running cues, the welcome payload, message handling. No sockets inside it. |
| `server.mjs` | HTTP and WebSocket wiring: the ping fast path, stage auth, the 15 s heartbeat, the beat source. |

## Deliverables

1. **Phones sync to a predetermined beat from the server (now).**
   - The server starts a fixed tempo from configuration (`BPM`, default 120). The first bar starts at least the lead time after start.
   - A long-running `heartbeat` cue makes every phone pulse on each beat, so the beat is visible.
   - Phones work out every beat themselves from `tempo` and their clock offset. No message is sent per beat.
   - The operator can change the tempo. The change takes effect on a future bar line, and the beats before it don't move.
   - Late joiners and reconnects get the tempo and the running cues in `welcome`.
2. **The beat comes from the beat laptop.** The laptop gets its own authenticated socket and sends tempo, downbeat phase, energy bands and sections. Tap tempo can override it. If the laptop is lost, phones ease into a calm glow.
3. **The show director.** It maps song sections to patterns and mood to palettes.
4. **Votes.** These run on the organizer's timer, with about 10 s of listening first. The AI picks two of the three showpieces to offer. There is one final vote per device, and the winner plays at the next breakdown.
5. **Areas.** This covers the organizer's area editor, area ids from phones, the per-area delay, and whole-crowd effects only for phones without an area.

## Tests for deliverable 1 (written first)

All tests use `node --test` with no extra framework.

| Requirement (spec section) | Test |
|---|---|
| Room time is monotonic and starts near 0 (1) | `clock.test.mjs` |
| Pong carries `t0` back, with `t1 ≤ t2` on the room clock; malformed pings are ignored (1) | `server.test.mjs` |
| Offset formula, best-3 median, resync accept rule (1) | `sync-client.test.mjs` |
| Beat n lands at `b0 + n × 60000 / bpm`; next bar line at or after a time (1) | `beat.test.mjs` |
| Tempo change lands on a bar line at least 1500 ms ahead and keeps earlier beats (1) | `beat.test.mjs` |
| Cues fire on the first bar at least 1500 ms ahead; blackout is immediate (1) | `schedule.test.mjs` |
| The server starts with the configured beat and a running heartbeat cue (deliverable 1) | `room.test.mjs`, `server.test.mjs` |
| `welcome` carries tempo and running cues; expired cues are pruned (2) | `room.test.mjs` |
| Reload with the same device id gets back the same area (7) | `room.test.mjs` |
| Stage needs the key; fans can't fire cues (6) | `server.test.mjs` |
| Heartbeat reaches every client every 15 s (5) | `room.test.mjs` |
| **End to end:** 40 simulated phones with random clock offsets and uneven delays sync over real WebSockets, and their local fire times for the same beat agree within 30 ms, the spec target for one area (1) | `sync.e2e.test.mjs` |

## Out of scope for deliverable 1

The beat laptop input, the show director, votes, areas and the editor are covered by later deliverables. Measuring on real phones is covered by `prep/07-test-plan.md`.

## Merging with the frontend branch

`Dockerfile.backend` on `frontend` copies only `server.mjs`. Once merged it needs to copy `src/backend/src/` too, or `COPY src/backend ./`. Run the tests with `npm test` in `src/backend`.
