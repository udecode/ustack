import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CLIP,
  CURSOR_AREA,
  PARITY_COLOR,
  REFERENCE_COLOR,
  SAMPLE_FPS,
  SIDE_COLOR,
  SIDES,
  type Bar,
  type Beat,
  type Card,
  type CardStyle,
  type Crop,
  type Mark,
  type Review,
  type Signals,
  type Take,
} from './clip-config.ts'
import { alignBeats, changedBox, contentBox, padBox, pageColor, renderPair, renderReplay, sampleFrames } from './clip-pair.ts'
import { renderClip, stills } from './clip-render.ts'
import {
  checkBar,
  clipSignals,
  cut,
  durationOf,
  fitCrop,
  frameCount,
  isPair,
  pageSize,
  phonePt,
  printReview,
  readTake,
  reviewFile,
  reviewTake,
  shiftBeats,
  squeeze,
  squeezePlan,
  stillStretches,
  tenth,
} from './clip-review.ts'

export {
  CLIP,
  CLIP_CONFIG,
  RULES,
  type Bar,
  type Beat,
  type Box,
  type Crop,
  type Mark,
  type Modifier,
  type ReplayPx,
  type Review,
  type Side,
  type Signals,
  type Span,
  type Take,
  type TrailRow,
  type View,
} from './clip-config.ts'
export { Clip, isDropdownOption, minimumJerk, openClip, projectShape, stroke } from './clip-browser.ts'
export {
  changedPct,
  checkBar,
  checkCaption,
  checkSubCaption,
  checkTitle,
  checkTrail,
  clipSignals,
  cut,
  fitCrop,
  fixCaption,
  fixSubCaption,
  isX,
  phonePt,
  printReview,
  readTake,
  reviewFile,
  reviewTake,
  shiftBeats,
  squeezePlan,
  stillRuns,
  stillStretches,
  tenth,
} from './clip-review.ts'
export { captionHtml, captionOverlay, captionWindows, renderClip, stills } from './clip-render.ts'
export { alignBeats, cardLayout, changedBox, contentBox, padBox, pageColor, pairLayout, renderPair, reproLayout, spotlightBoxes } from './clip-pair.ts'

/** Reviews a take, cuts it and squeezes its still stretches, and returns its review and, unless it fails, the page clip without bars and its captions on that clip's clock. */
async function pageClip(dir: string, endHoldS?: number): Promise<Review & { take: Take; page?: { clip: string; captions: Beat[] } }> {
  const { take, trail } = readTake(dir)
  const raw = join(dir, 'cut.mp4')
  let captions = await cut(take, raw)
  const duration = await durationOf(raw)
  const holds = (take.holds ?? []).map(([a, b]) => [a + CLIP.stillLeadS, b + CLIP.stillLeadS] as [number, number])
  // A bug clip keeps every frame, because a pause can be the bug and the issue's timestamps must match the clip.
  const cuts = take.repro ? [] : squeezePlan(await stillStretches(raw, take.view?.scale), captions.map(c => c.t), duration, holds, endHoldS)
  const review = reviewTake(take, trail, { cutS: cuts.reduce((n, [a, b]) => n + b - a, 0) })
  if (review.fails.length) return { ...review, take }
  let clip = raw
  if (cuts.length) {
    clip = join(dir, 'squeezed.mp4')
    await squeeze(raw, cuts, clip)
    captions = shiftBeats(captions, cuts)
    review.fixes.push(`cut ${tenth(cuts.reduce((n, [a, b]) => n + b - a, 0))} s where nothing moved: ${cuts.map(([a, b]) => `${tenth(b - a)} s at ${tenth(a)} s`).join(', ')}`)
  }
  return { ...review, take, page: { clip, captions } }
}

/** Reviews a take, refuses it on a FAIL, then cuts and renders it, reviews the file, and returns its stills and its signals, which it also writes to signals.json. */
export async function renderTake(dir: string, out: string, opts: { bar?: Bar } = {}): Promise<Review & { stills: string[]; signals?: Signals }> {
  const { take, page, ...review } = await pageClip(dir)
  if (!page) return { ...review, stills: [] }
  const { titlePx } = await renderClip(page.clip, out, { bar: opts.bar, captions: page.captions, scale: take.view?.scale, route: take.repro })
  if (!take.repro && titlePx && titlePx < CLIP.pairHead.titlePx) review.suggests.push(`the title shrank to ${titlePx} px to fit the head's line; shorten the title`)
  review.fails.push(...(await reviewFile(out, take.repro ? CLIP.reproMaxMB : CLIP.maxMB)))
  const signals = await clipSignals(page.clip, take)
  await Bun.write(join(dir, 'signals.json'), JSON.stringify(signals, null, 2))
  return { ...review, stills: await stills(out, page.captions, join(dir, 'stills')), signals }
}

