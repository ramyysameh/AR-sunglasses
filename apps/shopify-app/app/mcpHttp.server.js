import { OAuthError, appOrigin, mcpResourceUrl, MCP_SCOPE } from './mcpAuth.server.js'

// HTTP helpers shared by the MCP and OAuth routes.

// Bearer tokens, no cookies: any origin may call these endpoints (browser-based
// MCP clients such as the MCP Inspector need it). The sign-in pages themselves
// are plain navigations and get no CORS headers.
export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version',
  'Access-Control-Max-Age': '86400',
}

export function withCors(response) {
  for (const [k, v] of Object.entries(CORS_HEADERS)) response.headers.set(k, v)
  return response
}

export const preflight = () => new Response(null, { status: 204, headers: CORS_HEADERS })

export function json(body, init = {}) {
  const response = Response.json(body, init)
  response.headers.set('Cache-Control', 'no-store')
  return withCors(response)
}

export function oauthError(error) {
  if (error instanceof OAuthError) return json(error.toJSON(), { status: error.status })
  console.error('mcp oauth: unexpected error', error)
  return json({ error: 'server_error', error_description: 'Something went wrong. Try again.' }, { status: 500 })
}

export function protectedResourceMetadata(request) {
  const origin = appOrigin(request)
  return {
    resource: mcpResourceUrl(origin),
    authorization_servers: [origin],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'AR Try-on',
    resource_documentation: 'https://zendolabs.org/ar-try-on/',
  }
}

export function authorizationServerMetadata(request) {
  const origin = appOrigin(request)
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    scopes_supported: [MCP_SCOPE],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    service_documentation: 'https://zendolabs.org/ar-try-on/',
  }
}

export function protectedResourceMetadataUrl(request) {
  return `${appOrigin(request)}/.well-known/oauth-protected-resource`
}

/** 401 for /mcp, pointing MCP clients at the metadata (RFC 9728 section 5.1). */
export function unauthorized(request, description = 'Sign in to AR Try-on to continue.') {
  const response = json({ error: 'invalid_token', error_description: description }, { status: 401 })
  response.headers.set(
    'WWW-Authenticate',
    `Bearer resource_metadata="${protectedResourceMetadataUrl(request)}", error="invalid_token", error_description="${description.replace(/"/g, "'")}"`,
  )
  return response
}

// ---------------------------------------------------------------------------
// Sign-in pages: small, self-contained HTML. Everything interpolated is escaped.

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const STYLE = `
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f4f1;color:#151515;
    font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
  main{width:min(440px,92vw);background:#fff;border-radius:14px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
  h1{font-size:22px;line-height:1.25;margin:0 0 12px}
  p,li{color:#3d3d3d}
  ul{padding-left:20px;margin:12px 0 20px}
  label{display:block;font-weight:600;margin:16px 0 6px}
  input{width:100%;padding:11px 12px;border:1px solid #c9c9c4;border-radius:8px;font:inherit}
  .row{display:flex;gap:10px;margin-top:22px}
  button{flex:1;padding:12px;border-radius:8px;border:1px solid #151515;font:inherit;font-weight:600;cursor:pointer}
  .primary{background:#151515;color:#fff}
  .secondary{background:#fff;color:#151515}
  .error{background:#fdecec;color:#8a1c1c;border-radius:8px;padding:10px 12px}
  .muted{font-size:14px;color:#6b6b6b}
`

export function htmlPage(title, body, status = 200) {
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)} · AR Try-on</title><style>${STYLE}</style></head>
<body><main>${body}</main></body></html>`
  return new Response(page, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    },
  })
}

export function errorPage(message, status = 400) {
  return htmlPage(
    "Couldn't connect",
    `<h1>Couldn't connect your assistant</h1><p class="error">${escapeHtml(message)}</p>
     <p class="muted">Close this tab and start the connection again from your assistant.</p>`,
    status,
  )
}

/** The hosted try-on engine, as the admin resolves it (routes/app._index.jsx). */
export function engineUrlFor(request, env = process.env) {
  return env.TRYON_ENGINE_URL
    || (env.SHOPIFY_APP_URL && `${env.SHOPIFY_APP_URL.replace(/\/+$/, '')}/tryon/index.html`)
    || new URL('/tryon/index.html', request.url).toString()
}
