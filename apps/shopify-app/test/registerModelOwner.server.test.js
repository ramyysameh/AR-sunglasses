import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Runs entirely in memory: this is a security gate, so it must be checkable
// without the shared database the rest of registerModelByUrl's tests need.
vi.mock('../app/storage.server.js', () => ({
  saveModelGlb: async () => {},
  readModelGlb: async () => null,
  deleteModelGlb: async () => {},
}))
vi.mock('../app/calibration.server.js', () => ({
  calibrateUpload: async () => ({ storedGlb: new Uint8Array(1), fitMetadata: { version: 'eyewear-v1' } }),
}))

const { registerModelByUrl, MAX_MODELS_PER_SHOP } = await import('../app/models.server.js')

const SHOP = 'victim.myshopify.com'
const OWN = 'https://cdn.shopify.com/s/files/1/0123/4567/8901/files/frame.glb?v=17'
const OTHERS = 'https://cdn.shopify.com/s/files/1/0555/6667/7788/files/frame.glb'
const SHOP_GID = 'gid://shopify/Shop/12345678901'

let rows
let db
let getShopGid
let nextShop = 0

beforeEach(() => {
  rows = []
  db = {
    session: { findFirst: async () => ({ id: 'offline' }) },
    modelAsset: {
      findFirst: async ({ where }) => rows.find((r) => r.shop === where.shop && r.sourceUrl === where.sourceUrl) ?? null,
      count: async ({ where }) => rows.filter((r) => r.shop === where.shop).length,
      create: async ({ data }) => {
        const row = { id: `asset-${rows.length}`, sizeMultiplier: 1, ...data }
        rows.push(row)
        return row
      },
    },
  }
  getShopGid = vi.fn(async () => SHOP_GID)
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(8), { status: 200 })))
})
afterEach(() => vi.unstubAllGlobals())

const refused = async (url, shop = SHOP, getGid = getShopGid) => {
  await expect(registerModelByUrl(db, url, shop, getGid)).rejects.toMatchObject({ code: 'NOT_SHOP_FILE' })
  expect(rows).toHaveLength(0)
  expect(fetch).not.toHaveBeenCalled()
}

describe('who can add a model by link', () => {
  it("registers a file from the store's own Files", async () => {
    const res = await registerModelByUrl(db, OWN, SHOP, getShopGid)
    expect(res.modelUrl).toBe('/models/asset-0.glb')
    expect(rows).toHaveLength(1)
  })

  it('accepts the shorter path of an old store with a small number', async () => {
    const url = 'https://cdn.shopify.com/s/files/1/0012/3456/files/frame.glb'
    await registerModelByUrl(db, url, 'old-store.myshopify.com', async () => 'gid://shopify/Shop/123456')
    expect(rows).toHaveLength(1)
  })

  it("refuses another store's file, without downloading or saving it", () => refused(OTHERS))

  it.each([
    ['no store number', 'https://cdn.shopify.com/frame.glb'],
    ['a number outside the store part', 'https://cdn.shopify.com/s/files/1/0555/6667/7788/files/0123/4567/8901/files/frame.glb'],
    ['a path that climbs into another store', 'https://cdn.shopify.com/s/files/1/0123/4567/8901/files/..%2f..%2f..%2f..%2f0555/6667/7788/files/frame.glb'],
    ['an encoded climb in the file name', 'https://cdn.shopify.com/s/files/1/0123/4567/8901/files/..%2F..%2Fframe.glb'],
    ['only part of the number', 'https://cdn.shopify.com/s/files/1/0123/4567/files/frame.glb'],
    ['the number only in the query', `${OTHERS}?shop=/s/files/1/0123/4567/8901/files/`],
  ])('refuses a link with %s', (_, url) => refused(url))

  it('refuses when Shopify will not say which store this is', () =>
    refused(OWN, 'unreachable.myshopify.com', async () => { throw new Response(null, { status: 500 }) }))

  it('does not ask Shopify about a model that is already registered', async () => {
    rows.push({ id: 'kept', shop: SHOP, sourceUrl: OWN, fitMetadata: {}, sizeMultiplier: 1 })
    expect((await registerModelByUrl(db, OWN, SHOP, getShopGid)).modelUrl).toBe('/models/kept.glb')
    expect(getShopGid).not.toHaveBeenCalled()
  })

  it('asks Shopify for a store number only once, however many links are tried', async () => {
    const shop = `asked-once-${nextShop++}.myshopify.com`
    for (let i = 0; i < 3; i += 1) {
      await expect(registerModelByUrl(db, `${OTHERS}?v=${i}`, shop, getShopGid)).rejects.toMatchObject({ code: 'NOT_SHOP_FILE' })
    }
    expect(getShopGid).toHaveBeenCalledTimes(1)
  })

  it('still stops at the model limit for the store itself', async () => {
    for (let i = 0; i < MAX_MODELS_PER_SHOP; i += 1) rows.push({ id: `m${i}`, shop: SHOP })
    await expect(registerModelByUrl(db, OWN, SHOP, getShopGid)).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' })
  })
})
