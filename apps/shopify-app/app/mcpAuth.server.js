import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// OAuth 2.1 authorization server for MCP clients (spec
// docs/superpowers/specs/2026-12-22-merchant-mcp-server-design.md).
//
// The merchant proves who they are through Shopify's own sign-in (see
// routes/oauth.shopify-callback.jsx); this module holds everything after that:
// client registration, one-time codes with PKCE, and access/refresh tokens.
// Only SHA-256 hashes of codes and tokens reach the database.

export const ACCESS_TTL_MS = 60 * 60 * 1000 // 1 hour
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
export const CODE_TTL_MS = 5 * 60 * 1000 // 5 minutes
export const TICKET_TTL_MS = 10 * 60 * 1000 // sign-in round trip
const LAST_USED_EVERY_MS = 5 * 60 * 1000

export const MCP_SCOPE = 'tryon'

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/

export class OAuthError extends Error {
  /** @param {string} code RFC 6749 error code @param {string} description */
  constructor(code, description, status = 400) {
    super(description)
    this.code = code
    this.status = status
  }
  toJSON() {
    return { error: this.code, error_description: this.message }
  }
}

export const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const token = (prefix) => `${prefix}_${randomBytes(32).toString('base64url')}`

/** A myshopify domain, lower-cased, or null. Accepts "store" or a full URL. */
export function normalizeShop(input) {
  if (typeof input !== 'string') return null
  let value = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (value && !value.includes('.')) value = `${value}.myshopify.com`
  return SHOP_RE.test(value) ? value : null
}

/**
 * Shops that may connect. MCP_ENABLED_SHOPS is a comma-separated list of
 * myshopify domains, or "*" for every shop. Unset means nobody.
 */
export function mcpEnabledFor(shop, setting = process.env.MCP_ENABLED_SHOPS) {
  if (!shop || !setting) return false
  const list = setting.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  return list.includes('*') || list.includes(shop.toLowerCase())
}

// ---------------------------------------------------------------------------
// URLs

/** The app origin, without a trailing slash. */
export function appOrigin(request, env = process.env) {
  const configured = env.SHOPIFY_APP_URL?.replace(/\/+$/, '')
  return configured || new URL(request.url).origin
}

export const mcpResourceUrl = (origin) => `${origin}/mcp`

function sameResource(a, b) {
  const strip = (u) => String(u).replace(/\/+$/, '')
  return strip(a) === strip(b)
}

// ---------------------------------------------------------------------------
// Client registration (RFC 7591), public clients only.

const BAD_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:'])

/**
 * A redirect URI a client may register: https, http only on a loopback host
 * (RFC 8252 native apps), or a private-use scheme such as cursor:// for
 * desktop apps. No fragments.
 */
export function isAcceptableRedirectUri(uri) {
  let url
  try {
    url = new URL(uri)
  } catch {
    return false
  }
  if (url.hash) return false
  if (BAD_SCHEMES.has(url.protocol)) return false
  if (url.protocol === 'https:') return true
  if (url.protocol === 'http:') {
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  }
  // Private-use scheme: must look like one (letters, then letters/digits/+.-).
  return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol)
}

