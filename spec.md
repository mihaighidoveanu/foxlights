# FoxLights: phone sync spec

Decisions made on 2026-12-12. Background and measurements: [site-analysis.md](site-analysis.md). The app is called **FoxLights**.

## Summary

- **Join in seconds:** fans scan one QR code at the venue and their phone becomes part of the light show. There's no app and no account.
- **Find your spot:** the phone uses its location to work out which area of the crowd the fan is in. If it can't, the fan taps their spot on a map the organizer drew, or skips and still joins in.
- **One light, many phones:** every phone shares the same clock, so phones near each other flash together. Further back, the light follows the sound like a wave from the stage.
- **The music runs the show:** a laptop at the sound desk listens to the band or DJ, finds the beat and recognises the build-ups and drops. The show picks its colours and effects on its own to match: warm and bright for an upbeat song, cool and soft for a slow one.
- **The crowd unlocks showpieces:** on a schedule the organizer sets, fans vote between two showpieces that AI picks from Fireworks, Ocean and Lighters to suit the song playing. These are big effects the crowd only sees because they chose them. The winner takes over the room at the next breakdown, then the music takes back over. One vote per phone, which fans can change until 10 seconds before the showpiece plays.
- **Never left in the dark:** a fan who joins late or reloads drops straight back into the effect that's running, with their area and vote remembered. If a connection drops, the phone eases into a calm glow until it's back.
- **Safe by design:** flashing is gentle enough for photosensitive viewers, and a calm mode shows soft fades only.

## What fans experience

1. A fan scans the venue's single QR code. The page opens with no app to install.
2. The phone syncs to the show in about a second and shows "Ready".
3. The page asks once for location. On yes it shows "You're in: Middle left" with a **Change** button. Otherwise the fan picks their area on a map, or skips.
4. From then on the screen is part of the show. Phones near each other flash as one light, and further back the light follows the sound like a wave from the stage.
5. A phone that joins late, reconnects or gets a cue late picks up the effect already running. Its screen is never dark while its neighbours glow.

## 1. Timing: shared clock and beat grid

Phones never flash when a message arrives. They flash at a time on a shared clock.

- **Room time:** server room time is monotonic milliseconds since server start, never wall-clock time. Client room time is `performance.now() + offset`.
- **Clock sync:** on join, the client sends 8 pings 100 ms apart. The server stamps `t1` on read and `t2` just before replying, in the socket handler with nothing in between.
  - `rtt = (t3 − t0) − (t2 − t1)`
  - `offset = ((t1 − t0) + (t2 − t3)) / 2`
  - The client keeps the 3 lowest-RTT samples and uses the median offset. It re-pings every 20 s, accepts a sample only if its RTT ≤ 1.5 × the best seen, and moves the offset by at most 5 ms at a time.
- **Beat grid:** the server keeps the tempo state `{bpm, beat0, changesAtBar}`. Beat n lands at `beat0 + n × 60000 / bpm`. Tempo changes are announced for a future bar.
- **Cue scheduling:** every operator action, poll result or automatic trigger fires on the first bar line at least 1500 ms after room time now. Blackout is the one exception: it takes effect immediately.
- **Targets:** at most 30 ms spread between phones in the same area. Across areas, either at most 80 ms or a deliberate wave.

## 2. Late phones render the current phase

- Every effect is a pure function `(msSinceCueStart, area, params, beat) → colour`.
- A late cue is drawn from its current phase, never skipped or replayed from the start.
- `welcome` carries the list of running cues and the tempo state, so a phone that joins or reconnects is in step on its first frame.
- If a hard flash ends before the cue arrives, that phone stays dark for that flash rather than flashing out of step.

## 3. Beat source: the laptop at the sound desk

- There is one beat laptop per stage at front of house, owned and watched by our crew.
- **Input:** a spare output from the mixer, plugged in once at soundcheck. If no output is free, the laptop uses its own microphone.
- **Output:** the laptop connects to the server on its own authenticated socket and sends tempo, downbeat phase, and bass/mid/high energy about once per bar. It predicts upcoming beats, so its own processing delay doesn't matter.
- **Override:** the operator can take over with tap tempo for songs with no clear beat, such as ballads or intros without drums.
- **Hackstage:** the demo laptop that plays the music is the beat source.

## 4. Fan location and areas

- **Before the show:** the organizer draws named areas on the venue map. Each area has a landmark label (for example "Front left, by the screens") and a light delay that copies the sound engineer's delay settings.
- **When a fan joins:**
  1. **Primary, phone location:** browser Geolocation. The phone matches its position to the organizer's areas itself and sends only the area id, never its coordinates.
  2. **Fallback, picking an area:** used if location is refused, indoors, or the accuracy circle doesn't fit inside one area (for example near an edge). The fan taps their area on the organizer's landmark map.
  3. **Last resort, skip:** the phone joins without an area. It gets whole-crowd effects and is left out of area effects such as the wave.
  4. A **Change** button is always visible.
- **Area size:** areas should be at least 30–40 m across, because GPS in a dense crowd is often 5–20 m off.
- **Hackstage:** the room is indoors, so most fans land on step 2, using the build spec's 3×3 grid as the map.

## 5. Network

