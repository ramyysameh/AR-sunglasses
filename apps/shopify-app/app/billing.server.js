// Managed Pricing: plan NAMES + product limits are the only billing facts in
// code. Prices and the 7-day trial live in the Partner Dashboard. The names
// here MUST match the dashboard plan names exactly, or planLimit() fails closed.
// Preview is never a Shopify plan name; it is what "no subscription" means in
// the admin (1 product, 1 AI model to try the app). It never makes a shop
// servable: the storefront reads ShopSubscription, not this.
export const PREVIEW_PLAN = 'Preview'
export const PLAN_LIMITS = { Starter: 10, Growth: 40, Pro: Infinity, [PREVIEW_PLAN]: 1 }

// Lifetime AI-generated models per plan (spec 2026-09-30). Separate from
// PLAN_LIMITS, which caps products with try-on. A hard cap: there is no paid
// overage. Same fail-closed rule as planLimit: unknown name -> 0.
export const AI_MODEL_ALLOWANCE = { Starter: 10, Growth: 40, Pro: Infinity, [PREVIEW_PLAN]: 1 }

export function aiModelAllowance(name) {
  const plan = canonicalPlanName(name)
  return Object.prototype.hasOwnProperty.call(AI_MODEL_ALLOWANCE, plan)
    ? AI_MODEL_ALLOWANCE[plan]
    : 0
}

// Shopify returns a subscription's plan NAME in the merchant's admin language
// (the translated display name from the App Store listing): a French admin
// gets "Débutant" for Starter, a Chinese one "增长" for Growth. Matching that
// against PLAN_LIMITS gave those shops a 0 limit, so they could add nothing.
// The plan HANDLE is not translated, so it wins; the alias list only covers
// names already stored without a handle (old DB rows, tests). Keys are
// lowercased. Unknown stays unknown: limits must still fail closed.
const PLAN_ALIASES = {
  starter: 'Starter',
  'débutant': 'Starter',
  debutant: 'Starter',
  '入门': 'Starter',
  '入门版': 'Starter',
  growth: 'Growth',
  croissance: 'Growth',
  '增长': 'Growth',
  '增长版': 'Growth',
  pro: 'Pro',
  '专业版': 'Pro',
}

/**
 * The code's plan name (Starter / Growth / Pro) for a subscription, from its
 * untranslated plan handle when known, else its (possibly translated) name.
 * Returns the name unchanged when neither is recognised.
 * @param {string|null|undefined} name
 * @param {string|null|undefined} [handle] managed-pricing plan handle
 * @returns {string|null}
 */
export function canonicalPlanName(name, handle = null) {
  for (const key of [handle, name]) {
    if (typeof key !== 'string') continue
    const plan = PLAN_ALIASES[key.trim().toLowerCase()]
    if (plan) return plan
  }
  if (name && !Object.prototype.hasOwnProperty.call(PLAN_LIMITS, name)) {
    console.warn(JSON.stringify({ event: 'unknown_plan_name', name, handle: handle ?? null }))
  }
  return name ?? null
}

/** The managed-pricing plan handle on a subscription (GraphQL lineItems shape), or null. */
export function planHandleOf(sub) {
  for (const item of sub?.lineItems ?? []) {
    const handle = item?.plan?.pricingDetails?.planHandle
    if (handle) return handle
  }
  return null
}

// Days the storefront try-on keeps serving after a subscription lapses.
export const GRACE_PERIOD_DAYS = 7

// Owner-comped shops: the app owner's own stores get full, free access with no
// Shopify subscription. Managed Pricing has no per-store comp and no free tier,
// so this is enforced in code. Matched against the myshopify domain (session.shop
// in admin, the `shop` query param on the storefront). Set FREE_ACCESS_SHOPS to a
// comma-separated list of myshopify domains to override; the default covers the
// Gripz store. A comped shop is treated as the top (Pro / unlimited) plan.
const FREE_ACCESS_SHOPS = new Set(
  // eslint-disable-next-line no-undef
  (process.env.FREE_ACCESS_SHOPS || 'xmcjg8-uh.myshopify.com')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
)

