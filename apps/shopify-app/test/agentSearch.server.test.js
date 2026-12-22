import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../app/billing.server.js', () => ({
  hasFreeAccess: vi.fn(() => false),
  isServable: vi.fn(() => true),
  getShopSubscription: vi.fn(async () => ({ status: 'ACTIVE' })),
}))

import { hasFreeAccess, isServable, getShopSubscription } from '../app/billing.server.js'
import { shopperLinkUrl } from '../app/shopperLink.js'
import { handleA2aRequest, cleanTextQuery, AGENT_CARD } from '../app/a2aProtocol.server.js'
import { findTryonFrames, getTryonLink, AgentInputError, clearAgentSearchCache } from '../app/agentSearch.server.js'

const NOW = new Date('2026-12-23T12:00:00Z')
const DAY = 86400000
const ago = (days) => new Date(NOW.getTime() - days * DAY)
const decimal = (n) => ({ toNumber: () => n, toString: () => String(n), valueOf: () => n }) // Prisma Decimal stand-in

// Minimal evaluator for the where shapes agentSearch uses.
function matches(row, where = {}) {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'AND') return v.every((w) => matches(row, w))
    if (k === 'OR') return v.some((w) => matches(row, w))
    const val = row[k]
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('in' in v) return v.in.includes(val)
      if ('gte' in v) return val >= v.gte
      if ('lte' in v) return Number(val) <= v.lte
      if ('not' in v) return val !== v.not
      if ('startsWith' in v) return String(val).startsWith(v.startsWith)
      if ('contains' in v) return String(val).toLowerCase().includes(v.contains.toLowerCase())
      if ('hasSome' in v) return (val || []).some((t) => v.hasSome.includes(t))
      if ('status' in v) return val?.status === v.status
      return true
    }
    return val === v
  })
}

function fake({ catalog = [], sessions = [], settings = [], mappings = [] } = {}) {
  return {
    session: {
      findMany: vi.fn(async ({ where }) => sessions.filter((s) => matches(s, where)).map((s) => ({ shop: s.shop }))),
      findFirst: vi.fn(async ({ where }) => sessions.find((s) => matches(s, where)) ?? null),
    },
    shopSetting: {
      findMany: vi.fn(async ({ where }) => settings.filter((s) => matches(s, where))),
      findFirst: vi.fn(async ({ where }) => settings.find((s) => matches(s, where)) ?? null),
    },
    tryonCatalogItem: {
      findMany: vi.fn(async ({ where, take }) => catalog.filter((r) => matches(r, where)).slice(0, take ?? 1e9)),
      findFirst: vi.fn(async ({ where }) => catalog.find((r) => matches(r, where)) ?? null),
    },
    shopSubscription: {
      findMany: vi.fn(async ({ where }) => {
        const out = []
        for (const shop of where.shop.in) {
          const sub = await getShopSubscription(null, shop)
          if (sub) out.push({ shop, ...sub })
        }
        return out
      }),
    },
    productMapping: {
      findMany: vi.fn(async ({ where }) => mappings.filter((m) => matches(m, where))),
      findFirst: vi.fn(async ({ where }) => mappings.find((m) => matches(m, where)) ?? null),
    },
  }
}

let n = 0
function item(shop, over = {}) {
  n += 1
  return {
    shop,
    productId: `gid://shopify/Product/${n}`,
    handle: `frame-${n}`,
    title: `Frame ${n}`,
    vendor: 'Acme',
    productType: 'Sunglasses',
    tags: [],
    imageUrl: `https://cdn.example/${n}.jpg`,
    minPrice: decimal(40),
    maxPrice: decimal(60),
    currency: 'USD',
    available: true,
    onlineStoreUrl: `https://${shop.replace('.myshopify.com', '')}.example/products/frame-${n}`,
    storeName: shop.split('.')[0],
    syncedAt: ago(1),
    ...over,
  }
}
const mapOf = (r, status = 'ready') => ({ shop: r.shop, productId: r.productId, productHandle: r.handle, modelAsset: { status } })

const A = 'a-shop.myshopify.com'
const B = 'b-shop.myshopify.com'
const sess = (shop) => ({ shop, isOnline: false })