export async function registerClient(db, body) {
  const meta = body && typeof body === 'object' ? body : {}
  const uris = meta.redirect_uris
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must list 1 to 10 URIs.')
  }
  for (const uri of uris) {
    if (typeof uri !== 'string' || uri.length > 2000 || !isAcceptableRedirectUri(uri)) {
      throw new OAuthError('invalid_redirect_uri', `Redirect URI not allowed: ${String(uri).slice(0, 200)}`)
    }
  }
  const method = meta.token_endpoint_auth_method ?? 'none'
  if (method !== 'none') {
    throw new OAuthError('invalid_client_metadata', 'Only public clients are supported (token_endpoint_auth_method "none").')
  }
  const grants = meta.grant_types ?? ['authorization_code', 'refresh_token']
  if (!Array.isArray(grants) || grants.some((g) => !['authorization_code', 'refresh_token'].includes(g))) {
    throw new OAuthError('invalid_client_metadata', 'Supported grant types: authorization_code, refresh_token.')
  }
  const responseTypes = meta.response_types ?? ['code']
  if (!Array.isArray(responseTypes) || responseTypes.some((t) => t !== 'code')) {
    throw new OAuthError('invalid_client_metadata', 'Supported response type: code.')
  }
  const rawName = typeof meta.client_name === 'string' ? meta.client_name.trim() : ''
  // eslint-disable-next-line no-control-regex
  const name = (rawName || 'AI assistant').replace(/[\u0000-\u001f<>]/g, '').slice(0, 80)

  const client = await db.mcpClient.create({ data: { name, redirectUris: uris } })
  return {
    client_id: client.id,
    client_id_issued_at: Math.floor(new Date(client.createdAt ?? Date.now()).getTime() / 1000),
    client_name: client.name,
    redirect_uris: uris,
    grant_types: grants,
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
}

export async function getClient(db, clientId) {
  if (typeof clientId !== 'string' || !clientId || clientId.length > 100) return null
  return db.mcpClient.findUnique({ where: { id: clientId } })
}

export function clientAllowsRedirect(client, redirectUri) {
  if (!Array.isArray(client?.redirectUris)) return false
  if (client.redirectUris.includes(redirectUri)) return true
  // Native apps (Claude Code, MCP Inspector) listen on a random local port, so
  // for loopback http redirects the port is ignored (RFC 8252 section 7.3).
  // Everything else must match exactly.
  const asked = loopbackWithoutPort(redirectUri)
  return asked !== null && client.redirectUris.some((uri) => loopbackWithoutPort(uri) === asked)
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function loopbackWithoutPort(uri) {
  let url
  try {
    url = new URL(uri)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.username || url.password) return null
  return `http://${url.hostname}${url.pathname}${url.search}`
}

// ---------------------------------------------------------------------------
// Authorization request

/**
 * Checks an /oauth/authorize request. Returns the request to carry through
 * sign-in, or throws. `redirectable` on the error says whether it may be sent
 * back to the client's redirect URI (only once the client and the URI are
 * known to be genuine, RFC 6749 4.1.2.1).
 */
export async function parseAuthorizeRequest(db, params, { resourceUrl }) {
  const get = (k) => {
    const v = params.get(k)
    return v === null ? null : String(v)
  }
  const clientId = get('client_id')
  const redirectUri = get('redirect_uri')
  const client = await getClient(db, clientId)
  if (!client) throw new OAuthError('invalid_client', 'Unknown client. Reconnect from your assistant.')
  if (!redirectUri || !clientAllowsRedirect(client, redirectUri)) {
    throw new OAuthError('invalid_request', 'This redirect address was not registered by the assistant.')
  }
  const fail = (code, message) => {
    const error = new OAuthError(code, message)
    error.redirectable = true
    throw error
  }
  if (get('response_type') !== 'code') fail('unsupported_response_type', 'response_type must be code.')
  const challenge = get('code_challenge')
  if (!challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) fail('invalid_request', 'A PKCE code_challenge is required.')
  if (get('code_challenge_method') !== 'S256') fail('invalid_request', 'code_challenge_method must be S256.')
  const resource = get('resource')
  if (resource && !sameResource(resource, resourceUrl)) fail('invalid_target', 'This server only issues tokens for its own /mcp endpoint.')
  const state = get('state')
  if (state && state.length > 1000) fail('invalid_request', 'state is too long.')
  return {
    clientId: client.id,
    clientName: client.name,
    redirectUri,
    codeChallenge: challenge,
    state,
    resource: resourceUrl,
  }
}

/** The client's redirect URI with query parameters added. */
export function redirectWith(redirectUri, params) {
  const url = new URL(redirectUri)
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined) url.searchParams.set(k, v)
  }
  return url.toString()
}

// ---------------------------------------------------------------------------
// Signed tickets: carry the authorize request through Shopify sign-in and the
// consent form without a table. HMAC with the app secret, short-lived, and
// labelled so a ticket for one step can't be replayed at another.

