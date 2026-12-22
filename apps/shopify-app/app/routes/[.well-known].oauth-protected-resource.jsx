import { json, preflight, protectedResourceMetadata } from '../mcpHttp.server'

// RFC 9728 metadata for the MCP endpoint: tells MCP clients where to sign in.
export const loader = ({ request }) => (request.method === 'OPTIONS' ? preflight() : json(protectedResourceMetadata(request)))
export const action = ({ request }) => (request.method === 'OPTIONS' ? preflight() : json({ error: 'method_not_allowed' }, { status: 405 }))
