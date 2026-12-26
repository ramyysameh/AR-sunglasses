import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect } from 'vitest'
import { MIN_GROUP, rate, shopifyQuery, summaryLine } from '../app/analyticsView.js'
import TryonResults from '../app/components/TryonResults.jsx'

global.React = React

const group = (visitors, carts, purchases) => ({ visitors, carts, purchases })
const render = (totals) => renderToStaticMarkup(React.createElement(TryonResults, { totals, days: 30, onPeriod() {} }))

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
    expect(summaryLine({ used: group(0, 0, 0), notUsed: group(0, 0, 0) })).toBe('No visitors counted in this period yet.')
  })

  it('writes the Shopify Analytics query with the declared event names', () => {
    expect(shopifyQuery('ar-try-on-2')).toBe([
      'FROM app_events',
      '  SHOW event."ar-try-on-2".tryon_opened.tryons_opened,',
      '    event."ar-try-on-2".tryon_added_to_cart.tryon_carts,',
      '    event."ar-try-on-2".tryon_purchased.tryon_purchases',
      '  TIMESERIES day',
      '  SINCE -30d UNTIL today',
    ].join('\n'))
  })
})

describe('the results table', () => {
  it('shows both groups with counts and rates', () => {
    const html = render({ used: group(400, 80, 24), notUsed: group(1000, 100, 20) })
    for (const text of ['Used try-on', 'Did not use try-on', '400', '80 (20%)', '24 (6%)', '1,000', '100 (10%)', '20 (2%)']) expect(html).toContain(text)
  })
  it('always explains what the comparison cannot show', () => {
    const html = render({ used: group(400, 80, 24), notUsed: group(1000, 100, 20) })
    expect(html).toContain('not proof that try-on caused')
    expect(html).toContain('did not allow analytics')
  })
})
