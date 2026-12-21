export const ASSETS = `${import.meta.dir}/../assets`

export type View = { width: number; height: number; scale: number }
export type Modifier = 'Alt' | 'Control' | 'Meta' | 'Shift'

// Shared black head (no footer) keeps titles/captions clear of player controls. CSS px.
const PAIR_HEAD = { height: 66, bilingualHeight: 88, stillHeight: 44, stillTitlePx: 16, padPx: 24, titleTop: 10, titlePx: 14, captionTop: 30, captionH: 28, captionPx: 20, subPx: 14 }
const x: View = { width: 540, height: (540 * 3) / 2 - PAIR_HEAD.height, scale: 2 } // 2:3 with head
const feedPt = 312 // estimated iPhone X feed width in pt

export const CLIP_CONFIG = '.agents/clip.json'

export const CLIP = {
  fps: 60,
  wide: { width: 1100, height: 720, scale: 2 } as View,
  x,
  // 3x capture + 1.5x canvas lets pair copies zoom up to 2x without upscaling.
  pair: { width: 612, height: 530, scale: 3 } as View,
  pairCanvas: { width: 1280, scale: 1.5 },
  pairHead: PAIR_HEAD,
  repro: { width: 760, height: 560, scale: 2 } as View,
  reproStage: { width: 960, height: 1080, minWidth: 480 },
  feedPt,
  phoneTextPt: 9,
  // Chat bots read these limits; changing them requires a bot restart.
  maxSeconds: 20,
  maxMB: 8,
  reproMaxSeconds: 60,
  reproMaxMB: 100,
  reproHoldS: 2,
  xSeconds: 16,
  firstBeatS: 0.8,
  beatMinS: 1.2,
  stillMaxS: 0.4,
  endHoldS: 0.6,
  compareEndS: 0.4,
  cursorIdleS: 0.5,
  cursorFadeS: 0.15,
  optionHoldMs: 450,
  compareHoldS: 1.2,
  comparePadPx: 16,
  stillLeadS: 0.2,
  caretPx: 50,
  stillLevel: 16,
  stillMinS: 0.3,
  resultLevel: 8,
  captionWords: 6,
  titleWords: 6,
  heldGapMs: 25,
  heldLagPx: 0.5,
  pressJumpPx: 2,
  freeFlips: 3,
}

export const CARD = { marginPx: 16, gapPx: 16, bandPx: 28, borderPx: 2, radiusPx: 4, labelPx: 13 }

export const SPOTLIGHT = {
  threshold: 24,
  growPx: 4,
  mergeGapPx: 22,
  padPx: 6,
  minAreaPx: 12,
  maxBoxes: 10,
  maxCoverage: 0.35,
  radiusPx: 6,
  alpha: 0.25,
  darkLumaMax: 80,
} as const

export const SIDES = ['Before', 'After'] as const
export type Side = (typeof SIDES)[number]
export const SIDE_COLOR: Record<Side, string> = { Before: '#ef4444', After: '#16a34a' }
export const REFERENCE_COLOR: Record<Side, string> = { Before: '#525252', After: '#ef4444' }
export const PARITY_COLOR: Record<Side, string> = { Before: '#525252', After: '#16a34a' }

// 22x26 drawn cursor at half scale + 4 px dilation on each side.
export const CURSOR_AREA = (22 / 2 + 8) * (26 / 2 + 8)
export const SAMPLE_FPS = 10

