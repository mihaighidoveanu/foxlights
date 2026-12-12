"""Mood from the laptop's own measurements (no cloud AI).

From the last 10 s of sound it measures three things a listener would notice:
  loudness   - how loud it is
  intensity  - how busy and punchy it is (how much the sound keeps changing:
               drums, strums, hits); this matters more than loudness, because
               the mixer's level at a venue is unknown
  brightness - how bright or dark it sounds (lots of treble vs mostly bass)

Energy (calm .. intense) mixes intensity and loudness. Energy and brightness
then choose a mood name, a 3-colour palette and the 2 showpieces for the vote:
intense music brings Fireworks in and leaves Ocean out, calm music the reverse,
and Lighters (warm, sing-along) is the middle choice.

Ranges were set on 12 CC BY songs (club, rock, epic, ballad, chill, dark).
"""
from __future__ import annotations

import colorsys
import math
from dataclasses import dataclass, field

import numpy as np

N_FFT, HOP = 2048, 512
LOUD_DB = (-35.0, -10.0)       # quiet .. loud (dB below full scale)
INTENSITY = (0.05, 0.32)       # gentle .. busy and punchy
BRIGHT_HZ = (400.0, 3000.0)    # dark .. bright (middle of the sound's spectrum)

SHOWPIECES = ("Fireworks", "Ocean", "Lighters")


def _unit(v: float, lo: float, hi: float) -> float:
    return float(min(1.0, max(0.0, (v - lo) / (hi - lo))))


@dataclass
class Mood:
    loudness: float
    intensity: float
    brightness: float
    energy: float
    feeling: float            # dark .. bright, shown to fans the same way as brightness
    mood: str
    palette: list[str]
    showpieces: list[str]     # best first; the vote offers these two
    reason: str
    raw: dict = field(default_factory=dict)


def measure(audio: np.ndarray, sr: int) -> dict:
    """The raw numbers for a stretch of mono audio."""
    x = audio.astype(np.float32)
    if len(x) < N_FFT:
        return {"db": -90.0, "flux": 0.0, "centroid": 0.0}
    frames = np.lib.stride_tricks.sliding_window_view(x, N_FFT)[::HOP] * np.hanning(N_FFT).astype(np.float32)
    mag = np.abs(np.fft.rfft(frames, axis=1))
    freqs = np.fft.rfftfreq(N_FFT, 1.0 / sr)
    db = 20 * math.log10(float(np.sqrt(np.mean(x ** 2))) + 1e-9)
    power = mag.sum(axis=1) + 1e-9
    centroid = float(np.median((mag * freqs).sum(axis=1) / power))
    logmag = np.log1p(100 * mag)
    flux = float(np.maximum(0.0, np.diff(logmag, axis=0)).mean()) if len(logmag) > 1 else 0.0
    return {"db": db, "flux": flux, "centroid": centroid}


def _palette(energy: float, brightness: float) -> list[str]:
    # calm = blue/teal, middle = violet, intense = hot pink to orange
    hue = 195 + energy * 185               # 195 .. 380 (= 20, orange)
    light = 0.48 + brightness * 0.24        # dark pastel .. pastel
    sat = 0.55 + energy * 0.3
    out = []
    for dh, dl in ((-22, -0.06), (0, 0.0), (22, 0.06)):
        r, g, b = colorsys.hls_to_rgb(((hue + dh) % 360) / 360, min(0.85, light + dl), sat)
        out.append("#%02x%02x%02x" % (round(r * 255), round(g * 255), round(b * 255)))
    return out


def _name(energy: float, brightness: float) -> str:
    bright = brightness >= 0.45
    if energy >= 0.66:
        return "bright and euphoric" if bright else "heavy and driving"
    if energy >= 0.4:
        return "upbeat and warm" if bright else "steady and moody"
    return "light and gentle" if bright else "calm and deep"


def read_mood(audio: np.ndarray, sr: int) -> Mood:
    m = measure(audio, sr)
    loud = _unit(m["db"], *LOUD_DB)
    inten = _unit(m["flux"], *INTENSITY)
    bright = _unit(math.log(max(m["centroid"], 1.0)), math.log(BRIGHT_HZ[0]), math.log(BRIGHT_HZ[1]))
    energy = 0.7 * inten + 0.3 * loud
    scores = {"Fireworks": energy, "Ocean": 1 - energy, "Lighters": 0.5 + 0.15 * (1 - bright)}
    picks = sorted(SHOWPIECES, key=lambda k: -scores[k])[:2]
    left_out = next(k for k in SHOWPIECES if k not in picks)
    reason = {
        "Ocean": "Intense music, so the calm Ocean waves sit this one out",
        "Fireworks": "Calm music, so the explosive Fireworks sit this one out",
        "Lighters": "Right in between, so the Lighters sit this one out",
    }[left_out]
    return Mood(loudness=round(loud, 3), intensity=round(inten, 3), brightness=round(bright, 3),
                energy=round(energy, 3), feeling=round(bright, 3), mood=_name(energy, bright),
                palette=_palette(energy, bright), showpieces=picks, reason=reason,
                raw={k: round(v, 4) for k, v in m.items()})
