import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-router', () => ({
  Outlet: () => null,
  useLoaderData: () => ({ apiKey: 'test-key', pricingUrl: null }),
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
  it('keeps Workspace, Models, Tutorial and Help as the only global destinations', () => {
    const html = renderToStaticMarkup(React.createElement(App))

    expect(html.match(/<s-link /g)).toHaveLength(4)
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

  it('app loader returns no pricing redirect', async () => {
    authenticate.admin.mockResolvedValue({ admin: {}, session: { shop: 'x.myshopify.com' } })
    billing.getActivePlanName.mockResolvedValue(null)
    const result = await loader({ request: new Request('https://x/app') })
    expect(result).not.toHaveProperty('pricingUrl')
    expect(result).toHaveProperty('apiKey')
    expect(billing.pricingUrlFor).not.toHaveBeenCalled()
  })
})
