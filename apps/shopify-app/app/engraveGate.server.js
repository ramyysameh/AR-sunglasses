import { parseShopList } from './photoTryon.server.js'
import { tagged } from './errors.server.js'

/**
 * Custom engraving (per-shop feature): a shopper designs the engraving on a
 * product's disc/bar/plate and previews it. OFF for every shop not listed in
 * ENGRAVE_SHOPS (comma list, default empty). AI renders cost money, so the
 * limits here are enforced server-side; text-only previews are cheap and get
 * a looser per-shopper cap and no shop-wide cap.
 */

const ENGRAVE_SHOP_LIST = parseShopList(process.env.ENGRAVE_SHOPS ?? '')

export function engraveEnabled(shop, shops = ENGRAVE_SHOP_LIST) {
  return typeof shop === 'string' && shops.has(shop.toLowerCase())
}

const intFromEnv = (value, fallback) => {
  const n = Number.parseInt(value ?? '', 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

// perClient / perShop apply to AI renders; textPerClient to text-only previews.
export const ENGRAVE_LIMITS = {
  perClient: intFromEnv(process.env.ENGRAVE_PER_CLIENT_DAILY, 10),
  perShop: intFromEnv(process.env.ENGRAVE_PER_SHOP_DAILY, 300),
  textPerClient: intFromEnv(process.env.ENGRAVE_TEXT_PER_CLIENT_DAILY, 100),
}

const DAY_MS = 24 * 60 * 60 * 1000
const RETENTION_MS = 2 * DAY_MS

/**
 * Count `count` attempts of `kind` against the limits and record them, all or
 * nothing. Recorded BEFORE the paid call so parallel requests see each other;
 * the caller releases the ids if the call fails. Throws { code: 'LIMIT_CLIENT' }
 * or { code: 'LIMIT_SHOP' } (shop-wide cap: AI renders only). Also trims rows
 * past retention, so the table stays small without a cron.
 */
export async function reserveEngraveAttempt(db, { shop, clientKey, kind, count = 1, now = new Date() }) {
  if (kind !== 'ai' && kind !== 'text') throw tagged('BAD_KIND', `unknown engrave attempt kind: ${kind}`)
  const since = new Date(now.getTime() - DAY_MS)
  const [byClient, byShop] = await Promise.all([
    db.engraveAttempt.count({ where: { clientKey, kind, createdAt: { gte: since } } }),
    kind === 'ai' ? db.engraveAttempt.count({ where: { shop, kind: 'ai', createdAt: { gte: since } } }) : 0,
  ])
  const clientLimit = kind === 'ai' ? ENGRAVE_LIMITS.perClient : ENGRAVE_LIMITS.textPerClient
  if (byClient + count > clientLimit) throw tagged('LIMIT_CLIENT', 'shopper daily limit reached')
  if (kind === 'ai' && byShop + count > ENGRAVE_LIMITS.perShop) throw tagged('LIMIT_SHOP', 'shop daily limit reached')
  const ids = Array.from({ length: count }, () => crypto.randomUUID())
  await db.engraveAttempt.createMany({ data: ids.map((id) => ({ id, shop, clientKey, kind, createdAt: now })) })
  db.engraveAttempt
    .deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - RETENTION_MS) } } })
    .catch((error) => console.error('engrave: retention trim failed', error))
  return ids
}

export async function releaseEngraveAttempts(db, ids) {
  if (!ids?.length) return
  try {
    await db.engraveAttempt.deleteMany({ where: { id: { in: ids } } })
  } catch (error) {
    console.error('engrave: release failed', error)
  }
}
