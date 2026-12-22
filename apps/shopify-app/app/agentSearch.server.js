// Cross-store try-on search and link lookup for the A2A agent. Reads ONLY our
// own database (TryonCatalogItem, ProductMapping, Session, ShopSubscription);
// it never calls a shop's Admin API.
import { hasFreeAccess, isServable, getShopSubscription } from './billing.server.js'
import { shopperLinkUrl, STORE_SUBDOMAIN_RE } from './shopperLink.js'

export class AgentInputError extends Error {
  constructor(message) {
    super(message)
    this.name = 'AgentInputError'
  }
}

const AGENT_SOURCE = 'ar-tryon-agent'
const DEFAULT_EXCLUDED = ['ar-tryon-dev-xbqbnjhd.myshopify.com']
const IGNORED_WORDS = new Set([
  'sunglasses', 'sunglass', 'glasses', 'frames', 'frame', 'eyewear', 'try', 'on', 'virtual', 'tryon', 'try-on',
])
const MAX_QUERY = 100
const MAX_LIMIT = 10
const MAX_CANDIDATES = 2000 // safety cap on the catalog rows ranked in JS
const FRESH_MS = 7 * 24 * 60 * 60 * 1000
const PLAN_CACHE_MS = 60 * 1000
const SHOP_RE = /^([a-z0-9][a-z0-9-]*)\.myshopify\.com$/

const planCache = new Map()
// Public-search caches (per instance): the eligible-shops set and the ready
// (shop -> productIds) map. One entry each, keyed by a 60 s time bucket, so
// they cannot grow. Catalog rows are never cached.
let eligibleCache = null
let readyCache = null

export function clearAgentSearchCache() {
  planCache.clear()
  eligibleCache = null
  readyCache = null
}

const bucketOf = (now) => Math.floor(now.getTime() / PLAN_CACHE_MS)

function excludedShops() {
  const set = new Set(DEFAULT_EXCLUDED)
  for (const s of (process.env.AGENT_SEARCH_EXCLUDE_SHOPS || '').split(',')) {
    const t = s.trim().toLowerCase()
    if (t) set.add(t)
  }
  return set
}

// One shop's plan check never rejects: any error means "not eligible".
async function shopPlanOk(prisma, shop, now) {
  const hit = planCache.get(shop)
  const t = now.getTime()
  if (hit && t - hit.at >= 0 && t - hit.at < PLAN_CACHE_MS) return hit.ok
  let ok = false
  try {
    ok = hasFreeAccess(shop, now)
    if (!ok) ok = Boolean(isServable(await getShopSubscription(prisma, shop), now))
  } catch {
    ok = false
  }
  planCache.set(shop, { ok, at: t })
  return ok
}

// Batched plan check for the search: one subscription query for the uncached
// shops, then the plan rules per shop (a failing shop is simply not eligible).
async function planOkMany(prisma, shops, now) {
  const t = now.getTime()
  const result = new Map()
  const todo = []
  for (const shop of shops) {
    const hit = planCache.get(shop)
    if (hit && t - hit.at >= 0 && t - hit.at < PLAN_CACHE_MS) result.set(shop, hit.ok)
    else todo.push(shop)
  }
  if (todo.length) {
    let subs = null
    try {
      subs = new Map((await prisma.shopSubscription.findMany({ where: { shop: { in: todo } } })).map((r) => [r.shop, r]))
    } catch {
      subs = null
    }
    for (const shop of todo) {
      let ok = false
      try {
        ok = hasFreeAccess(shop, now)
        if (!ok) {
          const sub = subs ? subs.get(shop) ?? null : await getShopSubscription(prisma, shop)
          ok = Boolean(isServable(sub, now))
        }
      } catch {
        ok = false
      }
      planCache.set(shop, { ok, at: t })
      result.set(shop, ok)
    }
  }
  return result
}

