import { tagged } from './errors.server.js'

/**
 * Engraving text → vector paths (custom engraving feature).
 *
 * A shopper's name or phrase (mostly Arabic, sometimes Latin) becomes SVG path
 * data in millimetres that a laser follows. Correct Arabic shaping is the whole
 * point here: a misspelled name on a gift is a refund. HarfBuzz (harfbuzzjs)
 * does the joining, lam-alef, marks and kerning; this module adds a small bidi
 * pass so Latin words and numbers inside Arabic text keep their own order.
 *
 * Coordinates: millimetres, y down. A shaped line has its origin at the left end
 * of its baseline. A text block is in area coordinates (0,0 = the area's
 * top-left). Rim text is centred on the circle's centre (0,0).
 *
 * Fonts (OFL, see engrave-fonts/OFL.txt) are bundled as base64 via Vite's
 * `?inline` import, loaded lazily per style and cached per process. A plain
 * fs.readFile(new URL('./engrave-fonts/x', import.meta.url)) would break once
 * Vite bundles this module into build/server/…: Vite rewrites that pattern for
 * client builds only, so the relative URL would point next to the server bundle,
 * where no font file exists. Inlined bytes need no file tracing on Vercel.
 */

const FONT_STYLES = {
  ruqaa: { file: 'ArefRuqaa-Regular.ttf', load: () => import('./engrave-fonts/ArefRuqaa-Regular.ttf?inline') },
  naskh: { file: 'Amiri-Regular.ttf', load: () => import('./engrave-fonts/Amiri-Regular.ttf?inline') },
  // Reem Kufi and Oswald ship only as variable fonts; their default instance is wght 400 (Regular).
  kufi: { file: 'ReemKufi-Regular.ttf', load: () => import('./engrave-fonts/ReemKufi-Regular.ttf?inline') },
  latin: { file: 'Oswald-Regular.ttf', load: () => import('./engrave-fonts/Oswald-Regular.ttf?inline') },
}

export const FONT_STYLE_KEYS = Object.keys(FONT_STYLES)

// Tried in order when a run has glyphs the chosen font lacks (e.g. Arabic in the
// Latin-only Oswald). Amiri covers Arabic, Latin and both digit sets.
const FALLBACK_STYLES = ['naskh', 'kufi', 'ruqaa', 'latin']

const RIM_MAX_DEG = 330
const LINE_GAP_EM = 0.25 // ink-to-ink gap between stacked lines, in em

let hbPromise
const getHb = () => (hbPromise ??= import('harfbuzzjs'))

const fontCache = new Map()

function loadFont(style) {
  if (!fontCache.has(style)) {
    const p = (async () => {
      const hb = await getHb()
      const mod = await FONT_STYLES[style].load()
      const dataUrl = String(mod.default)
      const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
      const face = new hb.Face(new hb.Blob(new Uint8Array(bytes)))
      const font = new hb.Font(face)
      return { style, hb, font, upem: face.upem, outlines: new Map() }
    })()
    p.catch(() => fontCache.delete(style)) // let a failed load retry
    fontCache.set(style, p)
  }
  return fontCache.get(style)
}

function assertStyle(style) {
  if (!Object.hasOwn(FONT_STYLES, style)) throw tagged('BAD_STYLE', `unknown engrave font style: ${style}`)
}

// Glyph outline in em units (y up), cached per font.
function outline(f, gid) {
  let cmds = f.outlines.get(gid)
  if (!cmds) {
    cmds = f.font.glyphToJson(gid).map((c) => ({ type: c.type, values: c.values.map((v) => v / f.upem) }))
    f.outlines.set(gid, cmds)
  }
  return cmds
}

/* ------------------------------------------------------------------ bidi */

// Characters that only steer bidi and are invisible: dropped before shaping
// (mobile keyboards sometimes insert LRM/RLM). This pass sets direction itself.
const BIDI_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g

const isMark = (ch) => /\p{M}/u.test(ch)

