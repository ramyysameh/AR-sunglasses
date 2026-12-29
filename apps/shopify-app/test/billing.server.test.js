import { describe, it, expect } from 'vitest'
import {
  PLAN_LIMITS,
  PREVIEW_PLAN,
  getAdminPlan,
  GRACE_PERIOD_DAYS,
  planLimit,
  canonicalPlanName,
  aiModelAllowance,
  isServable,
  hasFreeAccess,
  parseFreeAccessUntil,
  getActivePlanName,
  applySubscriptionUpdate,
  isReplacedPlanLapse,
  requireActivePlanForAction,
  isIntroHandle,
  INTRO_DAYS,
} from '../app/billing.server.js'

function fakeAdmin(activeSubscriptions) {
  return {
    graphql: async () =>
      new Response(JSON.stringify({ data: { currentAppInstallation: { activeSubscriptions } } })),
  }
}

describe('canonicalPlanName (Shopify localizes plan names)', () => {
  it('maps the plan handle to the code plan name, whatever the display language', () => {
    expect(canonicalPlanName('Débutant', 'starter')).toBe('Starter')
    expect(canonicalPlanName('增长', 'growth')).toBe('Growth')
    expect(canonicalPlanName('Pro', 'pro')).toBe('Pro')
  })

  it('falls back to known translated names when no handle is given', () => {
    expect(canonicalPlanName('Débutant')).toBe('Starter')
    expect(canonicalPlanName('增长')).toBe('Growth')
    expect(canonicalPlanName('Croissance')).toBe('Growth')
    expect(canonicalPlanName('Starter')).toBe('Starter')
  })

  it('leaves an unknown plan unknown, so limits still fail closed', () => {
    expect(canonicalPlanName('Enterprise', 'enterprise')).toBe('Enterprise')
    expect(canonicalPlanName(null)).toBeNull()
  })

  it('gives a localized plan its real limits', () => {
    expect(planLimit('Débutant')).toBe(50)
    expect(aiModelAllowance('Débutant')).toBe(50)
    expect(planLimit('增长')).toBe(150)
  })

  it('reads the plan handle from the live subscription', async () => {
    const sub = {
      name: 'Débutant',
      status: 'ACTIVE',
      lineItems: [{ plan: { pricingDetails: { __typename: 'AppRecurringPricing', planHandle: 'starter' } } }],
    }
    expect(await getActivePlanName(fakeAdmin([sub]), 'someone-else.myshopify.com')).toBe('Starter')
  })
})

describe('planLimit', () => {
  it('maps each known plan name to its product cap', () => {
    expect(planLimit('Starter')).toBe(50)
    expect(planLimit('Growth')).toBe(150)
    expect(planLimit('Pro')).toBe(Infinity)
  })

  it('fails CLOSED for an unknown or missing plan name', () => {
    // A dashboard/code name mismatch must block everything, never unlock it.
    expect(planLimit('Enterprise')).toBe(0)
    expect(planLimit(undefined)).toBe(0)
    expect(planLimit(null)).toBe(0)
  })

  it('exposes the tier table and grace window as constants', () => {
    expect(PLAN_LIMITS).toEqual({ Starter: 50, Growth: 150, Pro: Infinity, Preview: 1 })
    expect(GRACE_PERIOD_DAYS).toBe(7)
  })
})

describe('isServable', () => {
  const now = new Date('2026-07-26T12:00:00Z')

  it('serves an ACTIVE subscription', () => {
    expect(isServable({ status: 'ACTIVE', graceEndsAt: null }, now)).toBe(true)
  })

  it('serves a lapsed subscription still inside its grace window', () => {
    const graceEndsAt = new Date(now.getTime() + 24 * 3600 * 1000)
    expect(isServable({ status: 'CANCELLED', graceEndsAt }, now)).toBe(true)
  })

  it('does NOT serve once the grace window has passed', () => {
    const graceEndsAt = new Date(now.getTime() - 1)
    expect(isServable({ status: 'CANCELLED', graceEndsAt }, now)).toBe(false)
  })

  it('does NOT serve a never-subscribed shop (no row)', () => {
    expect(isServable(null, now)).toBe(false)
    expect(isServable(undefined, now)).toBe(false)
  })

  it('does NOT serve a lapsed subscription with no grace timestamp', () => {
    expect(isServable({ status: 'FROZEN', graceEndsAt: null }, now)).toBe(false)
  })
})

