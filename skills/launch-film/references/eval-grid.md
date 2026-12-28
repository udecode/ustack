# Launch Film Evaluation Grid

Split **binary technical QA** from **cold benchmark taste**. Text-only critics (Astra / Opus) CANNOT watch motion or hear audio, so they own **Pass/Fail QA only** and never assign a 1 to 10 film score. Only `gemini-4-neon @high/@xhigh` watching the rendered MP4 side-by-side with audio against 2 to 3 real viral references (`Skyfall`, `Inspicado`, `Bob`, `Linear`, `Claude` for studio films; `@shadcn`/`@uisdk` for raw explainers) assigns the 1 to 10 Launch Score.

## Gate 1: Technical QA (Binary Pass / Fail, Blind Astra Critic)

Reject any cut with one or more real defects (no score given; report Pass or Fail + exact timestamps):

1. Blank frames, flash frames, single-frame layout/color jumps, clipped text, premature caret line wraps, moving diagram labels overlapping text, broken controls, same-frame state-indicator lag (e.g. counter updates before checkbox/mark is readable or switch loses contrast mid-toggle), or sub-60fps stepped card drags/ink strokes lagging behind a 60 fps cursor on 60 fps masters.
2. Faked product UI where real mounted UI was promised, visible dev chrome (`nextjs-portal`, debug HUDs, stray toasts), or retired/non-existent API or architecture terms on screen.
3. **Audio & sync (mode-specific):**
   - **Studio (music-scored):** clipping (`> -1.0 dBTP`), loudness off target (`-14.0 LUFS`, `<= -2.0 dBTP`), sample drift (`> 20 ms`), or harsh/broken Foley.
   - **Raw explainer (zero-music dry Foley):** any music bed or noise floor in pauses (gaps must measure `<= -70 dBFS` genuine digital silence), true peak `> -2.0 dBTP`, clipping, inter-export sample drift, or Foley onset lag `> 20 ms`.
4. Verbatim reference slogan/gag knockoff or off-brand closing mark (must match the owner's brand rules, e.g. pure neutral black Plate mark on light ground, rock-steady hold).

## Gate 2: Cold Side-by-Side Launch Score (1 to 10, Lead Neon Video+Audio Watch)

Watch our rendered MP4 back-to-back with top 20k-bookmark reference MP4s in the same format class. Grade cold against real external benchmarks, never against our previous worse cut.

**Pairwise Taste Ranking (Anti-Density-Bias):** When comparing multiple cuts, run a forced pairwise ranking before assigning numbers: pick the single cut that feels most effortless, cohesive, and native on mute and with sound, and call out anything that feels try-hard or reskinned. Reward calm visual harmony over gimmick density.

**Hard ceiling:** Any obvious "agent-made tell" (rigid 2-frame cartoon PNG cutouts sliding in CSS, frozen AI photos with a 3% zoom, flat browser-capture lighting, or soft upscaled DOM text) caps the cut at **`<= 5/10`** automatically.

| Axis | 9 to 10 (Top Benchmark Studio / Explainer) | 5 to 6 (Agent / Indie Demo) | 1 to 4 (Cut / Pivot) |
| --- | --- | --- | --- |
| **1. Hook & Momentum** | Stops a scrolling developer in under 2 s; crisp pace, zero filler frames, instant visual or conceptual tension. | Slow ramp, parked shots, or sluggish transitions. | Static title card or screencast. |
| **2. Story & Taste** | One sharp unifying thesis or memorable developer/human twist; zero feature-soup clutter or cheesy mascots. | Over-explained, cute storybook detour, or weak punchline. | SaaS checklist or reference clone. |
| **3. Craft & Motion Parity** | Studio-grade craft: crisp retina UI, cohesive non-generic visual world (tactile lighting for studio, precision architectural drafting for raw explainers), smooth spring/cursor motion, bold deliberate typography. | Soft DOM zooms, flat CSS slides, cartoon cutouts, Excalidraw clones, or frozen AI slideshows. | Claustrophobic crops, jerky motion, or mismatched assets. |
| **4. Real Product Proof** | Real mounted product UI doing unmistakable, authentic work at clean legible scale across every beat (with live verified op trace in raw explainers). | Real UI works, but cramped or unclear what happened on mute. | Faked UI or unreadable frames. |
| **5. Audio & Close** | Studio: music-first score with natural ending and balanced Foley (`-14.0 LUFS`). Raw explainer: dry surgical Foley synced to the frame with pure silence between beats. Both end on a sparse clean brand lockup. | Generic stock feel, hiss in silence, abrupt ending, or cluttered close. | Clipping, harsh noise, or unwatched master. |

## Stop Rule

- **Ship (master at 60 fps):** Gate 1 **PASS** (zero blockers) AND Gate 2 cold side-by-side score **`>= 8/10`** with zero agent-made tells.
- **Iterate (`v1` to `v3` max):** Send only the Top 3 surgical timestamped fixes (QA + cold visual/audio taste merged) to the same persistent Opus builder thread. Cut or pivot if a cut fails to break `>= 7.5/10` by v2.

## Blind QA Reviewer Output Format (Gate 1, Pass / Fail Only)

```markdown
QA Verdict: PASS | FAIL

Blockers (must be empty to PASS):
- [t=..s / f..] ...

Checks:
- Video & Blank/Flash Scan: ...
- Clipped Text / Continuity / UI Proof: ...
- Closing Brand Mark & Centering: ...
- Audio Meters & Onset Alignment (measured only): ...

Top 3 Surgical Fixes (highest leverage first):
1. [t=..s] ...
2. [t=..s] ...
3. [t=..s] ...
```