function bidiClass(ch) {
  const cp = ch.codePointAt(0)
  if (isMark(ch)) return 'NSM'
  if (cp >= 0x30 && cp <= 0x39) return 'EN'
  if (cp >= 0x06f0 && cp <= 0x06f9) return 'EN' // Extended Arabic-Indic (Persian) digits
  if ((cp >= 0x0660 && cp <= 0x0669) || cp === 0x066b || cp === 0x066c) return 'AN'
  if ('/,.:\u060C'.includes(ch)) return 'CS'
  if ('+-'.includes(ch)) return 'ES'
  if ('%#$°\u066A'.includes(ch)) return 'ET'
  if (
    (cp >= 0x0590 && cp <= 0x08ff) ||
    (cp >= 0xfb1d && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff) ||
    (cp >= 0x10800 && cp <= 0x10fff) ||
    (cp >= 0x1e800 && cp <= 0x1efff)
  ) {
    return 'R'
  }
  if (/\p{L}/u.test(ch)) return 'L'
  return 'ON'
}

/**
 * A reduced UAX #9 for one line with no explicit embeddings: weak types W1–W7
 * (marks, numbers and their separators), neutrals N1–N2, implicit levels and
 * L2 reordering. Paragraph (base) direction comes from the first strong letter
 * (UAX #9 P2/P3, the same as HTML dir="auto"): first Arabic letter → RTL, first
 * Latin letter (or none) → LTR. So 'Eng. نادر' engraves as typed in a dir="auto"
 * box, with the dot right after "Eng".
 *
 * Returns runs in visual (left-to-right) order: { start, end, rtl } over UTF-16
 * indices of `text`.
 */
function bidiRuns(text) {
  const chars = [] // { i: utf16 index, len, type }
  for (let i = 0; i < text.length; ) {
    const ch = String.fromCodePoint(text.codePointAt(i))
    chars.push({ i, len: ch.length, type: bidiClass(ch) })
    i += ch.length
  }
  const rtlPara = chars.find((c) => c.type === 'L' || c.type === 'R')?.type === 'R'
  const base = rtlPara ? 'R' : 'L'
  const t = chars.map((c) => c.type)
  const n = t.length

  // W1: marks take the type of what they sit on.
  for (let k = 0; k < n; k++) if (t[k] === 'NSM') t[k] = k > 0 ? t[k - 1] : base === 'R' ? 'R' : 'L'
  // W2: European digits after Arabic letters are Arabic numbers (only the strong context matters).
  // The line start (sos) is never Arabic, so digits before the first letter stay European.
  let lastStrong = 'sos'
  for (let k = 0; k < n; k++) {
    if (t[k] === 'L' || t[k] === 'R') lastStrong = t[k]
    else if (t[k] === 'EN' && lastStrong === 'R') t[k] = 'AN'
  }
  // W4: one separator between two numbers of the same kind joins them ('26/4/2007').
  for (let k = 1; k < n - 1; k++) {
    if (t[k] === 'ES' && t[k - 1] === 'EN' && t[k + 1] === 'EN') t[k] = 'EN'
    else if (t[k] === 'CS' && t[k - 1] === t[k + 1] && (t[k - 1] === 'EN' || t[k - 1] === 'AN')) t[k] = t[k - 1]
  }
  // W5: % # $ next to European digits belong to the number.
  for (let k = 0; k < n; k++) {
    if (t[k] !== 'ET') continue
    let e = k
    while (e < n && t[e] === 'ET') e++
    if ((k > 0 && t[k - 1] === 'EN') || (e < n && t[e] === 'EN')) for (let j = k; j < e; j++) t[j] = 'EN'
    k = e - 1
  }
  // W6: leftover separators are neutral.
  for (let k = 0; k < n; k++) if (t[k] === 'ES' || t[k] === 'CS' || t[k] === 'ET') t[k] = 'ON'
  // W7: European digits in a Latin context are Latin.
  lastStrong = base
  for (let k = 0; k < n; k++) {
    if (t[k] === 'L' || t[k] === 'R') lastStrong = t[k]
    else if (t[k] === 'EN' && lastStrong === 'L') t[k] = 'L'
  }
  // N1/N2: neutrals between two same-direction sides take it (numbers count as R), else the base.
  const dirOf = (x) => (x === 'L' ? 'L' : 'R')
  for (let k = 0; k < n; k++) {
    if (t[k] !== 'ON') continue
    let e = k
    while (e < n && t[e] === 'ON') e++
    const before = k > 0 ? dirOf(t[k - 1]) : base
    const after = e < n ? dirOf(t[e]) : base
    const d = before === after ? before : base
    for (let j = k; j < e; j++) t[j] = d
    k = e - 1
  }
  // Implicit levels (I1/I2) with a paragraph level of 0 (LTR) or 1 (RTL).
  const levels = t.map((x) => {
    if (rtlPara) return x === 'R' ? 1 : 2
    return x === 'L' ? 0 : x === 'R' ? 1 : 2
  })

  // Level runs in logical order.
  const runs = []
  for (let k = 0; k < n; k++) {
    const last = runs[runs.length - 1]
    if (last && last.level === levels[k]) last.endK = k
    else runs.push({ level: levels[k], startK: k, endK: k })
  }
  // L2: from the highest level down to 1, reverse every stretch of runs at or above it.
  const maxLevel = Math.max(0, ...runs.map((r) => r.level))
  for (let lv = maxLevel; lv >= 1; lv--) {
    for (let a = 0; a < runs.length; ) {
      if (runs[a].level < lv) {
        a++
        continue
      }
      let b = a
      while (b + 1 < runs.length && runs[b + 1].level >= lv) b++
      const rev = runs.slice(a, b + 1).reverse()
      runs.splice(a, b - a + 1, ...rev)
      a = b + 1
    }
  }
  return runs.map((r) => ({
    start: chars[r.startK].i,
    end: chars[r.endK].i + chars[r.endK].len,
    rtl: r.level % 2 === 1,
  }))
}

