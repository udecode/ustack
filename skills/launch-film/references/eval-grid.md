# Launch Film Evaluation Grid

Score every cut muted at **390 px phone width** against the fresh studio references pulled for this run, then pair that review with the lead model's full-audio watch.

## How This Grid Evolves

Keep the 6 core axes stable so `v1`, `v2`, and `v3` scores stay comparable. On every new launch run, pull 2 to 3 fresh flagship launches from the last 60 to 90 days via `scripts/fetch-ref.mjs` and compare them against the **Live Benchmark Anchors** below. When fresh launches raise the bar (faster hook, tighter mobile crop, new cut grammar, or stronger thread structure), update the calibration notes for that run and refresh the anchors table when a shift repeats across launches.

## 6 Axes (Score 1 to 10 Each)

| Axis | 9 to 10 (Studio Launch) | 5 to 6 (Polished Dev Demo) | 1 to 4 (Cut / Pivot) |
| --- | --- | --- | --- |
| **1. Hook & Zero-Context Read (0 to 3 s)** | Visual arrest in the first second; keeps the product/logo out of the first 2 s and opens a question a muted scroller reads immediately without copy. | Clean opening frame, slow ramp, or title card that requires patience before anything happens. | Generic SaaS hero, empty chrome, or logo intro before visual interest. |
| **2. One Human Story (2 to 3 beats)** | One memorable non-SaaS scenario with concrete stakes, beats linked by `"but"` / `"therefore"` (never `"and then"`), `2 + 2` withheld punchline, and one-sentence retellability. | Recognizable premise that slips into a mini tour of unrelated controls or over-explains the joke. | Feature montage, pricing slide, or "Meet X" marketing reel. |
| **3. Phone Legibility (390 px muted)** | Focal text, cursor, and proof read effortlessly at 390 px (`>= 24 px` UI, `>= 36 px` headlines at 1080p); tight deliberate crops. | Main action reads, while supporting panels, tabs, badges, or hints shrink into grey noise. | Full-viewport app screencast where text is illegible on mobile. |
| **4. Studio Art & Motion Parity** | Cohesive lighting, palette, and identity; zero motionless stretches `> 0.6 s`; overlapping primary/secondary motion; fast-exit -> cushioned-arrival easing; foreground transitions into pre-positioned scenes; hero fills `60–85%` of frame. | Good art beside start-stop slide pacing, constant easing drift, boxy composites, or busy cursor travel. | Slide-deck fades everywhere, corner-label slop, mismatched styles, static SVG cosplay, or jittery motion. |
| **5. Causality & Real Proof** | Real mounted product UI; visible cause-to-payoff lag `<= 0.5 s` on every beat; every prop pays off on camera. | Real UI works, but a slow pause (`> 1.5 s`) or cluttered frame weakens the payoff. | Faked transitions, continuity errors, clipped text, or unexplained dead air. |
| **6. Audio Mix & First-Click Close** | Original studio score + crisp Foley (`+16.7 ms` after impact), `-14.0 LUFS`, `<= -2.0 dBTP`, intentional silence/ducking, closing lockup matches the linked page's first click (`>= 1.5 s` hold). | Clean loudness with generic timing, buried Foley, or a cluttered closing card. | Clipping (`> -1.0 dBTP`), silent/broken audio, harsh cuts, or abrupt ending. |

## Sev-1 Blockers (Automatic No-Ship)

Reject any cut that triggers one or more Sev-1 blockers, regardless of overall score:

1. Hero proof is illegible at 390 px phone width.
2. Broken causality (`> 1.5 s` dead gap between trigger and payoff) or visible continuity error (blank flash frame, wrong counter, clipped text, broken drag/accept, mismatched object across cut).
3. Faked product UI (static image or SVG cosplay where real mounted UI was promised).
4. Visible dev chrome (`nextjs-portal`, debug HUDs, console toasts, trace pills, build badges).
5. Audio clipping (`> -1.0 dBTP`), harsh brittle high-frequency Foley (`> 7 kHz` static/crinkle bursts), missing audio, or an un-watched master.
6. Unfocused sprawl (`> 3` disconnected ideas without a single causal story) or verbatim reference slogan/gag knockoff that makes the film read like a clone.

## Stop & Pivot Rule

- **Ship (render 60 fps master):** Blind Opus Picture/Story Critic overall score `>= 8/10`, zero Sev-1 blockers, and clean Neon full-audio watch.
- **Iterate (`v1 -> v2 -> v3`):** Send only the top 3 surgical timestamped fixes (picture + audio merged) to the same persistent builder thread.
- **Stop / Pivot:** Never exceed 3 rounds (`v1` to `v3`). Drop or pivot any lane that gains `< +1` point across two consecutive rounds.

## Live Benchmark Anchors (Refresh Every 60 to 90 Days)

Baseline calibrated from 10 studio launches watched with audio (Anthropic, OpenAI, Pierre) plus live X thread audits:

- **Editorial Craft (Anthropic style, 45 to 60 s):** Warm paper palette, whimsical real-world story, tight cropped live UI moments, crisp acoustic/organic groove with rhythmic choke points, sparse closing lockup.
- **High-Craft Minimal Cinema (OpenAI style, 45 to 60 s):** Pure studio white or high-contrast tactile object anchor, slow physical micro-motion into real live UI, piano/strings swell with restrained tactile Foley, luminous glass/light reveal.
- **Kinetic Proof (Pierre style, 30 to 40 s):** Single-premise audacity, fast cut-to-proof cadence, 130+ BPM punchy drop timed to the first product frame, visual proof over narration.
- **X Launch Thread Anatomy:** Post 1 carries the 45 to 60 s hero film with zero external links; Posts 2 to 6 deliver 4 to 5 focused 10 to 16 s raw proof clips (one capability per post); final reply carries the product URL card and quickstart.

## Blind Reviewer Output Format

Require fresh blind reviewers to return this exact structure:

```markdown
Overall: X/10
Verdict: Ship | Iterate | Pivot

| Axis | Score | Evidence (timestamp / frame) |
| --- | --- | --- |
| 1. Hook & Zero-Context Read | X/10 | ... |
| 2. One Human Story | X/10 | ... |
| 3. Phone Legibility (390 px) | X/10 | ... |
| 4. Studio Art & Motion Parity | X/10 | ... |
| 5. Causality & Real Proof | X/10 | ... |
| 6. Audio Mix & First-Click Close | X/10 (N/A if muted; grade lockup only) | ... |

Sev-1 Blockers: none (or bulleted list with exact timestamps)

Top 3 Surgical Fixes (highest score leverage first):
1. [t=..s] ...
2. [t=..s] ...
3. [t=..s] ...
```
