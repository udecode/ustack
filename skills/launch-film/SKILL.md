---
name: launch-film
description: Produce studio-grade product launch films and multi-clip X launch threads by dissecting fresh top launches, running a repo-probed blueprint and multi-model builder arena on real mounted UI, and looping against an evolving 6-axis evaluation grid. Use for /launch-film, flagship launch videos, studio-grade product trailers, X launch threads, or grading a launch cut against current benchmarks.
argument-hint: "[<product-or-cut>] [--refs <url...>]"
metadata:
  source: udecode/ustack
  source-path: skills/launch-film
---

# Launch Film

Produce flagship launch films that match top studio launches on real mounted product UI, then package the hero film with a focused multi-clip launch thread. Read [`references/eval-grid.md`](references/eval-grid.md) before briefing directors or grading cuts.

Model roles below reflect blind 3-model bakeoff results: `gemini-4-neon @high` owns native video+audio listening, `claude-opus-5-6 @xhigh` owns Blueprint direction and Picture/Story criticism, and `gpt-6.3-astra @high` owns standard builds (paired with `claude-opus-5-6 @xhigh` in a 2-model Builder Arena on flagship launches).

## Steps

1. **Pull fresh studio references (last 60 to 90 days) with audio (`gemini-4-neon @high`):** Never anchor to stale taste. Pick 2 to 3 recent standout launches (for example Anthropic, OpenAI, Pierre, or current leaders via `https://launchscene.app/llms.txt` or MCP `https://launchscene.app/api/mcp`) and inspect each launch's full X thread. Download and dissect each video:

```sh
node <skill>/scripts/fetch-ref.mjs <x-url-or-mp4> --out <run-dir>/refs/<slug>
```

   The script pulls the MP4 via `api.fxtwitter.com`, measures duration, resolution, fps, LUFS, and true peak, writes a 0.5 fps contact sheet (without `drawtext`), and extracts 12 full-res keyframes. Watch every reference MP4 in full with audio (`read_file`; transcode a `<= 4 MB` 960p watch copy if the file exceeds 25 MB). Write a brief audio and pacing note (BPM, LRA, drop timing, Foley character, transition rhythm) so the Blueprint director has real sonic context, and update the run's active calibration in [`references/eval-grid.md`](references/eval-grid.md).
   - **Done when:** 2 to 3 fresh references are watched with audio, sheets and keyframes exist in `<run-dir>/refs/`, and sonic/pacing notes are ready.

2. **Visual Taste Roulette (5 seeds, before full build):** Before committing full blueprint and render compute on a new theme, dispatch 5 parallel blind `claude-opus-5-6 @xhigh` 1-page taste cards across 5 distinct aesthetic seeds and forced distinct domains (for example Risograph Zine, Ligne Claire Editorial, Botanical Field Guide, Swiss Architectural Monograph, Indie Record Sleeve). Reject any pitch that fails the one-sentence retellability test (a viewer must be able to retell the premise to a friend in one surprising or funny sentence). Generate 2 chained `gemini-3-pro-image` hero stills per seed (cover + payoff, 10 stills total) via `scripts/gen-media.mjs` and show all 5 visual cards side by side so the owner picks their exact taste in 30 seconds. Skip only when the owner already locked a specific story and visual world.
   - **Done when:** Owner selects 1 (or 2) winning taste seed(s) from real generated art and punchlines.

