import numpy as np

from foxlight_laptop.mood import read_mood

SR = 22050
rng = np.random.default_rng(0)


def calm_pad(seconds=10):
    t = np.arange(int(SR * seconds)) / SR
    return 0.05 * (np.sin(2 * np.pi * 110 * t) + 0.5 * np.sin(2 * np.pi * 165 * t))


def loud_beat(seconds=10, bpm=128):
    x = np.zeros(int(SR * seconds))
    step = int(SR * 30 / bpm)            # eighth notes
    hit = rng.standard_normal(int(0.06 * SR)) * np.exp(-np.arange(int(0.06 * SR)) / (0.01 * SR))
    for i in range(0, len(x) - len(hit), step):
        x[i:i + len(hit)] += 0.8 * hit
    return np.clip(x + 0.05 * rng.standard_normal(len(x)), -1, 1)


def test_calm_music_offers_ocean_not_fireworks():
    m = read_mood(calm_pad(), SR)
    assert m.energy < 0.4
    assert m.showpieces[0] == "Ocean" and "Fireworks" not in m.showpieces


def test_intense_music_offers_fireworks_not_ocean():
    m = read_mood(loud_beat(), SR)
    assert m.energy > 0.6
    assert m.showpieces[0] == "Fireworks" and "Ocean" not in m.showpieces


def test_palette_is_three_colours_and_lighters_always_offered():
    for audio in (calm_pad(), loud_beat()):
        m = read_mood(audio, SR)
        assert len(m.palette) == 3 and all(c.startswith("#") and len(c) == 7 for c in m.palette)
        assert "Lighters" in m.showpieces
