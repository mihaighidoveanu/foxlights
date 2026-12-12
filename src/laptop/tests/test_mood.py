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


# ---- measurements (intensity) + CLAP feeling, combined

from foxlight_laptop.mood import FEELINGS, combine, smooth_feelings  # noqa: E402


def feel(**kw):
    base = {k: 0.02 for k in FEELINGS}
    base.update(kw)
    s = sum(base.values())
    return {k: v / s for k, v in base.items()}


def test_intense_and_dark_still_brings_fireworks_and_leaves_ocean_out():
    m = combine(read_mood(loud_beat(), SR), feel(dark=0.9))
    assert "Fireworks" in m.showpieces and "Ocean" not in m.showpieces
    assert m.feeling_word == "dark"
    assert "dark" in m.mood


def test_calm_and_tender_offers_lighters_and_ocean():
    m = combine(read_mood(calm_pad(), SR), feel(tender=0.9))
    assert set(m.showpieces) == {"Lighters", "Ocean"}
    assert m.showpieces[0] == "Lighters"


def test_joyful_intense_music_puts_fireworks_first():
    m = combine(read_mood(loud_beat(), SR), feel(joyful=0.9))
    assert m.showpieces[0] == "Fireworks"


def test_feeling_sets_the_colour_family():
    loud = read_mood(loud_beat(), SR)
    dark = combine(loud, feel(dark=0.9)).palette
    joy = combine(loud, feel(joyful=0.9)).palette
    assert dark != joy
    assert len(dark) == 3 and all(c.startswith("#") and len(c) == 7 for c in dark + joy)
    # dark music is darker on screen than joyful music
    lum = lambda c: sum(int(c[i:i + 2], 16) for i in (1, 3, 5))  # noqa: E731
    assert sum(map(lum, dark)) < sum(map(lum, joy))


def test_reason_names_both_the_intensity_and_the_feeling():
    m = combine(read_mood(calm_pad(), SR), feel(dark=0.9))
    assert "calm" in m.reason.lower() and "dark" in m.reason.lower()


def test_smoothing_stops_one_odd_reading_from_flipping_the_feeling():
    hist = [feel(tender=0.9), feel(tender=0.9), feel(joyful=0.9)]
    s = smooth_feelings(hist)
    assert max(s, key=s.get) == "tender"
    assert abs(sum(s.values()) - 1) < 1e-6


def test_analysis_for_the_backend_carries_mood_colours_and_two_tailored_picks():
    from foxlight_laptop.mood import to_analysis
    m = combine(read_mood(loud_beat(), SR), feel(joyful=0.9))
    a = to_analysis(m)
    assert set(a) == {"mood", "picks"}
    assert 0 <= a["mood"]["energy"] <= 1 and 0 <= a["mood"]["brightness"] <= 1
    assert a["mood"]["palette"] == m.palette and a["mood"]["feeling"] == "joyful"
    assert [p["id"] for p in a["picks"]] == [s.lower() for s in m.showpieces]
    for p in a["picks"]:
        assert p["color"] in m.palette and 0 <= p["speed"] <= 1 and 0 <= p["intensity"] <= 1
