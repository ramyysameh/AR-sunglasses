import { useEffect, useRef, useState } from 'react'
import { useFetcher, useLoaderData, useSearchParams } from 'react-router'
import { useAppBridge } from '@shopify/app-bridge-react'
import { boundary } from '@shopify/shopify-app-react-router/server'
import { authenticate } from '../shopify.server'
import db from '../db.server'
import { getAdminPlan, pricingUrlFor } from '../billing.server'
import { ANALYTICS_SCOPES, pixelState, readSettings, setGoogleEvents, turnOff, turnOn } from '../analyticsSettings.server'
import { APP_HANDLE } from '../appEvents.server'
import { PERIODS, summarize } from '../tryonAnalytics.server'
import { shopifyQuery } from '../analyticsView'
import TopLevelAdminAction from '../components/TopLevelAdminAction'
import TryonResults from '../components/TryonResults'
import workspaceStyles from '../styles/workspace.css?url'
import bulkStyles from '../styles/bulk.css?url'

export const links = () => [
  { rel: 'stylesheet', href: workspaceStyles },
  { rel: 'stylesheet', href: bulkStyles },
]

export const loader = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request)
  const { shop } = session
  const asked = Number(new URL(request.url).searchParams.get('days'))
  const days = PERIODS.includes(asked) ? asked : 30
  const [{ paid }, settings] = await Promise.all([getAdminPlan(admin, shop), readSettings(db, shop)])
  // On in our settings, but the pixel is gone: reinstalled, or the merchant
  // took the permission back. Nothing is being counted, so don't say it is.
  const on = Boolean(settings.analyticsSince) && (await pixelState(admin)) !== 'missing'
  return {
    needsPlan: !paid,
    pricingUrl: pricingUrlFor(shop),
    on,
    since: settings.analyticsSince?.toISOString() ?? null,
    google: settings.googleEvents,
    totals: on ? await summarize(db, { shop, days }) : null,
    days,
    scopes: ANALYTICS_SCOPES,
    query: shopifyQuery(APP_HANDLE),
  }
}

export const action = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request)
  const { shop } = session
  const form = await request.formData()
  const intent = form.get('intent')
  try {
    if (intent === 'turn-on') {
      if (!(await getAdminPlan(admin, shop)).paid) return { ok: false, intent, error: 'Choose a plan to turn on analytics.' }
      await turnOn({ db, admin, shop })
    } else if (intent === 'turn-off') await turnOff({ db, admin, shop })
    else if (intent === 'google') await setGoogleEvents(db, shop, form.get('on') === 'true')
    else return { ok: false, intent, error: 'Something went wrong. Reload the page and try again.' }
    return { ok: true, intent }
  } catch (error) {
    if (error?.code === 'NO_PERMISSION') {
      return { ok: false, intent, error: 'Shopify has not given the app permission yet. Turn it on again and approve the request.' }
    }
    console.error('analytics: action failed', intent, shop, error)
    return { ok: false, intent, error: 'Something went wrong. Try again.' }
  }
}

const TOASTS = { 'turn-on': 'Analytics is on', 'turn-off': 'Analytics is off', google: 'Saved' }

