# How Mihai Ghidoveanu worked with Claude on FoxLights

*A history of the AI conversation behind FoxLights, written for the Hackstage 2026 jury.*

This file was written by Claude (Anthropic) from the project's real conversation log: the main project chat, 26 work threads and the project's saved notes, from the evening of 11 December to the morning of 13 December 2026. Mihai's prompts are quoted as he wrote or dictated them. The section on his "prompting mindset" is Claude's reading of how he worked, not his own words. All times are Bucharest time.

---

## 1. The setup: one conversation, many threads

Mihai worked in a single Claude project. It had three layers:

| Layer | What it did |
|---|---|
| **Project chat** | Mihai's single place to talk. A coordinating Claude read each message and either answered it or handed it to a work thread. |
| **Work threads** | Separate Claude sessions, one per piece of work (deck, backend, AI music, deploy, design, bug fixes). They ran in parallel and reported back. Mihai often replied inside a thread to steer it directly. |
| **His Mac** | Some threads worked directly in his local `Foxlight` git checkout, and later in separate git worktrees. They ran tests, local servers and builds there, and used computer use to test the desktop app hands-on. Others worked in the cloud (research, slides, artifacts). |

Shared project notes ("memory") kept decisions across threads: the product name, the git rules, the design rules, which artifacts were current and so on. That way a new thread started from the same state.

**Threads, in order of creation**

| Started | Thread | Purpose |
|---|---|---|
| Thu 11 Dec 18:51 | Demo crowd light effects in HTML | First visual simulation of 1,000 phones voting and lighting up |
| 19:15 | Find real-world crowd phone light shows | Prior art: Wham City Lights, PixMob, CUE, Red Bull Jukebox |
| Sat 12 Dec 08:06 | Pitch the crowd light-show idea at Hackstage | Competitor gaps, refinement options, the pitch deck |
| 09:11 | Build the Foxlight backend | Wi-Fi latency tests, spec.md, TDD backend, REST + push interface, merges |
| 12:11 | Demo the fan and organizer app views | Clickable two-tab demo of the user workflow |
| 14:11 | Deploy Foxlight for phone testing | Railway hosting, production and dev environments |
| 15:23 | Choose how the laptop reads the music | Research and build of the AI "ear" (beat, mood, picks) |
| 16:08 | Choose models for mood and showpiece picks | Cheap and commercial model options (Essentia, Gemini, CLAP) |
| 16:30 | Show AI music predictions live | HTML visualiser of the AI's predictions as a song plays |
| 19:18 | Deploy main to Railway production | Fresh production deploy and auto-deploy on push |
| 20:54 | Integrate AI music into the live app | Merge the AI branch into the live app, the Ear desktop app |
| 22:18 | Redesign the organizer screen | Phone preview, QR, vote controls, pattern designer |
| Sun 13 Dec 00:25 | Let brands add their own patterns | Brand showpieces and the crowd pattern editor |
| 00:25 | Auto-assign fans to venue areas | Location sensing, venue outline drawing, automatic grid |
| 00:47 | Create the FoxLights style mood board | Visual identity, anti-AI-look rules, brand interview, fox mascot |
| 01:26 | Speed up the AI music model | Why the AI was slow on his laptop, lighter engine |
| 01:53 | Restyle the app / the pitch deck with the mood board | Two parallel restyles |
| 02:03 | Add organizer overview of all stages | Key-only login, all-stages dashboard, rename to FoxLights |
| 02:27 | Fix venue map and screen bugs | Bug batch in `fix/...` worktrees, then the main build thread until morning |
| 02:28 | Estimate FoxLights running costs | Cloud cost per show, minimum laptop, cost slide |
| 02:31 | Move app to foxlights address / Plan Hackstage credits | New production URL; plan-only read of the rules on credits and AI disclosure |
| 02:33 | Find competitor apps to try free | Which rival apps still exist and can be tried |
| 03:21 | Refresh the app demo to today's FoxLights | Demo artifact in the new design with current features |
| 06:06 | Write AI usage history for the jury | This file |

At the busiest point, Sunday between 00:25 and 02:35, ten threads were running at once while Mihai tested on localhost and in the browser.

---

## 2. Timeline of continuity

Each phase lists what Mihai asked for, what came out, and what went wrong.

