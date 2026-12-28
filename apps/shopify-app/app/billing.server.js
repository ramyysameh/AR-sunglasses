import { forgetAvailable } from './storefrontCache.server.js'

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

// Half-price first month (2026-12-20). Private plans offered to win-back and
// never-subscribed shops at half the regular price. Shopify private plans have
// one fixed price, so the "first month only" part is enforced here: INTRO_DAYS
// after the subscription starts, the plan stops counting as paid (admin falls
// back to Preview, storefront stops serving) until the merchant moves to a
// regular plan. A reminder shows for the last INTRO_REMINDER_DAYS.
export const INTRO_PLAN_HANDLES = { 'starter-half': 'Starter', 'growth-half': 'Growth', 'pro-half': 'Pro' }
export const INTRO_DAYS = 30
export const INTRO_REMINDER_DAYS = 7
const DAY_MS = 24 * 3600 * 1000
Object.assign(PLAN_ALIASES, INTRO_PLAN_HANDLES)

/** Whether a managed-pricing plan handle is one of the half-price first-month plans. */
export function isIntroHandle(handle) {
  return typeof handle === 'string' &&
    Object.prototype.hasOwnProperty.call(INTRO_PLAN_HANDLES, handle.trim().toLowerCase())
}

/**
 * When a half-price plan stops counting as paid: INTRO_DAYS after the
 * subscription was created (or after `now` when Shopify gave no date).
 * @param {string|Date|null|undefined} createdAt
 * @param {Date} now
 * @returns {Date}
 */
export function introEndsAtFrom(createdAt, now) {
  const start = createdAt ? new Date(createdAt) : now
  const base = Number.isNaN(start.getTime()) ? now : start
  return new Date(base.getTime() + INTRO_DAYS * DAY_MS)
}

/**
 * The merchant-facing state of a half-price plan at `now`.
 * @param {Date} endsAt
 * @param {Date} now
 * @returns {{endsAt: string, ended: boolean, endingSoon: boolean}}
 */
