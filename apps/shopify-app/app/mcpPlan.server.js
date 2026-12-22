import { getAdminPlan, getShopSubscription, hasFreeAccess, pricingUrlFor } from './billing.server'

// AI assistant (MCP) access comes with an active plan: a comped store, or a
// subscription that is ACTIVE right now. The storefront's 7-day grace window
// after a lapse is for shoppers and does not count here, and neither does a
// half-price first month that has run out.

export const NO_PLAN_MESSAGE = 'AI assistant access comes with an AR Try-on plan. Choose a plan to continue.'

/**
 * Whether the local subscription row is an active plan right now.
 * @param {{status: string, onIntroPlan?: boolean, introEndsAt?: Date|null}|null|undefined} sub
 * @param {Date} now
 */
export function activePlanRow(sub, now) {
  if (!sub || sub.status !== 'ACTIVE') return false
  return !(sub.onIntroPlan && sub.introEndsAt && now >= sub.introEndsAt)
}

/**
 * Whether a shop may use AI assistants. The cached row answers almost every
 * time without calling Shopify; when it says no, Shopify is asked before
 * refusing, so a missed subscription webhook never locks out a paying store.
 * @param {{ db: any, shop: string, admin?: { graphql: Function }, now?: Date }} args
 * @returns {Promise<boolean>}
 */
export async function mcpPlanActive({ db, shop, admin, now = new Date() }) {
  if (hasFreeAccess(shop, now)) return true
  try {
    if (activePlanRow(await getShopSubscription(db, shop), now)) return true
  } catch (error) {
    console.error('mcp: subscription lookup failed', shop, error)
  }
  if (!admin) return false
  try {
    return (await getAdminPlan(admin, shop, now)).paid === true
  } catch (error) {
    console.error('mcp: live plan check failed', shop, error)
    return false
  }
}

export { pricingUrlFor }
