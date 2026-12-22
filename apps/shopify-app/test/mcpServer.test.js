import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

const SHOP = 'demo.myshopify.com'

// ---------------------------------------------------------------- mocks

const state = vi.hoisted(() => ({
  plan: { planName: 'Starter', paid: true },
  mappings: [],
  assets: [],
  saved: [],
  productActionCalls: [],
  productActionResult: { mapped: true },
  generateCalls: [],
  assertError: null,
  grant: null,
  visits: [],
}))

vi.mock('../app/db.server.js', () => {
  const byShop = (rows, where) => rows.filter((r) => r.shop === where.shop)
  return {
    default: {
      productMapping: {
        findMany: async ({ where }) => byShop(state.mappings, where)
          .filter((m) => !where.productId?.in || where.productId.in.includes(m.productId)),
        findUnique: async ({ where }) => state.mappings.find((m) => m.shop === where.shop_productId.shop && m.productId === where.shop_productId.productId) ?? null,
      },
      modelAsset: {
        count: async ({ where }) => byShop(state.assets, where).length,
        findMany: async ({ where }) => byShop(state.assets, where),
        updateMany: async ({ where, data }) => {
          const rows = state.assets.filter((a) => a.id === where.id && a.shop === where.shop)
          rows.forEach((r) => Object.assign(r, data))
          return { count: rows.length }
        },
      },
      modelGeneration: { findMany: async () => state.saved },
      tryonPageVisit: { groupBy: async () => state.visits },
      shopSetting: { findUnique: async () => { if (state.settingThrows) throw new Error('down'); return state.setting ?? null } },
    },
  }
})
vi.mock('../app/billing.server.js', () => ({
  getAdminPlan: async () => state.plan,
  pricingUrlFor: (shop) => `https://admin.shopify.com/store/${shop.split('.')[0]}/charges/x/pricing_plans`,
  PREVIEW_PLAN: 'Preview',
  planLimit: (name) => ({ Starter: 10, Growth: 40, Pro: Infinity, Preview: 1 })[name] ?? 0,
}))
vi.mock('../app/models.server.js', () => ({
  listMappings: async (_db, shop) => state.mappings.filter((m) => m.shop === shop),
}))
vi.mock('../app/products.server.js', () => ({
  fetchProductsByIds: async (_admin, ids) => new Map(ids.map((id) => [id, { id, title: `Title ${id.split('/').pop()}`, handle: 'h' }])),
}))
vi.mock('../app/productPhotos.server.js', () => ({
  fetchProductImages: async (_admin, productId) => ({
    productId,
    title: 'Aviator',
    images: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id: `gid://shopify/MediaImage/${id}`, thumbnailUrl: `https://cdn.shopify.com/${id}.jpg`, altText: null })),
  }),
}))
vi.mock('../app/productActions.server.js', () => ({
  handleProductAction: async ({ request, shop }) => {
    const form = await request.formData()
    state.productActionCalls.push({ shop, ...Object.fromEntries(form) })
    return state.productActionResult
  },
}))
vi.mock('../app/aiProductMapping.server.js', () => ({ addGeneratedModelToProduct: async () => ({ mapped: true }) }))
vi.mock('../app/generations.server.js', () => ({
  LIMITS: { running: 10, perDay: 200, perWeek: 600, retries: 3 },
  aiGenerationEnabled: () => true,
  assertCanStartGeneration: async () => {
    if (state.assertError) throw state.assertError
  },
  discardGeneration: async () => {},
  getAllowance: async () => ({ allowance: 10, used: 3, unlimited: false, freeRemaining: 7 }),
  listGenerations: async () => [],
  remainingStarts: async () => ({ remaining: 200, code: 'DAILY_LIMIT' }),
  saveGeneration: async () => ({ assetId: 'asset-new', productId: 'gid://shopify/Product/1', productHandle: 'h' }),
  toClientGeneration: (g) => ({ id: g.id, status: g.status, retriesLeft: 3, createdAt: g.createdAt }),
}))
vi.mock('../app/generationActions.server.js', () => ({
  MESSAGES: {
    DAILY_LIMIT: "You've reached today's limit of 200 AI generations. Try again tomorrow.",
    ALLOWANCE_USED: "You've used all the AI models included in your plan. Upgrade your plan to create more.",
    PRODUCT_NOT_FOUND: 'That product is no longer available. Pick another one.',
  },
  STATUS_BY_CODE: { DAILY_LIMIT: 429, ALLOWANCE_USED: 403 },
  codeForPlan: (code) => code,
  shopGidFor: async () => 'gid://shopify/Shop/1',
  generateFromProduct: async (args) => {
    state.generateCalls.push(args)
    return { id: 'gen-1', status: 'queued', createdAt: new Date(0) }
  },
}))
vi.mock('../app/shopify.server.js', () => ({
  unauthenticated: { admin: async () => ({ admin: fakeAdmin() }) },
}))

