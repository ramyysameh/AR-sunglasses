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
const MAX_CANDIDATES = 200
const FRESH_MS = 7 * 24 * 60 * 60 * 1000
const PLAN_CACHE_MS = 60 * 1000
const SHOP_RE = /^([a-z0-9][a-z0-9-]*)\.myshopify\.com$/

const planCache = new Map()

export function clearAgentSearchCache() {
  planCache.clear()
}

function excludedShops() {
  const set = new Set(DEFAULT_EXCLUDED)
  for (const s of (process.env.AGENT_SEARCH_EXCLUDE_SHOPS || '').split(',')) {
    const t = s.trim().toLowerCase()
    if (t) set.add(t)
  }
  return set
}

async function shopPlanOk(prisma, shop, now) {
  const hit = planCache.get(shop)
  const t = now.getTime()
  if (hit && t - hit.at >= 0 && t - hit.at < PLAN_CACHE_MS) return hit.ok
  let ok = hasFreeAccess(shop, now)
  if (!ok) ok = Boolean(isServable(await getShopSubscription(prisma, shop), now))
  planCache.set(shop, { ok, at: t })
  return ok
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

function parseSearchInput({ query, maxPrice, currency, limit } = {}) {
  if (typeof query !== 'string') throw new AgentInputError('query must be a string')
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

function wordClause(word) {
  const variants = [...new Set([word, word.toUpperCase(), word[0].toUpperCase() + word.slice(1)])]
  return {
    OR: [
      { title: { contains: word, mode: 'insensitive' } },
      { vendor: { contains: word, mode: 'insensitive' } },
      { productType: { contains: word, mode: 'insensitive' } },
      { storeName: { contains: word, mode: 'insensitive' } },
      { tags: { hasSome: variants } },
    ],
  }
}

// Field weights: a title hit outranks a tag-only hit.
function scoreRow(row, words) {
  const fields = [
    [String(row.title || '').toLowerCase(), 5],
    [String(row.vendor || '').toLowerCase(), 3],
    [String(row.productType || '').toLowerCase(), 3],
    [(row.tags || []).map((t) => String(t).toLowerCase()), 2],
    [String(row.storeName || '').toLowerCase(), 1],
  ]
  let total = 0
  for (const w of words) {
    let best = 0
    for (const [val, weight] of fields) {
      const hit = Array.isArray(val) ? val.some((t) => t.includes(w)) : val.includes(w)
      if (hit && weight > best) best = weight
    }
    if (best === 0) return -1 // every word must match somewhere
    total += best
  }
  return total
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
  const eligible = []
  for (const shop of new Set(sessions.map((s) => s.shop))) {
    const key = shop.toLowerCase()
    if (excluded.has(key) || optedOut.has(key)) continue
    if (await shopPlanOk(prisma, shop, now)) eligible.push(shop)
  }
  if (!eligible.length) return { frames: [], excludedOtherCurrency: 0 }

  // 2. One catalog query for those shops; rank in JS.
  const cutoff = new Date(now.getTime() - FRESH_MS)
  const where = { shop: { in: eligible }, available: true, syncedAt: { gte: cutoff } }
  if (words.length) where.AND = words.map(wordClause)
  const rows = await prisma.tryonCatalogItem.findMany({
    where,
    orderBy: { syncedAt: 'desc' },
    take: MAX_CANDIDATES,
  })

  // 3. The model must exist and be ready (JS re-checks everything the query did).
  const eligibleSet = new Set(eligible)
  const base = rows.filter((r) => eligibleSet.has(r.shop) && r.available === true && isFresh(r, now))
  const ready = await readyPairs(prisma, base)
  let excludedOtherCurrency = 0
  const scored = []
  for (const r of base) {
    if (!ready.has(`${r.shop}\n${r.productId}`)) continue
    const score = words.length ? scoreRow(r, words) : 0
    if (score < 0) continue
    if (cur) {
      if (String(r.currency).toUpperCase() !== cur) {
        excludedOtherCurrency += 1
        continue
      }
      if (toNumber(r.minPrice) > max) continue
    }
    scored.push({ r, score })
  }
  scored.sort((a, b) => b.score - a.score || new Date(b.r.syncedAt) - new Date(a.r.syncedAt))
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
    // Custom domain: find any catalog row served from this host.
    const candidates = await prisma.tryonCatalogItem.findMany({
      where: { onlineStoreUrl: { contains: host, mode: 'insensitive' } },
      select: { shop: true, onlineStoreUrl: true },
      take: 50,
    })
    const hit = candidates.find((c) => hostOf(c.onlineStoreUrl) === host)
    return hit ? { shop: hit.shop, handle: h } : { unknown: true }
  }
  const shop = shopFromStore(store)
  if (!shop) throw new AgentInputError('store must be a Shopify store subdomain or myshopify domain')
  if (typeof handle !== 'string' || !handle.trim()) throw new AgentInputError('handle is required')
  return { shop, handle: handle.trim().toLowerCase() }
}

/**
 * Does one product have a live try-on? Ignores the search opt-out and the
 * product's stock; never reveals plan details beyond `store_not_active`.
 */
export async function getTryonLink(prisma, input = {}, now = new Date()) {
  const target = await resolveTarget(prisma, input)
  if (target.unknown) return { hasTryon: false, reason: 'unknown_store' }
  const { shop, handle } = target

  if (!(await hasOfflineSession(prisma, shop)) || !(await shopPlanOk(prisma, shop, now))) {
    return { hasTryon: false, reason: 'store_not_active' }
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
