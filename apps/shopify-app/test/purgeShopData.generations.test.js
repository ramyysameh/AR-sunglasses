import { describe, it, expect, vi } from 'vitest'

const deleted = vi.hoisted(() => [])
const prefixes = vi.hoisted(() => [])
vi.mock('../app/storage.server.js', () => ({
  deleteModelGlb: async (key) => {
    deleted.push(key)
  },
  deletePrefix: async (prefix) => {
    prefixes.push(prefix)
    return 0
  },
  putObject: async () => {},
  presignGet: async () => 'https://s3.example/x',
}))

const { purgeShopData } = await import('../app/webhooks.server.js')

const SHOP = 'purge-ai.myshopify.com'

// DB-free stand-in: just enough of each delegate for purgeShopData.
function table(rows) {
  return {
    findMany: async ({ where }) => rows.filter((r) => r.shop === where.shop),
    deleteMany: async ({ where }) => {
      const before = rows.length
      rows.splice(0, rows.length, ...rows.filter((r) => r.shop !== where.shop))
      return { count: before - rows.length }
    },
  }
}

describe('purgeShopData and AI generations', () => {
  it('deletes generation photos and pending GLBs before any rows, then the rows', async () => {
    const generationRows = [
      { shop: SHOP, photoRefs: [`generation-photos/${SHOP}/1a.jpg`, `generation-photos/${SHOP}/2b.jpg`], glbRef: 'generations/g.glb' },
      { shop: SHOP, photoRefs: [], glbRef: null },
      { shop: 'other.myshopify.com', photoRefs: ['generation-photos/other.myshopify.com/3c.jpg'], glbRef: null },
    ]
    const photoRows = [
      { shop: SHOP, clientKey: 'k1' },
      { shop: 'other.myshopify.com', clientKey: 'k2' },
    ]
    const offRows = [{ shop: SHOP, productId: 'gid://shopify/Product/1' }, { shop: 'other.myshopify.com', productId: 'gid://shopify/Product/2' }]
    const visitRows = [
      { shop: SHOP, day: '2026-12-23', source: 'chatgpt' },
      { shop: 'other.myshopify.com', day: '2026-12-23', source: 'chatgpt' },
    ]
    const catalogRows = [{ shop: SHOP, productId: 'p1' }, { shop: 'other.myshopify.com', productId: 'p2' }]
    const failureRows = [{ shop: SHOP }, { shop: 'other.myshopify.com' }]
    const bulkRows = [{ shop: SHOP }, { shop: 'other.myshopify.com' }]
    const visitorRows = [{ shop: SHOP }, { shop: 'other.myshopify.com' }]
    const clickRows = [{ shop: SHOP }, { shop: 'other.myshopify.com' }]
    const settingRows = [{ shop: SHOP }, { shop: 'other.myshopify.com' }]
    const prisma = {
      modelAsset: table([{ shop: SHOP, storageRef: 'a.glb' }]),
      productMapping: table([]),
      session: table([]),
      shopSubscription: table([]),
      modelGeneration: table(generationRows),
      photoTryon: table(photoRows),
      photoTryonOff: table(offRows),
      openAiUsage: table([]),
      mcpGrant: table([]),
      mcpAuthCode: table([]),
      tryonPageVisit: table(visitRows),
      tryonFailure: table(failureRows),
      bulkItem: table(bulkRows),
      tryonVisitorDay: table(visitorRows),
      tryonProductDay: table(clickRows),
      tryonCatalogItem: table(catalogRows),
      shopSetting: table(settingRows),
      engraveDesign: table([]),
      engraveTemplate: table([]),
    }

    const result = await purgeShopData(prisma, SHOP)

    expect(deleted).toEqual(['a.glb', `generation-photos/${SHOP}/1a.jpg`, `generation-photos/${SHOP}/2b.jpg`, 'generations/g.glb'])
    expect(result.generations).toBe(2)
    expect(generationRows).toHaveLength(1)
    expect(generationRows[0].shop).toBe('other.myshopify.com')
    expect(failureRows).toEqual([{ shop: 'other.myshopify.com' }])
    expect(bulkRows).toEqual([{ shop: 'other.myshopify.com' }])
    expect(visitorRows).toEqual([{ shop: 'other.myshopify.com' }])
    expect(clickRows).toEqual([{ shop: 'other.myshopify.com' }])
    // Photo try-on counters (salted IP hashes) go too; other shops' stay.
    expect(result.photoTryons).toBe(1)
    expect(photoRows.map((r) => r.shop)).toEqual(['other.myshopify.com'])
    expect(offRows.map((r) => r.shop)).toEqual(['other.myshopify.com'])
    // Anonymous page-visit counts are per-shop rows too; other shops' stay.
    expect(visitRows.map((r) => r.shop)).toEqual(['other.myshopify.com'])
    // Catalog copy and agent-search setting go too; other shops' stay.
    expect(catalogRows.map((r) => r.shop)).toEqual(['other.myshopify.com'])
    expect(settingRows.map((r) => r.shop)).toEqual(['other.myshopify.com'])
  })

  it('does not delete the free model claim', async () => {
    const claimRows = [{ shop: SHOP, photoSetId: 'set-1', claimedAt: new Date(), consumedAt: new Date() }]
    const prisma = {
      modelAsset: table([]),
      productMapping: table([]),
      session: table([]),
      shopSubscription: table([]),
      modelGeneration: table([]),
      photoTryon: table([]),
      photoTryonOff: table([]),
      openAiUsage: table([]),
      mcpGrant: table([]),
      mcpAuthCode: table([]),
      tryonPageVisit: table([]),
      tryonFailure: table([]),
      bulkItem: table([]),
      tryonVisitorDay: table([]),
      tryonProductDay: table([]),
      tryonCatalogItem: table([]),
      shopSetting: table([]),
      freeModelClaim: table(claimRows),
      engraveDesign: table([]),
      engraveTemplate: table([]),
    }

    await purgeShopData(prisma, SHOP)

    expect(claimRows).toHaveLength(1)
    expect(claimRows[0].shop).toBe(SHOP)
  })
})

