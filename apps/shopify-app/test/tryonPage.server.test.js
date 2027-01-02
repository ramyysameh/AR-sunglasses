import { beforeEach, describe, expect, it, vi } from 'vitest'

// Env comps (FREE_ACCESS_SHOPS / FREE_ACCESS_UNTIL) must not flip these tests.
vi.mock('../app/billing.server', async (orig) => ({ ...(await orig()), hasFreeAccess: () => false }))
vi.mock('../app/tryonPageVisits.server.js', () => ({ recordTryonPageVisit: vi.fn() }))

const { recordTryonPageVisit } = await import('../app/tryonPageVisits.server.js')
const { loadTryonPage, clearTryonPageCache } = await import('../app/tryonPage.server.js')

const NOW = new Date('2026-12-22T12:00:00Z')
const GID = 'gid://shopify/Product/111'

const PRODUCT = {
  id: GID,
  title: 'Classic Aviator',
  status: 'ACTIVE',
  onlineStoreUrl: 'https://shop.example.com/products/classic-aviator',
  featuredImage: { url: 'https://cdn.example.com/a.jpg', altText: 'Aviator' },
  variants: {
    nodes: [
      { id: 'gid://shopify/ProductVariant/501', title: 'Gold', availableForSale: true },
      { id: 'gid://shopify/ProductVariant/502', title: 'Silver', availableForSale: true },
      { id: 'gid://shopify/ProductVariant/503', title: 'Black', availableForSale: false },
    ],
  },
}

function makeDeps({ session = { id: 's1' }, sub = { status: 'ACTIVE', graceEndsAt: null }, subThrows = false, product = PRODUCT, mapping = { variantIds: [] } } = {}) {
  const db = {
    session: { findFirst: vi.fn(async () => session) },
    shopSubscription: {
      findUnique: vi.fn(async () => {
        if (subThrows) throw new Error('db down')
        return sub
      }),
    },
    productMapping: { findUnique: vi.fn(async () => mapping) },
  }
  const graphql = vi.fn(async () => ({
    json: async () => ({
      data: {
        shop: { name: 'Gripz', primaryDomain: { url: 'https://shop.example.com' } },
        productByIdentifier: product,
      },
    }),
  }))
  const adminFor = vi.fn(async () => ({ admin: { graphql } }))
  return { db, graphql, adminFor }
}

const call = (deps, over = {}) =>
  loadTryonPage({
    db: deps.db,
    adminFor: deps.adminFor,
    store: 'gripz-co',
    handle: 'classic-aviator',
    searchParams: new URLSearchParams(),
    referer: null,
    now: NOW,
    ...over,
  })

beforeEach(() => {
  clearTryonPageCache()
  recordTryonPageVisit.mockReset()
  recordTryonPageVisit.mockResolvedValue(undefined)
})

describe('loadTryonPage input safety', () => {
  it.each([
    ['Bad!', 'classic-aviator'],
    ['gripz-co', '{{x}}'],
    ['-x', 'a'],
    ['gripz-co', 'Upper'],
  ])('404s %j / %j with no db or admin call', async (store, handle) => {
    const deps = makeDeps()
    expect(await call(deps, { store, handle })).toEqual({ status: 404 })
    expect(deps.db.session.findFirst).not.toHaveBeenCalled()
    expect(deps.adminFor).not.toHaveBeenCalled()
    expect(recordTryonPageVisit).not.toHaveBeenCalled()
  })

  it('404s an uninstalled shop without an Admin API call', async () => {
    const deps = makeDeps({ session: null })
    expect(await call(deps)).toEqual({ status: 404 })
    expect(deps.db.session.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { shop: 'gripz-co.myshopify.com', isOnline: false } }),
    )
    expect(deps.adminFor).not.toHaveBeenCalled()
    expect(recordTryonPageVisit).not.toHaveBeenCalled()
  })
})

