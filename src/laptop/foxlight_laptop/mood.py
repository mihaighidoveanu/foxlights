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
    feelings: dict = field(default_factory=dict)   # CLAP AI: how much it sounds joyful, epic, dark, calm, tender
    feeling_word: str = ""                          # the strongest of those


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


# ---------------------------------------------------------------- + the CLAP AI's feeling
#
# The measurements above say how hard the music hits. They cannot tell a sad
# song from a happy one at the same volume, so an on-laptop AI (CLAP, see
# feeling.py) says how it feels. Intensity still comes from the measurements:
# when CLAP was asked about intensity it called almost everything intense.

# what CLAP is asked about: our own plain-language descriptions
FEELINGS = {
    "joyful": "happy upbeat dance music",
    "epic": "epic orchestral music",
    "dark": "dark ominous scary music",
    "calm": "calm relaxing ambient music",
    "tender": "sad romantic piano music",
}

# colour family per feeling: (hue in degrees, how light, how saturated)
FAMILY = {
    "joyful": (40, 0.62, 0.85),    # sunny yellow, orange, pink
    "epic": (12, 0.52, 0.80),      # gold and deep red
    "dark": (280, 0.36, 0.55),     # deep violet, crimson, indigo
    "calm": (190, 0.58, 0.50),     # teal and soft blue
    "tender": (340, 0.66, 0.55),   # rose and peach
}

FEELING_WORD = {"joyful": "joyful", "epic": "epic", "dark": "dark", "calm": "calm", "tender": "tender"}


def smooth_feelings(history: list[dict]) -> dict:
    """Average the last few CLAP readings so one odd stretch doesn't flip the colours."""
    hist = [h for h in history if h][-3:]
    if not hist:
        return {}
    w = [1.0, 1.5, 2.0][-len(hist):]
    out = {k: sum(wi * h.get(k, 0.0) for wi, h in zip(w, hist)) / sum(w) for k in FEELINGS}
    total = sum(out.values()) or 1.0
    return {k: v / total for k, v in out.items()}


def _family_palette(feelings: dict, energy: float, brightness: float) -> list[str]:
    top = max(feelings, key=feelings.get)
    hue, light, sat = FAMILY[top]
    # second feeling pulls the outer colours a little toward its own hue
    second = sorted(feelings, key=feelings.get)[-2]
    h2 = FAMILY[second][0]
    pull = ((h2 - hue + 180) % 360 - 180) * min(0.5, feelings[second] / max(feelings[top], 1e-6) * 0.4)
    light = light + (brightness - 0.5) * 0.10
    sat = min(0.95, sat * (0.75 + 0.4 * energy))
    out = []
    for dh, dl in ((-18 + pull, -0.07), (0, 0.0), (18 + pull, 0.07)):
        r, g, b = colorsys.hls_to_rgb(((hue + dh) % 360) / 360, min(0.85, max(0.15, light + dl)), sat)
        out.append("#%02x%02x%02x" % (round(r * 255), round(g * 255), round(b * 255)))
    return out


def _intensity_word(energy: float) -> str:
    return "intense" if energy >= 0.6 else "steady" if energy >= 0.4 else "calm"


def combine(measured: Mood, feelings: dict) -> Mood:
    """Measurements (how hard it hits) + CLAP (how it feels) -> mood, colours, the 2 showpieces."""
    if not feelings:
        return measured
    e = measured.energy
    f = {k: float(feelings.get(k, 0.0)) for k in FEELINGS}
    top = max(f, key=f.get)
    scores = {
        "Fireworks": e + 0.35 * f["joyful"] + 0.2 * f["epic"],
        "Ocean": (1 - e) + 0.3 * f["calm"] + 0.2 * f["dark"],
        "Lighters": 0.45 + 0.55 * f["tender"] + 0.3 * f["epic"],
    }
    picks = sorted(SHOWPIECES, key=lambda k: -scores[k])[:2]
    word = FEELING_WORD[top]
    intensity = _intensity_word(e)
    mood = word if intensity == word else f"{intensity} and {word}"
    reason = f"{intensity.capitalize()} and {word}: {picks[0]} or {picks[1]}"
    return Mood(loudness=measured.loudness, intensity=measured.intensity, brightness=measured.brightness,
                energy=e, feeling=measured.feeling, mood=mood,
                palette=_family_palette(f, e, measured.brightness), showpieces=picks, reason=reason,
                raw=measured.raw, feelings={k: round(v, 3) for k, v in f.items()}, feeling_word=word)


def to_analysis(m: Mood) -> dict:
    """The mood part of the message the laptop sends the backend: the mood, its
    colours, and the 2 showpieces for the next vote, tailored to the music."""
    colour_of = {"Fireworks": m.palette[2], "Lighters": m.palette[1], "Ocean": m.palette[0]}
    mood = {"energy": round(m.energy, 3), "brightness": round(m.brightness, 3), "palette": list(m.palette)}
    if m.feeling_word:
        mood["feeling"] = m.feeling_word
    picks = [{"id": s.lower(), "color": colour_of[s], "speed": round(0.3 + 0.6 * m.energy, 2),
              "intensity": round(0.5 + 0.5 * m.energy, 2)} for s in m.showpieces]
    return {"mood": mood, "picks": picks}


def to_insight(m: Mood, *, heard: list[float], heard_bars: list[float], bar_known: bool | None,
               think_ms: float, source: str, to_room_ms) -> dict:
    """The laptop's own reading, for the organizer screen on the server (phones never
    see it): how it judged the mood, and the beats it just heard, in room time."""
    r2 = lambda v: round(float(v), 2)
    return {
        "name": m.mood, "reason": m.reason, "word": m.feeling_word,
        "loudness": r2(m.loudness), "intensity": r2(m.intensity), "brightness": r2(m.brightness), "energy": r2(m.energy),
        "feelings": {k: r2(v) for k, v in (m.feelings or {}).items()},
        "showpieces": list(m.showpieces),
        "heard": [round(to_room_ms(b)) for b in heard[-24:]],
        "heardBars": [round(to_room_ms(b)) for b in heard_bars[-8:]],
        "barKnown": bar_known, "thinkMs": round(think_ms), "source": source[:60],
    }
