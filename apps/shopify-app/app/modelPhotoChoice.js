// Chooses the 3 or 4 product photos a 3D model is built from when nobody picks
// them by hand (Create in bulk). Kept free of server imports so it is testable
// and usable anywhere.

const MIN = 3
const MAX = 4

/**
 * @param {{id: string, url: string}[]} images the product's photos, in gallery order
 * @param {string[]} [variantImageIds] photos assigned to a variant. A second one
 *   in the gallery starts another colour, whose photos must not be mixed in.
 * @returns {{id: string, url: string}[]} 3 or 4 photos, or [] when there are too few
 */
export function chooseModelPhotos(images, variantImageIds = []) {
  const seen = new Set()
  const unique = images.filter((image) => {
    const key = String(image.url).split('?')[0]
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (unique.length < MIN) return []

  const owned = new Set(variantImageIds)
  const oneColour = []
  let ownedSeen = 0
  for (const image of unique) {
    if (owned.has(image.id) && ++ownedSeen > 1) break
    oneColour.push(image)
  }
  return (oneColour.length >= MIN ? oneColour : unique).slice(0, MAX)
}
