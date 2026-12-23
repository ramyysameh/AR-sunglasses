import { describe, it, expect } from 'vitest'
import {
  FONT_STYLE_KEYS,
  shapeLine,
  layoutTextBlock,
  layoutRimText,
  splitTwoLines,
  pathBBox,
} from '../app/engraveText.server.js'

// x of the (first) glyph that belongs to the character at UTF-16 index `cluster`.
const xOfCluster = (res, cluster) => {
  const g = res.glyphs.find((gl) => gl.cluster === cluster)
  if (!g) throw new Error(`no glyph for cluster ${cluster}`)
  return g.xMm
}

const RIM_TEXT = 'ومن يتوكل على الله فهو حسبه'

describe('FONT_STYLE_KEYS', () => {
  it('lists the four styles', () => {
    expect(FONT_STYLE_KEYS).toEqual(['ruqaa', 'naskh', 'kufi', 'latin'])
  })
})

describe('shapeLine', () => {
  // Brief said glyphCount === 1. Amiri, Aref Ruqaa and Reem Kufi (all aliftype fonts) draw
  // lam-alef as TWO contextual glyphs (lam.init.Alef + alef.fina.Lam) that interlock, never a
  // single ligature glyph, so the honest check is that the lam-alef forms replaced the plain
  // letters. Without Arabic shaping the plain (nominal) glyphs would come back.
  it('forms lam-alef in every Arabic style', async () => {
    for (const style of ['naskh', 'ruqaa', 'kufi']) {
      const r = await shapeLine('لا', style, 10)
      const lam = await shapeLine('ل', style, 10)
      const alef = await shapeLine('ا', style, 10)
      expect(r.glyphCount, style).toBeLessThanOrEqual(2)
      const lamGid = r.glyphs.find((g) => g.cluster === 0).gid
      const alefGid = r.glyphs.find((g) => g.cluster === 1).gid
      expect(lamGid, style).not.toBe(lam.glyphs[0].gid)
      expect(alefGid, style).not.toBe(alef.glyphs[0].gid)
    }
  })

  it('shapes a joined Arabic name in right-to-left visual order', async () => {
    const r = await shapeLine('أحمد', 'ruqaa', 10)
    // Brief said glyphCount <= 4; Aref Ruqaa draws the hamza of أ as its own zero-advance mark
    // glyph (5 glyphs), so count letters (spacing glyphs) instead.
    expect(r.glyphs.filter((g) => g.advanceMm !== 0).length).toBeLessThanOrEqual(4)
    expect(r.glyphs.every((g) => g.gid !== 0)).toBe(true)
    // ح, م, د took their joined (initial / medial / final) forms, not the isolated ones.
    for (const [i, ch] of [[1, 'ح'], [2, 'م'], [3, 'د']]) {
      const alone = await shapeLine(ch, 'ruqaa', 10)
      const inWord = r.glyphs.filter((g) => g.cluster === i && g.advanceMm !== 0)
      expect(inWord).toHaveLength(1)
      expect(inWord[0].gid, ch).not.toBe(alone.glyphs.find((g) => g.advanceMm !== 0).gid)
    }
    expect(r.d.length).toBeGreaterThan(0)
    expect(r.d).not.toMatch(/NaN/)
    // First logical letter (أ, index 0) is drawn to the right of the last (د, index 3).
    expect(xOfCluster(r, 0)).toBeGreaterThan(xOfCluster(r, 3))
    // The alef's own ink is right of the dal's ink: compare boxes of the letters shaped alone,
    // placed at their positions in the run.
    const alef = await shapeLine('أ', 'ruqaa', 10)
    const dal = await shapeLine('د', 'ruqaa', 10)
    expect(xOfCluster(r, 0) + alef.bbox.minX).toBeGreaterThan(xOfCluster(r, 3) + dal.bbox.maxX - 0.5)
  })

  it('does not add advance for harakat', async () => {
    const plain = await shapeLine('محمد', 'naskh', 10)
    const marked = await shapeLine('مُحَمَّد', 'naskh', 10)
    expect(Math.abs(marked.widthMm - plain.widthMm) / plain.widthMm).toBeLessThanOrEqual(0.05)
  })

  it('draws Western and Arabic-Indic dates left to right', async () => {
    const west = await shapeLine('26/4/2007', 'naskh', 5)
    const east = await shapeLine('٢٦/٤/٢٠٠٧', 'naskh', 5)
    for (const r of [west, east]) {
      expect(r.d.length).toBeGreaterThan(0)
      expect(r.glyphs.every((g) => g.gid !== 0)).toBe(true)
      expect(xOfCluster(r, 0)).toBeLessThan(xOfCluster(r, 8))
    }
  })

  it('keeps digits left-to-right inside Arabic text and puts the Arabic word first on the right', async () => {
    const r = await shapeLine('مواليد 2007', 'naskh', 5)
    // '2' at index 7, '7' at index 10
    expect(xOfCluster(r, 7)).toBeLessThan(xOfCluster(r, 10))
    // the Arabic word (index 0) reads first, so it sits right of the number
    expect(xOfCluster(r, 0)).toBeGreaterThan(xOfCluster(r, 10))
  })

  it('shapes mixed Latin + Arabic with no missing glyphs (ruling R1)', async () => {
    const r = await shapeLine('Eng. نادر', 'naskh', 5)
    expect(r.d.length).toBeGreaterThan(0)
    expect(r.glyphs.every((g) => g.gid !== 0)).toBe(true)
  })

  it('takes the base direction from the first strong letter (like dir="auto")', async () => {
    // Latin first → LTR base: "Eng." on the left with its dot right after "g", Arabic on the right.
    const ltr = await shapeLine('Eng. نادر', 'naskh', 5)
    expect(xOfCluster(ltr, 0)).toBeLessThan(xOfCluster(ltr, 2)) // E left of g
    expect(xOfCluster(ltr, 3)).toBeGreaterThan(xOfCluster(ltr, 2)) // dot after g
    expect(xOfCluster(ltr, 3)).toBeLessThan(xOfCluster(ltr, 5)) // dot left of the Arabic word
    expect(xOfCluster(ltr, 5)).toBeGreaterThan(xOfCluster(ltr, 8)) // نادر itself reads right-to-left
    // Arabic first → RTL base: the Arabic word is rightmost, "Eng" to its left, and the
    // trailing dot (neutral at the end) takes the RTL base, landing left of "Eng".
    const rtl = await shapeLine('نادر Eng.', 'naskh', 5)
    expect(xOfCluster(rtl, 0)).toBeGreaterThan(xOfCluster(rtl, 5)) // ن right of E
    expect(xOfCluster(rtl, 5)).toBeLessThan(xOfCluster(rtl, 7)) // Eng still reads left-to-right
    expect(xOfCluster(rtl, 8)).toBeLessThan(xOfCluster(rtl, 5)) // dot left of E
  })

  it('keeps a leading number whole in an Arabic line (W2: line start is not Arabic)', async () => {
    // RTL base (first letter Arabic); the date comes first logically, so it sits on the right,
    // and reads 2007-4-26 left to right as a dir="auto" box shows it.
    const date = await shapeLine('2007-4-26 أحمد', 'naskh', 5)
    const xs = [0, 3, 4, 5, 6, 7, 8].map((i) => xOfCluster(date, i)) // 2 7 - 4 - 2 6
    for (let k = 1; k < xs.length; k++) expect(xs[k]).toBeGreaterThan(xs[k - 1])
    expect(xOfCluster(date, 10)).toBeLessThan(xs[0]) // the name is left of the number
    // '%' stays attached after the number: browser shows خصم 50%
    const pct = await shapeLine('50% خصم', 'naskh', 5)
    expect(xOfCluster(pct, 0)).toBeLessThan(xOfCluster(pct, 1))
    expect(xOfCluster(pct, 1)).toBeLessThan(xOfCluster(pct, 2))
    expect(xOfCluster(pct, 4)).toBeLessThan(xOfCluster(pct, 0)) // Arabic word left of the number
  })

  it('falls back to an Arabic font when the Latin style lacks Arabic glyphs', async () => {
    const r = await shapeLine('أحمد', 'latin', 5)
    expect(r.d.length).toBeGreaterThan(0)
    expect(r.glyphs.every((g) => g.gid !== 0)).toBe(true)
  })

  it('changes font only for the characters the chosen style cannot draw', async () => {
    // Oswald (latin) has no Arabic: the Arabic word falls back, the Latin word stays Oswald.
    const mixed = await shapeLine('Karma كرمة', 'latin', 5)
    expect(mixed.glyphs.filter((g) => g.cluster <= 4).every((g) => g.style === 'latin')).toBe(true)
    expect(mixed.glyphs.filter((g) => g.cluster >= 6).every((g) => g.style !== 'latin')).toBe(true)
    // A symbol Aref Ruqaa lacks does not drag the Arabic words out of Ruqaa.
    const heart = await shapeLine('عبد الله ❤', 'ruqaa', 5)
    expect(heart.glyphs.every((g) => g.gid !== 0)).toBe(true)
    expect(heart.glyphs.filter((g) => g.cluster < 8).every((g) => g.style === 'ruqaa')).toBe(true)
  })

  it('every style shapes Arabic and Latin without .notdef', async () => {
    for (const style of FONT_STYLE_KEYS) {
      for (const text of ['أحمد', 'Karma 2007']) {
        const r = await shapeLine(text, style, 5)
        expect(r.glyphs.every((g) => g.gid !== 0), `${style} ${text}`).toBe(true)
        expect(r.d).not.toMatch(/NaN/)
      }
    }
  })

  it('rejects characters no font can draw', async () => {
    await expect(shapeLine('😀', 'naskh', 5)).rejects.toMatchObject({ code: 'UNSUPPORTED_CHAR' })
  })

  it('rejects an unknown style', async () => {
    await expect(shapeLine('a', 'comic', 5)).rejects.toMatchObject({ code: 'BAD_STYLE' })
  })
})

