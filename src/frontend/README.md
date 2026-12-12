# FoxLight frontend

## Run the temporary poll demo

From the repository root:

```bash
bash initDocker.sh
```

Open [http://localhost:8080](http://localhost:8080). The Compose setup starts the
frontend and temporary in-memory poll API. Stop both with `Ctrl+C`; the script
also accepts `build`, `down`, or `logs`.

The temporary API keeps an open poll when another client joins, starts a new poll
after close, and loses all state on restart. It is for local testing and should be
replaced by the event backend.

## Run with npm

Run `npm install` once from the repository root. Then run these commands in
separate terminals:

```bash
npm run backend
npm run dev
```

Vite proxies `/api` requests to the local API.

The temporary API exposes `POST /api/poll/reinitialize`,
`POST /api/poll/vote`, and `POST /api/poll/status`. Each poll lasts 15 seconds,
accepts vote changes until close, then the winning option's color order drives
an eight-second strobe before the next poll is initialized.

Request bodies:
- Reinitialize: `{ "voterId": "..." }`
- Vote: `{ "pollId": "...", "voterId": "...", "optionIndex": 0 }`
- Status: `{ "pollId": "...", "voterId": "..." }`

Responses include the poll question/options, absolute vote counts, `closesAt`,
`remainingMs`, `status`, `winnerIndex`, and `myVoteIndex`.

HTTPS must be provided by a reverse proxy or hosting platform for browser APIs
such as Screen Wake Lock and Web Share.
