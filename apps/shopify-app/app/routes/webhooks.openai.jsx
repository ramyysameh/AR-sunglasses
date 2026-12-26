import prisma from '../db.server'
import { unwrapWebhook } from '../modelGenerator.server'
import { advanceByProviderJob } from '../generations.server'
import { hasWaiting, pumpBulk } from '../bulkCreate.server'
import { unauthenticated } from '../shopify.server'

// Starting the next bulk product copies photos and calls OpenAI.
export const config = { maxDuration: 60 }

// OpenAI calls this when a background job ends. Code-interpreter containers
// expire 20 minutes after their last activity, so the GLB has to be collected
// now, not whenever the merchant next opens the Models page.
const FINISHED = new Set(['response.completed', 'response.failed', 'response.incomplete', 'response.cancelled'])

// A finished model freed a slot: start the shop's next bulk products. Never
// throws -- the finished model is already collected, and a retried delivery
// would not reach this again. The open page and the daily cron catch up.
async function continueBulk(shop) {
  try {
    if (!(await hasWaiting(prisma, shop))) return
    const { admin } = await unauthenticated.admin(shop)
    await pumpBulk(prisma, { shop, admin, budgetMs: 25_000 })
  } catch (error) {
    console.error('OpenAI webhook: bulk creation did not continue', shop, error)
  }
}

export const action = async ({ request }) => {
  // The signature covers the raw body; read it as text before anything parses it.
  const body = await request.text()
  let event
  try {
    event = await unwrapWebhook(body, Object.fromEntries(request.headers))
  } catch (error) {
    // Logged so a wrong OPENAI_WEBHOOK_SECRET is visible. Message only: the
    // body is untrusted and never logged.
    console.warn('OpenAI webhook rejected', error?.message)
    return new Response('invalid signature', { status: 400 })
  }
  if (!FINISHED.has(event?.type)) return new Response('ignored')
  const responseId = event?.data?.id
  if (!responseId) {
    console.warn('OpenAI webhook without a response id', event.type)
    return new Response('ignored')
  }
  let advanced
  try {
    advanced = await advanceByProviderJob(prisma, responseId)
  } catch (error) {
    // Non-2xx makes OpenAI retry the delivery.
    console.error('OpenAI webhook: advancing generation failed', responseId, error)
    return new Response('retry', { status: 500 })
  }
  if (advanced && advanced.status !== 'running') await continueBulk(advanced.shop)
  return new Response('ok')
}
