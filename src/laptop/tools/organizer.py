"""Live organizer view: the visualiser's screen, wired to the real show.

  python tools/organizer.py --server http://localhost:3000 --stage-key KEY --organizer-key KEY
  python tools/organizer.py --server https://<your-app>.up.railway.app      # keys from STAGE_KEY / ORGANIZER_KEY

Pick a song and press play. The song plays on this computer (into the venue's
speakers); once a second the same beat AI and mood code as tools/live.py listens
to what has played so far, and its reading goes to the backend as the beat
laptop's analysis, so every connected phone follows it. The page shows the real
room next to the AI: the phones that are actually connected, the beat the
backend is actually running, and the crowd's real votes.

tools/live.py stays the simulation (a made-up crowd and vote); this is the same
screen with real numbers.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
import live  # noqa: E402  (the visualiser: its AI engine, sessions and song server)
from foxlight_laptop.clock import ClockSync  # noqa: E402
from foxlight_laptop.mood import to_insight  # noqa: E402

POLL_EVERY_S = 0.5     # how often the page's vote counts refresh
PING_EVERY_S = 2.0     # keep the room clock fresh


class Show:
    """The link to the real backend: the stage socket (room state, clock, sending
    the analysis) plus the two vote calls. One per program, shared by every page."""

    def __init__(self, server: str, stage_key: str, organizer_key: str | None):
        self.http = server.rstrip("/")
        ws_base = self.http.replace("https://", "wss://").replace("http://", "ws://")
        self.ws_url = f"{ws_base}/ws?role=stage&key={urllib.parse.quote(stage_key)}"
        self.organizer_key = organizer_key
        self.clock = ClockSync()
        self.ws = None
        self.pages: set = set()
        self.problem = "connecting"
        self._id = 0
        self._sent: dict[int, float] = {}
        self.last_poll = None

    # ------------------------------------------------------------ time
    @property
    def ready(self) -> bool:
        return self.ws is not None and self.clock.ready

    def room_now(self) -> float | None:
        return self.clock.to_room_ms(time.monotonic()) if self.clock.ready else None

    # ------------------------------------------------------------ to the pages
    async def tell_pages(self, msg: dict) -> None:
        msg["roomNow"] = self.room_now()
        raw = json.dumps(msg)
        for ws in list(self.pages):
            try:
                await ws.send(raw)
            except Exception:
                self.pages.discard(ws)

    async def status(self) -> None:
        await self.tell_pages({"type": "show", "connected": self.ready, "problem": self.problem, "server": self.http,
                               "rtt": round(self.clock.rtt_ms, 1) if self.clock.ready else None,
                               "canVote": bool(self.organizer_key)})

    # ------------------------------------------------------------ the stage socket
    async def run(self) -> None:
        import websockets
        while True:
            try:
                async with websockets.connect(self.ws_url, max_size=2 ** 20) as ws:
                    self.ws, self.problem = ws, None
                    pinger = asyncio.create_task(self._pings())
                    try:
                        await ws.send(json.dumps({"t": "room.state"}))
                        async for raw in ws:
                            await self._on_message(json.loads(raw))
                    finally:
                        pinger.cancel()
            except Exception as e:  # refused, wrong key, dropped: try again
                text = str(e)
                self.problem = "wrong stage key" if "401" in text or "403" in text else f"can't reach the show ({text[:80]})"
            self.ws = None
            await self.status()
            await asyncio.sleep(2)

    async def _pings(self) -> None:
        n = 0
        while True:
            self._id += 1
            self._sent[self._id] = time.monotonic() * 1000
            await self.ws.send(json.dumps({"t": "ping", "id": self._id, "t0": self._sent[self._id]}))
            n += 1
            await asyncio.sleep(0.05 if n < 8 else PING_EVERY_S)

    async def _on_message(self, msg: dict) -> None:
        if msg.get("t") == "pong":
            t0 = self._sent.pop(msg.get("id"), None)
            if t0 is not None:
                first = not self.clock.ready
                self.clock.add(t0, msg["t1"], msg["t2"], time.monotonic() * 1000)
                if first or len(self.clock.samples) % 8 == 0:
                    await self.status()
            return
        if msg.get("t") == "heartbeat":
            return
        await self.tell_pages({"type": "room", "msg": msg})

    async def send(self, msg: dict) -> bool:
        if self.ws is None:
            return False
        try:
            await self.ws.send(json.dumps(msg))
            return True
        except Exception:
            return False

    # ------------------------------------------------------------ REST (votes)
    def _post(self, path: str, body: dict, headers: dict | None = None) -> tuple[int, dict | None]:
        req = urllib.request.Request(self.http + path, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json", **(headers or {})})
        try:
            with urllib.request.urlopen(req, timeout=4) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.loads(e.read() or b"null")
            except Exception:
                return e.code, None

    async def poll_loop(self) -> None:
        """The vote as the backend sees it: options, real counts, time left (None when no vote is open)."""
        loop = asyncio.get_running_loop()
        while True:
            await asyncio.sleep(POLL_EVERY_S)
            if not self.pages:
                continue
            try:
                code, body = await loop.run_in_executor(None, self._post, "/api/poll/reinitialize", {})
            except Exception:
                continue
            poll = body if code == 200 else None
            if poll != self.last_poll:
                self.last_poll = poll
                await self.tell_pages({"type": "poll", "poll": poll})

    async def start_vote(self) -> dict:
        if not self.organizer_key:
            return {"ok": False, "error": "No organizer key: start this program with --organizer-key (or ORGANIZER_KEY)."}
        loop = asyncio.get_running_loop()
        code, body = await loop.run_in_executor(None, self._post, "/api/organizer/votes", {},
                                                {"X-Organizer-Key": self.organizer_key})
        if code == 202:
            return {"ok": True}
        return {"ok": False, "error": (body or {}).get("error") or f"The show refused ({code})."}


class OrganizerSession(live.Session):
    """A visualiser session whose readings also go to the real show."""

    def __init__(self, engine, ws, show: Show):
        super().__init__(engine, ws)
        self.show = show
        self.song_name = None

    def room_ms_of(self, song_s: float) -> float:
        """Room time (ms) of a moment in the song, from where the browser's playback is."""
        return self.show.clock.to_room_ms(self.pos_wall + (song_s - self.pos))

    async def run(self) -> None:
        loop = asyncio.get_running_loop()
        next_at = time.monotonic()
        while True:
            next_at += live.READ_EVERY_S
            await asyncio.sleep(max(0.0, next_at - time.monotonic()))
            if next_at < time.monotonic() - live.READ_EVERY_S:
                next_at = time.monotonic()
            if self.y is None or not self.playing:
                continue
            end = min(self.now(), len(self.y) / live.SR)
            if end < live.MIN_AUDIO_S:
                continue
            gen = self.gen
            msg = await loop.run_in_executor(self.engine.pool, self.reading, end)
            if gen != self.gen:
                continue
            msg["sentAt"] = round(self.now(), 3)
            msg["toShow"] = await self.send_to_show(msg)
            await self.ws.send(json.dumps(msg))

    async def send_to_show(self, msg: dict) -> dict:
        """What the beat laptop sends the backend for this reading, and whether it went."""
        if not self.show.ready:
            return {"sent": False, "why": "not connected to the show"}
        analysis = dict(msg["analysis"])
        if msg.get("grid"):
            analysis["bpm"] = round(msg["grid"]["bpm"], 2)
            analysis["downbeatAt"] = round(self.room_ms_of(msg["grid"]["downbeat"]), 1)
        m = msg["mood"]
        mood = type("M", (), {})()   # to_insight reads a Mood's fields; rebuild them from the page's copy
        for k, v in {"mood": m["name"], "reason": m["reason"], "feeling_word": m["feelingWord"], "loudness": m["loudness"],
                     "intensity": m["intensity"], "brightness": m["brightness"], "energy": m["energy"],
                     "feelings": m["feelings"], "showpieces": m["showpieces"]}.items():
            setattr(mood, k, v)
        analysis["insight"] = to_insight(
            mood, heard=msg["heard"], heard_bars=msg["heardBars"], bar_known=(msg.get("grid") or {}).get("barKnown"),
            think_ms=msg["totalMs"], source=self.song_name or "a song", to_room_ms=self.room_ms_of)
        ok = await self.show.send({"t": "analysis", **analysis})
        return {"sent": ok, "bpm": analysis.get("bpm"), "downbeatAt": analysis.get("downbeatAt")}

    async def handle(self, msg: dict, songs_dir: Path) -> None:
        kind = msg.get("type")
        if kind == "load":
            self.song_name = str(msg.get("song", ""))
        if kind == "startVote":
            await self.ws.send(json.dumps({"type": "voteStart", **await self.show.start_vote()}))
        elif kind == "follow":
            await self.show.send({"t": "tempo.follow"})
        elif kind == "calm":
            await self.show.send({"t": "calm.set", "on": bool(msg.get("on"))})
        elif kind == "roomState":
            await self.show.send({"t": "room.state"})
        else:
            await super().handle(msg, songs_dir)


