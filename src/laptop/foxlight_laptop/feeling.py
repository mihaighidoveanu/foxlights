"""How the music feels, from an AI that runs on the laptop (no cloud).

CLAP (LAION, laion/clap-htsat-unfused, Apache-2.0) was trained to match sounds
with descriptions. We give it our own descriptions (mood.FEELINGS) and it
scores how well the last 10 s of music matches each. It takes a fraction of a
second on a laptop CPU. The model (about 600 MB) downloads from Hugging Face
on first use and is cached after that.

LAION's music-specific checkpoint (laion/larger_clap_music) gave the same score
for every song through the transformers library on 12 Dec 2026, so the general
one is used.
"""
from __future__ import annotations

import numpy as np

from .mood import FEELINGS

MODEL = "laion/clap-htsat-unfused"
CLAP_SR = 48_000


class FeelingListener:
    def __init__(self, model: str = MODEL):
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

    def read(self, audio: np.ndarray, sr: int) -> dict:
        """Probabilities (summing to 1) that the clip sounds joyful, epic, dark, calm or tender."""
        import soxr
        y = soxr.resample(audio.astype(np.float32), sr, CLAP_SR) if sr != CLAP_SR else audio.astype(np.float32)
        with self.torch.no_grad():
            a = self.proc(audio=[y], sampling_rate=CLAP_SR, return_tensors="pt")
            ae = self.model.get_audio_features(**a)
            ae = getattr(ae, "pooler_output", ae)
            ae = ae / ae.norm(dim=-1, keepdim=True)
            p = self.torch.softmax((ae @ self.text.T)[0] * self.scale, 0).numpy()
        return {k: round(float(v), 4) for k, v in zip(FEELINGS, p)}
