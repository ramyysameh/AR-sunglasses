import { describe, it, expect } from 'vitest'
import { pickVariant } from '../app/engraveVariant.server.js'

const v = (n, back, size, availableForSale = true) => ({
  id: `gid://shopify/ProductVariant/${n}`,
  availableForSale,
  selectedOptions: [{ name: 'Back', value: back }, { name: 'Size', value: size }],
})
const variants = [v(1, 'Blank', '30'), v(2, 'Engraved', '30'), v(3, 'Blank', '40'), v(4, 'Engraved', '40', false)]
const template = { backOptionName: 'Back', backEngravedValue: 'Engraved', backBlankValue: 'Blank' }
const id = (n) => `gid://shopify/ProductVariant/${n}`

describe('pickVariant', () => {
  it('switches Blank/30 to Engraved/30 when the back is engraved', () => {
    expect(pickVariant({ variants, currentVariantId: id(1), wantBackEngraved: true, template })).toBe(id(2))
  })
  it('throws BACK_UNAVAILABLE when the engraved variant is not for sale (never the blank price)', () => {
    expect(() => pickVariant({ variants, currentVariantId: id(3), wantBackEngraved: true, template })).toThrow(
      expect.objectContaining({ code: 'BACK_UNAVAILABLE' }),
    )
  })
  it('throws BACK_UNAVAILABLE when the engraved variant does not exist', () => {
    expect(() => pickVariant({ variants: [v(1, 'Blank', '30')], currentVariantId: id(1), wantBackEngraved: true, template })).toThrow(
      expect.objectContaining({ code: 'BACK_UNAVAILABLE' }),
    )
  })
  it('throws BACK_UNAVAILABLE without a backOptionName when the back is engraved', () => {
    expect(() => pickVariant({ variants, currentVariantId: id(1), wantBackEngraved: true, template: {} })).toThrow(
      expect.objectContaining({ code: 'BACK_UNAVAILABLE' }),
    )
  })
  it('returns the current variant when the back is not engraved and there is no back option', () => {
    expect(pickVariant({ variants, currentVariantId: id(3), wantBackEngraved: false, template: {} })).toBe(id(3))
  })
  it('keeps the current variant when it already matches, and switches Engraved back to Blank', () => {
    expect(pickVariant({ variants, currentVariantId: id(1), wantBackEngraved: false, template })).toBe(id(1))
    expect(pickVariant({ variants, currentVariantId: id(2), wantBackEngraved: false, template })).toBe(id(1))
  })
})
