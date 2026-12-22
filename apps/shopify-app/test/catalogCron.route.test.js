import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const h = vi.hoisted(() => ({
  shops: [],
  catalogOnly: [],
  mapped: {},
  cursor: null,
  cursorDeleted: false,
  unauth: vi.fn(),
  sync: vi.fn(),
  optedOut: [],
  prisma: null,
}))

h.prisma = {
  productMapping: {
    findMany: vi.fn(async ({ where, distinct }) => {
      if (distinct) return h.shops.map((shop) => ({ shop }))
      return (h.mapped[where.shop] ?? []).map((productId) => ({ productId }))
    }),
  },
  session: {
    findMany: vi.fn(async () => [...h.shops, ...h.catalogOnly].map((shop) => ({ shop }))),
  },
  tryonCatalogItem: {
    findMany: vi.fn(async () => [...h.shops, ...h.catalogOnly].map((shop) => ({ shop }))),
    deleteMany: vi.fn(async () => ({ count: 2 })),
  },
  shopSetting: {
    findMany: vi.fn(async () => h.optedOut.map((shop) => ({ shop }))),
  },
  cronCursor: {
    findUnique: vi.fn(async () => (h.cursor ? { name: 'catalog-sync', value: h.cursor } : null)),
    upsert: vi.fn(async ({ create }) => {
      h.cursor = create.value
    }),
    deleteMany: vi.fn(async () => {
      h.cursor = null
      h.cursorDeleted = true
    }),
  },
}

vi.mock('../app/shopify.server.js', () => ({ unauthenticated: { admin: (...a) => h.unauth(...a) } }))
vi.mock('../app/db.server.js', () => ({ default: h.prisma }))
vi.mock('../app/tryonCatalog.server.js', () => ({ syncCatalogItems: (...a) => h.sync(...a) }))

const route = await import('../app/routes/api.cron.catalog-sync.jsx')
const { runCatalogSync } = await import('../app/catalogCron.server.js')

const req = (auth) =>
  new Request('https://app.test/api/cron/catalog-sync', { headers: auth ? { authorization: auth } : {} })

beforeEach(() => {
  vi.clearAllMocks()
  h.catalogOnly = []
  h.optedOut = []
  h.shops = ['a.myshopify.com', 'b.myshopify.com', 'c.myshopify.com']
  h.mapped = { 'a.myshopify.com': ['gid://shopify/Product/1'], 'b.myshopify.com': ['gid://shopify/Product/2', 'gid://shopify/Product/3'], 'c.myshopify.com': ['gid://shopify/Product/4'] }
  h.cursor = null
  h.cursorDeleted = false
  h.unauth.mockImplementation(async (shop) => ({ admin: { shop } }))
  h.sync.mockResolvedValue({ upserted: 1, deleted: 0 })
  process.env.CRON_SECRET = 'sekret'
})
afterEach(() => {
  delete process.env.CRON_SECRET
})

describe('catalog-sync cron route auth', () => {
  it('declares maxDuration 60', () => {
    expect(route.config).toEqual({ maxDuration: 60 })
  })

  it('returns 500 when CRON_SECRET is not configured', async () => {
    delete process.env.CRON_SECRET
    const res = await route.loader({ request: req('Bearer anything') })
    expect(res.status).toBe(500)
    expect(h.sync).not.toHaveBeenCalled()
  })

  it('returns 401 with no or a wrong secret', async () => {
    expect((await route.loader({ request: req() })).status).toBe(401)
    expect((await route.loader({ request: req('Bearer nope') })).status).toBe(401)
    expect((await route.loader({ request: req('sekret') })).status).toBe(401)
    expect(h.sync).not.toHaveBeenCalled()
  })

  it('runs and returns the JSON summary with the right secret', async () => {
    const res = await route.loader({ request: req('Bearer sekret') })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ shopsDone: 3, shopsLeft: 0, errors: 0 })
  })
})

