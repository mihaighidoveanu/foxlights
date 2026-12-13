"""How the music feels, from an AI that runs on the laptop (no cloud).

CLAP (LAION, laion/clap-htsat-unfused, Apache-2.0) was trained to match sounds
with descriptions. We give it our own descriptions (mood.FEELINGS) and it
scores how well the last 10 s of music matches each. It takes a fraction of a
second on a laptop CPU. The model (about 600 MB) downloads from Hugging Face
on first use and is cached after that.

The listening half runs on ONNX Runtime, the lighter engine the beat AI uses:
the same mood on 63 clips from 12 songs, and steadier when other apps keep the
laptop busy (on a 2020 Intel MacBook Pro with all cores taken, the slowest
reading fell from about 2 s to about 0.6 s). It is converted once on first use
(about 45 s, about 120 MB in ~/.cache/foxlight); if that fails, PyTorch runs it.

LAION's music-specific checkpoint (laion/larger_clap_music) gave the same score
for every song through the transformers library on 12 Dec 2026, so the general
one is used.
"""
from __future__ import annotations

import copy
import warnings

import numpy as np

from .mood import FEELINGS
from .tracker import CACHE, ENGINE_THREADS

MODEL = "laion/clap-htsat-unfused"
CLAP_SR = 48_000
ONNX_VERSION = 1    # bump when the conversion changes, so old files are made again


def _onnx_path(model: str):
    return CACHE / f"clap-{model.replace('/', '--')}-v{ONNX_VERSION}.onnx"


def _audio_session(model, proc, name: str):
    """The listening half of CLAP on ONNX Runtime, or None if it isn't available."""
    try:
        import onnxruntime as ort
        import torch
        path = _onnx_path(name)
        if not path.exists():
            class Audio(torch.nn.Module):
                def __init__(self, m):
                    super().__init__()
                    self.m = m

                def forward(self, input_features):
                    e = self.m.get_audio_features(input_features=input_features)
                    return getattr(e, "pooler_output", e)

            x = proc(audio=[np.zeros(10 * CLAP_SR, np.float32)], sampling_rate=CLAP_SR, return_tensors="pt")["input_features"]
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                # a copy: tracing must not touch the model PyTorch falls back to
                torch.onnx.export(Audio(copy.deepcopy(model)).eval(), (x,), str(tmp), input_names=["input_features"],
                                  output_names=["embedding"], opset_version=17)
            tmp.replace(path)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = ENGINE_THREADS
        opts.inter_op_num_threads = 1
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")  # don't burn CPU while waiting
        return ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])
    except Exception as e:
        print(f"Lighter engine not available for the mood AI ({e!r:.120}); using PyTorch", flush=True)
        return None


class FeelingListener:
    def __init__(self, model: str = MODEL, engine: str = "onnx"):
        import torch
        from transformers import ClapModel, ClapProcessor

        self.torch = torch
        self.model = ClapModel.from_pretrained(model).eval()
        self.proc = ClapProcessor.from_pretrained(model)
        with torch.no_grad():
            t = self.proc(text=list(FEELINGS.values()), return_tensors="pt", padding=True)
            te = self.model.get_text_features(**t)
            te = getattr(te, "pooler_output", te)
            self.text = te / te.norm(dim=-1, keepdim=True)
        self.scale = self.model.logit_scale_a.exp().item()
        self.session = _audio_session(self.model, self.proc, model) if engine == "onnx" else None
        self.engine = "onnx" if self.session is not None else "pytorch"
        if self.session is not None:
            self.model = None       # the descriptions are scored once above; the rest of the PyTorch model isn't needed

    def read(self, audio: np.ndarray, sr: int) -> dict:
        """Probabilities (summing to 1) that the clip sounds joyful, epic, dark, calm or tender."""
        import soxr
        y = soxr.resample(audio.astype(np.float32), sr, CLAP_SR) if sr != CLAP_SR else audio.astype(np.float32)
        with self.torch.no_grad():
            if self.session is not None:
                x = self.proc(audio=[y], sampling_rate=CLAP_SR, return_tensors="np")["input_features"].astype(np.float32)
                ae = self.torch.from_numpy(self.session.run(None, {"input_features": x})[0])
            else:
                a = self.proc(audio=[y], sampling_rate=CLAP_SR, return_tensors="pt")
                ae = self.model.get_audio_features(**a)
                ae = getattr(ae, "pooler_output", ae)
            ae = ae / ae.norm(dim=-1, keepdim=True)
            p = self.torch.softmax((ae @ self.text.T)[0] * self.scale, 0).numpy()
        return {k: round(float(v), 4) for k, v in zip(FEELINGS, p)}
