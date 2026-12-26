---
name: launch-film
description: Produce studio-grade product launch films and multi-clip X launch threads by dissecting fresh top launches, running a blind blueprint and multi-model arena on real mounted UI, and looping against an evolving 6-axis evaluation grid. Use for /launch-film, flagship launch videos, studio-grade product trailers, X launch threads, or grading a launch cut against current benchmarks.
argument-hint: "[<product-or-cut>] [--refs <url...>]"
metadata:
  source: udecode/ustack
  source-path: skills/launch-film
---

# Launch Film

Produce flagship launch films that match top studio launches on real mounted product UI, then package the hero film with a focused multi-clip launch thread. Read [`references/eval-grid.md`](references/eval-grid.md) before briefing analysts or grading cuts.

## Steps

1. **Pull fresh studio references (last 60 to 90 days):** Never anchor to stale taste. Pick 2 to 3 recent standout launches (for example Anthropic, OpenAI, Pierre, or current leaders via `https://launchscene.app/llms.txt` or MCP `https://launchscene.app/api/mcp`) and inspect each launch's full X thread. Download and dissect each video:

```sh
node <skill>/scripts/fetch-ref.mjs <x-url-or-mp4> --out <run-dir>/refs/<slug>
```

   The script pulls the MP4 via `api.fxtwitter.com`, measures duration, resolution, fps, LUFS, and true peak, writes a 0.5 fps contact sheet (without `drawtext`), and extracts 12 full-res keyframes. Watch every reference MP4 in full with audio (`read_file`; transcode a `<= 4 MB` 960p watch copy if the file exceeds 25 MB). Record any new pacing, hook, legibility, or thread shifts in the calibration section of [`references/eval-grid.md`](references/eval-grid.md).
   - **Done when:** 2 to 3 fresh references are watched with audio, their sheets and keyframes exist in `<run-dir>/refs/`, and the run's target bar is noted.

2. **Draft blind blueprints (`gpt-6.3-astra @high`):** Pick 1 locked lane or 2 to 4 distinct aesthetic lanes. Dispatch one mutually blind `gpt-6.3-astra @high` analyst per lane (`delegate_task`, `role: "design"`). Pass only that lane's reference sheet, keyframes, and verified product facts; keep every analyst blind to competing lanes. Require one concrete non-SaaS human story (2 to 3 beats max, zero feature checklists), frame-accurate shot timing, a real mounted UI proof plan, a music and Foley cue sheet, and a chained art manifest JSON for `gen-media.mjs`.
   - **Done when:** Every lane writes `<run-dir>/cand-<k>/blueprint.md` with validated shot timing and manifest JSON.

3. **Generate chained stills and original music (`scripts/gen-media.mjs`):** Run:

```sh
node <skill>/scripts/gen-media.mjs manifest --input <run-dir>/cand-<k>/manifest.json
```

   The helper calls `gemini-3-pro-image` with `--ref` identity chaining (auto-converting JPEG responses to real PNG when `--out` ends in `.png`) and `lyria-4` (`responseModalities: ["AUDIO"]`) for stereo 48 kHz music. Pass `GEMINI_API_KEY` in memory, or resolve it via [`passwords`](../passwords/SKILL.md) machine config using `--op-item`, `--op-vault`, and `--op-service` flags; never hardcode or print keys. Inspect every generated still with `read_file` and regenerate any deformed, off-palette, or text-garbled asset before building.
   - **Done when:** Every asset in the manifest exists on disk, passes visual inspection, and preserves character and object identity across chained frames.

4. **Build in mutually blind worktrees (`claude-opus-5-6 @xhigh`):** Dispatch one persistent `claude-opus-5-6 @xhigh` builder per lane (`delegate_task`, `isolation: "worktree"`, unique dev port, blind to other lanes). Drive the real mounted product deterministically through `window.__directorRenderAt(t)` rather than faking UI with static mockups. Render `v1.mp4` (1920x1080, 30 fps proxy, H.264 `yuv420p` BT.709, AAC 48 kHz stereo, `-14.0 LUFS`, `<= -2.0 dBTP`), plus `v1-sheet.png` and 10 full-res keyframes (`v1-frames/f_01.png` to `f_10.png`). Keep worktree routes and generated media out of public commits unless explicitly approved.
   - **Done when:** `v1.mp4`, `v1-sheet.png`, and 10 keyframes pass `ffprobe` and `ffmpeg ebur128`, and the dev server is stopped.

5. **Grade, iterate, and master (`v1` to `v3` max):** Builders never self-grade. On every cut `v<n>`:
   - **Audio and arc watch (lead model):** Watch `v<n>.mp4` in full with audio via `read_file` (compress a 960p `v<n>-watch.mp4` if `> 25 MB`). Check pacing, music swells, silence cuts, and Foley alignment (`+16.7 ms` after visual impact).
   - **Fresh blind phone review (`gpt-6.3-astra @high`):** Start a new `delegate_task` (`role: "review"`) per cut, passing [`references/eval-grid.md`](references/eval-grid.md), that lane's reference sheet, `v<n>-sheet.png`, `v<n>-frames/`, and prior-round defects while staying blind to other lanes. Grade muted at 390 px phone width.
   - **Iterate on the same builder thread:** Send concrete timestamped defects to the persistent Opus builder via `t3_thread_send` for `v<n+1>`.
   - **Stop rule:** Stop and render the GPU **60 fps 1080p master** (`--use-angle=metal`, re-checked with `ffprobe`, `ebur128`, and full-audio watch) once a lane hits **blind Astra `>= 8/10` with zero Sev-1 blockers and a clean full-audio watch**. Cap at 3 rounds (`v1` to `v3`); drop or pivot any lane gaining `< +1` point across two consecutive rounds.
   - **Done when:** Winning master(s) pass 60 fps `ffprobe`, loudness (`-14.0 LUFS`, `<= -2.0 dBTP`), full-audio watch, and blind review sign-off.

6. **Package the Hero + Multi-Clip X Launch Thread:** Match current top-lab launch thread grammar:
   - **Post 1 (Hero):** 45 to 60 s hero film plus 2 to 3 crisp sentences naming the shift. Zero external links.
   - **Posts 2 to 6 (Proof clips):** 4 to 5 standalone 10 to 16 s product clips (record via [`clip`](../clip/SKILL.md)), one concrete capability and one sentence per reply.
   - **Final reply (CTA):** Product URL link card, install or quickstart command, and docs link.
   - **Done when:** Hero master, proof clips, and post copy are verified and ready for owner approval before posting.
