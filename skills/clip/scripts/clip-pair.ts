import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import {
  CARD,
  CLIP,
  CURSOR_AREA,
  PARITY_COLOR,
  SAMPLE_FPS,
  SIDE_COLOR,
  SIDES,
  SPOTLIGHT,
  type Bar,
  type Box,
  type Card,
  type CardStyle,
  type Crop,
  type ReplayPx,
  type Review,
  type Side,
  type Span,
} from './clip-config.ts'
import { esc, fitTitle, fontStyle, headHtml } from './clip-render.ts'
import { checkTitle, fitCrop, pageSize, run } from './clip-review.ts'

/** Where two RGB frames of `w`×`h` pixels differ, as a box in those pixels, or undefined when they match. A blob under a quarter of the largest one, such as a cursor that moved, does not count unless it exceeds `keepOver`, and neither does one of `minArea` pixels or fewer. */
export function changedBox(a: Uint8Array, b: Uint8Array, w: number, h: number, minArea = 0, keepOver = Infinity): Box | undefined {
  const r = 4
  const on = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) on[i] = Math.max(Math.abs(a[3 * i] - b[3 * i]), Math.abs(a[3 * i + 1] - b[3 * i + 1]), Math.abs(a[3 * i + 2] - b[3 * i + 2])) > 32 ? 1 : 0
  // Grown by r pixels, so the letters of one line join into one blob.
  const grow = (src: Uint8Array, dx: number, dy: number) =>
    src.map((_, i) => {
      const [x, y] = [i % w, Math.floor(i / w)]
      for (let d = -r; d <= r; d++) {
        const [u, v] = [x + d * dx, y + d * dy]
        if (u >= 0 && u < w && v >= 0 && v < h && src[v * w + u]) return 1
      }
      return 0
    })
  const mask = grow(grow(on, 1, 0), 0, 1)
  const blobs: (Box & { area: number })[] = []
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue
    const stack = [start]
    mask[start] = 2
    let [x0, y0, x1, y1, area] = [w, h, 0, 0, 0]
    while (stack.length) {
      const i = stack.pop()!
      const [x, y] = [i % w, Math.floor(i / w)]
      ;[x0, y0, x1, y1, area] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y), area + 1]
      for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]])
        if (u >= 0 && u < w && v >= 0 && v < h && mask[v * w + u] === 1) {
          mask[v * w + u] = 2
          stack.push(v * w + u)
        }
    }
    blobs.push({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, area })
  }
  const big = Math.max(0, ...blobs.map(b => b.area))
  const kept = blobs.filter(b => b.area > minArea && (b.area >= big / 4 || b.area > keepOver))
  if (!kept.length) return undefined
  const [x0, y0] = [Math.min(...kept.map(b => b.x)), Math.min(...kept.map(b => b.y))]
  return { x: x0, y: y0, w: Math.max(...kept.map(b => b.x + b.w)) - x0, h: Math.max(...kept.map(b => b.y + b.h)) - y0 }
}

/** The page area a before-and-after image shows: the changed box, scaled by `unit` to CSS pixels, with 16 px of page around it, at least half the page wide and a quarter tall. The whole page when nothing changed or the area would cover most of it. */
function cropAround(box: Box | undefined, unit: [x: number, y: number], width: number, height: number): Box {
  const page = { x: 0, y: 0, w: width, h: height }
  if (!box) return page
  const span = (start: number, len: number, min: number, size: number) => {
    const n = Math.min(size, Math.max(len + 32, min))
    return [Math.min(Math.max(start + len / 2 - n / 2, 0), size - n), n]
  }
  const [x, w] = span(box.x * unit[0], box.w * unit[0], width / 2, width)
  const [y, h] = span(box.y * unit[1], box.h * unit[1], height / 4, height)
  return w * h > 0.8 * width * height ? page : { x, y, w, h }
}

