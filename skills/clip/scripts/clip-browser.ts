import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { chromium, type Browser, type BrowserContext, type CDPSession, type Locator, type Page } from 'playwright-core'
import { CLIP, CLIP_CONFIG, type Beat, type Crop, type Modifier, type Take, type View } from './clip-config.ts'
import { fitCrop } from './clip-review.ts'

const MODIFIER_BITS: Record<Modifier, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }
type DragData = { items: { mimeType: string; data: string }[]; dragOperationsMask: number }

function drawCursor({ idleS, fadeS }: { idleS: number; fadeS: number }) {
  const draw = () => {
    const ns = 'http://www.w3.org/2000/svg'
    const mkSvg = (tag: string, attrs: Record<string, string>) => {
      const el = document.createElementNS(ns, tag)
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
      return el
    }
    const c = document.createElement('div')
    const svg = mkSvg('svg', { width: '22', height: '26', viewBox: '0 0 22 26' })
    svg.appendChild(mkSvg('path', { d: 'M2 1.5v19l4.6-4.3 3.1 7 3-1.3-3-6.9 6.5-.4z', fill: '#0a0a0a', stroke: '#fff', 'stroke-width': '1.5', 'stroke-linejoin': 'round' }))
    c.appendChild(svg)
    Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none', transformOrigin: '2px 1.5px' })
    document.documentElement.appendChild(c)
    const [target, p, v] = [{ x: -100, y: -100 }, { x: -100, y: -100 }, { x: 0, y: 0 }]
    let [down, press, last, active, shown] = [false, 1, performance.now(), performance.now(), 0]
    const follow = (e: PointerEvent) => { target.x = e.clientX; target.y = e.clientY; active = performance.now() }
    addEventListener('pointermove', follow, true)
    ;(window as any).__parkCursor = () => { p.x = target.x; p.y = target.y; v.x = v.y = 0; active = -Infinity; shown = 0 }
    addEventListener('pointerdown', e => ((down = true), follow(e)), true)
    addEventListener('pointerup', e => ((down = false), follow(e)), true)
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      if (down) { p.x = target.x; p.y = target.y; v.x = v.y = 0 }
      else {
        const k = 800, damp = 2 * 0.72 * Math.sqrt(k), n = Math.ceil(dt / 0.004)
        for (let i = 0; i < n; i++)
          for (const a of ['x', 'y'] as const) {
            v[a] += (-k * (p[a] - target[a]) - damp * v[a]) * (dt / n)
            p[a] += v[a] * (dt / n)
          }
      }
      press += ((down ? 0.86 : 1) - press) * Math.min(1, dt * 30)
      if (down || Math.hypot(v.x, v.y) > 5) active = now
      shown = now - active < idleS * 1000 ? Math.min(1, shown + dt / (fadeS / 1.5)) : Math.max(0, shown - dt / fadeS)
      const eased = shown * shown * (3 - 2 * shown)
      c.style.opacity = String(eased)
      ;((window as any).__trail ??= []).push([now, down ? 1 : 0, p.x, p.y, target.x, target.y])
      c.style.transform = `translate(${p.x - 2}px,${p.y - 1.5}px) scale(${press * (0.5 + 0.5 * eased)})`
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', draw)
  else draw()
}

export const minimumJerk = (p: number) => p * p * p * (10 + p * (-15 + 6 * p))
export const stroke = (p: number) => (0.4 * p + (0.6 * (1 - Math.cos(Math.PI * p))) / Math.PI) / (0.4 + 1.2 / Math.PI)
const fitts = (d: number) => 180 + 110 * Math.log2(d / 30 + 1)

const OPTION_SELECTOR = '[role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'
const MENU_CONTAINER_SELECTOR = '[role="menu"], [role="listbox"]'

export async function isDropdownOption(target: Locator): Promise<boolean> {
  return target
    .evaluate((el, [opt, menu]) => el.tagName === 'OPTION' || Boolean(el.closest(opt) || el.closest(menu)), [OPTION_SELECTOR, MENU_CONTAINER_SELECTOR] as const)
    .catch(() => false)
}

export class Clip {
  pos = { x: 0, y: 0 }
  readonly captions: Beat[] = []
  readonly holds: [number, number][] = []
  private held = false
  private mods = 0
  private out = ''
  private video = ''
  private t0 = 0
  private startMs = 0
  private trailFrom = 0
  repro = false
  persistent = false

  constructor(readonly browser: Browser, readonly ctx: BrowserContext, readonly page: Page, private readonly cdp: CDPSession, readonly view: View = CLIP.wide) {}

  private mouse(type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', clickCount = 0) {
    return this.cdp.send('Input.dispatchMouseEvent', {
      type, x: this.pos.x, y: this.pos.y,
      button: type === 'mouseMoved' && !this.held ? 'none' : 'left',
      buttons: this.held ? 1 : 0, clickCount, modifiers: this.mods,
    })
  }

  async keyDown(key: Modifier) { await this.page.keyboard.down(key); this.mods |= MODIFIER_BITS[key] }
  async keyUp(key: Modifier) { this.mods &= ~MODIFIER_BITS[key]; await this.page.keyboard.up(key) }
  wait(ms: number) { return this.page.waitForTimeout(ms) }

  async read(ms: number) {
    const from = (Date.now() - this.t0 - this.startMs) / 1000
    await this.wait(ms)
    if (this.t0 > 0) this.holds.push([from, from + ms / 1000])
  }

  async down(clickCount = 1) { this.held = true; await this.mouse('mousePressed', clickCount) }
  async up(clickCount = 1) { this.held = false; await this.mouse('mouseReleased', clickCount) }

  async over(ms: number, at: (p: number) => readonly [number, number], send = () => this.mouse('mouseMoved')) {
    const began = performance.now()
    const sent: Promise<unknown>[] = []
    for (let k = 1; ; k++) {
      const p = Math.min(1, (performance.now() - began) / ms)
      const [x, y] = at(p)
      this.pos = { x, y }
      sent.push(send())
      if (p >= 1) break
      await Bun.sleep(Math.max(0, began + k * (1000 / CLIP.fps) - performance.now()))
    }
    await Promise.all(sent)
  }

  async glide(x: number, y: number, { ms, bow = true, send }: { ms?: number; bow?: boolean; send?: () => Promise<unknown> } = {}) {
    const from = { ...this.pos }
    const d = Math.hypot(x - from.x, y - from.y)
    const arc = bow ? Math.min(24, d * 0.06) : 0
    const [nx, ny] = [-(y - from.y) / (d || 1), (x - from.x) / (d || 1)]
    await this.over(ms ?? fitts(d), p => {
      const t = minimumJerk(p), off = Math.sin(Math.PI * p) * arc
      return [from.x + (x - from.x) * t + nx * off, from.y + (y - from.y) * t + ny * off]
    }, send)
  }

  async place(x: number, y: number) {
    this.pos = { x, y }
    await this.mouse('mouseMoved')
    await this.wait(300)
    await this.page.evaluate(() => (window as any).__parkCursor?.())
  }

  async press(waitMs = 140) {
    if (waitMs > 0) await this.wait(waitMs)
    await this.down(); await this.wait(70); await this.up()
  }

  async dblclick() {
    await this.down(1); await this.up(1); await this.wait(60); await this.down(2); await this.up(2)
  }

  async click(target: Locator, { holdMs }: { holdMs?: number } = {}) {
    await target.scrollIntoViewIfNeeded()
    const box = await target.boundingBox()
    if (!box) throw new Error(`${target} is not on the page`)
    const pauseMs = holdMs ?? ((await isDropdownOption(target)) ? CLIP.optionHoldMs : 0)
    await this.glide(box.x + box.width / 2, box.y + box.height / 2)
    if (pauseMs > 0) { await this.read(pauseMs); await this.press(0) }
    else await this.press()
  }

  async drag(from: readonly [number, number], to: readonly [number, number], ms = 480) {
    await this.glide(...from); await this.wait(140); await this.down()
    await this.glide(...to, { ms, bow: false }); await this.wait(80); await this.up()
  }

  async dragDrop(from: readonly [number, number], to: readonly [number, number], ms = 600) {
    await this.glide(...from); await this.wait(140)
    let data: DragData | undefined
    const caught = (e: { data: DragData }) => (data = e.data)
    this.cdp.on('Input.dragIntercepted', caught)
    await this.cdp.send('Input.setInterceptDrags', { enabled: true })
    const cursor = (type: 'pointermove' | 'pointerup') =>
      this.cdp.send('Runtime.evaluate', { expression: `dispatchEvent(new PointerEvent('${type}', { clientX: ${this.pos.x}, clientY: ${this.pos.y}, pointerType: 'mouse' }))` })
    const drag = (type: 'dragEnter' | 'dragOver' | 'drop') =>
      this.cdp.send('Input.dispatchDragEvent', { type, x: this.pos.x, y: this.pos.y, data: data!, modifiers: this.mods })
    let entered = false
    try {
      await this.down()
      await this.wait(200) // macOS Chrome requires >= 0.15 s hold before starting a text drag
      await this.glide(...to, { ms, bow: false, send: () => {
        if (!data) return this.mouse('mouseMoved')
        const type = entered ? 'dragOver' : 'dragEnter'
        entered = true
        return Promise.all([drag(type), cursor('pointermove')])
      } })
      if (!data) throw new Error(`nothing at (${from.join(', ')}) started a drag; press on a text selection or a draggable element`)
      if (!entered) await drag('dragEnter')
      await drag('drop')
      await this.wait(80)
    } finally {
      await this.up()
      if (data) await cursor('pointerup')
      this.cdp.off('Input.dragIntercepted', caught)
      await this.cdp.send('Input.setInterceptDrags', { enabled: false })
    }
  }

  async write(text: string) {
    for (const ch of text) {
      await this.page.keyboard.type(ch)
      await this.wait(25 + Math.random() * 45 + (ch === ' ' ? 25 : 0))
    }
  }

  async film(out: string) {
    mkdirSync(out, { recursive: true })
    this.out = out
    this.video = resolve(out, 'clip.webm')
    const { width, height, scale } = this.view
    await this.page.screencast.start({ path: this.video, size: { width: width * scale, height: height * scale }, fps: CLIP.fps })
    this.t0 = Date.now()
    this.trailFrom = await this.page.evaluate(() => performance.now())
    await this.wait(200)
    this.startMs = Date.now() - this.t0
  }

  beat(text: string, sub?: string) {
    this.captions.push({ t: (Date.now() - this.t0 - this.startMs) / 1000, text, ...(sub !== undefined ? { sub } : {}) })
  }

  still(name: string) { return this.page.screenshot({ path: join(this.out, `${name}.png`) }) }

  async finish(crop?: Crop): Promise<Take> {
    const endMs = Date.now() - this.t0
    const trail = await this.page.evaluate(() => (window as any).__trail ?? [])
    await Bun.write(join(this.out, 'trail.json'), JSON.stringify(trail))
    const fitted = crop && fitCrop(crop, this.view)
    const textPx = await this.page.evaluate(medianTextPx, fitted ?? { x: 0, y: 0, w: this.view.width, h: this.view.height })
    await this.page.screencast.stop()
    await (this.persistent ? this.ctx.close() : this.browser.close())
    const take: Take = {
      video: this.video, startMs: this.startMs, endMs, trailFrom: this.trailFrom,
      crop: fitted, captions: this.captions, holds: this.holds, view: this.view, textPx, repro: this.repro || undefined,
    }
    await Bun.write(join(this.out, 'take.json'), JSON.stringify(take, null, 2))
    return take
  }
}

function medianTextPx(crop: Crop): number {
  const sizes: number[] = []
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const text = n.textContent?.trim() ?? ''
    const el = n.parentElement
    if (!text || !el?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    range.selectNodeContents(n)
    const r = range.getBoundingClientRect()
    if (!r.width || r.right < crop.x || r.left > crop.x + crop.w || r.bottom < crop.y || r.top > crop.y + crop.h) continue
    const px = parseFloat(getComputedStyle(el).fontSize)
    for (let i = 0; i < text.length; i++) sizes.push(px)
  }
  sizes.sort((a, b) => a - b)
  return sizes[Math.floor(sizes.length / 2)] ?? 0
}

export function projectShape(from: string[]): 'wide' | 'x' {
  for (const start of from) {
    for (let dir = resolve(start); ; dir = dirname(dir)) {
      const file = join(dir, CLIP_CONFIG)
      if (existsSync(file)) {
        const shape = (JSON.parse(readFileSync(file, 'utf8')) as { shape?: unknown }).shape ?? 'x'
        if (shape !== 'wide' && shape !== 'x') throw new Error(`${file} names shape ${JSON.stringify(shape)}; use "wide" or "x"`)
        return shape
      }
      if (dirname(dir) === dir) break
    }
  }
  return 'x'
}

export async function openClip(
  url: string,
  {
    cursor = true, clipboard = true, colorScheme = 'light',
    shape = projectShape([dirname(Bun.main), process.cwd()]),
    size, storageState, userDataDir, channel, waitUntil = 'networkidle',
  }: {
    cursor?: boolean; clipboard?: boolean; colorScheme?: 'light' | 'dark'
    shape?: 'wide' | 'x' | 'pair' | 'repro'; size?: { width: number; height: number }
    storageState?: string; userDataDir?: string; channel?: string
    waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit'
  } = {},
) {
  if (userDataDir && storageState) throw new Error('openClip takes either userDataDir or storageState, not both')
  const view = shape === 'repro' && size ? { ...CLIP.repro, ...size } : CLIP[shape]
  const launchArgs = [`--force-device-scale-factor=${view.scale}`]
  const contextOptions = {
    colorScheme, viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.scale,
    permissions: clipboard ? ['clipboard-read', 'clipboard-write'] : undefined,
  }
  let browser: Browser, ctx: BrowserContext
  if (userDataDir) {
    ctx = await chromium.launchPersistentContext(userDataDir, {
      channel, args: launchArgs,
      ignoreDefaultArgs: ['--use-mock-keychain', '--password-store=basic', '--enable-automation'],
      ...contextOptions,
    })
    browser = ctx.browser()!
  } else {
    browser = await chromium.launch({ channel, args: launchArgs })
    ctx = await browser.newContext({ ...contextOptions, storageState })
  }
  if (cursor) await ctx.addInitScript(drawCursor, { idleS: CLIP.cursorIdleS, fadeS: CLIP.cursorFadeS })
  const page = userDataDir ? (ctx.pages()[0] ?? (await ctx.newPage())) : await ctx.newPage()
  await page.goto(url, { waitUntil })
  const clip = new Clip(browser, ctx, page, await ctx.newCDPSession(page), view)
  clip.repro = shape === 'repro'
  clip.persistent = Boolean(userDataDir)
  return clip
}
