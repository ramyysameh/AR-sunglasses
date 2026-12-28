import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect } from 'vitest'
import { MIN_GROUP, rate, shopifyQuery, summaryLine } from '../app/analyticsView.js'
import TryonClicks from '../app/components/TryonClicks.jsx'
import TryonResults from '../app/components/TryonResults.jsx'

global.React = React

const group = (visitors, carts, purchases) => ({ visitors, carts, purchases })
const render = (totals, over) => renderToStaticMarkup(React.createElement(TryonResults, { totals, days: 30, since: '2026-12-20T00:00:00Z', onPeriod() {}, ...over }))

describe('analytics wording', () => {
  it('shows a rate only when there is something to divide', () => {
    expect(rate(3, 200)).toBe('1.5%')
    expect(rate(0, 200)).toBe('0%')
    expect(rate(200, 200)).toBe('100%')
    expect(rate(0, 0)).toBe('–')
  })

  it('compares the two groups without claiming a cause', () => {
    const line = summaryLine({ used: group(400, 80, 24), notUsed: group(1000, 100, 20) })
    expect(line).toBe('6% of visitors who used try-on bought a try-on product afterwards, compared with 2% of those who did not use it.')
    expect(line).not.toMatch(/because|increase|boost|lift|thanks/i)
  })

  it('says it is too early while either group is small', () => {
    const small = { used: group(MIN_GROUP - 1, 5, 5), notUsed: group(5000, 1, 1) }
    expect(summaryLine(small)).toBe(`Too early to compare: each group needs at least ${MIN_GROUP} visitors.`)
    expect(summaryLine({ used: group(0, 0, 0), notUsed: group(0, 0, 0) })).toMatch(/^No visitors counted in this period yet\./)
  })

  it('writes the Shopify Analytics query with the declared event names', () => {
    expect(shopifyQuery('ar-try-on-2', 7)).toBe([
      'FROM app_events',
      '  SHOW event."ar-try-on-2".tryon_opened.tryons_opened,',
      '    event."ar-try-on-2".tryon_added_to_cart.tryon_carts,',
      '    event."ar-try-on-2".tryon_purchased.tryon_purchases',
      '  TIMESERIES day',
      '  SINCE -7d UNTIL today',
    ].join('\n'))
  })
})

describe('the results table', () => {
  it('shows both groups with counts and rates', () => {
    const html = render({ used: group(400, 80, 24), notUsed: group(1000, 100, 20) })
    for (const text of ['Used try-on', 'Did not use try-on', '400', '20% (80)', '6% (24)', '1,000', '10% (100)', '2% (20)']) expect(html).toContain(text)
  })
  it('shows counts without rates while it is too early to compare', () => {
    const html = render({ used: group(38, 9, 3), notUsed: group(640, 41, 12) })
    expect(html).toContain('Too early to compare')
    expect(html).toContain('>41<')
    expect(html).not.toMatch(/\d%/)
  })
  it('shows no empty table, only what to expect, before the first visitor', () => {
    const html = render({ used: group(0, 0, 0), notUsed: group(0, 0, 0) })
    expect(html).toContain('No visitors counted in this period yet.')
    expect(html).not.toContain('<table')
    expect(html).not.toContain('not proof')
  })
  it('says since when it counts, and marks the numbers as loading while a period loads', () => {
    const totals = { used: group(400, 80, 24), notUsed: group(1000, 100, 20) }
    expect(render(totals)).toContain('Counting since 20 December 2026')
    expect(render(totals)).toContain('aria-busy="false"')
    expect(render(totals, { loading: true })).toContain('aria-busy="true"')
  })
  it('always explains what the comparison cannot show', () => {
    const html = render({ used: group(400, 80, 24), notUsed: group(1000, 100, 20) })
    expect(html).toContain('not proof that try-on caused')
    expect(html).toContain('did not allow analytics')
  })
})

describe('clicks by product', () => {
  const clicks = (count) => Array.from({ length: count }, (_, i) => ({ productId: `gid://shopify/Product/${i + 1}`, title: `Frame ${i + 1}`, clicks: 1000 + i }))
  const show = (rows, over) => renderToStaticMarkup(React.createElement(TryonClicks, { clicks: rows, days: 7, ...over }))

  it('gives the total and each product with its clicks', () => {
    const html = show(clicks(2))
    for (const text of ['2,001 clicks on 2 products', 'last 7 days', 'Frame 1', '1,000', 'Frame 2', '1,001']) expect(html).toContain(text)
  })
  it('uses the product number when there is no name', () => {
    expect(show([{ productId: 'gid://shopify/Product/42', title: null, clicks: 1 }])).toContain('Product 42')
    expect(show([{ productId: 'gid://shopify/Product/42', title: null, clicks: 1 }])).toContain('1 click on 1 product ')
  })
  it('starts with ten products and offers the rest', () => {
    const html = show(clicks(12))
    expect(html).toContain('Frame 10<')
    expect(html).not.toContain('Frame 11<')
    expect(html).toContain('Show all 12 products')
    expect(show(clicks(10))).not.toContain('Show all')
  })
  it('says so when nobody clicked', () => {
    expect(show([])).toContain('No clicks counted in the last 7 days.')
  })
})
