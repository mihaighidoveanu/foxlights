"""FoxLights Ear: the service behind the sound-desk app.

  python -m foxlight_laptop.ear               # the window's page at http://127.0.0.1:8790 (opens a browser)
  python -m foxlight_laptop.ear --no-browser  # as the app runs it: the app window shows the page
  python -m foxlight_laptop.ear --prefetch    # download the AI models once

It listens to the sound desk (or a test song for demos), finds the beat and the
mood with the AI, and sends them to the show about once a second, as
`python -m foxlight_laptop` does. It repairs itself: a sound-desk cable pulled
and plugged back in is picked up again, a lost internet link is retried every
2 s, and a failed AI download is retried every 30 s. The window shows three
lights, only for what a person can act on: the sound desk, the show connection,
and whether this laptop is fast enough. It connects to the live FoxLights show
by itself; settings (the organizer key, the input) are asked once and kept in ~/.foxlight-ear.json; if it was listening
when it was closed, it starts listening again by itself next time.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import http.server
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

import numpy as np

from .grid import GridKeeper, fit_grid
from .mood import combine, read_mood, smooth_feelings, to_analysis, to_insight
from .sources import Ring
from .tracker import SR

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
SETTINGS = Path(os.environ.get("FOXLIGHT_EAR_SETTINGS") or Path.home() / ".foxlight-ear.json")
SONG_TYPES = {".mp3", ".ogg", ".wav", ".flac", ".m4a", ".aac"}
READ_EVERY_S = 1.0
LIGHT_EVERY_S = 2.0    # light mode, for laptops that need most of a second for one reading
FEEL_EVERY = 8         # the mood AI every 8 s: the mood moves slowly, and this halves the load on modest laptops
MIN_AUDIO_S = 4.0
SILENT = 0.002         # below this level the input counts as silent
# the live show: the Ear connects here unless told otherwise (FOXLIGHT_SHOW, or "Another show" in Settings)
PRODUCTION = (os.environ.get("FOXLIGHT_SHOW") or "https://foxlights.up.railway.app").rstrip("/")
DEFAULTS = {"server": PRODUCTION, "key": "", "source": "input", "deviceName": None, "song": None, "playSong": True, "autoStart": False,
            "stages": ["main"],  # which of the show's stages this music lights (may be none: only demo stages)
            "demo": {}}    # stage id -> test song it plays on its own (demo stages, silently, next to the main listening)
RECONNECT_S = 2.0      # how often a lost sound input or show link is tried again
WARM_UP_S = 20.0       # the AI's first readings after Start are slow; don't blame the laptop for them
ASK_AFTER_S = 60.0     # a missing sound input is only put to the crew after this long


def load_settings() -> dict:
    try:
        s = {**DEFAULTS, **json.loads(SETTINGS.read_text())}
    except Exception:
        s = dict(DEFAULTS)
    s["server"] = PRODUCTION  # no address to type: always the live show (an old saved one is ignored)
    return s


def save_settings(s: dict) -> None:
    SETTINGS.write_text(json.dumps({k: s.get(k) for k in DEFAULTS}, indent=2))


def refresh_audio() -> None:
    """Make PortAudio look again for inputs (one plugged in or out since it started)."""
    import sounddevice as sd
    try:
        sd._terminate()
    finally:
        sd._initialize()


def input_devices() -> list[dict]:
    try:
        import sounddevice as sd
        default = sd.default.device[0] if isinstance(sd.default.device, (list, tuple)) else sd.default.device
        return [{"id": i, "name": d["name"], "default": i == default}
                for i, d in enumerate(sd.query_devices()) if d.get("max_input_channels", 0) > 0]
    except Exception:
        return []


def song_folder() -> Path:
    """Test songs: bundled with the app, or the repo's visualiser folder when run from source."""
    bundled = getattr(sys, "_MEIPASS", None)
    return Path(bundled) / "songs" if bundled else REPO / "visualiser"


def songs() -> list[str]:
    d = song_folder()
    return sorted(p.name for p in d.iterdir() if p.suffix.lower() in SONG_TYPES) if d.is_dir() else []


