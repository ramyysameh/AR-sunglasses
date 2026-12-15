import { describe, it, expect } from 'vitest'
import {
  publishMapping,
  publishMappings,
  unpublishMapping,
  TRYON_NAMESPACE,
  TRYON_KEY,
  VARIANTS_KEY,
} from '../app/tryonMetafield.server.js'

// A stub Admin client that records every call and replies with the payloads the
// test hands it, one per call.
function stubAdmin(...responses) {
  const calls = []
  let i = 0
  return {
    calls,
    graphql: async (query, opts) => {
      calls.push({ query, variables: opts?.variables })
      const body = responses[Math.min(i++, responses.length - 1)] ?? {}
      return new Response(JSON.stringify(body))
    },
  }
}

const ok = (field) => ({ data: { [field]: { userErrors: [] } } })

describe('publishMappings', () => {
  it('sets the app-owned boolean metafield on each product', async () => {
    const admin = stubAdmin(ok('metafieldsSet'))
    await publishMapping(admin, 'gid://shopify/Product/1')

    expect(admin.calls).toHaveLength(1)
    expect(admin.calls[0].variables.metafields).toEqual([
      {
        ownerId: 'gid://shopify/Product/1',
        namespace: TRYON_NAMESPACE,
        key: TRYON_KEY,
        type: 'boolean',
        value: 'true',
      },
    ])
  })

  it('makes no call for an empty list', async () => {
    const admin = stubAdmin(ok('metafieldsSet'))
    await publishMappings(admin, [])
    expect(admin.calls).toHaveLength(0)
  })

  it('de-duplicates product ids', async () => {
    const admin = stubAdmin(ok('metafieldsSet'))
    await publishMappings(admin, ['gid://shopify/Product/1', 'gid://shopify/Product/1'])
    expect(admin.calls[0].variables.metafields).toHaveLength(1)
  })

  // metafieldsSet caps at 25 per call, so the backfill must not hand Shopify a
  // shop's whole mapping list in one mutation.
  it('batches in groups of 25', async () => {
    const admin = stubAdmin(ok('metafieldsSet'))
    const ids = Array.from({ length: 26 }, (_, n) => `gid://shopify/Product/${n}`)
    await publishMappings(admin, ids)

    expect(admin.calls).toHaveLength(2)
    expect(admin.calls[0].variables.metafields).toHaveLength(25)
    expect(admin.calls[1].variables.metafields).toHaveLength(1)
  })

  it('throws a tagged error on userErrors', async () => {
    const admin = stubAdmin({ data: { metafieldsSet: { userErrors: [{ message: 'nope' }] } } })
    await expect(publishMapping(admin, 'gid://shopify/Product/1')).rejects.toMatchObject({
      code: 'METAFIELD_SET_FAILED',
      message: 'nope',
    })
  })

  it('throws on a top-level GraphQL error too', async () => {
    const admin = stubAdmin({ errors: [{ message: 'Throttled' }] })
    await expect(publishMapping(admin, 'gid://shopify/Product/1')).rejects.toMatchObject({
      code: 'METAFIELD_SET_FAILED',
    })
  })
})

describe('publishMappings with a variant scope', () => {
  const variant = (n) => `gid://shopify/ProductVariant/${n}`

  it('publishes the scope as numeric ids next to the enabled flag', async () => {
    const admin = stubAdmin(ok('metafieldsSet'))
    await publishMapping(admin, 'gid://shopify/Product/1', [variant(11), variant(12)])

    expect(admin.calls[0].variables.metafields).toEqual([
      { ownerId: 'gid://shopify/Product/1', namespace: TRYON_NAMESPACE, key: TRYON_KEY, type: 'boolean', value: 'true' },
      { ownerId: 'gid://shopify/Product/1', namespace: TRYON_NAMESPACE, key: VARIANTS_KEY, type: 'json', value: '["11","12"]' },
    ])
  })

  // Every variant again: the scope must be cleared, not left behind.
  it('publishes an empty list for every variant', async () => {
    const admin = stubAdmin(ok('metafieldsSet'))
    await publishMappings(admin, [{ productId: 'gid://shopify/Product/1', variantIds: [] }])
    expect(admin.calls[0].variables.metafields[1]).toMatchObject({ key: VARIANTS_KEY, value: '[]' })
  })

  // Callers that only know the product id (AI auto-map, recovery) must not
  // wipe a scope they never loaded.
  it('leaves the scope alone when given only a product id', async () => {
    const admin = stubAdmin(ok('metafieldsSet'))
    await publishMapping(admin, 'gid://shopify/Product/1')
    expect(admin.calls[0].variables.metafields.map((m) => m.key)).toEqual([TRYON_KEY])
  })

  it('batches by metafield, not by product', async () => {
    const admin = stubAdmin(ok('metafieldsSet'))
    const items = Array.from({ length: 13 }, (_, n) => ({ productId: `gid://shopify/Product/${n}`, variantIds: [] }))
    await publishMappings(admin, items)
    expect(admin.calls.map((c) => c.variables.metafields.length)).toEqual([25, 1])
  })
})

describe('unpublishMapping', () => {
  it('deletes by owner, namespace and key', async () => {
    const admin = stubAdmin(ok('metafieldsDelete'))
    await unpublishMapping(admin, 'gid://shopify/Product/7')

    expect(admin.calls[0].variables.metafields).toEqual([
      { ownerId: 'gid://shopify/Product/7', namespace: TRYON_NAMESPACE, key: TRYON_KEY },
      { ownerId: 'gid://shopify/Product/7', namespace: TRYON_NAMESPACE, key: VARIANTS_KEY },
    ])
  })

  // Unmapping a product the merchant already deleted must not fail: the end
  // state we want (no metafield) is the state we are in.
  it('treats an already-missing metafield as success', async () => {
    const admin = stubAdmin({
      data: { metafieldsDelete: { userErrors: [{ message: 'Metafield does not exist.' }] } },
    })
    await expect(unpublishMapping(admin, 'gid://shopify/Product/7')).resolves.toBeUndefined()
  })

  it('still throws on a real failure', async () => {
    const admin = stubAdmin({
      data: { metafieldsDelete: { userErrors: [{ message: 'Throttled' }] } },
    })
    await expect(unpublishMapping(admin, 'gid://shopify/Product/7')).rejects.toMatchObject({
      code: 'METAFIELD_DELETE_FAILED',
    })
  })
})

describe('namespace', () => {
  // The Liquid block reads block.settings.product.metafields["$app:tryon"].enabled.
  // If either half moves, the storefront gate silently stops matching.
  it('matches the reserved prefix the theme block reads', () => {
    expect(TRYON_NAMESPACE).toBe('$app:tryon')
    expect(TRYON_KEY).toBe('enabled')
    expect(VARIANTS_KEY).toBe('variants')
  })
})
