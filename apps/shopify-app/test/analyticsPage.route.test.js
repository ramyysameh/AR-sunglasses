import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({}))
vi.mock('../app/shopify.server', () => ({ authenticate: { admin: async () => ({ session: { shop: 's.myshopify.com' }, admin: {} }) } }))
vi.mock('../app/db.server', () => ({ default: {} }))
vi.mock('@shopify/shopify-app-react-router/server', () => ({ boundary: { headers: () => ({}) } }))
vi.mock('@shopify/app-bridge-react', () => ({ useAppBridge: () => ({}) }))
vi.mock('../app/appEvents.server', () => ({ APP_HANDLE: 'ar-try-on-2' }))
vi.mock('../app/billing.server', () => ({
  getAdminPlan: async () => ({ paid: h.paid }), pricingUrlFor: () => '/plans',
  getShopSubscription: async () => ({}), isServable: () => h.servable,
}))
vi.mock('../app/analyticsSettings.server', () => ({
  ANALYTICS_SCOPES: [], pixelState: async () => h.pixel, readSettings: async () => ({ analyticsSince: h.since, googleEvents: false }),
}))
vi.mock('../app/tryonAnalytics.server', () => ({
  PERIODS: [7, 30, 90], summarize: async (_db, args) => { h.asked = args; return 'totals' }, productClicks: async () => h.clicks,
}))
vi.mock('../app/products.server', () => ({ fetchProductsByIds: async (_admin, ids) => h.products(ids) }))

const { loader } = await import('../app/routes/app.analytics.jsx')
const load = (query = '') => loader({ request: new Request(`https://app.test/app/analytics${query}`) })

beforeEach(() => Object.assign(h, {
  paid: true, servable: true, pixel: 'connected', since: new Date('2026-12-20T00:00:00Z'), clicks: [], asked: null, products: () => new Map(),
}))

describe('analytics page data', () => {
  it('counts from the date it shows', async () => {
    expect(await load('?days=7')).toMatchObject({ on: true, counting: true, removed: false, days: 7, totals: 'totals', since: '2026-12-20T00:00:00.000Z' })
    expect(h.asked).toMatchObject({ days: 7, since: h.since })
  })

  it('says why when the pixel was removed, and not to a store that never turned it on', async () => {
    h.pixel = 'missing'
    expect(await load()).toMatchObject({ on: false, removed: true, counting: false })
    h.since = null
    expect(await load()).toMatchObject({ on: false, removed: false, counting: false })
  })

  it('says counting is paused only when the server really drops the visits', async () => {
    h.paid = false
    expect(await load()).toMatchObject({ needsPlan: true, on: true, counting: true })
    h.servable = false
    expect(await load()).toMatchObject({ needsPlan: true, on: true, counting: false })
  })

  it('names the clicked products, and keeps the numbers when Shopify does not answer', async () => {
    h.clicks = [{ productId: 'gid://shopify/Product/1', clicks: 5 }, { productId: 'gid://shopify/Product/2', clicks: 1 }]
    h.products = () => new Map([['gid://shopify/Product/1', { title: 'Aviator' }]])
    expect((await load()).clicks).toEqual([{ productId: 'gid://shopify/Product/1', clicks: 5, title: 'Aviator' }, { productId: 'gid://shopify/Product/2', clicks: 1, title: null }])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.products = () => { throw new Error('no answer') }
    expect((await load()).clicks.map((row) => row.title)).toEqual([null, null])
  })
})
