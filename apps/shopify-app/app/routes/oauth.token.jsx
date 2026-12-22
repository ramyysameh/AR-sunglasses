import prisma from '../db.server'
import { OAuthError, exchangeAuthCode, refreshGrant } from '../mcpAuth.server'
import { json, oauthError, preflight } from '../mcpHttp.server'

// Token endpoint: authorization code (with PKCE) or refresh token in, tokens out.
// React Router sends OPTIONS (a browser's CORS preflight) to the loader.
export const loader = ({ request }) => (request.method === 'OPTIONS' ? preflight() : json({ error: 'method_not_allowed' }, { status: 405 }))

export const action = async ({ request }) => {
  if (request.method === 'OPTIONS') return preflight()
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, { status: 405 })
  let params
  try {
    const type = request.headers.get('content-type') ?? ''
    params = type.includes('application/json')
      ? new URLSearchParams(Object.entries(await request.json()).map(([k, v]) => [k, String(v)]))
      : new URLSearchParams(await request.text())
  } catch {
    return oauthError(new OAuthError('invalid_request', 'Send the token request as form data.'))
  }
  const grantType = params.get('grant_type')
  try {
    if (grantType === 'authorization_code') {
      return json(await exchangeAuthCode(prisma, {
        code: params.get('code'),
        codeVerifier: params.get('code_verifier'),
        clientId: params.get('client_id'),
        redirectUri: params.get('redirect_uri'),
        resource: params.get('resource'),
      }))
    }
    if (grantType === 'refresh_token') {
      return json(await refreshGrant(prisma, {
        refreshToken: params.get('refresh_token'),
        clientId: params.get('client_id'),
      }))
    }
    throw new OAuthError('unsupported_grant_type', 'Supported grant types: authorization_code, refresh_token.')
  } catch (error) {
    return oauthError(error)
  }
}