beforeEach(() => {
  clearAgentSearchCache()
  vi.clearAllMocks()
  delete process.env.AGENT_SEARCH_EXCLUDE_SHOPS
  hasFreeAccess.mockImplementation(() => false)
  isServable.mockImplementation(() => true)
  getShopSubscription.mockImplementation(async () => ({ status: 'ACTIVE' }))
})

describe('findTryonFrames: matching and ranking', () => {
  it('returns only rows where every non-ignored word matches', async () => {
    const r1 = item(A, { title: 'Round Gold', tags: [] })
    const r2 = item(A, { title: 'Square Black', tags: ['Round'] })
    const r3 = item(A, { title: 'Aviator', tags: [] })
    const db = fake({ catalog: [r1, r2, r3], sessions: [sess(A)], mappings: [r1, r2, r3].map((r) => mapOf(r)) })
    const out = await findTryonFrames(db, { query: 'ROUND sunglasses' }, NOW)
    expect(out.frames.map((f) => f.title).sort()).toEqual(['Round Gold', 'Square Black'])
    expect(out.excludedOtherCurrency).toBe(0)
  })

  it('ranks a title match above a tag-only match', async () => {
    const tagOnly = item(A, { title: 'Square Black', tags: ['round'], syncedAt: ago(0.1) })
    const titled = item(A, { title: 'Round Gold', syncedAt: ago(3) })
    const db = fake({ catalog: [tagOnly, titled], sessions: [sess(A)], mappings: [tagOnly, titled].map((r) => mapOf(r)) })
    const out = await findTryonFrames(db, { query: 'round' }, NOW)
    expect(out.frames.map((f) => f.title)).toEqual(['Round Gold', 'Square Black'])
  })

  it('ranks by words in the title, then distinct fields (vendor-only never beats a title hit)', async () => {
    const vendorOnly = item(A, { title: 'Plain', vendor: 'aviator gold round', storeName: 'x', syncedAt: ago(0.1) })
    const mixed = item(A, { title: 'Round', vendor: 'v', storeName: 'gold aviator shop', syncedAt: ago(4) })
    const db = fake({ catalog: [vendorOnly, mixed], sessions: [sess(A)], mappings: [vendorOnly, mixed].map((r) => mapOf(r)) })
    const out = await findTryonFrames(db, { query: 'round gold aviator' }, NOW)
    expect(out.frames.map((f) => f.title)).toEqual(['Round', 'Plain'])
  })

  it('matches tags case-insensitively as substrings', async () => {
    const r = item(A, { title: 'Plain', tags: ['RoUnd-Lens'] })
    const db = fake({ catalog: [r], sessions: [sess(A)], mappings: [mapOf(r)] })
    expect((await findTryonFrames(db, { query: 'round' }, NOW)).frames).toHaveLength(1)
  })

  it('185 rows in another currency do not crowd out USD matches, and are all counted', async () => {
    const egp = Array.from({ length: 185 }, () => item(A, { title: 'Round E', currency: 'EGP', minPrice: decimal(5) }))
    const usd = item(A, { title: 'Round U', syncedAt: ago(6) })
    const rows = [...egp, usd]
    const db = fake({ catalog: rows, sessions: [sess(A)], mappings: rows.map((r) => mapOf(r)) })
    const out = await findTryonFrames(db, { query: 'round', maxPrice: 80, currency: 'USD' }, NOW)
    expect(out.frames.map((f) => f.title)).toEqual(['Round U'])
    expect(out.excludedOtherCurrency).toBe(185)
  })

  it('counts only other-currency rows that match the query words', async () => {
    const egp = Array.from({ length: 185 }, (_, i) =>
      item(A, { title: i < 3 ? 'Round E' : `Square ${i}`, currency: 'EGP', minPrice: decimal(5) }),
    )
    const usd = item(A, { title: 'Round U' })
    const rows = [...egp, usd]
    const db = fake({ catalog: rows, sessions: [sess(A)], mappings: rows.map((r) => mapOf(r)) })
    const out = await findTryonFrames(db, { query: 'round', maxPrice: 80, currency: 'USD' }, NOW)
    expect(out.excludedOtherCurrency).toBe(3)
    const all = await findTryonFrames(db, { query: 'sunglasses', maxPrice: 80, currency: 'USD' }, NOW)
    expect(all.excludedOtherCurrency).toBe(185)
  })

  it('returns empty without a catalog query when nothing is mapped', async () => {
    const r = item(A)
    const db = fake({ catalog: [r], sessions: [sess(A)], mappings: [] })
    expect((await findTryonFrames(db, { query: 'frame' }, NOW)).frames).toEqual([])
    expect(db.tryonCatalogItem.findMany).not.toHaveBeenCalled()
  })

  it('a plan check that throws for one shop only drops that shop', async () => {
    const a = item(A, { title: 'Live Round' })
    const b = item(B, { title: 'Boom Round' })
    isServable.mockImplementation((sub) => {
      if (sub?.shop === B) throw new Error('boom')
      return true
    })
    getShopSubscription.mockImplementation(async (_p, shop) => ({ shop }))
    const db = fake({ catalog: [a, b], sessions: [sess(A), sess(B)], mappings: [mapOf(a), mapOf(b)] })
    const out = await findTryonFrames(db, { query: 'round' }, NOW)
    expect(out.frames.map((f) => f.title)).toEqual(['Live Round'])
  })

  it('caps at limit (default 10)', async () => {
    const rows = Array.from({ length: 14 }, () => item(A))
    const db = fake({ catalog: rows, sessions: [sess(A)], mappings: rows.map((r) => mapOf(r)) })
    expect((await findTryonFrames(db, { query: 'frame' }, NOW)).frames).toHaveLength(10)
    expect((await findTryonFrames(db, { query: 'frame', limit: 3 }, NOW)).frames).toHaveLength(3)
  })

  it('a query of only ignored words returns the most recently synced frames', async () => {
    const old = item(A, { title: 'Old', syncedAt: ago(5) })
    const fresh = item(A, { title: 'Fresh', syncedAt: ago(0.5) })
    const db = fake({ catalog: [old, fresh], sessions: [sess(A)], mappings: [old, fresh].map((r) => mapOf(r)) })
    const out = await findTryonFrames(db, { query: 'sunglasses try on' }, NOW)
    expect(out.frames.map((f) => f.title)).toEqual(['Fresh', 'Old'])
  })

  it('builds a Frame with numeric prices, store domain and the agent try-on link', async () => {
    const r = item(A, { title: 'Round', handle: 'round-one' })
    const db = fake({ catalog: [r], sessions: [sess(A)], mappings: [mapOf(r)] })
    const [f] = (await findTryonFrames(db, { query: 'round' }, NOW)).frames
    expect(f).toEqual({
      title: 'Round',
      storeName: r.storeName,
      storeDomain: 'a-shop.example',
      price: { min: 40, max: 60, currency: 'USD' },
      imageUrl: r.imageUrl,
      productUrl: r.onlineStoreUrl,
      tryOnUrl: shopperLinkUrl(A, 'round-one', { source: 'ar-tryon-agent' }),
    })
    expect(typeof f.price.min).toBe('number')
  })
})