describe('hasFreeAccess (owner comp)', () => {
  const OWNER = 'xmcjg8-uh.myshopify.com' // default FREE_ACCESS_SHOPS entry

  it('comps the owner shop and rejects everyone else', () => {
    expect(hasFreeAccess(OWNER)).toBe(true)
    expect(hasFreeAccess(OWNER.toUpperCase())).toBe(true) // case-insensitive
    expect(hasFreeAccess('someone-else.myshopify.com')).toBe(false)
    expect(hasFreeAccess(null)).toBe(false)
    expect(hasFreeAccess(undefined)).toBe(false)
  })

  it('reads the owner shop as the top plan WITHOUT calling Shopify', async () => {
    let called = false
    const admin = {
      graphql: async () => {
        called = true
        return new Response(JSON.stringify({ data: { currentAppInstallation: { activeSubscriptions: [] } } }))
      },
    }
    expect(await getActivePlanName(admin, OWNER)).toBe('Pro')
    expect(called).toBe(false)
  })

  it('still requires a real subscription for a non-comped shop', async () => {
    expect(await getActivePlanName(fakeAdmin([]), 'someone-else.myshopify.com')).toBeNull()
  })
})

describe('parseFreeAccessUntil (extended free trial)', () => {
  it('parses shop:date pairs, lowercasing the domain', () => {
    const m = parseFreeAccessUntil('Foo.myshopify.com:2026-10-15, bar.myshopify.com:2026-11-30')
    expect([...m.keys()]).toEqual(['foo.myshopify.com', 'bar.myshopify.com'])
    // the named date is the LAST day of access, inclusive
    expect(m.get('foo.myshopify.com').toISOString()).toBe('2026-10-15T23:59:59.999Z')
  })

  it('drops malformed entries instead of granting access (fails closed)', () => {
    const m = parseFreeAccessUntil('no-date.myshopify.com,bad.myshopify.com:not-a-date,:2026-10-15')
    expect(m.size).toBe(0)
    expect(parseFreeAccessUntil('').size).toBe(0)
    expect(parseFreeAccessUntil(undefined).size).toBe(0)
  })
})

describe('hasFreeAccess time window', () => {
  const OWNER = 'xmcjg8-uh.myshopify.com'

  it('comps the permanent list regardless of the clock', () => {
    expect(hasFreeAccess(OWNER, new Date('2099-01-01T00:00:00Z'))).toBe(true)
  })

  it('leaves a shop with no comp entry gated at any time', () => {
    expect(hasFreeAccess('someone-else.myshopify.com', new Date('2026-09-10T00:00:00Z'))).toBe(false)
  })
})

describe('requireActivePlanForAction', () => {
  it('returns an error object when there is no active plan', async () => {
    const admin = fakeAdmin([])
    const result = await requireActivePlanForAction(admin)
    expect(result?.error).toMatch(/no active subscription/i)
  })

  it('returns null when a plan is active', async () => {
    const admin = fakeAdmin([{ name: 'Growth', status: 'ACTIVE' }])
    expect(await requireActivePlanForAction(admin)).toBeNull()
  })
})