### Phase 0: Understand the idea first (Thu 11 Dec, evening)

- **18:38.** Mihai pasted an idea, "Audience-Driven Crowd Pixel / Light-Show Controller", and asked:
  > "first explain the idea to me in a clear workflow for the user. After I understand it, i will go to refining this idea from a business and a technical applicability point of view."
- **18:39 to 19:17.** He asked for an HTML demo of the crowd effects, then for controls to make it *worse*: "choose higher errors and control number of people and non-uniformity of distribution to explore how a non-ideal scenario looks like". Then he asked for written reports of real crowd light shows.
- **Result.** A simulation with a scenario panel (crowd size, uneven crowd, clock error, missed cues), and a list of precedents.

### Phase 1: Refine the idea before building (Sat 12 Dec, 08:06 to 12:45; the build window opened at 10:00)

- **08:06.** He asked for the pitch, but research had to come first:
  > "Before writing the presentation, research these competitors and figure out the pains [...] Ask me questions to validate your changes and refinements to our idea before deciding on it. Present me with options, reasoning for each and context that enables me to make the right decision."
- Claude found the gap: every competitor solved only half of it, either an app, hardware wristbands, or a vote nobody sees. Mihai picked the boldest demo (the whole room, jury included, scans and lights up), with a fallback ladder.
- **He checked a claim at once.** "About mandatory AI, where in the rules is it mentioned?" The answer: it is in the home-page FAQ, not in the rules page.
- **09:10 to 09:13. Wi-Fi tests on the real venue network.** Claude measured latency from his Mac. Getting internet and venue Wi-Fi at the same time took several attempts. Samsung USB tethering doesn't work on a Mac, and Claude advised against installing an unmaintained driver. iPhone USB worked in the end.
- **10:39. He caught a flaw in Claude's own explainer:** "the scheduled version looks like a ripple, too". The bug was in the simulator's slow-motion zoom, not in the idea, and it was fixed.
- **11:07. A standing rule for the whole project:**
  > "when we're deciding things about the idea and the overall direction, I don't want you to be technical. Keep the numbers aside and focus on the user experience"

  This was saved as a project instruction, so every later thread followed it.
- **11:25 to 11:41. Product decisions, one question at a time.** He questioned each option until it fit real venues:
  - Operator tapping the tempo? "Is the show's operator setting the tempo really practical [...] Consider both sides and present the options."
  - DJ gear only? "Option 1 doesn't work for other bands that are not DJs, and I don't like that."
  - **Decided:** a "booth laptop" at the sound desk listens to the live mix. Fans are placed by phone location, with a map fallback.
  - "I see that you're having conflicting ideas. Let's define a clear workflow with primary and fallback." This gave one QR code for the venue, then phone location, then a landmark map, then skip.
- **11:43 to 12:10. Writing the spec.** He asked for `spec.md`, then for an executive summary because "The spec file is quite technical". He then wrote his own 7-point summary and asked whether the spec added anything essential.
- **12:38 to 12:45. What the crowd votes on.**
  > "I think that the option that the voters choose should be much better than the general synchronizing created by the music."

  This became the core of the product. The music runs the everyday show, and the vote unlocks a *showpiece* (Fireworks, Ocean, Lighters). The laptop listens about 10 seconds first, so it offers showpieces that fit the song.

### Phase 2: First code, tests first, in parallel (Sat 12 Dec, 13:06 to 15:20)

- **13:06. A single dense prompt kicked off the build in parallel.** Name it Foxlight, update the deck, pull the cofounder's front-end branch, and:
  > "I want you to use test-driven development approach. Make the tests first for the functional requirements [...] focus on the first deliverable, which is phones syncing to a predetermined beat [...] It's better to run it in background if possible, so we can do the research in parallel."
- **Result.** Within minutes, phones pulsed together on a server beat, with all tests passing.
- **13:12.** "make vote offer only two of them". This gave the AI a real choice: it offers the 2 showpieces of 3 that fit the song.
- **13:21 to 13:41. Working alongside a human cofounder.**
  > "Without changing the frontend, decide on the interface from backend to frontend. i want me and my cofounder to be able to work in parallel"

  This produced a REST contract (`openapi.yaml`) plus a live push channel. The cofounder's code was merged in without changes.
