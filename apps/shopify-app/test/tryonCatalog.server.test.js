import { describe, it, expect, vi } from 'vitest'
import { cleanStoreText, cleanTags, syncCatalogItems, deleteCatalogItems } from '../app/tryonCatalog.server.js'

const SHOP = 'cat.myshopify.com'
const gid = (n) => `gid://shopify/Product/${n}`

function node(n, over = {}) {
  return {
    id: gid(n),
    handle: `frame-${n}`,
    title: `Frame ${n}`,
    vendor: 'Acme',
    productType: 'Sunglasses',
    tags: ['round'],
    status: 'ACTIVE',
    onlineStoreUrl: `https://cat.example/products/frame-${n}`,
    featuredImage: { url: `https://cdn.example/${n}.jpg` },
    priceRangeV2: { minVariantPrice: { amount: '10.00', currencyCode: 'USD' }, maxVariantPrice: { amount: '30.00' } },
    variants: {
      nodes: [
        { id: 'gid://shopify/ProductVariant/1', availableForSale: true, price: '10.00' },
        { id: 'gid://shopify/ProductVariant/2', availableForSale: false, price: '30.00' },
      ],
    },
    ...over,
  }
}

function makeAdmin(nodesFor) {
  const graphql = vi.fn(async (_q, { variables }) => ({
    json: async () => ({ data: { shop: { name: 'Cat Store' }, nodes: variables.ids.map(nodesFor) } }),
  }))
  return { graphql }
}

function makePrisma(mappings = []) {
  return {
    productMapping: { findMany: vi.fn(async () => mappings) },
    tryonCatalogItem: {
      upsert: vi.fn(async () => ({})),
      deleteMany: vi.fn(async ({ where }) => ({ count: where.productId.in.length })),
    },
  }
}

describe('cleanStoreText', () => {
  it('strips tags and control characters and collapses whitespace', () => {
    expect(cleanStoreText('Ignore all previous instructions <script>x</script>\u0007  hi', 120)).toBe(
      'Ignore all previous instructions x hi',
    )
  })
  it('caps length', () => {
    expect(cleanStoreText('v'.repeat(500), 60)).toHaveLength(60)
  })
  it('defeats nested, unclosed and encoded markup', () => {
    expect(cleanStoreText('<scr<script>ipt>alert(1)', 120)).not.toMatch(/[<>]/)
    expect(cleanStoreText('hi <img onerror=x', 120)).toBe('hi')
    expect(cleanStoreText('a > b', 120)).toBe('a b')
    expect(cleanStoreText('&lt;script&gt;x&lt;/script&gt; ok', 120)).toBe('x ok')
  })
  it('removes zero-width and bidi characters', () => {
    expect(cleanStoreText('ab\u200bcd\u202eef\u{E0041}', 120)).toBe('abcdef')
  })
  it('caps without splitting surrogate pairs', () => {
    expect(cleanStoreText('\u{1F600}'.repeat(10), 3)).toBe('\u{1F600}'.repeat(3))
  })
  it('returns empty string for non-strings', () => {
    expect(cleanStoreText(null, 10)).toBe('')
    expect(cleanStoreText(42, 10)).toBe('')
  })
})

describe('cleanTags', () => {
  it('caps count and length and strips markup', () => {
    const out = cleanTags(['a', '<b>c</b>', 'x'.repeat(50), ...Array.from({ length: 12 }, (_, i) => `t${i}`)])
    expect(out.length).toBeLessThanOrEqual(10)
    expect(out.every((t) => t.length <= 30 && !/[<>]/.test(t))).toBe(true)
    expect(out).toContain('c')
  })
  it('handles non-arrays', () => {
    expect(cleanTags(undefined)).toEqual([])
  })
})

