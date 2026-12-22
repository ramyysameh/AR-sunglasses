import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHash, createHmac } from 'node:crypto'

// The whole connection, in process: discovery -> registration -> store form ->
// Shopify sign-in callback -> consent -> token -> /mcp call -> refresh ->
// uninstall. Shopify's token endpoint is faked; everything else is the real
// route code over an in-memory database.

const SHOP = 'demo.myshopify.com'
const ORIGIN = 'https://app.example.com'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
const SECRET = 'test-secret'

const db = vi.hoisted(() => {
  const tables = { mcpClient: [], mcpAuthCode: [], mcpGrant: [], session: [], shopSubscription: [] }
  let seq = 0
  const matches = (row, where) => Object.entries(where).every(([k, v]) => (v === null ? row[k] == null : row[k] === v))
  const model = (name, key, defaults) => ({
    create: async ({ data }) => {
      const row = { ...defaults(), ...data }
      if (!row[key]) row[key] = `${name}-${++seq}`
      tables[name].push(row)
      return { ...row }
    },
    findUnique: async ({ where }) => tables[name].find((r) => matches(r, where)) ?? null,
    findFirst: async ({ where }) => tables[name].find((r) => matches(r, where)) ?? null,
    findMany: async ({ where }) => tables[name].filter((r) => matches(r, where)),
    update: async ({ where, data }) => Object.assign(tables[name].find((r) => matches(r, where)), data),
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
    reset() {
      for (const k of Object.keys(tables)) tables[k] = []
    },
    mcpClient: model('mcpClient', 'id', () => ({ createdAt: new Date() })),
    mcpAuthCode: model('mcpAuthCode', 'codeHash', () => ({ usedAt: null })),
    mcpGrant: model('mcpGrant', 'id', () => ({ revokedAt: null, lastUsedAt: null, createdAt: new Date() })),
    session: model('session', 'id', () => ({})),
    shopSubscription: model('shopSubscription', 'shop', () => ({})),
  }
})

vi.mock('../app/db.server.js', () => ({ default: db }))
vi.mock('../app/shopify.server.js', () => ({
  unauthenticated: { admin: async (shop) => ({ admin: { shop, graphql: async () => Response.json({ data: { currentAppInstallation: { activeSubscriptions: [] } } }) } }) },
  authenticate: {
    webhook: async () => ({ shop: SHOP, topic: 'APP_UNINSTALLED', session: { id: 'offline_demo' } }),
  },
}))
// A tiny stand-in for the real tools: proves which shop the server was built for.
vi.mock('../app/mcpTools.server.js', async () => {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
  return {
    buildMcpServer: ({ shop, planActive }) => {
      const server = new McpServer({ name: 'test', version: '1.0.0' })
      server.registerTool('whoami', { description: 'shop', inputSchema: {} }, async () => ({ content: [{ type: 'text', text: `${shop} plan=${planActive}` }] }))
      return server
    },
  }
})

const metadataRoute = await import('../app/routes/[.well-known].oauth-protected-resource.jsx')
const asMetadataRoute = await import('../app/routes/[.well-known].oauth-authorization-server.jsx')
const registerRoute = await import('../app/routes/oauth.register.jsx')
const authorizeRoute = await import('../app/routes/oauth.authorize.jsx')
const callbackRoute = await import('../app/routes/oauth.shopify-callback.jsx')
const consentRoute = await import('../app/routes/oauth.consent.jsx')
const tokenRoute = await import('../app/routes/oauth.token.jsx')
const mcpRoute = await import('../app/routes/mcp.jsx')
const uninstalledRoute = await import('../app/routes/webhooks.app.uninstalled.jsx')
const { resetRateLimits } = await import('../app/mcpRateLimit.server.js')

const verifier = 'x'.repeat(64)
const challenge = createHash('sha256').update(verifier).digest('base64url')

let env
beforeEach(() => {
  env = { ...process.env }
  Object.assign(process.env, {
    SHOPIFY_APP_URL: ORIGIN,
    SHOPIFY_API_KEY: 'api-key',
    SHOPIFY_API_SECRET: SECRET,
    SCOPES: 'write_products',
    MCP_ENABLED_SHOPS: SHOP,
  })
  db.reset()
  db.tables.session.push({ id: 'offline_demo', shop: SHOP, isOnline: false })
  db.tables.shopSubscription.push({ shop: SHOP, status: 'ACTIVE' })
  resetRateLimits()
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (String(url) === `https://${SHOP}/admin/oauth/access_token`) {
      return Response.json({ access_token: 'shpua_x', associated_user: { id: 77, first_name: 'Ramy', last_name: 'S' } })
    }
    throw new Error(`unexpected fetch ${url}`)
  }))
})
afterEach(() => {
  process.env = env
  vi.unstubAllGlobals()
})