describe('findTryonFrames: exclusions', () => {
  async function search(setup) {
    const live = item(A, { title: 'Live Round' })
    const bad = item(B, { title: 'Hidden Round' })
    const s = setup({ live, bad })
    const db = fake({
      catalog: [live, ...(s.catalog ?? [bad])],
      sessions: s.sessions ?? [sess(A), sess(B)],
      settings: s.settings ?? [],
      mappings: s.mappings ?? [mapOf(live), mapOf(bad)],
    })
    if (s.env) process.env.AGENT_SEARCH_EXCLUDE_SHOPS = s.env
    if (s.plan) s.plan()
    const out = await findTryonFrames(db, { query: 'round' }, NOW)
    return out.frames.map((f) => f.title)
  }

  it('keeps the live store (control)', async () => {
    expect(await search(() => ({}))).toEqual(expect.arrayContaining(['Live Round', 'Hidden Round']))
  })
  it('excludes a store that opted out', async () => {
    expect(await search(() => ({ settings: [{ shop: B, listedInAgentSearch: false }] }))).toEqual(['Live Round'])
  })
  it('treats a missing ShopSetting row as listed', async () => {
    expect(await search(() => ({ settings: [] }))).toContain('Hidden Round')
  })
  it('excludes an unpaid store', async () => {
    const plan = () =>
      isServable.mockImplementation((sub) => sub?.shop !== B)
    getShopSubscription.mockImplementation(async (_p, shop) => ({ shop }))
    expect(await search(() => ({ plan }))).toEqual(['Live Round'])
  })
  it('lets a comped store through without a subscription', async () => {
    getShopSubscription.mockImplementation(async () => null)
    isServable.mockImplementation((sub) => Boolean(sub))
    hasFreeAccess.mockImplementation((shop) => shop === A)
    expect(await search(() => ({}))).toEqual(['Live Round'])
  })
  it('excludes a store with no offline session (online sessions do not count)', async () => {
    expect(await search(() => ({ sessions: [sess(A), { shop: B, isOnline: true }] }))).toEqual(['Live Round'])
  })
  it('excludes rows synced 8 days ago', async () => {
    expect(await search(({ bad }) => ({ catalog: [{ ...bad, syncedAt: ago(8) }] }))).toEqual(['Live Round'])
  })
  it('excludes shops in AGENT_SEARCH_EXCLUDE_SHOPS', async () => {
    expect(await search(() => ({ env: `x.myshopify.com, ${B.toUpperCase()}` }))).toEqual(['Live Round'])
  })
  it('always excludes the dev store by default', async () => {
    const dev = 'ar-tryon-dev-xbqbnjhd.myshopify.com'
    const d = item(dev, { title: 'Dev Round' })
    const db = fake({ catalog: [d], sessions: [sess(dev)], mappings: [mapOf(d)] })
    expect((await findTryonFrames(db, { query: 'round' }, NOW)).frames).toEqual([])
  })
  it('excludes a model that is not ready', async () => {
    expect(await search(({ live, bad }) => ({ mappings: [mapOf(live), mapOf(bad, 'processing')] }))).toEqual(['Live Round'])
  })
  it('excludes a product with no mapping', async () => {
    expect(await search(({ live }) => ({ mappings: [mapOf(live)] }))).toEqual(['Live Round'])
  })
  it('excludes unavailable products', async () => {
    expect(await search(({ bad }) => ({ catalog: [{ ...bad, available: false }] }))).toEqual(['Live Round'])
  })
})