/** Merged, padded diff clusters in CSS px for CleanShot-style pair spotlighting, plus their share of the `w`×`h` panel. */
export function spotlightBoxes(a: Uint8Array, b: Uint8Array, w: number, h: number): { boxes: Box[]; coverage: number } {
  if (w <= 0 || h <= 0) return { boxes: [], coverage: 0 }
  const { threshold, growPx, mergeGapPx, padPx, minAreaPx } = SPOTLIGHT
  const on = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const d = Math.max(Math.abs(a[3 * i] - b[3 * i]), Math.abs(a[3 * i + 1] - b[3 * i + 1]), Math.abs(a[3 * i + 2] - b[3 * i + 2]))
    if (d > threshold) on[i] = 1
  }
  const dilate = (src: Uint8Array, dx: number, dy: number) => {
    const dst = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let d = -growPx; d <= growPx; d++) {
          const [u, v] = [x + d * dx, y + d * dy]
          if (u >= 0 && u < w && v >= 0 && v < h && src[v * w + u]) {
            dst[y * w + x] = 1
            break
          }
        }
      }
    }
    return dst
  }
  const mask = dilate(dilate(on, 1, 0), 0, 1)
  const boxes: Box[] = []
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue
    const stack = [start]
    mask[start] = 2
    let [x0, y0, x1, y1] = [w, h, 0, 0]
    while (stack.length) {
      const i = stack.pop()!
      const [x, y] = [i % w, Math.floor(i / w)]
      if (x < x0) x0 = x
      if (y < y0) y0 = y
      if (x > x1) x1 = x
      if (y > y1) y1 = y
      for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (u >= 0 && u < w && v >= 0 && v < h && mask[v * w + u] === 1) {
          mask[v * w + u] = 2
          stack.push(v * w + u)
        }
      }
    }
    let rawPx = 0
    let [tx0, ty0, tx1, ty1] = [x1, y1, x0, y0]
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!on[y * w + x]) continue
        rawPx++
        if (x < tx0) tx0 = x
        if (y < ty0) ty0 = y
        if (x > tx1) tx1 = x
        if (y > ty1) ty1 = y
      }
    }
    if (rawPx >= minAreaPx) boxes.push({ x: tx0, y: ty0, w: tx1 - tx0 + 1, h: ty1 - ty0 + 1 })
  }
  let merged = true
  while (merged) {
    merged = false
    for (let i = 0; i < boxes.length && !merged; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const [p, q] = [boxes[i], boxes[j]]
        if (p.x - mergeGapPx <= q.x + q.w && q.x - mergeGapPx <= p.x + p.w && p.y - mergeGapPx <= q.y + q.h && q.y - mergeGapPx <= p.y + p.h) {
          const [nx0, ny0] = [Math.min(p.x, q.x), Math.min(p.y, q.y)]
          boxes[i] = { x: nx0, y: ny0, w: Math.max(p.x + p.w, q.x + q.w) - nx0, h: Math.max(p.y + p.h, q.y + q.h) - ny0 }
          boxes.splice(j, 1)
          merged = true
          break
        }
      }
    }
  }
  const margin = Math.min(2, Math.floor(Math.min(w, h) / 4))
  const padded = boxes.map(b => {
    const x0 = Math.max(margin, b.x - padPx)
    const y0 = Math.max(margin, b.y - padPx)
    const x1 = Math.min(w - margin, b.x + b.w + padPx)
    const y1 = Math.min(h - margin, b.y + b.h + padPx)
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) }
  })
  // mergeGapPx >= 2 * padPx keeps padded boxes disjoint, so their summed area equals their union area.
  const area = padded.reduce((n, b) => n + b.w * b.h, 0)
  return { boxes: padded, coverage: Math.min(1, area / (w * h)) }
}

/** A page clip's frames, ten a second at half size, as RGB. */
export function sampleFrames(clip: string, width: number, height: number): { frames: Uint8Array[]; w: number; h: number } {
  const [w, h] = [Math.round(width / 2), Math.round(height / 2)]
  const raw = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', clip, '-vf', `fps=${SAMPLE_FPS},scale=${w}:${h}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']).stdout
  const size = w * h * 3
  return { frames: Array.from({ length: Math.floor(raw.length / size) }, (_, i) => raw.subarray(i * size, (i + 1) * size)), w, h }
}