function fakeAdmin() {
  return {
    graphql: async (_query, { variables } = {}) => Response.json({
      data: {
        products: {
          nodes: [
            { id: 'gid://shopify/Product/1', title: 'Aviator', handle: 'aviator', status: 'ACTIVE', mediaCount: { count: 5 } },
            { id: 'gid://shopify/Product/2', title: `Round ${variables?.query ?? ''}`, handle: 'round', status: 'ACTIVE', mediaCount: { count: 2 } },
          ],
        },
      },
    }),
  }
}

const { buildMcpServer, toProductGid } = await import('../app/mcpTools.server.js')

async function connect({ planActive = true } = {}) {
  const server = buildMcpServer({ shop: SHOP, admin: fakeAdmin(), engineUrl: 'https://app.example.com/tryon/index.html', planActive })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(clientSide)
  return client
}

const parse = (result) => JSON.parse(result.content[0].text)

beforeEach(() => {
  process.env.SHOPIFY_API_SECRET = 'test-secret'
  Object.assign(state, {
    setting: null,
    plan: { planName: 'Starter', paid: true },
    mappings: [
      { shop: SHOP, productId: 'gid://shopify/Product/1', modelAssetId: 'asset-1', variantIds: [], blockSeenAt: new Date(), modelAsset: { label: 'Aviator', status: 'ready', confidence: 0.9 } },
      { shop: 'other.myshopify.com', productId: 'gid://shopify/Product/9', modelAssetId: 'asset-9', variantIds: [], modelAsset: {} },
    ],
    assets: [
      { id: 'asset-1', shop: SHOP, label: 'Aviator', status: 'ready', confidence: 0.9, sizeMultiplier: 1, createdAt: new Date(0) },
      { id: 'asset-9', shop: 'other.myshopify.com', label: 'Secret', status: 'ready', sizeMultiplier: 1 },
    ],
    saved: [{ modelAssetId: 'asset-1' }],
    productActionCalls: [],
    productActionResult: { mapped: true },
    generateCalls: [],
    assertError: null,
    visits: [],
  })
})

describe('toProductGid', () => {
  it('accepts numbers and GIDs only', () => {
    expect(toProductGid('123')).toBe('gid://shopify/Product/123')
    expect(toProductGid('gid://shopify/Product/5')).toBe('gid://shopify/Product/5')
    expect(toProductGid('gid://shopify/Order/5')).toBeNull()
    expect(toProductGid('drop table')).toBeNull()
  })
})