describe('findTryonFrames: price and input', () => {
  it('maxPrice keeps same-currency rows with minPrice <= max and counts other currencies', async () => {
    const cheap = item(A, { title: 'Cheap Round', minPrice: decimal(60) })
    const dear = item(A, { title: 'Dear Round', minPrice: decimal(120) })
    const egp = item(A, { title: 'Egp Round', currency: 'EGP', minPrice: decimal(10) })
    const rows = [cheap, dear, egp]
    const db = fake({ catalog: rows, sessions: [sess(A)], mappings: rows.map((r) => mapOf(r)) })
    const out = await findTryonFrames(db, { query: 'round', maxPrice: 80, currency: 'usd' }, NOW)
    expect(out.frames.map((f) => f.title)).toEqual(['Cheap Round'])
    expect(out.excludedOtherCurrency).toBe(1)
  })

  it('maxPrice without currency is an input error', async () => {
    await expect(findTryonFrames(fake(), { query: 'round', maxPrice: 80 }, NOW)).rejects.toBeInstanceOf(AgentInputError)
  })

  it.each([
    ['empty', ''],
    ['whitespace', '   '],
    ['101 chars', 'a'.repeat(101)],
    ['not a string', 42],
  ])('rejects a %s query', async (_n, query) => {
    await expect(findTryonFrames(fake(), { query }, NOW)).rejects.toBeInstanceOf(AgentInputError)
  })

  it.each([0, 11, 1.5, '3'])('rejects limit %j', async (limit) => {
    await expect(findTryonFrames(fake(), { query: 'x', limit }, NOW)).rejects.toBeInstanceOf(AgentInputError)
  })

  it('treats % _ and \\ literally', async () => {
    const lit = item(A, { title: '50%_off\\ Round' })
    const other = item(A, { title: '50 x off Round' })
    const db = fake({ catalog: [lit, other], sessions: [sess(A)], mappings: [lit, other].map((r) => mapOf(r)) })
    const out = await findTryonFrames(db, { query: '50%_off\\' }, NOW)
    expect(out.frames.map((f) => f.title)).toEqual(['50%_off\\ Round'])
  })

  it('never calls anything but the database (no admin client in the signature)', async () => {
    expect(findTryonFrames.length).toBeLessThanOrEqual(3)
  })
})

