# FoxLights: backend ↔ frontend interface

This is the contract between the fan and operator pages (frontend) and the server (backend). The backend and frontend can be built in parallel against it.

**The interface is REST.** The full machine-readable contract is [openapi.yaml](openapi.yaml): open it in any OpenAPI viewer, or generate a client from it. Every endpoint is implemented and tested in `src/backend/test/rest.test.mjs`.

| Need | REST call |
|---|---|
| Sync the clock | `GET /api/time?t0=…` |
| The organizer's areas | `GET /api/venue`: the areas (names, landmarks, light delays) and the venue in use (`venue`: where it is, its grid, which area each square belongs to, and whether phones use location) |
| Join or rejoin | `POST /api/fans` with an `areaId` (or the 3×3 `zone`, or nothing to skip) |
| Change area | `PUT /api/fans/{deviceId}/area` |
| What to show next | `GET /api/show` every second: beat grid, cues, and smooth beat fades for the next 2.5 s |
| Vote | `POST /api/poll/reinitialize`, `/status`, `/vote` |
| Operator | `GET /api/stage/state`, `POST /api/stage/cues` (whole crowd or chosen areas), `/tempo`, `/tap`, `/calm`, `/blackout`, `/analysis` (the beat laptop), with an `X-Stage-Key` header |
| Organizer | `GET`/`POST /api/organizer/venues`, `PUT`/`DELETE /api/organizer/venues/{id}` and `PUT /api/organizer/venues/active` (the Venues tab: built-in demo venues and the organizer's own grids, one in use), `PUT /api/organizer/venue` (older drawn-areas editor), `GET`/`PUT /api/organizer/settings` (vote timer), `POST /api/organizer/votes` (start a vote now), `GET`/`POST /api/organizer/showpieces` and `PUT`/`DELETE /api/organizer/showpieces/{id}` (the pattern designer: the showpieces the AI picks two from for each vote), with an `X-Organizer-Key` header |

**The beat laptop is not part of this API.** The organizer screen (`/organizer`) joins the stage socket as `/ws?role=organizer&key=ORGANIZER_KEY` and then sees and steers the room as the stage does. It hears the song through a cable from the mixer, and its analysis feeds the show inside the backend: tempo, mood, song sections, the AI's two showpiece picks, and the predicted breakdown. Phones only ever see the results, as tempo, cues and vote options. So the AI model can be chosen and swapped without touching the frontend. See [backend-plan.md](backend-plan.md).

**Venues and areas.** The organizer draws the crowd area's outline on the map and marks the stage. The server lays a fine grid over it, turned to face the stage: one square per `cellM` metres (how far apart phone location can tell two people; 30 m by default, adjustable), row 0 by the stage, column 0 on the crowd's left, up to 20 × 20. Squares whose middle is outside the outline belong to nothing. Brand patterns use this grid as is: `GET /api/venue` → `venue.rows`, `venue.cols`, `venue.cellWidthM`/`cellDepthM`, `venue.outline`, `venue.stage` and `venue.cells`.

Fans only ever see 3 × 3 zones, whatever the grid's size: Front/Middle/Back × left/centre/right, ids `FL` … `BR`. Each square belongs to the zone its middle falls in (a 10-row grid splits into thirds). `cells[row][col]` holds that zone id. The zones are the areas the room uses: area cues, votes and light delays (from each zone's distance to the front, at about 343 m/s). Indoor venues have no outline: just the 3 × 3 zones. Built-in demo venues are read-only: saving one makes a copy.

The fan page asks for location only after the fan taps **Find my spot**. It turns the coordinates into a square and the square into a zone, in the browser, and sends only the square `[row, col]` (the server works out the zone from it) or, when the fan picked a zone by hand, the zone id. Phones with a square get square cues for that square; phones with only a zone get a square cue when any targeted square is in their zone. Outside the outline, or when location is denied or very rough, the 3 × 3 map opens with the nearest zone picked. Skip means no zone: whole-crowd effects only. When the venue in use changes, every socket gets `{ "t": "venue", "id": … }`; phones whose zone is gone lose it and look again (or ask).

The default fan pulse is black → white → black, synchronized to the room beat and the poll winner's rhythm. Calm mode starts enabled and is controlled only by the stage operator; phones receive the setting but cannot change it. An operator pulse cue (including the legacy strobe cue) sets the room's in-memory `operatorColor`; it overrides white until the operator resets it or the backend restarts. Reset also cancels active operator pulse cues.

