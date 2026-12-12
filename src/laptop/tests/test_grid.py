import math
import random

from foxlight_laptop.grid import Grid, fit_grid, GridKeeper


def beats_at(bpm, start, end, phase=0.0, jitter=0.0, seed=1):
    rnd = random.Random(seed)
    p = 60.0 / bpm
    t, out = phase, []
    while t < end:
        if t >= start:
            out.append(t + rnd.uniform(-jitter, jitter))
        t += p
    return out


def test_fit_recovers_tempo_and_bar_line():
    beats = beats_at(124, 0.0, 10.0, phase=0.13)
    downbeats = beats[2::4]
    g = fit_grid(beats, downbeats)
    assert abs(g.bpm - 124) < 0.05
    bar = 4 * 60 / 124
    k = (g.downbeat - downbeats[0]) / bar
    assert abs(k - round(k)) < 1e-3, "the grid's bar line is one of the music's"


def test_fit_is_robust_to_jitter_and_a_missed_beat():
    beats = beats_at(98, 0.0, 10.0, phase=0.4, jitter=0.012, seed=3)
    del beats[5]
    g = fit_grid(beats, beats[0::4])
    assert abs(g.bpm - 98) < 0.5
    # predicted beats 2 s after the window stay within 20 ms of the true grid
    true = beats_at(98, 11.5, 12.5, phase=0.4)
    for t in true:
        assert abs(g.nearest_beat(t) - t) < 0.02


def test_fit_without_downbeats_still_gives_tempo():
    beats = beats_at(140, 0.0, 8.0)
    g = fit_grid(beats, [])
    assert abs(g.bpm - 140) < 0.05
    assert g.downbeat_known is False


def test_too_few_beats_gives_nothing():
    assert fit_grid([1.0, 1.5], []) is None


def test_grid_bar_line_at_or_after():
    g = Grid(bpm=120, downbeat=1.0, bpb=4, downbeat_known=True)
    assert math.isclose(g.bar_at_or_after(1.0), 1.0)
    assert math.isclose(g.bar_at_or_after(1.1), 3.0)
    assert math.isclose(g.bar_at_or_after(-2.5), -1.0)


def test_keeper_ignores_small_wobble_and_follows_a_real_change():
    keep = GridKeeper()
    a = Grid(bpm=120.0, downbeat=0.0, bpb=4, downbeat_known=True)
    assert keep.update(a, now=0.0) == a
    wobble = Grid(bpm=120.2, downbeat=0.008, bpb=4, downbeat_known=True)
    assert keep.update(wobble, now=2.0) == a, "tiny differences keep the current grid"
    new = Grid(bpm=128.0, downbeat=4.0, bpb=4, downbeat_known=True)
    assert keep.update(new, now=4.0) == a, "one reading alone is not enough to switch"
    new2 = Grid(bpm=128.05, downbeat=4.0 + 4 * 60 / 128, bpb=4, downbeat_known=True)
    assert keep.update(new2, now=5.0).bpm == 128.05, "two agreeing readings switch"


def test_keeper_does_not_flip_between_double_and_half_time():
    keep = GridKeeper()
    a = Grid(bpm=88.0, downbeat=0.0, bpb=4, downbeat_known=True)
    keep.update(a, now=0.0)
    double = Grid(bpm=176.1, downbeat=0.0, bpb=4, downbeat_known=True)
    assert keep.update(double, now=1.0) == a
    assert keep.update(double, now=2.0) == a, "the same song read at double speed keeps the current grid"


def test_keeper_moves_to_the_other_octave_when_heard_three_times_in_a_row():
    keep = GridKeeper()
    keep.update(Grid(bpm=65.0, downbeat=0.0), now=0.0)
    double = Grid(bpm=130.0, downbeat=0.0)
    keep.update(double, now=1.0)
    keep.update(double, now=2.0)
    assert keep.update(double, now=3.0).bpm == 130.0


def test_slow_and_fast_readings_are_folded_into_one_comfortable_speed():
    slow = fit_grid(beats_at(65, 0.0, 12.0, phase=0.2), [])
    assert abs(slow.bpm - 130) < 0.1
    fast = fit_grid(beats_at(176, 0.0, 8.0, phase=0.2), [])
    assert abs(fast.bpm - 88) < 0.1
    # every beat of the folded grid is still one of the music's beats
    music = beats_at(176, 9.0, 12.0, phase=0.2)
    for k in range(3):
        t = fast.bar_at_or_after(10.0) + k * fast.period
        assert min(abs(m - t) for m in music) < 0.01