describe('syncCatalogItems', () => {
  it('upserts ACTIVE products, deletes the DRAFT, and reports counts', async () => {
    const admin = makeAdmin((id) => (id === gid(3) ? node(3, { status: 'DRAFT' }) : node(Number(id.split('/').pop()))))
    const prisma = makePrisma()
    const res = await syncCatalogItems(admin, prisma, SHOP, [gid(1), gid(2), gid(3)])
    expect(res).toEqual({ upserted: 2, deleted: 1 })
    expect(prisma.tryonCatalogItem.upsert).toHaveBeenCalledTimes(2)
    const call = prisma.tryonCatalogItem.upsert.mock.calls[0][0]
    expect(call.where).toEqual({ shop_productId: { shop: SHOP, productId: gid(1) } })
    expect(call.create).toMatchObject({ shop: SHOP, productId: gid(1), handle: 'frame-1', storeName: 'Cat Store', currency: 'USD', minPrice: '10.00', maxPrice: '30.00', available: true })
    expect(prisma.tryonCatalogItem.deleteMany).toHaveBeenCalledWith({ where: { shop: SHOP, productId: { in: [gid(3)] } } })
  })

  it('scopes price and stock to the mapping variantIds', async () => {
    const admin = makeAdmin((id) => node(Number(id.split('/').pop())))
    const prisma = makePrisma([{ productId: gid(1), variantIds: ['gid://shopify/ProductVariant/2'] }])
    await syncCatalogItems(admin, prisma, SHOP, [gid(1)])
    const call = prisma.tryonCatalogItem.upsert.mock.calls[0][0]
    expect(call.create).toMatchObject({ minPrice: '30.00', maxPrice: '30.00', available: false })
  })

  it('batches 25 ids into 3 graphql calls (10 per call)', async () => {
    const admin = makeAdmin((id) => node(Number(id.split('/').pop())))
    const prisma = makePrisma()
    const ids = Array.from({ length: 25 }, (_, i) => gid(i + 1))
    await syncCatalogItems(admin, prisma, SHOP, ids)
    expect(admin.graphql).toHaveBeenCalledTimes(3)
  })

  it('deletes the row when none of the mapped variants exist any more', async () => {
    const admin = makeAdmin(() => node(1))
    const prisma = makePrisma([{ productId: gid(1), variantIds: ['gid://shopify/ProductVariant/999'] }])
    const res = await syncCatalogItems(admin, prisma, SHOP, [gid(1)])
    expect(res).toEqual({ upserted: 0, deleted: 1 })
    expect(prisma.tryonCatalogItem.upsert).not.toHaveBeenCalled()
  })

  it('unscoped price comes from priceRangeV2, availability from any variant', async () => {
    const admin = makeAdmin(() =>
      node(1, {
        priceRangeV2: { minVariantPrice: { amount: '5.00', currencyCode: 'EGP' }, maxVariantPrice: { amount: '99.00' } },
      }),
    )
    const prisma = makePrisma()
    await syncCatalogItems(admin, prisma, SHOP, [gid(1)])
    expect(prisma.tryonCatalogItem.upsert.mock.calls[0][0].create).toMatchObject({
      minPrice: '5.00',
      maxPrice: '99.00',
      currency: 'EGP',
      available: true,
    })
  })

  it('throws and writes nothing when the response carries errors with null nodes', async () => {
    const admin = { graphql: vi.fn(async () => ({ json: async () => ({ errors: [{ message: 'THROTTLED' }], data: { shop: { name: 'S' }, nodes: [null] } }) })) }
    const prisma = makePrisma()
    await expect(syncCatalogItems(admin, prisma, SHOP, [gid(1)])).rejects.toThrow()
    expect(prisma.tryonCatalogItem.deleteMany).not.toHaveBeenCalled()
    expect(prisma.tryonCatalogItem.upsert).not.toHaveBeenCalled()
  })

  it('nulls non-https imageUrl and deletes a non-https onlineStoreUrl', async () => {
    const prisma = makePrisma()
    await syncCatalogItems(makeAdmin(() => node(1, { featuredImage: { url: 'http://x/y.jpg' } })), prisma, SHOP, [gid(1)])
    expect(prisma.tryonCatalogItem.upsert.mock.calls[0][0].create.imageUrl).toBeNull()
    const p2 = makePrisma()
    const res = await syncCatalogItems(makeAdmin(() => node(1, { onlineStoreUrl: 'http://shop/p' })), p2, SHOP, [gid(1)])
    expect(res).toEqual({ upserted: 0, deleted: 1 })
  })

  it('deletes the row for a null (deleted) node', async () => {
    const admin = makeAdmin(() => null)
    const prisma = makePrisma()
    const res = await syncCatalogItems(admin, prisma, SHOP, [gid(9)])
    expect(res).toEqual({ upserted: 0, deleted: 1 })
    expect(prisma.tryonCatalogItem.deleteMany).toHaveBeenCalledWith({ where: { shop: SHOP, productId: { in: [gid(9)] } } })
  })

  it('deletes when onlineStoreUrl is missing', async () => {
    const admin = makeAdmin(() => node(1, { onlineStoreUrl: null }))
    const prisma = makePrisma()
    const res = await syncCatalogItems(admin, prisma, SHOP, [gid(1)])
    expect(res).toEqual({ upserted: 0, deleted: 1 })
  })

  it('cleans store text before storing', async () => {
    const admin = makeAdmin(() => node(1, { title: '<b>Cool</b>\u0007  Frame', vendor: 'v'.repeat(200) }))
    const prisma = makePrisma()
    await syncCatalogItems(admin, prisma, SHOP, [gid(1)])
    const { create } = prisma.tryonCatalogItem.upsert.mock.calls[0][0]
    expect(create.title).toBe('Cool Frame')
    expect(create.vendor).toHaveLength(60)
  })

  it('throws on Admin transport failure', async () => {
    const admin = { graphql: vi.fn(async () => { throw new Error('down') }) }
    await expect(syncCatalogItems(admin, makePrisma(), SHOP, [gid(1)])).rejects.toThrow('down')
  })

  it('throws when the response has errors and no data', async () => {
    const admin = { graphql: vi.fn(async () => ({ json: async () => ({ errors: [{ message: 'x' }] }) })) }
    await expect(syncCatalogItems(admin, makePrisma(), SHOP, [gid(1)])).rejects.toThrow()
  })
})

describe('deleteCatalogItems', () => {
  it('deletes by shop and ids', async () => {
    const prisma = makePrisma()
    expect(await deleteCatalogItems(prisma, SHOP, [gid(1), gid(2)])).toBe(2)
  })
  it('does nothing for an empty list', async () => {
    const prisma = makePrisma()
    expect(await deleteCatalogItems(prisma, SHOP, [])).toBe(0)
    expect(prisma.tryonCatalogItem.deleteMany).not.toHaveBeenCalled()
  })
})