describe('getTryonLink', () => {
  const G = 'xmcjg8-uh.myshopify.com'
  function gripz(over = {}) {
    const r = item(G, {
      handle: 'sappada-brown',
      title: 'Sappada Brown',
      onlineStoreUrl: 'https://gripz.co/products/sappada-brown',
      storeName: 'Gripz',
      ...over,
    })
    return r
  }
  const expectedUrl = shopperLinkUrl(G, 'sappada-brown', { source: 'ar-tryon-agent' })

  it('resolves a custom-domain productUrl through the catalog host', async () => {
    const r = gripz()
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r)] })
    const out = await getTryonLink(db, { productUrl: 'https://gripz.co/products/sappada-brown' }, NOW)
    expect(out).toEqual({
      hasTryon: true,
      tryOnUrl: expectedUrl,
      title: 'Sappada Brown',
      storeName: 'Gripz',
      productUrl: 'https://gripz.co/products/sappada-brown',
    })
  })

  it('ignores locale prefixes and query strings in productUrl', async () => {
    const r = gripz()
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r)] })
    const out = await getTryonLink(db, { productUrl: 'https://gripz.co/fr/products/sappada-brown?variant=1' }, NOW)
    expect(out.hasTryon).toBe(true)
  })

  it('resolves store + handle directly', async () => {
    const r = gripz()
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r)] })
    const out = await getTryonLink(db, { store: 'xmcjg8-uh', handle: 'sappada-brown' }, NOW)
    expect(out.hasTryon).toBe(true)
    expect(out.tryOnUrl).toBe(expectedUrl)
  })

  it('answers for an out-of-stock product, but an opted-out store is no_tryon', async () => {
    const r = gripz({ available: false })
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r)] })
    expect((await getTryonLink(db, { store: 'xmcjg8-uh', handle: 'sappada-brown' }, NOW)).hasTryon).toBe(true)
    const out = fake({ catalog: [r], sessions: [sess(G)], settings: [{ shop: G, listedInAgentSearch: false }], mappings: [mapOf(r)] })
    expect(await getTryonLink(out, { store: 'xmcjg8-uh', handle: 'sappada-brown' }, NOW)).toEqual({ hasTryon: false, reason: 'no_tryon' })
    const listed = fake({ catalog: [r], sessions: [sess(G)], settings: [{ shop: G, listedInAgentSearch: true }], mappings: [mapOf(r)] })
    expect((await getTryonLink(listed, { store: 'xmcjg8-uh', handle: 'sappada-brown' }, NOW)).hasTryon).toBe(true)
  })

  it('a failing opt-out read means no_tryon, not a throw', async () => {
    const r = gripz()
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r)] })
    db.shopSetting.findFirst.mockRejectedValue(new Error('db down'))
    expect(await getTryonLink(db, { store: 'xmcjg8-uh', handle: 'sappada-brown' }, NOW)).toEqual({ hasTryon: false, reason: 'no_tryon' })
  })

  it('accepts the store as a custom domain or URL', async () => {
    const r = gripz()
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r)] })
    expect((await getTryonLink(db, { store: 'gripz.co', handle: 'sappada-brown' }, NOW)).hasTryon).toBe(true)
    expect((await getTryonLink(db, { store: 'https://www.gripz.co/products/sappada-brown?x=1' }, NOW)).hasTryon).toBe(true)
    expect((await getTryonLink(db, { store: 'https://gripz.co/anything', handle: 'sappada-brown' }, NOW)).hasTryon).toBe(true)
    expect(await getTryonLink(db, { store: 'ripz.co', handle: 'sappada-brown' }, NOW)).toEqual({ hasTryon: false, reason: 'unknown_store' })
    await expect(getTryonLink(db, { store: 'gripz.co' }, NOW)).rejects.toThrow(/handle is required/)
    await expect(getTryonLink(db, { store: 'not a store', handle: 'x' }, NOW)).rejects.toThrow(AgentInputError)
  })

  it('matches custom domains exactly (ana.com is not banana.com) and ignores www', async () => {
    const r = gripz()
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r)] })
    expect((await getTryonLink(db, { productUrl: 'https://www.gripz.co/products/sappada-brown' }, NOW)).hasTryon).toBe(true)
    const ban = gripz({ onlineStoreUrl: 'https://banana.com/products/sappada-brown' })
    const db2 = fake({ catalog: [ban], sessions: [sess(G)], mappings: [mapOf(ban)] })
    expect(await getTryonLink(db2, { productUrl: 'https://ana.com/products/sappada-brown' }, NOW)).toEqual({
      hasTryon: false,
      reason: 'unknown_store',
    })
  })

  it('unpaid -> store_not_active', async () => {
    isServable.mockImplementation(() => false)
    const r = gripz()
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r)] })
    expect(await getTryonLink(db, { store: 'xmcjg8-uh', handle: 'sappada-brown' }, NOW)).toEqual({
      hasTryon: false,
      reason: 'store_not_active',
    })
  })

  it('no offline session -> store_not_active', async () => {
    const r = gripz()
    const db = fake({ catalog: [r], sessions: [], mappings: [mapOf(r)] })
    expect((await getTryonLink(db, { store: 'xmcjg8-uh', handle: 'sappada-brown' }, NOW)).reason).toBe('store_not_active')
  })

  it('unknown custom domain -> unknown_store', async () => {
    const db = fake({ catalog: [gripz()], sessions: [sess(G)] })
    expect(await getTryonLink(db, { productUrl: 'https://nowhere.example/products/x' }, NOW)).toEqual({
      hasTryon: false,
      reason: 'unknown_store',
    })
  })

  it('mapped but no catalog row -> no_tryon', async () => {
    const m = { shop: G, productId: 'gid://shopify/Product/999', productHandle: 'sappada-brown', modelAsset: { status: 'ready' } }
    const db = fake({ catalog: [], sessions: [sess(G)], mappings: [m] })
    expect((await getTryonLink(db, { store: 'xmcjg8-uh', handle: 'sappada-brown' }, NOW)).reason).toBe('no_tryon')
  })

  it('catalog row without a ready model -> no_tryon', async () => {
    const r = gripz()
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r, 'processing')] })
    expect((await getTryonLink(db, { store: 'xmcjg8-uh', handle: 'sappada-brown' }, NOW)).reason).toBe('no_tryon')
  })

  it('stale catalog row -> no_tryon', async () => {
    const r = gripz({ syncedAt: ago(9) })
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r)] })
    expect((await getTryonLink(db, { store: 'xmcjg8-uh', handle: 'sappada-brown' }, NOW)).reason).toBe('no_tryon')
  })

  it('unknown handle on a known store -> not_found', async () => {
    const r = gripz()
    const db = fake({ catalog: [r], sessions: [sess(G)], mappings: [mapOf(r)] })
    expect((await getTryonLink(db, { store: 'xmcjg8-uh', handle: 'nope' }, NOW)).reason).toBe('not_found')
  })

  it.each([
    [{}],
    [{ store: 'Bad Store!', handle: 'x' }],
    [{ store: 'xmcjg8-uh' }],
    [{ productUrl: 'not a url' }],
    [{ productUrl: 'ftp://gripz.co/products/x' }],
    [{ productUrl: 'https://gripz.co/collections/all' }],
  ])('rejects bad input %j', async (input) => {
    await expect(getTryonLink(fake(), input, NOW)).rejects.toBeInstanceOf(AgentInputError)
  })
})