function ticketMac(secret, label, body) {
  return createHmac('sha256', secret).update(`mcp:${label}:${body}`).digest('base64url')
}

export function signTicket(label, payload, { now = Date.now(), ttlMs = TICKET_TTL_MS, secret = process.env.SHOPIFY_API_SECRET } = {}) {
  if (!secret) throw new Error('mcp ticket: secret is not configured')
  const body = Buffer.from(JSON.stringify({ ...payload, exp: now + ttlMs })).toString('base64url')
  return `${body}.${ticketMac(secret, label, body)}`
}

export function verifyTicket(label, ticket, { now = Date.now(), secret = process.env.SHOPIFY_API_SECRET } = {}) {
  if (!secret || typeof ticket !== 'string') return null
  const dot = ticket.indexOf('.')
  if (dot < 1) return null
  const body = ticket.slice(0, dot)
  const given = Buffer.from(ticket.slice(dot + 1))
  const want = Buffer.from(ticketMac(secret, label, body))
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null
  let payload
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!payload || typeof payload.exp !== 'number' || now > payload.exp) return null
  return payload
}

// ---------------------------------------------------------------------------
// Shopify sign-in helpers

/** Shopify signs its OAuth callback query with the app secret. */
export function validShopifyHmac(searchParams, secret = process.env.SHOPIFY_API_SECRET) {
  const hmac = searchParams.get('hmac')
  if (!secret || !hmac) return false
  const message = [...searchParams.entries()]
    .filter(([k]) => k !== 'hmac' && k !== 'signature')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const want = Buffer.from(createHmac('sha256', secret).update(message).digest('hex'))
  const given = Buffer.from(hmac)
  return given.length === want.length && timingSafeEqual(given, want)
}

/** The app's own Shopify credentials and scopes, from the environment. */
export function shopifyAppConfig(env = process.env) {
  return { apiKey: env.SHOPIFY_API_KEY, apiSecret: env.SHOPIFY_API_SECRET, scopes: env.SCOPES ?? '' }
}

/** Shopify's authorization URL for an online (per-user) token. */
export function shopifyAuthorizeUrl({ shop, apiKey, scopes, redirectUri, state }) {
  const url = new URL(`https://${shop}/admin/oauth/authorize`)
  url.searchParams.set('client_id', apiKey)
  url.searchParams.set('scope', scopes)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('state', state)
  url.searchParams.append('grant_options[]', 'per-user')
  return url.toString()
}

// ---------------------------------------------------------------------------
// Codes and tokens

export async function issueAuthCode(db, { clientId, shop, userId, codeChallenge, redirectUri, resource }, now = new Date()) {
  const code = token('mcpac')
  await db.mcpAuthCode.create({
    data: {
      codeHash: sha256(code),
      clientId,
      shop,
      userId: String(userId),
      codeChallenge,
      redirectUri,
      resource,
      expiresAt: new Date(now.getTime() + CODE_TTL_MS),
    },
  })
  return code
}

const s256 = (verifier) => createHash('sha256').update(verifier).digest('base64url')

function tokenResponse({ access, refresh }) {
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    refresh_token: refresh,
    scope: MCP_SCOPE,
  }
}

function freshTokens(now) {
  const access = token('mcpat')
  const refresh = token('mcprt')
  return {
    access,
    refresh,
    data: {
      accessHash: sha256(access),
      accessExpiresAt: new Date(now.getTime() + ACCESS_TTL_MS),
      refreshHash: sha256(refresh),
      refreshExpiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
    },
  }
}

