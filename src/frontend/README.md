# FoxLights local prototype

## Run with Docker

From the repository root:

```bash
bash initDocker.sh
```

Open `http://localhost:8080` for the fan page and `http://localhost:8080/stage`
for the master view. The default local stage key is `local-demo-key`; set
`STAGE_KEY` before starting Compose to override it.

The master view provides one QR code, a live connected-client grid, automatically
applied cue and tempo controls, black-start pulses/gradients with a configurable
accent color (yellow by default), calm mode, crowd poll launch, and blackout.
Starting a poll requires the server's `ORGANIZER_KEY`; otherwise polls open
automatically every 15 minutes. Room state is in memory and resets when the
backend restarts.
The latest operator-selected accent also overrides the fan-side default pulse
palette until changed; it is retained in room memory, not across backend restarts.

After joining, the fan page initializes the active poll and shows its vote
options. Votes can be changed before the poll closes; after the result strobe,
the next poll starts automatically.
Fans may opt in to browser location matching when venue outlines are configured;
only the matching area ID is sent. Without a match or permission, the manual
spot picker remains available.

## Run with npm

Run `npm install` once from the repository root, then use separate terminals:

```bash
npm run backend
npm run dev
```

Vite proxies `/api` and `/ws` to the backend on port 3000. Set `STAGE_KEY` for
the backend and open `/stage?key=YOUR_KEY`.

The clock-sync and synchronized cue flow should be checked on the actual iOS
and Android devices and network paths in
[`../../prep/prep/07-test-plan.md`](../../prep/prep/07-test-plan.md). Do not
claim a measured sync result until the slow-motion test is run.