- **Git control.** Mihai told Claude to hold pushes until he says push. **Miss:** two commits had already been pushed a minute before the rule arrived. Claude said so and offered to take them back. The rule became "push immediately when I say push, otherwise commit locally".
- **14:10 to 14:47. Deploy to test on real phones.** "in another session identify how i can test the application from our phones [...] ask me to unblock you when it is needed". Railway went live at 14:47 after he created an account and approved a sign-in. **Miss:** the session on his Mac kept dropping when the Mac slept or the app restarted, so the deploy stalled several times.

### Phase 3: The AI ear (Sat 12 Dec, 15:23 to 20:18)

- **15:23.** His prompt for every research task:
  > "Find viable options, show me the trade-offs, from a user's perspective, and give me decision context before asking for a decision from me"
- He chose "AI everywhere". Before any download he stopped: "How big is the model and where it is from? Let's talk about it before you implement". He chose **Beat This!** (JKU Linz, MIT licence) for the beat.
- **16:08 to 16:12. Model choice, licence first.** "find commercial models that we can use". Claude recommended Gemini Flash-Lite, and he said go.
- **16:55. A measured failure.** Gemini took close to a minute per answer, and it made sad, dark and romantic songs all look like the same pastel. It was dropped.
- **16:58. He reopened a decision he had just made:** "Are you sure that these options are enough [...] what will the decisions be made on?" Claude then flagged that Essentia's mood models are non-commercial. That led to **CLAP**, an offline mood model that is fine for commercial use. Its answers come almost instantly, and in tests it told joyful, dark and tender songs apart.
- **16:30 to 19:12. An HTML visualiser** showing each AI component's prediction as a song plays. It then became a live tool with a crowd simulation, a soft glow while the AI listens, and an animated vote. Mihai named it "FoxLights - Admin view".
- **Miss.** The visualiser pages carry the songs inside them and were too big to copy to his Mac from the cloud. They were rebuilt on the Mac instead.
- **19:17.** He wrote the three problems FoxLights solves in his own words. They became the core of the pitch.

### Phase 4: Join the AI to the live app (Sat 12 Dec, 20:51 to Sun 00:27)

- **20:51.** First "can you work in git worktrees so the current folder does not get impacted?"
- **20:54. A merge instruction that sets who owns what:**
  > "assign authority to the code that is on the main branch for things like front end [...] and back end [...] and assign the authority regarding the AI service for the AI music processing branch [...] with as little impact to the current code as possible."
- **21:38 to 22:14. Architecture by talking it through.** "Let's brainstorm together." The organizer screen moved to the server, and the sound-desk laptop became a listening box. Then the "Ear" desktop app came out of a series of short constraints:
  - "an app window would be better suited [...] not close by mistake when closing the browser"
  - "resilient to network failures or audio cables out and in, auto-fix [...] only ask for input from user when really needed"
  - "Keep health status only for the things that can fail and require a user's action."
  - "if AI is too slow, the user may be able to upgrade the laptop [...] a yellow color for Digital processing can be useful"
  - **"wait, let's plan it first."** He stopped a build that had already started, to agree on the cross-platform plan.
- **22:54.** The Ear Mac app worked: Electron, with the AI packaged inside.
- **23:24. Miss.** He installed it and the settings kept resetting. He asked Claude to "Use computer use to test it". A hands-on test on his Mac found that settings were being wiped every 10 seconds, and fixed it.
- **00:17 to 00:27.** Everything merged to main and the live site updated. Then: "delete all current threads and start fresh."

### Phase 5: Brands, venues and design, run as parallel streams (Sun 13 Dec, 00:25 to 02:00)

- **Two threads, each in its own worktree:** brand patterns, and venue location sensing.
- **Miss (a vague word).** "Patterns" was first built as simple colour showpieces for brands. Mihai: "What i mean by patterns is creating patterns on a grid, like fireworks or wave." He then gave a precise design:
  > "display the grid that is possible given the area size divided by the maximum number of distance that is discriminatable using location services [...] record movements with the mouse by clicking and dragging [...] stack them or add them in a sequence."