export async function exchangeAuthCode(db, { code, codeVerifier, clientId, redirectUri, resource }, now = new Date()) {
  const invalid = () => new OAuthError('invalid_grant', 'The authorization code is invalid or expired. Connect again.')
  if (typeof code !== 'string' || !code) throw invalid()
  if (typeof codeVerifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) {
    throw new OAuthError('invalid_request', 'A valid code_verifier is required.')
  }
  const row = await db.mcpAuthCode.findUnique({ where: { codeHash: sha256(code) } })
  if (!row || row.usedAt || row.expiresAt <= now) throw invalid()
  if (row.clientId !== clientId || row.redirectUri !== redirectUri) throw invalid()
  if (resource && !sameResource(resource, row.resource)) throw new OAuthError('invalid_target', 'Wrong resource for this code.')
  if (s256(codeVerifier) !== row.codeChallenge) throw invalid()
  // One use only, even if two requests race: the update matches only while
  // usedAt is still null.
  const { count } = await db.mcpAuthCode.updateMany({
    where: { codeHash: row.codeHash, usedAt: null },
    data: { usedAt: now },
  })
  if (count !== 1) throw invalid()

  const client = await getClient(db, clientId)
  const tokens = freshTokens(now)
  await db.mcpGrant.create({
    data: {
      clientId,
      clientName: client?.name ?? 'AI assistant',
      shop: row.shop,
      userId: row.userId,
      ...tokens.data,
    },
  })
  return tokenResponse(tokens)
}

export async function refreshGrant(db, { refreshToken, clientId }, now = new Date()) {
  const invalid = () => new OAuthError('invalid_grant', 'The refresh token is invalid or expired. Connect again.')
  if (typeof refreshToken !== 'string' || !refreshToken) throw invalid()
  const oldHash = sha256(refreshToken)
  const grant = await db.mcpGrant.findUnique({ where: { refreshHash: oldHash } })
  if (!grant || grant.revokedAt || grant.refreshExpiresAt <= now || grant.clientId !== clientId) throw invalid()
  if (!mcpEnabledFor(grant.shop)) throw invalid()
  const tokens = freshTokens(now)
  // Rotation: the old refresh token stops working the moment this succeeds,
  // and only one of two racing refreshes can win.
  const { count } = await db.mcpGrant.updateMany({
    where: { id: grant.id, refreshHash: oldHash, revokedAt: null },
    data: { ...tokens.data, lastUsedAt: now },
  })
  if (count !== 1) throw invalid()
  return tokenResponse(tokens)
}

/** The live grant for an access token, or null. */
export async function verifyAccessToken(db, accessToken, now = new Date()) {
  if (typeof accessToken !== 'string' || !accessToken.startsWith('mcpat_')) return null
  const grant = await db.mcpGrant.findUnique({ where: { accessHash: sha256(accessToken) } })
  if (!grant || grant.revokedAt || grant.accessExpiresAt <= now) return null
  if (!mcpEnabledFor(grant.shop)) return null
  if (!grant.lastUsedAt || now - grant.lastUsedAt > LAST_USED_EVERY_MS) {
    try {
      await db.mcpGrant.update({ where: { id: grant.id }, data: { lastUsedAt: now } })
    } catch (error) {
      console.error('mcp grant lastUsedAt update failed', error)
    }
  }
  return grant
}

// ---------------------------------------------------------------------------
// Merchant-facing management

export async function listGrants(db, shop) {
  return db.mcpGrant.findMany({
    where: { shop, revokedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true, clientName: true, createdAt: true, lastUsedAt: true },
  })
}

export async function revokeGrant(db, shop, grantId, now = new Date()) {
  if (!shop || typeof grantId !== 'string' || !grantId) return false
  const { count } = await db.mcpGrant.updateMany({
    where: { id: grantId, shop, revokedAt: null },
    data: { revokedAt: now },
  })
  return count > 0
}

export async function revokeShopGrants(db, shop, now = new Date()) {
  if (!shop || typeof shop !== 'string') throw new TypeError('revokeShopGrants: shop is required')
  const { count } = await db.mcpGrant.updateMany({
    where: { shop, revokedAt: null },
    data: { revokedAt: now },
  })
  return count
}

/** shop/redact: erase the rows outright. */
export async function deleteShopMcpData(db, shop) {
  if (!shop || typeof shop !== 'string') throw new TypeError('deleteShopMcpData: shop is required')
  await db.mcpGrant.deleteMany({ where: { shop } })
  await db.mcpAuthCode.deleteMany({ where: { shop } })
}
