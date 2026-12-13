# FoxLights beat laptop

Listens to the live music (the mixer's line out, or the laptop mic as a fallback), finds the beat with an AI model, and tells the backend where the beat and the bar lines are, so every phone flashes on the music.

## The AI model

[Beat This!](https://github.com/CPJKU/beat_this) by Foscarin, Schlüter and Widmer (JKU Linz, ISMIR 2024), MIT licence. We use the **small** checkpoint (about 8 MB, downloaded on first run from JKU's cloud). `--model final0` switches to the large one (about 78 MB).

It runs on [ONNX Runtime](https://onnxruntime.ai), a lighter engine than PyTorch: the same beats (checked on 75 clips from 5 songs), and much steadier when other apps keep the laptop busy. On a 2020 Intel MacBook Pro with every core taken by other programs, the slowest beat reading fell from 1.5-2.7 s on PyTorch to 0.5-0.9 s. On first run the model is converted once (about 30 s on that Mac) and kept in `~/.cache/foxlight`; if that fails, PyTorch runs it as before. The CLAP mood AI runs on it too (below).

On show day, the laptop keeps up best plugged in, with other apps (browsers, virtual machines) closed; open the organizer screen on another device.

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

## Live: watch the AI and the crowd while a song plays

```sh
.venv/bin/python tools/live.py          # opens http://localhost:8765, songs from <repo>/visualiser/
```

Pick a song and press play. The browser plays it; once a second this computer runs the same beat AI and mood code as the live laptop on the music heard so far, and the page uses each answer only from the moment it arrives, so the delays you see are real. It shows one fan's phone (click anyone in the crowd), and the whole crowd with sliders for how many people are there, how many take part, and how many are exactly in sync (the rest run a little early or late). "Start a vote" opens a 10-second poll between the two showpieces the AI picks, with votes coming in and changing live; when it closes (or on "Apply crowd choice") the crowd plays the winner for 30 s, then the music takes over again. The crowd sliders are under "Crowd settings". `--songs DIR` uses another folder; `--no-feeling` skips the CLAP mood AI.

## At the show: the laptop listens, the organizer screen is on the server

The laptop at the sound desk only listens (`python -m foxlight_laptop`, above): with each analysis it also sends its own reading (`insight`: the mood it named, the measurements, CLAP's feelings, the two picks and the beats it just heard, in room time). The backend keeps the latest one and passes it to the organizer screen, a web page on the server: `https://<server>/organizer` (or `/organizer.html`), opened with the organizer key. It shows the AI's mood and beat, the real crowd, the vote, and a clear warning when the laptop goes quiet; phones then carry on gently on the last beat in the AI's last colours. Phones never receive the `insight`.

For a demo without a sound desk, the laptop plays a test song into itself: `python -m foxlight_laptop --file song.mp3 --play --server https://<server> --key STAGE_KEY`.

## Live organizer view on the laptop (song picker)

```sh
.venv/bin/python tools/organizer.py --server http://localhost:3000 --stage-key STAGE_KEY --organizer-key ORGANIZER_KEY
# or set STAGE_KEY / ORGANIZER_KEY (and FOXLIGHT_SERVER) in the environment; opens http://localhost:8775
```

This is how a song gets into the show. Pick a song and press play: it plays on this computer (into the venue's speakers), the same beat AI and mood AI as `live.py` listen to what has already played, and each reading goes to the backend as the beat laptop's analysis (tempo and bar line in room time, mood with its palette, and the two showpiece picks). The page is the visualiser's screen with real numbers: the phones actually connected (at the spot their fan picked), what the show tells them to light, the beat the backend is running, and the crowd's real vote, started with the organizer key. It says when calm mode is on (phones then fade gently on the beat, at most once a second and at less than half brightness) and warns when a tempo set by hand on the stage screen is overriding the AI, with a button for each. With the song paused, the show eases phones into a calm glow after 4 s, as it would if the music stopped.

Phones pulse in the AI's mood colours: the backend gives each beat the palette's colour for that bar, in turn (the operator's accent colour from the stage screen still wins), and the crowd's showpiece plays in the colour the AI chose for it.

`live.py` stays the simulation: a made-up crowd and a made-up vote, no backend needed.

## See what it predicts while a song plays (saved pages)

```sh
.venv/bin/python tools/visualise.py song.mp3      # writes song.foxlight.html next to the song
```

Open the page in a browser and press play. Every prediction on it was made using only the music heard up to that moment, as at a live show. It shows each part on its own and all of them together on a phone:

1. **Beat AI**: the beats it just heard, the beats it predicts ahead, and a check against the same AI listening to the whole song afterwards (green on time, red off).
2. **Mood and colours** (no cloud): the measurements in `foxlight_laptop/mood.py` (loudness, intensity, brightness of the last 10 s) say how hard the music hits, and the CLAP AI in `foxlight_laptop/feeling.py` says how it feels (joyful, epic, dark, calm, tender). The feeling picks the colour family; the measurements make it hotter or softer. `--mood laptop` shows the measurements alone.
3. **Showpiece picks**: the 2 of Fireworks, Ocean and Lighters the vote would offer. Intensity decides between Fireworks and Ocean; the feeling adds weight (joyful favours Fireworks, tender and epic favour Lighters, calm and dark favour Ocean).

`--mood gemini` asks Gemini in the cloud for the mood, colours and picks instead, to compare (needs `pip install google-genai` and the key in `GEMINI_API_KEY` or `gemini_key.txt` at the repo root; the key never goes into the page). Its answers appear only when they would have arrived live; a tick box shows them as if instant.

## The mood AI

[CLAP](https://huggingface.co/laion/clap-htsat-unfused) by LAION (Apache-2.0, free for commercial use) runs on the laptop. It was trained to match sounds with descriptions, so we give it our own (`FEELINGS` in `mood.py`) and it scores how well the last 10 s matches each, in about 0.2 s on a laptop CPU. The model (about 600 MB) downloads from Hugging Face on first run. Its listening half runs on ONNX Runtime like the beat AI: the same mood as PyTorch on 126 clips from 12 songs, and on that busy 2020 MacBook Pro its slowest reading fell from about 2 s to about 0.6 s. It is converted once on first run (about 45 s, about 120 MB in `~/.cache/foxlight`); if that fails, PyTorch runs it. The live laptop asks it every 3 seconds and averages the last 3 answers, then sends the mood, the palette and the 2 tailored showpieces to the backend with the beat. `--no-feeling` turns it off.

Tested on 10 Kevin MacLeod songs (incompetech.com, CC BY): it tells joyful, dark and tender apart reliably; it rarely says "calm" (quiet songs come out tender or dark); asked about intensity it called almost everything intense, so intensity comes from the measurements. LAION's music-specific checkpoint (`laion/larger_clap_music`) gave the same scores for every song through `transformers`, so the general one is used.

## Not yet

Song sections and the predicted breakdown are the next step; the backend already accepts `section` and `nextBreakdownAt` in the same message.
