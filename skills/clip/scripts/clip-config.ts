export const ASSETS = `${import.meta.dir}/../assets`

/** The page size a clip films, in CSS pixels, and how many video pixels each one takes. */
export type View = { width: number; height: number; scale: number }
export type Modifier = 'Alt' | 'Control' | 'Meta' | 'Shift'

// Every clip (X, wide, pair, repro) shares one black head on top and no footer, so titles and captions stay in one spot and player controls never cover them (the owner, 2026-11-25, 2026-12-02: "latest design use black header"). Sizes in CSS px.
// A 26 px caption matched the pages' body text and competed with it (the owner, 2026-11-25), so the head's caption is 20 px.
// Optional bilingual mode adds a secondary subtitle line under the primary English caption while keeping single-language English as default (felixfeng33, 2026-12-02: "1并且默认是 单英语").
const PAIR_HEAD = { height: 66, bilingualHeight: 88, stillHeight: 44, stillTitlePx: 16, padPx: 24, titleTop: 10, titlePx: 14, captionTop: 30, captionH: 28, captionPx: 20, subPx: 14 }
// X documents 16:9, 1:1, 4:5, 2:3 and 9:16 video. A clip with its black head is 2:3 (the owner, 2026-11-21, 2026-12-02).
const X_RATIO = { clip: 3 / 2 }
const x: View = { width: 540, height: 540 * X_RATIO.clip - PAIR_HEAD.height, scale: 2 }
// X's phone feed shows a clip about 312 pt wide (an iPhone's 393 pt less the avatar column and margins, estimated, not measured).
const feedPt = 312

/** A project's clip settings, read from its root. */
export const CLIP_CONFIG = '.agents/clip.json'