async function hasOfflineSession(prisma, shop) {
  const row = await prisma.session.findFirst({ where: { shop, isOnline: false }, select: { shop: true } })
  return Boolean(row)
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

function toNumber(v) {
  return typeof v === 'number' ? v : Number(v)
}

function isFresh(row, now) {
  const t = row.syncedAt instanceof Date ? row.syncedAt.getTime() : new Date(row.syncedAt).getTime()
  return Number.isFinite(t) && now.getTime() - t <= FRESH_MS
}

/** Pairs of (shop, productId) that have a mapping whose model is ready. */
async function readyPairs(prisma, rows) {
  if (!rows.length) return new Set()
  const mappings = await prisma.productMapping.findMany({
    where: {
      OR: rows.map((r) => ({ shop: r.shop, productId: r.productId })),
      modelAsset: { status: 'ready' },
    },
    select: { shop: true, productId: true, modelAsset: { select: { status: true } } },
  })
  const set = new Set()
  for (const m of mappings) if (m.modelAsset?.status === 'ready') set.add(`${m.shop}\n${m.productId}`)
  return set
}

const CATALOG_SELECT = {
  shop: true, productId: true, handle: true, title: true, vendor: true, productType: true, tags: true,
  imageUrl: true, minPrice: true, maxPrice: true, currency: true, available: true, onlineStoreUrl: true,
  storeName: true, syncedAt: true,
}

function parseSearchInput({ query, maxPrice, currency, limit } = {}) {
  if (typeof query !== 'string') throw new AgentInputError('query must be a string')
  // The 1-100 character limit applies to the trimmed query.
  const q = query.trim()
  if (!q) throw new AgentInputError('query must not be empty')
  if (q.length > MAX_QUERY) throw new AgentInputError(`query must be at most ${MAX_QUERY} characters`)
  let lim = MAX_LIMIT
  if (limit !== undefined && limit !== null) {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new AgentInputError(`limit must be an integer from 1 to ${MAX_LIMIT}`)
    }
    lim = limit
  }
  // `currency` without `maxPrice` is ignored (no price filter, no currency filter).
  let max = null
  let cur = null
  if (maxPrice !== undefined && maxPrice !== null) {
    if (typeof maxPrice !== 'number' || !Number.isFinite(maxPrice) || maxPrice < 0) {
      throw new AgentInputError('maxPrice must be a non-negative number')
    }
    if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency.trim())) {
      throw new AgentInputError('maxPrice requires a 3-letter currency code')
    }
    max = maxPrice
    cur = currency.trim().toUpperCase()
  }
  const words = q.toLowerCase().split(/\s+/).filter((w) => w && !IGNORED_WORDS.has(w))
  return { words, max, cur, limit: lim }
}

// Every word must appear (case-insensitive substring) in title, vendor,
// productType, a tag or storeName. Rank: words found in the title, then how
// many distinct fields matched, then recency.
function rankInfo(row, words) {
  const fields = {
    title: String(row.title || '').toLowerCase(),
    vendor: String(row.vendor || '').toLowerCase(),
    productType: String(row.productType || '').toLowerCase(),
    tags: (row.tags || []).map((t) => String(t).toLowerCase()),
    storeName: String(row.storeName || '').toLowerCase(),
  }
  const hits = (name, w) => (name === 'tags' ? fields.tags.some((t) => t.includes(w)) : fields[name].includes(w))
  const matchedFields = new Set()
  let inTitle = 0
  for (const w of words) {
    let any = false
    for (const name of Object.keys(fields)) {
      if (hits(name, w)) {
        any = true
        matchedFields.add(name)
        if (name === 'title') inTitle += 1
      }
    }
    if (!any) return null
  }
  return { inTitle, fieldCount: matchedFields.size }
}

function frameFor(row) {
  const price = { min: toNumber(row.minPrice), max: toNumber(row.maxPrice), currency: row.currency }
  let tryOnUrl
  try {
    tryOnUrl = shopperLinkUrl(row.shop, row.handle, { source: AGENT_SOURCE })
  } catch {
    return null
  }
  const storeDomain = hostOf(row.onlineStoreUrl)
  if (!storeDomain) return null
  return {
    title: row.title,
    storeName: row.storeName,
    storeDomain,
    price,
    imageUrl: row.imageUrl ?? null,
    productUrl: row.onlineStoreUrl,
    tryOnUrl,
  }
}

/**
 * Search every listed paying store's live try-on frames.
 * @returns {Promise<{frames: object[], excludedOtherCurrency: number}>}
 */
