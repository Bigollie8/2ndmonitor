# Companion performance: baseline and verification plan

22 December 2026. Branch `perf/companion`, cut from `viz/next-level` at `335db76`.

The rebuilt visualizers are WebGL2 scenes with HDR bloom. The hub runs on a second monitor beside
a game, so the question is not "does the visualizer hold 60 fps" but "what does it take from the
game". This file says what is measured today, how each change on this branch will be measured
before and after, and what cannot be measured yet.

## What is known before any change

| Fact | Kind of evidence |
|---|---|
| Each rebuilt visualizer takes 0.7 to 4.1 ms a frame, alone, at 1920x1080, display scale 1, headless Chrome, RTX 5070 Ti (`_integration.md`: median 1.9 ms over 60) | Measured, one condition only |
| The same code read 2 to 3 times slower when other work shared the card | Measured (builders' handoffs) |
| Per-visualizer GPU budgets are 5 to 9 ms; the governor lowers resolution to half at most and never lowers frame rate | Read from the code |
| Most 3D bundles draw into a 4x multisampled 16-bit target: about 56 bytes a pixel | Read from the code; the megabyte figures are arithmetic |
| No host limit on canvas pixels: a 3840x2160 monitor at 100% scaling gives 8.3 million pixels in Balanced | Read from the code |
| Game mode's "ease" halves the frame rate and cuts no pixels in Balanced | Read from the code |
| Five simulations do more work per frame as frames get longer (inkdrop, koipond, smoke, particles, murmuration) | Read from the code |
| Idle host process 23% of a core with a per-app audio source, 4% with the September fix | Measured in September on 0.9.15; that fix never shipped |
| Cost on integrated graphics, at 4K, beside a game; video memory in use; frame pacing in the app | **Not measured anywhere** |

## Three ways to measure

**1. The capture lab, no app (`scripts/viz-lab/shoot.mjs`).** One visualizer, fixed test song,
simulated clock, so runs are repeatable.
- Cost: `shoot.mjs <id> --perf` runs alone on the card and reports median and 95th-percentile
  milliseconds per frame at 1920x1080. `--dpr 2` makes the canvas 3840x2160. `--from <folder>`
  times an older copy of the bundle, which is how "before" is taken: write
  `git show <base>:bundles/<id>/main.js` and its manifest into a scratch folder.
- Picture: `shoot.mjs <id> --size 1920x1080 --at <second> --out <file>` for a still, then
  `node scripts/perf-baseline/diff-stills.mjs before.png after.png`. A change that claims to
  leave the picture alone must match within the tool's limits at every listed moment.
- Limits: a fast desktop card, no game, no real music, 60 fps only. It cannot show what the host
  does (pixel budget, frame-rate caps, pausing).

**2. The running app, from outside (`scripts/perf-baseline/sample-hub.ps1`).** Windows
performance counters for the hub's whole process tree: CPU as percent of one core, working set,
GPU "3D" utilisation, dedicated video memory, and the GPU share of one named other program.
Read-only, no installs.
- `pwsh scripts/perf-baseline/sample-hub.ps1 -Label <name> -Seconds 120 [-Beside <process>]`
- Limits: utilisation is a share of time, not frame pacing. It does not see the game's frame rate.

**3. The running app, from inside (perf debug HUD and its session log).** This branch adds, per
visualizer surface: time in the bundle's frame handler, the bundle's own GPU time and quality
level when it reports them, canvas pixels and achieved frames per second.
- Limits: GPU time appears only if WebView2 exposes the timer-query extension inside the
  sandboxed frame. **Whether it does is unknown; the first native run answers it.**

## Rules for every run

- One GPU job at a time. No lab run while another session is capturing, and none while the
  sampler shows the card busy. (During preparation on 22 December the card read 70 to 87% busy
  with other work, so nothing was timed.)
- Same layout, visualizer, theme, track and volume for a before/after pair. Record the WebView2
  version, monitor resolution, Windows scaling and performance mode with each run.
- Three repeats; report the median of medians and the spread. A difference smaller than the
  spread is reported as "no measurable change".
- "Before" is always taken on the same day, on the same machine state, as "after".

## The scenarios (native app)

Visualizers: the audit's heaviest (koipond, smoke, musicbox, murmuration, fireplace, circuit,
meteors, rainstorm, splitmirror, ferrofluid, dna, liquid, shaderlab, bounce, lasers) and three
controls (hub closed; hub with the visualizer paused; one light visualizer such as spectrogram).

