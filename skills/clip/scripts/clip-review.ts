import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { CLIP, type Bar, type Beat, type Crop, type Review, type Signals, type Take, type TrailRow } from './clip-config.ts'

export async function run(cmd: string[]): Promise<string> {
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`${cmd[0]} exited ${code}: ${err.trim().slice(0, 300)}`)
  return out
}

export const durationOf = async (file: string) =>
  Number((await run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file])).trim())

export const pageSize = async (clip: string, scale: number) =>
  (await run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', clip]))
    .trim()
    .split(',')
    .map(n => Number(n) / scale)

export const frameCount = async (clip: string) =>
  Number((await run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', clip])).trim())

/** How tall a page's text shows in a phone's X feed, in points, for a clip `width` CSS px wide. */
export const phonePt = (textPx: number, width: number) => tenth((textPx * CLIP.feedPt) / width)

const quantile = (sorted: number[], q: number) => sorted[Math.floor(q * (sorted.length - 1))] ?? 0
export const tenth = (n: number) => Math.round(n * 10) / 10

/** How the drawn cursor tracked the real pointer, and each way it went wrong. Rows before `from` are setup outside the clip. */
export function checkTrail(trail: TrailRow[], from = 0) {
  const rows = trail.filter(r => r[0] >= from)
  /** The drawn cursor reverses on one axis while the pointer keeps its direction there. */
  const turnedBackAlone = (r: TrailRow[], i: number, drawn: 2 | 3, real: 4 | 5) => {
    const a = r[i - 1][drawn] - r[i - 2][drawn]
    const b = r[i][drawn] - r[i - 1][drawn]
    const ta = r[i - 1][real] - r[i - 2][real]
    const tb = r[i][real] - r[i - 1][real]
    return a * b < 0 && Math.abs(a) > 0.5 && Math.abs(b) > 0.5 && ta * tb >= 0 && (ta !== 0 || tb !== 0)
  }
  const side = (down: number) => {
    const r = rows.filter(x => x[1] === down)
    let flips = 0
    const lags: number[] = []
    for (let i = 2; i < r.length; i++) {
      flips += Number(turnedBackAlone(r, i, 2, 4)) + Number(turnedBackAlone(r, i, 3, 5))
      lags.push(Math.hypot(r[i][2] - r[i][4], r[i][3] - r[i][5]))
    }
    lags.sort((x, y) => x - y)
    return { frames: r.length, flips, p95Lag: tenth(quantile(lags, 0.95)), maxLag: tenth(quantile(lags, 1)) }
  }
  const handRestMs = 200
  const pressJumps: number[] = []
  const gaps: number[] = []
  let lastMove = 0
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][1] === 1 && rows[i - 1][1] === 0) pressJumps.push(tenth(Math.hypot(rows[i - 1][2] - rows[i - 1][4], rows[i - 1][3] - rows[i - 1][5])))
    if (rows[i][1] === 1 && (rows[i][4] !== rows[i - 1][4] || rows[i][5] !== rows[i - 1][5])) {
      if (lastMove && rows[i][0] - lastMove < handRestMs) gaps.push(rows[i][0] - lastMove)
      lastMove = rows[i][0]
    }
  }
  gaps.sort((x, y) => x - y)
  const held = side(1)
  const free = side(0)
  const snap = Math.max(0, ...pressJumps)
  const heldGapP90 = Math.round(quantile(gaps, 0.9))
  const problems: string[] = []
  if (held.flips) problems.push(`the cursor turned back on its own ${held.flips} times while a button was down`)
  if (held.maxLag > CLIP.heldLagPx) problems.push(`the cursor left the pointer by ${held.maxLag} px while a button was down, over ${CLIP.heldLagPx} px`)
  if (free.flips > CLIP.freeFlips) problems.push(`the cursor turned back ${free.flips} times on free moves, over ${CLIP.freeFlips}, so its spring may diverge`)
  if (snap > CLIP.pressJumpPx) problems.push(`the cursor jumped ${snap} px at a press, over ${CLIP.pressJumpPx} px, so let it settle before the press`)
  if (heldGapP90 > CLIP.heldGapMs) problems.push(`pointer moves came ${heldGapP90} ms apart while a button was down, over ${CLIP.heldGapMs} ms, so a stroke grows in jumps; move with Clip.over`)
  return { held, free, pressJumps, heldGapP90, problems }
}