export const RULES: { rule: string; check: string }[] = [
  { rule: `${CLIP.fps} fps, max ${CLIP.maxSeconds} s / ${CLIP.maxMB} MB (X <= ${CLIP.xSeconds} s); first caption <= ${CLIP.firstBeatS} s, each >= ${CLIP.beatMinS} s.`, check: 'reviewTake, reviewFile, renderClip' },
  { rule: `Dead air cut to ${CLIP.stillMaxS} s (${CLIP.endHoldS} s end), never under ${CLIP.beatMinS} s/caption or inside \`read(ms)\`.`, check: 'squeezePlan, renderTake' },
  { rule: `Black head: <= ${CLIP.captionWords}-word capitalized Mac-key captions (no period/OS names), optional \`beat(text, sub)\` bilingual line (${CLIP.pairHead.bilingualHeight} px head), hard cuts.`, check: 'captionHtml, checkCaption, fixCaption, checkSubCaption, fixSubCaption, captionOverlay' },
  { rule: `Cursor fades after ${CLIP.cursorIdleS} s idle (${CLIP.cursorFadeS} s fade), hides on \`place\`, holds ${CLIP.optionHoldMs} ms on menu/dropdown options.`, check: 'drawCursor, Clip' },
  { rule: `Trail: held lag <= ${CLIP.heldLagPx} px, 0 held flips, p90 gap <= ${CLIP.heldGapMs} ms, press jump <= ${CLIP.pressJumpPx} px, free flips <= ${CLIP.freeFlips}.`, check: 'checkTrail' },
  { rule: `Head title (required on X/pair): 1 lowercase tag + <= ${CLIP.titleWords}-word lowercase title (${CLIP.pairHead.titlePx} px, auto-fit); even clamped crops; X 2:3 (${CLIP.x.width}x${CLIP.x.height}@${CLIP.x.scale}x, >= ${CLIP.phoneTextPt} pt phone text) or wide (${CLIP.wide.width}x${CLIP.wide.height}@${CLIP.wide.scale}x via \`${CLIP_CONFIG}\`).`, check: 'checkTitle, checkBar, fitCrop, openClip, projectShape' },
  { rule: `Behavior pair: \`pair\` (${CLIP.pair.width}x${CLIP.pair.height}@${CLIP.pair.scale}x, no crop, matching beats), side-by-side on ${CLIP.pairCanvas.width} px@${CLIP.pairCanvas.scale}x canvas (<= 16:9), zoomed <= ${CLIP.pair.scale / CLIP.pairCanvas.scale}x, ${CLIP.compareHoldS} s end hold; identical steps refused.`, check: 'checkPair, renderCompare, alignBeats, pageColor, contentBox, cardLayout, pairLayout, reproLayout, renderReplay' },
  { rule: `Bug clip: \`repro\` (${CLIP.repro.width}x${CLIP.repro.height}@${CLIP.repro.scale}x or \`size\`), real time (no cuts), route/build head, >= ${CLIP.reproHoldS} s hold, max ${CLIP.reproMaxSeconds} s / ${CLIP.reproMaxMB} MB.`, check: 'pageClip' },
  { rule: `Static pair: equal-size differing stills cropped to diff under ${CLIP.pairHead.stillHeight} px head; auto-spotlight (${Math.round(SPOTLIGHT.alpha * 100)}% shade) when <= ${SPOTLIGHT.maxBoxes} clusters cover <= ${Math.round(SPOTLIGHT.maxCoverage * 100)}% (\`--spotlight [x,y,w,h]\` overrides).`, check: 'renderPair, changedBox, spotlightBoxes' },
]

export type Beat = { t: number; text: string; sub?: string }
export type Crop = { x: number; y: number; w: number; h: number }
export type Box = { x: number; y: number; w: number; h: number }
export type Take = {
  video: string
  startMs: number
  endMs: number
  trailFrom: number
  crop?: Crop
  captions: Beat[]
  holds?: [number, number][]
  view?: View
  textPx?: number
  repro?: boolean
}
export type TrailRow = [number, number, number, number, number, number]
export type Review = { fails: string[]; fixes: string[]; suggests: string[] }
export type Bar = { tag: string; title: string }
export type Mark = { file: string; x: string; y: string; from: number; to: number }
export type Span = [from: number, to: number, held: number]
export type ReplayPx = { crop: Box; w: number; h: number; x: [number, number]; y: [number, number] }
export type Signals = { seconds: number; firstMotionS: number; movingPct: number; resultPct: number; textPt?: number }
export type Card = { file: string; dx: number; dy: number }
export type CardStyle = { labels: [string, string]; colors: Record<Side, string> }