| # | Scenario | Sampler | What it answers |
|---|---|---|---|
| 1 | Loud music, Balanced, 1920x1080 at 100%, 2 minutes | alone | the everyday cost |
| 2 | Same on a 3840x2160 monitor at 150% and at 100% | alone | what the pixel budget buys |
| 3 | Same beside a GPU-bound benchmark, game mode off / ease / pause | `-Beside` | what the game loses, and what ease returns |
| 4 | Silence for 3 minutes; paused; minimised; locked | alone | that idle states cost nothing |
| 5 | Covered by a maximised window; another tile opened large over it | alone | covered-but-drawing waste |
| 6 | Gallery open on a shelf of heavy visualizers | alone | several live contexts |
| 7 | 50 visualizer switches, then 2 hours on one | alone | video memory returns and does not creep |

## Provisional pass marks

These are proposals until the first baseline exists; the budgets in
`app/src/state/vizBudget.ts` are provisional for the same reason.

| Measure | Proposed limit |
|---|---|
| Game average frame rate with ease on | within 3% of hub-closed; 1% lows within 5% |
| Visualizer GPU time per frame | No mode sends a GPU-time budget yet (candidates: 6 ms Balanced, 3 ms ease or Battery). Setting one waits for the governor question below |
| Canvas pixels | at most 3.7 million Balanced, 2.1 million ease or Battery |
| Video memory per visualizer | at most 150 MB at 1080p; back to baseline within 10 s of a switch; no growth over 50 switches |
| Idle | no frames when minimised, locked or paused; GPU near zero after 10 s of silence |
| Bundle script time | under 0.5 ms a frame |

## How each change on this branch is verified

| Change | Automated | Before/after measurement | Picture check |
|---|---|---|---|
| Host pixel budget | unit tests on `frameResolution` | lab `--perf` at the canvas sizes with and without the budget (`--dpr 2` against `--dpr 1.33` and `--dpr 1`); scenario 2 | stills at the budgeted size beside full size, by eye: softness is expected, artefacts are not |
| Cost hint and governor change | differential tests: with no hint the patched governor decides exactly as the original | session log: GPU ms and level settle under the hinted budget; scenario 3 | stills at the level the hint forces |
| Game ease lowers budgets | unit tests | scenario 3 | none needed |
| Gallery previews at 30 fps; pause under an enlarged tile | unit tests | scenarios 5 and 6 | none needed |
| Draw-order and wasted-work fixes (per bundle) | bundle tests, `node --check` | lab `--perf` before and after, three repeats, at `--dpr 1` and `--dpr 2` | `diff-stills` at the moments each bundle's note lists; must match |
| Simulation step changes (inkdrop, smoke, particles, murmuration) | stepping tables at 60 and 30 fps in each bundle's note | lab timing at 60 fps (must not change) and at 30 fps (needs a lab option that does not exist yet) | stills at 60 fps must match. At 30 fps a still is not enough: record the same passage as a **motion sequence** from the baseline and from the branch and compare them side by side. **Any visibly different result is held back**, not accepted |
| Governor follows the host's hint (level floor; a budget if one is ever sent) | `scripts/viz-perf/` tests: with no hint it decides exactly as the original over whole random sequences | session log: level and GPU time per visualizer; **level changes per ten minutes** on a card near its budget | stills at the level the floor forces |
| Frame pacing candidate (branch `perf/companion-pacing`, **not for integration yet**): the deadline never falls more than one interval behind and never restarts | `app/src/state/vizGate.test.ts`: simulated ticks at ten display/cap pairs near the cap, 75 to 240 Hz above it, idle stages, stalls, cap changes, pause, quiet and owed redraws, each checked against the unavoidable loss and against a frozen copy of the original | session log draw rates and `answered` counts on a real 60 Hz and a real 144 Hz monitor in Balanced, original against candidate | a motion comparison on a real display: it changes pacing for every visualizer |
| Per-bundle cost in the HUD | unit tests | it is the instrument, not a saving | none |

Per-bundle notes with the exact stills to take are in `docs/performance/2026-12-companion/bundles/`.

## Held, withdrawn and open after review

Every edit on the branch was reviewed by a second agent that had not written it. None has been drawn on a graphics card.

