"""How well would the beat laptop have predicted the beat on this song?

Plays each song through the live pipeline (without waiting in real time): every
second it looks at the last 10 s, as the laptop would, and predicts the beats
1.5 to 2.5 s ahead, when the phones need them. Those predictions are compared
with the large model's beats for the whole song (a careful, after-the-fact
answer, so 'right' here means 'agrees with the best offline reading').

  python tools/evaluate.py song1.ogg song2.ogg ...
"""
from __future__ import annotations

import statistics
import sys
import time

import numpy as np

sys.path.insert(0, __file__.rsplit("/tools/", 1)[0])
from foxlight_laptop.grid import GridKeeper, fold_bpm  # noqa: E402
from foxlight_laptop.sources import load_mono  # noqa: E402
from foxlight_laptop.tracker import SR, WINDOW_S, BeatTracker  # noqa: E402

AHEAD = (1.5, 2.5)


def evaluate(path: str, live: BeatTracker, ref_model) -> dict:
    y = load_mono(path)
    ref_beats, ref_down = ref_model(y, SR)
    ref_beats, ref_down = np.asarray(ref_beats), np.asarray(ref_down)
    keeper = GridKeeper()
    errs, bars_ok, bars_total, took, switches, last = [], 0, 0, [], 0, None
    ref_bpm = fold_bpm(60 / np.median(np.diff(ref_beats))) if len(ref_beats) > 2 else None
    same_speed = readings = 0
    dur = len(y) / SR
    t = 4.0
    while t + AHEAD[1] < dur:
        audio = y[max(0, int((t - WINDOW_S) * SR)):int(t * SR)]
        s = time.perf_counter()
        fit = live.grid(audio, end_time=t)
        took.append(time.perf_counter() - s)
        grid = keeper.update(fit, now=t)
        if grid is not last and last is not None:
            switches += 1
        last = grid
        if grid is not None:
            readings += 1
            same_speed += int(ref_bpm is not None and abs(grid.bpm / ref_bpm - 1) < 0.03)
            for rb in ref_beats[(ref_beats >= t + AHEAD[0]) & (ref_beats < t + AHEAD[1])]:
                errs.append(abs(grid.nearest_beat(rb) - rb))
            if len(ref_down):
                bl = grid.bar_at_or_after(t + AHEAD[0])
                bars_total += 1
                bars_ok += int(np.min(np.abs(ref_down - bl)) < 0.07)
        t += 1.0
    e = np.asarray(errs) * 1000
    return {
        "song": path.rsplit("/", 1)[-1][:40],
        "secs": round(dur),
        "tempo": round(float(ref_bpm), 1) if ref_bpm else None,
        "median_ms": round(float(np.median(e)), 1) if len(e) else None,
        "within_30ms": f"{np.mean(e < 30):.0%}" if len(e) else None,
        "within_50ms": f"{np.mean(e < 50):.0%}" if len(e) else None,
        "bar_line_right": f"{bars_ok / bars_total:.0%}" if bars_total else None,
        "same_speed_as_reference": f"{same_speed / readings:.0%}" if readings else None,
        "grid_changes": switches,
        "ai_ms_per_reading": round(statistics.median(took) * 1000),
    }


if __name__ == "__main__":
    from beat_this.inference import Audio2Beats
    live = BeatTracker("small0")
    ref = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    for p in sys.argv[1:]:
        print(evaluate(p, live, ref), flush=True)
