// Turns Shopify's storefront events into the reports /api/tryon-events takes.
// Only the event, Shopify's browser id and product numbers leave the page: no
// name, email, address, amount or order.

const productOf = (variant) => variant?.product?.id
const numbers = (ids) => [...new Set(ids.filter(Boolean).map((id) => String(id).split('/').pop()))].slice(0, 50)

const READERS = {
  // Published by the try-on button (tryon-button/snippets/tryon_core.liquid).
  'ar_tryon:shown': (event) => ['shown', [event.customData?.productId]],
  'ar_tryon:opened': (event) => ['opened', [event.customData?.productId]],
  product_added_to_cart: (event) => ['cart', [productOf(event.data?.cartLine?.merchandise)]],
  checkout_completed: (event) => ['purchase', (event.data?.checkout?.lineItems ?? []).map((line) => productOf(line.variant))],
}

export const EVENT_NAMES = Object.keys(READERS)

/** The report for one event, or null when there is nothing to count. */
export function reportFor(event, settings) {
  const read = READERS[event?.name]
  if (!read || !event.clientId || !settings?.shop || !settings?.key) return null
  const [name, ids] = read(event)
  const productIds = numbers(ids)
  if (productIds.length === 0) return null
  return { shop: settings.shop, key: settings.key, event: name, clientId: event.clientId, productIds }
}