/** What stops two takes from playing as one before-and-after clip: a different page shape or crop would give the two panels different frames, and different beats leave nothing to line them up by. */
export function checkPair(before: Take, after: Take): string[] {
  const shape = (t: Take) => {
    const view = t.view ?? CLIP.wide
    const c = t.crop ? fitCrop(t.crop, view) : undefined
    return `${view.width}x${view.height}@${view.scale}${c ? ` crop ${c.w}x${c.h}` : ''}`
  }
  const [a, b] = [shape(before), shape(after)]
  const fails = a === b ? [] : [`the before take films ${a} and the after take ${b}; film both with the same shape and crop size`]
  for (const [side, t] of [['before', before], ['after', after]] as const) {
    if (!t.repro && (!isPair(t) || t.crop))
      fails.push(`the ${side} take films ${shape(t)}; film a before-and-after take with openClip's { shape: 'pair' } and no crop, so both copies fit the clip side by side`)
  }
  if (before.captions.length !== after.captions.length)
    fails.push(`the before take has ${before.captions.length} captions and the after take ${after.captions.length}; caption the same beats in both, so they play in step`)
  return fails
}

/** Renders the take before a change and the take after it as one clip: each whole under its tab, then both stacked, playing each step at the same moment. */
export async function renderCompare(before: string, after: string, out: string, opts: { bar?: Bar; names?: [string, string] } = {}): Promise<Review & { stills: string[]; signals?: Signals }> {
  const fails = checkPair(readTake(before).take, readTake(after).take)
  if (fails.length) return { fails, fixes: [], suggests: [], stills: [] }
  const results = [await pageClip(before, CLIP.compareEndS), await pageClip(after, CLIP.compareEndS)]
  const label = (lines: string[][]) => lines.flatMap((l, i) => l.map(line => `${SIDES[i]}: ${line}`))
  const review: Review = { fails: label(results.map(r => r.fails)), fixes: label(results.map(r => r.fixes)), suggests: label(results.map(r => r.suggests)) }
  if (review.fails.length) return { ...review, stills: [] }
  const pages = results.map(r => r.page!)
  const take = results[1].take
  const scale = take.view?.scale ?? 1
  const [width, height] = await pageSize(pages[1].clip, scale)
  const texts = pages[1].captions.map(c => c.text)
  const subs = pages[1].captions.map(c => c.sub)
  pages[0].captions.forEach((c, i) => {
    if (c.text !== texts[i]) review.suggests.push(`caption ${i + 1} reads "${c.text}" before and "${texts[i]}" after, and the clip shows the after one; caption both takes the same`)
  })
  const clips = [pages[0].clip, pages[1].clip] as [string, string]
  const frames = (await Promise.all(clips.map(frameCount))) as [number, number]
  const beats = pages.map(p => p.captions.map(c => Math.round(c.t * CLIP.fps))) as [number[], number[]]
  const sampled = clips.map(clip => sampleFrames(clip, width, height))
  const { w, h } = sampled[0]
  const edges = beats.map((b, i) => [0, ...b, frames[i]])
  const sample = (i: number, frame: number) => Math.min(sampled[i].frames.length - 1, Math.floor((frame * SAMPLE_FPS) / CLIP.fps))
  const steps = edges.map((e, i) => e.slice(1).map((end, j): [number, number] => [sample(i, e[j]), sample(i, end - 1) + 1])) as [[number, number][], [number, number][]]
  const differs = steps[0].map((_, j) => !!changedBox(sampled[0].frames[steps[0][j][1] - 1], sampled[1].frames[steps[1][j][1] - 1], w, h, CURSOR_AREA))
  if (!differs.some(Boolean)) return { ...review, fails: ['the two takes end every step the same; film the before take on the code before the change'], stills: [] }
  // A wipe, a stack cropped to the change and cards each fit one kind of change and read as a puzzle, so every clip shows both takes with whole pages, the same edit for any change. Waiting through the before take to see the new behavior read as weird, so a pair clip plays the two side by side from its first frame (the owner, 2026-11-25).
  const aligned = alignBeats(beats, frames, Math.round((CLIP.compareHoldS - CLIP.compareEndS) * CLIP.fps))
  const color = pageColor(sampled[1].frames[0], w, h)
  const trim = padBox(contentBox([...sampled[0].frames, ...sampled[1].frames], w, h, color), [width / w, height / h], width, height)
  const page = join(after, 'compare.mp4')
  let captions: Beat[] = []
  let titlePx: number | undefined
  const dir = mkdtempSync(join(tmpdir(), 'clip-tabs-'))
  try {
    // A bug clip is evidence, so it plays each take whole first; a pair clip plays side by side from its first frame.
    const canvas = take.repro ? undefined : CLIP.pairCanvas
    const outScale = canvas?.scale ?? scale
    const background = `0x${color.toString(16).padStart(6, '0')}`
    const style: CardStyle = canvas
      ? opts.names
        ? { labels: opts.names, colors: PARITY_COLOR }
        : { labels: [...SIDES], colors: SIDE_COLOR }
      : { labels: opts.names ?? ['reference', 'beta'], colors: REFERENCE_COLOR }
    const at = await renderReplay(clips, aligned.plan, trim, { width, height, scale, background, frames: aligned.frames, takes: frames, canvas, style, dir }, page)
    const moved = canvas ? 0 : frames[0] + frames[1]
    const end = moved + aligned.frames
    const rendered = await frameCount(page)
    if (rendered !== end) throw new Error(`the page clip has ${rendered} frames, not the ${end} its cards and captions expect`)
    const text = take.textPx && !take.repro ? `, page text at ${phonePt(take.textPx * at.k, (canvas ?? { width }).width)} pt on a phone` : ''
    review.fixes.push(`${canvas ? 'played both' : 'played the before take, the after take, then both'} in ${at.across ? 'columns' : 'rows'} at ${tenth(at.k)}× size${text}`)
    const place = (c: Card, x: number, y: number, from: number, to: number): Mark => ({ file: c.file, x: String(x - c.dx), y: String(y - c.dy), from, to })
    const copies = SIDES.map((side, i) => place(at.card[side], at.x[i], at.y[i], 0, end))
    if (canvas) {
      captions = aligned.starts.map((f, i) => ({ t: (i ? f : 0) / CLIP.fps, text: texts[i], ...(subs[i] ? { sub: subs[i] } : {}) }))
      titlePx = (await renderClip(page, out, { bar: opts.bar, captions, scale: outScale, marks: copies })).titlePx
      return await finishCompare(review, out, take, titlePx, captions, after, pages[1].clip)
    }
    // Each part's first caption starts on the part's first frame, so a take's last caption never plays over the next part.
    const part = (b: number[], at: number, first: number) => b.map((f, i) => (i ? f + at : first))
    const starts = [...part(beats[0], 0, 0), ...part(beats[1], frames[0], frames[0]), ...part(aligned.starts, moved, frames[0] + frames[1])]
    captions = starts.map((f, i) => {
      const idx = i % texts.length
      return { t: f / CLIP.fps, text: texts[idx], ...(subs[idx] ? { sub: subs[idx] } : {}) }
    })
    titlePx = (await renderClip(page, out, { bar: opts.bar, captions, scale, marks: copies, route: take.repro })).titlePx
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return await finishCompare(review, out, take, titlePx, captions, after, pages[1].clip)
}

/** Reviews a rendered before-and-after clip's title, size and length, and writes its stills. */
async function finishCompare(review: Review, out: string, take: Take, titlePx: number | undefined, captions: Beat[], after: string, afterPage: string): Promise<Review & { stills: string[]; signals?: Signals }> {
  // Only a bug clip skips the pair head, so every other compare has the head's small title.
  if (!take.repro && titlePx && titlePx < CLIP.pairHead.titlePx) review.suggests.push(`the title shrank to ${titlePx} px to fit the head's line; shorten the title`)
  review.fails.push(...(await reviewFile(out, take.repro ? CLIP.reproMaxMB : CLIP.maxMB)))
  const seconds = await durationOf(out)
  const max = take.repro ? CLIP.reproMaxSeconds : CLIP.maxSeconds
  if (seconds > max + 0.05) review.fails.push(`${out} runs ${tenth(seconds)} s, over ${max} s; shorten either take`)
  return { ...review, stills: await stills(out, captions, join(after, 'stills-compare')), signals: await clipSignals(afterPage, take) }
}

if (import.meta.main) {
  const [cmd, ...args] = process.argv.slice(2)
  const flag = (name: string) => {
    const at = args.indexOf(`--${name}`)
    return at === -1 ? undefined : args[at + 1]
  }
  if (cmd === 'review' && args[0]) {
    const { take, trail } = readTake(args[0])
    const review = reviewTake(take, trail)
    printReview(review)
    process.exit(review.fails.length ? 1 : 0)
  } else if (cmd === 'render' && args[0] && args[1] && !args[1].startsWith('--')) {
    const tag = flag('tag')
    const title = flag('title')
    const before = flag('before')
    const route = flag('route')
    const build = flag('build')
    const names = flag('names')?.split(',').map(n => n.trim())
    if (readTake(args[0]).take.repro && !route) {
      printReview({ fails: ['a bug clip names the page it films; pass --route <path>, and --build <commit> when you know the build'], fixes: [], suggests: [] })
      process.exit(1)
    }
    const bar = route ? { tag: 'chromium', title: build ? `${route} · ${build}` : route } : tag && title ? { tag, title } : undefined
    const opts = { bar, names: names?.length === 2 ? (names as [string, string]) : undefined }
    const barFails = checkBar(readTake(args[0]).take, opts.bar)
    if (barFails.length) {
      printReview({ fails: barFails, fixes: [], suggests: [] })
      process.exit(1)
    }
    const review = before ? await renderCompare(before, args[0], args[1], opts) : await renderTake(args[0], args[1], opts)
    printReview(review)
    process.exit(review.fails.length ? 1 : 0)
  } else if (cmd === 'pair' && args[0] && args[1] && args[2] && !args[2].startsWith('--')) {
    const tag = flag('tag')
    const title = flag('title')
    const full = args.includes('--full')
    const rawCrop = flag('crop')
    let crop: Crop | undefined
    if (rawCrop) {
      const parts = rawCrop.split(',').map(Number)
      if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) {
        printReview({ fails: [`--crop "${rawCrop}" must be x,y,w,h in CSS px`], fixes: [], suggests: [] })
        process.exit(2)
      }
      crop = { x: parts[0], y: parts[1], w: parts[2], h: parts[3] }
    }
    const rawNames = flag('names')?.split(',').map(n => n.trim()).filter(Boolean)
    const names = rawNames?.length === 2 ? (rawNames as [string, string]) : undefined
    // No --no-spotlight CLI flag: agents reflexively passed it for "clean" shots and stripped spotlights from subtle contrast/alignment pairs (2026-12-15).
    const spotlightIdxs = args.flatMap((a, i) => (a === '--spotlight' ? [i] : []))
    let spotlight: boolean | Crop | Crop[] | undefined
    if (spotlightIdxs.length) {
      const explicit: Crop[] = []
      for (const idx of spotlightIdxs) {
        const next = args[idx + 1]
        if (!next || next.startsWith('--')) continue
        const parts = next.split(',').map(Number)
        if (parts.length !== 4 || parts.some(n => !Number.isFinite(n)) || parts[2] <= 0 || parts[3] <= 0) {
          printReview({ fails: [`--spotlight "${next}" must be x,y,w,h in CSS px with positive w and h`], fixes: [], suggests: [] })
          process.exit(2)
        }
        explicit.push({ x: parts[0], y: parts[1], w: parts[2], h: parts[3] })
      }
      spotlight = explicit.length ? explicit : true
    }
    const review = await renderPair([args[0], args[1]], args[2], { bar: tag && title ? { tag, title } : undefined, scale: Number(flag('scale') ?? 1), full, crop, names, spotlight })
    printReview({ ...review, stills: review.fails.length ? [] : [args[2]] })
    process.exit(review.fails.length ? 1 : 0)
  } else {
    console.error('usage: bun scripts/clip.ts review <take dir> | render <take dir> <out.mp4> [--before <take dir>] [--tag <tag> --title <title>] [--route <path> [--build <commit>] [--names <reference>,<beta>]] | pair <before.png> <after.png> <out.png> [--scale <n>] [--full | --crop x,y,w,h] [--spotlight [x,y,w,h]] [--names <ref>,<ours>] [--tag <tag> --title <title>]')
    process.exit(2)
  }
}