export function checkCaption(text: string) {
  const t = text.trim()
  if (!t) throw new Error('a caption needs text or keys')
  if (t.split(/\s+/).length > CLIP.captionWords) throw new Error(`caption "${text}" has more than ${CLIP.captionWords} words; say it shorter`)
  if (/^[a-z]/.test(t)) throw new Error(`caption "${text}" starts a sentence, so it starts with a capital, as in "Draw a note"`)
  if (/\.$/.test(t)) throw new Error(`caption "${text}" ends without a period`)
  // A second platform's name hedges for viewers the clip does not have.
  const stack = t.match(/\b(windows|linux|android|ios|iphone|firefox|safari|chrome|mac|macos|pc)\b/i)
  if (stack) throw new Error(`caption "${text}" speaks to a Mac Chrome viewer in Mac keys, naming no platform or browser: "${stack[0]}"`)
}

/** Fixes what a caption can lose by accident: a lowercase start and a closing period. */
export const fixCaption = (text: string) => {
  const t = text.trim().replace(/\.$/, '')
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Trims surrounding whitespace and a trailing period or CJK full stop from an optional secondary caption line. */
export const fixSubCaption = (text: string) => text.trim().replace(/[.。]$/, '')

const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/

export function checkSubCaption(text: string) {
  const t = text.trim()
  if (!t) throw new Error('a secondary caption needs text or keys')
  if (/[.。]$/.test(t)) throw new Error(`secondary caption "${text}" ends without a period`)
  const plain = t.replace(/\[[^\]]+\]/g, '').trim()
  if (CJK_RE.test(plain)) {
    if (plain.replace(/\s+/g, '').length > 24) throw new Error(`secondary caption "${text}" has more than 24 characters; say it shorter`)
  } else if (plain && plain.split(/\s+/).length > CLIP.captionWords) {
    throw new Error(`secondary caption "${text}" has more than ${CLIP.captionWords} words; say it shorter`)
  }
}

export function checkTitle(tag: string, title: string) {
  if (!/^[a-z]{2,12}$/.test(tag)) throw new Error(`tag "${tag}" must be one lowercase word, such as board or table`)
  if (title !== title.toLowerCase() || title.split(/\s+/).length > CLIP.titleWords)
    throw new Error(`title "${title}" must be lowercase and at most ${CLIP.titleWords} words`)
}

/** libx264 needs even sides, and a crop past the viewport fails, so a crop is rounded and clamped instead of refused. */
export function fitCrop(c: Crop, view: { width: number; height: number } = CLIP.wide): Crop {
  const even = (n: number) => Math.round(n / 2) * 2
  const floorEven = (n: number) => Math.floor(n / 2) * 2
  const x = Math.max(0, even(c.x))
  const y = Math.max(0, even(c.y))
  return { x, y, w: floorEven(Math.min(c.w, view.width - x)), h: floorEven(Math.min(c.h, view.height - y)) }
}

/** The rules a take can break before it is rendered, with what render fixes on its own and what would make it better. */
/** `cutS` is the still time render cuts, so the length rules judge the clip a viewer gets. */
export const isX = (take: Take) => take.view?.width === CLIP.x.width
export const isPair = (take: Take) => take.view?.width === CLIP.pair.width && take.view.height === CLIP.pair.height

/** An X-shape clip may go out on X alone, where the title bar is its headline, and a pair clip's head carries its title. */
export function checkBar(take: Take, bar?: Bar): string[] {
  if (bar) return []
  if (isX(take)) return ['an X-shape clip needs a title bar; render it with --tag <tag> --title "<title>"']
  return isPair(take) ? ['a before-and-after clip needs a title bar; render it with --tag <tag> --title "<title>"'] : []
}

