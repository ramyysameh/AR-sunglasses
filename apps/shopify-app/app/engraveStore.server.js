import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { putObject, presignGet, deletePrefix } from './storage.server.js'
import { tagged } from './errors.server.js'

/**
 * Custom engraving designs: Postgres row (EngraveDesign) + private S3 files
 * under engrave/<shop>/<id>/. Reachable by an unguessable token; deleted on a
 * retention schedule.
 *
 * Retention: preview 30 d; in_cart / done 180 d counted from inCartAt;
 * keep=true never. S3 objects are deleted BEFORE the row so a storage failure
 * leaves the row for the next run to retry (same rule as purgeShopData).
 */

export const PREVIEW_RETENTION_DAYS = 30
export const IN_CART_RETENTION_DAYS = 180
const DAY_MS = 86_400_000
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const ID_ATTEMPTS = 5

export const designPrefix = (shop, id) => `engrave/${shop}/${id}/`

export function newDesignIds() {
  let suffix = ''
  for (let i = 0; i < 5; i++) suffix += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return { token: randomBytes(16).toString('hex'), code: `LU-${suffix}` }
}

const isUniqueViolation = (e) => e?.code === 'P2002'

function requireShop(shop) {
  // Prisma drops undefined filter values: an empty shop would match every tenant.
  // A '/' would let a storage prefix reach outside the shop's own folder.
  if (!shop || typeof shop !== 'string' || shop.includes('/')) {
    throw new TypeError(`engraveStore: invalid shop: ${String(shop)}`)
  }
}

/**
 * `variantId` is the variant the server picked for this design (back engraved
 * or blank); the cart step refuses any other, so a design can't be ordered at
 * the wrong price.
 */
export async function saveDesign(db, { shop, productId, variantId = null, front, back, files, putObject: put = putObject, deleteObjects = deletePrefix }) {
  requireShop(shop)
  let row = null
  for (let attempt = 0; attempt < ID_ATTEMPTS; attempt++) {
    const ids = newDesignIds()
    try {
      row = await db.engraveDesign.create({
        data: { id: randomUUID(), shop, productId, variantId, front, back, token: ids.token, code: ids.code },
      })
      break
    } catch (e) {
      if (!isUniqueViolation(e) || attempt === ID_ATTEMPTS - 1) throw e
    }
  }
  try {
    for (const [name, file] of Object.entries(files ?? {})) {
      await put(`${designPrefix(shop, row.id)}${name}`, file.bytes, file.contentType)
    }
  } catch (error) {
    // A half-saved design is unreachable, and cleanup only finds files through
    // rows: delete what was uploaded (the shopper's photo goes up first) while
    // the row still exists, then the row. Best effort, never masking the error.
    try {
      await deleteObjects(designPrefix(shop, row.id))
    } catch (cleanupError) {
      console.error(`engrave: could not delete the files of half-saved design ${row.id}: ${cleanupError?.message ?? cleanupError}`)
    }
    await db.engraveDesign.delete({ where: { id: row.id } }).catch(() => {})
    throw error
  }
  return { id: row.id, token: row.token, code: row.code }
}

export async function presignDesignFile({ shop, id, name, expiresIn = 300, download = false, filename = name }) {
  requireShop(shop)
  return presignGet(`${designPrefix(shop, id)}${name}`, {
    expiresIn,
    contentDisposition: download ? `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"` : undefined,
  })
}

export async function getDesignByToken(db, token) {
  if (!token || typeof token !== 'string') return null
  return (await db.engraveDesign.findUnique({ where: { token } })) ?? null
}

/** Only succeeds when the caller holds the design's token (the shopper's page). */
export async function markInCart(db, { shop, id, token, variantId, now = new Date() }) {
  requireShop(shop)
  if (!token || !id) return false
  const { count } = await db.engraveDesign.updateMany({
    where: { id, shop, token, status: { in: ['preview', 'in_cart'] } },
    data: { status: 'in_cart', inCartAt: now, ...(variantId ? { variantId } : {}) },
  })
  return count > 0
}