const call = (route, kind, request) => route[kind]({ request, params: {}, context: {} })

function form(url, fields) {
  return new Request(url, { method: 'POST', body: new URLSearchParams(fields) })
}

function signedCallbackUrl(params) {
  const message = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&')
  const hmac = createHmac('sha256', SECRET).update(message).digest('hex')
  return `${ORIGIN}/oauth/shopify-callback?${new URLSearchParams({ ...params, hmac })}`
}

function rpc(token, body) {
  return new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
}

const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }

async function connectAssistant() {
  // Registration
  const reg = await call(registerRoute, 'action', new Request(`${ORIGIN}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT] }),
  }))
  expect(reg.status).toBe(201)
  const { client_id: clientId } = await reg.json()

  // Authorize: renders the store form
  const authUrl = `${ORIGIN}/oauth/authorize?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st',
    resource: `${ORIGIN}/mcp`,
  })}`
  const page = await call(authorizeRoute, 'loader', new Request(authUrl))
  expect(page.status).toBe(200)
  expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  const html = await page.text()
  const ticket = html.match(/name="ticket" value="([^"]+)"/)[1]

  // Store submitted: sent to Shopify for a per-user sign-in
  const toShopify = await call(authorizeRoute, 'action', form(authUrl, { ticket, shop: 'demo' }))
  expect(toShopify.status).toBe(302)
  const shopifyUrl = new URL(toShopify.headers.get('location'))
  expect(shopifyUrl.origin).toBe(`https://${SHOP}`)
  expect(shopifyUrl.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/oauth/shopify-callback`)

  // Shopify returns: consent page
  const consentPage = await call(callbackRoute, 'loader', new Request(signedCallbackUrl({
    code: 'shopify-code',
    shop: SHOP,
    state: shopifyUrl.searchParams.get('state'),
    timestamp: '1700000000',
  })))
  expect(consentPage.status).toBe(200)
  const consentHtml = await consentPage.text()
  expect(consentHtml).toContain('claude.ai')
  expect(consentHtml).toContain('Ramy S')
  const consentTicket = consentHtml.match(/name="ticket" value="([^"]+)"/)[1]

  // Allow: back to the assistant with a code
  const back = await call(consentRoute, 'action', form(`${ORIGIN}/oauth/consent`, { ticket: consentTicket, decision: 'allow' }))
  expect(back.status).toBe(302)
  const backUrl = new URL(back.headers.get('location'))
  expect(`${backUrl.origin}${backUrl.pathname}`).toBe(REDIRECT)
  expect(backUrl.searchParams.get('state')).toBe('st')

  // Token
  const tokenRes = await call(tokenRoute, 'action', form(`${ORIGIN}/oauth/token`, {
    grant_type: 'authorization_code',
    code: backUrl.searchParams.get('code'),
    code_verifier: verifier,
    client_id: clientId,
    redirect_uri: REDIRECT,
    resource: `${ORIGIN}/mcp`,
  }))
  expect(tokenRes.status).toBe(200)
  return { clientId, tokens: await tokenRes.json() }
}

describe('discovery', () => {
  it('serves both metadata documents', async () => {
    const pr = await (await call(metadataRoute, 'loader', new Request(`${ORIGIN}/.well-known/oauth-protected-resource`))).json()
    expect(pr).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] })
    const as = await (await call(asMetadataRoute, 'loader', new Request(`${ORIGIN}/.well-known/oauth-authorization-server`))).json()
    expect(as).toMatchObject({ issuer: ORIGIN, code_challenge_methods_supported: ['S256'], registration_endpoint: `${ORIGIN}/oauth/register` })
  })

  it('/mcp without a token answers 401 pointing at the metadata', async () => {
    const res = await call(mcpRoute, 'action', rpc(null, INIT))
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`)
    expect(res.headers.get('access-control-expose-headers')).toContain('WWW-Authenticate')
    const bad = await call(mcpRoute, 'action', rpc('mcpat_nope', INIT))
    expect(bad.status).toBe(401)
  })

  it('answers a browser preflight on every endpoint (React Router routes OPTIONS to the loader)', async () => {
    const options = (path) => new Request(`${ORIGIN}${path}`, { method: 'OPTIONS', headers: { Origin: 'https://inspector.example', 'Access-Control-Request-Method': 'POST' } })
    for (const [route, path] of [
      [mcpRoute, '/mcp'],
      [registerRoute, '/oauth/register'],
      [tokenRoute, '/oauth/token'],
      [metadataRoute, '/.well-known/oauth-protected-resource'],
      [asMetadataRoute, '/.well-known/oauth-authorization-server'],
    ]) {
      const res = await call(route, 'loader', options(path))
      expect(res.status, path).toBe(204)
      expect(res.headers.get('access-control-allow-origin'), path).toBe('*')
      expect(res.headers.get('access-control-allow-headers'), path).toMatch(/authorization/i)
    }
  })

  it('GET /mcp is not offered', async () => {
    expect((await call(mcpRoute, 'loader', new Request(`${ORIGIN}/mcp`))).status).toBe(405)
  })
})