describe('merchant MCP tools', () => {
  it('lists every tool with honest hints', async () => {
    const client = await connect()
    const { tools } = await client.listTools()
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    expect(Object.keys(byName).sort()).toEqual([
      'discard_ai_model', 'find_products', 'get_preview_link', 'get_store_status', 'list_ai_generations',
      'list_models', 'list_product_photos', 'list_tryon_products', 'map_model_to_product',
      'remove_tryon_from_product', 'save_ai_model', 'set_model_size', 'start_ai_model',
    ])
    for (const name of ['get_store_status', 'list_tryon_products', 'list_models', 'find_products', 'get_preview_link']) {
      expect(byName[name].annotations.readOnlyHint).toBe(true)
    }
    // Anthropic's directory rule: a title on every tool, and destructiveHint
    // on every tool that overwrites or deletes data.
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy()
      expect(tool.annotations.title, tool.name).toBe(tool.title)
    }
    for (const name of ['map_model_to_product', 'remove_tryon_from_product', 'set_model_size', 'save_ai_model', 'discard_ai_model']) {
      expect(byName[name].annotations.readOnlyHint, name).toBe(false)
      expect(byName[name].annotations.destructiveHint, name).toBe(true)
    }
    expect(byName.start_ai_model.annotations.destructiveHint).toBe(false)
    // Directory rule: descriptions say what a tool does, with no instructions to
    // the model and no pointers to other tools (those live in the server's
    // instructions instead).
    const toolNames = tools.map((t) => t.name)
    for (const tool of tools) {
      for (const other of toolNames) expect(tool.description, tool.name).not.toContain(other)
      expect(tool.description, tool.name).not.toMatch(/\bask the merchant\b|\bcheck it with\b/i)
    }
  })

  it('get_store_status reports plan, usage and AI allowance', async () => {
    const client = await connect()
    const status = parse(await client.callTool({ name: 'get_store_status', arguments: {} }))
    expect(status).toMatchObject({
      store: SHOP,
      plan: 'Starter',
      tryOnProducts: { used: 1, limit: 10 },
      models: 1,
      aiModels: { used: 3, allowance: 10, left: 7, startsLeftNow: 200 },
      liveOnStorefront: true,
    })
  })

  it('get_store_status includes the 30-day shopper page visits', async () => {
    state.visits = [{ source: 'chatgpt', _sum: { count: 41 } }, { source: 'store', _sum: { count: 70 } }]
    const client = await connect()
    const status = parse(await client.callTool({ name: 'get_store_status', arguments: {} }))
    expect(status.shopperVisits30d).toEqual({ total: 111, bySource: { chatgpt: 41, store: 70 } })
  })

  it('get_store_status reports whether frames are listed in AI shopping search', async () => {
    const client = await connect()
    const status = parse(await client.callTool({ name: 'get_store_status', arguments: {} }))
    expect(status.listedInAgentSearch).toBe(true)
    state.setting = { listedInAgentSearch: false }
    const off = parse(await client.callTool({ name: 'get_store_status', arguments: {} }))
    expect(off.listedInAgentSearch).toBe(false)
    state.setting = null
  })

  it('get_store_status reports null when the listing setting cannot be read', async () => {
    state.settingThrows = true
    const client = await connect()
    const status = parse(await client.callTool({ name: 'get_store_status', arguments: {} }))
    expect(status.listedInAgentSearch).toBeNull()
    state.settingThrows = false
  })

  it('get_store_status reports zero visits when none are recorded', async () => {
    const client = await connect()
    const status = parse(await client.callTool({ name: 'get_store_status', arguments: {} }))
    expect(status.shopperVisits30d).toEqual({ total: 0, bySource: {} })
  })

  it('list_tryon_products gives each product its public shopper link', async () => {
    const client = await connect()
    const products = parse(await client.callTool({ name: 'list_tryon_products', arguments: {} }))
    expect(products.products[0].shopperLink).toBe('https://ar-sunglasses-tryon.vercel.app/try/demo/h')
  })

  it('only ever shows this shop\'s data', async () => {
    const client = await connect()
    const products = parse(await client.callTool({ name: 'list_tryon_products', arguments: {} }))
    expect(products.products.map((p) => p.productId)).toEqual(['gid://shopify/Product/1'])
    const models = parse(await client.callTool({ name: 'list_models', arguments: {} }))
    expect(models.models).toHaveLength(1)
    expect(models.models[0]).toMatchObject({ modelId: 'asset-1', source: 'ai', products: ['gid://shopify/Product/1'] })
    expect(JSON.stringify(models)).not.toContain('Secret')
  })

  it('find_products marks products that already have try-on', async () => {
    const client = await connect()
    const found = parse(await client.callTool({ name: 'find_products', arguments: { query: 'sun' } }))
    expect(found.products.map((p) => [p.productId, p.hasTryOn])).toEqual([
      ['gid://shopify/Product/1', true],
      ['gid://shopify/Product/2', false],
    ])
  })

  it('get_preview_link signs a link for a mapped product only', async () => {
    const client = await connect()
    const link = parse(await client.callTool({ name: 'get_preview_link', arguments: { productId: '1' } }))
    const url = new URL(link.previewUrl)
    expect(url.searchParams.get('shop')).toBe(SHOP)
    expect(url.searchParams.get('src')).toBe('preview')
    expect(url.searchParams.get('pt')).toMatch(/^\d+\./)
    const missing = await client.callTool({ name: 'get_preview_link', arguments: { productId: '2' } })
    expect(missing.isError).toBe(true)
  })

  it('map_model_to_product goes through the admin action', async () => {
    const client = await connect()
    const res = await client.callTool({ name: 'map_model_to_product', arguments: { productId: '2', modelId: 'asset-1', variantIds: ['gid://shopify/ProductVariant/7'] } })
    expect(res.isError).toBeFalsy()
    expect(state.productActionCalls).toEqual([{
      shop: SHOP,
      intent: 'map',
      productId: 'gid://shopify/Product/2',
      modelAssetId: 'asset-1',
      variantIds: '["gid://shopify/ProductVariant/7"]',
    }])
  })

  it('passes the plan limit refusal back with the pricing link', async () => {
    state.productActionResult = { error: "You've reached your plan's product limit. Upgrade to add try-on to more products." }
    const client = await connect()
    const res = await client.callTool({ name: 'map_model_to_product', arguments: { productId: '2', modelId: 'asset-1' } })
    expect(res.isError).toBe(true)
    expect(parse(res)).toMatchObject({ error: expect.stringContaining('product limit'), pricingUrl: expect.stringContaining('pricing_plans') })
  })

  it('remove_tryon_from_product refuses a product without try-on', async () => {
    const client = await connect()
    expect((await client.callTool({ name: 'remove_tryon_from_product', arguments: { productId: '2' } })).isError).toBe(true)
    expect((await client.callTool({ name: 'remove_tryon_from_product', arguments: { productId: '1' } })).isError).toBeFalsy()
    expect(state.productActionCalls.at(-1)).toMatchObject({ intent: 'unmap', productId: 'gid://shopify/Product/1' })
  })

  it('set_model_size validates the range and the shop', async () => {
    const client = await connect()
    expect(parse(await client.callTool({ name: 'set_model_size', arguments: { modelId: 'asset-1', size: 1.23 } }))).toEqual({ modelId: 'asset-1', size: 1.25 })
    expect((await client.callTool({ name: 'set_model_size', arguments: { modelId: 'asset-1', size: 9 } })).isError).toBe(true)
    expect((await client.callTool({ name: 'set_model_size', arguments: { modelId: 'asset-9', size: 1 } })).isError).toBe(true)
    expect(state.assets.find((a) => a.id === 'asset-9').sizeMultiplier).toBe(1)
  })

  it('start_ai_model picks the first four photos and respects the limits', async () => {
    const client = await connect()
    const started = parse(await client.callTool({ name: 'start_ai_model', arguments: { productId: '1' } }))
    expect(started).toMatchObject({ generationId: 'gen-1', status: 'queued' })
    expect(state.generateCalls[0]).toMatchObject({ shop: SHOP, planName: 'Starter', productId: 'gid://shopify/Product/1' })
    expect(state.generateCalls[0].imageIds).toHaveLength(4)

    state.assertError = Object.assign(new Error('cap'), { code: 'DAILY_LIMIT' })
    const refused = await client.callTool({ name: 'start_ai_model', arguments: { productId: '1' } })
    expect(refused.isError).toBe(true)
    expect(parse(refused)).toMatchObject({ code: 'DAILY_LIMIT', error: expect.stringContaining('today') })
    expect(state.generateCalls).toHaveLength(1)
  })

  it('without an active plan, every tool but store status points to the plans', async () => {
    const client = await connect({ planActive: false })
    const status = parse(await client.callTool({ name: 'get_store_status', arguments: {} }))
    expect(status.assistantAccess).toMatch(/comes with an AR Try-on plan/)
    for (const [name, args] of [
      ['list_tryon_products', {}],
      ['find_products', {}],
      ['map_model_to_product', { productId: '2', modelId: 'asset-1' }],
      ['start_ai_model', { productId: '1' }],
    ]) {
      const res = await client.callTool({ name, arguments: args })
      expect(res.isError, name).toBe(true)
      expect(parse(res), name).toMatchObject({ code: 'NO_PLAN', pricingUrl: expect.stringContaining('pricing_plans') })
    }
    expect(state.productActionCalls).toHaveLength(0)
    expect(state.generateCalls).toHaveLength(0)
  })

  it('treats a missing plan flag as no plan (fails closed)', async () => {
    const server = buildMcpServer({ shop: SHOP, admin: fakeAdmin(), engineUrl: 'https://x' })
    const [c, sv] = InMemoryTransport.createLinkedPair()
    await server.connect(sv)
    const client = new Client({ name: 't', version: '1' })
    await client.connect(c)
    expect((await client.callTool({ name: 'list_models', arguments: {} })).isError).toBe(true)
  })

  it('an unexpected failure becomes a plain tool error', async () => {
    state.assertError = new Error('database down')
    const client = await connect()
    const res = await client.callTool({ name: 'start_ai_model', arguments: { productId: '1' } })
    expect(res.isError).toBe(true)
    expect(parse(res).error).toBe('Something went wrong. Try again.')
  })
})
