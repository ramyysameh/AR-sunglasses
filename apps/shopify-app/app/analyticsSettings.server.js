import { tagged } from './errors.server.js'
import { shopGidFor } from './generationActions.server.js'
import { pixelKey } from './tryonAnalytics.server.js'
import { forgetAvailable } from './storefrontCache.server.js'

/**
 * Switching try-on analytics on and off. On = our web pixel is connected to
 * the store (needs the optional scopes write_pixels and read_customer_events)
 * and ShopSetting.analyticsSince is set; the events endpoint checks the latter.
 */

export const ANALYTICS_SCOPES = ['write_pixels', 'read_customer_events']

const APP_PIXEL = `#graphql
  query AppPixel { webPixel { id } }`
const PIXEL_CREATE = `#graphql
  mutation PixelCreate($webPixel: WebPixelInput!) {
    webPixelCreate(webPixel: $webPixel) { userErrors { field message } webPixel { id } }
  }`
const PIXEL_UPDATE = `#graphql
  mutation PixelUpdate($id: ID!, $webPixel: WebPixelInput!) {
    webPixelUpdate(id: $id, webPixel: $webPixel) { userErrors { field message } webPixel { id } }
  }`
const PIXEL_DELETE = `#graphql
  mutation PixelDelete($id: ID!) {
    webPixelDelete(id: $id) { userErrors { field message } deletedWebPixelId }
  }`

const isDenied = (errors) => Array.isArray(errors) && errors.some((error) => error?.extensions?.code === 'ACCESS_DENIED')

// The client throws on GraphQL errors, but not in every version and shape.
async function ask(admin, query, variables) {
  let body
  try {
    body = await (await admin.graphql(query, variables ? { variables } : undefined)).json()
  } catch (error) {
    if (isDenied(error?.body?.errors?.graphQLErrors) || /access denied/i.test(error?.message ?? '')) {
      throw tagged('NO_PERMISSION', error.message)
    }
    throw error
  }
  if (isDenied(body?.errors)) throw tagged('NO_PERMISSION', 'access denied')
  if (!body?.data) throw new Error(body?.errors?.[0]?.message ?? 'pixel request failed')
  return body.data
}

// A store without our pixel gets an error here, not an empty answer.
async function findPixel(admin) {
  try {
    return (await ask(admin, APP_PIXEL)).webPixel?.id ?? null
  } catch (error) {
    if (/no web pixel was found/i.test(error?.message ?? '')) return null
    throw error
  }
}

/** connected | missing (never made, removed, or permission withdrawn) | unknown (Shopify did not answer). */
export async function pixelState(admin) {
  try {
    return (await findPixel(admin)) ? 'connected' : 'missing'
  } catch (error) {
    if (error?.code === 'NO_PERMISSION') return 'missing'
    console.error('analytics: pixel lookup failed', error)
    return 'unknown'
  }
}

async function save(db, shop, data) {
  const row = await db.shopSetting.upsert({ where: { shop }, create: { shop, ...data }, update: data })
  await forgetAvailable(shop)
  return row
}

export async function readSettings(db, shop) {
  const row = await db.shopSetting.findUnique({
    where: { shop }, select: { analyticsSince: true, googleEvents: true, shopGid: true },
  })
  return { analyticsSince: row?.analyticsSince ?? null, googleEvents: row?.googleEvents === true, shopGid: row?.shopGid ?? null }
}

export async function turnOn({ db, admin, shop, now = new Date() }) {
  const shopGid = await shopGidFor(admin)
  const webPixel = { settings: JSON.stringify({ shop, key: pixelKey(shop) }) }
  const id = await findPixel(admin)
  const result = id
    ? (await ask(admin, PIXEL_UPDATE, { id, webPixel })).webPixelUpdate
    : (await ask(admin, PIXEL_CREATE, { webPixel })).webPixelCreate
  if (result?.userErrors?.length || !result?.webPixel) {
    throw new Error(result?.userErrors?.[0]?.message ?? 'Shopify did not connect the pixel')
  }
  const { analyticsSince } = await readSettings(db, shop)
  await save(db, shop, { shopGid, analyticsSince: analyticsSince ?? now })
}

/** Counting stops with the setting; removing the pixel after it is tidying up. */
export async function turnOff({ db, admin, shop }) {
  await save(db, shop, { analyticsSince: null })
  try {
    const id = await findPixel(admin)
    if (id) await ask(admin, PIXEL_DELETE, { id })
  } catch (error) {
    console.error('analytics: pixel not removed', shop, error)
  }
}

export const setGoogleEvents = (db, shop, on) => save(db, shop, { googleEvents: on === true })

/** What the storefront script may do in this store, null when unreadable. Never throws: try-on itself must not depend on it. */
export async function storefrontFlags(db, shop) {
  try {
    const { analyticsSince, googleEvents } = await readSettings(db, shop)
    return { ...(analyticsSince ? { analytics: true } : {}), ...(googleEvents ? { google: true } : {}) }
  } catch (error) {
    console.error('analytics: storefront flags failed', error)
    return null
  }
}