export const DESIGN_STATUSES = ['preview', 'in_cart', 'done']

/**
 * Merchant flags on one of the shop's designs. A status outside
 * preview | in_cart | done is refused (BAD_STATUS). Setting in_cart on a design
 * that never had an inCartAt stamps it `now`, so its retention clock starts.
 */
export async function setDesignFlags(db, { shop, id, status, keep, now = new Date() }) {
  requireShop(shop)
  if (status !== undefined && !DESIGN_STATUSES.includes(status)) throw tagged('BAD_STATUS', `unknown design status: ${status}`)
  if (!id || typeof id !== 'string') return false
  const data = {}
  if (status !== undefined) data.status = status
  if (keep !== undefined) data.keep = Boolean(keep)
  if (!Object.keys(data).length) return false
  const { count } = await db.engraveDesign.updateMany({ where: { id, shop }, data })
  if (count > 0 && status === 'in_cart') {
    await db.engraveDesign.updateMany({ where: { id, shop, inCartAt: null }, data: { inCartAt: now } })
  }
  return count > 0
}

/**
 * Delete one of the shop's designs: its files first, then the row, so a
 * storage failure leaves the row (and the files) for another try. False when
 * the design isn't this shop's.
 */
export async function deleteDesign(db, { shop, id, deleteObjects = deletePrefix }) {
  requireShop(shop)
  if (!id || typeof id !== 'string') return false
  const design = await db.engraveDesign.findUnique({ where: { id } })
  if (!design || design.shop !== shop) return false
  await deleteObjects(designPrefix(shop, id))
  await db.engraveDesign.delete({ where: { id } })
  return true
}

export async function listDesigns(db, { shop, status = ['in_cart', 'done'], q, cursor, take = 50 }) {
  requireShop(shop)
  const where = { shop, status: { in: status } }
  if (q) where.code = { contains: String(q).trim().toUpperCase() }
  return db.engraveDesign.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  })
}

export async function cleanupDesigns(db, { now = new Date(), deleteObjects = deletePrefix }) {
  const previewCut = new Date(now.getTime() - PREVIEW_RETENTION_DAYS * DAY_MS)
  const cartCut = new Date(now.getTime() - IN_CART_RETENTION_DAYS * DAY_MS)
  const batches = [
    await db.engraveDesign.findMany({ where: { keep: false, status: 'preview', createdAt: { lt: previewCut } } }),
    await db.engraveDesign.findMany({ where: { keep: false, status: { in: ['in_cart', 'done'] }, inCartAt: { lt: cartCut } } }),
    // done without an inCartAt (set by hand): age from creation instead.
    await db.engraveDesign.findMany({ where: { keep: false, status: 'done', inCartAt: null, createdAt: { lt: cartCut } } }),
  ]
  let deleted = 0
  let failed = 0
  const seen = new Set()
  for (const design of batches.flat()) {
    if (seen.has(design.id)) continue
    seen.add(design.id)
    // One stuck design must not block the rest: its row stays (storage first,
    // row second) and the next run retries it.
    try {
      await deleteObjects(designPrefix(design.shop, design.id))
      await db.engraveDesign.delete({ where: { id: design.id } })
      deleted++
    } catch (error) {
      failed++
      console.error(`engrave cleanup failed for design ${design.id}: ${error?.message ?? error}`)
    }
  }
  return { deleted, failed }
}

export const shopPrefix = (shop) => `engrave/${shop}/`

/**
 * Shop redact: every engraving file of the shop goes first, in one prefix
 * delete of engrave/<shop>/ (designs, template photos — a real person on the
 * model photo — and any file no row points at, such as a design whose save
 * failed half way), then the design and template rows. A storage failure
 * rethrows with every row untouched, so the retry runs again.
 */
export async function purgeShopEngraving(db, shop, deleteObjects = deletePrefix) {
  requireShop(shop)
  await deleteObjects(shopPrefix(shop))
  const designs = await db.engraveDesign.deleteMany({ where: { shop } })
  const templates = await db.engraveTemplate.deleteMany({ where: { shop } })
  return { designs: designs.count, templates: templates.count }
}
