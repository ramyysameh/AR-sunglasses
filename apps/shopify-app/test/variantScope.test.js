import { describe, expect, it } from 'vitest'
import {
  parseVariantIdsField,
  pickedVariantIds,
  pickerSelection,
  productIdQuery,
  toVariantScope,
  variantNumericId,
  variantScopeLabel,
} from '../app/variantScope.js'
import { resolveVariantScope } from '../app/productVariants.server.js'

const v = (n) => `gid://shopify/ProductVariant/${n}`
const PRODUCT = 'gid://shopify/Product/9'

describe('toVariantScope', () => {
  it('keeps a real subset', () => {
    expect(toVariantScope([v(1), v(2)], 4)).toEqual([v(1), v(2)])
  })
  it('collapses the whole product to every variant ([])', () => {
    expect(toVariantScope([v(1), v(2), v(3), v(4)], 4)).toEqual([])
  })
  it('treats nothing ticked as the whole product', () => {
    expect(toVariantScope([], 4)).toEqual([])
    expect(toVariantScope(undefined, 4)).toEqual([])
  })
  it('drops duplicates and anything that is not a variant GID', () => {
    expect(toVariantScope([v(1), v(1), 'gid://shopify/Product/1', 'x', null], 4)).toEqual([v(1)])
  })
})

describe('parseVariantIdsField', () => {
  it('is null when the form has no field (Change model keeps the scope)', () => {
    expect(parseVariantIdsField(null)).toBeNull()
  })
  it('reads a JSON array of GIDs and ignores junk', () => {
    expect(parseVariantIdsField(JSON.stringify([v(1), 'nope']))).toEqual([v(1)])
    expect(parseVariantIdsField('not json')).toEqual([])
    expect(parseVariantIdsField('')).toEqual([])
  })
})

describe('labels and picker helpers', () => {
  it('labels a narrowed product and stays quiet for every variant', () => {
    expect(variantScopeLabel([v(1)], 4)).toBe('1 of 4 variants')
    expect(variantScopeLabel([], 4)).toBeNull()
    expect(variantScopeLabel([v(1), v(2)], null)).toBe('2 variants')
  })
  it('opens the picker with the scope ticked', () => {
    expect(pickerSelection(PRODUCT, [v(1)])).toEqual({ id: PRODUCT, variants: [{ id: v(1) }] })
    expect(pickerSelection(PRODUCT, [])).toEqual({ id: PRODUCT })
  })
  it('reads ticked variants back and builds the id filter', () => {
    expect(pickedVariantIds({ variants: [{ id: v(1) }, { id: 'bad' }] })).toEqual([v(1)])
    expect(productIdQuery(PRODUCT)).toBe('id:9')
    expect(variantNumericId(v(42))).toBe('42')
  })
})

describe('resolveVariantScope', () => {
  const admin = (data) => ({
    calls: 0,
    async graphql() {
      this.calls += 1
      return new Response(JSON.stringify({ data }))
    },
  })

  it('needs no lookup for the whole product', async () => {
    const client = admin({})
    expect(await resolveVariantScope(client, PRODUCT, [])).toEqual({ variantIds: [] })
    expect(client.calls).toBe(0)
  })

  it('keeps only variants of this product', async () => {
    const client = admin({
      product: { id: PRODUCT, variantsCount: { count: 4 } },
      nodes: [
        { id: v(1), product: { id: PRODUCT } },
        { id: v(2), product: { id: 'gid://shopify/Product/other' } },
        null,
      ],
    })
    expect(await resolveVariantScope(client, PRODUCT, [v(1), v(2), v(3)])).toEqual({ variantIds: [v(1)] })
  })

  it('stores every variant when all of them were picked', async () => {
    const client = admin({
      product: { id: PRODUCT, variantsCount: { count: 2 } },
      nodes: [{ id: v(1), product: { id: PRODUCT } }, { id: v(2), product: { id: PRODUCT } }],
    })
    expect(await resolveVariantScope(client, PRODUCT, [v(1), v(2)])).toEqual({ variantIds: [] })
  })

  it('refuses a selection with none of this product\'s variants', async () => {
    const client = admin({ product: { id: PRODUCT, variantsCount: { count: 2 } }, nodes: [null] })
    expect(await resolveVariantScope(client, PRODUCT, [v(5)])).toHaveProperty('error')
  })

  it('refuses a product that is gone', async () => {
    const client = admin({ product: null, nodes: [] })
    expect(await resolveVariantScope(client, PRODUCT, [v(1)])).toHaveProperty('error')
  })
})