describe('layoutTextBlock', () => {
  it('fits a name into a 26 mm square, centred', async () => {
    const r = await layoutTextBlock({ lines: ['أحمد'], style: 'ruqaa', areaWmm: 26, areaHmm: 26 })
    expect(r.sizeMm).toBeLessThanOrEqual(12)
    expect(r.sizeMm).toBeGreaterThan(2.2)
    const b = pathBBox(r.d)
    expect(b.minX).toBeGreaterThanOrEqual(-1e-6)
    expect(b.minY).toBeGreaterThanOrEqual(-1e-6)
    expect(b.maxX).toBeLessThanOrEqual(26 + 1e-6)
    expect(b.maxY).toBeLessThanOrEqual(26 + 1e-6)
    expect((b.minX + b.maxX) / 2).toBeCloseTo(13, 1)
    expect((b.minY + b.maxY) / 2).toBeCloseTo(13, 1)
  })

  it('stacks two lines without overlap', async () => {
    const r = await layoutTextBlock({ lines: ['سوف يأتي', 'اليوم'], style: 'naskh', areaWmm: 30, areaHmm: 20 })
    const b = pathBBox(r.d)
    expect(b.maxX).toBeLessThanOrEqual(30 + 1e-6)
    expect(b.maxY).toBeLessThanOrEqual(20 + 1e-6)
    expect(r.sizeMm).toBeGreaterThan(2.2)
  })

  it('throws TEXT_TOO_LONG when 40 words cannot fit 10 x 4 mm', async () => {
    const phrase = Array.from({ length: 40 }, (_, i) => (i % 2 ? 'كلمة' : 'word')).join(' ')
    await expect(
      layoutTextBlock({ lines: [phrase], style: 'naskh', areaWmm: 10, areaHmm: 4 }),
    ).rejects.toMatchObject({ code: 'TEXT_TOO_LONG' })
  })
})

