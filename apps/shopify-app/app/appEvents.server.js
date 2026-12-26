import { createHash } from 'node:crypto'
import { tagged } from './errors.server.js'

/**
 * Sends try-on events to Shopify's App Events API, so merchants can chart them
 * in Shopify Analytics. The events are declared in extensions/tryon-app-events;
 * names must match it exactly. Carries nothing about the shopper.
 */

const TOKEN_URL = 'https://api.shopify.com/auth/access_token'
const EVENTS_URL = 'https://api.shopify.com/app/2026-10/events'
const TIMEOUT_MS = 3000
// Shopify's answer carries no expiry; its docs say 60 minutes.
const TOKEN_LIFE_MS = 60 * 60_000

// The app's handle is the required prefix of a custom event name. Released
// names cannot be changed freely, so neither may this.
export const APP_HANDLE = 'ar-try-on-2'
const NAMES = { opened: 'tryon_opened', cart: 'tryon_added_to_cart', purchase: 'tryon_purchased' }

export const eventHandle = (event) => (NAMES[event] ? `${APP_HANDLE}.${NAMES[event]}` : null)

let cachedToken = null // { token, expiresAt }

/** Test seam. */
export function resetAppEventsToken() {
  cachedToken = null
}

const post = (fetchImpl, url, body, headers = {}) => fetchImpl(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'User-Agent': 'ar-try-on', ...headers },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(TIMEOUT_MS),
})

async function accessToken(fetchImpl) {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.token
  const res = await post(fetchImpl, TOKEN_URL, {
    // eslint-disable-next-line no-undef
    client_id: process.env.SHOPIFY_API_KEY,
    // eslint-disable-next-line no-undef
    client_secret: process.env.SHOPIFY_API_SECRET,
    grant_type: 'client_credentials',
  })
  if (!res.ok) throw tagged('APP_EVENTS_AUTH', `app events token request failed: ${res.status}`)
  const body = await res.json()
  if (!body?.access_token) throw tagged('APP_EVENTS_AUTH', 'app events token response is incomplete')
  cachedToken = { token: body.access_token, expiresAt: Date.now() + TOKEN_LIFE_MS }
  return cachedToken.token
}

/** True when Shopify took the event. Never throws: our own count is already saved. */
export async function sendTryonEvent({ shopGid, event, visitor, productId, now = new Date() }, { fetchImpl = fetch } = {}) {
  const handle = eventHandle(event)
  if (!handle || !shopGid) return false
  try {
    const token = await accessToken(fetchImpl)
    const res = await post(fetchImpl, EVENTS_URL, {
      shop_id: shopGid,
      event_handle: handle,
      timestamp: now.toISOString(),
      // Hashed again: Shopify should not get an id that could be matched to our rows.
      idempotency_key: createHash('sha256').update(`${shopGid}|${event}|${visitor}|${now.toISOString().slice(0, 10)}`).digest('hex').slice(0, 48),
      attributes: { product_id: productId.split('/').pop() },
    }, { Authorization: `Bearer ${token}` })
    if (res.status === 401) cachedToken = null
    if (!res.ok) throw tagged('APP_EVENTS_REJECTED', `app event rejected: ${res.status}`)
    return true
  } catch (error) {
    console.error('app events: not sent', handle, error?.message)
    return false
  }
}
