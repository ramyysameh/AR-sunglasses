// Shared by server and admin UI: no server-only imports.

export const TRY_PAGE_ORIGIN = 'https://ar-sunglasses-tryon.vercel.app'

const MIN_SIZE = 0.5
const MAX_SIZE = 2.5
const MAX_HANDLE_LENGTH = 255
const HANDLE_RE = /^[a-z0-9][a-z0-9-]*$/
export const STORE_SUBDOMAIN_RE = /^[a-z0-9][a-z0-9-]*$/
const SHOP_RE = /^([a-z0-9][a-z0-9-]*)\.myshopify\.com$/

const BUCKETS = [
  'chatgpt',
  'perplexity',
  'gemini',
  'claude',
  'copilot',
  'agent',
  'google',
  'bing',
  'store',
  'direct',
  'other',
]

// Order matters: gemini.google.com must be checked before google.
const HOST_RULES = [
  ['chatgpt', ['chatgpt.com', 'chat.openai.com']],
  ['perplexity', ['perplexity.ai']],
  ['gemini', ['gemini.google.com']],
  ['claude', ['claude.ai']],
  ['copilot', ['copilot.microsoft.com']],
  ['bing', ['bing.com']],
  ['google', ['google.com']],
]

export function parseTryonSize(value) {
  let n
  if (typeof value === 'number') n = value
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value.trim())
  else return 1
  if (!Number.isFinite(n)) return 1
  return Math.min(MAX_SIZE, Math.max(MIN_SIZE, n))
}

export function isValidHandle(handle) {
  return (
    typeof handle === 'string' &&
    handle.length > 0 &&
    handle.length <= MAX_HANDLE_LENGTH &&
    HANDLE_RE.test(handle)
  )
}

/**
 * The public try-on page link on our own domain.
 * @param {string} shop the store's myshopify domain, e.g. gripz-co.myshopify.com
 */
export function shopperLinkUrl(shop, handle, opts = {}) {
  if (!isValidHandle(handle)) throw new TypeError('Invalid handle')
  const match = typeof shop === 'string' ? SHOP_RE.exec(shop) : null
  if (!match) throw new TypeError('Invalid shop')
  const params = []
  if (opts.size !== undefined && opts.size !== null) {
    const size = parseTryonSize(typeof opts.size === 'number' ? opts.size : String(opts.size))
    if (size !== 1) params.push(`size=${encodeURIComponent(String(size))}`)
  }
  if (opts.source) params.push(`utm_source=${encodeURIComponent(opts.source)}`)
  const qs = params.length ? `?${params.join('&')}` : ''
  return `${TRY_PAGE_ORIGIN}/try/${match[1]}/${handle}${qs}`
}

function hostOf(value) {
  const s = String(value).trim()
  if (!s) return null
  try {
    return new URL(s.includes('://') ? s : `https://${s}`).hostname.toLowerCase()
  } catch {
    return null
  }
}

function bucketForHost(host) {
  if (!host) return null
  for (const [bucket, suffixes] of HOST_RULES) {
    if (suffixes.some((s) => host === s || host.endsWith(`.${s}`))) return bucket
  }
  return null
}

export function visitSource({ utmSource, referer } = {}) {
  if (utmSource) {
    const raw = String(utmSource).trim().toLowerCase()
    if (raw === 'ar-tryon-agent') return 'agent'
    if (BUCKETS.includes(raw)) return raw
    const b = bucketForHost(hostOf(raw))
    if (b) return b
  }
  if (referer) {
    const host = hostOf(referer)
    if (!host) return 'direct'
    return bucketForHost(host) || 'other'
  }
  return 'direct'
}
