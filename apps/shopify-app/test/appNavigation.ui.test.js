import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ data: { apiKey: 'test-key', pricingUrl: null } }))
vi.mock('react-router', () => ({
  Outlet: () => null,
  useLoaderData: () => nav.data,
  useRouteError: vi.fn(),
}))
vi.mock('@shopify/shopify-app-react-router/react', () => ({
  AppProvider: ({ children }) => children,
}))
vi.mock('@shopify/shopify-app-react-router/server', () => ({
  boundary: { error: vi.fn(), headers: vi.fn() },
}))
vi.mock('../app/shopify.server.js', () => ({ authenticate: { admin: vi.fn() } }))
vi.mock('../app/billing.server.js', () => ({
  getActivePlanName: vi.fn(),
  pricingUrlFor: vi.fn(),
}))

global.React = React

const { default: App, loader } = await import('../app/routes/app.jsx')
const { authenticate } = await import('../app/shopify.server.js')
const billing = await import('../app/billing.server.js')

describe('app navigation', () => {
  it('keeps Workspace, Models, Analytics, Tutorial and Help as the only global destinations', () => {
    const html = renderToStaticMarkup(React.createElement(App))

    expect(html.match(/<s-link /g)).toHaveLength(5)
    expect(html).toContain('<s-link href="/app/analytics">Analytics</s-link>')
    // Help was a routed page with no way to reach it.
    expect(html).toContain('<s-link href="/app/additional">Help</s-link>')
    expect(html).toContain('<s-link href="/app" rel="home">Workspace</s-link>')
    expect(html).toContain('<s-link href="/app/models">Models</s-link>')
    expect(html).toContain('<s-link href="/app/tutorial">Tutorial</s-link>')
  })

  it('renders the nav for an unpaid shop (no Choose a plan welcome page)', () => {
    const html = renderToStaticMarkup(React.createElement(App))
    expect(html).toContain('<s-app-nav>')
    expect(html).not.toContain('Welcome to AR Try-on')
  })

  it('adds Custom designs only for a shop with custom engraving', () => {
    nav.data = { apiKey: 'test-key', engrave: true }
    try {
      const html = renderToStaticMarkup(React.createElement(App))
      expect(html).toContain('<s-link href="/app/designs">Custom designs</s-link>')
      expect(html.match(/<s-link /g)).toHaveLength(6)
    } finally {
      nav.data = { apiKey: 'test-key', pricingUrl: null }
    }
  })

  it('adds Create in bulk only where AI models are on', () => {
    nav.data = { apiKey: 'test-key', bulk: true }
    try {
      expect(renderToStaticMarkup(React.createElement(App))).toContain('<s-link href="/app/bulk">Create in bulk</s-link>')
    } finally {
      nav.data = { apiKey: 'test-key', pricingUrl: null }
    }
    expect(renderToStaticMarkup(React.createElement(App))).not.toContain('/app/bulk')
  })

  it('app loader reports custom engraving off for a shop without it', async () => {
    authenticate.admin.mockResolvedValue({ admin: {}, session: { shop: 'x.myshopify.com' } })
    expect(await loader({ request: new Request('https://x/app') })).toMatchObject({ engrave: false })
  })

  it('app loader returns no pricing redirect', async () => {
    authenticate.admin.mockResolvedValue({ admin: {}, session: { shop: 'x.myshopify.com' } })
    billing.getActivePlanName.mockResolvedValue(null)
    const result = await loader({ request: new Request('https://x/app') })
    expect(result).not.toHaveProperty('pricingUrl')
    expect(result).toHaveProperty('apiKey')
    expect(billing.pricingUrlFor).not.toHaveBeenCalled()
  })
})
