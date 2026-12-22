import { AGENT_CARD } from '../a2aProtocol.server'

// A2A agent card: how other AI agents discover AR Try-on's public search agent.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
}

export const loader = ({ request }) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  return new Response(JSON.stringify(AGENT_CARD), {
    status: 200,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
  })
}
export const action = ({ request }) => (request.method === 'OPTIONS'
  ? new Response(null, { status: 204, headers: CORS })
  : new Response(JSON.stringify({ error: 'method_not_allowed' }), { status: 405, headers: { ...CORS, Allow: 'GET, OPTIONS', 'Content-Type': 'application/json' } }))