/** The page's own background: the color most pixels along an RGB frame's edges have, as 0xRRGGBB. */
export function pageColor(frame: Uint8Array, w: number, h: number): number {
  const counts = new Map<number, number>()
  const add = (i: number) => {
    const c = (frame[3 * i] << 16) | (frame[3 * i + 1] << 8) | frame[3 * i + 2]
    counts.set(c, (counts.get(c) ?? 0) + 1)
  }
  for (let x = 0; x < w; x++) add(x), add((h - 1) * w + x)
  for (let y = 1; y < h - 1; y++) add(y * w), add(y * w + w - 1)
  return [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))[0]
}

/** The box around every pixel of any of the RGB frames that is not the page's `color`, in their pixels, or undefined when every frame is blank. */
export function contentBox(frames: Uint8Array[], w: number, h: number, color: number): Box | undefined {
  const [r, g, b] = [color >> 16, (color >> 8) & 255, color & 255]
  let [x0, y0, x1, y1] = [w, h, -1, -1]
  for (const f of frames)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = 3 * (y * w + x)
        if (Math.max(Math.abs(f[i] - r), Math.abs(f[i + 1] - g), Math.abs(f[i + 2] - b)) <= 32) continue
        ;[x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)]
      }
  return x1 < 0 ? undefined : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

/** A box of sampled pixels, scaled by `unit` to CSS px and grown by `CLIP.comparePadPx` inside the `width`×`height` page, or the whole page when there is no box. */
export function padBox(box: Box | undefined, [ux, uy]: [number, number], width: number, height: number): Box {
  if (!box) return { x: 0, y: 0, w: width, h: height }
  const pad = CLIP.comparePadPx
  const [x, y] = [Math.max(0, box.x * ux - pad), Math.max(0, box.y * uy - pad)]
  return { x, y, w: Math.min(width, (box.x + box.w) * ux + pad) - x, h: Math.min(height, (box.y + box.h) * uy + pad) - y }
}

/** Lines two takes up caption by caption, in frames. Each stretch between two captions, and the lead before the first, plays for the longer take's length, and the shorter take holds its frame for the rest. Both then hold `holdFrames` more at the end. Returns each take's spans, where each caption starts, and the aligned length. */
export function alignBeats(beats: [number[], number[]], frames: [number, number], holdFrames = 0) {
  const edges = beats.map((b, i) => [0, ...b, frames[i]])
  const lengths = edges[0].slice(1).map((_, j) => Math.max(...edges.map(e => e[j + 1] - e[j])))
  lengths[lengths.length - 1] += holdFrames
  const plan = edges.map(e => lengths.map((len, j) => [e[j], e[j + 1], len - (e[j + 1] - e[j])] as Span))
  const starts = lengths.slice(0, -1).map((_, j) => lengths.slice(0, j + 1).reduce((n, l) => n + l, 0))
  return { plan, starts, frames: lengths.reduce((n, l) => n + l, 0) }
}

/** The ffmpeg filters that play `input` span by span into `out`. A span with no frames of its own holds the frame before it. */
function spanGraph(input: string, spans: Span[], out: string): string {
  const parts = spans
    .filter(([a, b, held]) => b - a + held > 0)
    .map(([a, b, held]): Span => (b > a ? [a, b, held] : [Math.max(0, a - 1), Math.max(0, a - 1) + 1, held - 1]))
  const ids = parts.map((_, j) => `${out}_${j}`)
  const head = parts.length > 1 ? `[${input}]split=${parts.length}${ids.map(id => `[${id}i]`).join('')}` : `[${input}]null[${ids[0]}i]`
  const body = parts.map(([a, b, held], j) => `[${ids[j]}i]trim=start_frame=${a}:end_frame=${b},setpts=PTS-STARTPTS${held > 0 ? `,tpad=stop_mode=clone:stop=${held}` : ''}[${ids[j]}]`)
  return [head, ...body, `${ids.map(id => `[${id}]`).join('')}concat=n=${parts.length}:v=1:a=0[${out}]`].join(';')
}

