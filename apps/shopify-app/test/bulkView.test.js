import { describe, it, expect } from 'vitest'
import {
  batchProgress, batchSummary, candidateNote, chunk, continueDelay, etaMessage, failureText, makingText, pausedMessage, saveSummary, startSummary, overPlanNotice, TABS, defaultTab,
} from '../app/bulkView.js'

const counts = (over = {}) => ({ waiting: 0, making: 0, review: 0, saved: 0, failed: 0, ...over })

describe('choosing products', () => {
  it('says how many can be made and why the rest cannot', () => {
    const products = [
      ...Array.from({ length: 120 }, () => ({ status: 'ready' })),
      { status: 'has_tryon' }, { status: 'few_photos' }, { status: 'few_photos' }, { status: 'in_batch' },
    ]
    expect(batchSummary(products)).toBe('120 products can be made. 1 already has try-on. 2 have fewer than 3 photos. 1 is already in the batch.')
    expect(batchSummary([])).toBe('No active products found here.')
  })
  it('names the reason beside each product', () => {
    expect(candidateNote('ready')).toBe(null)
    expect(candidateNote('few_photos')).toBe('Needs at least 3 photos')
    expect(candidateNote('has_tryon')).toBe('Already has try-on')
  })
  it('splits a big selection into requests the server accepts', () => {
    expect(chunk(Array.from({ length: 1100 }, (_, i) => i), 500).map((part) => part.length)).toEqual([500, 500, 100])
    expect(chunk([], 500)).toEqual([])
  })
  it('is honest about how long a big batch takes', () => {
    const limits = { perDay: 200, perWeek: 600 }
    expect(etaMessage(150, limits)).toBe('Up to 200 models are started a day, so these can all start today if you have not made others.')
    expect(etaMessage(450, limits)).toBe('Up to 200 models are started a day, so this takes about 3 days.')
    expect(etaMessage(1300, limits)).toBe('Up to 200 models are started a day and 600 a week, so this takes about 3 weeks.')
    expect(etaMessage(0, limits)).toBe(null)
  })
})

describe('messages after an action', () => {
  it('reports what was started and what was not', () => {
    expect(startSummary({ queued: 120, alreadyQueued: 0, overPlan: 0 })).toBe('120 products added to the batch.')
    expect(startSummary({ queued: 8, alreadyQueued: 2, overPlan: 12 })).toBe(
      '8 products added to the batch. 2 were already in it. 12 were left out because your plan does not have enough AI models left.',
    )
    expect(startSummary({ queued: 0, alreadyQueued: 0, overPlan: 5 })).toBe(
      'Nothing was added. 5 were left out because your plan does not have enough AI models left.',
    )
  })
  it('keeps a notice on the page when the plan has no room', () => {
    expect(overPlanNotice({ queued: 5, overPlan: 0 })).toBeNull()
    expect(overPlanNotice({ queued: 0, overPlan: 3 })).toMatch(/^Nothing was added: your plan .* save or discard those on the Models page/)
    expect(overPlanNotice({ queued: 2, overPlan: 1 })).toMatch(/^1 product was left out: /)
  })
  it('reports saves, including models that could not go on their product', () => {
    expect(saveSummary({ saved: 3, unmapped: 0, failed: 0 })).toBe('3 models saved and added to their products.')
    expect(saveSummary({ saved: 3, unmapped: 1, failed: 2 })).toBe(
      '2 models saved and added to their products. 1 was saved to your library but not added to its product. 2 could not be saved.',
    )
  })
})

describe('progress', () => {
  it('says how far the whole batch is', () => {
    expect(batchProgress(counts({ waiting: 60, making: 10, review: 25, saved: 22, failed: 3 }))).toEqual({
      finished: 50, total: 120, percent: 41, text: '50 of 120 products finished (3 failed)',
    })
    expect(batchProgress(counts({ making: 1 }))).toMatchObject({ percent: 0, text: '0 of 1 product finished' })
    expect(batchProgress(counts({ making: 1, saved: 499 })).percent).toBe(99)
    expect(batchProgress(counts({ saved: 2 })).percent).toBe(100)
    expect(batchProgress(counts()).percent).toBe(0)
  })
  it('says what is happening to each product being made', () => {
    expect(makingText({ step: 'photos', minutes: 0 })).toBe('Getting the photos ready')
    expect(makingText({ step: 'queued', minutes: 0 })).toBe('Next in line')
    expect(makingText({ step: 'building', minutes: 0 })).toBe('Building the 3D model, just started')
    expect(makingText({ step: 'building', minutes: 4 })).toBe('Building the 3D model, 4 min so far')
    expect(makingText({ step: 'finishing', minutes: 9 })).toBe('Checking the finished model')
  })
  it('explains a pause', () => {
    const limits = { perDay: 200, perWeek: 600 }
    expect(pausedMessage('DAILY_LIMIT', limits)).toContain('200')
    expect(pausedMessage('WEEKLY_LIMIT', limits)).toContain('Sunday')
    expect(pausedMessage('NO_PLAN', limits)).toContain('plan')
    expect(pausedMessage('PROVIDER', limits)).toContain('again')
    expect(pausedMessage(null, limits)).toBe(null)
  })
  it('explains each failure in the merchant words', () => {
    expect(failureText('TOO_FEW_PHOTOS')).toContain('3')
    expect(failureText('START_FAILED')).toMatch(/try again/i)
    expect(failureText('some_new_code')).toBeTruthy()
  })
  it('keeps the batch moving only while there is work, and backs off on an outage', () => {
    expect(continueDelay(counts({ review: 3 }), null)).toBe(null)
    expect(continueDelay(counts({ waiting: 1 }), null)).toBe(20_000)
    expect(continueDelay(counts({ making: 1 }), null)).toBe(20_000)
    expect(continueDelay(counts({ waiting: 1 }), 'PROVIDER')).toBe(60_000)
  })
  it('opens the tab that needs the merchant first', () => {
    expect(defaultTab(counts({ review: 1, making: 9 }))).toBe('review')
    expect(defaultTab(counts({ making: 1, waiting: 4 }))).toBe('making')
    expect(defaultTab(counts({ failed: 1 }))).toBe('failed')
    expect(TABS.map((tab) => tab.id)).toEqual(['review', 'making', 'waiting', 'failed', 'saved'])
  })
})
