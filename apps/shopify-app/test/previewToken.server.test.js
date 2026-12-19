import { describe, it, expect } from 'vitest'
import { signPreviewToken, verifyPreviewToken } from '../app/previewToken.server.js'

const secret = 's3cret'
const shop = 'demo.myshopify.com'
const productId = 'gid://shopify/Product/1'
const now = 1_700_000_000_000

describe('preview token', () => {
  const token = signPreviewToken({ shop, productId, now, secret })

  it('round-trips for the same shop + product before expiry', () => {
    expect(verifyPreviewToken(token, { shop, productId, now: now + 1000, secret })).toBe(true)
  })
  it('is bound to the product', () => {
    expect(verifyPreviewToken(token, { shop, productId: 'gid://shopify/Product/2', now, secret })).toBe(false)
  })
  it('is bound to the shop', () => {
    expect(verifyPreviewToken(token, { shop: 'other.myshopify.com', productId, now, secret })).toBe(false)
  })
  it('expires after 24h', () => {
    expect(verifyPreviewToken(token, { shop, productId, now: now + 86_400_000 + 1, secret })).toBe(false)
  })
  it('rejects a tampered signature', () => {
    const last = token.slice(-1)
    const bad = token.slice(0, -1) + (last === 'A' ? 'B' : 'A')
    expect(verifyPreviewToken(bad, { shop, productId, now, secret })).toBe(false)
  })
  it('rejects a different secret', () => {
    expect(verifyPreviewToken(token, { shop, productId, now, secret: 'other' })).toBe(false)
  })
  it('rejects malformed input', () => {
    for (const t of ['garbage', '', undefined, null, '1.', '.abc', 'x.y']) {
      expect(verifyPreviewToken(t, { shop, productId, now, secret })).toBe(false)
    }
  })
  it('throws on sign without a secret, verify returns false', () => {
    expect(() => signPreviewToken({ shop, productId, now, secret: '' })).toThrow()
    expect(verifyPreviewToken(token, { shop, productId, now, secret: '' })).toBe(false)
  })
})
