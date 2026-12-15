import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  alignBeats,
  captionWindows,
  cardLayout,
  changedBox,
  changedPct,
  checkBar,
  checkCaption,
  checkPair,
  checkSubCaption,
  checkTitle,
  checkTrail,
  CLIP,
  CLIP_CONFIG,
  contentBox,
  fitCrop,
  fixCaption,
  fixSubCaption,
  openClip,
  padBox,
  pageColor,
  pairLayout,
  projectShape,
  renderClip,
  renderCompare,
  renderPair,
  reproLayout,
  reviewTake,
  shiftBeats,
  spotlightBoxes,
  squeezePlan,
  stillRuns,
  type Take,
  type TrailRow,
} from './clip.ts'

const trail = (n: number, at: (i: number) => [number, number, number, number, number]): TrailRow[] =>
  Array.from({ length: n }, (_, i) => [i * (1000 / 60), ...at(i)] as TrailRow)

const take = (captions: Take['captions'], seconds = 10): Take => ({ video: 'clip.webm', startMs: 200, endMs: 200 + seconds * 1000, trailFrom: 0, captions, view: CLIP.x, textPx: 16 })

describe('the cursor trail', () => {
  test('passes a cursor glued to the pointer while held and settling on free moves', () => {
    const t = trail(120, i => (i < 60 ? [0, i * 2 - (i < 50 ? 3 : 0), 0, i * 2, 0] : [1, i * 2, 0, i * 2, 0]))
    expect(checkTrail(t).problems).toEqual([])
  })

  test('fails a spring that diverges while a button is down', () => {
    const t = trail(60, i => [1, i * 3 + (i % 2 ? 9 : -9), 0, i * 3, 0])
    const { problems } = checkTrail(t)
    expect(problems.some(p => p.includes('turned back on its own'))).toBe(true)
    expect(problems.some(p => p.includes('left the pointer'))).toBe(true)
  })

  test('fails a jump at a press and skips setup before filming', () => {
    const t = trail(20, i => (i < 10 ? [0, 100, 0, 140, 0] : [1, 140, 0, 140, 0]))
    expect(checkTrail(t).problems).toEqual([expect.stringContaining('jumped 40 px at a press')])
    expect(checkTrail(t, t[9][0] + 1).problems).toEqual([])
  })

  test('fails pointer moves that arrive in uneven jumps while a button is down', () => {
    const t = trail(90, i => [1, Math.floor(i / 3) * 6, 0, Math.floor(i / 3) * 6, 0])
    expect(checkTrail(t).problems).toEqual([expect.stringContaining('50 ms apart')])
  })
})