export function introState(endsAt, now) {
  const ended = now >= endsAt
  return {
    endsAt: endsAt.toISOString(),
    ended,
    endingSoon: !ended && endsAt.getTime() - now.getTime() <= INTRO_REMINDER_DAYS * DAY_MS,
  }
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
 * row. True when ACTIVE, or lapsed but still inside the grace window. Never
 * true for a half-price first-month plan whose month is over.
 * @param {{status: string, graceEndsAt: Date|null, onIntroPlan?: boolean, introEndsAt?: Date|null}|null|undefined} sub
 * @param {Date} now
 * @returns {boolean}
 */
export function isServable(sub, now) {
  if (!sub) return false
  if (sub.onIntroPlan && sub.introEndsAt && now >= sub.introEndsAt) return false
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
 * A half-price plan going ACTIVE records when its month ends. The earliest end
 * is kept, so hopping between half-price plans cannot restart the month.
 * @param {{name: string|null, status: string, handle?: string|null, createdAt?: string|null, intro?: boolean}} sub
 * @param {Date} now
 */
export async function applySubscriptionUpdate(prisma, shop, sub, now) {
  const status = sub.status
  const planName = canonicalPlanName(sub.name, sub.handle)
  // `intro` lets a caller with no handle (the reconcile lapse path) say it.
  const intro = sub.intro ?? isIntroHandle(sub.handle)
  const existing = await prisma.shopSubscription.findUnique({ where: { shop } })
  if (status !== 'ACTIVE') {
    if (isReplacedPlanLapse(existing, planName, intro)) return existing
    const graceEndsAt =
      existing?.graceEndsAt ??
      new Date(now.getTime() + GRACE_PERIOD_DAYS * DAY_MS)
    const lapsed = await prisma.shopSubscription.upsert({
      where: { shop },
      update: { planName, status, graceEndsAt },
      create: { shop, planName, status, graceEndsAt, onIntroPlan: intro, introEndsAt: intro ? introEndsAtFrom(sub.createdAt, now) : null },
    })
    await forgetAvailable(shop)
    return lapsed
  }
  let introEndsAt = existing?.introEndsAt ?? null
  if (intro) {
    const computed = introEndsAtFrom(sub.createdAt, now)
    if (!introEndsAt || computed < introEndsAt) introEndsAt = computed
  }
  const active = await prisma.shopSubscription.upsert({
    where: { shop },
    update: { planName, status, graceEndsAt: null, onIntroPlan: intro, introEndsAt },
    create: { shop, planName, status, graceEndsAt: null, onIntroPlan: intro, introEndsAt },
  })
  await forgetAvailable(shop)
  return active
}

/**
 * A plan switch fires two webhooks: the new plan ACTIVE and the old plan
 * CANCELLED, in either order. When the cancel lands last it must not overwrite
 * the new plan (that cut a paying Pro shop down to "Starter, cancelled").
 * A lapse only counts when it is for the plan the row currently holds. The
 * half-price and regular plans of one tier share a name, so the half-price
 * flag is part of the comparison (moving Starter half-price -> Starter).
 * @param {{planName: string|null, status: string, onIntroPlan?: boolean}|null|undefined} existing
 * @param {string|null} lapsedPlan canonical name of the non-ACTIVE subscription
 * @param {boolean} [lapsedIntro] whether the lapsed subscription is a half-price plan
 * @returns {boolean}
 */
export function isReplacedPlanLapse(existing, lapsedPlan, lapsedIntro = false) {
  return existing?.status === 'ACTIVE' &&
    (existing.planName !== lapsedPlan || Boolean(existing.onIntroPlan) !== Boolean(lapsedIntro))
}

const ACTIVE_SUBSCRIPTIONS_QUERY = `#graphql
  query ActiveSubscriptions {
    currentAppInstallation {
      activeSubscriptions {
        name
        status
        createdAt
        lineItems { plan { pricingDetails { ... on AppRecurringPricing { planHandle } } } }
      }
    }
  }`

/**
 * The shop's ACTIVE subscription read live from Shopify, or null.
 * `intro` is set only for a half-price first-month plan.
 */
async function readActiveSubscription(admin, now) {
  const res = await admin.graphql(ACTIVE_SUBSCRIPTIONS_QUERY)
  const body = await res.json()
  const subs = body?.data?.currentAppInstallation?.activeSubscriptions ?? []
  const active = subs.find((s) => s.status === 'ACTIVE')
  if (!active) return null
  const handle = planHandleOf(active)
  return {
    planName: canonicalPlanName(active.name, handle),
    intro: isIntroHandle(handle) ? introState(introEndsAtFrom(active.createdAt, now), now) : null,
  }
}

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
  const active = await readActiveSubscription(admin, new Date())
  return active && !active.intro?.ended ? active.planName : null
}

/**
 * The admin's view of a shop's plan: the active plan, or PREVIEW_PLAN when
 * there is no subscription. `paid` is true only for a real active plan. A
 * half-price plan adds `intro` ({endsAt, ended, endingSoon}); once its month
 * is over the shop is unpaid again, on the Preview tier.
 * @param {{graphql: (q: string) => Promise<Response>}} admin
 * @param {string|null} [shop] myshopify domain, for the owner-comp short-circuit
 * @param {Date} [now]
 * @returns {Promise<{planName: string, paid: boolean, intro?: {endsAt: string, ended: boolean, endingSoon: boolean}}>}
 */
export async function getAdminPlan(admin, shop = null, now = new Date()) {
  if (hasFreeAccess(shop)) return { planName: 'Pro', paid: true }
  const active = await readActiveSubscription(admin, now)
  if (!active) return { planName: PREVIEW_PLAN, paid: false }
  if (!active.intro) return { planName: active.planName, paid: true }
  return active.intro.ended
    ? { planName: PREVIEW_PLAN, paid: false, intro: active.intro }
    : { planName: active.planName, paid: true, intro: active.intro }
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