/* --------------------------------------------------------------- shaping */

function shapeRun(f, text, run) {
  const { hb, font } = f
  const buf = new hb.Buffer()
  // Whole line as context, only the run is shaped (keeps joining correct at run edges).
  buf.addText(text, run.start, run.end - run.start)
  buf.setDirection(run.rtl ? hb.Direction.RTL : hb.Direction.LTR)
  buf.guessSegmentProperties() // script + language; direction is already set
  hb.shape(font, buf)
  return buf.getGlyphInfosAndPositions().map((g) => ({
    gid: g.codepoint,
    cluster: g.cluster,
    adv: g.xAdvance / f.upem,
    dx: g.xOffset / f.upem,
    dy: g.yOffset / f.upem,
  }))
}

function charsAtClusters(text, glyphs) {
  const out = new Set()
  for (const g of glyphs) if (g.gid === 0) out.add(String.fromCodePoint(text.codePointAt(g.cluster)))
  return [...out]
}

/**
 * Shape a line at 1 mm per em. Returns glyphs in visual order, left to right:
 * { gid, cluster, style, x, y, adv, cmds } with x/y the glyph origin (y down)
 * and cmds the outline in em units (y up).
 */
async function shapeUnit(rawText, style) {
  assertStyle(style)
  const text = String(rawText ?? '').normalize('NFC').replace(BIDI_CONTROLS, '')
  const glyphs = []
  let pen = 0
  for (const run of bidiRuns(text)) {
    for (const part of await fontParts(text, run, style)) {
      const shaped = shapeRun(part.f, text, part)
      const missing = charsAtClusters(text, shaped)
      if (missing.length) throw unsupported(missing)
      for (const g of shaped) {
        glyphs.push({
          gid: g.gid,
          cluster: g.cluster,
          style: part.f.style,
          x: pen + g.dx,
          y: -g.dy,
          adv: g.adv,
          cmds: outline(part.f, g.gid),
        })
        pen += g.adv
      }
    }
  }
  return { text, glyphs, width: pen }
}