export function reviewTake(take: Take, trail: TrailRow[], { x = isX(take), cutS = 0 }: { x?: boolean; cutS?: number } = {}): Review {
  const fails = [...checkTrail(trail, take.trailFrom).problems]
  const fixes: string[] = []
  const suggests: string[] = []
  const filmed = (take.endMs - take.startMs) / 1000 + CLIP.stillLeadS
  const seconds = filmed - cutS
  const max = take.repro ? CLIP.reproMaxSeconds : CLIP.maxSeconds
  if (seconds > max) fails.push(`the clip runs ${tenth(seconds)} s, over ${max} s; cut a beat or tighten the waits`)
  else if (x && seconds > CLIP.xSeconds) suggests.push(`the clip runs ${tenth(seconds)} s; an X clip reads best at ${CLIP.xSeconds} s or less, so tighten the waits between beats`)
  for (const c of take.captions) {
    const fixed = fixCaption(c.text)
    if (fixed !== c.text) fixes.push(`caption "${c.text}" renders as "${fixed}"`)
    try {
      checkCaption(fixed)
    } catch (e) {
      fails.push((e as Error).message)
    }
    if (c.sub !== undefined) {
      const fixedSub = fixSubCaption(c.sub)
      if (fixedSub !== c.sub) fixes.push(`secondary caption "${c.sub}" renders as "${fixedSub}"`)
      try {
        checkSubCaption(fixedSub)
      } catch (e) {
        fails.push((e as Error).message)
      }
    }
  }
  if (!take.captions.length) suggests.push('the clip has no captions, and a muted autoplay shows nothing to read; add a beat per action')
  else if (take.captions[0].t + CLIP.stillLeadS > CLIP.firstBeatS)
    suggests.push(`the first caption shows at ${tenth(take.captions[0].t + CLIP.stillLeadS)} s; open on the action, within ${CLIP.firstBeatS} s`)
  take.captions.forEach((c, i) => {
    const s = (i + 1 < take.captions.length ? take.captions[i + 1].t : filmed - CLIP.stillLeadS) - c.t
    if (s < CLIP.beatMinS) fails.push(`"${c.text}" shows for ${tenth(s)} s, under ${CLIP.beatMinS} s; hold that beat longer`)
  })
  const last = take.captions.at(-1)
  const held = last && filmed - CLIP.stillLeadS - last.t
  if (take.repro && held !== undefined && held < CLIP.reproHoldS)
    fails.push(`the clip ends ${tenth(held)} s after its last caption; end on the wrong state with read(${CLIP.reproHoldS * 1000}), so the reader sees it`)
  const view = take.view ?? CLIP.wide
  const crop = take.crop && fitCrop(take.crop, view)
  if (crop && JSON.stringify(crop) !== JSON.stringify(take.crop)) fixes.push(`the crop ${JSON.stringify(take.crop)} renders as ${JSON.stringify(crop)}`)
  if (x && !take.textPx) suggests.push('the take has no text size, so review cannot judge it on a phone; record it again')
  else if (x && take.textPx) {
    const width = crop?.w ?? view.width
    const pt = phonePt(take.textPx, width)
    const widest = Math.floor((take.textPx * CLIP.feedPt) / CLIP.phoneTextPt)
    if (pt < CLIP.phoneTextPt)
      fails.push(`the page's ${take.textPx} px text shows at ${pt} pt in a phone's X feed, under ${CLIP.phoneTextPt} pt; film with openClip's { shape: 'x' }, or crop it at most ${widest} px wide`)
  }
  return { fails, fixes, suggests }
}

/** The rules a rendered file can break. */
export async function reviewFile(file: string, maxMB = CLIP.maxMB): Promise<string[]> {
  const fails: string[] = []
  const [rate] = (await run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'default=nw=1:nk=1', file])).trim().split('\n')
  const [num, den] = rate.split('/').map(Number)
  if (Math.round(num / (den || 1)) !== CLIP.fps) fails.push(`${file} plays at ${rate} fps, not ${CLIP.fps}`)
  const mb = statSync(file).size / 2 ** 20
  if (mb > maxMB) fails.push(`${file} is ${tenth(mb)} MB, over ${maxMB} MB`)
  return fails
}