describe('loadTryonPage unavailable', () => {
  it('is unavailable with no plan', async () => {
    const deps = makeDeps({ sub: null })
    expect(await call(deps)).toEqual({
      status: 200,
      kind: 'unavailable',
      linkUrl: 'https://gripz-co.myshopify.com/products/classic-aviator',
    })
    expect(deps.adminFor).not.toHaveBeenCalled()
    expect(recordTryonPageVisit).not.toHaveBeenCalled()
  })

  it('is unavailable when the plan lookup throws', async () => {
    const deps = makeDeps({ subThrows: true })
    const r = await call(deps)
    expect(r.kind).toBe('unavailable')
    expect(r.linkUrl).toBe('https://gripz-co.myshopify.com/products/classic-aviator')
    expect(recordTryonPageVisit).not.toHaveBeenCalled()
  })

  it('is unavailable (not a 500) when the install lookup throws', async () => {
    const deps = makeDeps()
    deps.db.session.findFirst.mockRejectedValue(new Error('db down'))
    const r = await call(deps)
    expect(r).toEqual({ status: 200, kind: 'unavailable', linkUrl: 'https://gripz-co.myshopify.com/products/classic-aviator' })
    expect(recordTryonPageVisit).not.toHaveBeenCalled()
  })

  it.each([
    ['missing product', null],
    ['draft product', { ...PRODUCT, status: 'DRAFT' }],
    ['no online store url', { ...PRODUCT, onlineStoreUrl: null }],
  ])('is unavailable for %s', async (_n, product) => {
    const r = await call(makeDeps({ product }))
    expect(r.kind).toBe('unavailable')
    expect(r.linkUrl).toBe('https://gripz-co.myshopify.com/')
    expect(recordTryonPageVisit).not.toHaveBeenCalled()
  })

  it('is unavailable with no mapping, linking to the product page', async () => {
    const r = await call(makeDeps({ mapping: null }))
    expect(r.kind).toBe('unavailable')
    expect(r.linkUrl).toBe(PRODUCT.onlineStoreUrl)
    expect(recordTryonPageVisit).not.toHaveBeenCalled()
  })

  it('is unavailable when the Admin API call fails', async () => {
    const deps = makeDeps()
    deps.adminFor.mockRejectedValue(new Error('no token'))
    const r = await call(deps)
    expect(r.kind).toBe('unavailable')
    expect(r.linkUrl).toBe('https://gripz-co.myshopify.com/')
  })
})

describe('loadTryonPage happy path', () => {
  it('returns the try-on page data', async () => {
    const deps = makeDeps()
    const r = await call(deps, { searchParams: new URLSearchParams('size=99') })
    expect(r).toEqual({
      status: 200,
      kind: 'tryon',
      shop: 'gripz-co.myshopify.com',
      storeName: 'Gripz',
      title: 'Classic Aviator',
      imageUrl: 'https://cdn.example.com/a.jpg',
      imageAlt: 'Aviator',
      productGid: GID,
      onlineStoreUrl: PRODUCT.onlineStoreUrl,
      cartBase: 'https://shop.example.com',
      variants: [
        { id: 'gid://shopify/ProductVariant/501', numericId: '501', title: 'Gold' },
        { id: 'gid://shopify/ProductVariant/502', numericId: '502', title: 'Silver' },
      ],
      size: 2.5,
      pageUrl: 'https://ar-sunglasses-tryon.vercel.app/try/gripz-co/classic-aviator',
    })
    expect(deps.db.productMapping.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { shop_productId: { shop: 'gripz-co.myshopify.com', productId: GID } } }),
    )
  })

  it('size defaults to 1', async () => {
    expect((await call(makeDeps())).size).toBe(1)
  })

  it('filters variants by the mapping scope', async () => {
    const r = await call(makeDeps({ mapping: { variantIds: ['gid://shopify/ProductVariant/502', 'gid://shopify/ProductVariant/503'] } }))
    expect(r.variants.map((v) => v.numericId)).toEqual(['502'])
  })
})

describe('loadTryonPage visit counting', () => {
  it('counts once with the bucketed source', async () => {
    const deps = makeDeps()
    await call(deps, { searchParams: new URLSearchParams('utm_source=chatgpt.com') })
    expect(recordTryonPageVisit).toHaveBeenCalledTimes(1)
    expect(recordTryonPageVisit).toHaveBeenCalledWith(deps.db, { shop: 'gripz-co.myshopify.com', source: 'chatgpt', now: NOW })
  })

  it('gives a crawler the page without counting a visit', async () => {
    expect((await call(makeDeps(), { crawler: true })).kind).toBe('tryon')
    expect(recordTryonPageVisit).not.toHaveBeenCalled()
  })

  it('falls back to the referer', async () => {
    await call(makeDeps(), { referer: 'https://www.perplexity.ai/x' })
    expect(recordTryonPageVisit.mock.calls[0][1].source).toBe('perplexity')
  })

  it('still renders when the counter rejects', async () => {
    recordTryonPageVisit.mockRejectedValue(new Error('boom'))
    expect((await call(makeDeps())).kind).toBe('tryon')
  })
})

