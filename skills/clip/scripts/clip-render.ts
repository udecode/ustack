import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { ASSETS, CLIP, type Bar, type Beat, type Mark } from './clip-config.ts'
import { checkCaption, checkSubCaption, checkTitle, durationOf, frameCount, run } from './clip-review.ts'

export function captionWindows(beats: Beat[], duration: number): { from: number; to: number; text: string; sub?: string }[] {
  return beats.map((s, i) => ({
    from: s.t,
    to: i + 1 < beats.length ? beats[i + 1].t : Math.max(duration, s.t + CLIP.beatMinS),
    text: s.text,
    ...(s.sub !== undefined ? { sub: s.sub } : {}),
  }))
}

// A caption cuts on its action the way subtitles cut on speech (the owner's pick, 2026-11-19; "fade the captions" reverses it).
export function captionOverlay(w: { from: number; to: number }, base: string, img: string, out: string, at: { x: string; y: string }): string {
  // Each edge sits half a frame early, so a caption switches on at its own frame and not one late.
  const f = (n: number) => (n - 0.5 / CLIP.fps).toFixed(4)
  return `[${base}][${img}]overlay=x=${at.x}:y=${at.y}:enable='gte(t,${f(w.from)})*lt(t,${f(w.to)})'[${out}]`
}

export const esc = (s: string) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)

const KEYCAP = 'display:inline-block;min-width:1.4em;text-align:center;padding:3px 9px 2px;background:#fff;color:#0a0a0a;border:1px solid #d4d4d4;border-bottom-width:3px;border-radius:7px'

// A caption in the page's own colors read as page text and got missed, and the owner picked a black footer over a black pill (2026-11-19).
const FOOT_BG = '#0a0a0a'
const FONT_STACK = "Inter,'PingFang SC','Hiragino Sans GB','Noto Sans CJK SC','Microsoft YaHei',sans-serif"
const caption = (px: number) => `display:inline-flex;align-items:center;gap:${Math.round(px * 0.3)}px;font:700 ${px}px/1 ${FONT_STACK};color:#fff;padding:2px`
const subCaption = (px: number) => `display:inline-flex;align-items:center;gap:${Math.round(px * 0.25)}px;font:600 ${px}px/1.15 ${FONT_STACK};color:#a3a3a3;padding:1px 2px`

export const captionHtml = (text: string) =>
  text
    .split(/(\[[^\]]+\])/)
    .filter(part => part.trim())
    .map(part => (part.startsWith('[') ? `<span style="${KEYCAP}">${esc(part.slice(1, -1))}</span>` : `<span>${esc(part.trim())}</span>`))
    .join('')

const face = (family: string, weight: number, file: string) => `@font-face{font-family:${family};font-weight:${weight};src:url(data:font/ttf;base64,${readFileSync(file).toString('base64')})}`
export const fontStyle = () => `<style>${face('Inter', 700, `${ASSETS}/Inter-Bold.ttf`)}body{margin:0;background:transparent}</style>`

/** Every clip's black head, with the title on its first line, small and gray; render lays each caption on its second (and optional secondary bilingual line below). A still has no caption, so its head holds the title alone, in white. */
export const headHtml = (bar: Bar | undefined, width: number, still = false, height = CLIP.pairHead.height) => {
  const { stillHeight, stillTitlePx, padPx, titleTop, titlePx } = CLIP.pairHead
  const line = still
    ? `top:0;bottom:0;align-items:center;font:700 ${stillTitlePx}px/1.25 ${FONT_STACK};color:#fff`
    : `top:${titleTop}px;font:700 ${titlePx}px/1.25 ${FONT_STACK};color:#d4d4d4`
  const title = bar
    ? `<div id="bar" style="position:absolute;left:${padPx}px;right:${padPx}px;${line};white-space:nowrap;overflow:hidden;display:flex;gap:0.3em"><span style="flex:none;color:#737373">${esc(bar.tag)} /</span><span style="flex:none">${esc(bar.title)}</span></div>`
    : ''
  return `<div id="head" style="width:${width}px;height:${still ? stillHeight : height}px;position:relative;background:${FOOT_BG}">${title}</div>`
}

/** Shrinks the head's title until its line fits, and returns the size it fits at. */
export const fitTitle = (page: Page, max = CLIP.pairHead.titlePx) =>
  page.evaluate(async max => {
    await document.fonts.ready
    const el = document.getElementById('bar')!
    let size = max
    while (size > 1 && el.scrollWidth > el.clientWidth) el.style.fontSize = `${--size}px`
    return size
  }, max)

