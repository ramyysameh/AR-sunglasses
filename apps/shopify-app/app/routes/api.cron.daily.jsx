import { Buffer } from 'node:buffer'
import process from 'node:process'
import { timingSafeEqual } from 'node:crypto'
import prisma from '../db.server.js'
import { unauthenticated } from '../shopify.server.js'
import { resumeAllBulk } from '../bulkCreate.server.js'
import { cleanupVisitorDays } from '../tryonAnalytics.server.js'

// Same bundling note as api.cron.catalog-sync.jsx: read statically by
// @vercel/react-router, gives the sweep a 60 s function limit.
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

  // Two separate jobs: one failing must not stop the other.
  const visitorRowsDeleted = await cleanupVisitorDays(prisma).catch((error) => {
    console.error('daily cron: visitor cleanup failed', error)
    return null
  })
  const bulk = await resumeAllBulk(prisma, { getAdmin: (shop) => unauthenticated.admin(shop) })
  return Response.json({ visitorRowsDeleted, bulk })
}
