# Raw Technical Explainer Reference

Disclosed reference for [`launch-film`](../SKILL.md) `--mode raw-explainer`: 30 to 50 s zero-music, dry-Foley architectural breakdowns that pair with 15 s studio hooks ("magic" -> "how it actually works") and earn `70 to 88%` bookmark-to-like ratios from developers.

## Visual Identity (Original, Never a Clone)

Borrow structural clarity from top `@shadcn`/`@uisdk` explainers (one thought per screen, flat locked framing, live trace telemetry, pure silence between beats) while keeping the product's own craft language:

- **Surface:** Product-native architectural drafting paper (e.g. warm `#F5F2EB` paper, faint `24px` dot/hairline grid, subtle corner registration crosshairs, `1px` crisp hairlines, product accent + emerald convergence). Never clone Excalidraw comic wiggle fonts or stark monochrome SaaS decks.
- **Framing:** Locked flat `1:1` mounted UI centered cleanly on the drafting sheet (zero 3D perspective swoops, zero glossy wallpapers). Reserve motion for typing, pointer glides, live UI transitions, and diagram state changes.
- **Live trace bar:** Directly under the mounted UI, render a slim monospaced trace bar logging the real engine steps and revisions committed on each user action (`trace | structured op  setProps ... | rev 21`). Every step name and API must exist on live trunk.

## 7-Beat Narrative Arc (35 to 45 s)

Keep one plain conversational sentence per beat so muted viewers follow every second without voiceover:

1. **The Problem (`0 to 5.5 s`):** Type a 1 to 2 line concrete status-quo pain point; snap in a crisp architectural diagram showing the brittle workaround, struck cleanly once.
2. **The Shift (`5.5 to 8 s`):** Cut to clean paper; type the single reframing question or thesis, optionally accented with a crisp architectural dimension line.
3. **Live Mounted UI (`8 to 13 s`):** Cut straight to the real mounted app doing the baseline workflow while the bottom trace bar logs live primitives.
4. **The Twist (`13 to 20.5 s`):** Slim top statement (`"The AI forgot an option. So I edit its UI."`) while the pointer/keyboard performs the unexpected live edit and both panes + trace bar update on the exact same frame.
5. **Under the Hood (`20.5 to 30 s`):** Cut to a 2-lane architectural drafting diagram comparing **Naive failure** (vermilion X, broken output) vs **Product architecture** (emerald check, clean convergence). Prove both lanes with a real runnable test against trunk before rendering.
6. **Live Payoff (`30 to 35 s`):** Cut back to the real mounted app for the irreversible lock/submit/export payoff while the trace bar logs the final revision.
7. **2-Line Code & Morph Close (`35 to 42 s`):** Type 2 real importable API primitives with package paths in a crisp hairline card, then contract the card's horizontal divider directly into the brand mark (`— Brand` + URL), holding completely still for `>= 2.5 s`.

## Motion & Diagram Precision Rules

- **Zero label collisions:** Keep operation labels fixed inside peer boxes. Animate small signal dots along connector hairlines passing behind intermediate nodes (`sync`) and stopping cleanly at the result box border so no moving graphic ever obscures text.
- **Same-frame state truth:** When a click updates a counter, revision badge, or trace entry, render the corresponding visual state indicator (e.g. `[x]`) at full readable contrast on that exact same frame; animate highlight glows separately and verify perceptual contrast across the full fade.
- **Clean caret wraps:** Finish the last letter of a word on line 1 before moving the caret to line 2; never wrap an unfinished word or land two glyphs on one frame.
- **Clean pointer boundaries:** Fade the pointer in and out inside the UI window so it never crosses over the trace bar text.

## Zero-Music Dry Foley Audio Spec

Synthesize or place dry tactile Foley from one shared `timeline.mjs` clock (zero background music, zero reverb wash, zero room-tone hiss):

- **Mechanical keystrokes:** Slightly varied per-key pitch/body (warm `1.0 to 1.5 kHz` click + subtle case thump, heavier spacebar and Enter), aligned within `<= 15 ms` of each glyph frame.
- **Diagram & UI cues:** Crisp `3 to 8 ms` drafting tap on box/node snaps, two-stage lever+contact click on switches, heavy low press on primary submit, low muted thud on the failure lane (`>= 140 Hz` harmonics so phone speakers play it), clean two-note harmonic chime on convergence and final payoff.
- **Silence & meters:** True peak `<= -2.0 dBTP`, zero clipping, byte-identical AAC between master and watch copy, and **genuine digital silence** (`<= -70 dBFS`, exact zero outside AAC frame bleed) across all pauses (`>= 40%` of duration).

## Gate 1 QA Additions (Blind Astra)

Add these binary checks on every raw explainer cut:

1. Zero background music/bed and verified digital silence intervals (`<= -70 dBFS`) plus Foley onset alignment `<= 20 ms`.
2. Zero retired/prohibited architecture terms across all frames (OCR scan + native crops).
3. Zero moving diagram elements overlapping peer, router, or result labels; zero premature caret wraps; immediate same-frame visibility on toggle/state indicators.
4. Verified trunk symbol check for every API name shown in the live trace bar and closing code card.
