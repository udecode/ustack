---
name: launch-film
description: Produce studio-grade product launch films and multi-clip X launch threads by dissecting fresh top launches, directing on real mounted UI with Claude-style airy kinetic framing, and looping blind critiques to 60 fps masters. Use for /launch-film, flagship launch videos, studio-grade product trailers, X launch threads, or grading a launch cut against current benchmarks.
argument-hint: "[<product-or-cut>] [--refs <url...>]"
metadata:
  source: udecode/ustack
  source-path: skills/launch-film
---

# Launch Film

Produce flagship launch films on real mounted product UI, then package the hero film with a focused X launch thread. Read [`references/eval-grid.md`](references/eval-grid.md) before briefing directors or grading cuts.

Roles (from live bakeoffs and craft reviews): `gemini-4-neon @high` leads and watches raw video+audio natively; `claude-opus-5-6 @xhigh` owns **all video building, rendering, motion craft, and 60 fps mastering** (never delegate video builds to Astra); `gpt-6.3-astra @xhigh` owns reference mining, sharp B2B/founder copy and structural dissection, and blind frame/AV technical reviews.

## Default Style (Claude Standard, Unless User Picks Another)

- **Airy full-window framing first:** Show clean floating app windows at `1.0x` on warm paper with breathing room so viewers feel the whole product. Glide in briefly (`1.4x to 1.8x`) only for 1.5 to 2 s focus actions, then pull back out or pan laterally to the next view. Never camp in cramped `3x` macro crops.
- **Kinetic energy & transitions:** Live multi-cursor choreography, staggered on-beat reveals, smooth lateral pans and pull-outs between surfaces, upbeat acoustic/organic groove with a natural ending, and a sparse closing lockup (no badge or license clutter).
- **Light story spine:** One concrete real-world project or human scenario (not a feature tour), causal flow (`"but"` / `"therefore"`, never `"and then"`), withheld explanation (`2 + 2`, not `4`), and a premise retellable in one sentence.

## Steps