export const readTake = (dir: string) => ({
  take: JSON.parse(readFileSync(join(dir, 'take.json'), 'utf8')) as Take,
  trail: JSON.parse(readFileSync(join(dir, 'trail.json'), 'utf8')) as TrailRow[],
})

/** Cuts the clip out of a take's video at 60 fps, cropped, and returns its captions on the cut's clock. */
export async function cut(take: Take, raw: string): Promise<Beat[]> {
  const view = take.view ?? CLIP.wide
  const crop = take.crop && fitCrop(take.crop, view)
  const s = view.scale
  const vf = [crop && `crop=${crop.w * s}:${crop.h * s}:${crop.x * s}:${crop.y * s}`, `fps=${CLIP.fps}`].filter(Boolean).join(',')
  const from = (take.startMs / 1000 - CLIP.stillLeadS).toFixed(3)
  await run(['ffmpeg', '-v', 'error', '-y', '-ss', from, '-to', (take.endMs / 1000).toFixed(3), '-i', take.video, '-vf', vf, '-an', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', raw])
  return take.captions.map(c => ({
    t: Math.round((c.t + CLIP.stillLeadS) * 1000) / 1000,
    text: fixCaption(c.text),
    ...(c.sub !== undefined ? { sub: fixSubCaption(c.sub) } : {}),
  }))
}

/** The stretches of a video with `scale` pixels per CSS pixel where nothing on screen changes, as [from, to] seconds. */
export async function stillStretches(file: string, scale = 1): Promise<[number, number][]> {
  const [w, h] = (await run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file])).trim().split(',').map(Number)
  // Each frame's share of pixels that moved more than a few gray levels from the frame before, which signalstats prints as YAVG out of 255.
  const vf = `format=gray,tblend=all_mode=difference,lut=c0='if(gt(val,${CLIP.stillLevel}),255,0)',signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`
  const out = await run(['ffmpeg', '-v', 'error', '-i', file, '-vf', vf, '-an', '-f', 'null', '-'])
  const changed = [...out.matchAll(/pts_time:([\d.]+)\s+lavfi\.signalstats\.YAVG=([\d.e-]+)/g)].map(
    m => [Number(m[1]), ((Number(m[2]) / 255) * w * h) / scale ** 2] as [number, number],
  )
  return stillRuns(changed, await durationOf(file))
}

/** Runs of at least `stillMinS` where each frame changes at most `caretPx` CSS px² from the one before, from [second, CSS px² changed] per frame. */
export function stillRuns(changed: [number, number][], duration: number): [number, number][] {
  const spans: [number, number][] = []
  let from: number | undefined
  for (const [t, px] of changed) {
    const previousFrame = Math.max(0, t - 1 / CLIP.fps)
    if (px <= CLIP.caretPx) from ??= previousFrame
    else {
      if (from !== undefined && t - from >= CLIP.stillMinS) spans.push([from, t])
      from = undefined
    }
  }
  if (from !== undefined && duration - from >= CLIP.stillMinS) spans.push([from, duration])
  return spans.map(([a, b]) => [Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000])
}

/** The still frames to cut: each still stretch, split where a caption starts, keeps at most `stillMaxS`, or `endHoldS` at the end, plus any `read` hold in it, and each caption keeps `beatMinS`. */
export function squeezePlan(stills: [number, number][], starts: number[], duration: number, holds: [number, number][] = [], endHoldS = CLIP.endHoldS): [number, number][] {
  const cuts: [number, number][] = []
  for (const [from, to] of stills) {
    const edges = [from, ...starts.filter(s => s > from && s < to), to]
    for (let i = 0; i + 1 < edges.length; i++) {
      const [a, b] = [edges[i], edges[i + 1]]
      const read = Math.max(0, ...holds.filter(([h0, h1]) => h0 < b && h1 > a).map(([, h1]) => h1))
      const keepTo = Math.min(b, Math.max(a + (b >= duration - 0.02 ? endHoldS : CLIP.stillMaxS), read))
      if (b - keepTo > 0.05) cuts.push([keepTo, b])
    }
  }
  starts.forEach((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1] : duration
    const inside = cuts.filter(([a]) => a >= s && a < end)
    let short = CLIP.beatMinS - (end - s - inside.reduce((n, [a, b]) => n + b - a, 0))
    for (const c of inside.reverse()) {
      if (short <= 0) break
      const back = Math.min(short, c[1] - c[0])
      c[0] += back
      short -= back
    }
  })
  return cuts.filter(([a, b]) => b - a > 0.05).map(([a, b]) => [Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000] as [number, number])
}

