"""The AI beat model: Beat This! (CPJKU, MIT licence), small checkpoint.
Each call re-listens to the last few seconds and returns beats and bar lines.

The model runs on ONNX Runtime, a lighter engine than PyTorch: the same answers,
and much steadier when other apps keep the laptop busy (on a 2020 Intel MacBook
Pro with all cores taken, the slowest beat reading fell from 1.5-2.7 s to 0.5-0.9 s).
On first use the model is converted once and kept in ~/.cache/foxlight. If
ONNX Runtime is missing or the conversion fails, PyTorch runs it as before.
"""
from __future__ import annotations

import os
import warnings
from pathlib import Path

import numpy as np

from .grid import Grid, fit_grid

SR = 22050          # the model works at 22.05 kHz
WINDOW_S = 10.0     # how much recent audio each reading looks at
EDGE_S = 0.25       # beats this close to "now" have no future context; skip them
ENGINE_THREADS = 4  # ONNX Runtime threads; they sleep rather than spin while waiting, so they give way to other apps
CACHE = Path(os.environ.get("FOXLIGHT_CACHE") or Path.home() / ".cache" / "foxlight")
ONNX_VERSION = 1    # bump when the conversion changes, so old files are made again


def _onnx_path(checkpoint: str) -> Path:
    return CACHE / f"beat_this-{Path(checkpoint).stem}-v{ONNX_VERSION}.onnx"


def _export(net, path: Path) -> None:
    """Convert the PyTorch model to ONNX (a few seconds, once)."""
    import copy
    import torch

    net = copy.deepcopy(net)   # tracing changes the model; keep the one PyTorch may still need untouched

    class Frames(torch.nn.Module):
        def __init__(self, net):
            super().__init__()
            self.net = net

        def forward(self, x):
            o = self.net(x)
            return o["beat"], o["downbeat"]

    # the rotary position code caches by length while tracing, which would freeze one length into the file
    for m in net.modules():
        if hasattr(m, "cache_if_possible"):
            m.cache_if_possible = False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        torch.onnx.export(Frames(net.eval()), torch.zeros(1, 501, 128), str(tmp), input_names=["spect"],
                          output_names=["beat", "downbeat"], opset_version=17,
                          dynamic_axes={"spect": {1: "time"}, "beat": {1: "time"}, "downbeat": {1: "time"}})
    tmp.replace(path)


def _onnx_frames(net, checkpoint: str):
    """spect2frames on ONNX Runtime, or None if it isn't available."""
    try:
        import onnxruntime as ort
        import torch
        from beat_this.inference import split_predict_aggregate
        path = _onnx_path(checkpoint)
        if not path.exists():
            _export(net, path)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = ENGINE_THREADS
        opts.inter_op_num_threads = 1
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")  # don't burn CPU while waiting
        sess = ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])
    except Exception as e:
        print(f"Lighter AI engine not available ({e!r:.120}); using PyTorch", flush=True)
        return None

    def model(x):
        beat, down = sess.run(None, {"spect": x.numpy()})
        return {"beat": torch.from_numpy(beat), "downbeat": torch.from_numpy(down)}

    def spect2frames(spect):
        p = split_predict_aggregate(spect=spect, chunk_size=1500, overlap_mode="keep_first", border_size=6, model=model)
        return p["beat"].float(), p["downbeat"].float()

    return spect2frames


class BeatTracker:
    def __init__(self, checkpoint: str = "small0", device: str = "cpu", engine: str = "onnx"):
        import torch
        from beat_this.inference import Audio2Beats
        torch.set_num_threads(max(1, min(4, torch.get_num_threads())))
        self.model = Audio2Beats(checkpoint_path=checkpoint, device=device, dbn=False)
        self.engine = "pytorch"
        if engine == "onnx" and device == "cpu":
            frames = _onnx_frames(self.model.model, checkpoint)
            if frames is not None:
                self.model.spect2frames = frames
                self.engine = "onnx"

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
