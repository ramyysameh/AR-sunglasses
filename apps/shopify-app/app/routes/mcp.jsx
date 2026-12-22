import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import prisma from '../db.server'
import { unauthenticated } from '../shopify.server'
import { appOrigin, mcpResourceUrl, verifyAccessToken, MCP_SCOPE } from '../mcpAuth.server'
import { buildMcpServer } from '../mcpTools.server'
import { engineUrlFor, json, preflight, unauthorized, withCors } from '../mcpHttp.server'
import { allowRequest } from '../mcpRateLimit.server'
import { mcpPlanActive } from '../mcpPlan.server'

// The merchant MCP endpoint (spec 2026-12-22-merchant-mcp-server-design.md).
// Streamable HTTP, stateless: every POST builds a fresh server for the shop the
// bearer token belongs to. GET (a server-to-client stream) is not offered.

const CALLS_PER_MINUTE = 120

const notAllowed = () => withCors(new Response(
  JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }),
  { status: 405, headers: { Allow: 'POST, OPTIONS', 'Content-Type': 'application/json' } },
))

// React Router sends OPTIONS (a browser's CORS preflight) to the loader.
export const loader = ({ request }) => (request.method === 'OPTIONS' ? preflight() : notAllowed())

export const action = async ({ request }) => {
  if (request.method === 'OPTIONS') return preflight()
  if (request.method !== 'POST') return notAllowed()

  const header = request.headers.get('authorization') ?? ''
  const token = header.match(/^Bearer\s+(\S+)$/i)?.[1]
  if (!token) return unauthorized(request)
  const grant = await verifyAccessToken(prisma, token)
  if (!grant) return unauthorized(request, 'The access token is invalid or expired.')

  if (!allowRequest(`mcp:${grant.id}`, CALLS_PER_MINUTE, 60_000)) {
    return json({ error: 'rate_limited', error_description: 'Too many requests. Wait a minute.' }, { status: 429 })
  }

  let admin
  try {
    ({ admin } = await unauthenticated.admin(grant.shop))
  } catch (error) {
    console.error('mcp: no offline session for', grant.shop, error)
    return unauthorized(request, 'AR Try-on is no longer installed on this store.')
  }

  // Checked on every request, so a lapsed plan takes effect at once and a new
  // plan works again without signing in again.
  const planActive = await mcpPlanActive({ db: prisma, shop: grant.shop, admin })
  const server = buildMcpServer({ shop: grant.shop, admin, engineUrl: engineUrlFor(request), planActive })
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  try {
    await server.connect(transport)
    const response = await transport.handleRequest(request, {
      authInfo: {
        token,
        clientId: grant.clientId,
        scopes: [MCP_SCOPE],
        expiresAt: Math.floor(grant.accessExpiresAt.getTime() / 1000),
        resource: new URL(mcpResourceUrl(appOrigin(request))),
        extra: { shop: grant.shop },
      },
    })
    return withCors(response)
  } finally {
    await server.close().catch(() => {})
  }
}