describe('plan switch webhooks (new plan ACTIVE + old plan CANCELLED, any order)', () => {
  // Minimal in-memory stand-in for prisma.shopSubscription.
  function fakePrisma() {
    const rows = new Map()
    return {
      rows,
      shopSubscription: {
        findUnique: async ({ where }) => rows.get(where.shop) ?? null,
        upsert: async ({ where, update, create }) => {
          const row = rows.has(where.shop)
            ? { ...rows.get(where.shop), ...update }
            : { ...create }
          rows.set(where.shop, row)
          return row
        },
      },
    }
  }
  const shop = 's.myshopify.com'
  const now = new Date('2026-12-05T17:20:42Z')

  it('keeps the new plan when the old plan\'s cancel arrives last', async () => {
    const prisma = fakePrisma()
    await applySubscriptionUpdate(prisma, shop, { name: 'Débutant', status: 'ACTIVE' }, now)
    await applySubscriptionUpdate(prisma, shop, { name: 'Pro', status: 'ACTIVE' }, now)
    await applySubscriptionUpdate(prisma, shop, { name: 'Débutant', status: 'CANCELLED' }, now)
    expect(prisma.rows.get(shop)).toMatchObject({ planName: 'Pro', status: 'ACTIVE', graceEndsAt: null })
  })

  it('ends on the new plan when the cancel arrives first', async () => {
    const prisma = fakePrisma()
    await applySubscriptionUpdate(prisma, shop, { name: 'Pro', status: 'ACTIVE' }, now)
    await applySubscriptionUpdate(prisma, shop, { name: 'Pro', status: 'CANCELLED' }, now)
    await applySubscriptionUpdate(prisma, shop, { name: 'Starter', status: 'ACTIVE' }, now)
    expect(prisma.rows.get(shop)).toMatchObject({ planName: 'Starter', status: 'ACTIVE', graceEndsAt: null })
  })

  it('still applies a real lapse of the current plan', async () => {
    const prisma = fakePrisma()
    await applySubscriptionUpdate(prisma, shop, { name: 'Pro', status: 'ACTIVE' }, now)
    await applySubscriptionUpdate(prisma, shop, { name: 'Pro', status: 'CANCELLED' }, now)
    const row = prisma.rows.get(shop)
    expect(row.status).toBe('CANCELLED')
    expect(row.graceEndsAt.getTime()).toBe(now.getTime() + GRACE_PERIOD_DAYS * 24 * 3600 * 1000)
  })

  it('isReplacedPlanLapse only skips lapses of a different plan than the active row', () => {
    expect(isReplacedPlanLapse({ planName: 'Pro', status: 'ACTIVE' }, 'Starter')).toBe(true)
    expect(isReplacedPlanLapse({ planName: 'Pro', status: 'ACTIVE' }, 'Pro')).toBe(false)
    expect(isReplacedPlanLapse({ planName: 'Pro', status: 'CANCELLED' }, 'Starter')).toBe(false)
    expect(isReplacedPlanLapse(null, 'Starter')).toBe(false)
  })
})

describe('Preview tier', () => {
  it('Preview tier allows one product and one AI model', () => {
    expect(planLimit(PREVIEW_PLAN)).toBe(1)
    expect(aiModelAllowance(PREVIEW_PLAN)).toBe(1)
  })
  it('getAdminPlan maps no subscription to Preview, unpaid', async () => {
    expect(await getAdminPlan(fakeAdmin([]), 'nosub.myshopify.com')).toEqual({ planName: 'Preview', paid: false })
  })
  it('getAdminPlan keeps an active plan, paid', async () => {
    const admin = fakeAdmin([{ name: 'Growth', status: 'ACTIVE', lineItems: [] }])
    expect(await getAdminPlan(admin, 'paid.myshopify.com')).toEqual({ planName: 'Growth', paid: true })
  })
  it('unknown plan names still fail closed', () => {
    expect(planLimit('Mystery')).toBe(0)
  })
})

