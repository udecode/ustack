---
name: launch-film
description: Produce studio-grade product launch films, raw zero-music technical explainers, and multi-clip X launch threads by dissecting fresh top launches, directing on real mounted UI, and looping blind QA plus full-audio watches to 60 fps masters. Use for /launch-film, flagship launch videos, raw architectural explainers, X launch threads, or grading a launch cut against current benchmarks.
argument-hint: "[<product-or-cut>] [--mode studio|raw-explainer] [--refs <url...>]"
metadata:
  source: udecode/ustack
  source-path: skills/launch-film
---

# Launch Film

Produce flagship launch films and raw behind-the-scenes technical explainers on real mounted product UI, then package the hero film with a focused X launch thread and follow-up explainers. Read [`references/eval-grid.md`](references/eval-grid.md) before briefing directors or grading cuts, and [`references/raw-explainer.md`](references/raw-explainer.md) before building a zero-music technical explainer.

Roles (from live bakeoffs and craft reviews): `gemini-4-neon @high` leads and watches raw video+audio natively; `claude-opus-5-6 @xhigh` owns **all video building, rendering, motion craft, and 60 fps mastering** (never delegate video builds to Astra); `gpt-6.3-astra @xhigh` owns reference mining, sharp B2B/founder copy and structural dissection, and blind frame/AV technical QA (binary Pass/Fail only).

## Formats (Pick One Root Style)

- **Studio Launch Film & Mini-Films (Default, Claude Standard):** Airy floating app windows at `1.0x` on warm paper with breathing room, brief `1.4x to 1.8x` glides for 1.5 to 2 s focus actions, live multi-cursor choreography, smooth lateral pans, upbeat acoustic/organic groove (`-14.0 LUFS`, natural ending) with subtle tactile Foley, and a sparse closing lockup. Ground every hero film in one concrete human scenario with causal flow (`"but"` / `"therefore"`) and withheld explanation (`2 + 2`).
- **Raw Technical Explainer (`30 to 50 s`, Zero-Music Dry Foley):** High-bookmark (`70 to 88%` save ratio) "making-of / under-the-hood" companion modeled on top `@shadcn`/`@uisdk` developer breakdowns while keeping an **original product visual identity** (architectural drafting paper, `1px` Swiss hairlines, never Excalidraw comic wiggle or stark black/white cloning). Flat locked `1:1` live UI, live bottom op-trace bar, failure-vs-convergence diagram with small connector dots, 2-line real API card morphing into the closing mark, and dry surgical Foley with pure digital silence between beats. See [`references/raw-explainer.md`](references/raw-explainer.md).

## Steps

1. **Pull fresh external references with audio (`gemini-4-neon @high` + `gpt-6.3-astra @xhigh`):** For studio films, combine distribution proof from `https://bestlaunchvideos.com/llms.txt` (`/data/launches.json` ranked by views-per-follower and bookmarks, with direct MP4 URLs and `/data/teardowns.json`) and frame editing craft from `https://storyboard.directory/llms.txt`. For raw explainers, pull recent high-bookmark developer explainers (`>= 60%` bookmark/like ratio). Blend 2 to 3 references so you borrow pacing and structure, never one film's frames or lines. Dissect each video:

```sh
node <skill>/scripts/fetch-ref.mjs <x-url-or-mp4> --out <run-dir>/refs/<slug>
```

   Watch every reference MP4 in full with audio (`read_file`; transcode a `<= 4 MB` 960p watch copy if `> 25 MB`). Write a short pacing and audio feel note for the director.

2. **Explore wide from external refs, never from your own prior cut:** When comparing multiple directions, spawn independent one-shots (or 3 to 5 blind `claude-opus-5-6 @xhigh` taste cards across distinct visual worlds) grounded in fresh external references, with zero links to earlier `taste-decisions.md` files. Once the owner picks one winner, iterate inward only (surgical fixes, one-beat upgrades, 60 fps mastering); skip reskin variants of the winner.

3. **Audio first, then probe UI and write the blueprint (`claude-opus-5-6 @xhigh`, or `gpt-6.3-astra @xhigh` for high-stakes B2B manifesto copy):**
   - **Studio mode:** Cut picture to a real song, never the reverse. Lock an approved hero track (`lyria-4`) and beat-map its real downbeats, harmonic lifts, breaks, and natural ending before locking shot timestamps.
   - **Raw explainer mode:** Lock the 7-beat statement script, live op-trace events, verified real trunk API symbols, and silence/Foley rhythm in one shared timeline clock before capture (`references/raw-explainer.md`).
   - Pass reference sheets, keyframes, lead pacing/audio note, chosen taste card, and live codebase truth table (`delegate_task`, `role: "design"`). Probe real product mounts upfront, then write `<run-dir>/<lane>/blueprint.md` + validated `manifest.json` (`1920x1080`, `30 fps` proxy / `60 fps` master, real mounted UI proof, tactile Foley).

