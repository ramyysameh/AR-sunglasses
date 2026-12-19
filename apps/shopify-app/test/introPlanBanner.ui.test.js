import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import IntroPlanBanner from '../app/components/IntroPlanBanner.jsx'

global.React = React

const pricingUrl = 'https://admin.shopify.com/store/demo/charges/ar-try-on/pricing_plans'
const render = (intro) => renderToStaticMarkup(React.createElement(IntroPlanBanner, { intro, pricingUrl }))

describe('IntroPlanBanner', () => {
  it('renders nothing for regular plans or early in the half-price month', () => {
    expect(render(null)).toBe('')
    expect(render({ endsAt: '2027-01-20T10:00:00.000Z', ended: false, endingSoon: false })).toBe('')
  })

  it('reminds in the last week, with the end date and a plan button', () => {
    const html = render({ endsAt: '2027-01-20T10:00:00.000Z', ended: false, endingSoon: true })
    expect(html).toContain('Your half-price first month ends on January 20')
    expect(html).toContain('Choose a plan')
  })

  it('says try-on is paused once the month is over', () => {
    const html = render({ endsAt: '2027-01-20T10:00:00.000Z', ended: true, endingSoon: false })
    expect(html).toContain('Your half-price first month has ended')
    expect(html).toContain('Try-on is paused')
    expect(html).toContain('Choose a plan')
  })
})
