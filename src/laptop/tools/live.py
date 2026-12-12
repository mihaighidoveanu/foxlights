"""Live visualiser: pick a song, press play, and watch the laptop's AI predict
the show in real time, for one fan's phone and for a whole simulated crowd.

  python tools/live.py                       # songs from <repo>/visualiser/, opens the browser
  python tools/live.py --songs ~/Music/test  # another folder of songs
  python tools/live.py --song "Brain Dance.mp3"   # open with that song picked
  python tools/live.py --no-feeling          # skip the CLAP mood AI (measurements only)

The browser plays the song and tells this program, several times a second, how
far into the song it is. Once a second this program takes the music heard up
to that point (never later), runs the same beat AI and mood code as the live
laptop, and sends the predictions back. The page applies each prediction only
when it arrives, so it shows the real delay of the AI on this computer. If the
show looks wrong here, it will look worse with a server and phones in between.
"""
from __future__ import annotations

import argparse
import asyncio
import http.server
import json
import mimetypes
import sys
import threading
import time
import urllib.parse
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from foxlight_laptop.grid import GridKeeper, fit_grid  # noqa: E402
from foxlight_laptop.mood import combine, read_mood, smooth_feelings, to_analysis  # noqa: E402
from foxlight_laptop.sources import load_mono  # noqa: E402
from foxlight_laptop.tracker import SR, WINDOW_S, BeatTracker  # noqa: E402

READ_EVERY_S = 1.0     # same rhythm as the live laptop
FEEL_EVERY = 3         # CLAP listens every 3rd reading, as on the live laptop
MIN_AUDIO_S = 4.0
SONG_TYPES = {".mp3", ".ogg", ".wav", ".flac", ".m4a", ".aac"}
REPO = HERE.parents[2]


class Engine:
    """The laptop's AI parts, loaded once and shared by every open page."""

    def __init__(self, model: str, feeling: bool):
        print(f"Loading the AI beat model ({model})...", flush=True)
        self.tracker = BeatTracker(model)
        self.listener = None
        if feeling:
            try:
                from foxlight_laptop.feeling import FeelingListener
                print("Loading the CLAP mood AI...", flush=True)
                self.listener = FeelingListener()
            except Exception as e:  # no transformers, or the model can't be downloaded
                print(f"CLAP mood AI not available ({e!r:.120}); colours and picks from measurements only", flush=True)
        self.pool = ThreadPoolExecutor(max_workers=1)   # one reading at a time, like the laptop
        self.songs: dict[str, np.ndarray] = {}
        self.lock = threading.Lock()

    def song(self, path: Path) -> np.ndarray:
        with self.lock:
            key = str(path)
            if key not in self.songs:
                self.songs[key] = load_mono(key)
            return self.songs[key]


