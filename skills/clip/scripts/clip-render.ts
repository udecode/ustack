import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { ASSETS, CLIP, type Bar, type Beat, type Mark } from './clip-config.ts'
import { checkCaption, checkSubCaption, checkTitle, durationOf, frameCount, run } from './clip-review.ts'

export function captionWindows(beats: Beat[], duration: number) {
  return beats.map((s, i) => ({
    from: s.t,
    to: i + 1 < beats.length ? beats[i + 1].t : Math.max(duration, s.t + CLIP.beatMinS),
    text: s.text,
    ...(s.sub !== undefined ? { sub: s.sub } : {}),
  }))
}

export function captionOverlay(w: { from: number; to: number }, base: string, img: string, out: string, at: { x: string; y: string }): string {
  const f = (n: number) => (n - 0.5 / CLIP.fps).toFixed(4)
  return `[${base}][${img}]overlay=x=${at.x}:y=${at.y}:enable='gte(t,${f(w.from)})*lt(t,${f(w.to)})'[${out}]`
}

export const esc = (s: string) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)

const KEYCAP = 'display:inline-block;min-width:1.4em;text-align:center;padding:3px 9px 2px;background:#fff;color:#0a0a0a;border:1px solid #d4d4d4;border-bottom-width:3px;border-radius:7px'
const FOOT_BG = '#0a0a0a'
const FONT_STACK = "Inter,'PingFang SC','Hiragino Sans GB','Noto Sans CJK SC','Microsoft YaHei',sans-serif"
const captionStyle = (px: number, sub = false) =>
  `display:inline-flex;align-items:center;gap:${Math.round(px * (sub ? 0.25 : 0.3))}px;font:${sub ? 600 : 700} ${px}px/${sub ? 1.15 : 1} ${FONT_STACK};color:${sub ? '#a3a3a3' : '#fff'};padding:${sub ? '1px 2px' : '2px'}`

export const captionHtml = (text: string) =>
  text.split(/(\[[^\]]+\])/).filter(p => p.trim())
    .map(p => (p.startsWith('[') ? `<span style="${KEYCAP}">${esc(p.slice(1, -1))}</span>` : `<span>${esc(p.trim())}</span>`)).join('')

const face = (family: string, weight: number, file: string) =>
  `@font-face{font-family:${family};font-weight:${weight};src:url(data:font/ttf;base64,${readFileSync(file).toString('base64')})}`
export const fontStyle = () => `<style>${face('Inter', 700, `${ASSETS}/Inter-Bold.ttf`)}body{margin:0;background:transparent}</style>`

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

export const fitTitle = (page: Page, max = CLIP.pairHead.titlePx) =>
  page.evaluate(async max => {
    await document.fonts.ready
    const el = document.getElementById('bar')!
    let size = max
    while (size > 1 && el.scrollWidth > el.clientWidth) el.style.fontSize = `${--size}px`
    return size
  }, max)

export async function renderClip(
  clip: string,
  out: string,
  { bar, captions = [], scale = 1, marks = [], route = false }: { bar?: Bar; captions?: Beat[]; scale?: number; marks?: Mark[]; route?: boolean } = {},
): Promise<{ titlePx?: number }> {
  if (bar && !route) checkTitle(bar.tag, bar.title)
  let titlePx: number | undefined
  captions.forEach(c => { checkCaption(c.text); if (c.sub !== undefined) checkSubCaption(c.sub) })
  const [pixels, duration] = (
    await run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width:format=duration', '-of', 'default=nw=1:nk=1', clip])
  ).trim().split('\n').map(Number)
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
          ? `<div id="keys" style="display:inline-flex;flex-direction:column;align-items:flex-start;gap:4px"><div style="${captionStyle(CLIP.pairHead.captionPx)}">${captionHtml(w.text)}</div><div style="${captionStyle(CLIP.pairHead.subPx, true)}">${captionHtml(w.sub)}</div></div>`
          : `<div id="keys" style="${captionStyle(CLIP.pairHead.captionPx)}">${captionHtml(w.text)}</div>`
        await page.setContent(`${style}${inner}`)
        await page.evaluate(() => document.fonts.ready)
        await page.locator('#keys').screenshot({ path: join(dir, `keys-${i}.png`), omitBackground: true })
      }
      if (top) {
        await page.setContent(`${style}${headHtml(bar, width, false, headH)}`)
        if (bar) titlePx = await fitTitle(page, CLIP.pairHead.titlePx)
        await page.locator('#head').screenshot({ path: join(dir, 'bar.png') })
      }
    } finally { await browser.close() }
    const layers = [top && join(dir, 'bar.png'), clip].filter((f): f is string => !!f)
    const loop = (f: string) => ['-loop', '1', '-framerate', String(CLIP.fps), '-i', f]
    const inputs = layers.flatMap(f => (f === clip ? ['-i', f] : loop(f)))
    let graph = layers.length > 1 ? `${layers.map((_, i) => `[${i}:v]`).join('')}vstack=inputs=${layers.length}:shortest=1[v0]` : '[0:v]null[v0]'
    const { padPx, captionTop, captionH } = CLIP.pairHead
    const slotH = bilingual ? headH - captionTop - 6 : captionH
    windows.forEach((w, i) => {
      inputs.push(...loop(join(dir, `keys-${i}.png`)))
      const y = bar ? `${captionTop * scale}+(${slotH * scale}-h)/2` : `(${headH * scale}-h)/2`
      graph += `;${captionOverlay(w, `v${i}`, `${layers.length + i}:v`, `v${i + 1}`, { x: String(padPx * scale), y })}`
    })
    const at = (frame: number) => ((frame - 0.5) / CLIP.fps).toFixed(4)
    marks.forEach((m, j) => {
      inputs.push(...loop(m.file))
      graph += `;[${layers.length + windows.length + j}:v]format=rgba[m${j}];[v${windows.length + j}][m${j}]overlay=x='${m.x}':y='${top}+(${m.y})':eval=frame:enable='between(t,${at(m.from)},${at(m.to)})'[v${windows.length + j + 1}]`
    })
    graph += `;[v${windows.length + marks.length}]pad=ceil(iw/2)*2:ceil(ih/2)*2:color=#fafafa,format=yuv420p`
    await run(['ffmpeg', '-v', 'error', '-y', ...inputs, '-filter_complex', graph, '-frames:v', String(await frameCount(clip)), '-c:v', 'libx264', '-r', String(CLIP.fps), '-movflags', '+faststart', out])
  } finally { rmSync(dir, { recursive: true, force: true }) }
  return { titlePx }
}

export async function stills(file: string, captions: Beat[], dir: string): Promise<string[]> {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const times = [...captions.slice(1).map(c => c.t - 0.15), (await durationOf(file)) - 0.1]
  const files: string[] = []
  for (const [i, t] of times.entries()) {
    const png = join(dir, `${i + 1}.png`)
    await run(['ffmpeg', '-v', 'error', '-y', '-ss', Math.max(0, t).toFixed(3), '-i', file, '-frames:v', '1', png])
    files.push(png)
  }
  return files
}
