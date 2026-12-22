import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHash, createHmac } from 'node:crypto'
import {
  OAuthError,
  normalizeShop,
  mcpEnabledFor,
  isAcceptableRedirectUri,
  clientAllowsRedirect,
  registerClient,
  parseAuthorizeRequest,
  signTicket,
  verifyTicket,
  validShopifyHmac,
  shopifyAuthorizeUrl,
  issueAuthCode,
  exchangeAuthCode,
  refreshGrant,
  verifyAccessToken,
  revokeGrant,
  revokeShopGrants,
  listGrants,
  deleteShopMcpData,
  redirectWith,
  sha256,
  ACCESS_TTL_MS,
  CODE_TTL_MS,
} from '../app/mcpAuth.server.js'

// In-memory stand-in for the three MCP tables. Only the calls mcpAuth makes.
function memoryDb() {
  const tables = { mcpClient: [], mcpAuthCode: [], mcpGrant: [] }
  let seq = 0
  const matches = (row, where) => Object.entries(where).every(([k, v]) => {
    if (v === null) return row[k] === null || row[k] === undefined
    return row[k] === v
  })
  const model = (name, key, defaults) => ({
    create: async ({ data }) => {
      const row = { ...defaults(), ...data }
      if (!row[key]) row[key] = `id-${++seq}`
      tables[name].push(row)
      return { ...row }
    },
    findUnique: async ({ where }) => {
      const row = tables[name].find((r) => matches(r, where))
      return row ? { ...row } : null
    },
    findMany: async ({ where }) => tables[name].filter((r) => matches(r, where)).map((r) => ({ ...r })),
    update: async ({ where, data }) => {
      const row = tables[name].find((r) => matches(r, where))
      if (!row) throw new Error('not found')
      Object.assign(row, data)
      return { ...row }
    },
    updateMany: async ({ where, data }) => {
      const rows = tables[name].filter((r) => matches(r, where))
      rows.forEach((r) => Object.assign(r, data))
      return { count: rows.length }
    },
    deleteMany: async ({ where }) => {
      const before = tables[name].length
      tables[name] = tables[name].filter((r) => !matches(r, where))
      return { count: before - tables[name].length }
    },
  })
  return {
    tables,
    mcpClient: model('mcpClient', 'id', () => ({ createdAt: new Date() })),
    mcpAuthCode: model('mcpAuthCode', 'codeHash', () => ({ usedAt: null, createdAt: new Date() })),
    mcpGrant: model('mcpGrant', 'id', () => ({ revokedAt: null, lastUsedAt: null, createdAt: new Date() })),
  }
}

const SHOP = 'demo.myshopify.com'
const RESOURCE = 'https://app.example.com/mcp'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
const verifier = 'v'.repeat(50)
const challenge = createHash('sha256').update(verifier).digest('base64url')

let env
beforeEach(() => {
  env = { ...process.env }
  process.env.MCP_ENABLED_SHOPS = SHOP
  process.env.SHOPIFY_API_SECRET = 'test-secret'
})
afterEach(() => {
  process.env = env
  vi.restoreAllMocks()
})

describe('normalizeShop', () => {
  it('accepts a store name, domain or admin URL', () => {
    expect(normalizeShop('Demo')).toBe(SHOP)
    expect(normalizeShop('demo.myshopify.com')).toBe(SHOP)
    expect(normalizeShop('https://demo.myshopify.com/admin')).toBe(SHOP)
  })
  it('refuses anything that is not a myshopify domain', () => {
    for (const v of ['evil.com', 'demo.myshopify.com.evil.com', '', null, '-x.myshopify.com', 'a b']) {
      expect(normalizeShop(v)).toBeNull()
    }
  })
})

describe('mcpEnabledFor', () => {
  it('reads the allowlist, * means everyone, unset means nobody', () => {
    expect(mcpEnabledFor(SHOP, 'a.myshopify.com, demo.myshopify.com')).toBe(true)
    expect(mcpEnabledFor(SHOP, 'a.myshopify.com')).toBe(false)
    expect(mcpEnabledFor(SHOP, '*')).toBe(true)
    expect(mcpEnabledFor(SHOP, '')).toBe(false)
    delete process.env.MCP_ENABLED_SHOPS
    expect(mcpEnabledFor(SHOP)).toBe(false)
  })
})