describe('connecting an assistant', () => {
  it('runs end to end and the token reaches the right shop', async () => {
    const { tokens } = await connectAssistant()
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600 })

    const init = await call(mcpRoute, 'action', rpc(tokens.access_token, INIT))
    expect(init.status).toBe(200)
    expect((await init.json()).result.serverInfo).toBeTruthy()

    const res = await call(mcpRoute, 'action', rpc(tokens.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'whoami', arguments: {} } }))
    expect((await res.json()).result.content[0].text).toBe(`${SHOP} plan=true`)
  })

  it('refreshes, and uninstalling cuts access', async () => {
    const { clientId, tokens } = await connectAssistant()
    const refreshed = await call(tokenRoute, 'action', form(`${ORIGIN}/oauth/token`, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
    }))
    expect(refreshed.status).toBe(200)
    const next = await refreshed.json()
    expect((await call(mcpRoute, 'action', rpc(tokens.access_token, INIT))).status).toBe(401)
    expect((await call(mcpRoute, 'action', rpc(next.access_token, INIT))).status).toBe(200)

    await call(uninstalledRoute, 'action', new Request(`${ORIGIN}/webhooks/app/uninstalled`, { method: 'POST' }))
    expect((await call(mcpRoute, 'action', rpc(next.access_token, INIT))).status).toBe(401)
  })

  it('a store without an active plan is sent to the plans after signing in', async () => {
    db.tables.shopSubscription = [{ shop: SHOP, status: 'CANCELLED', graceEndsAt: new Date(Date.now() + 86400000) }]
    const reg = await call(registerRoute, 'action', new Request(`${ORIGIN}/oauth/register`, {
      method: 'POST', body: JSON.stringify({ redirect_uris: [REDIRECT] }), headers: { 'Content-Type': 'application/json' },
    }))
    const { client_id: clientId } = await reg.json()
    const { signTicket } = await import('../app/mcpAuth.server.js')
    const state = signTicket('shopify', { clientId, clientName: 'x', shop: SHOP, redirectUri: REDIRECT, codeChallenge: challenge, state: 's', resource: `${ORIGIN}/mcp` })
    const res = await call(callbackRoute, 'loader', new Request(signedCallbackUrl({ code: 'c', shop: SHOP, state, timestamp: '1' })))
    expect(res.status).toBe(402)
    const html = await res.text()
    expect(html).toContain('Choose a plan')
    expect(html).toContain('pricing_plans')
    expect(html).not.toContain('name="ticket"')
  })

  it('a plan that lapses after connecting keeps the connection but turns the tools off', async () => {
    const { tokens } = await connectAssistant()
    db.tables.shopSubscription = [{ shop: SHOP, status: 'CANCELLED' }]
    const res = await call(mcpRoute, 'action', rpc(tokens.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'whoami', arguments: {} } }))
    expect(res.status).toBe(200)
    expect((await res.json()).result.content[0].text).toBe(`${SHOP} plan=false`)
  })

  it('cancel sends the assistant access_denied and no code', async () => {
    const reg = await call(registerRoute, 'action', new Request(`${ORIGIN}/oauth/register`, {
      method: 'POST', body: JSON.stringify({ redirect_uris: [REDIRECT] }), headers: { 'Content-Type': 'application/json' },
    }))
    const { client_id: clientId } = await reg.json()
    const { signTicket } = await import('../app/mcpAuth.server.js')
    const ticket = signTicket('consent', { clientId, shop: SHOP, userId: '1', redirectUri: REDIRECT, codeChallenge: challenge, state: 's', resource: `${ORIGIN}/mcp` })
    const res = await call(consentRoute, 'action', form(`${ORIGIN}/oauth/consent`, { ticket, decision: 'deny' }))
    const url = new URL(res.headers.get('location'))
    expect(url.searchParams.get('error')).toBe('access_denied')
    expect(url.searchParams.has('code')).toBe(false)
    expect(db.tables.mcpAuthCode).toHaveLength(0)
  })

  it('refuses a store without the app, a forged callback, and a store not on the allowlist', async () => {
    const reg = await call(registerRoute, 'action', new Request(`${ORIGIN}/oauth/register`, {
      method: 'POST', body: JSON.stringify({ redirect_uris: [REDIRECT] }), headers: { 'Content-Type': 'application/json' },
    }))
    const { client_id: clientId } = await reg.json()
    const { signTicket } = await import('../app/mcpAuth.server.js')
    const state = signTicket('shopify', { clientId, clientName: 'x', shop: SHOP, redirectUri: REDIRECT, codeChallenge: challenge, state: 's', resource: `${ORIGIN}/mcp` })

    const forged = new URL(signedCallbackUrl({ code: 'c', shop: SHOP, state, timestamp: '1' }))
    forged.searchParams.set('hmac', '0'.repeat(64))
    expect((await call(callbackRoute, 'loader', new Request(forged))).status).toBe(400)

    db.tables.session = []
    const notInstalled = await call(callbackRoute, 'loader', new Request(signedCallbackUrl({ code: 'c', shop: SHOP, state, timestamp: '1' })))
    expect(await notInstalled.text()).toContain('not installed')

    process.env.MCP_ENABLED_SHOPS = 'someone-else.myshopify.com'
    const ticket = signTicket('authorize', { clientId, clientName: 'x', redirectUri: REDIRECT, codeChallenge: challenge, state: 's', resource: `${ORIGIN}/mcp` })
    const refused = await call(authorizeRoute, 'action', form(`${ORIGIN}/oauth/authorize`, { ticket, shop: SHOP }))
    expect(refused.status).toBe(400)
    expect(await refused.text()).toContain('available for this store yet')
  })

  it('sends PKCE and resource errors back to the registered redirect only', async () => {
    const reg = await call(registerRoute, 'action', new Request(`${ORIGIN}/oauth/register`, {
      method: 'POST', body: JSON.stringify({ redirect_uris: [REDIRECT] }), headers: { 'Content-Type': 'application/json' },
    }))
    const { client_id: clientId } = await reg.json()
    const base = { client_id: clientId, response_type: 'code', code_challenge: challenge, code_challenge_method: 'plain', state: 's' }
    const toClient = await call(authorizeRoute, 'loader', new Request(`${ORIGIN}/oauth/authorize?${new URLSearchParams({ ...base, redirect_uri: REDIRECT })}`))
    expect(toClient.status).toBe(302)
    expect(new URL(toClient.headers.get('location')).searchParams.get('error')).toBe('invalid_request')
    const evil = await call(authorizeRoute, 'loader', new Request(`${ORIGIN}/oauth/authorize?${new URLSearchParams({ ...base, redirect_uri: 'https://evil.com/cb' })}`))
    expect(evil.status).toBe(400)
    expect(evil.headers.get('location')).toBeNull()
  })
})
