import { apiVersion, authenticate, unauthenticated } from '../shopify.server'
import db from '../db.server'
import { applySubscriptionUpdate, planHandleOf } from '../billing.server'
import { fetchActiveSubscription } from '../reconcileSubscriptions.server'

// Monthly and annual share one plan name, so when a merchant switches billing
// period the old subscription's CANCELLED looks like a real lapse. Ask Shopify
// what is active now. After an uninstall the token is dead: that is a lapse.
async function liveSubscription(shop) {
  try {
    const { session } = await unauthenticated.admin(shop)
    const live = await fetchActiveSubscription(shop, session.accessToken, apiVersion)
    return live && { name: live.name, status: 'ACTIVE', handle: planHandleOf(live), createdAt: live.createdAt ?? null }
  } catch (error) {
    console.warn(JSON.stringify({ event: 'live_subscription_check_failed', shop, message: String(error?.message ?? error?.status) }))
    return null
  }
}

// Shopify fires app_subscriptions/update on subscribe, upgrade, downgrade,
// cancel, and payment failure. It is the authoritative source that keeps the
// local ShopSubscription row current for the edge-cached storefront path.
export const action = async ({ request }) => {
  const { payload, shop } = await authenticate.webhook(request)
  const sub = payload?.app_subscription
  if (sub && shop) {
    const live = sub.status === 'ACTIVE' ? null : await liveSubscription(shop)
    await applySubscriptionUpdate(
      db,
      shop,
      live ?? {
        name: sub.name ?? null,
        status: sub.status,
        handle: sub.plan_handle ?? null,
        createdAt: sub.created_at ?? null,
      },
      new Date(),
    )
  }
  return new Response()
}