const unsupported = (chars) =>
  Object.assign(tagged('UNSUPPORTED_CHAR', `no engraving font can draw: ${chars.join(' ')}`), { chars })

// Marks, joiners, variation selectors and spaces stay in the font of the letter before them.
const isFollower = (ch) => {
  const cp = ch.codePointAt(0)
  return cp === 0x200c || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f) || /[\p{M}\p{Zs}]/u.test(ch)
}

/**
 * Split one bidi run into pieces drawn by one font each, in visual order: the
 * chosen style wherever it has the character, else the first fallback that
 * does (Arabic typed in the Latin-only style, a symbol one font lacks). Only
 * the uncovered characters change font; the rest keep the shopper's style.
 */
async function fontParts(text, run, style) {
  const order = [style, ...FALLBACK_STYLES.filter((s) => s !== style)]
  const parts = []
  const missing = []
  let pendingStart = null // followers at the run start wait for the next letter's font
  for (let i = run.start; i < run.end; ) {
    const cp = text.codePointAt(i)
    const ch = String.fromCodePoint(cp)
    const next = i + ch.length
    const last = parts[parts.length - 1]
    if (isFollower(ch)) {
      if (last) last.end = next
      else pendingStart ??= i
      i = next
      continue
    }
    let f
    for (const s of order) {
      const cand = await loadFont(s)
      if (cand.font.nominalGlyph(cp)) {
        f = cand
        break
      }
    }
    if (!f) {
      missing.push(ch)
      if (last) last.end = next
      else pendingStart ??= i
    } else if (last && last.f === f) {
      last.end = next
    } else {
      parts.push({ f, start: pendingStart ?? i, end: next, rtl: run.rtl })
      pendingStart = null
    }
    i = next
  }
  if (missing.length) throw unsupported([...new Set(missing)])
  if (!parts.length) parts.push({ f: await loadFont(style), start: run.start, end: run.end, rtl: run.rtl })
  return run.rtl ? parts.reverse() : parts
}

/* ----------------------------------------------------------- path output */