**REST and timing.** Phones fade on beat with REST, because everything is sent ahead: the beat grid and smooth fade cues cover the next 2.5 s, and operator cues start at least 1.5 s ahead. Polling has two costs:
- A blackout reaches a phone up to one poll later, about 1 s, instead of at once.
- The server handles one request per phone per second. That is about 300 a second at Hackstage, which is easy; a festival would need several server copies.

**Decision (2026-12-12): REST plus push.** The WebSocket below is the push channel. It carries the same JSON shapes. It is what the current frontend already uses, and it is the only way to get an instant blackout. The frontend can move to REST at its own pace.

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
| phone → server | `{ t: "ping", id: int, t0: number }` | 8 pings, 100 ms apart, on connect; then 3-ping bursts, 100 ms apart, every 15 s |
| server → phone | `{ t: "pong", id, t0, t1, t2 }` | at once. `t0` is echoed back; `t1` is when the server received the ping and `t2` when it sent the pong |

The phone computes `rtt = (t3 − t0) − (t2 − t1)` and `offset = ((t1 − t0) + (t2 − t3)) / 2`. After the burst, it keeps the median offset of the 3 lowest-rtt samples. On a resync, it accepts a sample only if its rtt is at most 1.5 × the best so far, and moves the offset by at most 5 ms per step unless the change is 50 ms or more. `clock-sync.ts` already does this.

A ping with a non-integer `id` or a non-numeric `t0` gets no pong.

## Fan socket messages

### phone → server

| Message | Fields | Notes |
|---|---|---|
| `hello` | `square: [row, col]` (placed by location), `areaId` or `zone: { c: "L"｜"C"｜"R", r: "F"｜"M"｜"B" }`, optional `deviceId: string` | Sent once, after the socket opens. Send back the `deviceId` from an earlier `welcome` so a reload keeps the same identity and area |
| `telemetry` | anything | Accepted and ignored for now |
| `area.set` | `square`, `areaId` or `zone`, as in `hello` | For the "Change" button: updates the phone's area without reconnecting |

### server → phone

