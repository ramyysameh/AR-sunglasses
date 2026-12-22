import { describe, it, expect, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => ({
  webhook: null,
  webhookError: null,
  mapping: null,
  session: null,
  unauth: vi.fn(),
  sync: vi.fn(),
  del: vi.fn(),
  prisma: { productMapping: { findUnique: vi.fn() }, session: { findFirst: vi.fn() }, shopSetting: { findUnique: vi.fn() } },
}))

vi.mock('../app/shopify.server.js', () => ({
  authenticate: {
    webhook: async () => {
      if (h.webhookError) throw h.webhookError
      return h.webhook
    },
  },
  unauthenticated: { admin: (...a) => h.unauth(...a) },
}))
vi.mock('../app/db.server.js', () => ({ default: h.prisma }))
vi.mock('../app/tryonCatalog.server.js', () => ({
  syncCatalogItems: (...a) => h.sync(...a),
  deleteCatalogItems: (...a) => h.del(...a),
}))

const update = await import('../app/routes/webhooks.products.update.jsx')
const del = await import('../app/routes/webhooks.products.delete.jsx')

const SHOP = 'wh.myshopify.com'
const GID = 'gid://shopify/Product/55'
const req = () => new Request('https://app.test/webhooks/products/update', { method: 'POST' })
const fakeAdmin = { graphql: vi.fn() }

beforeEach(() => {
  vi.clearAllMocks()
  h.webhookError = null
  h.webhook = { shop: SHOP, topic: 'PRODUCTS_UPDATE', payload: { id: 55, admin_graphql_api_id: GID } }
  h.prisma.productMapping.findUnique.mockResolvedValue({ id: 'm' })
  h.prisma.session.findFirst.mockResolvedValue({ id: 'offline_wh' })
  h.unauth.mockResolvedValue({ admin: fakeAdmin })
  h.prisma.shopSetting.findUnique.mockResolvedValue(null)
  h.sync.mockResolvedValue({ upserted: 1, deleted: 0 })
  h.del.mockResolvedValue(1)
})

describe('products/update webhook', () => {
  it('does nothing for a store that opted out', async () => {
    h.prisma.shopSetting.findUnique.mockResolvedValue({ listedInAgentSearch: false })
    expect((await update.action({ request: req() })).status).toBe(200)
    expect(h.sync).not.toHaveBeenCalled()
    expect(h.unauth).not.toHaveBeenCalled()
  })

  it('propagates the rejection when HMAC verification fails', async () => {
    h.webhookError = new Response('Unauthorized', { status: 401 })
    await expect(update.action({ request: req() })).rejects.toBeInstanceOf(Response)
    expect(h.unauth).not.toHaveBeenCalled()
  })

  it('returns 200 with no Admin call for an unmapped product', async () => {
    h.prisma.productMapping.findUnique.mockResolvedValue(null)
    const res = await update.action({ request: req() })
    expect(res.status).toBe(200)
    expect(h.unauth).not.toHaveBeenCalled()
    expect(h.sync).not.toHaveBeenCalled()
  })

  it('returns 200 with no Admin call when the shop has no offline session', async () => {
    h.prisma.session.findFirst.mockResolvedValue(null)
    const res = await update.action({ request: req() })
    expect(res.status).toBe(200)
    expect(h.unauth).not.toHaveBeenCalled()
  })

  it('syncs a mapped product once through unauthenticated.admin', async () => {
    const res = await update.action({ request: req() })
    expect(res.status).toBe(200)
    expect(h.unauth).toHaveBeenCalledWith(SHOP)
    expect(h.sync).toHaveBeenCalledTimes(1)
    expect(h.sync).toHaveBeenCalledWith(fakeAdmin, h.prisma, SHOP, [GID])
    expect(h.prisma.productMapping.findUnique).toHaveBeenCalledWith({ where: { shop_productId: { shop: SHOP, productId: GID } } })
  })

  it('builds the GID from the numeric id when admin_graphql_api_id is absent', async () => {
    h.webhook = { shop: SHOP, topic: 'PRODUCTS_UPDATE', payload: { id: 55 } }
    await update.action({ request: req() })
    expect(h.sync).toHaveBeenCalledWith(fakeAdmin, h.prisma, SHOP, [GID])
  })

  it('still returns 200 when the Admin client or the sync throws', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.unauth.mockRejectedValueOnce(new Error('token dead'))
    expect((await update.action({ request: req() })).status).toBe(200)
    h.sync.mockRejectedValueOnce(new Error('admin down'))
    expect((await update.action({ request: req() })).status).toBe(200)
    h.prisma.productMapping.findUnique.mockRejectedValueOnce(new Error('db'))
    expect((await update.action({ request: req() })).status).toBe(200)
    spy.mockRestore()
  })
})

describe('products/delete webhook', () => {
  it('propagates the rejection when HMAC verification fails', async () => {
    h.webhookError = new Response('Unauthorized', { status: 401 })
    await expect(del.action({ request: req() })).rejects.toBeInstanceOf(Response)
    expect(h.del).not.toHaveBeenCalled()
  })

  it('deletes the catalog row using the GID built from the numeric id', async () => {
    h.webhook = { shop: SHOP, topic: 'PRODUCTS_DELETE', payload: { id: 55 } }
    const res = await del.action({ request: req() })
    expect(res.status).toBe(200)
    expect(h.del).toHaveBeenCalledWith(h.prisma, SHOP, [GID])
  })

  it('returns 200 even when the delete throws', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.del.mockRejectedValueOnce(new Error('db'))
    expect((await del.action({ request: req() })).status).toBe(200)
    spy.mockRestore()
  })
})
