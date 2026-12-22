import { Buffer } from 'node:buffer'
import process from 'node:process'
import { timingSafeEqual } from 'node:crypto'
import prisma from '../db.server.js'
import { unauthenticated } from '../shopify.server.js'
import { runCatalogSync } from '../catalogCron.server.js'

// Read statically by @vercel/react-router: this route is bundled into its own
// function with a 60 s limit (the default is shorter), so the sweep has room
// for its ~50 s work budget.
export const config = { maxDuration: 60 }

function authorised(request, secret) {
  const header = request.headers.get('authorization') ?? ''
  const expected = Buffer.from(`Bearer ${secret}`)
  const got = Buffer.from(header)
  return got.length === expected.length && timingSafeEqual(got, expected)
}

export const loader = async ({ request }) => {
  const secret = process.env.CRON_SECRET
  if (!secret) return Response.json({ error: 'CRON_SECRET is not configured' }, { status: 500 })
  if (!authorised(request, secret)) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const summary = await runCatalogSync({ prisma, getAdmin: (shop) => unauthenticated.admin(shop) })
  return Response.json(summary)
}
