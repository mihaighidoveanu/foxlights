"""Run the beat laptop.

  python -m foxlight_laptop --server http://localhost:3000 --key local-demo-key            # live input
  python -m foxlight_laptop --file song.ogg --play --server ... --key ...                 # a song, as if live
  python -m foxlight_laptop --file song.ogg --dry-run                                     # no server: print readings
"""
from __future__ import annotations

import argparse
import asyncio
import time

from .grid import GridKeeper
from .sources import FileSource, InputSource, Ring
from .tracker import BeatTracker

READ_EVERY_S = 1.0   # a fresh reading about once a second (a bar is ~2 s)
MIN_AUDIO_S = 4.0    # wait for this much sound before the first reading


async def main() -> None:
    ap = argparse.ArgumentParser(prog="foxlight_laptop")
    ap.add_argument("--server", default="http://localhost:3000")
    ap.add_argument("--key", default="local-demo-key", help="the server's STAGE_KEY")
    ap.add_argument("--file", help="play this song as if it were live, instead of the audio input")
    ap.add_argument("--start", type=float, default=0.0, help="seconds into --file to start")
    ap.add_argument("--play", action="store_true", help="also play --file through the speakers")
    ap.add_argument("--device", help="audio input device name or number (default: system input)")
    ap.add_argument("--input-latency", type=float, default=0.0, help="seconds the audio input lags behind the room")
    ap.add_argument("--model", default="small0", help="Beat This! checkpoint: small0 (8 MB) or final0 (78 MB)")
    ap.add_argument("--dry-run", action="store_true", help="don't connect; print readings")
    args = ap.parse_args()

    print(f"Loading the AI beat model ({args.model})...")
    tracker = BeatTracker(args.model)
    ring = Ring()
    source = FileSource(args.file, ring, play=args.play, start_s=args.start) if args.file else InputSource(ring, args.device, args.input_latency)

    link = None
    if not args.dry_run:
        from .link import StageLink
        link = StageLink(args.server, args.key)
        await link.connect()
        print(f"Connected; room clock offset {link.clock.offset_ms:.0f} ms, round trip {link.clock.rtt_ms:.0f} ms")

    keeper = GridKeeper()
    source.start()
    print("Listening...")
    while not source.done.is_set():
        await asyncio.sleep(READ_EVERY_S)
        audio, end = ring.snapshot()
        if len(audio) < MIN_AUDIO_S * 22050:
            continue
        t = time.monotonic()
        grid = keeper.update(tracker.grid(audio, end), now=end)
        took = (time.monotonic() - t) * 1000
        if grid is None:
            print("no clear beat yet")
            continue
        line = f"{grid.bpm:6.1f} BPM  bar line {'heard' if grid.downbeat_known else 'guessed'}  (AI took {took:.0f} ms)"
        if link:
            await link.ping()
            await link.send_analysis({"bpm": round(grid.bpm, 2), "downbeatAt": round(link.clock.to_room_ms(grid.downbeat), 1)})
        print(line)


if __name__ == "__main__":
    asyncio.run(main())
