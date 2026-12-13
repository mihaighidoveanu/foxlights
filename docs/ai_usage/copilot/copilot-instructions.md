# FoxLight Project Instructions

We are building FoxLight at HackStage 12–13 Dec 2026. It is a 12-hour in-person
prototype, not a production festival platform.

## Working rules

- Implement only what is listed in `prep/prep/01-build-spec.md`.
- Follow Must -> Should -> Could scope order. Never start a Should or Could while
  any Must is broken on the deployed URL.
- Keep the first implementation simple: one Node process, `ws`, Vite/TypeScript,
  shared in-memory room state, and no database or framework unless a build blocker
  requires it.
- The hackathon deadline and Rules Art. 5.2 take precedence over attractive
  extensions.
- Keep all code readable and explain non-obvious timing, protocol, or safety logic.
- Do not reveal API keys or put secrets in frontend code.
- Do not add real brands, artists, music, likenesses, or personal data.

## Success order

1. QR join, clock sync, and one synchronized cue on public HTTPS.
2. Master view with QR and live client grid.
3. Poll open, vote, live tally, winner, and synchronized wave.
4. Safety, simulator, and share card.
5. AI show director and recap clip.
6. Could-have sponsor/report features only after Milestone D.

## Verification

- Run the smallest relevant test or device check after each module.
- Use `prep/prep/07-test-plan.md` for milestones and failure drills.
- Never claim sync or load results that were not measured.
- Preserve pure, shared effect behavior across fan app, stage grid, and simulator.