export const CLIP = {
  fps: 60,
  // A wide clip goes to a desktop chat, where 1× pixels look soft on a Retina screen.
  wide: { width: 1100, height: 720, scale: 2 } as View,
  x,
  // A before-and-after clip goes to a team chat, rarely to X, so its two takes play side by side from the first frame on a canvas that comes out 1920 by 1080 with its bars, each take filming half of it (the owner, 2026-11-25).
  // Each take films at 3× pixels and the canvas renders at 1.5×, so a copy can zoom to 2× to fill its half without stretching a pixel; at 1× a small page area sat in the middle of an empty frame (the owner, 2026-11-25).
  pair: { width: 612, height: 530, scale: 3 } as View,
  // The canvas is as tall as its cards, so no empty band sits above or below them, up to 16:9 with the head.
  pairCanvas: { width: 1280, scale: 1.5 },
  pairHead: PAIR_HEAD,
  // A bug clip for an issue films the window the bug shows in, at 2× pixels, since a fixer watches it on a desktop (the owner, 2026-11-22).
  repro: { width: 760, height: 560, scale: 2 } as View,
  // A bug clip's page fits its cards, up to this bound in CSS px, because its copies stayed small in a page as large as the window with its band (the owner, 2026-11-26).
  // It is tall enough that two whole repro windows end stacked at about 0.9×, because side by side they shrank to 0.6× (the owner, 2026-11-26).
  reproStage: { width: 960, height: 1080, minWidth: 480 },
  feedPt,
  phoneTextPt: 9,
  // Chat bots read these into their media rules, so a change takes a bot restart.
  maxSeconds: 20,
  maxMB: 8,
  // A bug clip goes to a GitHub issue, which plays a video up to 100 MB, and runs as long as the bug takes. It ends holding the wrong state long enough to read.
  reproMaxSeconds: 60,
  reproMaxMB: 100,
  reproHoldS: 2,
  // Four beats took about 14 s in the debut, the pace the owner picked (2026-11-18).
  xSeconds: 16,
  firstBeatS: 0.8,
  beatMinS: 1.2,
  // A stretch where nothing moves gets cut down to these. "Pauses are a bit too long, humans should not lose attention" (the owner, 2026-11-19), and the pause after a result still dragged at 0.7 s and 1 s (the owner, 2026-11-20).
  stillMaxS: 0.4,
  endHoldS: 0.6,
  // Each take of a before-and-after clip keeps less stillness at its end, because the clip then holds both results together; a second of stillness after each result read as a stall (the owner, 2026-11-20).
  compareEndS: 0.4,
  // The cursor fades once the hand rests, the way Screen Studio hides it, so no scene moves it off the result and no cut makes it jump (the owner, 2026-11-20).
  cursorIdleS: 0.5,
  cursorFadeS: 0.15,
  // Clicking a dropdown or menu option too fast makes it hard to tell what was picked; pause on the hovered option before pressing without slowing cursor speed (felixfeng33, 2026-12-03).
  optionHoldMs: 450,
  // A before-and-after clip ends holding both results, so the reader compares them (the owner, 2026-11-20). Each take's own end hold counts toward it.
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

// Each copy sits in a card under a full-width band in its side's color, with a border of that color, because a small tab over a gray outline was easy to miss (the owner, 2026-11-25). Sizes in CSS px.
export const CARD = { marginPx: 16, gapPx: 16, bandPx: 28, borderPx: 2, radiusPx: 4, labelPx: 13 }

// Subtle static diffs get lost in full-screen pairs, so renderPair shades unchanged pixels outside sparse diff clusters like CleanShot Spotlight (the owner, 2026-12-15: "better this or shading what is not diff ? like cleanshot spotlight").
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

// A footer label was easy to miss, so each side shows as a badge (the owner, 2026-11-20), red before and green after, the way a diff marks removed and added lines (the owner, 2026-11-22).
export const SIDES = ['Before', 'After'] as const
/** Which take of a before-and-after clip a panel shows. */
export type Side = (typeof SIDES)[number]
export const SIDE_COLOR: Record<Side, string> = { Before: '#ef4444', After: '#16a34a' }
// A bug clip plays the reference page, which works, then beta, which shows the bug, so the reference is neutral and beta is red.
export const REFERENCE_COLOR: Record<Side, string> = { Before: '#525252', After: '#ef4444' }
// A parity pair compares an external reference against our build, so the reference is neutral gray and our build is green.
export const PARITY_COLOR: Record<Side, string> = { Before: '#525252', After: '#16a34a' }

// The drawn cursor is 22 by 26 px, so at half size and grown by changedBox's 4 px on each side its blob fits this box.
export const CURSOR_AREA = (22 / 2 + 8) * (26 / 2 + 8)
export const SAMPLE_FPS = 10

/** Each rule the checks below enforce, as the clips skill lists it. */
export const RULES: { rule: string; check: string }[] = [
  { rule: `Film and render at ${CLIP.fps} fps, and keep each filmed frame once and in order under the bars, captions and cards.`, check: 'reviewFile, renderClip' },
  { rule: `A clip runs at most ${CLIP.maxSeconds} s and ${CLIP.maxMB} MB. An X clip aims for ${CLIP.xSeconds} s or less.`, check: 'reviewTake, reviewFile' },
  { rule: `The first caption shows within ${CLIP.firstBeatS} s, so the clip opens on the action.`, check: 'reviewTake' },
  { rule: `Each caption stays up at least ${CLIP.beatMinS} s.`, check: 'reviewTake' },
  { rule: `Nothing on screen sits still for more than ${CLIP.stillMaxS} s, or ${CLIP.endHoldS} s at the end. Render cuts the extra still frames on its own, but never takes a caption under ${CLIP.beatMinS} s and never cuts a hold the scene marks with \`read(ms)\`.`, check: 'squeezePlan, renderTake' },
  { rule: 'A caption is white text on black inside the top head, so it never reads as page text or sits behind player controls. Keys show as white keycaps in it.', check: 'captionHtml, renderClip' },
  { rule: `A caption is a short sentence of at most ${CLIP.captionWords} words with no closing period. It starts with a capital, unless it starts with a [Key]. It speaks to a viewer on a Mac in Chrome, in Mac keys, and names no platform or browser (the owner, 2026-11-23). Render fixes the capital and the period on its own.`, check: 'checkCaption, fixCaption' },
  { rule: `Clips default to single-language English captions; pass an optional second line to \`beat(text, sub)\` for opt-in bilingual captions, expanding the black head to ${CLIP.pairHead.bilingualHeight} px with the secondary line at ${CLIP.pairHead.subPx} px in gray below the primary caption.`, check: 'checkSubCaption, fixSubCaption, renderClip' },
  { rule: 'A caption switches on as its action starts and off as the next one starts, with no fade.', check: 'captionOverlay' },
  { rule: `The drawn cursor shrinks toward its tip and fades out over ${CLIP.cursorFadeS} s once it has rested ${CLIP.cursorIdleS} s with no button down, and grows back as it moves, so a scene never moves it off the result. A cursor \`place\` parks stays hidden until it first moves.`, check: 'drawCursor, Clip' },
  { rule: `Clicking a dropdown or menu option holds on the hovered option for ${CLIP.optionHoldMs} ms inside \`read()\` before pressing, so viewers can see which option was picked before the menu closes.`, check: 'Clip' },
  { rule: `While a button is down, the drawn cursor stays within ${CLIP.heldLagPx} px of the pointer and never turns back on its own.`, check: 'checkTrail' },
  { rule: `The drawn cursor jumps at most ${CLIP.pressJumpPx} px at a press, and turns back at most ${CLIP.freeFlips} times on free moves.`, check: 'checkTrail' },
  { rule: `While a button is down, the pointer moves every frame, at most ${CLIP.heldGapMs} ms apart at the 90th percentile, so a stroke grows smoothly.`, check: 'checkTrail' },
  { rule: `A black head holds a one-word lowercase tag and a lowercase title of at most ${CLIP.titleWords} words on its first line at ${CLIP.pairHead.titlePx} px in gray, shrunk as far as the line needs to fit, and each step's caption in white at ${CLIP.pairHead.captionPx} px under it.`, check: 'checkTitle, renderClip, renderTake' },
  { rule: 'A crop has even sides inside the viewport. Render rounds and clamps it on its own.', check: 'fitCrop' },
  {
    rule: `A clip films X's shape, a page ${CLIP.x.width} by ${CLIP.x.height} px at ${CLIP.x.scale}× pixels, so with its ${CLIP.pairHead.height} px black head and no footer the clip is 2:3, unless it opens with \`{ shape: 'wide' }\` or the nearest \`${CLIP_CONFIG}\` above the scene or the working folder names \`"shape": "wide"\`, which films ${CLIP.wide.width} by ${CLIP.wide.height} px at ${CLIP.wide.scale}× pixels for a desktop chat under the same black head. An X clip's page text shows at ${CLIP.phoneTextPt} pt or more in a phone's feed, which shows a clip about ${CLIP.feedPt} pt wide.`,
    check: 'openClip, projectShape, reviewTake',
  },
  { rule: 'Render refuses an X-shape or a before-and-after clip without a title bar, so the clip a team chat gets is the one X can post and a before-and-after clip names what it shows.', check: 'checkBar' },
  {
    rule: `A change to how something a reader already saw behaves shows as one clip made from a take before the change and a take after it, which caption the same beats. Both film \`{ shape: 'pair' }\`, a page ${CLIP.pair.width} by ${CLIP.pair.height} px at ${CLIP.pair.scale}× pixels with no crop, and play side by side from the first frame, before left of after, both playing each step at the same moment, on a page ${CLIP.pairCanvas.width} px wide and as tall as the cards with ${CARD.marginPx} px around them, rendered at ${CLIP.pairCanvas.scale}×, so the clip is ${CLIP.pairCanvas.width * CLIP.pairCanvas.scale} px wide and at most 16:9, because such a clip goes to a team chat and rarely to X. It has no footer: one ${CLIP.pairHead.height} px black head on top holds the tag and title at ${CLIP.pairHead.titlePx} px in gray, and under them each step's caption in white at ${CLIP.pairHead.captionPx} px, both left-aligned. Each copy is a card under a ${CARD.bandPx} px band that names its side, red before and green after, with a ${CARD.borderPx} px border of the same color and ${CARD.radiusPx} px corners. A bug clip's two takes film the same repro window instead, and sit in two cards as large as ${CLIP.reproStage.width} by ${CLIP.reproStage.height} px allows, in columns or in rows, one above the other, whichever shows them larger, columns on a tie, on a page just large enough for the cards and at least ${CLIP.reproStage.minWidth} px wide. The reference take plays whole in its card while the beta card waits empty, then holds its last frame while the beta take plays whole in its own, and then both replay. The replay trims the page margin that both takes leave blank in every frame, keeps ${CLIP.comparePadPx} px of page around what is left, and zooms both copies as far as the page allows, never past their own pixels, so a pair copy zooms up to ${CLIP.pair.scale / CLIP.pairCanvas.scale}× and a bug clip's never past 1×, on the page's own color. Each take holds its result ${CLIP.compareEndS} s at most, unless the scene marks a longer \`read(ms)\`, and the replay ends holding both results for ${CLIP.compareHoldS} s. Render refuses two takes that end every step the same, and the whole clip keeps the length and size limits.`,
    check: 'checkPair, renderCompare, alignBeats, pageColor, contentBox, cardLayout, pairLayout, reproLayout, renderReplay, squeezePlan',
  },
  {
    rule: `A bug clip for an issue films with \`{ shape: 'repro' }\`, a ${CLIP.repro.width} by ${CLIP.repro.height} px window at ${CLIP.repro.scale}× pixels unless \`size\` names the window the bug needs. Render keeps its real time and cuts nothing, because a pause can be the bug. It has a pair clip's black head and no footer, and the head's first line names the browser, the route and the build instead of a title. It ends holding the wrong state at least ${CLIP.reproHoldS} s, and runs at most ${CLIP.reproMaxSeconds} s and ${CLIP.reproMaxMB} MB. A bug with a reference page shows as the before-and-after clip of a take on the reference page and a take on beta, each band naming its site, the reference gray and beta red.`,
    check: 'openClip, reviewTake, pageClip, renderClip, renderCompare',
  },
  {
    rule: `A change to how something looks at rest, such as copy or a style, shows as one image, the still before the change beside the still after it when both fit the page's width or each is taller than wide, and above it otherwise, both cropped to the area where they differ, each in a clip's card, under a ${CLIP.pairHead.stillHeight} px black head whose title is white at ${CLIP.pairHead.stillTitlePx} px. When diff clusters cover at most ${Math.round(SPOTLIGHT.maxCoverage * 100)}% of the card (${SPOTLIGHT.maxBoxes} clusters or fewer), both cards shade unchanged pixels at ${Math.round(SPOTLIGHT.alpha * 100)}% around padded cutouts (adding a faint light cutout edge on dark pages); pass \`--spotlight [x,y,w,h]\` to force or point at a control on layout shifts. It refuses two stills of different sizes or two that show the same thing.`,
    check: 'renderPair, changedBox, spotlightBoxes',
  },
]

/** One caption, from the second it starts: a short sentence, keys in brackets, or both, such as `Draw a note` or `[N] [Enter]`, plus an optional secondary-language line (`sub`) for opt-in bilingual mode. */
export type Beat = { t: number; text: string; sub?: string }
export type Crop = { x: number; y: number; w: number; h: number }
export type Box = { x: number; y: number; w: number; h: number }
/** One recording: the raw video, where the clip starts and ends in it, the page clock its trail starts at, the crop and the captions, the page size it filmed, and the page's usual text size in the crop. */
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
  /** A bug clip for an issue: render keeps its real time and names its route instead of a title. */
  repro?: boolean
}
/** One page frame: the page clock in ms, 1 while a button is down, the drawn cursor's x and y, then the real pointer's. */
export type TrailRow = [number, number, number, number, number, number]
export type Review = { fails: string[]; fixes: string[]; suggests: string[] }
/** A title bar: a gray one-word area tag, then what you do. It carries no post number, because the owner may delete a post (2026-11-19). */
export type Bar = { tag: string; title: string }
/** An image laid over a rendered clip from frame `from` until frame `to`, at `x` and `y` video px from the page's top left corner, written as ffmpeg overlay expressions, so they may use the image's `w` and `h` and the clip's time `t`. */
export type Mark = { file: string; x: string; y: string; from: number; to: number }
/** One stretch of a page clip as an aligned clip plays it: frames `from` to `to`, then its last frame held `held` more frames. */
export type Span = [from: number, to: number, held: number]
/** Where the replay puts each copy, in video px: the crop of the take it shows, each copy's size, and each copy's left edge and top. */
export type ReplayPx = { crop: Box; w: number; h: number; x: [number, number]; y: [number, number] }
/** What a viewer gets from a rendered clip. */
export type Signals = { seconds: number; firstMotionS: number; movingPct: number; resultPct: number; textPt?: number }
export type Card = { file: string; dx: number; dy: number }
/** The names and colors of a clip's two cards. */
export type CardStyle = { labels: [string, string]; colors: Record<Side, string> }
