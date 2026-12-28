import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import BulkProgress from '../app/components/BulkProgress.jsx'

global.React = React

const view = {
  counts: { waiting: 60, making: 10, review: 25, saved: 22, failed: 3 },
  page: 0, pages: 1, reviewIds: [],
  items: [{ id: 'i1', state: 'making', title: 'Round Black', imageUrl: null, step: 'building', minutes: 4 }],
}
const html = renderToStaticMarkup(React.createElement(BulkProgress, {
  view, tab: 'making', limits: { perDay: 200, perWeek: 600 }, paused: 'DAILY_LIMIT', busyIds: new Set(), saving: null,
}))

describe('BulkProgress', () => {
  it('shows how far the batch is, also while it is paused', () => {
    expect(html).toContain('50 of 120 products finished (3 failed)')
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuemax="120"[^>]*aria-valuenow="50"/)
    expect(html).toContain('width:41%')
    expect(html).toContain('Paused')
  })
  it('says what is happening to a product being made', () => {
    expect(html).toContain('Building the 3D model, 4 min so far')
  })
})