- **Simplifying for organizers.** "draw a polygon to surround the concert area [...] the breakdown into grids will be made automatically". Fans only ever see a simple 3×3 map.
- **Brand names.** He asked for parody names and "similar colors, not the exact colors, to avoid breaking copyrights". The public demo later switched to fully made-up brands.
- **Design. Miss, then a recovery.** The first mood board ("Night glow", cyan glow on dark blue) got this from him: "It feels too AI sloppy to me. Can you find AI skills on the web that promise beautiful web design that does not look like AI". Claude redid it as **"Gig poster"**, following published anti-AI-look rules, and Mihai liked it. He then had Claude **interview him** about the brand's personality ("the stagehand who makes the magic happen", "loyal guide who is also a party fox"). The fox went through three redraws: "rounder and cuter", then "more hyped and energetic than cute", then "The face of the fox looks a bit like a perv. do something about it".
- **01:26.** "research why the AI model goes slow on my laptop". The answer was that the AI is fast enough, but slows down when other apps are busy. He switched to the lighter engine only after asking "is it safe [...] how much performance do we lose?"

### Phase 6: Bug sweep, shipping, pitch polish (Sun 13 Dec, 02:27 to 05:55)

- **02:27. A bug list with process rules.** "split into git worktrees where possible with 'fix/...' names [...] You can merge related bugs [...] under the same worktree." Six bugs were fixed in parallel.
- **02:28 to 02:33. Three side quests fanned out:** running costs on AWS with a deck slide, the new production URL, a **plan-only** read of the rules ("Do not modify anything in this second thread, just plan"), and competitor apps to try.
- **03:01 to 03:35. CI installers.** "is github ci done for both mac and windows? it should be". **Miss:** the CI builds had been failing, and his Intel Mac could not open the Apple Silicon build (a crossed-out icon). Result: "I want all 3 installers to be run every time." Every push now builds Mac Apple Silicon, Mac Intel and Windows.
- **03:35 to 03:44. Miss (a vague word, twice).** He asked for phones shown as points, not squares. The first fix put one point per square. He pointed to the example he meant: "look at how the main's commits from 10 hours ago showed points and how the visualiser tool in this repo shows points. each point is a phone." The second fix was right.
- **03:48 to 04:51. Demo data.** `debug=true` fills two stages with simulated phones (he set the exact counts, 726 and 2,517), each stage with its own song and colour, and Lighters on a schedule.
- **04:36.** "why not fix it on localhost? isn't it faster?" After that, fixes were tested locally before going to dev.
- **04:39. A safety rule turned into code:**
  > "Given that the photosensitive numbers you described earlier, add that threshold as applicable to the frequencies coming from AI and skip the beat if necessary [...] After you do this, turn Calm mode 'off' by default."
- **Miss.** The venues he had drawn on dev were lost when the server restarted, because they were only kept in memory. Claude said so and asked him to redraw them.
- **05:23 to 05:40.** "i am having delays when i call for a vote from the admin view. debug it". A called vote now reaches phones at once and plays its winner 25 seconds after he presses. Everything was pushed to main and the live site.
- **05:46 to 05:55.** README, SETUP.md, the pitch PDF, and the three installers rebuilt.

---

## 3. Mihai's prompting mindset (as Claude read it)

**1. Understand first, then decide, then build.** His first prompt asked to *understand* before refining. Research prompts almost always ended with "show me the trade-offs [...] give me decision context before asking for a decision". Claude was used to widen the options, and Mihai kept every product decision for himself.

**2. User experience over numbers for direction, precision for the build.** He made "no numbers, focus on the user experience" a standing rule for direction choices. For implementation he gave exact values: 25 seconds to the winner, 726 phones, 30 metre squares, three installers.

**3. Distrust, then verify.** He kept asking for proof: "does it really work in practice?", "It is an uneven network in our case", "Are you sure that these options are enough?", "is it safe [...] how much performance do we lose?". Twice this caught real problems: the simulator ripple, and Gemini being too slow and too vague.

**4. Check the rules before acting.** He asked where AI is mandatory, whether a partner's brandbook may be used ("before following Nibiru's style, please check hackstage.ai's rules"), for licences that allow commercial use, and for parody or invented brands. He ran a plan-only thread for credits and AI disclosure.

**5. Parallel by default, isolated by design.** He used separate threads for independent work, worktrees so they didn't collide, `fix/...` branches with related bugs grouped, and "run it in background so we can do the research in parallel". He switched isolation off when it slowed his own testing, and back on for bug fixes.

