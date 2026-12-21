---
name: video-transcripts
description: "Extract one-frame-per-second stills, contact sheets, and speech audio from a local or linked video, transcribe them with the active agent or subagent (or unmodified headless agy from CLI runtimes), and verify the transcript against the frames."
---

# Video Transcripts

## Quick Start

Run once per video (local path, `uploads.linear.app`, GitHub attachments, Screencastify watch URL, or X/Twitter status URL) to download/remux, cut 1fps frames (`frames/tSSSS.png`) and 9s contact sheets (`sheet-SSSS-SSSS.png`), extract `speech.wav` + local ASR `speech.txt` when audio exists, and write `<dir>/frames-brief.md`:

```bash
bash <skill>/scripts/generate_video_transcript.sh <path-or-url> \
  --title "Short bug-focused title" [--frames <dir>] [--zoom START-END --fps 4] [--no-asr] [--debug-dir <dir>]
```

- Frames only (no brief): `bash <skill>/scripts/video_frames.sh <video> --output <dir> [--zoom START-END --fps N]`.
- Requires `ffmpeg`, `ffprobe`, `curl`, `jq` (Linear auth reuses `LINEAR_COOKIE_HEADER`/`LINEAR_COOKIES_DB`/Linear app cookies; GitHub reuses `GITHUB_TOKEN`/`GH_TOKEN`/`gh auth token`).

## Transcribe & Verify

1. **Transcribe from frames** (never feed raw video alone; every on-screen fact comes from frames):
   - **Antigravity / T3 Code (Neon):** Read `<dir>/frames-brief.md`, `sheet-*.png`, `frames/t*.png`, and `speech.wav` directly with `read_file` (or `invoke_subagent` `TypeName: "research"`, `Model: "inherit"`). Never spawn `agy -p`.
   - **Claude Code / Codex:** Spawn one subagent per video (Claude Opus `@medium` / Codex subagent `@medium`) reading only `<dir>` (including `speech.txt` if present, writing no files) and returning the brief's XML. Unmodified headless `agy --mode plan --model gemini-4-neon --print=...` is also allowed outside Antigravity. Prefer `codex exec -o <file>` when invoked via `codex exec`.
2. **Verify against frames before use:** Open every sheet for clips < 1 min (or sheets around each conclusion + neighbors for longer clips) and full frames whenever small details matter (formatting, caret, popups). Rewrite lines that disagree with frames, delete contradicted lines, and mark non-visual speech `(unverified)`.

## Output Contract

Return raw XML (no Markdown fences), one concise `[MM:SS] (...)` line per visible action, UI transition, or audible speech; quote legible UI text; never invent hidden state:

```xml
<video-transcripts>
<video-transcript title="...">
[00:00] (...)
</video-transcript>
</video-transcripts>
```

## Tracker Cache

Posting to any public tracker needs explicit message authority; otherwise keep transcripts local. Never store raw tracker transcripts in `docs/`.

- **Reuse first:** Match by source container (one cache per issue/PR body, one Linear reply per comment, one dedicated GitHub cache comment per comment). Reuse if all normalized video URLs are already covered (strip query strings on signed `uploads.linear.app` URLs; use canonical `https://app.screencastify.com/watch/<id>`).
- **Format:** Build only from frame-verified output (strip XML wrapper tags; omit decorative metadata). Keep `[[Transcript](<video-or-comment-url>)]` directly above its first `[MM:SS]` line; separate multiple clips in the same container with a blank line. Linear replies post link + lines directly; GitHub wraps each container in one collapsed block (append `, from frames` if written by the Frames fallback):

```md
<details><summary>Transcripts of the 2 clips in the issue body</summary>

[[Transcript](https://...)]
[00:00] (...)

</details>
```
