"""Show what each part of the beat laptop predicts while a song plays.

Runs a song through the laptop's parts the same way they run at a concert
(each one only ever hears the music that has already played), records every
prediction with the time it was made, and writes one HTML page that plays the
song and shows those predictions as it plays:

  1. Beat AI (Beat This!, small): about once a second it re-listens to the last
     10 s and predicts where the next beats and bar lines fall.
  2. Mood: the laptop's own measurements (loudness, intensity and brightness of
     the last 10 s) say how hard the music hits, and the CLAP AI on the laptop
     says how it feels (joyful, epic, dark, calm, tender). Together they give a
     mood and a colour palette. --mood laptop uses the measurements alone;
     --mood gemini asks Gemini in the cloud instead, to compare.
  3. Showpiece picks: from the same mood, the 2 of Fireworks, Ocean and
     Lighters that go on the vote.

  python tools/visualise.py song.mp3            # writes song.foxlight.html next to the song
  python tools/visualise.py a.mp3 b.ogg         # several songs
  python tools/visualise.py song.mp3 --mood laptop   # measurements only, no CLAP
  python tools/visualise.py song.mp3 --mood gemini   # colours and picks from Gemini instead
                                                     # (key: GEMINI_API_KEY or gemini_key.txt at the
                                                     # repo root; never written into the page)
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
import sys
import time
from dataclasses import asdict
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from foxlight_laptop.grid import GridKeeper, fit_grid, fold_bpm  # noqa: E402
from foxlight_laptop.mood import combine, read_mood, smooth_feelings  # noqa: E402
from foxlight_laptop.sources import load_mono  # noqa: E402
from foxlight_laptop.tracker import SR, WINDOW_S, BeatTracker  # noqa: E402

READ_EVERY_S = 1.0
MIN_AUDIO_S = 4.0
TEMPLATE = HERE / "visualiser.html"

# ---------------------------------------------------------------- beat AI

def beat_timeline(y: np.ndarray, tracker: BeatTracker) -> list[dict]:
    """Every second: what the AI heard in the last 10 s and the steady grid the show follows."""
    keeper, last, out = GridKeeper(), None, []
    dur = len(y) / SR
    t = MIN_AUDIO_S
    while t <= dur:
        audio = y[max(0, int((t - WINDOW_S) * SR)):int(t * SR)]
        s = time.perf_counter()
        beats, downs = tracker.read(audio, end_time=t)
        took = (time.perf_counter() - s) * 1000
        fit = fit_grid(beats, downs)
        grid = keeper.update(fit, now=t)
        row = {"t": round(t, 3), "ms": round(took), "heard": [round(b, 3) for b in beats],
               "heardBars": [round(d, 3) for d in downs],
               "fitBpm": round(fit.bpm, 2) if fit else None}
        if grid is not None:
            row.update(bpm=round(grid.bpm, 3), downbeat=round(grid.downbeat, 4), bpb=grid.bpb,
                       barKnown=grid.downbeat_known, changed=grid is not last)
        out.append(row)
        last = grid
        t += READ_EVERY_S
    return out


# ---------------------------------------------------------------- mood + showpieces

FEEL_EVERY = 3   # the CLAP AI listens every 3rd second, as on the live laptop


def mood_timeline(y: np.ndarray, listener=None) -> list[dict]:
    """Every second: the laptop's measurements of the last 10 s and, with a listener,
    the CLAP AI's feeling (every 3 s, smoothed); then the mood, colours and showpiece picks."""
    out, dur, t, n, hist, feel_ms = [], len(y) / SR, MIN_AUDIO_S, 0, [], None
    while t <= dur:
        s = time.perf_counter()
        audio = y[max(0, int((t - WINDOW_S) * SR)):int(t * SR)]
        m = read_mood(audio, SR)
        took = (time.perf_counter() - s) * 1000
        if listener is not None:
            if n % FEEL_EVERY == 0:
                f0 = time.perf_counter()
                hist.append(listener.read(audio, SR))
                feel_ms = round((time.perf_counter() - f0) * 1000)
            m = combine(m, smooth_feelings(hist))
        row = asdict(m)
        for k, v in (row.get("feelings") or {}).items():
            row["f_" + k] = v
        row.update(t=round(t, 3), ms=round(took, 1), feelMs=feel_ms)
        out.append(row)
        n += 1
        t += READ_EVERY_S
    return out