describe('loadTryonPage product cache', () => {
  it('makes one Admin query within 60 s and a second after', async () => {
    const deps = makeDeps()
    await call(deps)
    await call(deps, { now: new Date(NOW.getTime() + 59_000) })
    expect(deps.graphql).toHaveBeenCalledTimes(1)
    await call(deps, { now: new Date(NOW.getTime() + 61_000) })
    expect(deps.graphql).toHaveBeenCalledTimes(2)
  })

  it('keys by shop and handle', async () => {
    const deps = makeDeps()
    await call(deps)
    await call(deps, { handle: 'other' })
    await call(deps, { store: 'another' })
    expect(deps.graphql).toHaveBeenCalledTimes(3)
  })
})

describe('loadTryonPage per-shop lookup cap', () => {
  const at = (ms) => new Date(NOW.getTime() + ms)
  const handleN = (i) => `frame-${i}`

  it('blocks the 21st distinct-handle miss within 60 s without an Admin call', async () => {
    const deps = makeDeps()
    for (let i = 0; i < 20; i++) expect((await call(deps, { handle: handleN(i) })).kind).toBe('tryon')
    expect(deps.graphql).toHaveBeenCalledTimes(20)
    recordTryonPageVisit.mockClear()
    const r = await call(deps, { handle: handleN(20), now: at(30_000) })
    expect(r).toEqual({
      status: 200,
      kind: 'unavailable',
      linkUrl: 'https://gripz-co.myshopify.com/products/frame-20',
    })
    expect(deps.graphql).toHaveBeenCalledTimes(20)
    expect(recordTryonPageVisit).not.toHaveBeenCalled()
  })

  it('allows misses again after 61 s', async () => {
    const deps = makeDeps()
    for (let i = 0; i < 20; i++) await call(deps, { handle: handleN(i) })
    expect((await call(deps, { handle: handleN(21), now: at(61_000) })).kind).toBe('tryon')
    expect(deps.graphql).toHaveBeenCalledTimes(21)
  })

  it('does not count cache hits', async () => {
    const deps = makeDeps()
    for (let i = 0; i < 30; i++) await call(deps, { handle: 'same', now: at(i * 10) })
    expect(deps.graphql).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 18; i++) await call(deps, { handle: handleN(i) })
    expect((await call(deps, { handle: handleN(99) })).kind).toBe('tryon')
  })

  it('is per shop and reset by clearTryonPageCache', async () => {
    const deps = makeDeps()
    for (let i = 0; i < 20; i++) await call(deps, { handle: handleN(i) })
    expect((await call(deps, { store: 'other', handle: 'x' })).kind).toBe('tryon')
    expect((await call(deps, { handle: handleN(50) })).kind).toBe('unavailable')
    clearTryonPageCache()
    expect((await call(deps, { handle: handleN(50) })).kind).toBe('tryon')
  })

  it('queries at most 50 variants', async () => {
    const deps = makeDeps()
    await call(deps)
    expect(deps.graphql.mock.calls[0][0]).toContain('variants(first: 50)')
  })
})

describe('loadTryonPage url safety', () => {
  it('falls back to the shop domain for a non-https cartBase', async () => {
    const deps = makeDeps()
    deps.graphql.mockResolvedValue({
      json: async () => ({ data: { shop: { name: 'G', primaryDomain: { url: 'javascript:alert(1)' } }, productByIdentifier: PRODUCT } }),
    })
    expect((await call(deps)).cartBase).toBe('https://gripz-co.myshopify.com')
  })

  it('is unavailable for a non-https onlineStoreUrl', async () => {
    const r = await call(makeDeps({ product: { ...PRODUCT, onlineStoreUrl: 'javascript:alert(1)' } }))
    expect(r.kind).toBe('unavailable')
    expect(r.linkUrl).toBe('https://gripz-co.myshopify.com/')
  })
})
