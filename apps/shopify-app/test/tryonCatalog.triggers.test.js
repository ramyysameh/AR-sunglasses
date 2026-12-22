import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const deps = vi.hoisted(() => ({
  map: vi.fn(),
  publish: vi.fn(),
  sync: vi.fn(),
  del: vi.fn(),
  unpublish: vi.fn(),
  recover: vi.fn(),
  prisma: {
    productMapping: { findUnique: vi.fn(), count: vi.fn() },
    shopSetting: { findUnique: vi.fn() },
  },
}))

vi.mock('../app/db.server', () => ({ default: deps.prisma }))
vi.mock('../app/models.server', () => ({
  mapProductToModel: (...a) => deps.map(...a),
  markFitReviewed: vi.fn(),
}))
vi.mock('../app/tryonMetafield.server', () => ({
  publishMapping: (...a) => deps.publish(...a),
  unpublishMapping: (...a) => deps.unpublish(...a),
}))
vi.mock('../app/productMappingRecovery.server', () => ({ deleteMappingWithRecovery: (...a) => deps.recover(...a) }))
vi.mock('../app/billing.server', () => ({
  getAdminPlan: async () => ({ planName: 'Pro' }),
  planLimit: () => 100,
  PREVIEW_PLAN: 'Preview',
}))
vi.mock('../app/productVariants.server', () => ({ resolveVariantScope: vi.fn() }))
vi.mock('../app/tryonCatalog.server.js', () => ({
  syncCatalogItems: (...a) => deps.sync(...a),
  deleteCatalogItems: (...a) => deps.del(...a),
}))

const { handleProductAction } = await import('../app/productActions.server.js')
const { addGeneratedModelToProduct } = await import('../app/aiProductMapping.server.js')

const SHOP = 'trig.myshopify.com'
const PRODUCT = 'gid://shopify/Product/7'
const admin = { graphql: vi.fn() }

const mapRequest = () =>
  new Request('https://app.test/app/products', {
    method: 'POST',
    body: new URLSearchParams({ intent: 'map', productId: PRODUCT, modelAssetId: 'asset-1', productHandle: 'frame-7' }),
  })

beforeEach(() => {
  vi.clearAllMocks()
  deps.map.mockResolvedValue({ variantIds: [] })
  deps.publish.mockResolvedValue(undefined)
  deps.sync.mockResolvedValue({ upserted: 1, deleted: 0 })
  deps.del.mockResolvedValue(1)
  deps.unpublish.mockResolvedValue(undefined)
  deps.recover.mockResolvedValue(null)
  deps.prisma.productMapping.findUnique.mockResolvedValue({ id: 'm1' })
  deps.prisma.productMapping.count.mockResolvedValue(0)
  deps.prisma.shopSetting.findUnique.mockResolvedValue(null)
})

describe('catalog sync after the product-action map path', () => {
  it('syncs exactly that product once', async () => {
    const result = await handleProductAction({ request: mapRequest(), admin, shop: SHOP })
    expect(result).toEqual({ mapped: true })
    expect(deps.sync).toHaveBeenCalledTimes(1)
    expect(deps.sync).toHaveBeenCalledWith(admin, deps.prisma, SHOP, [PRODUCT])
  })

  it('does not sync for a store that opted out', async () => {
    deps.prisma.shopSetting.findUnique.mockResolvedValue({ listedInAgentSearch: false })
    const result = await handleProductAction({ request: mapRequest(), admin, shop: SHOP })
    expect(result).toEqual({ mapped: true })
    expect(deps.sync).not.toHaveBeenCalled()
  })

  it('does not sync when the setting cannot be read', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    deps.prisma.shopSetting.findUnique.mockRejectedValue(new Error('db'))
    const result = await handleProductAction({ request: mapRequest(), admin, shop: SHOP })
    expect(result).toEqual({ mapped: true })
    expect(deps.sync).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('still returns success when the sync rejects', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    deps.sync.mockRejectedValueOnce(new Error('admin down'))
    const result = await handleProductAction({ request: mapRequest(), admin, shop: SHOP })
    expect(result).toEqual({ mapped: true })
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('does not sync when the mapping itself failed', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    deps.map.mockRejectedValueOnce(new Error('bad asset'))
    const result = await handleProductAction({ request: mapRequest(), admin, shop: SHOP })
    expect(result.error).toBeTruthy()
    expect(deps.sync).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('catalog row removal after the unmap path', () => {
  const unmapRequest = () =>
    new Request('https://app.test/app/products', { method: 'POST', body: new URLSearchParams({ intent: 'unmap', productId: PRODUCT }) })

  it('deletes that product catalog row', async () => {
    const result = await handleProductAction({ request: unmapRequest(), admin, shop: SHOP })
    expect(result).toEqual({ unmapped: true })
    expect(deps.del).toHaveBeenCalledWith(deps.prisma, SHOP, [PRODUCT])
  })

  it('keeps the result when the delete throws', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    deps.del.mockRejectedValueOnce(new Error('db'))
    await expect(handleProductAction({ request: unmapRequest(), admin, shop: SHOP })).resolves.toEqual({ unmapped: true })
    spy.mockRestore()
  })

  it('does not delete when the mapping delete failed', async () => {
    deps.recover.mockResolvedValueOnce({ error: 'x' })
    await handleProductAction({ request: unmapRequest(), admin, shop: SHOP })
    expect(deps.del).not.toHaveBeenCalled()
  })
})

describe('catalog sync after an AI model is auto-mapped', () => {
  const args = { prisma: deps.prisma, admin, shop: SHOP, planName: 'Pro', productId: PRODUCT, productHandle: 'frame-7', modelAssetId: 'asset-1' }

  it('syncs the product once and keeps the normal result', async () => {
    const result = await addGeneratedModelToProduct(args)
    expect(result).toEqual({ mapped: true, replaced: true })
    expect(deps.sync).toHaveBeenCalledWith(admin, deps.prisma, SHOP, [PRODUCT])
    expect(deps.sync).toHaveBeenCalledTimes(1)
  })

  it('never fails the mapping when the sync rejects', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    deps.sync.mockRejectedValueOnce(new Error('admin down'))
    await expect(addGeneratedModelToProduct(args)).resolves.toEqual({ mapped: true, replaced: true })
    spy.mockRestore()
  })
})

describe('static config', () => {
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

  it('declares products/update and products/delete webhooks and no app proxy', () => {
    const toml = read('../shopify.app.toml')
    expect(toml).toMatch(/topics\s*=\s*\[\s*"products\/update"\s*\]\s*\nuri\s*=\s*"\/webhooks\/products\/update"/)
    expect(toml).toMatch(/topics\s*=\s*\[\s*"products\/delete"\s*\]\s*\nuri\s*=\s*"\/webhooks\/products\/delete"/)
    expect(toml).not.toMatch(/\[app_proxy\]/)
    expect(toml).toMatch(/scopes = "write_products,write_metaobjects,write_metaobject_definitions"/)
  })

  it('schedules the daily catalog sweep in vercel.json', () => {
    const config = JSON.parse(read('../vercel.json'))
    expect(config.crons).toContainEqual({ path: '/api/cron/catalog-sync', schedule: '17 3 * * *' })
  })
})
