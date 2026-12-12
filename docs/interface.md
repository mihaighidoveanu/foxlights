# Foxlight: backend ↔ frontend interface

This is the contract between the fan and operator pages (frontend) and the server (backend). The backend and frontend can be built in parallel against it.

**The interface is REST.** The full machine-readable contract is [openapi.yaml](openapi.yaml): open it in any OpenAPI viewer, or generate a client from it. Every endpoint is implemented and tested in `src/backend/test/rest.test.mjs`.

| Need | REST call |
|---|---|
| Sync the clock | `GET /api/time?t0=…` |
| Join or rejoin | `POST /api/fans` |
| Change area | `PUT /api/fans/{deviceId}/area` |
| What to show next | `GET /api/show` every second: beat grid, cues, and the beat flashes for the next 2.5 s |
| Vote | `POST /api/poll/reinitialize`, `/status`, `/vote` |
| Operator | `GET /api/stage/state`, `POST /api/stage/cues`, `/tempo`, `/blackout`, with an `X-Stage-Key` header |

**REST and timing.** Phones flash on time even with REST, because everything is sent ahead: the beat grid and beat flashes cover the next 2.5 s, and operator cues start at least 1.5 s ahead. Polling has two costs:
- A blackout reaches a phone up to one poll later, about 1 s, instead of at once.
- The server handles one request per phone per second. That is about 300 a second at Hackstage, which is easy; a festival would need several server copies.

**The WebSocket below stays as an optional push channel.** It carries the same JSON shapes. It is what the current frontend already uses, and it is the only way to get an instant blackout. The frontend can move to REST at its own pace.

The rest of this file describes the WebSocket messages and rules shared by both.

It was derived from the `frontend` branch as it is (commit 1d5c618) and changes none of its code: everything that branch sends and reads works today. Sections marked **planned** describe what later backend deliverables will add. The frontend can build against them now.

## Rules both sides follow

1. **Only add, never break.** The backend may add fields and new message types. It will not rename, remove or retype a field listed here without updating this file first.
2. **Ignore what you don't know.** The frontend ignores unknown message types and unknown fields, as it already does. The backend answers an unknown message with an `error` and keeps the connection open.
3. **Room time.** Every time (`at`, `b0`, `roomTime`, `t1`, `t2`, `closesAt`, `serverNow`) is in milliseconds on the server's room clock, which starts at 0 when the server starts. Phones convert with `roomNow = performance.now() + offset`, where `offset` comes from the clock sync below.
4. **JSON everywhere.** WebSocket frames are JSON text with a `t` field naming the message type. Each frame is at most 16 KB.

## Connections

| What | Where | Who |
|---|---|---|
| Fan socket | `GET /ws` (WebSocket) | every phone |
| Operator socket | `GET /ws?role=stage&key=<STAGE_KEY>` | the stage page. A wrong key is refused with HTTP 401 |
| Poll API | `POST /api/poll/reinitialize`, `/status`, `/vote` | fan page |
| Health | `GET /api/health` → `{ "ok": true }` | hosting, monitoring |

In development, Vite proxies `/ws` and `/api` to `localhost:3000`. In Docker, nginx does the same (`docker/nginx.conf`).

## Clock sync (fan and operator sockets)

| Direction | Message | When |
|---|---|---|
| phone → server | `{ t: "ping", id: int, t0: number }` | 8 pings, 100 ms apart, on connect; then one every 20 s |
| server → phone | `{ t: "pong", id, t0, t1, t2 }` | at once. `t0` is echoed back; `t1` is when the server received the ping and `t2` when it sent the pong |

The phone computes `rtt = (t3 − t0) − (t2 − t1)` and `offset = ((t1 − t0) + (t2 − t3)) / 2`. After the burst, it keeps the median offset of the 3 lowest-rtt samples. On a resync, it accepts a sample only if its rtt is at most 1.5 × the best so far, and moves the offset by at most 5 ms per step unless the change is 50 ms or more. `clock-sync.ts` already does this.

A ping with a non-integer `id` or a non-numeric `t0` gets no pong.

## Fan socket messages

### phone → server

| Message | Fields | Notes |
|---|---|---|
| `hello` | `zone: { c: "L"｜"C"｜"R", r: "F"｜"M"｜"B" }`, `calm: boolean`, optional `deviceId: string` | Sent once, after the socket opens. Send back the `deviceId` from an earlier `welcome` so a reload keeps the same identity and area |
| `telemetry` | anything | Accepted and ignored for now |
| `area.set` **planned for the frontend** (the backend accepts it today) | `zone` as in `hello` | For the "Change" button: updates the phone's area without reconnecting |

### server → phone

| Message | Fields | When |
|---|---|---|
| `welcome` | `cid`, `pixel`, `x`, `y`, `roomTime`, `tempo`, `cues`, `poll: null`, `cfg: { pingMs, maxFlashHz, leadMs }`, `seq`; added fields: `deviceId`, `area` (e.g. `"MC"`, or `null`), `tempos` | Reply to `hello`, within 3.5 s |
| `cue` | `id`, `at`, `fx`, `dur`, `p: { color?, hz? }`, `seq` | Ahead of time: show `p.color` from `at` until `at + dur` |
| `tempo` | `bpm`, `b0`, `bpb`, `seq` | When the tempo changes. The new grid starts at `b0`, a future bar line; beats before `b0` keep the old grid |
| `heartbeat` | `roomTime`, `seq` | Every 15 s, to keep the connection alive |
| `error` | `error: string` | When a message is rejected |

