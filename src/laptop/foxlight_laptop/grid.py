"""Beat grid: turn the AI's beats from the last few seconds into a steady grid
that can be extended a couple of seconds into the future. Times are seconds on
the laptop's own clock."""
from __future__ import annotations

from dataclasses import dataclass
import statistics

MIN_BEATS = 4
# The AI can hear the same song at double or half speed. The show always uses the
# reading in this range, so lights never flip between the two.
COMFORT_BPM = (80.0, 160.0)


def fold_bpm(bpm: float) -> float:
    while bpm < COMFORT_BPM[0]:
        bpm *= 2
    while bpm >= COMFORT_BPM[1]:
        bpm /= 2
    return bpm


@dataclass(frozen=True)
class Grid:
    bpm: float
    downbeat: float          # time of one bar line (or of a beat, if downbeat_known is False)
    bpb: int = 4
    downbeat_known: bool = True

    @property
    def period(self) -> float:
        return 60.0 / self.bpm

    @property
    def bar(self) -> float:
        return self.period * self.bpb

    def nearest_beat(self, t: float) -> float:
        return self.downbeat + round((t - self.downbeat) / self.period) * self.period

    def bar_at_or_after(self, t: float) -> float:
        import math
        return self.downbeat + math.ceil((t - self.downbeat) / self.bar - 1e-9) * self.bar

    def offset_at(self, other: "Grid", t: float) -> float:
        """How far apart (seconds) the two grids' beats are around time t."""
        return abs(self.nearest_beat(t) - other.nearest_beat(self.nearest_beat(t)))


def fit_grid(beats: list[float], downbeats: list[float], bpb_hint: int = 4) -> Grid | None:
    """Least-squares fit of evenly spaced beats; recent beats count more."""
    beats = sorted(beats)
    if len(beats) < MIN_BEATS:
        return None
    gaps = [b - a for a, b in zip(beats, beats[1:])]
    p = statistics.median(gaps)
    if p <= 0:
        return None
    # number every beat on the grid (a missed beat leaves a gap in the numbering)
    ks, k = [0], 0
    for g in gaps:
        k += max(1, round(g / p))
        ks.append(k)
    # weighted linear regression b = a + p k, weights growing toward the newest beat
    n = len(beats)
    w = [0.5 + i / (n - 1) for i in range(n)]
    sw = sum(w)
    mk = sum(wi * ki for wi, ki in zip(w, ks)) / sw
    mb = sum(wi * bi for wi, bi in zip(w, beats)) / sw
    var = sum(wi * (ki - mk) ** 2 for wi, ki in zip(w, ks))
    if var <= 0:
        return None
    p = sum(wi * (ki - mk) * (bi - mb) for wi, ki, bi in zip(w, ks, beats)) / var
    a = mb - p * mk
    bpm = 60.0 / p
    folded = fold_bpm(bpm)
    if folded != bpm:
        # renumber the beats on the folded grid, keeping the newest beat on it
        ratio = folded / bpm
        last_t = a + ks[-1] * p
        p = 60.0 / folded
        a = last_t - round(ks[-1] * ratio) * p
        ks = [round(k * ratio) for k in ks]
        bpm = folded
    last_k = ks[-1]

    bpb = bpb_hint
    if len(downbeats) >= 2:
        bars = [round((y - x) / p) for x, y in zip(downbeats, downbeats[1:])]
        bars = [b for b in bars if 2 <= b <= 7]
        if bars:
            bpb = statistics.mode(bars)
    if downbeats:
        # every downbeat votes for which beat of the bar is the "1"; newer ones count more
        votes: dict[int, float] = {}
        newest = max(downbeats)
        for d in downbeats:
            kd = round((d - a) / p)
            votes[kd % bpb] = votes.get(kd % bpb, 0.0) + 1.0 / (1.0 + (newest - d) / 4.0)
        slot = max(votes, key=votes.get)
        kd = last_k - ((last_k - slot) % bpb)
        return Grid(bpm=bpm, downbeat=a + kd * p, bpb=bpb, downbeat_known=True)
    return Grid(bpm=bpm, downbeat=a + last_k * p, bpb=bpb, downbeat_known=False)


class GridKeeper:
    """Keeps the show's grid steady: small wobbles are ignored, and a real change
    must be heard twice in a row before the show follows it."""

    def __init__(self, bpm_tol: float = 0.5, phase_tol: float = 0.025, lookahead: float = 2.0):
        self.bpm_tol, self.phase_tol, self.lookahead = bpm_tol, phase_tol, lookahead
        self.current: Grid | None = None
        self.candidate: Grid | None = None
        self.octave_votes = 0   # readings in a row that hear the other octave

    def _close(self, a: Grid, b: Grid, now: float, loose: float = 1.0) -> bool:
        t = now + self.lookahead
        bpm_tol, phase_tol = self.bpm_tol * loose, self.phase_tol * loose
        if abs(a.bpm - b.bpm) >= bpm_tol:
            return False
        if abs(a.nearest_beat(t) - b.nearest_beat(t)) >= phase_tol:
            return False
        # bar lines agree too (only when both know them)
        if a.downbeat_known and b.downbeat_known:
            off = abs(a.bar_at_or_after(t) - b.bar_at_or_after(t))
            if off > phase_tol and abs(off - a.bar) > phase_tol:
                return False
        return True

    def _same_song_other_octave(self, fit: Grid, now: float) -> bool:
        """The AI sometimes hears the same beat at double or half speed; that is not a change."""
        cur = self.current
        for ratio in (2.0, 0.5):
            if abs(fit.bpm / cur.bpm - ratio) < 0.02:
                t = now + self.lookahead
                fast, slow = (fit, cur) if ratio == 2.0 else (cur, fit)
                return abs(fast.nearest_beat(slow.nearest_beat(t)) - slow.nearest_beat(t)) < self.phase_tol * 2
        return False

    def update(self, fit: Grid | None, now: float) -> Grid | None:
        if fit is None:
            return self.current
        if self.current is not None and self._same_song_other_octave(fit, now):
            self.octave_votes += 1
            if self.octave_votes < 3:
                return self.current
            # heard that way three times in a row: it really is that speed
            self.current, self.candidate, self.octave_votes = fit, None, 0
            return fit
        self.octave_votes = 0
        if self.current is None:
            self.current = fit
            return fit
        if self._close(self.current, fit, now):
            self.candidate = None
            return self.current
        # two readings in a row that roughly agree (a band drifting faster counts) switch the grid
        if self.candidate is not None and self._close(self.candidate, fit, now, loose=3.0):
            self.current, self.candidate = fit, None
            return fit
        self.candidate = fit
        return self.current
