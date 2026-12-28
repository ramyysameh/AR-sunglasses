import { dangerouslyDeleteByTag, getCache } from '@vercel/functions'

// What product pages ask on every view, remembered so the database can sleep.
// Off Vercel, clearing does nothing and the memory is per process.

const BLOCK_SEEN_TTL_SECONDS = 24 * 60 * 60
const blockSeenKey = (shop) => `block-seen:${shop}`

export const availableTag = (shop) => `tryon-available:${shop}`

async function quietly(label, work, fallback) {
  try {
    return await work()
  } catch (error) {
    console.error(`storefront cache: ${label} failed`, error)
    return fallback
  }
}

/** Call after a write that changes what /api/tryon-available answers. Never throws. */
// Deleted, not marked stale: marking would hand the old answer to the next visitor.
export const forgetAvailable = (shop) =>
  quietly('clear', () => dangerouslyDeleteByTag(availableTag(shop)))

// Per store, not per product: one sighting makes the whole store live (tryonStatus.server.js).
export const wasBlockSeen = (shop) =>
  quietly('read', async () => (await getCache().get(blockSeenKey(shop))) === true, false)

export const rememberBlockSeen = (shop) =>
  quietly('write', () => getCache().set(blockSeenKey(shop), true, { ttl: BLOCK_SEEN_TTL_SECONDS }))

export const forgetBlockSeen = (shop) =>
  quietly('delete', () => getCache().delete(blockSeenKey(shop)))