- Fans use their own mobile data. The venue Wi-Fi is not required.
- The Hackstage Wi-Fi under load stands in for a congested mobile network. At 09:15 it had a 50 ms median, a 371 ms p99 and a 777 ms worst-case round trip, which is still inside the 1500 ms lead.
- Hosting is a single always-on HTTPS instance with state in memory and a 15 s heartbeat.

## 6. Who drives the show: the beat laptop

- The beat laptop leads the show from moment to moment. No operator presses are needed during a song.
- Besides tempo and energy, the laptop detects the song's sections (intro, build-up, drop, breakdown) and sends them a bar or more ahead when it can predict them.
- The laptop also sends the music's mood: energy (how intense) and brightness (how much high-frequency content), smoothed over a few bars.
- The server's show director maps sections to patterns:
  - **Heartbeat:** steady groove.
  - **Sparkle:** build-up.
  - **Blackout, then white:** the drop.
  - **The wave:** a breakdown or a phrase change.
- **Colours come from the music:** the show director picks the palette from the mood. High energy and bright gets warm, saturated colours (reds, oranges, magentas). Low energy gets cool, soft colours (blues, teals, violets). Palette changes happen on a phrase boundary, never mid-bar.

### Crowd vote: showpieces

- **What the vote is for:** fans vote for a showpiece, a big effect that only appears when the crowd chooses it. It is not part of the everyday show.
- **The showpieces:**
  - **Fireworks:** bursts of colour pop up at random spots in the crowd and ripple outward, like fireworks seen from above.
  - **Ocean:** big rolling waves sweep from the stage to the back and crash back, with a white crest on each wave.
  - **Lighters:** the room goes dark, then fills with warm flickering lights one by one. Quiet and emotional, made for slow songs.
- **Which ones are offered:** each vote offers two of the three showpieces, Fireworks, Ocean and Lighters. Spiral and Giant heart were cut; Giant heart may come back later for small venues with precise areas.
- **The AI's job:** this is the AI in FoxLights. An AI model listens to the song (see below) and picks the two showpieces that suit it best. For example, Lighters and Ocean for a slow song, and Fireworks and Ocean for a high-energy one. It also sets their colours, speed and intensity to match the song. Which model does the listening is being researched separately.
- **Listening first:** when the organizer's timer fires, the vote doesn't open straight away. The beat laptop first listens to the music for about 10 seconds and the AI judges its mood. The show director then offers the two showpieces the AI picked and opens the vote. Fans see nothing different during those seconds; the everyday show keeps running.
- **Timing:** a vote opens on a fixed timer the organizer sets before the show (how often it opens), after the listening window above. It stays open until 10 seconds before the showpiece plays. While it is open, each area glows softly in the colour of the showpiece it is leaning toward.
- **When it plays:** the winning showpiece plays from the next breakdown, for one stretch of the song (about one phrase). Then the music takes back over. To lock votes 10 seconds early, the show director predicts that breakdown: breakdowns start on phrase boundaries (every 8 or 16 bars), and the AI listening to the song estimates which boundary is next. If it can't predict one within the organizer's maximum wait, the showpiece plays on the phrase boundary at the end of that wait.
- **Locking the vote:** fans can change their vote as often as they like until 10 seconds before the showpiece plays. From then on the vote is final, the result is counted, and every phone gets the showpiece ahead of time so it starts in sync.
- The operator keeps only safety and override controls: blackout, calm mode and tap tempo. What the operator screen shows is still open.

## 7. Reloads and voting

- **Reload or reconnect:** the phone keeps its area and its vote. The server issues a random device id on the first visit, the phone stores it locally, and `hello` sends it back. A reload therefore brings back the same area and the vote already cast, with no new questions. The **Change** button still lets the fan change their area.
- **One vote per phone, no logins:** each device id has one vote per poll. Voting again replaces the earlier vote until the vote locks, 10 seconds before the showpiece plays; after that, votes are final.
  - Limit: without logins this is best effort. Someone who clears the browser's storage or opens a private tab gets a new device id. Blocking by IP is not used, because many phones on mobile data or on the venue Wi-Fi share one address. That is acceptable for the demo.

## 8. Organizer area editor

- Hackstage gets the organizer's area editor: before the show, the organizer draws and names the areas, sets their landmark labels and light delays, and the server sends the layout to phones in `welcome`.
- For the indoor Hackstage room the default layout is the 3×3 grid, editable in the same editor.
- The organizer's settings also hold the vote timer: how often a vote opens, and the longest a result may wait for a breakdown.

## 9. Lost connection: calm glow

- **The beat laptop loses the beat or disconnects:** the show keeps the last tempo for the current bar, then every phone eases into a calm glow, a slow soft fade in the current colour. When the beat comes back, the next pattern starts on a bar line.
- **A fan's phone loses signal:** it keeps playing on its own clock with the last beat grid it knew, then eases into the same calm glow. When it reconnects it resyncs its clock and joins the running effect at its current phase.
- Fans never see a frozen or black screen because of a lost connection. Only blackout cues make the screen black.

## Open questions

- What the operator screen shows.

## Not used

- Bluetooth: there is no Web Bluetooth in iPhone Safari.
- Phones flashing on beats heard by their own microphone: delays differ between phone models.
- The phone's own system clock.
- Separate QR codes per area.
- Ultrasonic cues from the PA: a possible festival backup later, not in scope now.

## Safety

- Strobe is clamped to 2 Hz on the server and the client, and saturated red is never strobed.
- Calm mode shows soft fades only.