def gemini_key() -> str | None:
    if os.environ.get("GEMINI_API_KEY"):
        return os.environ["GEMINI_API_KEY"].strip()
    for p in (HERE.parents[2] / "gemini_key.txt", Path.cwd() / "gemini_key.txt"):
        if p.exists():
            return p.read_text().strip()
    return None


GEMINI_PROMPT = """You are the lighting brain of a live concert. Thousands of phones in the crowd glow as one screen.
Listen to this 10-second clip of the music playing right now.
1. Describe its mood in 2-4 words.
2. Rate energy from 0 (very calm) to 1 (very intense) and feeling from 0 (dark/sad) to 1 (bright/happy).
3. Choose a palette of 3 colours (hex) that fits the mood. Pastel or dark-pastel tones, readable on a phone screen in a dark venue.
4. From these showpieces, choose the 2 that best fit this music, best first:
- Fireworks: bursts of bright colour exploding across the crowd; for euphoric, intense, celebratory moments
- Ocean: slow blue-green waves rolling through the crowd; for calm, dreamy, flowing moments
- Lighters: warm flickering flames, like a sea of lighters; for emotional, sing-along, heartfelt moments
5. Give a short reason a fan would understand (max 12 words)."""


def gemini_timeline(y: np.ndarray, every: float, key: str, model: str) -> list[dict]:
    """Optional cloud alternative: Gemini listens to the last 10 s every `every` seconds.
    Each answer records how long it took, and the page shows it only once it would have arrived."""
    import io
    from concurrent.futures import ThreadPoolExecutor

    import soundfile as sf
    import soxr
    from google import genai
    from google.genai import types

    S = types.Schema
    schema = S(type=types.Type.OBJECT, required=["mood", "energy", "feeling", "palette", "showpieces", "reason"],
               properties={"mood": S(type=types.Type.STRING), "energy": S(type=types.Type.NUMBER),
                           "feeling": S(type=types.Type.NUMBER), "reason": S(type=types.Type.STRING),
                           "palette": S(type=types.Type.ARRAY, items=S(type=types.Type.STRING)),
                           "showpieces": S(type=types.Type.ARRAY, items=S(type=types.Type.STRING,
                                                                            enum=["Fireworks", "Ocean", "Lighters"]))})
    client = genai.Client(api_key=key)
    y16 = soxr.resample(y, SR, 16000)
    ends = list(np.arange(WINDOW_S, len(y) / SR + 0.01, every))

    def ask(t: float) -> dict:
        buf = io.BytesIO()
        sf.write(buf, y16[int((t - WINDOW_S) * 16000):int(t * 16000)], 16000, format="WAV", subtype="PCM_16")
        row = {"t": round(float(t), 2)}
        started = time.perf_counter()
        for attempt in range(4):
            try:
                r = client.models.generate_content(
                    model=model, contents=[types.Part.from_bytes(data=buf.getvalue(), mime_type="audio/wav"), GEMINI_PROMPT],
                    config=types.GenerateContentConfig(response_mime_type="application/json", response_schema=schema,
                                                       temperature=0.2,
                                                       thinking_config=types.ThinkingConfig(thinking_level="minimal")))
                row.update(json.loads(r.text))
                row["secs"] = round(time.perf_counter() - started, 2)   # what a live show would wait, retries included
                row.pop("error", None)
                break
            except Exception as e:  # busy model or rate limit: wait and try again
                row["error"] = repr(e)[:200]
                time.sleep(5 * (attempt + 1))
        print(f"    {fmt(t)}  {row.get('mood', row.get('error'))}  ({row.get('secs', '-')} s)", flush=True)
        return row

    with ThreadPoolExecutor(max_workers=4) as pool:   # answers are slow, so ask about several stretches at once
        return [r for r in pool.map(ask, ends) if "error" not in r]