3. **Probe real UI and write the blueprint (`claude-opus-5-6 @xhigh`):** Dispatch one `claude-opus-5-6 @xhigh` director per locked taste seed (`delegate_task`, `role: "design"`, mutually blind if exploring multiple lanes). Pass that lane's reference sheet, keyframes, lead audio/pacing notes, chosen taste card, and a live codebase truth table. Require the director to probe tricky product mounts and layout limits against the live repo before locking shots, then write `<run-dir>/<lane>/blueprint.md` containing:
   - One concrete, original non-SaaS human story written ending-first where the product edit drives the payoff: keep the product and logo out of the first 2 seconds and open an information gap; link beats with `"but"` / `"therefore"` (never `"and then"`); give the viewer `2 + 2`, not `4` (withhold labels and explanations); zero reference slogan copies, zero feature checklists, muted `390 px` phone readability `>= 12 px`, clean minimal closing lockup without license-badge clutter.
   - Studio motion grammar (from `motion-video-kit`, `motionmaxxing`, and `lemo-opuscar`): direct in order **sound, rhythm, camera, performance**; zero motionless holds over `~0.6 s`; overlap primary camera moves with secondary card/cursor staggers; use fast-exit -> cushioned-arrival easing (`bezier(0.28, 0, 0.12, 1)` rather than constant drift); let foreground objects/type become the transition into a pre-positioned next scene; keep one persistent actor and one native medium move across the cut; let the lead subject fill `60–85%` of frame.
   - Frame-accurate shot timing (`1920x1080`, `30 fps` proxy / `60 fps` master) and real mounted product proof assertions without forcing unnecessary features or rigid layout wrappers that stiffen motion.
   - Original `lyria-4` score spec (`LRA >= 7 LU`, back-timed so the track's own natural ending lands on the closing card without mid-song splices) + `+16.7 ms` Foley cue sheet + validated JSON manifest for `scripts/gen-media.mjs`.
   - **Done when:** `blueprint.md` passes timing and manifest JSON validation with real repo constraints verified upfront.

4. **Generate chained stills and original music (`scripts/gen-media.mjs`):** Run:

```sh
node <skill>/scripts/gen-media.mjs manifest --input <run-dir>/<lane>/manifest.json
```

   Calls `gemini-3-pro-image` with `--ref` identity chaining (auto-converting JPEG responses to real PNG when `--out` ends in `.png`) and `lyria-4` (`responseModalities: ["AUDIO"]`) for stereo 48 kHz music. Pass `GEMINI_API_KEY` in memory, or resolve via [`passwords`](../passwords/SKILL.md) machine config using `--op-item`, `--op-vault`, and `--op-service`; never hardcode or print keys. Visually inspect every still (`read_file`) and listen to every music track before building; regenerate any deformed, off-palette, or flat track.
   - **Done when:** Every asset exists on disk, passes visual/audio inspection, and preserves character and object identity across chained frames.

5. **Build on real mounted UI (`gpt-6.3-astra @high`, or 2-model Arena with `claude-opus-5-6 @xhigh` on flagships):**
   - **Standard lane:** One persistent `gpt-6.3-astra @high` builder (`delegate_task`, `isolation: "worktree"`, unique dev port): fastest path to crisp 390 px UI legibility, clean matting, visible drag markers, and balanced Foley.
   - **Flagship hero launch (2-Model Builder Arena):** Dispatch `gpt-6.3-astra @high` AND `claude-opus-5-6 @xhigh` blindly in parallel isolated worktrees on the same locked blueprint and assets (unique dev ports). Blind-pick the stronger `v1.mp4` base (Astra for UI/matting/Foley, Opus for 3D lighting/macro craft) and graft any winning beat from the runner-up into the chosen persistent builder thread.
   - Drive real mounted product UI deterministically via `window.__directorRenderAt(t)` (zero fake static mockups of the product); keep scene transitions, foreground fly-throughs, and illustration choreography in lightweight HTML/CSS/Canvas/GSAP (or `HyperFrames`) around the real UI so framework wrappers never stiffen motion. Render `v1.mp4` (`1920x1080`, `30 fps` proxy, H.264 `yuv420p` BT.709, AAC 48 kHz stereo, `-14.0 LUFS`, `<= -2.0 dBTP`), plus `v1-sheet.png` and 10 full-res keyframes (`v1-frames/f_01.png` to `f_10.png`). Keep worktree film routes and scratch assets out of public commits unless approved.
   - **Done when:** `v1.mp4`, `v1-sheet.png`, and 10 keyframes pass `ffprobe`, `ffmpeg ebur128`, and seek determinism, and dev servers are stopped.

6. **Dual-modality critique, iterate, and master (`v1` to `v3` max):** Builders never self-grade. On every cut `v<n>`:
   - **Lead Picture & Story Critic (fresh blind `claude-opus-5-6 @xhigh`):** Start a new `delegate_task` (`role: "review"`) per cut, passing [`references/eval-grid.md`](references/eval-grid.md), the target reference sheet, `v<n>-sheet.png`, `v<n>-frames/`, `v<n>.mp4` (for frame extraction), and prior defects. Owns 390 px phone legibility, story causality, reference-copy detection, continuity bugs, and the Top 3 surgical fixes.
   - **Audio & Rhythm Watch (`gemini-4-neon @high`):** Watch `v<n>.mp4` in full with audio (`read_file`, transcoding a `<= 4 MB` 960p `v<n>-watch.mp4` if `> 25 MB`). Owns score dynamics, harsh/buried Foley, silence cuts, and `+16.7 ms` sync; cross-verify any visual claim against exact frames before blocking.
   - **Iterate on the same builder thread:** Send merged Top 3 picture + audio defects to the persistent winning builder via `t3_thread_send` for `v<n+1>`.
   - **Stop rule:** Stop and render the GPU **60 fps 1080p master** (`--use-angle=metal`, re-checked with `ffprobe`, `ebur128`, and full-audio watch) once a cut hits **blind Opus Critic `>= 8/10` with zero Sev-1 blockers and a clean Neon full-audio watch**. Hard cap 3 rounds (`v1` to `v3`); drop or pivot any lane gaining `< +1` point across two consecutive rounds.
   - **Done when:** Winning 60 fps master(s) pass `ffprobe`, loudness (`-14.0 LUFS`, `<= -2.0 dBTP`), full-audio watch, and blind Critic sign-off.

7. **Package the Hero + Multi-Clip X Launch Thread:** Match current top-lab launch thread grammar without splitting reach across duplicate uploads:
   - **Post 1 (Hero):** 45 to 60 s hero film plus 2 to 3 crisp sentences naming the shift. Zero external links.
   - **Posts 2 to 6 (Proof clips):** 4 to 5 standalone 10 to 16 s raw product clips (record via [`clip`](../clip/SKILL.md)), one concrete capability and one sentence per reply.
   - **Final reply (CTA):** Product URL link card, install or quickstart command, and docs link.
   - **Distribution hygiene:** Post the canonical thread once on one account and quote-post from the founder or brand account 10 to 15 minutes later (never upload duplicate video files to both accounts).
   - **Done when:** Hero master, proof clips, and post copy are verified and ready for owner approval before posting.