export async function findTryonFrames(prisma, input, now = new Date()) {
  const { words, max, cur, limit } = parseSearchInput(input)

  // 1. Shop eligibility: offline session, not excluded, not opted out, plan ok.
  const bucket = bucketOf(now)
  let eligible
  if (eligibleCache && eligibleCache.bucket === bucket) {
    eligible = eligibleCache.value
  } else {
    const excluded = excludedShops()
    const sessions = await prisma.session.findMany({
      where: { isOnline: false },
      select: { shop: true },
      distinct: ['shop'],
    })
    const optedOut = new Set(
      (await prisma.shopSetting.findMany({ where: { listedInAgentSearch: false }, select: { shop: true } })).map((s) =>
        s.shop.toLowerCase(),
      ),
    )
    const candidates = [...new Set(sessions.map((s) => s.shop))].filter(
      (shop) => !excluded.has(shop.toLowerCase()) && !optedOut.has(shop.toLowerCase()),
    )
    const planOk = await planOkMany(prisma, candidates, now)
    eligible = candidates.filter((shop) => planOk.get(shop))
    eligibleCache = { bucket, value: eligible }
  }
  if (!eligible.length) return { frames: [], excludedOtherCurrency: 0 }

  // 2. Products with a ready model, grouped by shop.
  let byShop
  if (readyCache && readyCache.bucket === bucket) {
    byShop = readyCache.value
  } else {
    const mappings = await prisma.productMapping.findMany({
      where: { shop: { in: eligible }, modelAsset: { status: 'ready' } },
      select: { shop: true, productId: true },
    })
    byShop = new Map()
    for (const m of mappings) {
      if (!byShop.has(m.shop)) byShop.set(m.shop, new Set())
      byShop.get(m.shop).add(m.productId)
    }
    readyCache = { bucket, value: byShop }
  }
  if (!byShop.size) return { frames: [], excludedOtherCurrency: 0 }

  // 3. ONE catalog query over those pairs; matching and ranking happen in JS.
  const cutoff = new Date(now.getTime() - FRESH_MS)
  const pairs = [...byShop].map(([shop, ids]) => ({ shop, productId: { in: [...ids] } }))
  const common = { OR: pairs, available: true, syncedAt: { gte: cutoff } }
  const where = cur ? { ...common, currency: cur, minPrice: { lte: max } } : common
  const rows = await prisma.tryonCatalogItem.findMany({
    where,
    select: CATALOG_SELECT,
    orderBy: { syncedAt: 'desc' },
    take: MAX_CANDIDATES,
  })
  if (rows.length >= MAX_CANDIDATES) console.warn(`[agentSearch] candidate cap ${MAX_CANDIDATES} reached`)
  // Other-currency frames that would have matched the query (same candidate
  // query, same JS matcher; a query of only ignored words counts all).
  let excludedOtherCurrency = 0
  if (cur) {
    const others = await prisma.tryonCatalogItem.findMany({
      where: { ...common, currency: { not: cur } },
      select: CATALOG_SELECT,
      orderBy: { syncedAt: 'desc' },
      take: MAX_CANDIDATES,
    })
    for (const r of others) {
      if (!byShop.get(r.shop)?.has(r.productId) || r.available !== true || !isFresh(r, now)) continue
      if (String(r.currency).toUpperCase() === cur) continue
      if (words.length && !rankInfo(r, words)) continue
      excludedOtherCurrency += 1
    }
  }

  const scored = []
  for (const r of rows) {
    if (!byShop.get(r.shop)?.has(r.productId) || r.available !== true || !isFresh(r, now)) continue
    if (cur && (String(r.currency).toUpperCase() !== cur || toNumber(r.minPrice) > max)) continue
    const info = words.length ? rankInfo(r, words) : { inTitle: 0, fieldCount: 0 }
    if (!info) continue
    scored.push({ r, ...info })
  }
  scored.sort(
    (a, b) =>
      b.inTitle - a.inTitle || b.fieldCount - a.fieldCount || new Date(b.r.syncedAt) - new Date(a.r.syncedAt),
  )
  const frames = []
  for (const { r } of scored) {
    const f = frameFor(r)
    if (f) frames.push(f)
    if (frames.length >= limit) break
  }
  return { frames, excludedOtherCurrency }
}

function shopFromStore(store) {
  if (typeof store !== 'string') return null
  const s = store.trim().toLowerCase()
  const m = SHOP_RE.exec(s)
  if (m) return s
  return STORE_SUBDOMAIN_RE.test(s) ? `${s}.myshopify.com` : null
}