/** Stacks one black head above the clip that holds its title and captions, lays each mark over the result, and encodes at 60 fps. The head draws at the clip's `scale`, so it keeps its size beside the page. Returns the title's size after it shrank to fit. */
export async function renderClip(
  clip: string,
  out: string,
  { bar, captions = [], scale = 1, marks = [], route = false }: { bar?: Bar; captions?: Beat[]; scale?: number; marks?: Mark[]; route?: boolean } = {},
): Promise<{ titlePx?: number }> {
  // A bug clip's bar names its browser, route and build, which no title rule fits.
  if (bar && !route) checkTitle(bar.tag, bar.title)
  let titlePx: number | undefined
  captions.forEach(c => {
    checkCaption(c.text)
    if (c.sub !== undefined) checkSubCaption(c.sub)
  })
  const [pixels, duration] = (
    await run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width:format=duration', '-of', 'default=nw=1:nk=1', clip])
  )
    .trim()
    .split('\n')
    .map(Number)
  const width = pixels / scale
  const dir = mkdtempSync(join(tmpdir(), 'clip-'))
  const windows = captionWindows(captions, duration)
  const bilingual = windows.some(w => !!w.sub)
  const headH = bilingual ? CLIP.pairHead.bilingualHeight : CLIP.pairHead.height
  const top = (bar || windows.length ? headH : 0) * scale
  try {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ deviceScaleFactor: scale })
      const style = fontStyle()
      for (const [i, w] of windows.entries()) {
        const inner = w.sub
          ? `<div id="keys" style="display:inline-flex;flex-direction:column;align-items:flex-start;gap:4px"><div style="${caption(CLIP.pairHead.captionPx)}">${captionHtml(w.text)}</div><div style="${subCaption(CLIP.pairHead.subPx)}">${captionHtml(w.sub)}</div></div>`
          : `<div id="keys" style="${caption(CLIP.pairHead.captionPx)}">${captionHtml(w.text)}</div>`
        await page.setContent(`${style}${inner}`)
        await page.evaluate(() => document.fonts.ready)
        await page.locator('#keys').screenshot({ path: join(dir, `keys-${i}.png`), omitBackground: true })
      }
      if (top) {
        await page.setContent(`${style}${headHtml(bar, width, false, headH)}`)
        if (bar) titlePx = await fitTitle(page, CLIP.pairHead.titlePx)
        await page.locator('#head').screenshot({ path: join(dir, 'bar.png') })
      }
    } finally {
      await browser.close()
    }
    const layers = [top && join(dir, 'bar.png'), clip].filter((f): f is string => !!f)
    // Every looped image runs at the page's 60 fps, because one at ffmpeg's default 25 fps adds frames that `-r` then drops or repeats.
    const loop = (f: string) => ['-loop', '1', '-framerate', String(CLIP.fps), '-i', f]
    const inputs = layers.flatMap(f => (f === clip ? ['-i', f] : loop(f)))
    let graph = layers.length > 1 ? `${layers.map((_, i) => `[${i}:v]`).join('')}vstack=inputs=${layers.length}:shortest=1[v0]` : '[0:v]null[v0]'
    windows.forEach((w, i) => {
      inputs.push(...loop(join(dir, `keys-${i}.png`)))
      // With no title, the caption sits in the middle of the head.
      const { padPx, captionTop, captionH } = CLIP.pairHead
      const slotH = bilingual ? headH - captionTop - 6 : captionH
      const y = bar ? `${captionTop * scale}+(${slotH * scale}-h)/2` : `(${headH * scale}-h)/2`
      graph += `;${captionOverlay(w, `v${i}`, `${layers.length + i}:v`, `v${i + 1}`, { x: String(padPx * scale), y })}`
    })
    // A window edge sits half a frame before its frame, so a mark never shows a frame early or late.
    const at = (frame: number) => ((frame - 0.5) / CLIP.fps).toFixed(4)
    marks.forEach((m, j) => {
      inputs.push(...loop(m.file))
      const [from, to] = [`v${windows.length + j}`, `v${windows.length + j + 1}`]
      graph += `;[${layers.length + windows.length + j}:v]format=rgba[m${j}];[${from}][m${j}]overlay=x='${m.x}':y='${top}+(${m.y})':eval=frame:enable='between(t,${at(m.from)},${at(m.to)})'[${to}]`
    })
    const last = `v${windows.length + marks.length}`
    graph += `;[${last}]pad=ceil(iw/2)*2:ceil(ih/2)*2:color=#fafafa,format=yuv420p`
    await run(['ffmpeg', '-v', 'error', '-y', ...inputs, '-filter_complex', graph, '-frames:v', String(await frameCount(clip)), '-c:v', 'libx264', '-r', String(CLIP.fps), '-movflags', '+faststart', out])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return { titlePx }
}

/** A still just before each caption gives way to the next, and one on the last frame, so whoever sends the clip can read what it shows. */
export async function stills(file: string, captions: Beat[], dir: string): Promise<string[]> {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const duration = await durationOf(file)
  const times = [...captions.slice(1).map(c => c.t - 0.15), duration - 0.1]
  const files: string[] = []
  for (const [i, t] of times.entries()) {
    const png = join(dir, `${i + 1}.png`)
    await run(['ffmpeg', '-v', 'error', '-y', '-ss', Math.max(0, t).toFixed(3), '-i', file, '-frames:v', '1', png])
    files.push(png)
  }
  return files
}
