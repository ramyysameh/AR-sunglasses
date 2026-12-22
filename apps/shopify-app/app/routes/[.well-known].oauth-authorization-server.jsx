import { json, preflight, authorizationServerMetadata } from '../mcpHttp.server'

// RFC 8414 metadata: the app is the authorization server for MCP clients.
export const loader = ({ request }) => (request.method === 'OPTIONS' ? preflight() : json(authorizationServerMetadata(request)))
export const action = ({ request }) => (request.method === 'OPTIONS' ? preflight() : json({ error: 'method_not_allowed' }, { status: 405 }))