export default function AnalyticsPage() {
  const { needsPlan, pricingUrl, on, since, google, totals, days, scopes, query } = useLoaderData()
  const shopify = useAppBridge()
  const fetcher = useFetcher()
  const [, setSearchParams] = useSearchParams()
  const [asking, setAsking] = useState(false)
  const [declined, setDeclined] = useState(null)
  const seen = useRef(null)
  const busy = asking || fetcher.state !== 'idle'
  const result = fetcher.data
  const error = declined ?? (result && !result.ok && fetcher.state === 'idle' ? result.error : null)

  useEffect(() => {
    if (!result || seen.current === result) return
    seen.current = result
    if (result.ok) shopify.toast.show(TOASTS[result.intent])
  }, [result, shopify])

  const send = (fields) => { setDeclined(null); fetcher.submit(fields, { method: 'post' }) }

  // Shopify shows its own approval window; only then can the pixel be connected.
  const turnOnAnalytics = async () => {
    setAsking(true)
    setDeclined(null)
    try {
      const answer = await shopify.scopes.request(scopes)
      if (answer?.result === 'granted-all') send({ intent: 'turn-on' })
      else setDeclined('Analytics stays off: Shopify needs your approval to count visits, carts and purchases.')
    } catch {
      setDeclined('Shopify did not open the approval window. Reload the page and try again.')
    } finally {
      setAsking(false)
    }
  }

  return (
    <s-page heading="Analytics">
      {error && <s-banner tone="critical">{error}</s-banner>}
      <s-section heading="Try-on and sales">
        {needsPlan ? (
          <s-stack direction="block" gap="base">
            <s-paragraph>See how many visitors use try-on, and how many go on to buy. Comes with every paid plan.</s-paragraph>
            {pricingUrl && <TopLevelAdminAction href={pricingUrl} variant="primary">Choose a plan</TopLevelAdminAction>}
          </s-stack>
        ) : on ? (
          <s-stack direction="block" gap="base">
            <TryonResults
              totals={totals}
              days={days}
              onPeriod={(period) => setSearchParams({ days: String(period) }, { replace: true, preventScrollReset: true })}
            />
            {since && <s-text color="subdued">Counting since {new Date(since).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}. Kept for 90 days.</s-text>}
            <s-stack direction="inline">
              <s-button disabled={busy} onClick={() => send({ intent: 'turn-off' })}>Turn off</s-button>
            </s-stack>
          </s-stack>
        ) : (
          <s-stack direction="block" gap="base">
            <s-paragraph>
              See how many visitors use try-on, how many then add to the cart or buy, and how that compares with
              visitors who don&apos;t use it. Counting starts when you turn it on.
            </s-paragraph>
            <s-paragraph>
              Shopify will ask you to approve two permissions: adding a tracking pixel, and reading storefront events. We
              count only visitors who allow analytics in your cookie banner, and we never store names, emails, addresses
              or order amounts.
            </s-paragraph>
            <s-stack direction="inline">
              <s-button variant="primary" disabled={busy} {...(busy ? { loading: true } : {})} onClick={turnOnAnalytics}>
                Turn on analytics
              </s-button>
            </s-stack>
          </s-stack>
        )}
      </s-section>

      <s-section heading="Google Analytics 4">
        <s-stack direction="block" gap="base">
          {/* Native checkbox: React 18 drops onChange on Polaris elements. */}
          <label className="analytics-switch">
            <input
              type="checkbox"
              checked={fetcher.formData?.get('intent') === 'google' ? fetcher.formData.get('on') === 'true' : google}
              disabled={busy}
              onChange={(event) => send({ intent: 'google', on: String(event.currentTarget.checked) })}
            />
            Send try-ons to Google Analytics
          </label>
          <s-paragraph>
            Each time a shopper opens try-on, your store&apos;s own Google tag gets the event <strong>ar_tryon_open</strong> with
            the product. In GA4 you can then compare those shoppers with everyone else, next to the cart and purchase
            events you already have. Sent only when the shopper allows analytics.
          </s-paragraph>
          <s-paragraph color="subdued">
            This needs a Google tag (gtag.js or Tag Manager) in your theme. If Google runs only through the Google &amp;
            YouTube app, the event may not arrive. To check: open try-on on your store, then look for ar_tryon_open in
            GA4 under Reports, Realtime. Changes here take a few minutes to reach your store. With Tag Manager alone, add
            a trigger for ar_tryon_open.
          </s-paragraph>
        </s-stack>
      </s-section>

      <s-section heading="Shopify Analytics">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            {on
              ? 'Try-ons, and carts and purchases that follow them, are also sent to Shopify Analytics. To chart them, open Analytics in Shopify, start a new exploration and paste this query:'
              : 'Once analytics is on, try-ons, and carts and purchases that follow them, are also sent to Shopify Analytics, where you can chart them.'}
          </s-paragraph>
          {on && <pre className="analytics-query" tabIndex={0} aria-label="ShopifyQL query">{query}</pre>}
          {on && <s-text color="subdued">Each visitor counts at most once a day for each step.</s-text>}
        </s-stack>
      </s-section>
    </s-page>
  )
}

export const headers = (headersArgs) => boundary.headers(headersArgs)