describe('a take', () => {
  test('passes the debut pace, fixes minor caption issues, and fails short beats or overlong chat/repro clips', () => {
    expect(reviewTake(take([{ t: 0.45, text: 'Draw a note' }, { t: 4.9, text: 'Add a shape' }, { t: 8.2, text: 'Connect them' }, { t: 11, text: 'Sketch with the pen' }], 14.6), [], { x: true })).toEqual({ fails: [], fixes: [], suggests: [] })
    const fixed = reviewTake(take([{ t: 0.4, text: 'draw a note.' }]), [])
    expect(fixed.fixes).toEqual(['caption "draw a note." renders as "Draw a note"'])
    expect(fixed.fails).toEqual([])

    const short = reviewTake(take([{ t: 0.4, text: 'Draw a note' }, { t: 1, text: 'Add a shape' }], 21), [])
    expect(short.fails).toEqual([expect.stringContaining('runs 21.2 s'), expect.stringContaining('"Draw a note" shows for 0.6 s')])

    const repro = (captions: Take['captions'], seconds: number): Take => ({ ...take(captions, seconds), view: CLIP.repro, repro: true })
    expect(reviewTake(repro([{ t: 0.4, text: 'Type check' }, { t: 27, text: 'Only ch keeps the mark' }], 30), []).fails).toEqual([])
    expect(reviewTake(repro([{ t: 0.4, text: 'Type check' }, { t: 28.5, text: 'Only ch keeps the mark' }], 30), []).fails).toEqual([expect.stringContaining('read(2000)')])
    expect(reviewTake(repro([{ t: 0.4, text: 'Type check' }, { t: 60, text: 'Only ch keeps the mark' }], 63), []).fails).toEqual([expect.stringContaining('over 60 s')])
  })

  test('squeezes long still stretches while preserving caption read times, end holds, and read() holds', () => {
    expect(squeezePlan([[1.1, 3.3]], [0.2, 3.1, 5.9], 9)).toEqual([[1.5, 3.1]])
    expect(squeezePlan([[0.3, 1.5]], [0.2, 1.5], 4)).toEqual([[1.4, 1.5]])
    expect(squeezePlan([[7.5, 10]], [0.2, 4], 10)).toEqual([[8.1, 10]])
    expect(squeezePlan([[2, 2.3]], [0.2], 6)).toEqual([])
    expect(squeezePlan([[7.5, 10]], [0.2, 4], 10, [], CLIP.compareEndS)).toEqual([[7.9, 10]])
    expect(squeezePlan([[11.4, 14]], [0.2, 9], 14, [[11.4, 13.4]])).toEqual([[13.4, 14]])
    expect(shiftBeats([{ t: 0.2, text: 'A' }, { t: 3.1, text: 'B' }, { t: 5.9, text: 'C' }], [[1.8, 3.1], [5, 5.5]])).toEqual([
      { t: 0.2, text: 'A' },
      { t: 1.8, text: 'B' },
      { t: 4.1, text: 'C' },
    ])
    expect(reviewTake(take([{ t: 0.4, text: 'Draw a note' }, { t: 15, text: 'Connect them' }], 17), [], { x: true, cutS: 4 })).toEqual({ fails: [], fixes: [], suggests: [] })
  })

  test('enforces X phone text readability, X pace hints, opening timing, and required title bars', () => {
    const wide = { ...take([{ t: 0.4, text: 'Delete the whole table' }]), view: CLIP.wide, crop: { x: 0, y: 0, w: 1100, h: 720 } }
    expect(reviewTake(wide, [], { x: true }).fails).toEqual([expect.stringContaining('shows at 4.5 pt')])
    expect(reviewTake(wide, []).fails).toEqual([])
    expect(reviewTake({ ...wide, textPx: undefined }, [], { x: true }).suggests).toEqual([expect.stringContaining('no text size')])

    const long = take([{ t: 2, text: 'Draw a note' }, { t: 15, text: 'Connect them' }], 17)
    expect(reviewTake(long, []).suggests).toEqual([expect.stringContaining('an X clip reads best'), expect.stringContaining('the first caption shows at 2.2 s')])
    expect(reviewTake({ ...long, view: CLIP.wide }, []).suggests).toEqual([expect.stringContaining('the first caption shows at 2.2 s')])

    const one = take([{ t: 0.4, text: 'Draw a note' }])
    expect(checkBar(one)).toEqual([expect.stringContaining('needs a title bar')])
    expect(checkBar(one, { tag: 'board', title: 'notes in your doc' })).toEqual([])
    expect(checkBar({ ...one, view: CLIP.wide })).toEqual([])
    expect(checkBar({ ...one, view: CLIP.pair })).toEqual([expect.stringContaining('a before-and-after clip needs a title bar')])
  })

  test('counts typing as motion, a blinking caret as still, and measures pixel change percent and box', () => {
    const letters = [20, 24, 28, 32, 36]
    const frameAt = (i: number) => (i + 1) / 60
    const ms = (s: number) => Math.round(s * 1000) / 1000
    const changed = Array.from({ length: 60 }, (_, i): [number, number] => [frameAt(i), i === 10 ? 30 : letters.includes(i) ? 90 : 0])
    expect(stillRuns(changed, 1)).toEqual([[0, ms(frameAt(letters[0]))], [ms(frameAt(letters.at(-1)!)), 1]])

    const before = new Uint8Array(100).fill(250)
    const after = before.slice()
    after.fill(233, 0, 10)
    after.fill(247, 10, 20)
    expect(changedPct(before, after)).toBe(10)

    const [w, h] = [100, 100]
    const b2 = new Uint8Array(w * h * 3).fill(255)
    const a2 = b2.slice()
    const paint = (x0: number, y0: number, bw: number, bh: number) => {
      for (let y = y0; y < y0 + bh; y++) a2.fill(0, 3 * (y * w + x0), 3 * (y * w + x0 + bw))
    }
    paint(10, 20, 60, 6)
    paint(90, 90, 2, 2)
    expect(changedBox(b2, a2, w, h)).toEqual({ x: 6, y: 16, w: 68, h: 14 })
  })
})

