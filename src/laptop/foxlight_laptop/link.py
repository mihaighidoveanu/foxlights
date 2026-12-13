"""The private link to the backend: the stage socket, used for clock sync
(ping/pong) and to send the analysis about once a bar."""
from __future__ import annotations

import asyncio
import json
import time
import urllib.parse

from .clock import ClockSync


class StageLink:
    def __init__(self, server: str, key: str, stage: str | None = None):
        base = server.rstrip("/").replace("https://", "wss://").replace("http://", "ws://")
        self.url = f"{base}/ws?role=stage&key={key}"
        if stage and stage != "main":            # the main stage is the show's default
            self.url += f"&stage={urllib.parse.quote(stage)}"
        self.clock = ClockSync()
        self.ws = None
        self._id = 0
        self._sent: dict[int, float] = {}

    async def connect(self) -> None:
        import websockets
        self.ws = await websockets.connect(self.url, max_size=2**20)
        asyncio.get_running_loop().create_task(self._read())
        for _ in range(8):
            await self.ping()
            await asyncio.sleep(0.05)

    async def ping(self) -> None:
        self._id += 1
        t0 = time.monotonic() * 1000
        self._sent[self._id] = t0
        await self.ws.send(json.dumps({"t": "ping", "id": self._id, "t0": t0}))

    async def _read(self) -> None:
        async for raw in self.ws:
            t3 = time.monotonic() * 1000
            msg = json.loads(raw)
            if msg.get("t") == "pong" and msg.get("id") in self._sent:
                self.clock.add(self._sent.pop(msg["id"]), msg["t1"], msg["t2"], t3)
            elif msg.get("t") == "error":
                print("server:", msg.get("error"))

    async def send_analysis(self, analysis: dict) -> None:
        await self.ws.send(json.dumps({"t": "analysis", **analysis}))
