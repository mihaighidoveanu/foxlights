# FoxLight frontend

## Run with Docker

From the repository root, start the app and build the image with:

```bash
bash initDocker.sh
```

Open [http://localhost:8080](http://localhost:8080). Stop the container with
`Ctrl+C`. The script also accepts `build`, `down`, or `logs`; `run` is an alias
for the default `up` command.

The image builds the Vite app and serves its static output through Nginx. HTTPS
must be provided by a reverse proxy or hosting platform for browser APIs such as
Screen Wake Lock and Web Share.

## Run with npm

From the repository root, run `npm install` once and then `npm run dev`.