describe('a before-and-after pair', () => {
  const at = (view = CLIP.pair, crop?: Take['crop']): Take => ({ ...take([{ t: 0, text: 'Open the menu' }]), view, crop })

  test('validates pair shapes, matching frame sizes, repro pairs, and matching beat counts', () => {
    expect(checkPair(at(), at())).toEqual([])
    expect(checkPair(at(CLIP.x), at(CLIP.x))).toHaveLength(2)
    expect(checkPair(at(CLIP.wide), at(CLIP.wide))).toHaveLength(2)
    expect(checkPair(at(CLIP.pair, { x: 0, y: 0, w: 600, h: 400 }), at(CLIP.pair, { x: 0, y: 0, w: 600, h: 400 }))).toHaveLength(2)
    expect(checkPair(at(), at(CLIP.x))[0]).toContain('film both with the same shape and crop size')
    const repro = { ...at(CLIP.repro), repro: true }
    expect(checkPair(repro, repro)).toEqual([])
    expect(checkPair(at(), { ...at(), captions: [...at().captions, { t: 2, text: 'Undo it' }] })[0]).toContain('caption the same beats in both')
  })

  test('aligns beats in lockstep, detects content bounds with padding, and chooses side-by-side vs stacked layouts within bounds', () => {
    const { plan, starts, frames } = alignBeats([[12, 100], [12, 160]], [200, 220], 30)
    expect(starts).toEqual([12, 160])
    expect(frames).toEqual(290)
    for (const spans of plan) expect(spans.reduce((n, [a, b, held]) => n + b - a + held, 0)).toBe(frames)

    const size = 64
    const frame = (x0: number, y0: number, n: number) => {
      const f = new Uint8Array(size * size * 3).fill(250)
      for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) f.fill(20, 3 * (y * size + x), 3 * (y * size + x) + 3)
      return f
    }
    const framesRgb = [frame(10, 20, 5), frame(30, 24, 8)]
    expect(pageColor(framesRgb[0], size, size)).toBe(0xfafafa)
    const box = contentBox(framesRgb, size, size, 0xfafafa)
    expect(box).toEqual({ x: 10, y: 20, w: 28, h: 12 })
    expect(contentBox([frame(0, 0, 0)], size, size, 0xfafafa)).toBeUndefined()
    expect(padBox(undefined, [2, 2], 128, 128)).toEqual({ x: 0, y: 0, w: 128, h: 128 })

    const zoom = CLIP.pair.scale / CLIP.pairCanvas.scale
    expect(pairLayout({ x: 0, y: 0, w: CLIP.pair.width, h: CLIP.pair.height }, zoom).k).toBe(1)
    expect(pairLayout({ x: 0, y: 0, w: 100, h: 50 }, zoom).k).toBe(zoom)
    expect(pairLayout({ x: 0, y: 0, w: 300, h: 900 }, zoom).height + CLIP.pairHead.height).toBeCloseTo((CLIP.pairCanvas.width * 9) / 16)

    const { width, height } = CLIP.x
    expect(cardLayout({ x: 0, y: 0, w: width, h: 330 }, width, height, 1, true).across).toBe(false)
    expect(cardLayout({ x: 0, y: 0, w: 200, h: 540 }, width, height, 1, true).across).toBe(true)

    const small = reproLayout({ x: 0, y: 0, w: 300, h: 200 })
    expect(small.k).toBe(1)
    expect(small.across).toBe(true)
    const whole = reproLayout({ x: 0, y: 0, w: CLIP.repro.width, h: CLIP.repro.height })
    expect(whole.across).toBe(false)
    expect(whole.width).toBeLessThanOrEqual(CLIP.reproStage.width)
    expect(whole.height).toBeLessThanOrEqual(CLIP.reproStage.height)
    expect(reproLayout({ x: 0, y: 0, w: 120, h: 80 }).width).toBe(CLIP.reproStage.minWidth)
  })

  test('renders a before/after still pair cropped to where they differ and refuses identical or mismatched sizes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clip-pair-'))
    const still = (name: string, boxes: string) => {
      const file = join(dir, `${name}.png`)
      Bun.spawnSync(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', `color=c=white:s=800x600${boxes}`, '-frames:v', '1', file])
      return file
    }
    const before = still('before', ',drawbox=x=100:y=400:w=200:h=30:color=gray:t=fill')
    const after = still('after', ',drawbox=x=100:y=400:w=200:h=30:color=black:t=fill')
    const out = join(dir, 'pair.png')
    expect((await renderPair([before, after], out)).fails).toEqual([])
    const [w, h] = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).stdout.toString().trim().split(',').map(Number)
    expect(w).toBeGreaterThan(800)
    expect(h).toBeLessThan(300)
    expect((await renderPair([before, before], out)).fails[0]).toContain('show the same thing')

    const tall = (name: string, color: string) => {
      const file = join(dir, `${name}.png`)
      Bun.spawnSync(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', `color=c=white:s=400x860,drawbox=x=0:y=100:w=400:h=700:color=${color}:t=fill`, '-frames:v', '1', file])
      return file
    }
    expect((await renderPair([tall('phone-before', 'gray'), tall('phone-after', 'black')], out)).fails).toEqual([])
    const [pw, ph] = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).stdout.toString().trim().split(',').map(Number)
    expect(pw).toBeGreaterThan(800)
    expect(ph).toBeLessThan(1000)

    const other = join(dir, 'other.png')
    Bun.spawnSync(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=640x480', '-frames:v', '1', other])
    expect((await renderPair([before, other], out)).fails[0]).toContain('take both at one size')

    const multiBefore = still('multi-before', ',drawbox=x=100:y=40:w=220:h=160:color=gray:t=fill,drawbox=x=100:y=500:w=100:h=30:color=gray:t=fill')
    const multiAfter = still('multi-after', ',drawbox=x=100:y=40:w=220:h=160:color=black:t=fill,drawbox=x=100:y=500:w=100:h=30:color=black:t=fill')
    expect((await renderPair([multiBefore, multiAfter], out)).fails).toEqual([])
    const [, mh] = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).stdout.toString().trim().split(',').map(Number)
    expect(mh).toBeGreaterThan(500)

    expect((await renderPair([before, after], out, { full: true, names: ['Notion', 'Space'] })).fails).toEqual([])
    const [fw, fh] = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).stdout.toString().trim().split(',').map(Number)
    expect(fw).toBeGreaterThan(800)
    expect(fh).toBeGreaterThan(600)

    expect((await renderPair([before, after], out, { crop: { x: 80, y: 360, w: 260, h: 100 } })).fails).toEqual([])
    const [cw, ch] = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).stdout.toString().trim().split(',').map(Number)
    expect(cw).toBeGreaterThan(520)
    expect(cw).toBeLessThan(700)
    expect(ch).toBeLessThan(200)
  }, 60_000)

  test('auto-spotlights sparse pair diffs with CleanShot shading, skips large diffs, and honors spotlight overrides', async () => {
    const [sw, sh] = [200, 120]
    const base = new Uint8Array(sw * sh * 3).fill(255)
    const next = base.slice()
    const paint = (buf: Uint8Array, x0: number, y0: number, bw: number, bh: number, v = 0) => {
      for (let y = y0; y < y0 + bh; y++) buf.fill(v, 3 * (y * sw + x0), 3 * (y * sw + x0 + bw))
    }
    // Two nearby small blobs merge into one padded box; a 2x2 speckle is dropped.
    paint(next, 20, 30, 10, 10)
    paint(next, 40, 30, 10, 10)
    paint(next, 180, 100, 2, 2)
    const sparse = spotlightBoxes(base, next, sw, sh)
    expect(sparse.boxes).toHaveLength(1)
    expect(sparse.boxes[0]).toEqual({ x: 14, y: 24, w: 42, h: 22 })
    expect(sparse.coverage).toBeLessThan(0.1)

    const dir = mkdtempSync(join(tmpdir(), 'clip-spotlight-'))
    const mk = (name: string, vf: string) => {
      const file = join(dir, `${name}.png`)
      Bun.spawnSync(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', vf, '-frames:v', '1', file])
      return file
    }
    const sampleLuma = (png: string, x: number, y: number) =>
      Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', png, '-vf', `crop=2:2:${x}:${y},scale=1:1:flags=area`, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']).stdout[0]

    try {
      // Sparse diff on white 400x300 (full): card 0 interior starts at x=18, y=44.
      const before = mk('before', 'color=c=white:s=400x300,drawbox=x=180:y=140:w=40:h=20:color=gray:t=fill')
      const after = mk('after', 'color=c=white:s=400x300,drawbox=x=180:y=140:w=40:h=20:color=black:t=fill')
      const autoOut = join(dir, 'auto.png')
      expect((await renderPair([before, after], autoOut, { full: true })).fails).toEqual([])
      // Outside the cutout (page x=20,y=20 -> card x=38,y=64) is shaded (~75% of 255); inside cutout margin (page x=177,y=145 -> card x=195,y=189) stays white.
      expect(sampleLuma(autoOut, 38, 64)).toBeLessThan(210)
      expect(sampleLuma(autoOut, 38, 64)).toBeGreaterThan(170)
      expect(sampleLuma(autoOut, 195, 189)).toBeGreaterThan(245)

      const offOut = join(dir, 'off.png')
      expect((await renderPair([before, after], offOut, { full: true, spotlight: false })).fails).toEqual([])
      expect(sampleLuma(offOut, 38, 64)).toBeGreaterThan(245)

      // Large diff (> 18% of card): auto-spotlight stays off, explicit box turns it on.
      const bigBefore = mk('big-before', 'color=c=white:s=400x300,drawbox=x=60:y=60:w=280:h=180:color=gray:t=fill')
      const bigAfter = mk('big-after', 'color=c=white:s=400x300,drawbox=x=60:y=60:w=280:h=180:color=black:t=fill')
      const bigAutoOut = join(dir, 'big-auto.png')
      expect((await renderPair([bigBefore, bigAfter], bigAutoOut, { full: true })).fails).toEqual([])
      expect(sampleLuma(bigAutoOut, 38, 64)).toBeGreaterThan(245)

      const explicitOut = join(dir, 'explicit.png')
      expect((await renderPair([bigBefore, bigAfter], explicitOut, { full: true, spotlight: { x: 180, y: 120, w: 60, h: 40 } })).fails).toEqual([])
      expect(sampleLuma(explicitOut, 38, 64)).toBeLessThan(210)

      expect((await renderPair([before, after], join(dir, 'oob.png'), { crop: { x: 0, y: 0, w: 200, h: 200 }, spotlight: { x: 300, y: 250, w: 40, h: 20 } })).fails[0]).toContain(
        'falls outside',
      )

      // Dark mode sparse diff draws a subtle light cutout edge along the padded border.
      const darkBefore = mk('dark-before', 'color=c=0x0a0a0a:s=400x300,drawbox=x=180:y=140:w=40:h=20:color=0x555555:t=fill')
      const darkAfter = mk('dark-after', 'color=c=0x0a0a0a:s=400x300,drawbox=x=180:y=140:w=40:h=20:color=white:t=fill')
      const darkOut = join(dir, 'dark.png')
      expect((await renderPair([darkBefore, darkAfter], darkOut, { full: true })).fails).toEqual([])
      // Top edge of padded cutout straddles y=177..178, brighter than surrounding #0a0a0a.
      expect(sampleLuma(darkOut, 210, 177)).toBeGreaterThan(sampleLuma(darkOut, 38, 64) + 15)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 90_000)

  test('pair CLI wires --spotlight and --no-spotlight flags and rejects invalid combinations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clip-spotlight-cli-'))
    const mk = (name: string, vf: string) => {
      const file = join(dir, `${name}.png`)
      Bun.spawnSync(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', vf, '-frames:v', '1', file])
      return file
    }
    const sampleLuma = (png: string, x: number, y: number) =>
      Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', png, '-vf', `crop=2:2:${x}:${y},scale=1:1:flags=area`, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']).stdout[0]
    try {
      const before = mk('before', 'color=c=white:s=400x300,drawbox=x=60:y=60:w=280:h=180:color=gray:t=fill')
      const after = mk('after', 'color=c=white:s=400x300,drawbox=x=60:y=60:w=280:h=180:color=black:t=fill')
      const cliSpot = join(dir, 'cli-spot.png')
      expect(Bun.spawnSync(['bun', `${import.meta.dir}/clip.ts`, 'pair', before, after, cliSpot, '--full', '--spotlight', '180,120,60,40']).exitCode).toBe(0)
      expect(sampleLuma(cliSpot, 38, 64)).toBeLessThan(210)
      expect(Bun.spawnSync(['bun', `${import.meta.dir}/clip.ts`, 'pair', before, after, join(dir, 'bad.png'), '--spotlight', '--no-spotlight']).exitCode).toBe(2)
      expect(Bun.spawnSync(['bun', `${import.meta.dir}/clip.ts`, 'pair', before, after, join(dir, 'bad2.png'), '--spotlight', '1,2,0,4']).exitCode).toBe(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  test('renderCompare takes each beat still at its aligned beat time instead of only the final state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clip-compare-'))
    const mkTake = (name: string, beat1S: number, totalS: number, beat0Color: string) => {
      const d = join(dir, name)
      mkdirSync(d, { recursive: true })
      const video = join(d, 'clip.mp4')
      const { width, height, scale } = CLIP.pair
      const [pw, ph] = [width * scale, height * scale]
      // Beat 0 shows a colored box that differs between before and after; beat 1 shows an identical black box in both.
      const vf = `drawbox=x=120:y=120:w=1200:h=900:color=${beat0Color}:t=fill:enable='lt(t,${beat1S + 0.2})',drawbox=x=120:y=120:w=1200:h=900:color=black:t=fill:enable='gte(t,${beat1S + 0.2})'`
      Bun.spawnSync(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=white:s=${pw}x${ph}:r=60:d=${totalS + 0.4},${vf}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', video])
      const t: Take = {
        video,
        startMs: 200,
        endMs: Math.round((totalS + 0.2) * 1000),
        trailFrom: 0,
        captions: [{ t: 0.2, text: 'Open dialog' }, { t: beat1S, text: 'Close dialog' }],
        holds: [[0.2, beat1S], [beat1S, totalS]],
        view: CLIP.pair,
        textPx: 16,
      }
      writeFileSync(join(d, 'take.json'), JSON.stringify(t))
      writeFileSync(join(d, 'trail.json'), '[]')
      return d
    }
    const before = mkTake('before', 1.5, 3.0, 'red')
    const after = mkTake('after', 2.2, 3.7, 'blue')
    const out = join(dir, 'compare.mp4')
    const res = await renderCompare(before, after, out, { bar: { tag: 'link', title: 'preserve url on label edit' } })
    expect(res.fails).toEqual([])
    expect(res.stills).toHaveLength(2)
    // Still 1 is from aligned beat 0 (left card red, right card blue); still 2 is the final state (both black).
    const centerRgb = (png: string, xFrac: number) => {
      const [w, h] = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', png]).stdout.toString().trim().split(',').map(Number)
      const [cx, cy] = [Math.round(w * xFrac), Math.round(h * 0.62)]
      const raw = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', png, '-vf', `crop=20:20:${cx - 10}:${cy - 10},scale=1:1:flags=area`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']).stdout
      return [raw[0], raw[1], raw[2]]
    }
    const [r0, g0, b0] = centerRgb(res.stills[0], 0.25)
    const [r1, g1, b1] = centerRgb(res.stills[0], 0.75)
    expect(r0).toBeGreaterThan(180)
    expect(b0).toBeLessThan(80)
    expect(b1).toBeGreaterThan(180)
    expect(r1).toBeLessThan(80)
    for (const frac of [0.25, 0.75]) {
      const [r, g, b] = centerRgb(res.stills[1], frac)
      expect(Math.max(r, g, b)).toBeLessThan(50)
    }
  }, 60_000)
})