/** Where two cards of `panel` size sit centered on a `width`×`height` page, in CSS px: side by side, before left of after, when `across`, otherwise before above after. Returns each copy's left edge and top, inside its border and under its band. */
function placeCards(panel: { w: number; h: number }, across: boolean, width: number, height: number) {
  const { gapPx: g, bandPx: b, borderPx: e } = CARD
  if (across) {
    const [left, top] = [(width - 2 * panel.w - g - 4 * e) / 2 + e, (height - panel.h - b - e) / 2 + b]
    return { x: [left, left + panel.w + 2 * e + g] as [number, number], y: [top, top] as [number, number] }
  }
  const [left, top] = [(width - panel.w) / 2, (height - 2 * (panel.h + b + e) - g) / 2 + b]
  return { x: [left, left] as [number, number], y: [top, top + panel.h + e + g + b] as [number, number] }
}

/** Where two cards put their copies of a page's `trim` area on a `width`×`height` page, in CSS px: each copy zoomed as far as the page allows, up to `maxK`, under its band and inside its border, centered. Columns put before left of after, rows put before above after; with `rows` the layout picks whichever shows the copies larger, columns on a tie. Returns its zoom, each copy's size, and each copy's left edge and top, without their cards. */
export function cardLayout(trim: Box, width: number, height: number, maxK: number, rows: boolean) {
  const { marginPx: m, gapPx: g, bandPx: b, borderPx: e } = CARD
  const columns = Math.min(maxK, (width - 2 * m - g - 4 * e) / 2 / trim.w, (height - 2 * m - b - e) / trim.h)
  // A tall crop in rows left each copy under half the frame, so a menu or a list showed as a thumbnail (the owner, 2026-11-23).
  const stacked = rows ? Math.min(maxK, (width - 2 * m - 2 * e) / trim.w, (height - 2 * m - g - 2 * (b + e)) / 2 / trim.h) : 0
  const across = columns >= stacked
  const k = across ? columns : stacked
  const panel = { w: trim.w * k, h: trim.h * k }
  return { k, panel, across, ...placeCards(panel, across, width, height) }
}

/** Where a pair clip puts its two cards on the pair canvas, side by side, and how tall the canvas is: as tall as the cards with their margin, up to 16:9 with the head. */
export function pairLayout(trim: Box, maxK: number) {
  const { width } = CLIP.pairCanvas
  const { marginPx: m, bandPx: b, borderPx: e } = CARD
  const at = cardLayout(trim, width, (width * 9) / 16 - CLIP.pairHead.height, maxK, false)
  return { ...at, y: [m + b, m + b] as [number, number], height: m + b + at.panel.h + e + m }
}

/** Where a bug clip puts its cards, in CSS px: both as large as `CLIP.reproStage` allows but never past their own pixels, in columns or rows, on a page just large enough for them and at least `minWidth` wide, centered. */
export function reproLayout(trim: Box) {
  const { marginPx: m, gapPx: g, bandPx: b, borderPx: e } = CARD
  const bound = CLIP.reproStage
  const pair = cardLayout(trim, bound.width, bound.height, 1, true)
  const { w, h } = pair.panel
  const width = Math.max(bound.minWidth, pair.across ? 2 * (w + 2 * e) + g + 2 * m : w + 2 * e + 2 * m)
  const height = pair.across ? b + h + e + 2 * m : 2 * (b + h + e) + g + 2 * m
  return { ...pair, ...placeCards(pair.panel, pair.across, width, height), width, height }
}

/** Renders each side's card for a copy `w`×`h` video px at `scale` video px per CSS px into `dir`, named `name`, labeled `labels` in `colors`: the band, the border and the corners, clear where the copy shows. Returns each card's file with how far its corner sits up and left of the copy's. */
async function cards(dir: string, name: string, scale: number, [w, h]: [number, number], { labels, colors }: CardStyle): Promise<Record<Side, Card>> {
  const [e, b, r, label, pad] = [CARD.borderPx, CARD.bandPx, CARD.radiusPx, CARD.labelPx, 10].map(v => Math.round(v * scale))
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const out = {} as Record<Side, Card>
    for (const side of SIDES) {
      const file = join(dir, `${name}-${side}.png`)
      await page.setContent(
        `${fontStyle()}<div id="c" style="width:${w + 2 * e}px;height:${b + h + e}px;box-sizing:border-box;border:${e}px solid ${colors[side]};border-top:0;border-radius:${r}px;overflow:hidden"><div style="height:${b}px;display:flex;align-items:center;padding:0 ${pad}px;font:700 ${label}px/1 Inter;letter-spacing:0.08em;text-transform:uppercase;background:${colors[side]};color:#fff">${esc(labels[SIDES.indexOf(side)])}</div></div>`,
      )
      await page.evaluate(() => document.fonts.ready)
      await page.locator('#c').screenshot({ path: file, omitBackground: true })
      out[side] = { file, dx: e, dy: b }
    }
    return out
  } finally {
    await browser.close()
  }
}

