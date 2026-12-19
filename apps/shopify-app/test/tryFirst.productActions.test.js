import { beforeEach, describe, expect, it, vi } from 'vitest'

// DB-free: the Preview-tier rules of handleProductAction, with the database
// and the model/metafield helpers replaced by in-memory fakes.
const h = vi.hoisted(() => ({ mappings: new Map(), map: null, publish: null, unmap: null }))

vi.mock('../app/db.server.js', () => ({
  default: {
    productMapping: {
      findUnique: async ({ where }) => h.mappings.get(where.shop_productId.productId) ?? null,
      count: async () => h.mappings.size,
    },
  },
}))
vi.mock('../app/models.server.js', () => ({
  mapProductToModel: (...a) => h.map(...a),
  markFitReviewed: vi.fn(),
}))
vi.mock('../app/tryonMetafield.server.js', () => ({
  publishMapping: (...a) => h.publish(...a),
  unpublishMapping: vi.fn(),
}))
vi.mock('../app/productMappingRecovery.server.js', () => ({
  deleteMappingWithRecovery: (...a) => h.unmap(...a),
}))
vi.mock('../app/productVariants.server.js', () => ({ resolveVariantScope: vi.fn() }))

const { handleProductAction } = await import('../app/productActions.server.js')

const shop = 'try-first.myshopify.com'
const unpaidAdmin = {
  graphql: async () => new Response(JSON.stringify({
    data: { currentAppInstallation: { activeSubscriptions: [] } },
  })),
}
const mapRequest = (productId) => new Request('https://x/app', {
  method: 'POST',
  body: new URLSearchParams({ intent: 'map', productId, modelAssetId: 'asset-1' }),
})
const run = (productId) => handleProductAction({ request: mapRequest(productId), admin: unpaidAdmin, shop })

beforeEach(() => {
  h.mappings.clear()
  h.map = vi.fn(async (_prisma, _shop, productId) => {
    const row = { id: `m-${productId}`, productId, variantIds: [] }
    h.mappings.set(productId, row)
    return row
  })
  h.publish = vi.fn(async () => {})
  h.unmap = vi.fn(async () => ({ removed: true }))
})

describe('handleProductAction on the Preview tier', () => {
  it('unpaid shop can map one product', async () => {
    expect(await run('gid://shopify/Product/1')).toEqual({ mapped: true })
    expect(h.map).toHaveBeenCalledTimes(1)
  })

  it("unpaid shop's second new product is refused with the plan-limit error", async () => {
    await run('gid://shopify/Product/1')
    const res = await run('gid://shopify/Product/2')
    expect(res.error).toMatch(/plan's product limit/i)
    expect(res.error).not.toMatch(/no active subscription/i)
    expect(h.map).toHaveBeenCalledTimes(1)
  })

  it('re-mapping the same product is allowed', async () => {
    await run('gid://shopify/Product/1')
    expect(await run('gid://shopify/Product/1')).toEqual({ mapped: true })
    expect(h.map).toHaveBeenCalledTimes(2)
  })

  it('the Preview limit message says Choose a plan, not Upgrade', async () => {
    await run('gid://shopify/Product/1')
    const res = await run('gid://shopify/Product/2')
    expect(res.error).toMatch(/choose a plan/i)
    expect(res.error).not.toMatch(/upgrade/i)
  })
})