describe('captions, titles, crop, and rendering', () => {
  test('validates captions, titles, caption windows, and even crops', () => {
    expect(() => checkCaption('Hold [Shift] for a circle')).not.toThrow()
    expect(() => checkCaption('[Cmd] [D] copies it')).not.toThrow()
    expect(() => checkCaption('draw a note')).toThrow('starts with a capital')
    expect(() => checkCaption('Draw a note.')).toThrow('without a period')
    expect(() => checkCaption('Or [Ctrl] [D] on Windows')).toThrow('"Windows"')
    expect(() => checkCaption('Draw a note then type a long label in it')).toThrow(`more than ${CLIP.captionWords} words`)
    expect(fixCaption(' sketch with the pen. ')).toBe('Sketch with the pen')

    expect(() => checkSubCaption('画一张便签')).not.toThrow()
    expect(() => checkSubCaption('[Cmd] [Enter] 插入分页符')).not.toThrow()
    expect(() => checkSubCaption('')).toThrow('needs text or keys')
    expect(() => checkSubCaption('画一张便签。')).toThrow('without a period')
    expect(() => checkSubCaption('这是一段故意写得非常非常长超过二十四个字限制的双语副字幕内容')).toThrow('more than 24 characters')
    expect(fixSubCaption(' 画一张便签。 ')).toBe('画一张便签')
    expect(reviewTake(take([{ t: 0.4, text: 'Draw a note', sub: '画一张便签。' }]), []).fixes).toEqual(['secondary caption "画一张便签。" renders as "画一张便签"'])

    expect(captionWindows([{ t: 0.5, text: 'Draw a note', sub: '画一张便签' }, { t: 2, text: '[R]' }, { t: 7.9, text: '[Esc]' }], 8)).toEqual([
      { from: 0.5, to: 2, text: 'Draw a note', sub: '画一张便签' },
      { from: 2, to: 7.9, text: '[R]' },
      { from: 7.9, to: 9.1, text: '[Esc]' },
    ])

    expect(() => checkTitle('board', 'draw it the size you drag')).not.toThrow()
    expect(() => checkTitle('Board', 'draw it')).toThrow('one lowercase word')
    expect(() => checkTitle('board', 'Draw It')).toThrow('lowercase')
    expect(() => checkTitle('board', 'one two three four five six seven')).toThrow(`${CLIP.titleWords} words`)
    expect(fitCrop({ x: -3, y: 11, w: 1201, h: 401 })).toEqual({ x: 0, y: 12, w: 1100, h: 400 })
  })

  test('renders every clip under one black head, shrinks a long title to fit, and keeps page frames in order', async () => {
    expect(CLIP.x.height + CLIP.pairHead.height).toBe((CLIP.x.width * 3) / 2)
    const dir = mkdtempSync(join(tmpdir(), 'clip-render-'))
    const [narrow, clip, mark, out] = [join(dir, 'narrow.mp4'), join(dir, 'page.mp4'), join(dir, 'mark.png'), join(dir, 'out.mp4')]
    Bun.spawnSync(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=220x200:r=60:d=0.2', '-c:v', 'libx264', '-crf', '0', '-pix_fmt', 'yuv420p', narrow])
    Bun.spawnSync(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=540x400:r=60:d=0.5,geq=lum=16+N*7:cb=128:cr=128', '-c:v', 'libx264', '-crf', '0', '-pix_fmt', 'yuv420p', clip])
    Bun.spawnSync(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=20x10', '-frames:v', '1', mark])
    expect((await renderClip(narrow, join(dir, 'long.mp4'), { bar: { tag: 'markdown', title: 'keep your yaml front matter intact' } })).titlePx).toBeLessThan(CLIP.pairHead.titlePx)
    const short = await renderClip(clip, out, { bar: { tag: 'board', title: 'notes' }, captions: [{ t: 0.1, text: 'Draw a note' }], marks: [{ file: mark, x: '0', y: '0', from: 10, to: 20 }] })
    expect(short.titlePx).toBe(CLIP.pairHead.titlePx)
    const [w, h] = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).stdout.toString().trim().split(',').map(Number)
    expect([w, h]).toEqual([540, 400 + CLIP.pairHead.height])
    const headLum = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', out, '-vf', 'crop=10:10:0:0,extractplanes=y,scale=1:1:flags=area', '-frames:v', '1', '-f', 'rawvideo', '-']).stdout[0]
    expect(headLum).toBeLessThan(35)
    const page = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', out, '-vf', `crop=100:100:220:${CLIP.pairHead.height + 150},extractplanes=y,scale=1:1:flags=area`, '-f', 'rawvideo', '-']).stdout
    expect([...page].map(v => Math.round((v - 16) / 7))).toEqual(Array.from({ length: 30 }, (_, n) => n))

    const biOut = join(dir, 'bilingual.mp4')
    await renderClip(clip, biOut, { bar: { tag: 'board', title: 'notes' }, captions: [{ t: 0.1, text: 'Draw a note', sub: '画一张便签' }] })
    const [bw, bh] = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', biOut]).stdout.toString().trim().split(',').map(Number)
    expect([bw, bh]).toEqual([540, 400 + CLIP.pairHead.bilingualHeight])
  }, 60_000)

  test('hides a parked cursor, fades it once it rests, and shows it again as it moves', async () => {
    const clip = await openClip('data:text/html,<body></body>')
    const opacity = () => clip.page.evaluate(() => Number([...document.documentElement.children].find(el => el.querySelector('svg'))!.style.opacity))
    try {
      await clip.place(60, 60)
      await clip.page.waitForTimeout(150)
      expect(await opacity()).toBe(0)
      await clip.page.mouse.move(100, 100)
      await clip.page.mouse.move(200, 200, { steps: 10 })
      await clip.page.waitForTimeout(150)
      expect(await opacity()).toBeGreaterThan(0.9)
      await clip.page.waitForTimeout((CLIP.cursorIdleS + CLIP.cursorFadeS) * 1000 + 300)
      expect(await opacity()).toBe(0)
      await clip.page.mouse.move(260, 260, { steps: 10 })
      await clip.page.waitForTimeout(150)
      expect(await opacity()).toBeGreaterThan(0.9)
    } finally {
      await clip.page.context().browser()!.close()
    }
  }, 30_000)

  test('grants clipboard permissions by default and leaves them ungranted with clipboard: false', async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response('<!doctype html><body>clipboard</body>', { headers: { 'content-type': 'text/html' } }),
    })
    const url = `http://localhost:${server.port}/`
    const states = (clip: Awaited<ReturnType<typeof openClip>>) =>
      clip.page.evaluate(async () => [
        (await navigator.permissions.query({ name: 'clipboard-read' as PermissionName })).state,
        (await navigator.permissions.query({ name: 'clipboard-write' as PermissionName })).state,
      ])
    try {
      const granted = await openClip(url, { cursor: false })
      try {
        expect(await states(granted)).toEqual(['granted', 'granted'])
        const text = await granted.page.evaluate(async () => {
          await navigator.clipboard.writeText('clip-round-trip')
          return navigator.clipboard.readText()
        })
        expect(text).toBe('clip-round-trip')
      } finally {
        await granted.browser.close()
      }

      const ungranted = await openClip(url, { cursor: false, clipboard: false })
      try {
        const [readState, writeState] = await states(ungranted)
        expect(readState).not.toBe('granted')
        expect(writeState).not.toBe('granted')
      } finally {
        await ungranted.browser.close()
      }
    } finally {
      server.stop(true)
    }
  }, 30_000)

  test('click scrolls an off-viewport target into view before reading its bounding box', async () => {
    const clip = await openClip(
      `data:text/html,${encodeURIComponent('<div style="height:1400px"></div><button id="below" onclick="window.__clicked=true">Click me</button>')}`,
      { cursor: false },
    )
    try {
      await clip.click(clip.page.locator('#below'))
      expect(await clip.page.evaluate(() => (window as any).__clicked)).toBe(true)
    } finally {
      await clip.browser.close()
    }
  }, 30_000)

  test('click pauses on hovered dropdown/menu options inside read() before pressing, without extra hold on plain buttons', async () => {
    const html = `<!doctype html><body style="margin:40px">
      <button id="plain" style="padding:8px 16px" onclick="window.__plainAt=performance.now()">Plain</button>
      <div role="menu" style="margin-top:40px;display:flex;flex-direction:column;width:180px">
        <div id="opt" role="menuitem" style="padding:8px 16px" onmouseenter="window.__hoverAt=performance.now()" onmousedown="window.__downAt=performance.now()">Pin header row</div>
      </div>
    </body>`
    const clip = await openClip(`data:text/html,${encodeURIComponent(html)}`)
    const dir = mkdtempSync(join(tmpdir(), 'clip-option-hold-'))
    try {
      await clip.place(20, 20)
      await clip.film(dir)
      await clip.click(clip.page.locator('#plain'))
      expect(clip.holds).toHaveLength(0)

      await clip.click(clip.page.locator('#opt'))
      expect(clip.holds).toHaveLength(1)
      const [from, to] = clip.holds[0]
      expect(to - from).toBeGreaterThanOrEqual(CLIP.optionHoldMs / 1000 - 0.02)

      const dwellMs = await clip.page.evaluate(() => (window as any).__downAt - (window as any).__hoverAt)
      expect(dwellMs).toBeGreaterThanOrEqual(CLIP.optionHoldMs - 40)

      // Confirm cursor stayed visible (did not fade out during the hover hold) and squeezePlan preserves the hold
      const opacity = await clip.page.evaluate(() => Number([...document.documentElement.children].find(el => el.querySelector('svg'))!.style.opacity))
      expect(opacity).toBeGreaterThan(0.9)
      expect(squeezePlan([[from, to]], [0], to + 1, clip.holds)).toEqual([])
      await clip.finish()
    } finally {
      await clip.browser.close().catch(() => {})
    }
  }, 30_000)

  test('drawCursor mounts without innerHTML under strict Trusted Types CSP and rejects mixing userDataDir with storageState', async () => {
    await expect(openClip('about:blank', { userDataDir: '/tmp/unused', storageState: '/tmp/unused.json' })).rejects.toThrow('either userDataDir or storageState')
    const server = Bun.serve({
      port: 0,
      fetch: () =>
        new Response('<!doctype html><meta charset="utf-8"><p>Trusted Types</p>', {
          headers: {
            'content-type': 'text/html',
            'content-security-policy': "require-trusted-types-for 'script'",
          },
        }),
    })
    const profileDir = mkdtempSync(join(tmpdir(), 'clip-profile-'))
    try {
      const clip = await openClip(`http://127.0.0.1:${server.port}/`, { userDataDir: profileDir, waitUntil: 'domcontentloaded' })
      try {
        const hasSvg = await clip.page.evaluate(() => [...document.documentElement.children].some(el => Boolean(el.querySelector('svg path'))))
        expect(hasSvg).toBe(true)
      } finally {
        await clip.ctx.close()
      }
    } finally {
      server.stop(true)
      rmSync(profileDir, { recursive: true, force: true })
    }
  }, 30_000)
})

