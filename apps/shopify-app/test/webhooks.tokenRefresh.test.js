import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { createHmac } from 'node:crypto'

/**
 * Regression test for the 33% webhook failure rate (Dev Dashboard, Nov 27
 * 2026): app/uninstalled for ui-testing-em0ppgsc returned 500 on delivery
 * attempts 1 and 2.
 *
 * Root cause: `future.expiringOfflineAccessTokens` makes the library's
 * authenticate.webhook refresh any stored offline token that is expired (or
 * within 5 minutes of it) BEFORE our handler runs. Offline tokens now live
 * ~1 hour, so nearly every stored session is expired, and after an uninstall
 * Shopify refuses the refresh. The library turns that into a 500, so the
 * webhook fails without our code ever running.
 *
 * This drives the REAL library (real HMAC validation, real session-storage
 * read) against a fake Prisma client and a token endpoint that refuses, which
 * is exactly the post-uninstall state.
 */

const SECRET = 'test-webhook-secret'
const SHOP = 'uninstalled-shop.myshopify.com'

const hoisted = vi.hoisted(() => ({ row: null, stored: [] }))

vi.mock('../app/db.server.js', () => ({
  default: {
    session: {
      count: async () => 1,
      findUnique: async ({ where }) =>
        hoisted.row && hoisted.row.id === where.id ? hoisted.row : null,
      upsert: async (args) => {
        hoisted.stored.push(args)
        return args.create
      },
    },
  },
}))

const expiredOfflineRow = () => ({
  id: `offline_${SHOP}`,
  shop: SHOP,
  state: '',
  isOnline: false,
  scope: 'write_products',
  // Expired an hour ago -- the normal state of a stored offline token.
  expires: new Date(Date.now() - 60 * 60 * 1000),
  accessToken: 'shpat_expired',
  userId: null,
  firstName: null,
  lastName: null,
  email: null,
  accountOwner: false,
  locale: null,
  collaborator: false,
  emailVerified: false,
  refreshToken: 'shprt_revoked',
  refreshTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
})

function signedWebhook(topic, payload, { secret = SECRET } = {}) {
  const body = JSON.stringify(payload)
  const hmac = createHmac('sha256', secret).update(body, 'utf8').digest('base64')
  return new Request('https://app.test/webhooks/app/uninstalled', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Topic': topic,
      'X-Shopify-Shop-Domain': SHOP,
      'X-Shopify-Hmac-Sha256': hmac,
      'X-Shopify-Webhook-Id': 'wh-test-1',
      'X-Shopify-API-Version': '2025-10',
      'X-Shopify-Event-Id': 'ev-test-1',
      'X-Shopify-Triggered-At': new Date().toISOString(),
    },
    body,
  })
}

let shopifyServer
const realFetch = globalThis.fetch
let tokenCalls

// Post-uninstall: Shopify's token endpoint refuses the refresh. Any other
// network call is a test bug.
const fakeFetch = async (input) => {
  const url = typeof input === 'string' ? input : input.url
  if (url.includes('/admin/oauth/access_token')) {
    tokenCalls++
    return new Response(JSON.stringify({ error: 'invalid_subject_token' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  throw new Error(`unexpected network call in test: ${url}`)
}

beforeAll(async () => {
  vi.stubEnv('SHOPIFY_API_KEY', 'test-api-key')
  vi.stubEnv('SHOPIFY_API_SECRET', SECRET)
  vi.stubEnv('SHOPIFY_APP_URL', 'https://app.test')
  vi.stubEnv('SCOPES', 'write_products')
  // Must be installed BEFORE the import: the library's node adapter captures
  // globalThis.fetch once at import time, so a later swap is never seen and
  // the refresh would go to the real network.
  globalThis.fetch = fakeFetch
  shopifyServer = await import('../app/shopify.server.js')
})

beforeEach(() => {
  hoisted.row = expiredOfflineRow()
  hoisted.stored = []
  tokenCalls = 0
})

afterAll(() => {
  globalThis.fetch = realFetch
  vi.unstubAllEnvs()
})

describe('webhook authentication with an expired, unrefreshable offline token', () => {
  it('reproduces the bug: the default refreshing instance fails the webhook', async () => {
    // Guards the test itself: if this ever stops rejecting, the setup no longer
    // reproduces the production failure and the test below proves nothing.
    await expect(
      shopifyServer.default.authenticate.webhook(signedWebhook('app/uninstalled', { id: 1 })),
    ).rejects.toBeDefined()
    expect(tokenCalls).toBeGreaterThan(0)
  })

  it('authenticates app/uninstalled without attempting a token refresh', async () => {
    const ctx = await shopifyServer.authenticate.webhook(
      signedWebhook('app/uninstalled', { id: 1 }),
    )

    expect(ctx.shop).toBe(SHOP)
    expect(ctx.topic).toBe('APP_UNINSTALLED')
    // The stored session is still handed over so the uninstall handler can
    // see there is something to delete.
    expect(ctx.session?.id).toBe(`offline_${SHOP}`)
    expect(tokenCalls).toBe(0)
    expect(hoisted.stored).toEqual([])
  })

  it('authenticates app_subscriptions/update for the same shop', async () => {
    // Shopify cancels the subscription on uninstall and sends this topic; it
    // is the one that keeps billing state honest, so it must not 500 either.
    const ctx = await shopifyServer.authenticate.webhook(
      signedWebhook('app_subscriptions/update', {
        app_subscription: { name: 'Starter', status: 'CANCELLED' },
      }),
    )

    expect(ctx.shop).toBe(SHOP)
    expect(ctx.payload.app_subscription.status).toBe('CANCELLED')
    expect(tokenCalls).toBe(0)
  })

  it('still rejects a webhook with a bad HMAC', async () => {
    const err = await shopifyServer.authenticate
      .webhook(signedWebhook('app/uninstalled', { id: 1 }, { secret: 'wrong' }))
      .catch((e) => e)

    expect(err).toBeInstanceOf(Response)
    expect(err.status).toBe(401)
  })

  it('leaves token refresh on for non-webhook authentication', () => {
    // Only the webhook entry point changes; admin requests keep refreshing.
    expect(shopifyServer.authenticate.admin).toBe(shopifyServer.default.authenticate.admin)
  })
})