/** Plays both copies as `plan` lines them up, each cropped to `trim`, on the page's own `background`, into one page clip, and renders their cards into `dir`. On the pair `canvas` they play side by side from the first frame. Otherwise each take of `takes` frames plays whole in its own card first, the before take while the after card waits empty, then the after take while the before take holds its last frame. Returns where the copies sit and each card, in video px. */
export async function renderReplay(
  clips: [string, string],
  plan: Span[][],
  trim: Box,
  { width, height, scale, background, frames, takes, canvas, style, dir }: { width: number; height: number; scale: number; background: string; frames: number; takes: [number, number]; canvas?: { width: number; scale: number }; style: CardStyle; dir: string },
  out: string,
): Promise<ReplayPx & { k: number; across: boolean; card: Record<Side, Card> }> {
  // The take's pixels and the stage's pixels differ on a pair canvas, so a copy can zoom past its CSS size without upscaling.
  const outScale = canvas?.scale ?? scale
  const src = (v: number) => 2 * Math.round((v * scale) / 2)
  const px = (v: number) => 2 * Math.round((v * outScale) / 2)
  const layout = canvas ? pairLayout(trim, scale / outScale) : reproLayout(trim)
  const stage = canvas ? { width: CLIP.pairCanvas.width, height: (layout as ReturnType<typeof pairLayout>).height } : (layout as ReturnType<typeof reproLayout>)
  const crop = { w: src(trim.w), h: src(trim.h), x: 0, y: 0 }
  ;[crop.x, crop.y] = [Math.min(src(trim.x), src(width) - crop.w), Math.min(src(trim.y), src(height) - crop.h)]
  const at: ReplayPx = { crop, w: px(layout.panel.w), h: px(layout.panel.h), x: [px(layout.x[0]), px(layout.x[1])], y: [px(layout.y[0]), px(layout.y[1])] }
  const card = await cards(dir, 'card', outScale, [at.w, at.h], style)
  const renumber = `setpts=N/(${CLIP.fps}*TB)`
  const [W, H] = [px(stage.width), px(stage.height)]
  const replay = [
    ...clips.map((_, i) => `${spanGraph(`r${i}`, plan[i], `s${i}`)};[s${i}]crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},scale=${at.w}:${at.h}:flags=lanczos,setsar=1[p${i}]`),
    // A rounded duration can give the background one frame more than the replay holds, so it stops at a frame count.
    `color=c=${background}:s=${W}x${H}:r=${CLIP.fps},trim=end_frame=${frames}[bg]`,
    `[bg][p0]overlay=x=${at.x[0]}:y=${at.y[0]}:shortest=1[b1]`,
    `[b1][p1]overlay=x=${at.x[1]}:y=${at.y[1]}:shortest=1,setsar=1,format=yuv420p,${renumber}[rep]`,
  ]
  const fit = `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},scale=${at.w}:${at.h}:flags=lanczos,setsar=1,${renumber}`
  const graph = canvas
    ? ['[0:v]null[r0]', '[1:v]null[r1]', ...replay]
    : [
        '[0:v]split=2[f0][r0]',
        '[1:v]split=2[f1][r1]',
        // Each part counts its frames from 0, because a take's cut can start a frame late and concat would fill that gap with a repeated frame.
        `[f0]${fit},tpad=stop_mode=clone:stop=${takes[1]}[w0]`,
        `[f1]${fit},tpad=start=${takes[0]}:start_mode=add:color=${background}[w1]`,
        `color=c=${background}:s=${W}x${H}:r=${CLIP.fps},trim=end_frame=${takes[0] + takes[1]}[wbg]`,
        `[wbg][w0]overlay=x=${at.x[0]}:y=${at.y[0]}:shortest=1[wa]`,
        `[wa][w1]overlay=x=${at.x[1]}:y=${at.y[1]}:shortest=1,setsar=1,format=yuv420p,${renumber}[whole]`,
        ...replay,
        '[whole][rep]concat=n=2:v=1:a=0[rep2]',
      ]
  await run(['ffmpeg', '-v', 'error', '-y', '-i', clips[0], '-i', clips[1], '-filter_complex', graph.join(';'), '-map', canvas ? '[rep]' : '[rep2]', '-c:v', 'libx264', '-crf', '16', '-r', String(CLIP.fps), out])
  return { ...at, k: layout.k, across: layout.across, card }
}