- **Koi pond: withdrawn.** Its step change could make the wave simulation grow without limit when frame times alternate. The original is restored; see its note.
- **Murmuration: reduced** to a one-line threshold change, so no pass is longer than the original's longest.
- **Smoke: open.** The review doubts the curl strength under loud treble at 30 fps (the port used strength 7.8; the bundle reaches 11). Decided by the 30 fps motion comparison, with treble-heavy music.
- **Ink drop, Particles: open only as far as the 30 fps motion comparison.**
- **Cassette: one tight margin.** Its meter glass is now drawn before the plates. On tiles of about 2.85:1 and wider, at full yaw, capture the outer edges of both meters.
- **Ferrofluid: open below full quality.** The lower-density mesh used from level 2 may blunt or shimmer spike tips during a snare.
- **Fountain: shader edits uncompiled.** Capture it first.
- **Governor oscillation: reproduced in a model, not fixed, not measured.** `scripts/viz-perf/governor-open-problem.test.mjs` shows the original governor changing level for as long as it runs when one step saves more than half the cost. A fix that remembered failed raises was written and then **held** after an independent review reproduced it leaving quality one to three levels low where the original recovers (`scripts/viz-perf/held/README.md`, with the counterexamples). The tool installs the host-hint block only, which decides exactly as the original when there is no hint. The model is the governor's code driven by made-up costs: whether any real bundle has such a step is unknown.
- **Held with it: anti-aliasing by governor level in valves, ferrofluid, radial and cassette**, and ferrofluid's lower-density mesh. They are off this branch and on `perf/companion-held`. The rebuilt bundles that already change anti-aliasing by level are untouched; they carry the same unmeasured risk today.
- **Held with it: a GPU-time budget from the host.** Every mode sends 0. Battery and easing still send a best-allowed level of 2 and the pixel limit, neither of which can move by itself.
- **The best-allowed level reaches no bundle yet.** Bundles read the hint only once the governor block that understands it is installed in them, and the tool that does that has not been applied. On this branch Battery and easing therefore act through the pixel limit, the pixel ratio and the frame cap alone, and the log's `gpuMs`, `level` and `scale` stay empty for every bundle. Sending no budget also does not hold a bundle's governor still: each still moves on its own 5 to 9 ms budget, as it always has, so the oscillation above is neither caused nor prevented by anything on this branch.
- **Frame pacing: a candidate, on branch `perf/companion-pacing` only.** `perf/companion`, the branch meant for integration, carries the shipped pacing. In a simulation the shipped pacing refuses frames when the cap equals the display rate and tick times wobble (a 60 cap on a 59.94 Hz display lost a mean of 97 frames in 1,200). A first fix (1 ms of slack, `6cb02f0`) cured that and made displays slightly above the cap worse, which a review reproduced. The candidate (`508babc`) keeps the deadline at most one interval behind and never restarts the cadence: 0.4 to 3 frames lost per 1,200 across 59.94 to 60.1 Hz, against 3 to 97. A second review accepted that and reproduced what it costs: with frequent hitches frames are spaced less evenly (at 144 Hz with a 60 cap, 24 to 26 gaps under half an interval in 20 s against 4 to 6), a frame is made up soon after a stall, and a slow bundle runs faster (an 18 ms bundle at 55.6 fps instead of 51 to 52) with 5 to 7 ms more delay, which is more work beside a game. Every difference from the shipped rule is pinned by a test and listed in `docs/performance/2026-12-companion/pacing-candidate.md`. **All of it is simulated ticks, not a display**, and one design question is open there. It is not to be integrated before it has been watched on real monitors.
- **Reading the cost log.** `fps` is frames the bundle acknowledged per second (merged frames count once) over a row in which it drew steadily and throughout; `ms` is time in the bundle's script and not GPU time; `gpuMs`, `level` and `scale` are empty until bundles report them. A row has a rate only if the interval was at least half a second, at least three pictures were answered, no more than 10% of it was silent, and its pieces (at least half a second each) do not differ by more than 15%; so a row in which the rate changed, as when easing arrives, is `partial` and not an average of two rates. A row is `stalled` when frames were sent and not answered; a surface that was sent nothing reads `idle`. The HUD shows the newest log row, so the two agree. **Count partial and stalled rows in every comparison**: one 300 ms hitch removes that row's rate, so discarding them hides exactly the bad moments. Known limits: a regular stutter is a true lower rate and is not flagged (every third picture skipped at 60 reads 40); irregular stutter is flagged only sometimes; a change lasting about 100 ms goes unflagged; a rate of 1 fps or slower is always partial; `stalled` also covers loading; if the app itself sends nothing for over a second, that is not counted as a visualizer stall (see `longTasks`); with more than eight active surfaces rows are cut and `vizCut` says how many. The rules were tested on made-up event streams, not on a running app.
- **Whether the GPU timer exists inside the WebView2 sandbox: unknown.** It decides which governor path runs and whether a host budget has any effect.
- **Balanced's pixel limit also reduces 2560x1600 (about 10%) and 3440x1440 (about 26%) monitors at 100% scaling.** Only 1080p and 1440p are promised unchanged. Confirm this is wanted.
- **Uncapped mode has no frame-rate ceiling** (the unshipped September work added 120). Left as it is: it changes what the mode means.