# ---------------------------------------------------------------- page

def fmt(t: float) -> str:
    return f"{int(t) // 60}:{int(t) % 60:02d}"


def overview(y: np.ndarray, n: int = 600) -> list[float]:
    """Loudness outline for the scrubber."""
    chunks = np.array_split(np.abs(y), n)
    v = np.array([float(np.sqrt(np.mean(c ** 2))) if len(c) else 0.0 for c in chunks])
    return [round(x, 3) for x in (v / (v.max() or 1))]


def build(path: Path, out: Path, tracker: BeatTracker, source: str, opts: argparse.Namespace) -> None:
    print(f"{path.name}: loading")
    y = load_mono(str(path))
    dur = len(y) / SR
    print(f"  beat AI, live readings over {fmt(dur)}")
    beats = beat_timeline(y, tracker)
    print("  beat AI, whole song afterwards (the check)")
    ref_b, ref_d = tracker.model(y.astype(np.float32), SR)
    if source == "clap":
        print("  mood and showpiece picks: measurements + the CLAP AI on the laptop")
        mood = mood_timeline(y, opts.listener)
    elif source == "gemini":
        key = gemini_key()
        if not key:
            sys.exit("no Gemini key: set GEMINI_API_KEY or put it in gemini_key.txt at the repo root")
        print(f"  mood and showpiece picks: Gemini ({opts.gemini_model}), every {opts.every:g} s")
        mood = gemini_timeline(y, opts.every, key, opts.gemini_model)
    else:
        print("  mood and showpiece picks: the laptop's own measurements")
        mood = mood_timeline(y)
    data = {
        "song": path.stem, "duration": round(dur, 3), "overview": overview(y),
        "beatModel": "Beat This! (small)", "readEvery": READ_EVERY_S, "window": WINDOW_S,
        "beats": beats, "mood": mood, "moodSource": source,
        "moodModel": {"gemini": opts.gemini_model, "clap": "measurements + CLAP (on the laptop)"}.get(source, "laptop measurements"),
        "reference": {"beats": [round(float(b), 3) for b in ref_b], "bars": [round(float(d), 3) for d in ref_d]},
        "refBpm": round(fold_bpm(60 / float(np.median(np.diff(ref_b)))), 1) if len(ref_b) > 2 else None,
    }
    mime = mimetypes.guess_type(path.name)[0] or "audio/mpeg"
    if path.suffix.lower() in (".ogg", ".oga"):
        mime = "audio/ogg"
    audio = f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()
    page = TEMPLATE.read_text()
    page = page.replace("/*__DATA__*/null", json.dumps(data, separators=(",", ":")))
    page = page.replace("__AUDIO__", audio)
    out.write_text(page)
    print(f"  wrote {out}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("songs", nargs="+")
    ap.add_argument("--out", help="output page (only with one song); default SONG.foxlight.html")
    ap.add_argument("--model", default="small0", help="Beat This! checkpoint (small0 or final0)")
    ap.add_argument("--mood", choices=["clap", "laptop", "gemini"], default="clap",
                    help="what picks colours and showpieces: measurements + the CLAP AI on the laptop (default), "
                         "measurements only, or Gemini in the cloud")
    ap.add_argument("--every", type=float, default=10.0, help="with --mood gemini: seconds between questions")
    ap.add_argument("--gemini-model", default=os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite"))
    a = ap.parse_args()
    tracker = BeatTracker(a.model)
    a.listener = None
    if a.mood == "clap":
        from foxlight_laptop.feeling import FeelingListener
        a.listener = FeelingListener()
    for s in a.songs:
        p = Path(s)
        out = Path(a.out) if a.out and len(a.songs) == 1 else p.with_name(p.stem + ".foxlight.html")
        build(p, out, tracker, a.mood, a)


if __name__ == "__main__":
    main()