/** Puts the still before a change beside or above the still after it, both cropped to the area where they differ (or the full image with `full`, or an explicit CSS-px `crop`), each in its card, under an optional head, as one PNG. Sparse diffs automatically shade unchanged pixels outside padded cutouts (`spotlight`: `false` disables, `true` forces auto clusters, or explicit CSS-px `Crop` box(es)). `scale` is how many image pixels each CSS px takes, so the cards and the head keep their size beside the page. Returns its review. */
export async function renderPair(
  images: [before: string, after: string],
  out: string,
  { bar, scale = 1, full = false, crop, names, spotlight }: { bar?: Bar; scale?: number; full?: boolean; crop?: Crop; names?: [string, string]; spotlight?: boolean | Crop | Crop[] } = {},
): Promise<Review> {
  const review: Review = { fails: [], fixes: [], suggests: [] }
  const sizes = await Promise.all(images.map(f => pageSize(f, scale)))
  if (sizes[0].join() !== sizes[1].join()) return { ...review, fails: [`the before still is ${sizes[0].map(n => n * scale).join('x')} and the after still ${sizes[1].map(n => n * scale).join('x')}; take both at one size`] }
  const [width, height] = sizes[1]
  const [qw, qh] = [Math.round(width / 2), Math.round(height / 2)]
  const rgb = images.map(f => Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', f, '-vf', `scale=${qw}:${qh}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']).stdout)
  const box = changedBox(rgb[0], rgb[1], qw, qh, 0, CURSOR_AREA)
  if (!box) return { ...review, fails: ['the two stills show the same thing; take the before still on the code before the change'] }
  const c = crop ? fitCrop(crop, { width, height }) : full ? { x: 0, y: 0, w: width, h: height } : cropAround(box, [width / qw, height / qh], width, height)
  if (c.w <= 0 || c.h <= 0) return { ...review, fails: [`crop ${JSON.stringify(crop)} leaves an empty area inside ${width}x${height}`] }
  let spots: Box[] = []
  let darkPage = false
  if (spotlight !== false) {
    const [imgW, imgH] = [Math.round(width * scale), Math.round(height * scale)]
    const [cw, ch] = [Math.max(1, Math.round(c.w)), Math.max(1, Math.round(c.h))]
    const cropW = Math.min(imgW, Math.max(1, Math.round(c.w * scale)))
    const cropH = Math.min(imgH, Math.max(1, Math.round(c.h * scale)))
    const cropX = Math.max(0, Math.min(imgW - cropW, Math.round(c.x * scale)))
    const cropY = Math.max(0, Math.min(imgH - cropH, Math.round(c.y * scale)))
    const panelRgb = images.map(
      f => Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', f, '-vf', `crop=${cropW}:${cropH}:${cropX}:${cropY},scale=${cw}:${ch}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']).stdout,
    )
    if (typeof spotlight === 'object') {
      const requested = Array.isArray(spotlight) ? spotlight : [spotlight]
      for (const s of requested) {
        const x0 = Math.max(0, s.x - c.x)
        const y0 = Math.max(0, s.y - c.y)
        const x1 = Math.min(c.w, s.x + s.w - c.x)
        const y1 = Math.min(c.h, s.y + s.h - c.y)
        if (x1 > x0 && y1 > y0) spots.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
      }
      if (!spots.length) return { ...review, fails: [`spotlight ${JSON.stringify(spotlight)} falls outside the ${c.w}x${c.h} cropped area`] }
    } else {
      const found = spotlightBoxes(panelRgb[0], panelRgb[1], cw, ch)
      const auto = found.boxes.length > 0 && found.boxes.length <= SPOTLIGHT.maxBoxes && found.coverage <= SPOTLIGHT.maxCoverage
      if (spotlight === true ? found.boxes.length > 0 : auto) {
        const [sx, sy] = [c.w / cw, c.h / ch]
        spots = found.boxes.map(b => ({ x: b.x * sx, y: b.y * sy, w: b.w * sx, h: b.h * sy }))
      }
    }
    if (spots.length) {
      const bg = pageColor(panelRgb[1], cw, ch)
      const luma = 0.299 * ((bg >> 16) & 255) + 0.587 * ((bg >> 8) & 255) + 0.114 * (bg & 255)
      darkPage = luma < SPOTLIGHT.darkLumaMax
    }
  }
  const src = images.map(f => `data:image/png;base64,${readFileSync(f).toString('base64')}`)
  // The stills sit in the same cards as a clip's copies, side by side when both fit the page's width or each is taller than wide, because two phone screens stacked made a strip four times as tall as wide (the owner, 2026-11-26).
  const { marginPx: m, gapPx: g, bandPx: b, borderPx: e, radiusPx: r, labelPx } = CARD
  const colors = names ? PARITY_COLOR : SIDE_COLOR
  const labels: readonly [string, string] = names ?? SIDES
  const across = 2 * c.w <= width || c.h > c.w
  const overlay = (i: number) => {
    if (!spots.length) return ''
    const sr = SPOTLIGHT.radiusPx
    const cutouts = spots.map(s => `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="${sr}" fill="black"/>`).join('')
    const edges = darkPage ? spots.map(s => `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="${sr}" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="1"/>`).join('') : ''
    return `<svg style="position:absolute;inset:0;width:${c.w}px;height:${c.h}px;pointer-events:none" viewBox="0 0 ${c.w} ${c.h}"><defs><mask id="spot-${i}"><rect x="0" y="0" width="${c.w}" height="${c.h}" fill="white"/>${cutouts}</mask></defs><rect x="0" y="0" width="${c.w}" height="${c.h}" fill="rgba(0,0,0,${SPOTLIGHT.alpha})" mask="url(#spot-${i})"/>${edges}</svg>`
  }
  const card = (side: Side, i: number) =>
    `<div style="box-sizing:border-box;border:${e}px solid ${colors[side]};border-top:0;border-radius:${r}px;overflow:hidden;${i ? (across ? `margin-left:${g}px` : `margin-top:${g}px`) : ''}"><div style="height:${b}px;display:flex;align-items:center;padding:0 10px;font:700 ${labelPx}px/1 Inter;letter-spacing:0.08em;text-transform:uppercase;background:${colors[side]};color:#fff">${esc(labels[i])}</div><div style="position:relative;overflow:hidden;width:${c.w}px;height:${c.h}px"><img src="${src[i]}" style="position:absolute;left:${-c.x}px;top:${-c.y}px;width:${width}px;height:${height}px;max-width:none">${overlay(i)}</div></div>`
  const stageW = (across ? 2 : 1) * (c.w + 2 * e) + (across ? g : 0) + 2 * m
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ deviceScaleFactor: scale })
    await page.setContent(
      `${fontStyle()}<div id="stage" style="width:${stageW}px;background:#fafafa">${bar ? headHtml(bar, stageW, true) : ''}<div style="padding:${m}px;display:flex;flex-direction:${across ? 'row' : 'column'};align-items:flex-start">${SIDES.map(card).join('')}</div></div>`,
    )
    await page.evaluate(() => document.fonts.ready)
    if (bar) {
      checkTitle(bar.tag, bar.title)
      const titlePx = await fitTitle(page, CLIP.pairHead.stillTitlePx)
      if (titlePx < CLIP.pairHead.stillTitlePx) review.suggests.push(`the title shrank to ${titlePx} px to fit the head's line; shorten the title`)
    }
    await page.locator('#stage').screenshot({ path: out })
  } finally {
    await browser.close()
  }
  return review
}