describe('purgeShopData and engraving designs', () => {
  it("deletes all of engrave/<shop>/ before the shop's design rows, leaving other shops", async () => {
    prefixes.length = 0
    const designs = [
      { id: 'd1', shop: SHOP },
      { id: 'd2', shop: 'other.myshopify.com' },
    ]
    const filesGoneWhenRowsWent = []
    const empty = () => table([])
    const designTable = table(designs)
    const prisma = {
      modelAsset: empty(), productMapping: empty(), session: empty(), shopSubscription: empty(),
      modelGeneration: empty(), photoTryon: empty(), photoTryonOff: empty(), openAiUsage: empty(),
      mcpGrant: empty(), mcpAuthCode: empty(), tryonPageVisit: empty(), tryonFailure: empty(), bulkItem: empty(), tryonVisitorDay: empty(), tryonProductDay: empty(), tryonCatalogItem: empty(),
      shopSetting: empty(), engraveTemplate: empty(),
      engraveDesign: {
        ...designTable,
        deleteMany: async (args) => {
          filesGoneWhenRowsWent.push(prefixes.includes(`engrave/${SHOP}/`))
          return designTable.deleteMany(args)
        },
      },
    }
    await purgeShopData(prisma, SHOP)
    // one prefix for the whole shop: also catches files of half-saved designs that no row points at
    expect(prefixes.filter((p) => p.startsWith('engrave/'))).toEqual([`engrave/${SHOP}/`])
    expect(filesGoneWhenRowsWent).toEqual([true])
    expect(designs.map((d) => d.id)).toEqual(['d2'])
  })
})

describe('purgeShopData and engraving templates', () => {
  it("deletes the shop's template photos before its template rows, leaving other shops", async () => {
    prefixes.length = 0
    const templates = [
      { shop: SHOP, productId: 'gid://shopify/Product/1' },
      { shop: 'other.myshopify.com', productId: 'gid://shopify/Product/2' },
    ]
    const rowsWhenPhotosWent = []
    const empty = () => table([])
    const templateTable = table(templates)
    const prisma = {
      modelAsset: empty(), productMapping: empty(), session: empty(), shopSubscription: empty(),
      modelGeneration: empty(), photoTryon: empty(), photoTryonOff: empty(), openAiUsage: empty(),
      mcpGrant: empty(), mcpAuthCode: empty(), tryonPageVisit: empty(), tryonFailure: empty(), bulkItem: empty(), tryonVisitorDay: empty(), tryonProductDay: empty(), tryonCatalogItem: empty(),
      shopSetting: empty(), engraveDesign: empty(),
      engraveTemplate: {
        ...templateTable,
        deleteMany: async (args) => {
          rowsWhenPhotosWent.push(prefixes.includes(`engrave/${SHOP}/`))
          return templateTable.deleteMany(args)
        },
      },
    }
    await purgeShopData(prisma, SHOP)
    expect(prefixes).toContain(`engrave/${SHOP}/`)
    expect(rowsWhenPhotosWent).toEqual([true])
    expect(templates.map((t) => t.shop)).toEqual(['other.myshopify.com'])
  })

  it('refuses an empty shop before any delete', async () => {
    prefixes.length = 0
    const deleteMany = vi.fn()
    await expect(purgeShopData({ engraveTemplate: { deleteMany } }, undefined)).rejects.toThrow(TypeError)
    expect(prefixes).toEqual([])
    expect(deleteMany).not.toHaveBeenCalled()
  })
})
