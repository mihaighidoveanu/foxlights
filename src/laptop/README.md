# Foxlight beat laptop

Listens to the live music (the mixer's line out, or the laptop mic as a fallback), finds the beat with an AI model, and tells the backend where the beat and the bar lines are, so every phone flashes on the music.

## The AI model

[Beat This!](https://github.com/CPJKU/beat_this) by Foscarin, Schlüter and Widmer (JKU Linz, ISMIR 2024), MIT licence. We use the **small** checkpoint (about 8 MB, downloaded on first run from JKU's cloud). `--model final0` switches to the large one (about 78 MB).

About once a second the laptop re-listens to the last 10 seconds, takes the AI's beats and bar lines, and fits a steady grid to them that it extends into the future (the phones need each beat about 1.5 s ahead). Small wobbles are ignored, a real change must be heard twice in a row, and readings at double or half speed are folded into one speed (80 to 160 BPM) so the lights never flip between the two.

## Run

```sh
cd src/laptop
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt

# live: the system audio input (pick another with --device)
.venv/bin/python -m foxlight_laptop --server http://localhost:3000 --key local-demo-key

# a song played as if it were live (add --play to hear it)
.venv/bin/python -m foxlight_laptop --file song.ogg --server http://localhost:3000 --key local-demo-key

# no server, just print what it hears
.venv/bin/python -m foxlight_laptop --file song.ogg --dry-run
```

It connects to the backend's stage socket (`/ws?role=stage&key=STAGE_KEY`), syncs its clock to the room clock with the same ping/pong as the phones, and sends `{"t": "analysis", "bpm", "downbeatAt"}` once a second. The same message can go to `POST /api/stage/analysis`.

## Tests and evaluation

```sh
.venv/bin/python -m pytest -q tests           # the beat grid and the clock (no model needed)
.venv/bin/python tools/evaluate.py song.ogg   # how well it predicts the beat 1.5-2.5 s ahead
```

`tools/evaluate.py` plays a song through the live pipeline and compares its predictions with the large model's reading of the whole song. Results on 12 Dec 2026 (CPU, 4 cores), using freely licensed clips from [librosa/data](https://github.com/librosa/data) (licences listed next to each file there):

| Song | Style | Predicted beats within 50 ms | Same speed as reference | AI time per reading |
|---|---|---|---|---|
| Admiral Bob, *Choice* (drums and bass, CC BY-NC) | electronic | 100% | 100% | ~90 ms |
| Karissa Hobbs, *Let's Go Fishin'* (CC BY) | band | 98% | 98% | ~90 ms |
| Kevin MacLeod, *Vibe Ace* (CC BY) | jazz | 64% | 96% | ~90 ms |
| Brahms, *Hungarian Dance No. 5* (public domain) | orchestra, free tempo | 25% | 85% | ~90 ms |
| Accelerating snare (CC BY) | keeps speeding up | 15% | 57% | ~90 ms |

Steady songs, which is what bands and DJs play at a concert, track well. Music with free tempo, or that keeps speeding up, does not; the operator's tap tempo covers those. Picking the bar's "1" agrees with the reference 58 to 76% of the time on the pop and jazz songs; the small and large models also disagree with each other on that, so this is the part to watch.

## See what it predicts while a song plays

```sh
.venv/bin/python tools/visualise.py song.mp3      # writes song.foxlight.html next to the song
```

Open the page in a browser and press play. Every prediction on it was made using only the music heard up to that moment, as at a live show. It shows each part on its own and all of them together on a phone:

1. **Beat AI**: the beats it just heard, the beats it predicts ahead, and a check against the same AI listening to the whole song afterwards (green on time, red off).
2. **Mood and colours** (`foxlight_laptop/mood.py`, no cloud): loudness, intensity (how busy and punchy) and brightness of the last 10 s, the mood name and the 3-colour palette.
3. **Showpiece picks**: the 2 of Fireworks, Ocean and Lighters the vote would offer (intense music leaves Ocean out, calm music leaves Fireworks out).

`--mood gemini` asks Gemini in the cloud for the mood, colours and picks instead, to compare (needs `pip install google-genai` and the key in `GEMINI_API_KEY` or `gemini_key.txt` at the repo root; the key never goes into the page). Its answers appear only when they would have arrived live; a tick box shows them as if instant.

## Not yet

Song sections are the next step, and the mood readings are not sent to the backend yet; the backend already accepts `mood`, `section`, `nextBreakdownAt` and `picks` in the same message.