## The cost log is not yet fit for before/after comparison

A fourth independent review (22 December, made-up event streams, its own probes) found that
the per-row labels can still mislead. None of this is fixed. Until it is, use the log to look
at a run, not to compare two runs, and read `sent` and `answered` rather than the labels.

1. **A broken bundle logs a perfect rate.** A bundle whose code fails to load, or throws every
   frame, still answers each frame, so its row reads about 60 a second with `ms=0`. "Answered"
   does not mean "drawn". (Reasoned from the sandbox runtime, not run.)
2. **The same stutter is labelled differently at different caps.** A skipped picture at 30 fps
   or below makes the row `partial`; at 60 it reads as a lower rate. A 60-against-30 comparison
   therefore shows more bad rows at 30 for the same fault. The sentence above that a regular
   stutter "is a true lower rate and is not flagged" is only true at 60 and above.
3. **With nine or more active surfaces, stalled rows are cut before steady ones**, and
   `vizCut` does not say which kind was lost.
4. **A hitch across a row boundary can vanish.** A 380 ms freeze straddling the tick gave two
   clean rows; 600 and 900 ms freezes centred on it read `partial`, never `stalled`. So "one
   300 ms hitch removes that row's rate" is false for some offsets.
5. **Hiding or restoring a surface can add a `stalled` row**, and so can the app's own thread
   blocking for 1.5 s with an answer queued, which contradicts the sentence above.
6. **Averages of two rates still read clean** when the rate alternates every 100 to 300 ms
   (60 and 30 read 44.5 to 46.5), for small changes (60 to 54 is never flagged) and at the
   end of a short row.
7. **The row's length is not recorded**, so `sent` and `answered` cannot be turned into rates
   for a first row or a throttled one.
8. **A held picture that is redrawn now and then reads `partial`**, so counting partial rows
   counts resizes and theme changes as bad moments.
9. Smaller: a 1 fps bundle reads `stalled`, not partial; the HUD lists rows the log cut; a
   removed surface's last interval is never logged; a bundle name starting with `-`, `+` or
   `@` could be read as a formula by a spreadsheet; two sentences in the export's notes are
   untrue.

Each review round has found new cases, because the labels are guesses from timing. The better
fix is probably to log plain facts per row (its length, frames sent and answered, the longest
wait without clipping, the fastest and slowest stretch, and whether the bundle reported an
error) and leave the judging to whoever compares two runs, rather than to add more rules.

## Pending for a safe idle window

None of this was done during preparation, because the PC was in use and short of disk (C: about 97% full).

1. A clean full run after every edit is in and the branch is reconciled with the rebuild's final branch: `npx tsc -b`, `npm test`, `node --test scripts/viz-perf/ scripts/perf-baseline/diff-stills.test.mjs`, `npm run build`, `bundles.mjs build` and `bundles:seed`.
2. `npm run test:sandbox` (it launches Edge): the sandbox runtime changed, though no capability was added.
3. Rust: nothing native was compiled. `cargo test --offline` from `app/src-tauri` with `CARGO_PROFILE_DEV_DEBUG=0` and `CARGO_INCREMENTAL=0`, first for this branch, then for `perf/companion-audio` (see `native-audio-port.md` there). Expect several GB of build output.
4. Lab captures and timings, one at a time, only after the rebuild's coordinator hands off. For the simulation changes this includes motion sequences at 30 fps against the baseline.
5. A native run of scenarios 1 to 7.

## What this plan cannot measure yet

- **The game's own frame rate and frame pacing.** No frame-capture tool is installed and none may
  be installed in this pass. Use a benchmark that prints its own average and 1% lows, or approve a
  tool later.
- **Integrated graphics.** No such Windows machine is identified. The Mac mini must not run a GUI.
- **Real music.** The lab's song is synthetic; scenarios 1 to 7 use a real track.
- **Anything in the native app until a build is run.** The branch has never been launched; the
  owner's installed app shares its identifier, so a test build needs theirs closed first.
- **Lab timing at 30 fps, and with a cost hint.** Both need small additions to the lab, which
  belongs to the rebuild's coordinator until its handoff.