4. **Generate and inspect assets (`scripts/gen-media.mjs`):** For studio cuts needing stills or music, run `node <skill>/scripts/gen-media.mjs manifest --input <run-dir>/<lane>/manifest.json` (passing `GEMINI_API_KEY` in memory or via [`passwords`](../passwords/SKILL.md) `--op-*` flags; never print keys). Inspect every still and listen to every track before building; regenerate anything deformed, off-palette, or flat.

5. **Build on real mounted UI (`claude-opus-5-6 @xhigh`):** One persistent worktree Opus builder on a unique dev port driving real mounted product UI deterministically via `window.__directorRenderAt(t)` (zero faked mockups, zero dev chrome; capture interactive UI flat and apply any 3D tilt/DOF in the compositor).
   - **Full-rate pointer capture:** Capture every continuous pointer-driven UI motion (card drags, ink strokes, scrubs, smooth scrolls) at full output frame rate (`N = Math.round((b - a) * 60)` real UI plates locked 1:1 to the cursor/stylus with zero offset).
   - **Live trunk & product truth:** Verify every on-screen API name, step kind, and architecture term against live trunk right before rendering (omit retired or in-flight names). Label scripted AI outputs honestly (never claim a live model when scripted). Record any live demo bugs discovered while filming (broken undo, viewport clipping, streaming glitches, dark-mode contrast blinks) in `cues.md` so they get fixed before public traffic hits the demo URL.
   - Render `v1.mp4` (`1920x1080`, `30 fps` proxy or `60 fps` master, H.264 `yuv420p` BT.709, AAC 48 kHz stereo), `v1-watch.mp4` (`<= 5 MB`, byte-identical AAC), `v1-sheet.png`, and keyframes, verify zero blank/flash frames, and stop the dev server.

6. **Blind QA, cold benchmark grading, iterate, and master (`v1` to `v3` max):** Split technical QA from taste grading per [`references/eval-grid.md`](references/eval-grid.md). On each cut `v<n>`, run a fresh blind `gpt-6.3-astra @xhigh` **Pass/Fail QA check only** (`delegate_task`, `role: "review"`, no 1 to 10 score) AND watch `v<n>.mp4` in full with audio on `gemini-4-neon @high` (or `@xhigh`) side-by-side against top external references for the cold 1 to 10 score (any 2-frame cartoon cutout or frozen AI slideshow tell caps at `<= 5/10`). Send merged Top 3 surgical fixes to the same persistent Opus builder via `t3_thread_send`. Once Gate 1 is **PASS** and Gate 2 scores `>= 8/10`, render the GPU **60 fps 1080p master** (`--use-angle=metal`), re-verify `ffprobe`, loudness/silence, zero flashes, and pass a final full-audio watch.

7. **Package the X Launch Thread & Follow-Up Explainers:**
   - **Launch thread:** Post 1 carries the hero film (zero external links). Posts 2 to 6 deliver 4 to 5 standalone 12 to 18 s **studio-framed 60 fps mini-films** (never silent black-header `clip.ts` QA screencasts) on unfair-advantage "wow" features (skip solved basics): floating real UI in the hero's visual family, `1.0x <-> 1.7x` camera glides, crisp tactile Foley over a short groove, and clean demo-URL funnel.
   - **Making-of follow-ups:** Pair standout magic clips with a **30 to 50 s zero-music `raw-explainer`** showing *why* it works under the hood (live op trace + failure-vs-convergence diagram + 2 real API lines) to convert scroll-stops into developer bookmarks and trust.
   - **Eternal close & pre-post truth gate:** Burn only the root domain (`platejs.org`) into closing lockups (never mutable `/blocks/...` subpaths) so videos stay eternal if routes change. Put deep demo links in the final thread reply, verify HTTP `200` on every linked URL, and confirm first-click demo UX works before posting. Reserve [`clip`](../clip/SKILL.md) for quick internal/bug/changelog captures; post once on one account and quote-post from the second account 10 to 15 minutes later.
