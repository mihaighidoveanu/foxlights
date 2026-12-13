# FoxLights backend: technical plan

This is the plan for building the backend from [spec.md](../spec.md) test-first. The first deliverable is **phones syncing to a predetermined beat that comes from the server**. Later deliverables swap that fixed beat for the one the beat laptop hears in the music.

## Constraints from the frontend branch

The `frontend` branch already speaks a protocol to a temporary `src/backend/server.mjs`, so the new backend keeps it wire-compatible:

- One WebSocket at `/ws`. The operator connects at `/ws?role=stage&key=…`, and a wrong key gets HTTP 401.
- JSON messages with a `t` field:
  - fan to server: `hello {zone}`, `ping {id, t0}`, `telemetry`
  - server to fan: `welcome {cid, pixel, x, y, roomTime, tempo, cues, calm, poll, cfg, seq}`, `pong {id, t0, t1, t2}`, `cue {id, at, fx, dur, p}`, `tempo {bpm, b0, bpb}`, `heartbeat {roomTime}`, `error {error}`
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

1. **Phones sync to a predetermined beat from the server.** Done.
2. **The beat comes from the beat laptop.** The laptop hears the song through a cable from the mixer; it is not part of the public API. Its analysis process calls the room's internal hook `applyAnalysis({ bpm, downbeatAt, mood, section, picks, nextBreakdownAt })` about once per bar:
   - `bpm` and `downbeatAt` move the beat to the music, starting on one of the music's bar lines at least 1.5 s ahead. Small differences (under 0.5 BPM and 20 ms) are ignored, so the beat doesn't jitter.
   - `picks` are the AI's two showpieces with their colour, speed and intensity; `nextBreakdownAt` is its predicted breakdown. The vote uses both.
   - If no analysis arrives for 4 s, every phone eases into a calm glow until it returns.
   - **Done:** the hook and its tests; the stage socket's `analysis` message and `POST /api/stage/analysis` (checked input) reach it; the laptop program in `src/laptop` (Python, AI beat model Beat This! small) finds tempo and bar lines live and sends them. **Still open:** mood, sections, predicted breakdown and the AI's picks from the laptop.
   - Tap tempo from the operator overrides it for songs with no clear beat. Done.
   - Beat pulses take the mood's palette, one colour per bar in turn, while the laptop is heard; the operator's accent colour overrides it. Done.
3. **The show director.** It maps song sections to patterns (groove: heartbeat, build-up: sparkle, drop: blackout then white, breakdown: wave) and mood to palettes, changing on phrase lines. Not started; it only needs the hook above and cues.
4. **Votes.** Done: organizer timer, about 10 s of listening first, two showpieces from the AI's picks (or from the mood), changeable until 10 s before the showpiece plays, per-area glow, the winner played as a showpiece cue for one phrase.
5. **Areas.** Done: organizer areas with outlines and light delays, join and Change by area id, area-only cues. The organizer's editor page itself is frontend work.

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
