import { beforeEach, describe, expect, it, vi } from 'vitest'

// DB-free: the Workspace loader for an unpaid shop (Preview tier).
const h = vi.hoisted(() => ({ subs: [], mappings: [], assets: [], claim: null, claimReads: 0 }))

vi.mock('../app/db.server.js', () => ({
  default: {
    modelAsset: { findMany: async () => h.assets },
    freeModelClaim: { findUnique: async () => { h.claimReads += 1; return h.claim } },
  },
}))
vi.mock('../app/models.server.js', () => ({ listMappings: async () => h.mappings }))
vi.mock('../app/tryonMetafield.server.js', () => ({ publishMappings: async () => {} }))
vi.mock('../app/products.server.js', () => ({ fetchProductsByIds: async () => new Map() }))

const { loadWorkspace } = await import('../app/workspace.server.js')

const shop = 'try-first.myshopify.com'
const admin = {
  graphql: async () => new Response(JSON.stringify({
    data: { currentAppInstallation: { activeSubscriptions: h.subs } },
  })),
}

beforeEach(() => {
  h.subs = []
  h.mappings = []
  h.assets = []
  h.claim = null
  h.claimReads = 0
})

describe('loadWorkspace on the Preview tier', () => {
  it('loads workspace with existing mappings for an unpaid shop', async () => {
    h.assets = [{ id: 'a1', shop, status: 'pass' }]
    h.mappings = [{
      id: 'm1', shop, productId: 'gid://shopify/Product/1', productHandle: 'lumen',
      modelAssetId: 'a1', modelAsset: h.assets[0], variantIds: [],
    }]
    const result = await loadWorkspace({ admin, shop, engineUrl: 'https://engine.test/tryon/index.html' })
    expect(result.paid).toBe(false)
    expect(result.assets).toHaveLength(1)
    expect(result.mappings).toHaveLength(1)
    expect(result.mappings[0].productId).toBe('gid://shopify/Product/1')
    expect(result.usage).toMatchObject({ planName: 'Preview', used: 1, limit: 1, atLimit: true, unlimited: false })
    expect(result.pricingUrl).toContain('/charges/')
  })

  it('reports paid: true and a pricing URL for a subscribed shop', async () => {
    h.subs = [{ name: 'Pro', status: 'ACTIVE' }]
    const result = await loadWorkspace({ admin, shop, engineUrl: 'https://engine.test/tryon/index.html' })
    expect(result.paid).toBe(true)
    expect(result.usage.planName).toBe('Pro')
    expect(typeof result.pricingUrl).toBe('string')
  })

  it('freeModelUsed is true once the claim is consumed, even with no saved model', async () => {
    h.claim = { shop, consumedAt: new Date() }
    const result = await loadWorkspace({ admin, shop, engineUrl: 'https://engine.test/tryon/index.html' })
    expect(result.freeModelUsed).toBe(true)
  })

  it('freeModelUsed is false with no claim or an unconsumed claim', async () => {
    const run = () => loadWorkspace({ admin, shop, engineUrl: 'https://engine.test/tryon/index.html' })
    expect((await run()).freeModelUsed).toBe(false)
    h.claim = { shop, consumedAt: null }
    expect((await run()).freeModelUsed).toBe(false)
  })

  it('paid shops get freeModelUsed false without reading the claim', async () => {
    h.subs = [{ name: 'Pro', status: 'ACTIVE' }]
    h.claim = { shop, consumedAt: new Date() }
    const result = await loadWorkspace({ admin, shop, engineUrl: 'https://engine.test/tryon/index.html' })
    expect(result.freeModelUsed).toBe(false)
    expect(h.claimReads).toBe(0)
  })
})
