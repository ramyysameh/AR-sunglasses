/* global process */
// Shows how often try-on went wrong for shoppers, per store and reason.
// Read-only. What each reason means: src/support/failureReport.js.
//
//   node scripts/tryon-failures.mjs        # last 30 days
//   node scripts/tryon-failures.mjs 7      # last 7 days
import fs from 'node:fs'
import { PrismaClient } from '@prisma/client'
import { tryonFailures } from '../app/tryonFailures.server.js'

for (const line of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/)
  if (m) process.env[m[1]] ??= m[2].replace(/^["']|["']$/g, '')
}

const prisma = new PrismaClient()
const rows = await tryonFailures(prisma, { days: Number(process.argv[2]) || 30 })
if (rows.length) console.table(rows)
else console.log('No failures counted.')
await prisma.$disconnect()
