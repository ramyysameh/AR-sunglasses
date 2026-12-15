import { afterAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import prisma from '../app/db.server.js'
import { handleProductAction } from '../app/productActions.server.js'

describe('handleProductAction', () => {
  it('rejects an unknown intent with the existing response contract', async () => {
    const request = new Request('https://app.test/app/products', {
      method: 'POST',
      body: new URLSearchParams({ intent: 'unknown' }),
    })

    const admin = {
      graphql: async () => new Response(JSON.stringify({
        data: {
          currentAppInstallation: {
            activeSubscriptions: [{ name: 'Pro', status: 'ACTIVE' }],
          },
        },
      })),
    }
    const response = await handleProductAction({ request, admin, shop: 'shop.test' })

    expect(response).toEqual({ error: 'Unknown action.' })
  })
})

describe('handleProductAction mark-fit-reviewed', () => {
  const shop = `review-${randomUUID().slice(0, 8)}.myshopify.com`
  const admin = {
    graphql: async () => new Response(JSON.stringify({
      data: { currentAppInstallation: { activeSubscriptions: [{ name: 'Pro', status: 'ACTIVE' }] } },
    })),
  }
  const post = (fields, forShop = shop) => handleProductAction({
    request: new Request('https://app.test/app', { method: 'POST', body: new URLSearchParams(fields) }),
    admin,
    shop: forShop,
  })
  afterAll(async () => {
    await prisma.modelAsset.deleteMany({ where: { shop } })
  })

  it('marks this shop\'s model reviewed from the Workspace', async () => {
    const asset = await prisma.modelAsset.create({
      data: { shop, storageRef: `${shop}/m.glb`, fitMetadata: {}, status: 'needs_manual' },
    })

    expect(await post({ intent: 'mark-fit-reviewed', modelAssetId: asset.id })).toEqual({ fitReviewed: true })
    expect((await prisma.modelAsset.findUnique({ where: { id: asset.id } })).fitReviewedAt).toBeInstanceOf(Date)
  })

  it('does not touch another shop\'s model', async () => {
    const asset = await prisma.modelAsset.create({
      data: { shop, storageRef: `${shop}/n.glb`, fitMetadata: {}, status: 'needs_manual' },
    })

    expect(await post({ intent: 'mark-fit-reviewed', modelAssetId: asset.id }, 'intruder.myshopify.com'))
      .toEqual({ error: 'That model no longer exists.' })
    expect((await prisma.modelAsset.findUnique({ where: { id: asset.id } })).fitReviewedAt).toBeNull()
  })
})

describe('handleProductAction variant scope', () => {
  const shop = `variants-${randomUUID().slice(0, 8)}.myshopify.com`
  const productId = 'gid://shopify/Product/9001'
  const v = (n) => `gid://shopify/ProductVariant/${n}`
  // Shopify stand-in: active plan, a product with variants 1-4, and a log of
  // every metafield write.
  const writes = []
  const admin = {
    graphql: async (query, opts) => {
      const json = (data) => new Response(JSON.stringify({ data }))
      if (query.includes('currentAppInstallation')) {
        return json({ currentAppInstallation: { activeSubscriptions: [{ name: 'Pro', status: 'ACTIVE' }] } })
      }
      if (query.includes('VariantScope')) {
        const ids = opts.variables.ids
        return json({
          product: { id: productId, variantsCount: { count: 4 } },
          nodes: ids.map((id) => ([v(1), v(2), v(3), v(4)].includes(id) ? { id, product: { id: productId } } : null)),
        })
      }
      if (query.includes('metafieldsSet')) {
        writes.push(opts.variables.metafields)
        return json({ metafieldsSet: { userErrors: [] } })
      }
      return json({})
    },
  }
  const post = (fields) => handleProductAction({
    request: new Request('https://app.test/app', { method: 'POST', body: new URLSearchParams(fields) }),
    admin,
    shop,
  })
  const stored = () => prisma.productMapping.findUnique({ where: { shop_productId: { shop, productId } } })
  const published = () => writes.at(-1).find((m) => m.key === 'variants')?.value

  afterAll(async () => {
    await prisma.productMapping.deleteMany({ where: { shop } })
    await prisma.modelAsset.deleteMany({ where: { shop } })
  })

  it('stores and publishes only the variants picked in Add try-on', async () => {
    const asset = await prisma.modelAsset.create({ data: { shop, storageRef: `${shop}/a.glb`, fitMetadata: {}, status: 'ready' } })
    const result = await post({
      intent: 'map', productId, modelAssetId: asset.id, variantIds: JSON.stringify([v(1), v(99)]),
    })

    expect(result).toEqual({ mapped: true })
    expect((await stored()).variantIds).toEqual([v(1)])
    expect(published()).toBe('["1"]')
  })

  it('keeps the scope when only the model changes', async () => {
    const other = await prisma.modelAsset.create({ data: { shop, storageRef: `${shop}/b.glb`, fitMetadata: {}, status: 'ready' } })
    expect(await post({ intent: 'map', productId, modelAssetId: other.id })).toEqual({ mapped: true })

    const mapping = await stored()
    expect(mapping.modelAssetId).toBe(other.id)
    expect(mapping.variantIds).toEqual([v(1)])
    expect(published()).toBe('["1"]')
  })

  it('changes the variants of a product that already has try-on', async () => {
    const result = await post({ intent: 'set-variants', productId, variantIds: JSON.stringify([v(2), v(3)]) })

    expect(result).toEqual({ variantsUpdated: true, productId, variantIds: [v(2), v(3)] })
    expect((await stored()).variantIds).toEqual([v(2), v(3)])
    expect(published()).toBe('["2","3"]')
  })

  it('puts try-on back on every variant when the whole product is picked', async () => {
    const result = await post({ intent: 'set-variants', productId, variantIds: JSON.stringify([v(1), v(2), v(3), v(4)]) })

    expect(result).toMatchObject({ variantsUpdated: true, variantIds: [] })
    expect((await stored()).variantIds).toEqual([])
    expect(published()).toBe('[]')
  })

  it('refuses variants that are not on the product and changes nothing', async () => {
    const before = writes.length
    const result = await post({ intent: 'set-variants', productId, variantIds: JSON.stringify([v(77)]) })

    expect(result).toHaveProperty('error')
    expect(writes).toHaveLength(before)
    expect((await stored()).variantIds).toEqual([])
  })

  it('refuses set-variants for a product without try-on', async () => {
    const result = await post({ intent: 'set-variants', productId: 'gid://shopify/Product/404', variantIds: '[]' })
    expect(result).toEqual({ error: "This product doesn't have try-on any more." })
  })
})