const num = (v) => {
  const r = Math.round(v * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}

// Append one outline, mapping each em-space point (y up) through `map` to mm (y down).
function pathOf(cmds, map) {
  let d = ''
  for (const c of cmds) {
    if (c.type === 'Z') {
      d += 'Z'
      continue
    }
    d += c.type
    const v = c.values
    for (let k = 0; k < v.length; k += 2) {
      const [x, y] = map(v[k], v[k + 1])
      d += `${k ? ' ' : ''}${num(x)} ${num(y)}`
    }
  }
  return d
}

function emptyBox() {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
}
function grow(b, x, y) {
  if (x < b.minX) b.minX = x
  if (x > b.maxX) b.maxX = x
  if (y < b.minY) b.minY = y
  if (y > b.maxY) b.maxY = y
}
const boxOk = (b) => Number.isFinite(b.minX)

// Ink box of unit-shaped glyphs (outline control points; a safe over-estimate), y down.
function inkBox(glyphs) {
  const b = emptyBox()
  for (const g of glyphs) {
    for (const c of g.cmds) {
      for (let k = 0; k < c.values.length; k += 2) grow(b, g.x + c.values[k], g.y - c.values[k + 1])
    }
  }
  return b
}

/**
 * Bounding box of a path made by this module (absolute M/L/Q/C/Z commands, so
 * every number pair is a point). Control points count, so the box is a safe
 * over-estimate of the ink.
 */
export function pathBBox(d) {
  const nums = String(d).match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []
  const b = emptyBox()
  for (let k = 0; k + 1 < nums.length; k += 2) grow(b, Number(nums[k]), Number(nums[k + 1]))
  return boxOk(b) ? b : { minX: 0, minY: 0, maxX: 0, maxY: 0 }
}

function checkSize(sizeMm) {
  if (!(Number.isFinite(sizeMm) && sizeMm > 0)) throw tagged('BAD_SIZE', `bad engrave text size: ${sizeMm}`)
}

/* ------------------------------------------------------------ public API */

/**
 * Shape one line. Path origin: left end of the baseline, y down.
 * widthMm = advance width; heightMm = ink height; bbox = ink box (mm);
 * glyphs (visual order) = { gid, cluster, xMm, advanceMm, style } where
 * cluster is the UTF-16 index of the glyph's character in the NFC text.
 */
export async function shapeLine(text, style, sizeMm) {
  checkSize(sizeMm)
  const u = await shapeUnit(text, style)
  const s = sizeMm
  const d = u.glyphs.map((g) => pathOf(g.cmds, (x, y) => [(g.x + x) * s, (g.y - y) * s])).join('')
  const ub = inkBox(u.glyphs)
  const bbox = boxOk(ub)
    ? { minX: ub.minX * s, minY: ub.minY * s, maxX: ub.maxX * s, maxY: ub.maxY * s }
    : { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  return {
    d,
    widthMm: u.width * s,
    heightMm: bbox.maxY - bbox.minY,
    glyphCount: u.glyphs.length,
    bbox,
    glyphs: u.glyphs.map((g) => ({ gid: g.gid, cluster: g.cluster, xMm: g.x * s, advanceMm: g.adv * s, style: g.style })),
  }
}

/**
 * Lay 1–2 (or more) lines as a block centred in an area, at the largest size
 * (≤ maxSizeMm) whose ink fits. Each line is centred on its own ink; lines are
 * stacked ink-to-ink with a 0.25 em gap. Coordinates: area-local, mm, y down.
 * Returns { d, paths, sizeMm }: `paths` holds one outline per inked glyph (so
 * each can be its own SVG/PDF path: CorelDRAW and laser front-ends fill a
 * combined curve even-odd, which would hollow overlapping glyphs); d = paths joined.
 * Throws { code: 'TEXT_TOO_LONG' } if it only fits below minSizeMm.
 */
export async function layoutTextBlock({ lines, style, areaWmm, areaHmm, maxSizeMm = 12, minSizeMm = 2.2 }) {
  assertStyle(style)
  if (!(areaWmm > 0 && areaHmm > 0)) throw tagged('BAD_SIZE', 'engrave area must be positive')
  const shaped = []
  for (const line of (lines ?? []).map((l) => String(l ?? '').trim()).filter(Boolean)) {
    const u = await shapeUnit(line, style)
    const box = inkBox(u.glyphs)
    if (boxOk(box)) shaped.push({ u, box })
  }
  if (!shaped.length) return { d: '', paths: [], sizeMm: 0 }

  // Stack at 1 mm/em: baseline of each line so its ink top meets the cursor.
  let cursor = 0
  let blockW = 0
  for (const l of shaped) {
    l.baseline = cursor - l.box.minY
    cursor = l.baseline + l.box.maxY + LINE_GAP_EM
    blockW = Math.max(blockW, l.box.maxX - l.box.minX)
  }
  const blockH = cursor - LINE_GAP_EM

  const sizeMm = Math.min(maxSizeMm, areaWmm / blockW, areaHmm / blockH)
  if (sizeMm < minSizeMm) throw tagged('TEXT_TOO_LONG', 'engraving text does not fit the area')

  const s = sizeMm
  const top = (areaHmm - blockH * s) / 2
  const paths = []
  for (const l of shaped) {
    const left = (areaWmm - (l.box.maxX - l.box.minX) * s) / 2 - l.box.minX * s
    const by = top + l.baseline * s
    for (const g of l.u.glyphs) {
      const p = pathOf(g.cmds, (x, y) => [left + (g.x + x) * s, by + (g.y - y) * s])
      if (p) paths.push(p)
    }
  }
  return { d: paths.join(''), paths, sizeMm }
}

/**
 * Lay a line along a circle of radiusMm (the baseline; ink sits outside it),
 * centred on the top, circle centre at (0,0). Glyphs follow the shaped visual
 * order clockwise, so Arabic reads right-to-left and Latin left-to-right. Each
 * character (cluster: a letter with its marks) is rotated rigidly about the
 * point under its ink centre to the tangent there.
 * Throws { code: 'RIM_TOO_LONG', maxChars } past 330° of arc.
 *
 * position 'bottom' (coin style) centres the line at 6 o'clock instead: the
 * baseline is still the circle but the glyphs stand upright for a reader below,
 * tops toward the centre (ink inside the circle), and still read left to right
 * on screen in visual order (so Arabic reads right-to-left as usual). Used when
 * a hang hole sits at 12 o'clock.
 *
 * Returns { d, paths, glyphs }: paths = one outline per inked glyph, d = them joined.
 * glyphs[]: { gid, cluster, angleDeg, xMm, yMm }: angleDeg is the arc angle from
 * the line's centre, positive toward the reader's right; (xMm, yMm) is the
 * cluster's anchor point on the circle.
 */
export async function layoutRimText({ text, style, radiusMm, sizeMm, position = 'top' }) {
  checkSize(sizeMm)
  if (!(radiusMm > 0)) throw tagged('BAD_SIZE', 'rim radius must be positive')
  if (position !== 'top' && position !== 'bottom') throw tagged('BAD_POSITION', `unknown rim position: ${position}`)
  const bottom = position === 'bottom'
  const clean = String(text ?? '').trim()
  const u = await shapeUnit(clean, style)
  const s = sizeMm
  const R = radiusMm
  const W = u.width * s
  const limit = (RIM_MAX_DEG * Math.PI) / 180
  if (W / R > limit) {
    const chars = Array.from(u.text).length
    const maxChars = Math.max(1, Math.min(chars - 1, Math.floor((chars * limit * R) / W)))
    throw Object.assign(tagged('RIM_TOO_LONG', 'rim text is longer than the rim'), { maxChars })
  }

  // Ink centre per cluster (a base letter and its marks turn together).
  const byCluster = new Map()
  for (const g of u.glyphs) {
    if (!byCluster.has(g.cluster)) byCluster.set(g.cluster, [])
    byCluster.get(g.cluster).push(g)
  }
  const paths = []
  const placed = []
  for (const [cluster, gs] of byCluster) {
    const box = inkBox(gs)
    if (!boxOk(box)) continue // spaces
    const cx = ((box.minX + box.maxX) / 2) * s
    const theta = (cx - W / 2) / R
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    // Top: anchor at angle theta clockwise from 12 o'clock, glyph turned by +theta.
    // Bottom: anchor theta to the right of 6 o'clock, glyph turned by -theta (upright for a reader below).
    const px = R * sin
    const py = bottom ? R * cos : -R * cos
    const k = bottom ? -1 : 1
    for (const g of gs) {
      const p = pathOf(g.cmds, (x, y) => {
        const lx = (g.x + x) * s - cx
        const ly = (g.y - y) * s
        return [px + lx * cos - k * ly * sin, py + k * lx * sin + ly * cos]
      })
      if (p) paths.push(p)
      placed.push({ gid: g.gid, cluster, angleDeg: (theta * 180) / Math.PI, xMm: px, yMm: py })
    }
  }
  return { d: paths.join(''), paths, glyphs: placed }
}

/** Two lines broken at the space nearest the middle; a single word stays one line. */
export function splitTwoLines(text) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean)
  if (words.length < 2) return words.length ? [words[0]] : []
  const total = words.join(' ').length
  let best = 1
  let bestDiff = Infinity
  for (let k = 1; k < words.length; k++) {
    const first = words.slice(0, k).join(' ').length
    const diff = Math.abs(first - (total - first - 1))
    if (diff < bestDiff) {
      bestDiff = diff
      best = k
    }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')]
}