1. **Pull fresh studio references with audio (`gemini-4-neon @high` + `gpt-6.3-astra @xhigh`):** Combine distribution proof from `https://bestlaunchvideos.com/llms.txt` (`/data/launches.json` ranked by real X views-per-follower and bookmarks, with direct MP4 URLs and `/data/teardowns.json`) and frame-by-frame editing craft from `https://storyboard.directory/llms.txt` (cut counts, hold lengths, hook timing, color/type systems). Pick 2 to 3 recent standout launches (last 60 to 90 days; always blend several references so you borrow structure, never one film's frames or lines). Dissect each video:

```sh
node <skill>/scripts/fetch-ref.mjs <x-url-or-mp4> --out <run-dir>/refs/<slug>
```

   Watch every reference MP4 in full with audio (`read_file`; transcode a `<= 4 MB` 960p watch copy if `> 25 MB`). Write a short pacing and audio feel note for the director.

2. **Explore wide from external refs, never from your own prior cut:** When comparing multiple directions, spawn independent one-shots (or 3 to 5 blind `claude-opus-5-6 @xhigh` taste cards across distinct visual worlds and domains) grounded in fresh external references, with zero links to earlier `taste-decisions.md` files. Brief the physical metaphor, real product capabilities, and quality bar so story, palette, and UI choreography grow from one root. Once the owner picks one winner, iterate inward only (surgical fixes, one-beat upgrades, 60 fps mastering); skip reskin variants of the winner.

3. **Music first, then probe UI and write the blueprint (`claude-opus-5-6 @xhigh`, or `gpt-6.3-astra @xhigh` for high-stakes B2B manifesto copy):** Great launch films cut picture to a real song, never the reverse. Before locking shot timestamps, either lock an approved hero track (`lyria-4`) and beat-map its real downbeats, harmonic lifts, breaks, and natural ending, or let the blueprint's shot grid conform strictly to the generated track's real phrase boundaries (never Frankenstein-splice a song onto an arbitrary pre-written spreadsheet). Pass the reference sheets, keyframes, lead pacing/audio note, chosen taste card, and live codebase truth table (`delegate_task`, `role: "design"`). Probe real product mounts upfront, then write `<run-dir>/<lane>/blueprint.md` + validated `manifest.json` (`1920x1080`, `30 fps` proxy / `60 fps` master, real mounted UI proof, tactile Foley). Keep the spec lean so the builder has room for fluid motion.

4. **Generate and inspect assets (`scripts/gen-media.mjs`):** Run `node <skill>/scripts/gen-media.mjs manifest --input <run-dir>/<lane>/manifest.json` (passing `GEMINI_API_KEY` in memory or via [`passwords`](../passwords/SKILL.md) `--op-*` flags; never print keys). Visually inspect every still and listen to every music track before building; regenerate anything deformed, off-palette, or flat.

5. **Build on real mounted UI (`claude-opus-5-6 @xhigh`):** One persistent worktree Opus builder on a unique dev port driving real mounted product UI deterministically via `window.__directorRenderAt(t)` (zero faked mockups, zero dev chrome; capture interactive UI flat and apply 3D tilt/DOF in the compositor so clicks and drags stay exact). Capture every continuous pointer-driven UI motion (card drags, ink strokes, smooth scrolls) at full output frame rate (1 real UI plate per 60 fps frame, `N = Math.round((b - a) * 60)`, locked 1:1 to the compositor cursor/stylus frame with zero time offset). Keep camera glides, lateral pans, multi-cursors, and foreground transitions in lightweight HTML/CSS/Canvas around the real UI. Render `v1.mp4` (`1920x1080`, `30 fps`, H.264 `yuv420p` BT.709, AAC 48 kHz stereo, `-14.0 LUFS`, `<= -2.0 dBTP`), `v1-watch.mp4` (`<= 5 MB`), `v1-sheet.png`, and 10 keyframes (`v1-frames/f_01.png` to `f_10.png`), check for zero blank/flash frames, and stop the dev server.

6. **Blind QA, cold benchmark grading, iterate, and master (`v1` to `v3` max):** Split technical QA from taste grading per [`references/eval-grid.md`](references/eval-grid.md). On each cut `v<n>`, run a fresh blind `gpt-6.3-astra @xhigh` **Pass/Fail QA check only** (`delegate_task`, `role: "review"`, no 1 to 10 score) AND watch `v<n>.mp4` in full with audio on `gemini-4-neon @high` (or `@xhigh`) side-by-side against 2 to 3 real 20k-bookmark reference MP4s to assign the cold 1 to 10 score (any 2-frame cartoon cutout or frozen AI slideshow tell caps at `<= 5/10`). Send merged Top 3 surgical fixes to the same persistent Opus builder via `t3_thread_send`. Once Gate 1 is **PASS** and Gate 2 scores `>= 8/10`, Opus renders the GPU **60 fps 1080p master** (`--use-angle=metal`), re-verifies `ffprobe`, `ebur128`, zero flashes, and passes a final full-audio watch.

7. **Package the X Launch Thread:** Post 1 carries the hero film (zero external links). Posts 2 to 6 deliver 4 to 5 standalone 12 to 18 s **studio-framed 60 fps mini-films** (never silent black-header `clip.ts` QA screencasts) modeled on top short `bestlaunchvideos.com` refs (`@ClaudeDevs`, `@claudeai`, `@nickscamara_`): real mounted product UI floating in the hero's visual family, smooth `1.0x <-> 1.7x` camera glides onto one jaw-dropping unfair-advantage feature (skip solved basics), crisp tactile sound with a cohesive short groove, and clean loop or demo-URL funnel into `/blocks`. Reserve [`clip`](../clip/SKILL.md) for quick internal/bug/changelog captures, not flagship launch threads. Final reply carries the URL and quickstart; post once on one account and quote-post from the second account 10 to 15 minutes later.