**Cue effects (`fx`)**

| fx | Meaning |
|---|---|
| `beat` | One beat flash, 150 ms long. The server sends one per beat, about 1.5 s ahead. First beat of the bar: `#7CF5C4`; other beats: `#2E8F6E`. Above 120 BPM only every other beat flashes, so a screen never flashes more than twice a second. Beat cues are not repeated in `welcome.cues` |
| `solid` | Operator colour for `dur` ms, starting on the next bar line at least 1.5 s ahead. No beat flashes are sent while it shows |
| `strobe` | Like `solid`, plus `p.hz`, which is never above 2 |
| `blackout` | Black for `dur` ms, starting at once. It wins over any other cue |

The current frontend paints the latest running cue, with blackout first. That is all the beat needs, so it already flashes on the beat with no changes.

**Using `tempo` (optional for the frontend):** beat `n` lands at `b0 + n × 60000 / bpm`. A page that wants its own beat animations can draw them from `tempo` instead of `beat` cues. The `demo.html` test page does this.

## Operator socket messages

| Direction | Message | Fields | Effect |
|---|---|---|---|
| stage → server | `room.state` | none | Asks for the current state |
| stage → server | `cue.fire` | `fx: "solid"｜"strobe"`, `dur` (500–60000 ms), `p: { color: "#RRGGBB", hz? }` | Broadcasts a `cue` on the next bar |
| stage → server | `tempo.set` | `bpm` (clamped to 60–200) | Broadcasts a `tempo` for the next bar at least 1.5 s ahead |
| stage → server | `blackout` | none | Broadcasts a `blackout` cue at once |
| server → stage | `room.state` | `roomTime`, `tempo`, `tempos`, `cues`, `clients: [{ cid, pixel, x, y, area }]`, `seq` | On connect and on request |
| server → stage | `clients` | `clients`, `seq` | When a phone joins, leaves or changes area |
| server → stage | `cue`, `tempo`, `heartbeat`, `error` | as for fans | |

## Poll API (HTTP, JSON)

All three endpoints return a **poll view**:

```json
{
  "pollId": "poll-1",
  "question": "Which color sequence should lead the strobe?",
  "options": [{ "label": "Coral → Mint → Lemon", "color": "#FF806E", "strobeOrder": [0, 1, 2] }],
  "counts": [0, 1, 0],
  "closesAt": 52000, "locksAt": 52000, "playsAt": 62000, "serverNow": 40000, "remainingMs": 12000,
  "status": "open | closing | closed",
  "winnerIndex": null,
  "myVoteIndex": 1
}
```

| Endpoint | Body | Result |
|---|---|---|
| `POST /api/poll/reinitialize` | `{ voterId? }` | The open poll, or a new 15 s poll if the last one has closed |
| `POST /api/poll/status` | `{ pollId, voterId }` | The poll view. 404 if `pollId` is no longer the current poll |
| `POST /api/poll/vote` | `{ pollId, voterId, optionIndex }` | The poll view with the vote counted. Voting again replaces the earlier vote. **409 once the vote has locked** |

`voterId` is 8–128 characters; the frontend stores it in localStorage. Errors are `{ "error": "…" }` with status 400, 404, 409 or 413.

**Changing a vote:** fans can change their vote until `locksAt`, 10 s before the winning showpiece plays at `playsAt`. After that, votes are final. `closesAt` equals `locksAt`, so the current frontend's "Vote again" works as it is.

## Planned: showpiece votes (deliverable 4)

These will use the same poll API and the same poll view, so the frontend needs no new calls:

- `options` will be two showpieces, picked by the AI from Fireworks, Ocean and Lighters. Each keeps `label` and `color` and gains `id: "fireworks"｜"ocean"｜"lighters"`. `strobeOrder` stays present for compatibility.
- `question` becomes the vote prompt, for example "What should the crowd light up next?".
- The winner plays as cues with `fx: "fireworks"｜"ocean"｜"lighters"`, carrying `p.color` as a fallback. Until the frontend draws these effects, it shows the fallback colour.
- While a vote is open, each area glows in the colour of the option it leans toward. This is sent as `solid` cues.
- The vote opens on the organizer's timer, not when the page loads. Until then `reinitialize` keeps today's behaviour.

## Planned: beat laptop and lost connection (deliverable 2)

- No new phone messages: tempo still arrives as `tempo`, and patterns still arrive as cues.
- **Lost connection:** if the socket closes or no message arrives for 20 s, the phone should ease into a calm glow, not go black. This is frontend behaviour; the backend can't send it, because the connection is gone.

## Running the backend for frontend work

From the repo root, after the `backend` and `frontend` branches are merged:

```bash
npm install
npm run backend     # node src/backend/server.mjs on :3000, a fixed 120 BPM beat
npm run dev         # Vite on :5173, proxies /ws and /api to :3000
```

The real backend runs on its own with a fixed beat, so it can stand in as the mock. Set `BPM=…` to change the start tempo and `STAGE_KEY=…` for the operator page. `http://localhost:3000/` serves a bare beat test page.

**Docker:** `Dockerfile.backend` copies only `server.mjs`, but the backend is now several files. Change its copy line to `COPY src/backend ./` (keeping `CMD ["node", "server.mjs"]`) when merging.

## Checking the contract

`src/backend/test/` checks the backend side: `server.test.mjs` and `poll.test.mjs` cover the message and response shapes above. The frontend branch was also run unchanged against this backend: join, beat flashes, vote, and the operator page with its crowd count.
