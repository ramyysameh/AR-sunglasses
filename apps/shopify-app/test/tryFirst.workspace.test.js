import { beforeEach, describe, expect, it, vi } from 'vitest'

// DB-free: the Workspace loader for an unpaid shop (Preview tier).
const h = vi.hoisted(() => ({ subs: [], mappings: [], assets: [] }))

vi.mock('../app/db.server.js', () => ({
  default: { modelAsset: { findMany: async () => h.assets } },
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
})