// Time-boxed comps -- an "extended free trial" for one store. Managed Pricing
// has no per-store trial override, and appSubscriptionTrialExtend only works
// while a trial is still running (it returns TRIAL_NOT_ACTIVE once the trial
// lapses), so a trial that already ended can only be extended here. Format:
//   FREE_ACCESS_UNTIL="shop.myshopify.com:2026-10-15,other.myshopify.com:2026-11-30"
// The date is the LAST day of free access, inclusive, UTC. Malformed entries
// are dropped: a typo must deny access, never grant it.
export function parseFreeAccessUntil(spec) {
  return new Map(
    (spec || '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const at = entry.lastIndexOf(':')
        if (at < 1) return null
        const shop = entry.slice(0, at).trim().toLowerCase()
        const until = new Date(`${entry.slice(at + 1).trim()}T23:59:59.999Z`)
        return shop && !Number.isNaN(until.getTime()) ? [shop, until] : null
      })
      .filter(Boolean),
  )
}

// eslint-disable-next-line no-undef
const FREE_ACCESS_UNTIL = parseFreeAccessUntil(process.env.FREE_ACCESS_UNTIL)

/**
 * Whether a shop is comped (free, unlimited access, no subscription): either
 * permanently (FREE_ACCESS_SHOPS) or through a date (FREE_ACCESS_UNTIL).
 * @param {string|null|undefined} shop myshopify domain
 * @param {Date} [now] evaluation time, for the time-boxed comps
 * @returns {boolean}
 */
export function hasFreeAccess(shop, now = new Date()) {
  if (!shop) return false
  const key = shop.toLowerCase()
  if (FREE_ACCESS_SHOPS.has(key)) return true
  const until = FREE_ACCESS_UNTIL.get(key)
  return Boolean(until) && now <= until
}

/**
 * Product cap for a plan name. Unknown/missing name -> 0 (fail closed): a
 * dashboard/code name mismatch must block, never unlock.
 * @param {string|null|undefined} name
 * @returns {number}
 */
export function planLimit(name) {
  const plan = canonicalPlanName(name)
  return Object.prototype.hasOwnProperty.call(PLAN_LIMITS, plan)
    ? PLAN_LIMITS[plan]
    : 0
}

/**
 * Whether the storefront try-on should serve for a shop's local subscription
 * row. True when ACTIVE, or lapsed but still inside the grace window.
 * @param {{status: string, graceEndsAt: Date|null}|null|undefined} sub
 * @param {Date} now
 * @returns {boolean}
 */
export function isServable(sub, now) {
  if (!sub) return false
  if (sub.status === 'ACTIVE') return true
  return Boolean(sub.graceEndsAt) && now < sub.graceEndsAt
}

/**
 * The local subscription row for a shop, or null. Source of truth for the
 * edge-cached storefront path so it never calls Shopify.
 */
export async function getShopSubscription(prisma, shop) {
  return prisma.shopSubscription.findUnique({ where: { shop } })
}

/**
 * Apply an authoritative status update (from the app_subscriptions/update
 * webhook). ACTIVE clears grace; the first non-ACTIVE stamps graceEndsAt =
 * now + GRACE_PERIOD_DAYS and later non-ACTIVE updates preserve it.
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {string} shop
 * @param {{name: string|null, status: string, handle?: string|null}} sub
 * @param {Date} now
 */
export async function applySubscriptionUpdate(prisma, shop, sub, now) {
  const status = sub.status
  const planName = canonicalPlanName(sub.name, sub.handle)
  let graceEndsAt = null
  if (status !== 'ACTIVE') {
    const existing = await prisma.shopSubscription.findUnique({ where: { shop } })
    if (isReplacedPlanLapse(existing, planName)) return existing
    graceEndsAt =
      existing?.graceEndsAt ??
      new Date(now.getTime() + GRACE_PERIOD_DAYS * 24 * 3600 * 1000)
  }
  return prisma.shopSubscription.upsert({
    where: { shop },
    update: { planName, status, graceEndsAt },
    create: { shop, planName, status, graceEndsAt },
  })
}