class Session:
    """One open page: which song, where the browser's playback is, the AI's running state."""

    def __init__(self, engine: Engine, ws):
        self.engine, self.ws = engine, ws
        self.y: np.ndarray | None = None
        self.pos, self.pos_wall, self.playing = 0.0, time.monotonic(), False
        self.gen = 0        # bumps on every load or jump: drop answers about the old moment
        self.song_no = 0    # bumps on every load
        self.reset()

    def reset(self) -> None:
        self.keeper, self.feelings, self.n = GridKeeper(), [], 0

    def now(self) -> float:
        """Where the browser is in the song right now (seconds)."""
        return self.pos + (time.monotonic() - self.pos_wall if self.playing else 0.0)

    def reading(self, end: float) -> dict:
        """Everything the laptop would decide from the music heard up to `end` (song seconds)."""
        e = self.engine
        y = self.y
        audio = y[max(0, int((end - WINDOW_S) * SR)):int(end * SR)]
        t0 = time.perf_counter()
        beats, downs = e.tracker.read(audio, end_time=end)
        fit = fit_grid(beats, downs)
        grid = self.keeper.update(fit, now=end)
        beat_ms = (time.perf_counter() - t0) * 1000
        self.n += 1
        t1 = time.perf_counter()
        clap_ms = None
        if e.listener and self.n % FEEL_EVERY == 1:
            self.feelings.append(e.listener.read(audio, SR))
            clap_ms = (time.perf_counter() - t1) * 1000
        measured = read_mood(audio, SR)
        mood = combine(measured, smooth_feelings(self.feelings))
        out = {
            "type": "reading", "end": round(end, 3), "heard": [round(b, 3) for b in beats],
            "heardBars": [round(d, 3) for d in downs], "beatMs": round(beat_ms),
            "clapMs": round(clap_ms) if clap_ms is not None else None,
            "totalMs": round((time.perf_counter() - t0) * 1000),
            "mood": {"name": mood.mood, "palette": mood.palette, "showpieces": mood.showpieces, "reason": mood.reason,
                     "loudness": mood.loudness, "intensity": mood.intensity, "brightness": mood.brightness,
                     "energy": mood.energy, "feelings": mood.feelings, "feelingWord": mood.feeling_word},
            "analysis": to_analysis(mood),   # exactly what the live laptop would send the backend
        }
        if grid is not None:
            out["grid"] = {"bpm": round(grid.bpm, 3), "downbeat": round(grid.downbeat, 4), "bpb": grid.bpb,
                           "barKnown": grid.downbeat_known}
        return out

    async def run(self) -> None:
        loop = asyncio.get_running_loop()
        next_at = time.monotonic()
        while True:
            next_at += READ_EVERY_S
            await asyncio.sleep(max(0.0, next_at - time.monotonic()))
            if next_at < time.monotonic() - READ_EVERY_S:   # fell behind: skip, don't pile up
                next_at = time.monotonic()
            if self.y is None or not self.playing:
                continue
            end = min(self.now(), len(self.y) / SR)
            if end < MIN_AUDIO_S:
                continue
            gen = self.gen
            msg = await loop.run_in_executor(self.engine.pool, self.reading, end)
            if gen != self.gen:      # the song changed or jumped while it was thinking
                continue
            msg["sentAt"] = round(self.now(), 3)   # where the song was when the answer left
            await self.ws.send(json.dumps(msg))

    async def reference(self, gen: int) -> None:
        """The check: the same AI listening to the whole song at once (not available live)."""
        loop = asyncio.get_running_loop()
        y = self.y
        b, d = await loop.run_in_executor(self.engine.pool, self.engine.tracker.model, y.astype(np.float32), SR)
        if gen == self.song_no:
            await self.ws.send(json.dumps({"type": "reference", "beats": [round(float(x), 3) for x in b],
                                           "bars": [round(float(x), 3) for x in d]}))

    async def handle(self, msg: dict, songs_dir: Path) -> None:
        if msg.get("type") == "load":
            path = (songs_dir / msg["song"]).resolve()
            if path.parent != songs_dir.resolve() or not path.exists():
                return
            self.gen += 1
            self.song_no += 1
            self.playing = False
            loop = asyncio.get_running_loop()
            self.y = await loop.run_in_executor(None, self.engine.song, path)
            self.reset()
            await self.ws.send(json.dumps({"type": "loaded", "song": msg["song"], "duration": len(self.y) / SR,
                                           "clap": self.engine.listener is not None}))
            asyncio.create_task(self.reference(self.song_no))
        elif msg.get("type") == "pos":
            t, playing = float(msg["t"]), bool(msg["playing"])
            jumped = abs(t - self.now()) > 1.0
            self.pos, self.pos_wall, self.playing = t, time.monotonic(), playing
            if jumped:   # a jump: the laptop would be hearing a different moment, start fresh
                self.gen += 1
                self.reset()


def make_http(songs_dir: Path, ws_port: int):
    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):  # quiet
            pass

        def send_body(self, body: bytes, ctype: str):
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            url = urllib.parse.urlparse(self.path)
            if url.path in ("/", "/index.html"):
                page = (HERE / "live.html").read_text()
                return self.send_body(page.replace("__WS_PORT__", str(ws_port)).encode(), "text/html; charset=utf-8")
            if url.path == "/songs":
                names = sorted(p.name for p in songs_dir.iterdir() if p.suffix.lower() in SONG_TYPES)
                return self.send_body(json.dumps(names).encode(), "application/json")
            if url.path.startswith("/song/"):
                name = urllib.parse.unquote(url.path[len("/song/"):])
                p = (songs_dir / name).resolve()
                if p.parent == songs_dir.resolve() and p.exists():
                    return self.send_body(p.read_bytes(), mimetypes.guess_type(p.name)[0] or "audio/mpeg")
            self.send_error(404)

    return Handler


async def serve(engine: Engine, songs_dir: Path, http_port: int, ws_port: int, open_browser: bool, song: str | None = None) -> None:
    import websockets

    async def on_ws(ws):
        s = Session(engine, ws)
        runner = asyncio.create_task(s.run())
        try:
            async for raw in ws:
                await s.handle(json.loads(raw), songs_dir)
        finally:
            runner.cancel()

    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", http_port), make_http(songs_dir, ws_port))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    async with websockets.serve(on_ws, "127.0.0.1", ws_port, max_size=2 ** 20):
        url = f"http://localhost:{http_port}/" + (f"?song={urllib.parse.quote(song)}" if song else "")
        print(f"Live visualiser at {url}  (songs from {songs_dir})", flush=True)
        if open_browser:
            webbrowser.open(url)
        await asyncio.Future()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--songs", default=str(REPO / "visualiser"), help="folder of songs (default: <repo>/visualiser)")
    ap.add_argument("--port", type=int, default=8765, help="page port (the live feed uses the next one)")
    ap.add_argument("--model", default="small0", help="Beat This! checkpoint (small0 or final0)")
    ap.add_argument("--no-feeling", action="store_true", help="skip the CLAP mood AI")
    ap.add_argument("--song", help="pick this song (a file name in the songs folder) when the page opens")
    ap.add_argument("--no-browser", action="store_true", help="don't open the browser")
    a = ap.parse_args()
    songs = Path(a.songs).expanduser()
    if not songs.is_dir():
        sys.exit(f"no songs folder at {songs}")
    engine = Engine(a.model, feeling=not a.no_feeling)
    try:
        asyncio.run(serve(engine, songs, a.port, a.port + 1, not a.no_browser, a.song))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
