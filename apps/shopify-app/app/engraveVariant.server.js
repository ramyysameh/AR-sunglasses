import { tagged } from './errors.server.js'

/**
 * Picks the Shopify variant for an engraving order. Back engraving is a product
 * option (template.backOptionName) whose engraved value costs extra.
 *
 * Anti-goal: never silently fall back to the blank (cheaper) variant when the
 * shopper wants the back engraved - throw BACK_UNAVAILABLE instead.
 *
 * @param {{ variants: Array<{id:string, availableForSale:boolean, selectedOptions:{name:string,value:string}[]}>,
 *   currentVariantId: string, wantBackEngraved: boolean,
 *   template: { backOptionName?: string|null, backEngravedValue?: string, backBlankValue?: string } }} args
 * @returns {string} variant GID
 */
export function pickVariant({ variants, currentVariantId, wantBackEngraved, template }) {
  const optionName = template?.backOptionName
  if (!optionName) {
    if (wantBackEngraved) throw tagged('BACK_UNAVAILABLE', 'product has no back-engraving option')
    return currentVariantId
  }
  const current = variants.find((v) => v.id === currentVariantId)
  if (!current) throw tagged('VARIANT_NOT_FOUND', 'current variant is not on this product')

  const target = wantBackEngraved ? template.backEngravedValue : template.backBlankValue
  const optionOf = (v, name) => v.selectedOptions.find((o) => o.name === name)?.value
  if (optionOf(current, optionName) === target && current.availableForSale) return current.id

  const others = current.selectedOptions.filter((o) => o.name !== optionName)
  const match = variants.find(
    (v) =>
      optionOf(v, optionName) === target &&
      v.selectedOptions.length === current.selectedOptions.length &&
      others.every((o) => optionOf(v, o.name) === o.value),
  )
  if (!match || !match.availableForSale) {
    throw tagged('BACK_UNAVAILABLE', 'the requested back option is not available for this variant')
  }
  return match.id
}
