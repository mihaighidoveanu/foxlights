"""The AI beat model: Beat This! (CPJKU, MIT licence), small checkpoint.
Each call re-listens to the last few seconds and returns beats and bar lines."""
from __future__ import annotations

import numpy as np

from .grid import Grid, fit_grid

SR = 22050          # the model works at 22.05 kHz
WINDOW_S = 10.0     # how much recent audio each reading looks at
EDGE_S = 0.25       # beats this close to "now" have no future context; skip them


class BeatTracker:
    def __init__(self, checkpoint: str = "small0", device: str = "cpu"):
        import torch
        from beat_this.inference import Audio2Beats
        torch.set_num_threads(max(1, min(4, torch.get_num_threads())))
        self.model = Audio2Beats(checkpoint_path=checkpoint, device=device, dbn=False)

    def read(self, audio: np.ndarray, end_time: float, sr: int = SR) -> tuple[list[float], list[float]]:
        """audio: the most recent mono samples; end_time: local time of the last sample.
        Returns beats and downbeats as local times."""
        start = end_time - len(audio) / sr
        beats, downbeats = self.model(audio.astype(np.float32), sr)
        cut = end_time - EDGE_S
        b = [start + t for t in beats if start + t <= cut]
        d = [start + t for t in downbeats if start + t <= cut]
        return b, d

    def grid(self, audio: np.ndarray, end_time: float, sr: int = SR) -> Grid | None:
        return fit_grid(*self.read(audio, end_time, sr))