**6. Keep a hand on irreversible steps.** Pushes, merges to main and deploys only happened when he said so. Once he said "push", there were no more confirmations. He set and changed these rules himself as the night went on.

**7. Short, steering follow-ups.** After a long opening prompt, most of his messages were one line: "make vote offer only two of them", "push it", "too large, i want each problem to span only one row", "wait, let's plan it first". He steered by reacting to what he saw.

**8. Taste as a hard requirement.** He rejected design that looked AI-made, and asked Claude to find and apply published anti-AI-look rules rather than guess. The brand came from an interview with him, not from a template.

**9. Reliability and safety as product features.** Calm glow when the connection drops, self-healing for the Ear app, health lights only for things a human must fix, and a flash limit for people sensitive to light. These all came from his prompts, not from Claude's defaults.

---

## 4. What worked, and why

| Outcome | What in the prompting made it work |
|---|---|
| A clear product core by Saturday noon (the music runs the show, the crowd votes for a showpiece) | Options and trade-offs before each decision, and the "no numbers" rule kept the discussion on fans |
| A backend with tests from the first hour, and a stable contract with the cofounder | Explicit TDD instruction, and "decide on the interface [...] without changing the frontend" |
| AI that runs offline, quickly and with commercial licences (Beat This! and CLAP) | He questioned the first choice and asked for licence checks, so Gemini was tested and dropped within an hour |
| Live site, dev site, and auto-deploy on push | A dedicated deploy thread, with clear "ask me to unblock you" boundaries |
| Three desktop installers built by CI on every push | "it should be": he expected automation and checked for it |
| A design that does not look AI-made | He rejected the first board and pointed Claude to external design rules |
| Many features in one night without collisions | Threads plus worktrees plus grouped fix branches |

## 5. What went wrong, and what it taught

| Miss | Cause | What changed |
|---|---|---|
| His prep folder went to the Trash when he asked to "remove the existing files" | A destructive step read literally | Restored at once; afterwards Claude listed files before any deletion |
| Two commits pushed just before "hold pushes" arrived | Timing between his message and work already running | The push rule was saved to project memory |
| The deploy and the Mac session stalled several times, and he had to ask "are you working on something?" | The Mac slept or the remote session dropped, and progress was hard to see | Shorter checkpoints, and the thread said when it was waiting on the Mac |
| The latency simulator showed a ripple even for scheduled cues | A slow-motion scaling bug in Claude's own visual | He spotted it by looking; it was fixed and explained |
| Gemini mood AI: about a minute per answer, and all sad songs looked alike | The model was chosen on paper before testing | Test first on 10 songs, then build; replaced by CLAP |
| "Patterns" built as simple colour showpieces | A word that meant more to him than to Claude | He described the grid-drawing editor exactly |
| Phones shown as one point per square, not one dot per phone | Same kind of vague word, twice | He pointed to an existing screen as the reference |
| The first mood board looked AI-made | A generic "night glow" choice | Redone from named anti-AI-look rules |
| Ear app settings reset every 10 seconds | Not tested as a real user would | Hands-on testing with computer use on his Mac |
| Intel Mac could not open the installer | CI built for Apple Silicon only | All three platforms built on every push |
| Venues drawn on dev were lost on restart | Kept only in memory | Flagged honestly; his venues become built-ins |
| A wrong answer about how calm mode behaves | Claude answered from memory, not from the code | Corrected in the next message after checking |

**Smaller lessons.** Dictated prompts sometimes carried transcription slips ("fit/AI-integration", "Twitter thread", "float" for "vote"). Claude stated which reading it chose and went on, and Mihai corrected when needed. Where a word could mean two things, he got the best results by pointing at something that already existed ("like the visualiser", "like main's commits from 10 hours ago").

---

## 6. In one paragraph

Mihai used Claude as a team of parallel specialists with himself as product owner. He opened each area with a long, goal-setting prompt that asked for research, options and trade-offs. He made every direction call himself in user-experience terms, and then steered with short corrections while testing the result live. His habits of questioning claims, checking rules and licences, and keeping control of irreversible steps prevented the costly mistakes. Most of the misses came from vague words and from work he could not see while it ran, and he fixed both by pointing to concrete examples and asking for local, visible checks.
