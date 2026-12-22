import prisma from '../db.server'
import { OAuthError, registerClient } from '../mcpAuth.server'
import { json, oauthError, preflight } from '../mcpHttp.server'
import { allowRequest } from '../mcpRateLimit.server'

// Dynamic Client Registration (RFC 7591). Claude, ChatGPT and other MCP
// clients register themselves here before sending the merchant to sign in.
// React Router sends OPTIONS (a browser's CORS preflight) to the loader.
export const loader = ({ request }) => (request.method === 'OPTIONS' ? preflight() : json({ error: 'method_not_allowed' }, { status: 405 }))

export const action = async ({ request }) => {
  if (request.method === 'OPTIONS') return preflight()
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, { status: 405 })
  if (!allowRequest(`register:${clientIp(request)}`, 20, 60 * 60 * 1000)) {
    return json({ error: 'slow_down', error_description: 'Too many registrations. Try again later.' }, { status: 429 })
  }
  let body
  try {
    body = await request.json()
  } catch {
    return oauthError(new OAuthError('invalid_client_metadata', 'Send the client metadata as JSON.'))
  }
  try {
    return json(await registerClient(prisma, body), { status: 201 })
  } catch (error) {
    return oauthError(error)
  }
}

function clientIp(request) {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
}