describe('drag and drop', () => {
  const editor = async () => {
    const clip = await openClip(`data:text/html,${encodeURIComponent('<div contenteditable style="font:20px sans-serif"><p>alpha beta gamma</p><p>delta epsilon</p></div>')}`)
    const [from, to] = await clip.page.evaluate(() => {
      const [a, b] = [...document.querySelectorAll('p')].map(p => p.firstChild!)
      const at = (node: Node, start: number, end: number) => {
        const r = document.createRange()
        r.setStart(node, start)
        r.setEnd(node, end)
        return r
      }
      const word = at(a, 6, 10).getBoundingClientRect()
      const gap = at(b, 6, 6).getBoundingClientRect()
      return [[word.x + word.width / 2, word.y + word.height / 2], [gap.x + 1, gap.y + gap.height / 2]] as [number, number][]
    })
    return { clip, from, to, text: () => clip.page.evaluate(() => [...document.querySelectorAll('p')].map(p => p.textContent)) }
  }

  test('drops a dragged text selection where the pointer lets go, with the drawn cursor following', async () => {
    const { clip, from, to, text } = await editor()
    try {
      await clip.place(from[0] - 40, from[1] + 60)
      await clip.glide(from[0], from[1])
      await clip.wait(300)
      await clip.dblclick()
      expect(await clip.page.evaluate(() => getSelection()!.toString())).toBe('beta')
      await clip.dragDrop(from, to)
      const [source, target] = await text()
      expect(source).not.toContain('beta')
      expect(target).toMatch(/^delta beta ?epsilon$/)
      await clip.wait(100)
      const rows: TrailRow[] = await clip.page.evaluate(() => (window as any).__trail)
      const held = rows.filter(r => r[1] === 1)
      expect(Math.hypot(held.at(-1)![4] - held[0][4], held.at(-1)![5] - held[0][5])).toBeGreaterThan(20)
      const last = rows.at(-1)!
      expect([last[1], Math.round(last[2]), Math.round(last[3])]).toEqual([0, Math.round(to[0]), Math.round(to[1])])
    } finally {
      await clip.browser.close()
    }
  }, 30_000)

  test('refuses a drag that starts nothing, instead of faking one', async () => {
    const { clip, from, to, text } = await editor()
    try {
      await expect(clip.dragDrop(from, to)).rejects.toThrow('started a drag')
      expect((await text())[1]).toBe('delta epsilon')
    } finally {
      await clip.browser.close()
    }
  }, 30_000)
})

describe('the project shape', () => {
  const project = (config?: string) => {
    const root = mkdtempSync(join(tmpdir(), 'clip-project-'))
    if (config !== undefined) {
      mkdirSync(join(root, '.agents'))
      writeFileSync(join(root, CLIP_CONFIG), config)
    }
    const scene = join(root, 'docs/plans/artifacts/run')
    mkdirSync(scene, { recursive: true })
    return scene
  }

  test('resolves wide, default x, scene-first precedence, and rejects unknown shapes', () => {
    expect(projectShape([project('{"shape":"wide"}')])).toBe('wide')
    expect(projectShape([project()])).toBe('x')
    expect(projectShape([project('{"shape":"x"}'), project('{"shape":"wide"}')])).toBe('x')
    expect(() => projectShape([project('{"shape":"mobile"}')])).toThrow('use "wide" or "x"')
  })
})
