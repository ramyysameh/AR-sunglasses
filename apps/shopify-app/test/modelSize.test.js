import { describe, it, expect } from 'vitest'
import { describeFrameWidth, formatModelSize, parseFrameWidth, parseModelSize, servedModelSize, sizeToSubmit } from '../app/modelSize.js'

describe('parseModelSize', () => {
  it('accepts a size inside the slider range, snapped to its step', () => {
    expect(parseModelSize('1')).toBe(1)
    expect(parseModelSize('1.25')).toBe(1.25)
    expect(parseModelSize('0.5')).toBe(0.5)
    expect(parseModelSize('2.5')).toBe(2.5)
    // Snapped, and free of float noise (25 * 0.05 is 1.2500000000000002).
    expect(parseModelSize('1.27')).toBe(1.25)
    expect(parseModelSize('1.28')).toBe(1.3)
  })

  it('refuses anything else instead of clamping it', () => {
    for (const raw of ['0.49', '2.51', '0', '-1', 'abc', '', '  ', null, undefined, 'Infinity']) {
      expect(parseModelSize(raw)).toBeNull()
    }
  })
})

describe('sizeToSubmit', () => {
  it('saves a released slider only when the size changed', () => {
    expect(sizeToSubmit('1.5', 1)).toBe(1.5)
    expect(sizeToSubmit('1', 1)).toBeNull()
    expect(sizeToSubmit('1.01', 1)).toBeNull()
    expect(sizeToSubmit('nope', 1)).toBeNull()
  })
})

describe('formatModelSize', () => {
  it('reads as a multiplier without trailing zeros', () => {
    expect(formatModelSize(1)).toBe('1×')
    expect(formatModelSize(1.25)).toBe('1.25×')
    expect(formatModelSize(1.5)).toBe('1.5×')
  })
})

describe('parseFrameWidth', () => {
  it('takes a real frame width in whole millimetres', () => {
    expect(parseFrameWidth('138')).toBe(138)
    expect(parseFrameWidth(' 137.6 ')).toBe(138)
    expect(parseFrameWidth('100')).toBe(100)
    expect(parseFrameWidth('180')).toBe(180)
  })

  it('reads an emptied box as no width', () => {
    for (const raw of ['', '  ', null, undefined]) expect(parseFrameWidth(raw)).toBeNull()
  })

  it('refuses a lens size, centimetres, inches and anything that is not a number', () => {
    for (const raw of ['52', '14.5', '5.7', '99', '181', '-140', 'abc', 'Infinity']) {
      expect(parseFrameWidth(raw)).toBeUndefined()
    }
  })
})

describe('servedModelSize', () => {
  it('leaves a model without a typed width exactly as it was', () => {
    expect(servedModelSize({ sizeMultiplier: 1 })).toBe(1)
    expect(servedModelSize({ sizeMultiplier: 1.3, frameWidthMm: null })).toBe(1.3)
  })

  it('sizes a typed width against a typical 145 mm frame', () => {
    expect(servedModelSize({ sizeMultiplier: 1, frameWidthMm: 145 })).toBe(1)
    expect(servedModelSize({ sizeMultiplier: 1, frameWidthMm: 130 })).toBeCloseTo(0.8966, 4)
    expect(servedModelSize({ sizeMultiplier: 1, frameWidthMm: 160 })).toBeCloseTo(1.1034, 4)
  })

  it('keeps the slider on top of the typed width', () => {
    expect(servedModelSize({ sizeMultiplier: 1.2, frameWidthMm: 130 })).toBeCloseTo(1.0759, 4)
  })
})

describe('describeFrameWidth', () => {
  it('says what a width does on a face', () => {
    expect(describeFrameWidth(null)).toBe('Optional. Measure straight across the front, edge to edge.')
    expect(describeFrameWidth(130)).toBe('Shown 10% smaller than a typical 145 mm frame.')
    expect(describeFrameWidth(160)).toBe('Shown 10% bigger than a typical 145 mm frame.')
    expect(describeFrameWidth(145)).toBe('Shown at the automatic fit, like a typical 145 mm frame.')
  })
})
