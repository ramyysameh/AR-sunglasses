import { createHmac, timingSafeEqual } from 'node:crypto'

// Signed, short-lived token that lets a merchant's own phone/computer preview
// one product before a plan is chosen. Bound to shop + productId, so it cannot
// open anything else; `?src=preview` alone never grants access.
const DEFAULT_TTL_MS = 86_400_000

function mac(secret, shop, productId, expMs) {
  return createHmac('sha256', secret).update(`${shop}|${productId}|${expMs}`).digest('base64url')
}

export function signPreviewToken({
  shop,
  productId,
  now = Date.now(),
  ttlMs = DEFAULT_TTL_MS,
  secret = process.env.SHOPIFY_API_SECRET,
}) {
  if (!secret) throw new Error('preview token: secret is not configured')
  const expMs = now + ttlMs
  return `${expMs}.${mac(secret, shop, productId, expMs)}`
}

export function verifyPreviewToken(
  token,
  { shop, productId, now = Date.now(), secret = process.env.SHOPIFY_API_SECRET } = {},
) {
  if (!secret || typeof token !== 'string' || !shop || !productId) return false
  const dot = token.indexOf('.')
  if (dot < 1) return false
  const expStr = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  if (!/^\d+$/.test(expStr) || !sig) return false
  const expMs = Number(expStr)
  if (!Number.isSafeInteger(expMs) || now > expMs) return false
  const given = Buffer.from(sig)
  const want = Buffer.from(mac(secret, shop, productId, expStr))
  return given.length === want.length && timingSafeEqual(given, want)
}
