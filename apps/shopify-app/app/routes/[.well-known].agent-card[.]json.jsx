import { CORS_HEADERS, preflight } from '../mcpHttp.server'
import { AGENT_CARD } from '../a2aProtocol.server'

// A2A agent card: how other AI agents discover AR Try-on's public search agent.
export const loader = ({ request }) => {
  if (request.method === 'OPTIONS') return preflight()
  return new Response(JSON.stringify(AGENT_CARD), {
    status: 200,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
  })
}
export const action = ({ request }) => (request.method === 'OPTIONS'
  ? preflight()
  : new Response(JSON.stringify({ error: 'method_not_allowed' }), { status: 405, headers: { ...CORS_HEADERS, Allow: 'GET, OPTIONS', 'Content-Type': 'application/json' } }))