describe('runCatalogSync', () => {
  const run = (clock) => runCatalogSync({ prisma: h.prisma, getAdmin: (s) => h.unauth(s), now: clock })

  it('skips opted-out shops: no Admin call, no sync, and their rows are deleted', async () => {
    h.optedOut = ['b.myshopify.com']
    await run(() => 0)
    expect(h.sync.mock.calls.map((c) => c[2])).toEqual(['a.myshopify.com', 'c.myshopify.com'])
    expect(h.unauth).not.toHaveBeenCalledWith('b.myshopify.com')
    expect(h.prisma.tryonCatalogItem.deleteMany).toHaveBeenCalledWith({ where: { shop: 'b.myshopify.com' } })
  })

  it('syncs every mapped product per shop, in alphabetical order, then prunes unmapped rows', async () => {
    const out = await run(() => 0)
    expect(h.sync.mock.calls.map((c) => c[2])).toEqual(['a.myshopify.com', 'b.myshopify.com', 'c.myshopify.com'])
    expect(h.sync).toHaveBeenCalledWith({ shop: 'b.myshopify.com' }, h.prisma, 'b.myshopify.com', ['gid://shopify/Product/2', 'gid://shopify/Product/3'])
    expect(h.prisma.tryonCatalogItem.deleteMany).toHaveBeenCalledWith({
      where: { shop: 'b.myshopify.com', productId: { notIn: ['gid://shopify/Product/2', 'gid://shopify/Product/3'] } },
    })
    expect(out).toEqual({ shopsDone: 3, shopsLeft: 0, upserted: 3, deleted: 6, errors: 0 })
    expect(h.cursorDeleted).toBe(true)
  })

  it('saves the cursor after shop 2 when the 50 s budget is spent, then resumes at shop 3 and clears it', async () => {
    let t = 0
    h.sync.mockImplementation(async (_a, _p, shop) => {
      if (shop === 'b.myshopify.com') t = 51_000
      return { upserted: 1, deleted: 0 }
    })
    const first = await run(() => t)
    expect(first.shopsDone).toBe(2)
    expect(first.shopsLeft).toBe(1)
    expect(h.cursor).toBe('b.myshopify.com')

    h.sync.mockClear()
    t = 0
    const second = await run(() => t)
    expect(h.sync.mock.calls.map((c) => c[2])).toEqual(['c.myshopify.com'])
    expect(second.shopsDone).toBe(1)
    expect(second.shopsLeft).toBe(0)
    expect(h.cursor).toBeNull()
    expect(h.cursorDeleted).toBe(true)
  })

  it('logs and skips a shop whose sync throws, without pruning it, and carries on', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.sync.mockImplementation(async (_a, _p, shop) => {
      if (shop === 'b.myshopify.com') throw new Error('admin down')
      return { upserted: 1, deleted: 0 }
    })
    const out = await run(() => 0)
    expect(out.errors).toBe(1)
    expect(out.shopsDone).toBe(3)
    expect(spy).toHaveBeenCalled()
    const pruned = h.prisma.tryonCatalogItem.deleteMany.mock.calls.map((c) => c[0].where.shop)
    expect(pruned).toEqual(['a.myshopify.com', 'c.myshopify.com'])
    spy.mockRestore()
  })

  it('treats an Admin client failure (dead token) as a skipped shop', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.unauth.mockImplementation(async (shop) => {
      if (shop === 'a.myshopify.com') throw new Error('no token')
      return { admin: { shop } }
    })
    const out = await run(() => 0)
    expect(out.errors).toBe(1)
    expect(h.sync.mock.calls.map((c) => c[2])).toEqual(['b.myshopify.com', 'c.myshopify.com'])
    spy.mockRestore()
  })

  it('clears the rows of a shop that has catalog rows but no mappings, with no Admin call', async () => {
    h.catalogOnly = ['z.myshopify.com']
    const out = await run(() => 0)
    expect(h.prisma.tryonCatalogItem.deleteMany).toHaveBeenCalledWith({ where: { shop: 'z.myshopify.com' } })
    expect(h.unauth).not.toHaveBeenCalledWith('z.myshopify.com')
    expect(out.shopsDone).toBe(4)
  })

  it('leaves the rows of a shop with no offline session alone', async () => {
    h.catalogOnly = ['gone.myshopify.com']
    h.prisma.session.findMany.mockImplementationOnce(async () => h.shops.map((shop) => ({ shop })))
    await run(() => 0)
    const pruned = h.prisma.tryonCatalogItem.deleteMany.mock.calls.map((c) => c[0].where.shop)
    expect(pruned).not.toContain('gone.myshopify.com')
  })

  it('keeps the row of a product that was mapped while the sync ran', async () => {
    h.shops = ['a.myshopify.com']
    h.sync.mockImplementation(async () => {
      h.mapped['a.myshopify.com'] = ['gid://shopify/Product/1', 'gid://shopify/Product/NEW']
      return { upserted: 1, deleted: 0 }
    })
    await run(() => 0)
    expect(h.prisma.tryonCatalogItem.deleteMany).toHaveBeenCalledWith({
      where: { shop: 'a.myshopify.com', productId: { notIn: ['gid://shopify/Product/1', 'gid://shopify/Product/NEW'] } },
    })
  })
})