/**
 * A plan switch fires two webhooks: the new plan ACTIVE and the old plan
 * CANCELLED, in either order. When the cancel lands last it must not overwrite
 * the new plan (that cut a paying Pro shop down to "Starter, cancelled").
 * A lapse only counts when it is for the plan the row currently holds.
 * @param {{planName: string|null, status: string}|null|undefined} existing
 * @param {string|null} lapsedPlan canonical name of the non-ACTIVE subscription
 * @returns {boolean}
 */
export function isReplacedPlanLapse(existing, lapsedPlan) {
  return existing?.status === 'ACTIVE' && existing.planName !== lapsedPlan
}

const ACTIVE_SUBSCRIPTIONS_QUERY = `#graphql
  query ActiveSubscriptions {
    currentAppInstallation {
      activeSubscriptions {
        name
        status
        lineItems { plan { pricingDetails { ... on AppRecurringPricing { planHandle } } } }
      }
    }
  }`

/**
 * The name of the shop's ACTIVE subscription, read live from Shopify in admin
 * context. Returns null if there is no active subscription. Admin-only — never
 * call from the storefront path (it makes a live API call).
 * @param {{graphql: (q: string) => Promise<Response>}} admin
 * @param {string|null} [shop] myshopify domain, for the owner-comp short-circuit
 * @returns {Promise<string|null>}
 */
export async function getActivePlanName(admin, shop = null) {
  // Owner-comped stores skip the live Shopify check and read as the top plan.
  if (hasFreeAccess(shop)) return 'Pro'
  const res = await admin.graphql(ACTIVE_SUBSCRIPTIONS_QUERY)
  const body = await res.json()
  const subs = body?.data?.currentAppInstallation?.activeSubscriptions ?? []
  const active = subs.find((s) => s.status === 'ACTIVE')
  return active ? canonicalPlanName(active.name, planHandleOf(active)) : null
}

/**
 * The admin's view of a shop's plan: the active plan, or PREVIEW_PLAN when
 * there is no subscription. `paid` is true only for a real active plan.
 * @param {{graphql: (q: string) => Promise<Response>}} admin
 * @param {string|null} [shop] myshopify domain, for the owner-comp short-circuit
 * @returns {Promise<{planName: string, paid: boolean}>}
 */
export async function getAdminPlan(admin, shop = null) {
  const activePlan = await getActivePlanName(admin, shop)
  return { planName: activePlan ?? PREVIEW_PLAN, paid: Boolean(activePlan) }
}

/**
 * Guard for admin ACTIONS. Actions can't use the top-level break-out
 * redirect a loader can, so this returns the same {error} shape the route
 * already renders instead of throwing.
 * @param {{graphql: (q: string) => Promise<Response>}} admin
 * @param {string|null} [shop] myshopify domain, for the owner-comp short-circuit
 * @returns {Promise<{error: string}|null>} error object, or null if active
 */
export async function requireActivePlanForAction(admin, shop = null) {
  const activePlan = await getActivePlanName(admin, shop)
  if (!activePlan) {
    return { error: 'No active subscription. Choose a plan to continue.' }
  }
  return null
}

/**
 * Managed Pricing page for a shop. Not embeddable -- callers must open it
 * top-level (target="_top"), never inside the app iframe.
 * @param {string} shop myshopify domain
 * @returns {string}
 */
export function pricingUrlFor(shop) {
  const store = String(shop).replace(/\.myshopify\.com$/, '')
  // eslint-disable-next-line no-undef
  const handle = process.env.SHOPIFY_APP_HANDLE || ''
  return `https://admin.shopify.com/store/${store}/charges/${handle}/pricing_plans`
}