describe('layoutRimText', () => {
  it('lays a phrase along a 13 mm rim, centred on top', async () => {
    const r = await layoutRimText({ text: RIM_TEXT, style: 'naskh', radiusMm: 13, sizeMm: 2.6 })
    expect(r.d.length).toBeGreaterThan(0)
    expect(r.d).not.toMatch(/NaN/)
    const b = pathBBox(r.d)
    // circle centred on the origin; glyphs sit outside the baseline circle, never past ~R + size*1.6
    const reach = 13 + 2.6 * 1.6
    for (const v of [b.minX, b.minY, b.maxX, b.maxY]) expect(Math.abs(v)).toBeLessThanOrEqual(reach)
    expect(b.minY).toBeLessThan(-13) // reaches over the top
  })

  it('reads right-to-left for Arabic and left-to-right for Latin', async () => {
    const ar = await layoutRimText({ text: 'أحمد', style: 'naskh', radiusMm: 13, sizeMm: 3 })
    const first = ar.glyphs.find((g) => g.cluster === 0)
    const last = ar.glyphs.find((g) => g.cluster === 3)
    expect(first.angleDeg).toBeGreaterThan(last.angleDeg) // clockwise from top: first letter on the right
    const la = await layoutRimText({ text: 'Karma', style: 'latin', radiusMm: 13, sizeMm: 3 })
    const k = la.glyphs.find((g) => g.cluster === 0)
    const a = la.glyphs.find((g) => g.cluster === 4)
    expect(k.angleDeg).toBeLessThan(0)
    expect(a.angleDeg).toBeGreaterThan(0)
  })

  it('bottom position: coin style at 6 o\'clock, upright, same reading order', async () => {
    const R = 13
    const ar = await layoutRimText({ text: 'أحمد', style: 'naskh', radiusMm: R, sizeMm: 3, position: 'bottom' })
    const first = ar.glyphs.find((g) => g.cluster === 0)
    const last = ar.glyphs.find((g) => g.cluster === 3)
    expect(first.xMm).toBeGreaterThan(last.xMm) // Arabic: first letter on the reader's right
    expect(first.yMm).toBeGreaterThan(0) // below the centre
    const b = pathBBox(ar.d)
    expect(b.minY).toBeGreaterThan(0) // all ink in the bottom half
    expect(b.minY).toBeLessThan(R - 1) // glyph tops reach in toward the centre
    expect(b.maxY).toBeLessThanOrEqual(R + 3 * 0.8) // only descenders cross the baseline circle
    const la = await layoutRimText({ text: 'Karma', style: 'latin', radiusMm: R, sizeMm: 3, position: 'bottom' })
    const k = la.glyphs.find((g) => g.cluster === 0)
    const a = la.glyphs.find((g) => g.cluster === 4)
    expect(k.xMm).toBeLessThan(a.xMm) // Latin: left to right
    // Same left-to-right spread as on top (a flipped-over arc would mirror it).
    const top = await layoutRimText({ text: 'Karma', style: 'latin', radiusMm: R, sizeMm: 3 })
    expect(top.glyphs.find((g) => g.cluster === 0).xMm).toBeCloseTo(k.xMm, 6)
  })

  it('rejects an unknown rim position', async () => {
    await expect(layoutRimText({ text: 'Ali', style: 'latin', radiusMm: 13, sizeMm: 3, position: 'left' })).rejects.toMatchObject({
      code: 'BAD_POSITION',
    })
  })

  it('throws RIM_TOO_LONG with a positive maxChars past 330 degrees', async () => {
    const long = Array(4).fill(RIM_TEXT).join(' ')
    const err = await layoutRimText({ text: long, style: 'naskh', radiusMm: 13, sizeMm: 2.6 }).catch((e) => e)
    expect(err).toMatchObject({ code: 'RIM_TOO_LONG' })
    expect(err.maxChars).toBeGreaterThan(0)
    expect(err.maxChars).toBeLessThan(long.length)
  })
})

describe('splitTwoLines', () => {
  it('breaks at the space nearest the middle', () => {
    const lines = splitTwoLines('سوف يأتي اليوم')
    expect(lines).toHaveLength(2)
    expect(lines.join(' ')).toBe('سوف يأتي اليوم')
  })
  it('keeps a single word on one line', () => {
    expect(splitTwoLines('Karma')).toEqual(['Karma'])
  })
  it('collapses extra spaces', () => {
    expect(splitTwoLines('  Ali   Sara ')).toEqual(['Ali', 'Sara'])
  })
})
