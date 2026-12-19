import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import PlanUsage, { usagePercent, aiModelsLine } from '../app/components/PlanUsage.jsx'

global.React = React

function limited(overrides = {}) {
  return {
    planName: 'Growth',
    used: 10,
    limit: 40,
    unlimited: false,
    atLimit: false,
    pricingUrl: 'https://admin.shopify.com/store/demo/charges/ar-try-on/pricing_plans',
    ...overrides,
  }
}

function render(usage) {
  return renderToStaticMarkup(React.createElement(PlanUsage, { usage }))
}

describe('usagePercent', () => {
  it('scales used against limit', () => {
    expect(usagePercent({ used: 10, limit: 40 })).toBe(25)
    expect(usagePercent({ used: 0, limit: 10 })).toBe(0)
    expect(usagePercent({ used: 10, limit: 10 })).toBe(100)
  })

  it('clamps a used count that exceeds the limit after a downgrade', () => {
    expect(usagePercent({ used: 41, limit: 40 })).toBe(100)
  })

  it('returns 0 rather than NaN for an unlimited or zero limit', () => {
    expect(usagePercent({ used: 5, limit: Infinity })).toBe(0)
    expect(usagePercent({ used: 5, limit: 0 })).toBe(0)
  })
})

describe('PlanUsage on a limited plan', () => {
  it('shows the plan, the meter and an upgrade action', () => {
    const html = render(limited())
    expect(html).toContain('Growth')
    expect(html).toContain('10 / 40 products')
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('aria-valuemax="40"')
    expect(html).toContain('aria-valuenow="10"')
    expect(html).toContain('aria-label="10 of 40 products used"')
    expect(html).toContain('width:25%')
    expect(html).toContain('30 products remaining')
    expect(html).toMatch(/<s-button[^>]*accessibilityLabel="Upgrade plan"/)
  })

  it('singularises a single remaining product', () => {
    expect(render(limited({ used: 39 }))).toContain('1 product remaining')
  })

  it('marks the bar full and swaps the copy at the limit', () => {
    const html = render(limited({ used: 40, atLimit: true }))
    expect(html).toContain('workspace-plan-fill is-full')
    expect(html).toContain('width:100%')
    expect(html).toContain('Upgrade to add more products')
    expect(html).not.toContain('products remaining')
  })

  it('omits the upgrade action when there is no pricing url', () => {
    const html = render(limited({ pricingUrl: null }))
    expect(html).toContain('role="progressbar"')
    expect(html).not.toContain('Upgrade plan')
  })

  it('falls back to "No plan" when the shop has no subscription', () => {
    expect(render(limited({ planName: null }))).toContain('No plan')
  })
})

describe('PlanUsage on an unlimited plan', () => {
  const pro = { planName: 'Pro', used: 7, limit: Infinity, unlimited: true, atLimit: false, pricingUrl: null }

  it('shows the plan and count but no meter and no upgrade', () => {
    const html = render(pro)
    expect(html).toContain('Pro')
    expect(html).toContain('7 products using try-on')
    // A bar against Infinity measures nothing, and there is no higher plan.
    expect(html).not.toContain('role="progressbar"')
    expect(html).not.toContain('Upgrade plan')
  })

  it('singularises a single product', () => {
    expect(render({ ...pro, used: 1 })).toContain('1 product using try-on')
  })
})

describe('PlanUsage without usage data', () => {
  it('renders nothing rather than throwing', () => {
    expect(render(undefined)).toBe('')
  })
})

describe('aiModelsLine', () => {
  it('shows free AI models used, or a plain count on unlimited plans', () => {
    expect(aiModelsLine({ allowance: 10, used: 3, unlimited: false, freeRemaining: 7 })).toBe('3 / 10 AI models used')
    expect(aiModelsLine({ allowance: 10, used: 12, unlimited: false, freeRemaining: 0 })).toBe('10 / 10 AI models used')
    expect(aiModelsLine({ allowance: null, used: 1, unlimited: true, freeRemaining: null })).toBe('1 AI model created')
  })
})

describe('PlanUsage on the Preview tier', () => {
  const preview = (overrides = {}) => limited({ planName: 'Preview', used: 0, limit: 1, ...overrides })
  const renderPreview = (usage, aiModels = null, freeModelUsed = false, extra = {}) => renderToStaticMarkup(React.createElement(PlanUsage, { usage, aiModels, freeModelUsed, ...extra }))

  it('has one Choose a plan button and no separate Open plans link', () => {
    const html = renderPreview(preview())
    expect(html.match(/>Choose a plan<\/s-button>/g)).toHaveLength(1)
    expect(html).not.toContain('Open plans')
  })

  it('hides its Choose a plan button when the setup steps already show one', () => {
    const html = renderPreview(preview(), null, false, { showPlanAction: false })
    expect(html).toContain('Free preview')
    expect(html).not.toContain('Choose a plan</s-button>')
  })

  it('shows "Free preview" and a Choose a plan action instead of a plan meter', () => {
    const html = renderPreview(preview(), { allowance: 1, used: 0, unlimited: false, freeRemaining: 1 })
    expect(html).toContain('Free preview')
    expect(html).toContain('Choose a plan')
    expect(html).not.toContain('progressbar')
    expect(html).not.toContain('Upgrade plan')
    expect(html).not.toContain('products remaining')
    expect(html).not.toContain('AI models used')
    expect(html).not.toContain('Your free 3D model is used')
  })

  it('says the free model is used once the claim is consumed, even with no saved model', () => {
    const html = renderPreview(preview(), { allowance: 1, used: 0, unlimited: false, freeRemaining: 1 }, true)
    expect(html).toContain('Your free 3D model is used. Choose a plan to create more models.')
    expect(html).not.toContain('Your first 3D model is free')
  })

  it('keeps the plan meter for paid plans', () => {
    const html = render(limited())
    expect(html).toContain('progressbar')
    expect(html).not.toContain('Free preview')
  })
})
