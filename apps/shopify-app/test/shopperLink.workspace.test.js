import { beforeEach, describe, expect, it, vi } from 'vitest'

// DB-free: the Workspace loader's shopper link and 30-day visit count.
const h = vi.hoisted(() => ({ mappings: [], products: new Map(), visitRows: [], visitsThrow: false, setting: null }))

vi.mock('../app/db.server.js', () => ({
  default: {
    modelAsset: { findMany: async () => [] },
    modelGeneration: { findMany: async () => [] },
    freeModelClaim: { findUnique: async () => null },
    shopSetting: { findUnique: async () => h.setting },
    tryonPageVisit: {
      groupBy: async () => {
        if (h.visitsThrow) throw new Error('db down')
        return h.visitRows
      },
    },
  },
}))
vi.mock('../app/models.server.js', () => ({ listMappings: async () => h.mappings }))
vi.mock('../app/tryonMetafield.server.js', () => ({ publishMappings: async () => {} }))
vi.mock('../app/products.server.js', () => ({ fetchProductsByIds: async () => h.products }))

const { loadWorkspace } = await import('../app/workspace.server.js')

const shop = 'ar-tryon-dev-xbqbnjhd.myshopify.com'
const admin = {
  graphql: async () => new Response(JSON.stringify({
    data: { currentAppInstallation: { activeSubscriptions: [{ name: 'Pro', status: 'ACTIVE' }] } },
  })),
}
const run = () => loadWorkspace({ admin, shop, engineUrl: 'https://engine.test/tryon/index.html' })
const mapping = (id, productHandle) => ({
  id, shop, productId: `gid://shopify/Product/${id}`, productHandle, modelAssetId: 'a1', modelAsset: null, variantIds: [],
})

beforeEach(() => {
  h.mappings = []
  h.products = new Map()
  h.visitRows = []
  h.visitsThrow = false
  h.setting = null
})

describe('loadWorkspace shopper link and visits', () => {
  it('gives each mapping its public shopper link from the handle', async () => {
    h.mappings = [mapping('1', 'round-black')]
    const result = await run()
    expect(result.mappings[0].shopperLink)
      .toBe('https://ar-sunglasses-tryon.vercel.app/try/ar-tryon-dev-xbqbnjhd/round-black')
  })

  it('prefers the live product handle over the stored one', async () => {
    h.mappings = [mapping('1', 'old-handle')]
    h.products = new Map([['gid://shopify/Product/1', { id: 'gid://shopify/Product/1', title: 'T', handle: 'new-handle' }]])
    const result = await run()
    expect(result.mappings[0].shopperLink).toMatch(/\/new-handle$/)
  })

  it('has no link when the handle is null or invalid', async () => {
    h.mappings = [mapping('1', null), mapping('2', 'Bad Handle!')]
    const result = await run()
    expect(result.mappings.map((m) => m.shopperLink)).toEqual([null, null])
  })

  it('reports the 30-day visit counts', async () => {
    h.visitRows = [
      { source: 'chatgpt', _sum: { count: 41 } },
      { source: 'store', _sum: { count: 70 } },
    ]
    const result = await run()
    expect(result.shopperVisits30d).toEqual({ total: 111, bySource: { chatgpt: 41, store: 70 } })
  })

  it('reports zeros, not an error, when the visit read fails', async () => {
    h.visitsThrow = true
    const result = await run()
    expect(result.shopperVisits30d).toEqual({ total: 0, bySource: {} })
  })

  it('reports listedInAgentSearch true when there is no setting row', async () => {
    const result = await run()
    expect(result.listedInAgentSearch).toBe(true)
  })

  it('reports an opt-out', async () => {
    h.setting = { listedInAgentSearch: false }
    const result = await run()
    expect(result.listedInAgentSearch).toBe(false)
  })
})
