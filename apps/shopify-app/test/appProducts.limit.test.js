import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'

const tag = randomUUID().slice(0, 8)
const shop = `limit-${tag}.myshopify.com`

const hoisted = vi.hoisted(() => ({ plan: 'Starter', billingLookups: 0 }))
const admin = {
  graphql: async () => {
    hoisted.billingLookups += 1
    return new Response(
      JSON.stringify({
        data: {
          currentAppInstallation: {
            activeSubscriptions: hoisted.plan
              ? [{ name: hoisted.plan, status: 'ACTIVE' }]
              : [],
          },
        },
      }),
    )
  },
}
// Fake the Admin GraphQL response itself (rather than mocking
// getActivePlanName) so that requireActivePlanForLoader -- which calls
// getActivePlanName via an in-module reference, not through the mocked
// export -- sees the same plan as the action's own call does.
vi.mock('../app/shopify.server.js', () => ({
  authenticate: {
    admin: async () => ({
      session: { shop },
      admin,
    }),
  },
}))

const prisma = (await import('../app/db.server.js')).default
const { loader } = await import('../app/routes/app._index.jsx')
const { handleProductAction } = await import('../app/productActions.server.js')

async function seedAsset() {
  const a = await prisma.modelAsset.create({
    data: { shop, storageRef: `${tag}/m.glb`, fitMetadata: { version: 'eyewear-v1' } },
  })
  return a.id
}
function mapForm(productId, modelAssetId) {
  const fd = new FormData()
  fd.set('intent', 'map')
  fd.set('productId', productId)
  fd.set('modelAssetId', modelAssetId)
  return new Request('https://x/app/products', { method: 'POST', body: fd })
}

const map = (productId, modelAssetId) => handleProductAction({
  request: mapForm(productId, modelAssetId),
  admin,
  shop,
})

// Each case controls its own mapping count, so clear mappings first. Assets
// persist (harmless, referenced by id) and are removed in afterAll.
beforeEach(async () => {
  hoisted.billingLookups = 0
  await prisma.productMapping.deleteMany({ where: { shop } })
})

afterAll(async () => {
  await prisma.productMapping.deleteMany({ where: { shop } })
  await prisma.modelAsset.deleteMany({ where: { shop } })
  await prisma.shopSubscription.deleteMany({ where: { shop } })
})

describe('map action tier limit', () => {
  it('allows changing an existing mapping when Starter usage is at the limit', async () => {
    hoisted.plan = 'Starter'
    const firstAssetId = await seedAsset()
    const replacementAssetId = await seedAsset()
    const productId = `gid://shopify/Product/${tag}-existing-at-limit`
    await prisma.productMapping.create({
      data: { shop, productId, modelAssetId: firstAssetId },
    })

    const result = await map(productId, replacementAssetId)

    expect(result.mapped).toBe(true)
    expect(await prisma.productMapping.findUnique({
      where: { shop_productId: { shop, productId } },
    })).toMatchObject({ modelAssetId: replacementAssetId })
  })

  it('allows a new product on Pro (unlimited)', async () => {
    hoisted.plan = 'Pro'
    const assetId = await seedAsset()
    const res = await map(`gid://shopify/Product/${tag}-pro`, assetId)
    expect(res.mapped).toBe(true)
  })

  // No subscription is the Preview tier: ONE product, and re-mapping the one
  // it already has is not a new product.
  it('lets an unpaid shop map one product, re-map it, but not add a second', async () => {
    hoisted.plan = null
    const assetId = await seedAsset()
    const first = `gid://shopify/Product/${tag}-existing`
    expect((await map(first, assetId)).mapped).toBe(true)
    expect((await map(first, assetId)).mapped).toBe(true)
    const second = await map(`gid://shopify/Product/${tag}-second`, assetId)
    expect(second.error).toMatch(/product limit/i)
  })
})

describe('products loader subscription gate', () => {
  it('loads normally with an active subscription', async () => {
    hoisted.plan = 'Starter'
    const result = await loader({ request: new Request('https://x/app') })
    expect(result).toHaveProperty('assets')
    expect(result).toHaveProperty('mappings')
    expect(hoisted.billingLookups).toBe(1)
  })

  it('does NOT redirect, and loads the workspace on the Preview tier, when there is no active subscription', async () => {
    hoisted.plan = null
    // Throwing redirect('/app') here looped forever (/app/products -> /app ->
    // /app...), rendering a dead, control-less page (App Store rejection Ref
    // 127328). An unpaid shop now gets its real workspace on the Preview tier.
    const result = await loader({ request: new Request('https://x/app') })
    expect(result).toHaveProperty('assets')
    expect(result).toHaveProperty('mappings')
    expect(result.paid).toBe(false)
    expect(result.usage).toMatchObject({ planName: 'Preview', limit: 1 })
    expect(typeof result.pricingUrl).toBe('string')
    expect(hoisted.billingLookups).toBe(1)
  })
})
