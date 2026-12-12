# FoxLight

## Run locally with Docker

From the repository root:

```bash
bash initDocker.sh
```

Open `http://localhost:8080`; the master view is at `/stage`. The local stage
key defaults to `local-demo-key`. Set `STAGE_KEY` in the environment before
starting Compose to override it. The script also accepts `build`, `down`, or
`logs`.

The stage shows a QR code for the fan page, live client positions, and controls
for synchronized solid-color cues, tempo, and blackout. The WebSocket room and
poll API keep state in memory and reset when the backend restarts.

HTTPS must be provided by a reverse proxy or hosting platform for browser APIs
such as Screen Wake Lock and for the public event.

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
Clock sync uses eight pings on join and resynchronizes every 20 seconds. This
prototype has not been measured on physical devices; use
[`prep/prep/07-test-plan.md`](./prep/prep/07-test-plan.md) before reporting sync
accuracy or deployment readiness.
