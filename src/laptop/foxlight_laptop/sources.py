"""Where the sound comes from: the mixer's line out (or a mic) through the
laptop's audio input, or a file played as if it were live (for testing)."""
from __future__ import annotations

import threading
import time

import numpy as np

from .tracker import SR, WINDOW_S


class Ring:
    """The last WINDOW_S seconds of mono audio, plus the local time of its last sample."""

    def __init__(self, seconds: float = WINDOW_S, sr: int = SR):
        self.buf = np.zeros(int(seconds * sr), dtype=np.float32)
        self.filled = 0
        self.end_time = 0.0
        self.lock = threading.Lock()

    def push(self, chunk: np.ndarray, end_time: float) -> None:
        with self.lock:
            n = min(len(chunk), len(self.buf))
            self.buf = np.roll(self.buf, -n)
            self.buf[-n:] = chunk[-n:]
            self.filled = min(len(self.buf), self.filled + n)
            self.end_time = end_time

    def snapshot(self) -> tuple[np.ndarray, float]:
        with self.lock:
            return self.buf[-self.filled:].copy(), self.end_time


def load_mono(path: str) -> np.ndarray:
    import soundfile as sf
    import soxr
    y, sr = sf.read(path, always_2d=True, dtype="float32")
    y = y.mean(axis=1)
    return soxr.resample(y, sr, SR) if sr != SR else y


class FileSource:
    """Feeds a song into the ring at real speed, optionally playing it aloud."""

    def __init__(self, path: str, ring: Ring, play: bool = False, start_s: float = 0.0):
        self.audio = load_mono(path)[int(start_s * SR):]
        self.ring, self.play = ring, play
        self.done = threading.Event()

    def start(self) -> None:
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self) -> None:
        block = SR // 20
        if self.play:
            import sounddevice as sd
            sd.play(self.audio, SR)
        t0 = time.monotonic()
        for i in range(0, len(self.audio), block):
            target = t0 + (i + block) / SR
            time.sleep(max(0.0, target - time.monotonic()))
            self.ring.push(self.audio[i:i + block], target)
        self.done.set()


class InputSource:
    """Live audio from an input device (mixer line out into an audio interface, or the mic)."""

    def __init__(self, ring: Ring, device: str | int | None = None, latency_s: float = 0.0):
        self.ring, self.device, self.latency_s = ring, device, latency_s
        self.done = threading.Event()

    def start(self) -> None:
        import sounddevice as sd

        def callback(indata, frames, t, status):
            # the time the last sample reached the laptop, on time.monotonic()'s clock
            now = time.monotonic()
            self.ring.push(indata.mean(axis=1).astype(np.float32), now - self.latency_s)

        self.stream = sd.InputStream(samplerate=SR, channels=1, device=self.device, blocksize=SR // 20, callback=callback)
        self.stream.start()