def make_http(songs_dir: Path, ws_port: int):
    base = live.make_http(songs_dir, ws_port)

    class Handler(base):
        def do_GET(self):
            url = urllib.parse.urlparse(self.path)
            if url.path in ("/", "/index.html"):
                page = (HERE / "organizer.html").read_text()
                return self.send_body(page.replace("__WS_PORT__", str(ws_port)).encode(), "text/html; charset=utf-8")
            return super().do_GET()

    return Handler


async def serve(engine, show: Show, songs_dir: Path, http_port: int, ws_port: int, open_browser: bool, song: str | None) -> None:
    import http.server
    import websockets

    async def on_ws(ws):
        s = OrganizerSession(engine, ws, show)
        show.pages.add(ws)
        runner = asyncio.create_task(s.run())
        await show.status()
        await show.send({"t": "room.state"})
        await ws.send(json.dumps({"type": "poll", "poll": show.last_poll, "roomNow": show.room_now()}))
        try:
            async for raw in ws:
                await s.handle(json.loads(raw), songs_dir)
        finally:
            show.pages.discard(ws)
            runner.cancel()

    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", http_port), make_http(songs_dir, ws_port))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    asyncio.create_task(show.run())
    asyncio.create_task(show.poll_loop())
    async with websockets.serve(on_ws, "127.0.0.1", ws_port, max_size=2 ** 20):
        url = f"http://localhost:{http_port}/" + (f"?song={urllib.parse.quote(song)}" if song else "")
        print(f"Live organizer view at {url}  (songs from {songs_dir}, show at {show.http})", flush=True)
        if open_browser:
            webbrowser.open(url)
        await asyncio.Future()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--server", default=os.environ.get("FOXLIGHT_SERVER", "http://localhost:3000"), help="the backend (default http://localhost:3000)")
    ap.add_argument("--stage-key", default=os.environ.get("STAGE_KEY", "local-demo-key"), help="the backend's STAGE_KEY")
    ap.add_argument("--organizer-key", default=os.environ.get("ORGANIZER_KEY"), help="the backend's ORGANIZER_KEY (to start votes)")
    ap.add_argument("--songs", default=str(live.REPO / "visualiser"), help="folder of songs (default: <repo>/visualiser)")
    ap.add_argument("--port", type=int, default=8775, help="page port (the page's live feed uses the next one)")
    ap.add_argument("--model", default="small0", help="Beat This! checkpoint (small0 or final0)")
    ap.add_argument("--no-feeling", action="store_true", help="skip the CLAP mood AI")
    ap.add_argument("--song", help="pick this song (a file name in the songs folder) when the page opens")
    ap.add_argument("--no-browser", action="store_true", help="don't open the browser")
    a = ap.parse_args()
    songs = Path(a.songs).expanduser()
    if not songs.is_dir():
        sys.exit(f"no songs folder at {songs}")
    show = Show(a.server, a.stage_key, a.organizer_key)
    engine = live.Engine(a.model, feeling=not a.no_feeling)
    try:
        asyncio.run(serve(engine, show, songs, a.port, a.port + 1, not a.no_browser, a.song))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
