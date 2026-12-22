import { allowRequest } from '../mcpRateLimit.server'
import { handleA2aRequest } from '../a2aProtocol.server'

// Public A2A endpoint (spec 2026-12-23-a2a-agent-design.md). JSON-RPC 2.0 over
// POST; no sign-in; read-only. The protocol logic lives in a2aProtocol.server.js.

// Public, read-only, no credentials: any origin may call. A2A-Version must be
// allowed or v1.0 browser clients fail the preflight.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, A2A-Version, A2A-Extensions',
  'Access-Control-Max-Age': '86400',
}
const preflight = () => new Response(null, { status: 204, headers: CORS })

const MAX_BODY_BYTES = 16 * 1024
const PER_IP_PER_MINUTE = 60
const GLOBAL_PER_MINUTE = 1200

const reply = (status, json, extra = {}) => new Response(JSON.stringify(json), {
  status,
  headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra },
})
const rpcError = (status, code, message) => reply(status, { jsonrpc: '2.0', id: null, error: { code, message } })

const clientIp = (request) => request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
  || request.headers.get('x-real-ip')?.trim()
  || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  || 'unknown'

const notAllowed = () => reply(
  405,
  { error: 'method_not_allowed', message: 'POST JSON-RPC 2.0 requests here. The agent card is at /.well-known/agent-card.json.' },
  { Allow: 'POST, OPTIONS' },
)

export const loader = ({ request }) => (request.method === 'OPTIONS' ? preflight() : notAllowed())

export const action = async ({ request }) => {
  if (request.method === 'OPTIONS') return preflight()
  if (request.method !== 'POST') return notAllowed()

  if (!allowRequest(`a2a:ip:${clientIp(request)}`, PER_IP_PER_MINUTE, 60_000) || !allowRequest('a2a:global', GLOBAL_PER_MINUTE, 60_000)) {
    return rpcError(429, -32000, 'Rate limited. Wait a minute and try again.')
  }

  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return rpcError(413, -32600, 'Request body is too large (16 KB maximum).')
  let text
  try {
    text = await request.text()
  } catch (error) {
    console.error('a2a: could not read the body', error)
    return rpcError(500, -32603, 'Internal error.')
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return rpcError(413, -32600, 'Request body is too large (16 KB maximum).')

  let body
  try {
    body = JSON.parse(text)
  } catch {
    return rpcError(400, -32700, 'Parse error: the body is not valid JSON.')
  }

  try {
    const { default: prisma } = await import('../db.server')
    const { status, json } = await handleA2aRequest(body, { prisma, now: new Date(), version: request.headers.get('a2a-version') })
    return reply(status, json)
  } catch (error) {
    console.error('a2a: unexpected failure', error)
    return rpcError(500, -32603, 'Internal error.')
  }
}