| Message | Fields | When |
|---|---|---|
| `welcome` | `cid`, `pixel`, `x`, `y`, `roomTime`, `tempo`, `tempos`, `cues`, `calm`, `poll: null`, `cfg: { pingMs, maxFlashHz, leadMs }`, `operatorColor`, `seq`; added fields: `deviceId`, `area` (an area id, or `null`), `delayMs` (the area's light delay, to add to every cue time) | Reply to `hello`, within 3.5 s |
| `cue` | `id`, `at`, `fx`, `dur`, `p: { color?, colors?, hz?, speed?, intensity? }`, optional `areas`, `seq` | Ahead of time: show the selected effect from `at` until `at + dur`; gradients use 2–5 colors in `p.colors`. A cue with the same `id` replaces the earlier one. Area cues reach only phones in those areas |
| `operator.color` | `color: "#RRGGBB"`, `seq` | Broadcast when an operator fires a pulse cue; stays the room's pulse accent until reset or backend restart |
| `operator.color.reset` | `seq` | Clears the room pulse accent and active operator pulse cues; phones return to black → white → black |
| `tempo` | `bpm`, `b0`, `bpb`, `seq` | When the tempo changes. The new grid starts at `b0`, a future bar line; beats before `b0` keep the old grid |
| `heartbeat` | `roomTime`, `seq` | Every 15 s, to keep the connection alive |
| `error` | `error: string` | When a message is rejected |

**Cue effects (`fx`)**

| fx | Meaning |
|---|---|
| `beat` | Smooth black-to-color-to-black fade over the beat interval, sent about 1.5 s ahead with the operator accent or white by default. The server spaces pulses to stay at or below 2 Hz; calm mode dims them and caps them at 1 Hz. Beat cues are not repeated in `welcome.cues` |
| `solid` | Operator colour for `dur` ms, starting on the next bar line at least 1.5 s ahead. No beat pulses are sent while it shows |
| `gradient` | Static full-screen linear gradient from 2–5 validated `p.colors`, starting on the next bar line; the stage UI fixes the first stop to black |
| `pulse` | Smooth pulse from black to `p.color`, synchronized to the room beat and the crowd poll's selected rhythm. Calm mode dims it and caps it at 1 Hz |
| `strobe` | Legacy cue name rendered only as a smooth fade pulse; follows room BPM with `p.hz` as a maximum rate (never above 2 Hz). Calm mode dims it and caps it at 1 Hz |
| `glow` | Soft colour, usually for one area: while a vote is open, each area glows in the colour of the option it leans toward. The beat continues as a smooth fade |
| `calm` | Slow dim fade in/out of `p.color` (at most 0.5 Hz and 30% intensity), starting at once. From the operator's calm mode, or when the beat laptop goes quiet. Ended by the same cue `id` with a `dur` that ends now |
| `fireworks`, `ocean`, `lighters` | The winning showpiece, sent 10 s ahead, playing for one phrase (8 bars). The frontend pulses the operator accent or white, using `p.speed` to follow the selected rhythm |
| `blackout` | Black for `dur` ms, starting at once. It wins over any other cue |

The current frontend paints the latest running cue, with blackout first. Beat cues fade smoothly through a full room-beat interval; no effect uses an abrupt on/off flash.

**Using `tempo` (optional for the frontend):** beat `n` lands at `b0 + n × 60000 / bpm`. A page that wants its own beat animations can draw them from `tempo` instead of `beat` cues. The `demo.html` test page does this.

## Operator socket messages

| Direction | Message | Fields | Effect |
|---|---|---|---|
| stage → server | `room.state` | none | Asks for the current state |
| stage → server | `cue.fire` | `fx: "solid"｜"gradient"｜"pulse"｜"strobe"｜"glow"`, `dur` (500–60000 ms), `p: { color: "#RRGGBB", colors?: ["#RRGGBB", ...], hz? }`, optional `areas: [zoneId, ...]` and/or `squares: [[row, col], ...]` (1–400 squares of the venue's grid) | Broadcasts a `cue` on the next bar; pulse cues (including legacy strobe) also set the room's default pulse accent |
| stage → server | `operator.color.reset` | none | Clears the accent and active operator pulse cues, returning fans to black → white → black |
| stage → server | `tempo.set` | `bpm` (clamped to 60–600) | Sets a manual tempo override and broadcasts the new grid for the next bar |
| stage → server | `tempo.follow` | none | Clears the manual override; the next beat-laptop analysis sets tempo again |
| stage → server | `blackout` | none | Broadcasts a `blackout` cue at once |
| stage → server | `calm.set` | `on: boolean` | Stage-only control for calm mode; enabled by default |
| stage → server | `tap` | optional `at` (room time) | One tap; from the 4th tap the tempo follows the taps and becomes a manual override |
| stage → server | `analysis` | `bpm` + `downbeatAt` (room time), optional `mood`, `section`, `nextBreakdownAt`, `picks`, `insight` (the laptop's own reading for the organizer screen, an object of at most 6000 characters) | The beat laptop's reading of the music, about once a bar; same as `POST /api/stage/analysis` |
| server → stage | `room.state` | `roomTime`, `tempo`, `tempos`, `cues`, `clients: [{ cid, pixel, x, y, area }]`, `calm`, `operatorColor`, `operatorTempoOverride`, `seq` | On connect and on request |
| server → stage | `music` | `bpm`, `mood`, `section`, `picks`, `nextBreakdownAt`, `insight`, `lastAt` (room time), `timeoutMs` | After each analysis; also in `room.state` as `music` |
| server → stage | `clients` | `clients`, `seq` | When a phone joins, leaves or changes area |
| server → stage | `cue`, `tempo`, `operator.color`, `operator.color.reset`, `heartbeat`, `error` | as for fans | |
| server → stage | `tempo.mode` | `manual: boolean`, `seq` | Reports whether manual tempo overrides music analysis |

A stage-set tempo stays authoritative while the beat laptop continues sending mood, section, and breakdown analysis. Use **Follow music tempo** to let the next valid laptop analysis update the beat grid again.
The stage exposes a BPM slider and numeric input (60–600 BPM); both show pending tempo changes scheduled for the next bar. At high tempos the backend spaces beat fades to remain at or below 2 Hz.
The live crowd dots follow scheduled cues, each client's area color, room tempo, and operator calm setting.

## Poll API (HTTP, JSON)

All three endpoints return a **poll view**:

```json
{
  "pollId": "poll-1",
  "question": "What should the crowd light up next?",
  "options": [{ "label": "Fireworks", "color": "#FF6A3D", "speed": 0.8, "strobeOrder": [0, 2, 1] }],
  "counts": [0, 1, 0],
  "closesAt": 52000, "locksAt": 52000, "playsAt": 62000, "serverNow": 40000, "remainingMs": 12000,
  "status": "open | closing | closed",
  "winnerIndex": null,
  "myVoteIndex": 1
}
```

| Endpoint | Body | Result |
|---|---|---|
| `POST /api/poll/reinitialize` | `{ voterId? }` | The open vote. **404 "No vote right now."** between votes |
| `POST /api/poll/status` | `{ pollId, voterId }` | The poll view. 404 if `pollId` is no longer the current poll |
| `POST /api/poll/vote` | `{ pollId, voterId, optionIndex, deviceId? }` | The poll view with the vote counted. Voting again replaces the earlier vote. **409 once the vote has locked**. With `deviceId`, the vote counts toward its area's glow |

`voterId` is 8–128 characters; the frontend stores it in localStorage. Errors are `{ "error": "…" }` with status 400, 404, 409 or 413.

**Changing a vote:** fans can change their vote until `locksAt`, 10 s before the winning showpiece plays at `playsAt`. After that, votes are final. `closesAt` equals `locksAt`, so the current frontend's "Vote again" works as it is.

## Showpiece votes

- **When:** on the organizer's timer (`voteEveryMs`), or when the organizer starts one. The beat laptop first listens for `listenMs` (10 s); fans see nothing different meanwhile.
- **Default timer:** one poll every 15 minutes (`voteEveryMs: 900000`).
- **Options:** two showpieces out of Fireworks, Ocean and Lighters, picked by the AI to suit the song. Winning `speed` ≥ 0.6 pulses every beat, ≥ 0.3 every two beats, otherwise every four beats; fast tempos are capped at 2 Hz. Pulses use white by default, or the operator's persistent accent. `strobeOrder` remains in the API for compatibility but no longer drives phone pulse colors. Without AI picks, the mood decides: Lighters and Ocean for calm songs, Fireworks and Ocean for loud ones.
- **Timing:** the winner plays at `playsAt`: the breakdown the laptop predicts, or the phrase line at the end of `maxBreakdownWaitMs`. Votes can change until `locksAt`, 10 s before. Then every phone gets the showpiece cue ahead of time.
- **Between votes:** `reinitialize` answers 404 "No vote right now.". **This is the one change the current frontend notices:** it shows that text as an error until it treats 404 as "no vote now, ask again later".

## Lost connection

- **The beat laptop goes quiet** for 4 s: every phone gets a `calm` cue. It ends when the beat comes back.
- **A phone loses its connection:** it should keep playing on its own clock with the last beat grid, then ease into a calm glow, not go black. This is frontend behaviour; the server can't reach a phone that has lost its connection.

## Running the backend for frontend work

From the repo root (the `frontend` branch is merged into `backend`):

```bash
npm install
npm run backend     # node src/backend/server.mjs on :3000, a fixed 120 BPM beat
npm run dev         # Vite on :5173, proxies /ws and /api to :3000
```

The real backend runs on its own with a fixed beat, so it can stand in as the mock. Set `BPM=…` to change the start tempo, `STAGE_KEY=…` for the operator page and `ORGANIZER_KEY=…` for the organizer endpoints (without it, each run makes a random key and prints it). `http://localhost:3000/demo` serves a bare beat test page.

**Deploy (Railway):** `Dockerfile.railway` builds the fan app and runs the backend with `STATIC_DIR` pointing at the build, so one service serves the fan page at `/`, the operator page at `/stage`, the API and the WebSocket. Set `STAGE_KEY` and `ORGANIZER_KEY` in Railway's variables.

**Docker:** `Dockerfile.backend` copies the whole `src/backend` folder, since the backend is several files. Backend tests: `cd src/backend && npm test`.

## Checking the contract

`src/backend/test/` checks the backend side: `server.test.mjs` and `poll.test.mjs` cover the message and response shapes above. The frontend branch was also run unchanged against this backend: join, smooth beat fades, vote, and the operator page with its crowd count.
