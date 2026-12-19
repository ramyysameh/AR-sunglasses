import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'

const tag = randomUUID().slice(0, 8)
const shop = `home-${tag}.myshopify.com`
const billingState = vi.hoisted(() => ({ lookups: 0, subs: [{ name: 'Pro', status: 'ACTIVE' }] }))
const productsState = vi.hoisted(() => ({ products: new Map() }))

vi.mock('../app/shopify.server.js', () => ({
  authenticate: {
    admin: async () => ({
      session: { shop },
      admin: {
        graphql: async () => {
          billingState.lookups += 1
          return new Response(JSON.stringify({
            data: { currentAppInstallation: { activeSubscriptions: billingState.subs } },
          }))
        },
      },
    }),
  },
}))
vi.mock('../app/tryonMetafield.server.js', () => ({
  publishMappings: async () => {},
}))
vi.mock('../app/products.server.js', () => ({ fetchProductsByIds: async () => productsState.products }))

const prisma = (await import('../app/db.server.js')).default
const { loader } = await import('../app/routes/app._index.jsx')

beforeEach(async () => {
  billingState.lookups = 0
  billingState.subs = [{ name: 'Pro', status: 'ACTIVE' }]
  productsState.products = new Map()
  await prisma.productMapping.deleteMany({ where: { shop } })
  await prisma.modelAsset.deleteMany({ where: { shop } })
})
afterAll(async () => {
  await prisma.productMapping.deleteMany({ where: { shop } })
  await prisma.modelAsset.deleteMany({ where: { shop } })
  await prisma.shopSubscription.deleteMany({ where: { shop } })
})

describe('app._index workspace loader', () => {
  it('performs one billing lookup for an active-plan request', async () => {
    await loader({ request: new Request('https://x/app') })
    expect(billingState.lookups).toBe(1)
  })

  it('loads workspace with existing mappings for an unpaid shop', async () => {
    billingState.subs = []
    const asset = await prisma.modelAsset.create({ data: { shop, storageRef: `${tag}/unpaid.glb`, fitMetadata: {} } })
    await prisma.productMapping.create({ data: { shop, productId: `gid://shopify/Product/${tag}-unpaid`, modelAssetId: asset.id } })

    const result = await loader({ request: new Request('https://x/app') })
    expect(result.paid).toBe(false)
    expect(result.mappings).toHaveLength(1)
    expect(result.usage).toMatchObject({ planName: 'Preview', used: 1, limit: 1 })
    expect(typeof result.pricingUrl).toBe('string')
  })

  it('returns assets, enriched mappings, and counts for the shop', async () => {
    const asset = await prisma.modelAsset.create({ data: { shop, storageRef: `${tag}/m.glb`, fitMetadata: {} } })
    await prisma.productMapping.create({ data: { shop, productId: `gid://shopify/Product/${tag}`, modelAssetId: asset.id } })

    const result = await loader({ request: new Request('https://x/app') })
    expect(result).toMatchObject({
      assets: [{ id: asset.id }],
      mappings: [{ product: null, modelAsset: { id: asset.id }, status: 'add-to-theme' }],
      counts: { all: 1, live: 0, needsAttention: 1 },
    })
  })

  it('reports plan usage and a theme link', async () => {
    const asset = await prisma.modelAsset.create({ data: { shop, storageRef: `${tag}/u.glb`, fitMetadata: {} } })
    await prisma.productMapping.create({ data: { shop, productId: `gid://shopify/Product/${tag}-u`, modelAssetId: asset.id } })

    const result = await loader({ request: new Request('https://x/app') })
    expect(result.usage).toMatchObject({ used: 1, unlimited: true })
    expect(result.themeUrl).toContain('addAppBlockId')
  })

  // Every product's theme link is the store-wide app embed deep link: one
  // switch in the theme editor turns try-on on for all mapped products.
  it('returns the store-wide app embed link as every product theme URL', async () => {
    const asset = await prisma.modelAsset.create({ data: { shop, storageRef: `${tag}/theme.glb`, fitMetadata: {} } })
    const productId = `gid://shopify/Product/${tag}-theme`
    await prisma.productMapping.create({ data: { shop, productId, modelAssetId: asset.id } })
    productsState.products = new Map([[productId, { id: productId, title: 'Lumen', handle: 'lumen' }]])

    const result = await loader({ request: new Request('https://x/app') })
    expect(result.mappings[0].themeUrl).toBe(
      `https://${shop}/admin/themes/current/editor?context=apps&activateAppId=be1db9d64c7c617dcd67f6add58f4824%2Ftryon_embed`,
    )
  })

  it('counts a product as live only once it has been seen working', async () => {
    const asset = await prisma.modelAsset.create({ data: { shop, storageRef: `${tag}/l.glb`, fitMetadata: {} } })
    const pid = `gid://shopify/Product/${tag}-l`
    await prisma.productMapping.create({ data: { shop, productId: pid, modelAssetId: asset.id } })
    expect((await loader({ request: new Request('https://x/app') })).counts.live).toBe(0)

    await prisma.productMapping.update({
      where: { shop_productId: { shop, productId: pid } },
      data: { lastSeenLiveAt: new Date() },
    })
    expect((await loader({ request: new Request('https://x/app') })).counts.live).toBe(1)
  })
})
