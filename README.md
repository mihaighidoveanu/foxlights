# FoxLights

## Run locally with Docker

From the repository root:

```bash
bash initDocker.sh
```

Open `http://localhost:8080`; the master view is at `/stage`. The local stage
key defaults to `local-demo-key`. Set `STAGE_KEY` in the environment before
starting Compose to override it. Set `ORGANIZER_KEY` to choose a poll-control
key; if unset, the backend prints a generated key at startup. The script also
accepts `build`, `down`, or `logs`.

The stage shows a QR code for the fan page, live client positions, and controls
for synchronized black-start pulses/gradients with an adjustable accent color,
60–600 BPM tempo, operator-controlled calm mode, polls, and blackout. The pulse
effect starts selected and its accent defaults to yellow. Cue and tempo settings
apply as they change. Starting a poll requires the `ORGANIZER_KEY` printed at
backend startup (or set in the environment). Polls open automatically every 15
minutes by default. Room state resets when the backend restarts.

HTTPS must be provided by a reverse proxy or hosting platform for browser APIs
such as Screen Wake Lock and for the public event.
On the fan page, location-based area matching is optional and requires drawn
venue outlines; otherwise people can pick a spot manually. Only the matched
area ID is sent to the server.

## Run with npm

From the repository root, install once and run the backend and Vite frontend in
separate terminals:

```bash
npm install
npm run backend
npm run dev
```

Set the same `STAGE_KEY` environment variable for the backend. Vite proxies
`/api` and `/ws` to `localhost:3000`.

The fan joins the room at `/`, while the operator opens `/stage?key=YOUR_KEY`.
Clock sync uses eight pings on join and three-ping bursts every 15 seconds. This
prototype has not been measured on physical devices; use
[`prep/prep/07-test-plan.md`](./prep/prep/07-test-plan.md) before reporting sync
accuracy or deployment readiness.