describe('redirect URIs', () => {
  it('allows https, loopback http and private-use schemes', () => {
    for (const u of [REDIRECT, 'http://localhost:6274/cb', 'http://127.0.0.1:33418/', 'cursor://anysphere.cursor-mcp/oauth/callback']) {
      expect(isAcceptableRedirectUri(u)).toBe(true)
    }
  })
  it('refuses plain http, dangerous schemes and fragments', () => {
    for (const u of ['http://evil.com/cb', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://a.com/cb#frag', 'not a url']) {
      expect(isAcceptableRedirectUri(u)).toBe(false)
    }
  })
})

describe('registerClient', () => {
  it('stores a public client and returns RFC 7591 metadata', async () => {
    const db = memoryDb()
    const res = await registerClient(db, { client_name: 'Claude', redirect_uris: [REDIRECT] })
    expect(res.client_id).toBeTruthy()
    expect(res.token_endpoint_auth_method).toBe('none')
    expect(db.tables.mcpClient[0]).toMatchObject({ name: 'Claude', redirectUris: [REDIRECT] })
  })
  it('refuses confidential clients, bad URIs and unknown grants', async () => {
    const db = memoryDb()
    await expect(registerClient(db, { redirect_uris: [] })).rejects.toThrow(OAuthError)
    await expect(registerClient(db, { redirect_uris: ['http://evil.com'] })).rejects.toThrow(/not allowed/)
    await expect(registerClient(db, { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' })).rejects.toThrow(/public/)
    await expect(registerClient(db, { redirect_uris: [REDIRECT], grant_types: ['client_credentials'] })).rejects.toThrow(/grant/)
  })
  it('cleans the client name', async () => {
    const db = memoryDb()
    const res = await registerClient(db, { client_name: '<b>Evil</b>\n'.padEnd(200, 'x'), redirect_uris: [REDIRECT] })
    expect(res.client_name).not.toMatch(/[<>\n]/)
    expect(res.client_name.length).toBeLessThanOrEqual(80)
  })
})

async function registered(db) {
  const { client_id } = await registerClient(db, { client_name: 'Claude', redirect_uris: [REDIRECT] })
  return client_id
}

function authorizeParams(clientId, extra = {}) {
  return new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: RESOURCE,
    ...extra,
  })
}

describe('parseAuthorizeRequest', () => {
  it('accepts a correct request', async () => {
    const db = memoryDb()
    const clientId = await registered(db)
    const req = await parseAuthorizeRequest(db, authorizeParams(clientId), { resourceUrl: RESOURCE })
    expect(req).toMatchObject({ clientId, clientName: 'Claude', redirectUri: REDIRECT, state: 'xyz', resource: RESOURCE })
  })
  it('never redirects to an unregistered URI', async () => {
    const db = memoryDb()
    const clientId = await registered(db)
    const err = await parseAuthorizeRequest(db, authorizeParams(clientId, { redirect_uri: 'https://evil.com/cb' }), { resourceUrl: RESOURCE }).catch((e) => e)
    expect(err.redirectable).toBeFalsy()
    const unknown = await parseAuthorizeRequest(db, authorizeParams('nope'), { resourceUrl: RESOURCE }).catch((e) => e)
    expect(unknown.code).toBe('invalid_client')
  })
  it('requires PKCE S256 and our resource', async () => {
    const db = memoryDb()
    const clientId = await registered(db)
    for (const extra of [{ code_challenge_method: 'plain' }, { code_challenge: 'short' }, { resource: 'https://other/mcp' }, { response_type: 'token' }]) {
      const err = await parseAuthorizeRequest(db, authorizeParams(clientId, extra), { resourceUrl: RESOURCE }).catch((e) => e)
      expect(err).toBeInstanceOf(OAuthError)
      expect(err.redirectable).toBe(true)
    }
  })
  it('binds to our resource when the client leaves it out', async () => {
    const db = memoryDb()
    const clientId = await registered(db)
    const params = authorizeParams(clientId)
    params.delete('resource')
    expect((await parseAuthorizeRequest(db, params, { resourceUrl: RESOURCE })).resource).toBe(RESOURCE)
  })
})

describe('tickets', () => {
  it('round-trip within their label and lifetime', () => {
    const t = signTicket('signin', { a: 1 }, { now: 1000, ttlMs: 500 })
    expect(verifyTicket('signin', t, { now: 1200 })).toMatchObject({ a: 1 })
    expect(verifyTicket('consent', t, { now: 1200 })).toBeNull()
    expect(verifyTicket('signin', t, { now: 1600 })).toBeNull()
    expect(verifyTicket('signin', t.slice(0, -2) + 'xx', { now: 1200 })).toBeNull()
    expect(verifyTicket('signin', 'junk', { now: 1200 })).toBeNull()
  })
})

describe('Shopify sign-in helpers', () => {
  it('checks the callback HMAC', () => {
    const params = new URLSearchParams({ code: 'c', shop: SHOP, state: 's', timestamp: '1' })
    const message = 'code=c&shop=demo.myshopify.com&state=s&timestamp=1'
    params.set('hmac', createHmac('sha256', 'test-secret').update(message).digest('hex'))
    expect(validShopifyHmac(params)).toBe(true)
    params.set('shop', 'evil.myshopify.com')
    expect(validShopifyHmac(params)).toBe(false)
  })
  it('asks Shopify for a per-user token', () => {
    const url = new URL(shopifyAuthorizeUrl({ shop: SHOP, apiKey: 'k', scopes: 'write_products', redirectUri: 'https://app/cb', state: 's' }))
    expect(url.hostname).toBe(SHOP)
    expect(url.searchParams.getAll('grant_options[]')).toEqual(['per-user'])
  })
})

async function codeFor(db, clientId, now = new Date()) {
  return issueAuthCode(db, { clientId, shop: SHOP, userId: 42, codeChallenge: challenge, redirectUri: REDIRECT, resource: RESOURCE }, now)
}

describe('code exchange', () => {
  it('issues tokens once, and stores only hashes', async () => {
    const db = memoryDb()
    const clientId = await registered(db)
    const code = await codeFor(db, clientId)
    const res = await exchangeAuthCode(db, { code, codeVerifier: verifier, clientId, redirectUri: REDIRECT, resource: RESOURCE })
    expect(res).toMatchObject({ token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000 })
    const grant = db.tables.mcpGrant[0]
    expect(grant).toMatchObject({ shop: SHOP, userId: '42', clientName: 'Claude' })
    expect(JSON.stringify(db.tables)).not.toContain(res.access_token)
    expect(JSON.stringify(db.tables)).not.toContain(code)
    await expect(exchangeAuthCode(db, { code, codeVerifier: verifier, clientId, redirectUri: REDIRECT })).rejects.toThrow(/invalid or expired/)
  })
  it('refuses a wrong verifier, client, redirect or an expired code', async () => {
    const db = memoryDb()
    const clientId = await registered(db)
    const other = await registered(db)
    const bad = [
      { codeVerifier: 'w'.repeat(50) },
      { clientId: other },
      { redirectUri: 'https://claude.ai/other' },
    ]
    for (const override of bad) {
      const code = await codeFor(db, clientId)
      await expect(exchangeAuthCode(db, { code, codeVerifier: verifier, clientId, redirectUri: REDIRECT, ...override })).rejects.toThrow(OAuthError)
    }
    const old = await codeFor(db, clientId, new Date(Date.now() - CODE_TTL_MS - 1000))
    await expect(exchangeAuthCode(db, { code: old, codeVerifier: verifier, clientId, redirectUri: REDIRECT })).rejects.toThrow(/expired/)
  })
})

describe('access and refresh tokens', () => {
  async function connected() {
    const db = memoryDb()
    const clientId = await registered(db)
    const code = await codeFor(db, clientId)
    const tokens = await exchangeAuthCode(db, { code, codeVerifier: verifier, clientId, redirectUri: REDIRECT })
    return { db, clientId, tokens }
  }

  it('verifies a live access token and refuses others', async () => {
    const { db, tokens } = await connected()
    expect((await verifyAccessToken(db, tokens.access_token))?.shop).toBe(SHOP)
    expect(await verifyAccessToken(db, 'mcpat_wrong')).toBeNull()
    expect(await verifyAccessToken(db, tokens.refresh_token)).toBeNull()
    const later = new Date(Date.now() + ACCESS_TTL_MS + 1000)
    expect(await verifyAccessToken(db, tokens.access_token, later)).toBeNull()
  })

  it('stops working when the shop leaves the allowlist', async () => {
    const { db, tokens } = await connected()
    process.env.MCP_ENABLED_SHOPS = 'other.myshopify.com'
    expect(await verifyAccessToken(db, tokens.access_token)).toBeNull()
  })

  it('rotates the refresh token; the old one stops working', async () => {
    const { db, clientId, tokens } = await connected()
    const next = await refreshGrant(db, { refreshToken: tokens.refresh_token, clientId })
    expect(next.refresh_token).not.toBe(tokens.refresh_token)
    expect(await verifyAccessToken(db, tokens.access_token)).toBeNull()
    expect(await verifyAccessToken(db, next.access_token)).not.toBeNull()
    await expect(refreshGrant(db, { refreshToken: tokens.refresh_token, clientId })).rejects.toThrow(OAuthError)
  })

  it('refuses a refresh from another client', async () => {
    const { db, tokens } = await connected()
    await expect(refreshGrant(db, { refreshToken: tokens.refresh_token, clientId: 'other' })).rejects.toThrow(OAuthError)
  })

  it('revokes one grant, a whole shop, and erases on redact', async () => {
    const { db, tokens } = await connected()
    const [grant] = await listGrants(db, SHOP)
    expect(grant.clientName).toBe('Claude')
    expect(await revokeGrant(db, 'other.myshopify.com', grant.id)).toBe(false)
    expect(await revokeGrant(db, SHOP, grant.id)).toBe(true)
    expect(await verifyAccessToken(db, tokens.access_token)).toBeNull()
    expect(await listGrants(db, SHOP)).toEqual([])

    const second = await connected()
    expect(await revokeShopGrants(second.db, SHOP)).toBe(1)
    expect(await verifyAccessToken(second.db, second.tokens.access_token)).toBeNull()
    await deleteShopMcpData(second.db, SHOP)
    expect(second.db.tables.mcpGrant).toEqual([])
    await expect(revokeShopGrants(second.db, '')).rejects.toThrow(TypeError)
  })
})

describe('redirectWith', () => {
  it('keeps existing query and skips empty values', () => {
    const url = new URL(redirectWith('https://a.com/cb?x=1', { code: 'c', state: null }))
    expect(url.searchParams.get('x')).toBe('1')
    expect(url.searchParams.get('code')).toBe('c')
    expect(url.searchParams.has('state')).toBe(false)
  })
})

it('sha256 is hex', () => {
  expect(sha256('a')).toMatch(/^[0-9a-f]{64}$/)
})

describe('clientAllowsRedirect', () => {
  const client = { redirectUris: ['https://claude.ai/api/mcp/auth_callback', 'http://localhost:33418/callback', 'http://127.0.0.1/callback'] }

  it('matches https redirects exactly', () => {
    expect(clientAllowsRedirect(client, 'https://claude.ai/api/mcp/auth_callback')).toBe(true)
    expect(clientAllowsRedirect(client, 'https://claude.ai/api/mcp/auth_callback/')).toBe(false)
    expect(clientAllowsRedirect(client, 'https://claude.ai:8443/api/mcp/auth_callback')).toBe(false)
    expect(clientAllowsRedirect(client, 'https://evil.example/api/mcp/auth_callback')).toBe(false)
  })

  it('ignores the port on loopback redirects (RFC 8252), as Claude Code needs', () => {
    expect(clientAllowsRedirect(client, 'http://localhost:51234/callback')).toBe(true)
    expect(clientAllowsRedirect(client, 'http://localhost/callback')).toBe(true)
    expect(clientAllowsRedirect(client, 'http://127.0.0.1:9999/callback')).toBe(true)
  })

  it('still checks the loopback host, path and scheme', () => {
    expect(clientAllowsRedirect(client, 'http://localhost:51234/other')).toBe(false)
    expect(clientAllowsRedirect(client, 'http://[::1]:51234/callback')).toBe(false)
    expect(clientAllowsRedirect(client, 'https://localhost:51234/callback')).toBe(false)
    expect(clientAllowsRedirect(client, 'http://user:pw@localhost:1/callback')).toBe(false)
    expect(clientAllowsRedirect({ redirectUris: null }, 'http://localhost/callback')).toBe(false)
  })
})
