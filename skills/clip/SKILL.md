---
name: clip
description: Record, check and render demo clips or stacked before-and-after images/clips for chat, team posts, social posts, or bug repros. Use before recording any app clip or attaching before/after screenshots.
---

# Clip

`scripts/clip.ts` records 60 fps demos with a 60 Hz drawn cursor and checks takes before render. Needs Bun + ffmpeg; if `scripts/node_modules` is missing run `bun install --cwd <skill dir>/scripts` (and `bunx --cwd <skill dir>/scripts playwright-core install chromium`).

## Record

```ts
import { openClip } from '<skill dir>/scripts/clip.ts'
const clip = await openClip('http://localhost:3000/editor')
await clip.place(700, 500) // setup via clip.page stays out of clip
await clip.film(process.argv[2])
clip.beat('Draw a note')
await clip.click(clip.page.getByRole('button', { name: 'Note' }))
await clip.drag([300, 200], [470, 310])
await clip.wait(800)
console.log(JSON.stringify(await clip.finish({ x: 200, y: 100, w: 600, h: 400 })))
```

1. `bun <scene>.ts <take dir>` -> `clip.webm`, `trail.json`, `take.json`.
2. `bun <skill dir>/scripts/clip.ts review <take dir>` -> fix `FAIL`/`FIXED` (`TRY` optional).
3. `bun <skill dir>/scripts/clip.ts render <take dir> <out.mp4> --tag <tag> --title "<title>"` -> `<take dir>/stills/` + `signals.json`. Inspect every still.

## Pairs & Bug Clips

- **Behavior pair:** Same scene on old/new with `openClip(url, { shape: 'pair' })`, no crop, identical captions, `place` beside first target, `read(1500)` on results. Render `clip.ts render <after> <out.mp4> --before <before> --tag <tag> --title "<title>"`; inspect `<after>/stills-compare/`.
- **Static pair:** Equal-size stills -> `clip.ts pair <before.png> <after.png> <out.png> --scale <dpr>` (optional `--spotlight [x,y,w,h]`, `--full` or `--crop x,y,w,h`, `--names <ref>,<ours>`, `--tag`/`--title`). Never attach two separate files.
- **Bug clip (Chromium only, real time):** `openClip(url, { shape: 'repro' })` (optional `size`), Mac keycaps (`[Shift] [Enter]`), end with `read(2000)`. Render `clip.ts render <beta> <out.mp4> --route <path> --build <commit>` (add `--before <ref> --names <ref>,beta` with a reference).

## Method

- Drive motion only via `glide`, `drag`, `dragDrop`, `over`, `press`, `click`, `write`, `keyDown`/`keyUp` (`page.mouse`/`page.keyboard` only before `film()`).
- Film a 3-beat arc (clean doc -> live trigger -> 1-click payoff + 1.5 s `read()`), plain human captions, light mode unless testing dark, zero artificial polish.
- Shapes: default X 2:3; `{ shape: 'wide' }` (or `.agents/clip.json` `"shape": "wide"`); `{ shape: 'pair' }`. Options: `storageState`, `userDataDir` + `channel: 'chrome'` + `waitUntil: 'domcontentloaded'`, `stroke`, `cursor: false`, `clipboard: false`.
- Rule changes: edit `scripts/clip-config.ts`, run `bun scripts/rules.ts`, update `scripts/clip.test.ts`, run `bun test` in `scripts/`.

## Rules

<!-- rules: written by `bun scripts/rules.ts` -->
- 60 fps, max 20 s / 8 MB (X <= 16 s); first caption <= 0.8 s, each >= 1.2 s. (`reviewTake`, `reviewFile` in `scripts/clip-review.ts`; `renderClip` in `scripts/clip-render.ts`)
- Dead air cut to 0.4 s (0.6 s end), never under 1.2 s/caption or inside `read(ms)`. (`squeezePlan` in `scripts/clip-review.ts`; `renderTake` in `scripts/clip.ts`)
- Black head: <= 6-word capitalized Mac-key captions (no period/OS names), optional `beat(text, sub)` bilingual line (88 px head), hard cuts. (`captionHtml`, `captionOverlay` in `scripts/clip-render.ts`; `checkCaption`, `fixCaption`, `checkSubCaption`, `fixSubCaption` in `scripts/clip-review.ts`)
- Cursor fades after 0.5 s idle (0.15 s fade), hides on `place`, holds 450 ms on menu/dropdown options. (`drawCursor`, `Clip` in `scripts/clip-browser.ts`)
- Trail: held lag <= 0.5 px, 0 held flips, p90 gap <= 25 ms, press jump <= 2 px, free flips <= 3. (`checkTrail` in `scripts/clip-review.ts`)
- Head title (required on X/pair): 1 lowercase tag + <= 6-word lowercase title (14 px, auto-fit); even clamped crops; X 2:3 (540x744@2x, >= 9 pt phone text) or wide (1100x720@2x via `.agents/clip.json`). (`checkTitle`, `checkBar`, `fitCrop` in `scripts/clip-review.ts`; `openClip`, `projectShape` in `scripts/clip-browser.ts`)
- Behavior pair: `pair` (612x530@3x, no crop, matching beats), side-by-side on 1280 px@1.5x canvas (<= 16:9), zoomed <= 2x, 1.2 s end hold; identical steps refused. (`checkPair`, `renderCompare` in `scripts/clip.ts`; `alignBeats`, `pageColor`, `contentBox`, `cardLayout`, `pairLayout`, `reproLayout`, `renderReplay` in `scripts/clip-pair.ts`)
- Bug clip: `repro` (760x560@2x or `size`), real time (no cuts), route/build head, >= 2 s hold, max 60 s / 100 MB. (`pageClip` in `scripts/clip.ts`)
- Static pair: equal-size differing stills cropped to diff under 44 px head; auto-spotlight (25% shade) when <= 10 clusters cover <= 35% (`--spotlight [x,y,w,h]` overrides). (`renderPair`, `changedBox`, `spotlightBoxes` in `scripts/clip-pair.ts`)
<!-- /rules -->
