"""Room clock: the server's time, estimated from ping/pong round trips
(the same NTP-style exchange the phones use)."""
from __future__ import annotations


class ClockSync:
    def __init__(self, keep: int = 16):
        self.keep = keep
        self.samples: list[tuple[float, float]] = []  # (round trip ms, offset ms)

    def add(self, t0: float, t1: float, t2: float, t3: float) -> None:
        """t0/t3: local send/receive (ms); t1/t2: server receive/send (room ms)."""
        rtt = (t3 - t0) - (t2 - t1)
        offset = ((t1 - t0) + (t2 - t3)) / 2
        self.samples.append((rtt, offset))
        self.samples = self.samples[-self.keep:]

    @property
    def ready(self) -> bool:
        return bool(self.samples)

    @property
    def offset_ms(self) -> float:
        """Room time minus local time, from the fastest recent round trip."""
        return min(self.samples)[1]

    @property
    def rtt_ms(self) -> float:
        return min(self.samples)[0]

    def to_room_ms(self, local_s: float) -> float:
        return local_s * 1000 + self.offset_ms