describe('half-price first-month plans', () => {
  const DAY = 24 * 3600 * 1000
  const created = '2026-12-21T10:00:00Z'
  const start = new Date(created)
  function fakePrisma() {
    const rows = new Map()
    return {
      rows,
      shopSubscription: {
        findUnique: async ({ where }) => rows.get(where.shop) ?? null,
        upsert: async ({ where, update, create }) => {
          const row = rows.has(where.shop) ? { ...rows.get(where.shop), ...update } : { ...create }
          rows.set(where.shop, row)
          return row
        },
      },
    }
  }
  const shop = 'half.myshopify.com'
  const introSub = (handle, name, createdAt = created) => ({
    name, status: 'ACTIVE', createdAt,
    lineItems: [{ plan: { pricingDetails: { planHandle: handle } } }],
  })

  it('maps the half-price handles to their tier', () => {
    expect(isIntroHandle('starter-half')).toBe(true)
    expect(isIntroHandle('starter')).toBe(false)
    expect(canonicalPlanName('Starter (half price)', 'starter-half')).toBe('Starter')
    expect(canonicalPlanName('x', 'growth-half')).toBe('Growth')
    expect(canonicalPlanName('x', 'pro-half')).toBe('Pro')
  })

  it('records when the month ends and stops serving after it', async () => {
    const prisma = fakePrisma()
    await applySubscriptionUpdate(prisma, shop, { name: 'Starter', status: 'ACTIVE', handle: 'starter-half', createdAt: created }, start)
    const row = prisma.rows.get(shop)
    expect(row).toMatchObject({ planName: 'Starter', onIntroPlan: true })
    expect(row.introEndsAt.getTime()).toBe(start.getTime() + INTRO_DAYS * DAY)
    expect(isServable(row, new Date(start.getTime() + 29 * DAY))).toBe(true)
    expect(isServable(row, new Date(start.getTime() + 30 * DAY))).toBe(false)
  })

  it('serves again once the shop moves to the regular plan, whatever the webhook order', async () => {
    for (const order of ['activeFirst', 'cancelFirst']) {
      const prisma = fakePrisma()
      await applySubscriptionUpdate(prisma, shop, { name: 'Starter', status: 'ACTIVE', handle: 'starter-half', createdAt: created }, start)
      const later = new Date(start.getTime() + 31 * DAY)
      const regular = { name: 'Starter', status: 'ACTIVE', handle: 'starter' }
      const cancel = { name: 'Starter', status: 'CANCELLED', handle: 'starter-half' }
      const steps = order === 'activeFirst' ? [regular, cancel] : [cancel, regular]
      for (const s of steps) await applySubscriptionUpdate(prisma, shop, s, later)
      const row = prisma.rows.get(shop)
      expect(row).toMatchObject({ planName: 'Starter', status: 'ACTIVE', onIntroPlan: false, graceEndsAt: null })
      expect(isServable(row, later)).toBe(true)
    }
  })

  it('hopping to another half-price plan does not restart the month', async () => {
    const prisma = fakePrisma()
    await applySubscriptionUpdate(prisma, shop, { name: 'Starter', status: 'ACTIVE', handle: 'starter-half', createdAt: created }, start)
    const hop = new Date(start.getTime() + 20 * DAY)
    await applySubscriptionUpdate(prisma, shop, { name: 'Pro', status: 'ACTIVE', handle: 'pro-half', createdAt: hop.toISOString() }, hop)
    expect(prisma.rows.get(shop).introEndsAt.getTime()).toBe(start.getTime() + INTRO_DAYS * DAY)
  })

  it('a lapse of the half-price plan is not ignored as a replaced plan', async () => {
    const prisma = fakePrisma()
    await applySubscriptionUpdate(prisma, shop, { name: 'Starter', status: 'ACTIVE', handle: 'starter-half', createdAt: created }, start)
    await applySubscriptionUpdate(prisma, shop, { name: 'Starter', status: 'CANCELLED', intro: true }, start)
    expect(prisma.rows.get(shop).status).toBe('CANCELLED')
  })

  it('admin: paid during the month, reminder in the last week, Preview after', async () => {
    const admin = fakeAdmin([introSub('growth-half', 'Growth')])
    const early = await getAdminPlan(admin, shop, new Date(start.getTime() + 2 * DAY))
    expect(early).toMatchObject({ planName: 'Growth', paid: true, intro: { ended: false, endingSoon: false } })
    const late = await getAdminPlan(admin, shop, new Date(start.getTime() + 25 * DAY))
    expect(late).toMatchObject({ planName: 'Growth', paid: true, intro: { ended: false, endingSoon: true } })
    const over = await getAdminPlan(admin, shop, new Date(start.getTime() + 30 * DAY))
    expect(over).toMatchObject({ planName: PREVIEW_PLAN, paid: false, intro: { ended: true } })
  })

  it('regular plans carry no intro state', async () => {
    const admin = fakeAdmin([{ name: 'Growth', status: 'ACTIVE', createdAt: created, lineItems: [] }])
    expect(await getAdminPlan(admin, shop, new Date(start.getTime() + 90 * DAY))).toEqual({ planName: 'Growth', paid: true })
  })
})