describe('public search cache', () => {
  it('reuses eligible shops and ready pairs within a minute, then refreshes; clear resets', async () => {
    const r = item(A, { title: 'Round' })
    const db = fake({ catalog: [r], sessions: [sess(A)], mappings: [mapOf(r)] })
    await findTryonFrames(db, { query: 'round' }, NOW)
    await findTryonFrames(db, { query: 'round' }, new Date(NOW.getTime() + 30000))
    expect(db.session.findMany).toHaveBeenCalledTimes(1)
    expect(db.productMapping.findMany).toHaveBeenCalledTimes(1)
    expect(db.tryonCatalogItem.findMany).toHaveBeenCalledTimes(2) // catalog rows are never cached
    await findTryonFrames(db, { query: 'round' }, new Date(NOW.getTime() + 61000))
    expect(db.session.findMany).toHaveBeenCalledTimes(2)
    clearAgentSearchCache()
    await findTryonFrames(db, { query: 'round' }, new Date(NOW.getTime() + 61000))
    expect(db.session.findMany).toHaveBeenCalledTimes(3)
    expect(db.productMapping.findMany).toHaveBeenCalledTimes(3)
  })
})

describe('A2A text queries end to end', () => {
  const send = (parts, db) =>
    handleA2aRequest({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: { role: 'ROLE_USER', messageId: 'm', parts } } }, { prisma: db, now: NOW })

  it('a sentence with filler and price words finds a Round Tortoise frame', async () => {
    const r = item(A, { title: 'Round Tortoise', tags: ['sunglasses'] })
    const other = item(A, { title: 'Square Black' })
    const db = fake({ catalog: [r, other], sessions: [sess(A)], mappings: [r, other].map((x) => mapOf(x)) })
    const { json } = await send([{ text: 'round tortoise sunglasses under 100 USD' }], db)
    expect(json.result.message.parts[1].data.frames.map((f) => f.title)).toEqual(['Round Tortoise'])
    expect(json.result.message.parts[0].text).toMatch(/^Found 1 frame/)
  })

  it("the card's examples both find frames", async () => {
    const [textEx, dataEx] = AGENT_CARD.skills.find((s) => s.id === 'find_tryon_frames').examples
    const black = item(A, { title: 'Sappada Black', currency: 'EUR', minPrice: decimal(99), maxPrice: decimal(99) })
    const brown = item(A, { title: 'Sappada Brown', currency: 'EUR', minPrice: decimal(99), maxPrice: decimal(99) })
    const db = fake({ catalog: [black, brown], sessions: [sess(A)], mappings: [black, brown].map((x) => mapOf(x)) })
    const t = await send([{ text: textEx }], db)
    expect(t.json.result.message.parts[1].data.frames.map((f) => f.title)).toEqual(['Sappada Black'])
    clearAgentSearchCache()
    const { skill, ...data } = JSON.parse(dataEx)
    expect(skill).toBe('find_tryon_frames')
    const d = await send([{ data: { skill, ...data }, mediaType: 'application/json' }], db)
    expect(d.json.result.message.parts[1].data.frames).toHaveLength(2)
  })

  it('a text of only filler returns the most recent frames', async () => {
    const r = item(A, { title: 'Round Tortoise' })
    const db = fake({ catalog: [r], sessions: [sess(A)], mappings: [mapOf(r)] })
    const { json } = await send([{ text: 'show me some cheap 100 USD please' }], db)
    expect(json.result.message.parts[1].data.frames).toHaveLength(1)
  })

  it('a data-part query with the same words is NOT cleaned (strict)', async () => {
    const r = item(A, { title: 'Round Tortoise', tags: ['sunglasses'] })
    const db = fake({ catalog: [r], sessions: [sess(A)], mappings: [mapOf(r)] })
    const { json } = await send([{ data: { skill: 'find_tryon_frames', query: 'round tortoise sunglasses under 100 USD' } }], db)
    expect(json.result.message.parts[1].data.frames).toEqual([])
  })

  it('cleanTextQuery drops filler, numbers and currency codes only', () => {
    expect(cleanTextQuery('I want a round tortoise pair of sunglasses under 80.5 usd')).toBe('round tortoise sunglasses')
    expect(cleanTextQuery('Aviator, EUR 100')).toBe('Aviator')
    expect(cleanTextQuery('under 100 USD')).toBe('')
  })

  it('data result flags frames in other currencies only when a currency was asked', async () => {
    const eur = item(A, { currency: 'EUR', title: 'Round' })
    const db = fake({ catalog: [eur], sessions: [sess(A)], mappings: [mapOf(eur)] })
    const ask = (extra) => send([{ data: { skill: 'find_tryon_frames', query: 'round', ...extra } }], db)
    expect((await ask({ maxPrice: 80, currency: 'USD' })).json.result.message.parts[1].data.alsoInOtherCurrencies).toBe(true)
    expect((await ask({})).json.result.message.parts[1].data.alsoInOtherCurrencies).toBe(false)
    expect((await ask({ maxPrice: 80, currency: 'EUR' })).json.result.message.parts[1].data.alsoInOtherCurrencies).toBe(false)
  })
})