function handleFromPath(pathname) {
  const m = /\/products\/([^/?#]+)/.exec(pathname)
  if (!m) return null
  try {
    return decodeURIComponent(m[1]).toLowerCase()
  } catch {
    return null
  }
}

// Custom domain: find any catalog row served from this host (www ignored,
// exact host match so ana.com never matches banana.com).
async function shopForCustomHost(prisma, host) {
  const bare = host.toLowerCase().replace(/^www\./, '')
  const candidates = await prisma.tryonCatalogItem.findMany({
    where: {
      OR: [
        { onlineStoreUrl: { startsWith: `https://${bare}/` } },
        { onlineStoreUrl: { startsWith: `https://www.${bare}/` } },
      ],
    },
    select: { shop: true, onlineStoreUrl: true },
    distinct: ['shop'],
  })
  const hit = candidates.find((c) => (hostOf(c.onlineStoreUrl) || '').replace(/^www\./, '') === bare)
  return hit ? hit.shop : null
}

// `store` that is not a myshopify domain/subdomain: parse it as a host or URL.
function hostFromStore(store) {
  if (typeof store !== 'string') return null
  const t = store.trim()
  if (!t || /\s/.test(t)) return null
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (!url.hostname.includes('.')) return null
    return { host: url.hostname.toLowerCase(), handle: handleFromPath(url.pathname) }
  } catch {
    return null
  }
}

async function resolveTarget(prisma, { store, handle, productUrl }) {
  if (productUrl !== undefined && productUrl !== null) {
    let url
    try {
      url = new URL(String(productUrl))
    } catch {
      throw new AgentInputError('productUrl is not a valid URL')
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new AgentInputError('productUrl must be http(s)')
    const h = handleFromPath(url.pathname)
    if (!h) throw new AgentInputError('productUrl must be a /products/<handle> link')
    const host = url.hostname.toLowerCase()
    if (SHOP_RE.test(host)) return { shop: host, handle: h }
    const found = await shopForCustomHost(prisma, host)
    return found ? { shop: found, handle: h } : { unknown: true }
  }
  let shop = shopFromStore(store)
  let urlHandle = null
  if (!shop) {
    const parsed = hostFromStore(store)
    if (!parsed) throw new AgentInputError("store must be a Shopify store subdomain, a myshopify domain, or the store's own domain or URL")
    if (SHOP_RE.test(parsed.host)) shop = parsed.host
    else {
      shop = await shopForCustomHost(prisma, parsed.host)
      if (!shop) return { unknown: true }
    }
    urlHandle = parsed.handle
  }
  const h = typeof handle === 'string' && handle.trim() ? handle.trim().toLowerCase() : urlHandle
  if (!h) throw new AgentInputError('handle is required')
  return { shop, handle: h }
}

/**
 * Does one product have a live try-on? Honours the search opt-out
 * (ShopSetting.listedInAgentSearch === false -> no_tryon) but ignores the
 * product's stock; never reveals plan details beyond `store_not_active`.
 */
export async function getTryonLink(prisma, input = {}, now = new Date()) {
  const target = await resolveTarget(prisma, input)
  if (target.unknown) return { hasTryon: false, reason: 'unknown_store' }
  const { shop, handle } = target

  if (!(await hasOfflineSession(prisma, shop)) || !(await shopPlanOk(prisma, shop, now))) {
    return { hasTryon: false, reason: 'store_not_active' }
  }
  // Runtime opt-out: a missing row means listed; a read error means unavailable.
  try {
    const setting = await prisma.shopSetting.findFirst({ where: { shop }, select: { listedInAgentSearch: true } })
    if (setting && setting.listedInAgentSearch === false) return { hasTryon: false, reason: 'no_tryon' }
  } catch {
    return { hasTryon: false, reason: 'no_tryon' }
  }

  const row = await prisma.tryonCatalogItem.findFirst({ where: { shop, handle } })
  if (!row) {
    const mapped = await prisma.productMapping.findFirst({
      where: { shop, productHandle: handle },
      select: { id: true },
    })
    return { hasTryon: false, reason: mapped ? 'no_tryon' : 'not_found' }
  }
  if (!isFresh(row, now) || !(await readyPairs(prisma, [row])).has(`${row.shop}\n${row.productId}`)) {
    return { hasTryon: false, reason: 'no_tryon' }
  }
  let tryOnUrl
  try {
    tryOnUrl = shopperLinkUrl(row.shop, row.handle, { source: AGENT_SOURCE })
  } catch {
    return { hasTryon: false, reason: 'no_tryon' }
  }
  return {
    hasTryon: true,
    tryOnUrl,
    title: row.title,
    storeName: row.storeName,
    productUrl: row.onlineStoreUrl,
  }
}