/** Moves each caption earlier by the cut time before it. */
export const shiftBeats = (beats: Beat[], cuts: [number, number][]): Beat[] =>
  beats.map(b => ({ ...b, t: Math.round((b.t - cuts.filter(([, to]) => to <= b.t + 1e-6).reduce((n, [a, c]) => n + c - a, 0)) * 1000) / 1000 }))

/** Drops the cut frames. The frames on either side of a still cut are the same picture, so the cut does not show. */
export async function squeeze(raw: string, cuts: [number, number][], out: string) {
  const drop = cuts.map(([a, b]) => `gte(t,${a.toFixed(3)})*lt(t,${b.toFixed(3)})`).join('+')
  await run(['ffmpeg', '-v', 'error', '-y', '-i', raw, '-vf', `select='not(${drop})',setpts=N/(${CLIP.fps}*TB)`, '-an', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(CLIP.fps), out])
}

/** The percent of pixels that differ by more than `threshold` between two gray frames of one size. */
export function changedPct(a: Uint8Array, b: Uint8Array, threshold = CLIP.resultLevel) {
  if (a.length !== b.length) throw new Error(`frames of ${a.length} and ${b.length} pixels do not compare`)
  let n = 0
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > threshold) n++
  return Math.round((100 * n) / (a.length || 1))
}

async function grayFrame(file: string, t: number): Promise<Uint8Array> {
  const cmd = ['ffmpeg', '-v', 'error', '-ss', Math.max(0, t).toFixed(3), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' })
  const [bytes, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), proc.exited])
  if (code !== 0 || !bytes.byteLength) throw new Error(`ffmpeg read no frame of ${file} at ${t} s`)
  return new Uint8Array(bytes)
}

/** Reads a clip's signals off the clip before its bars: when something first moves, how much of it moves, and how much its last frame differs from its first. */
export async function clipSignals(clip: string, take: Take): Promise<Signals> {
  const duration = await durationOf(clip)
  const view = take.view ?? CLIP.wide
  const still = await stillStretches(clip, view.scale)
  const width = take.crop ? fitCrop(take.crop, view).w : view.width
  return {
    seconds: tenth(duration),
    firstMotionS: still[0] && still[0][0] < 0.05 ? tenth(still[0][1]) : 0,
    movingPct: Math.round(100 * (1 - still.reduce((n, [a, b]) => n + b - a, 0) / duration)),
    resultPct: changedPct(await grayFrame(clip, 0), await grayFrame(clip, duration - 0.1)),
    ...(take.textPx ? { textPt: phonePt(take.textPx, width) } : {}),
  }
}

export const printReview = ({ fails, fixes, suggests, stills = [], signals }: Review & { stills?: string[]; signals?: Signals }) => {
  for (const f of fails) console.log(`FAIL  ${f}`)
  for (const f of fixes) console.log(`FIXED ${f}`)
  for (const s of suggests) console.log(`TRY   ${s}`)
  if (!fails.length && !fixes.length && !suggests.length) console.log('OK    nothing to fix or try')
  for (const s of stills) console.log(`STILL ${s}`)
  if (signals) {
    const text = signals.textPt ? `, page text at ${signals.textPt} pt on a phone` : ''
    console.log(
      `SIGNALS ${signals.seconds} s, first motion at ${signals.firstMotionS} s, moving ${signals.movingPct}% of the time, the result changes ${signals.resultPct}% of the frame${text}`,
    )
  }
}
