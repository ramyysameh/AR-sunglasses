import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ servable: true, mappings: [], catalog: [], flags: {}, fails: false }))
vi.mock('../app/db.server.js', () => ({
  default: {
    productMapping: {
      findMany: async () => {
        if (h.fails) throw new Error('db down')
        return h.mappings
      },
    },
    tryonCatalogItem: { findMany: async () => h.catalog },
  },
}))
vi.mock('../app/billing.server.js', () => ({
  getShopSubscription: async () => ({}), hasFreeAccess: () => false, isServable: () => h.servable,
}))
vi.mock('../app/analyticsSettings.server.js', () => ({ storefrontFlags: async () => h.flags }))

const { loader } = await import('../app/routes/api.tryon-products.jsx')
const ask = (query = '?shop=shop.myshopify.com') => loader({ request: new Request(`https://app.test/api/tryon-products${query}`) })
const gid = (id) => `gid://shopify/Product/${id}`

beforeEach(() => {
  Object.assign(h, { servable: true, catalog: [], flags: {}, fails: false })
  h.mappings = [{ productId: gid(1), productHandle: 'aviator' }, { productId: gid(2), productHandle: 'round-black' }]
})

describe('GET /api/tryon-products', () => {
  it('lists the products that have try-on, by the handle in their page address', async () => {
    const res = await ask()
    expect(await res.json()).toEqual({ available: true, products: { aviator: '1', 'round-black': '2' } })
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Cache-Control')).toMatch(/s-maxage=\d+/)
  })

  it('prefers the daily-synced handle, and leaves out a product without any', async () => {
    h.mappings.push({ productId: gid(3), productHandle: null })
    h.catalog = [{ productId: gid(1), handle: 'aviator-gold' }]
    expect((await (await ask()).json()).products).toEqual({ 'aviator-gold': '1', 'round-black': '2' })
  })

  it('leaves out a product whose try-on is for some variants only', async () => {
    h.mappings[1].variantIds = ['gid://shopify/ProductVariant/9']
    expect((await (await ask()).json()).products).toEqual({ aviator: '1' })
  })

  it('passes on what the merchant switched on', async () => {
    h.flags = { analytics: true }
    expect(await (await ask()).json()).toMatchObject({ available: true, analytics: true })
  })

  it('lists nothing for a store without a plan', async () => {
    h.servable = false
    expect(await (await ask()).json()).toEqual({ available: false, products: {} })
  })

  it('refuses a bad shop, and never caches a database failure', async () => {
    expect((await ask('?shop=evil.example')).status).toBe(400)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.fails = true
    const res = await ask()
    expect(res.status).toBe(503)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
})