class Source:
    """The sound: the sound-desk input (reopened by itself when its cable comes back),
    or a test song played at real speed (aloud if asked)."""

    def __init__(self, ring: Ring, settings: dict):
        self.ring, self.settings, self.stream = ring, settings, None
        self.stopped = threading.Event()
        self.done = threading.Event()
        self.label = ""
        self.last_audio = 0.0          # time.monotonic() of the last sound block
        self.missing_since: float | None = None
        self.lock = threading.Lock()

    @property
    def is_song(self) -> bool:
        return self.settings.get("source") == "song"

    def start(self) -> None:
        import sounddevice as sd
        if self.is_song:
            from .sources import load_mono
            path = (song_folder() / str(self.settings.get("song"))).resolve()
            if path.parent != song_folder().resolve() or not path.exists():
                raise ValueError("Pick a test song first.")
            self.audio, self.label = load_mono(str(path)), path.name
            if self.settings.get("playSong"):
                sd.play(self.audio, SR, loop=True)
            threading.Thread(target=self._play, daemon=True).start()
        else:
            self.label = self.settings.get("deviceName") or "the laptop's default input"
            self.open_input(refresh=False)

    def _play(self) -> None:
        """Feed the test song in real time, over and over, so a demo keeps going (and the lights stay green)."""
        block, t0, n = SR // 20, time.monotonic(), len(self.audio)
        played = 0
        while not self.stopped.is_set():
            i = played % n
            chunk = self.audio[i:i + block]
            target = t0 + (played + len(chunk)) / SR
            time.sleep(max(0.0, target - time.monotonic()))
            self.ring.push(chunk, target)
            self.last_audio = target
            played += len(chunk)

    # ------------------------------------------------------------ the sound-desk input
    def open_input(self, refresh: bool = True) -> bool:
        """Open the chosen input (by name, since numbers change when cables move). False if it isn't there."""
        import sounddevice as sd
        with self.lock:
            self.close_input()
            if refresh:
                refresh_audio()
            name = self.settings.get("deviceName")
            devs = input_devices()
            dev = None
            if name:
                match = [d for d in devs if d["name"] == name]
                if not match:
                    self.missing_since = self.missing_since or time.monotonic()
                    return False
                dev = match[0]["id"]
            elif not devs:
                self.missing_since = self.missing_since or time.monotonic()
                return False

            def callback(indata, frames, t, status):
                now = time.monotonic()
                self.ring.push(indata.mean(axis=1).astype(np.float32), now)
                self.last_audio = now

            try:
                self.stream = sd.InputStream(samplerate=SR, channels=1, device=dev, blocksize=SR // 20, callback=callback)
                self.stream.start()
            except Exception:
                self.stream = None
                self.missing_since = self.missing_since or time.monotonic()
                return False
            self.last_audio = time.monotonic()
            self.missing_since = None
            return True

    def close_input(self) -> None:
        if self.stream is not None:
            try:
                self.stream.abort()
                self.stream.close()
            except Exception:
                pass
            self.stream = None

    def input_ok(self) -> bool:
        """Is sound still arriving from the input? (A pulled cable stops the blocks or kills the stream.)"""
        if self.is_song:
            return True
        s = self.stream
        return s is not None and s.active and time.monotonic() - self.last_audio < 1.5

    def stop(self) -> None:
        self.stopped.set()
        try:
            import sounddevice as sd
            if self.is_song:
                sd.stop()
            else:
                with self.lock:
                    self.close_input()
        except Exception:
            pass


class Ear:
    """The listening loop, started and stopped from the app window, that repairs itself:
    it reopens the sound-desk input when its cable comes back, reconnects to the show
    when the internet returns, and retries the AI download until it succeeds."""

    def __init__(self, feeling: bool = True, shared: "Ear | None" = None):
        self.feeling = feeling
        self.shared = shared            # a demo stage's ear borrows the main ear's AI
        self.extras: list = []          # the demo stages' ears, each playing its own test song
        self.demo_stage: str | None = None
        self.think_lock = shared.think_lock if shared else threading.Lock()  # one reading at a time on this laptop
        self.tracker = self.listener = None
        self.models = "not loaded"      # not loaded | loading | ready | error: ...
        self.models_lock = threading.Lock()
        self.running = False
        self.task: asyncio.Task | None = None
        self.loop: asyncio.AbstractEventLoop | None = None
        self.error = ""
        self.ring: Ring | None = None
        self.source: Source | None = None
        self.links: dict = {}           # stage id -> its StageLink
        self.stage_names: dict = {}     # stage id -> its name, as the show calls it
        self.reset_state()

    def reset_state(self) -> None:
        self.state = {"show": "off", "showProblem": "", "keyRefused": False, "showLostAt": None, "sentAt": None,
                      "grid": None, "mood": None, "thinkMs": None, "behind": 0, "every": READ_EVERY_S, "label": "", "startedAt": None,
                      "songDone": False, "quietSince": None}

    # ------------------------------------------------------------ the AI models
    def load_models(self) -> None:
        with self.models_lock:
            if self.models == "ready":
                return
            self.models = "loading"
            try:
                from .tracker import BeatTracker
                self.tracker = BeatTracker("small0")
                if self.feeling:
                    try:
                        from .feeling import FeelingListener
                        self.listener = FeelingListener()
                    except Exception as e:  # the mood AI is optional; the beat is what matters
                        print(f"CLAP mood AI not available ({e!r:.120}); mood from measurements only", flush=True)
                self.models = "ready"
            except Exception as e:
                self.models = f"error: {e}"

    async def keep_models(self) -> None:
        """Load the AI at launch, and keep retrying (the first download needs the internet)."""
        loop = asyncio.get_running_loop()
        while self.models != "ready":
            await loop.run_in_executor(None, self.load_models)
            if self.models != "ready":
                print(f"AI not ready ({self.models}); trying again in 30 s", flush=True)
                await asyncio.sleep(30)

    def _locked(self, fn, *args):
        with self.think_lock:
            return fn(*args)

    # ------------------------------------------------------------ start / stop
    async def start(self, settings: dict) -> None:
        if self.running:
            return
        await self._start_extras(settings)
        # without a show address it still listens, so the crew can check the sound and the AI first;
        # the Show connection light then asks for the address and key
        if settings.get("source") == "song" and not settings.get("song"):
            first = songs()
            if not first:
                raise ValueError("No test songs found.")
            settings["song"] = first[0]           # the list may not have loaded yet in the window: take the first
        self.error = ""
        self.reset_state()
        self.running = True
        self.task = asyncio.create_task(self._run(dict(settings)))

    async def _start_extras(self, settings: dict) -> None:
        """Demo stages: each plays its own test song into its own stage, silently, beside the main listening."""
        if self.shared:
            return
        main_stages = set(stages_of(settings))
        for stage, song in (settings.get("demo") or {}).items():
            if not song or stage in main_stages or song not in songs():
                continue
            extra = Ear(self.feeling, shared=self)
            extra.demo_stage = stage
            await extra.start({**settings, "source": "song", "song": song, "playSong": False, "stages": [stage], "demo": {}})
            self.extras.append(extra)

    async def stop(self) -> None:
        for extra in self.extras:
            await extra.stop()
        self.extras = []
        self.running = False
        if self.task:
            self.task.cancel()
            try:
                await self.task
            except BaseException:
                pass
        self.task = None

    async def _run(self, settings: dict) -> None:
        loop = asyncio.get_running_loop()
        tasks = []
        try:
            while (self.shared or self).models != "ready":   # wait for the AI (keep_models keeps trying)
                await asyncio.sleep(0.5)
            if self.shared:
                self.tracker, self.listener, self.models = self.shared.tracker, self.shared.listener, "ready"
            self.ring = Ring()
            self.source = Source(self.ring, settings)
            await loop.run_in_executor(None, self.source.start)
            self.state.update(label=self.source.label, startedAt=time.monotonic())
            tasks = [asyncio.create_task(self._keep_linked(settings)), asyncio.create_task(self._keep_input())]
            await self._listen()
        except asyncio.CancelledError:
            pass
        except Exception as e:
            self.error = str(e) or e.__class__.__name__
        finally:
            for t in tasks:
                t.cancel()
            if self.source:
                self.source.stop()
            for link in self.links.values():
                if link.ws:
                    try:
                        await link.ws.close()
                    except Exception:
                        pass
            self.links = {}
            self.running = False
            self.state["show"] = "off"

    async def _keep_input(self) -> None:
        """Watch the sound-desk input; if its cable is pulled, keep trying to reopen it."""
        loop = asyncio.get_running_loop()
        while True:
            await asyncio.sleep(RECONNECT_S)
            src = self.source
            if src is None or src.is_song or src.input_ok():
                continue
            if src.missing_since is None:
                src.missing_since = time.monotonic()
                print("Sound input lost; trying to reopen it...", flush=True)
            if await loop.run_in_executor(None, src.open_input):
                print("Sound input back.", flush=True)

    async def _keep_linked(self, settings: dict) -> None:
        """Stay connected to each stage it lights; reconnect every 2 s if a link drops."""
        from .link import StageLink
        if not settings.get("server") or not settings.get("key"):
            self.state.update(show="unset")
            return
        wanted = stages_of(settings)
        found = await asyncio.get_running_loop().run_in_executor(None, show_stages, settings["server"])
        if found:
            self.stage_names = {x["id"]: x["name"] for x in found}
        while True:
            problem = None
            for stage in wanted:
                link = self.links.get(stage)
                if link is not None and link.ws is not None and link.ws.close_code is None:
                    continue
                if self.state["show"] == "connected":
                    print(f"Lost the show ({stage}); reconnecting...", flush=True)
                if self.state["showLostAt"] is None:
                    self.state["showLostAt"] = time.monotonic()
                if self.state["show"] != "problem":
                    self.state["show"] = "connecting"
                try:
                    link = StageLink(settings["server"], settings["key"], stage)
                    await asyncio.wait_for(link.connect(), timeout=8)
                    self.links[stage] = link
                    print(f"Connected to the show ({stage}).", flush=True)
                except Exception as e:
                    self.links.pop(stage, None)
                    text = str(e)
                    problem = ("refused" if "401" in text or "403" in text else
                               "no such stage" if "404" in text else (text[:80] or e.__class__.__name__))
            if problem:
                self.state.update(show="problem", keyRefused=problem == "refused", showProblem=problem)
            elif all(s in self.links for s in wanted):
                self.state.update(show="connected", showProblem="", keyRefused=False, showLostAt=None)
            await asyncio.sleep(RECONNECT_S)

    async def _listen(self) -> None:
        loop = asyncio.get_running_loop()
        keeper, feelings, n = GridKeeper(), [], 0
        next_at = time.monotonic()
        while True:
            # light mode: a laptop that needs most of each second to think reads every 2 s instead of
            # falling behind (phones keep the beat between readings; only tempo changes show up a second later)
            think, every = self.state["thinkMs"], self.state["every"]
            if think is not None and not self.warming():
                if every == READ_EVERY_S and think > 0.75 * READ_EVERY_S * 1000:
                    every = LIGHT_EVERY_S
                    print(f"This laptop needs {think} ms per reading: switching to light mode.", flush=True)
                elif every == LIGHT_EVERY_S and think < 0.45 * READ_EVERY_S * 1000:
                    every = READ_EVERY_S
                    print("This laptop has room again: back to a reading every second.", flush=True)
                self.state["every"] = every
            next_at += every
            wait = next_at - time.monotonic()
            if wait < 0:                    # fell behind: the laptop is too slow even for this pace
                self.state["behind"] = min(10, self.state["behind"] + 1)
                next_at = time.monotonic()
            else:
                self.state["behind"] = max(0, self.state["behind"] - 1)
                await asyncio.sleep(wait)
            if self.source.done.is_set():
                self.state["songDone"] = True
                return
            audio, end = self.ring.snapshot()
            level = float(np.sqrt(np.mean(audio[-SR // 2:] ** 2))) if len(audio) else 0.0
            if level < SILENT:
                self.state["quietSince"] = self.state["quietSince"] or time.monotonic()
            else:
                self.state["quietSince"] = None
            if len(audio) < MIN_AUDIO_S * SR or not self.source.input_ok():
                continue
            n += 1
            t = time.monotonic()
            heard, bars = await loop.run_in_executor(None, self._locked, self.tracker.read, audio, end)
            grid = keeper.update(fit_grid(heard, bars), now=end)
            if self.listener and n % FEEL_EVERY == 1:
                feelings.append(await loop.run_in_executor(None, self._locked, self.listener.read, audio, SR))
            mood = combine(read_mood(audio, SR), smooth_feelings(feelings))
            think = (time.monotonic() - t) * 1000
            prev = self.state["thinkMs"]
            # a slow average: the mood AI runs every few readings and its spikes alone don't mean the laptop is slow
            self.state.update(thinkMs=round(think if prev is None else 0.9 * prev + 0.1 * think),
                              mood={"name": mood.mood, "palette": mood.palette, "picks": mood.showpieces},
                              grid={"bpm": round(grid.bpm, 2), "downbeat": grid.downbeat, "barKnown": grid.downbeat_known} if grid else None)
            # the same reading goes to every stage it lights (each link keeps its own clock to the show)
            for link in list(self.links.values()):
                if link.ws is None or link.ws.close_code is not None:
                    continue
                try:
                    await link.ping()
                    analysis = to_analysis(mood)
                    if grid is not None:
                        analysis.update(bpm=round(grid.bpm, 2), downbeatAt=round(link.clock.to_room_ms(grid.downbeat), 1))
                    analysis["insight"] = to_insight(mood, heard=heard, heard_bars=bars, bar_known=grid.downbeat_known if grid else None,
                                                     think_ms=think, source=self.state["label"], to_room_ms=link.clock.to_room_ms)
                    await link.send_analysis(analysis)
                    self.state["sentAt"] = time.monotonic()
                except Exception:
                    try:
                        await link.ws.close()
                    except Exception:
                        pass

    # ------------------------------------------------------------ the three lights
    def warming(self) -> bool:
        st = self.state["startedAt"]
        return st is not None and time.monotonic() - st < WARM_UP_S

    def health(self) -> dict:
        """Only what the crew can act on: the sound desk, the show connection, the laptop's speed.
        Each is {color: green|yellow|red|off, text, ask?} where ask means "needs a person"."""
        now, st, src = time.monotonic(), self.state, self.source
        if not self.running:
            off = {"color": "off", "text": "Not listening. Press Start."}
            if self.models.startswith("error"):
                proc = {"color": "red", "text": "The AI could not be set up. Check the internet; trying again by itself.", "ask": True}
            elif self.models != "ready":
                proc = {"color": "yellow", "text": "Getting the AI ready (the first time downloads it, a few minutes)."}
            else:
                proc = {"color": "off", "text": "Ready."}
            return {"sound": off, "show": off, "processing": proc}

        # sound desk
        if src is None:
            sound = {"color": "yellow", "text": "Starting..."}
        elif src.is_song:
            sound = {"color": "green", "text": f"Playing the test song {src.label}."}
        elif src.missing_since is not None:
            gone = now - src.missing_since
            others = [d["name"] for d in input_devices() if d["name"] != src.settings.get("deviceName")]
            if gone > ASK_AFTER_S and others:
                sound = {"color": "red", "ask": True, "text": f"{src.label} has been missing for {int(gone // 60)} min. Plug it back in, or pick another input in Settings."}
            else:
                sound = {"color": "red", "text": f"{src.label} is unplugged. Check the cable; it reconnects by itself."}
        elif st["quietSince"] and now - st["quietSince"] > 8:
            sound = {"color": "yellow", "text": f"Connected to {src.label}, but no sound. Is the sound desk sending music?"}
        else:
            sound = {"color": "green", "text": f"Sound coming in from {src.label}."}

        # show connection (a demo stage that can't connect counts too: it's usually the same key or internet problem)
        stuck = next((e for e in self.extras if e.state["show"] != "connected"), None)
        if stuck is not None and (st["show"] == "connected" or not stages_of(src.settings if src else {})):
            st = {**st, **{k: stuck.state[k] for k in ("show", "showProblem", "keyRefused", "showLostAt")}}
        if st["show"] == "connected":
            names = self.stage_names or {}
            where = ", ".join(names.get(s, s) for s in stages_of(src.settings if src else {}))
            show = {"color": "green", "text": f"Connected to the show: lighting {where}." if where else
                    "Connected to the show. This music lights no stage; only the demo stages play."}
        elif st["show"] == "unset":
            show = {"color": "red", "ask": True, "text": "Not connected yet. Type the organizer key in Settings, then press Save and listen."}
        elif st["showProblem"] == "no such stage":
            show = {"color": "red", "ask": True, "text": "The show has no such stage. Pick the stages again in Settings."}
        elif st["keyRefused"]:
            show = {"color": "red", "ask": True, "text": "The show refused the key. Ask the organizer for the organizer key and type it in Settings."}
        else:
            lost = now - (st["showLostAt"] or now)
            show = ({"color": "yellow", "text": "Connecting to the show..."} if lost < 15 else
                    {"color": "red", "text": f"Can't reach the show for {int(lost)} s. Check the internet; it reconnects by itself."})

        # digital processing
        think, behind = st["thinkMs"], st["behind"]
        warming, budget = self.warming(), st["every"] * 1000
        light = st["every"] > READ_EVERY_S
        if think is None:
            proc = {"color": "green", "text": "Listening..."}
        elif warming:                   # the first readings are slow while the AI wakes up: not the laptop's fault
            proc = {"color": "green", "text": "Warming up..."}
        elif behind >= 3 or think > 1.1 * budget:
            proc = {"color": "red", "ask": True, "text": "This laptop is too slow: the lights may drift off the beat. Close other apps, or use a faster laptop."}
        elif think > 0.85 * budget or behind >= 2:  # little to spare: one busy moment from falling behind
            proc = {"color": "yellow", "ask": True, "text": "This laptop is struggling. Close other apps, or use a faster laptop."}
        elif light:
            proc = {"color": "green", "text": "Keeping up in light mode: this laptop is a bit slow, so the AI reads every 2 s. A faster laptop follows tempo changes sooner."}
        else:
            proc = {"color": "green", "text": "Keeping up."}
        return {"sound": sound, "show": show, "processing": proc}

    # ------------------------------------------------------------ for the window
    def view(self) -> dict:
        now = time.monotonic()
        level = 0.0
        if self.running and self.ring is not None:
            audio, end = self.ring.snapshot()
            recent = audio[-SR // 4:]
            if len(recent) and now - end < 1.0:
                level = float(np.sqrt(np.mean(recent ** 2)))
        st = self.state
        return {"now": now, "running": self.running, "models": self.models, "error": self.error, "level": round(level, 4),
                "health": self.health(), "grid": st["grid"], "mood": st["mood"], "songDone": st["songDone"],
                "thinkMs": st["thinkMs"], "behind": st["behind"],
                "demo": [{"stage": self.stage_names.get(e.demo_stage, e.demo_stage), "song": e.state["label"],
                          "show": e.state["show"], "mood": e.state["mood"], "grid": e.state["grid"]} for e in self.extras]}


def stages_of(settings: dict) -> list[str]:
    """The stages this music lights, as picked in Settings (none: only the demo stages play)."""
    stages = settings.get("stages")
    return list(dict.fromkeys(stages)) if isinstance(stages, list) else ["main"]


def show_stages(server: str) -> list[dict]:
    """The show's stages ({id, name}), asked from the show itself; empty if it can't be reached."""
    try:
        with urllib.request.urlopen(f"{server.rstrip('/')}/api/stages", timeout=3) as r:
            return [{"id": str(x["id"]), "name": str(x.get("name") or x["id"])} for x in json.loads(r.read()).get("stages", [])][:20]
    except Exception:
        return []


def apply(s: dict, body: dict) -> dict:
    """Settings from the window onto the saved ones (an empty key keeps the saved key)."""
    for k in ("source", "deviceName", "song", "playSong"):
        if k in body:
            s[k] = body[k]
    if isinstance(body.get("demo"), dict):
        s["demo"] = {str(k): str(v) for k, v in body["demo"].items() if isinstance(v, str) and v}
    if isinstance(body.get("stages"), list):
        s["stages"] = [str(x) for x in body["stages"] if isinstance(x, str) and x][:10]
    if body.get("key"):
        s["key"] = str(body["key"]).strip()
    s["server"] = PRODUCTION  # always the live show (FOXLIGHT_SHOW changes it, for testing only)
    return s


def make_http(ear: Ear, page: Path):
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, code: int, body, ctype="application/json"):
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def call(self, coro):
            return asyncio.run_coroutine_threadsafe(coro, ear.loop).result(timeout=15)

        def do_GET(self):
            path = urllib.parse.urlparse(self.path).path
            if path in ("/", "/index.html"):
                return self.reply(200, page.read_bytes(), "text/html; charset=utf-8")
            if path == "/api/state":
                return self.reply(200, ear.view())
            if path == "/api/setup":
                s = load_settings()
                return self.reply(200, {"settings": {**s, "key": "", "hasKey": bool(s.get("key"))},
                                        "devices": input_devices(), "songs": songs(), "production": PRODUCTION})
            if path == "/api/stages":
                found = show_stages(load_settings().get("server") or PRODUCTION)
                if found:
                    ear.stage_names = {x["id"]: x["name"] for x in found}
                return self.reply(200, {"stages": found})
            self.reply(404, {"error": "not found"})

        def do_POST(self):
            # only this computer's own window may drive it (no web page in a browser)
            origin = self.headers.get("Origin")
            if origin and urllib.parse.urlparse(origin).hostname not in ("localhost", "127.0.0.1"):
                return self.reply(403, {"error": "forbidden"})
            path = urllib.parse.urlparse(self.path).path
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            except Exception:
                return self.reply(400, {"error": "bad request"})
            try:
                if path == "/api/start":
                    s = apply(load_settings(), body)
                    self.call(ear.start(s))
                    s["autoStart"] = True          # after a restart of the laptop, start again by itself
                    save_settings(s)
                    return self.reply(200, {"ok": True})
                if path == "/api/settings":       # saved without starting
                    save_settings(apply(load_settings(), body))
                    return self.reply(200, {"ok": True})
                if path == "/api/stop":
                    self.call(ear.stop())
                    s = load_settings()
                    s["autoStart"] = False
                    save_settings(s)
                    return self.reply(200, {"ok": True})
            except Exception as e:
                return self.reply(400, {"error": str(e)})
            self.reply(404, {"error": "not found"})

    return Handler


async def serve(ear: Ear, port: int, open_browser: bool) -> None:
    ear.loop = asyncio.get_running_loop()
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), make_http(ear, HERE / "ear.html"))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{port}/"
    print(f"FOXLIGHT_EAR_READY {url}", flush=True)   # the app window waits for this line
    if open_browser:
        webbrowser.open(url)
    asyncio.create_task(ear.keep_models())
    s = load_settings()
    if s.get("autoStart") and s.get("server") and s.get("key"):
        print("Starting by itself, as it was running last time.", flush=True)
        try:
            await ear.start(s)
        except Exception as e:
            print(f"Could not start by itself: {e}", flush=True)
    await asyncio.Future()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8790)
    ap.add_argument("--no-browser", action="store_true", help="don't open a browser (the app window shows the page)")
    ap.add_argument("--no-feeling", action="store_true", help="skip the CLAP mood AI")
    ap.add_argument("--prefetch", action="store_true", help="download the AI models, then exit")
    ap.add_argument("--exit-with-parent", action="store_true",
                    help="quit when stdin closes, so a crashed app window never leaves a second ear running")
    a = ap.parse_args()
    if a.exit_with_parent:
        def _watch_parent() -> None:
            try:
                while sys.stdin.buffer.read(1024):
                    pass
            finally:
                os._exit(0)
        threading.Thread(target=_watch_parent, daemon=True).start()
    ear = Ear(feeling=not a.no_feeling)
    if a.prefetch:
        print("Downloading the AI models (once)...", flush=True)
        ear.load_models()
        print("AI models:", ear.models, flush=True)
        raise SystemExit(0 if ear.models == "ready" else 1)
    try:
        asyncio.run(serve(ear, a.port, not a.no_browser))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
