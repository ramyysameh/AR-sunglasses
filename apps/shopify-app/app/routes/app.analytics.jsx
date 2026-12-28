import { useEffect, useRef, useState } from 'react'
import { useFetcher, useLoaderData, useNavigation, useSearchParams } from 'react-router'
import { useAppBridge } from '@shopify/app-bridge-react'
import { boundary } from '@shopify/shopify-app-react-router/server'
import { authenticate } from '../shopify.server'
import db from '../db.server'
import { getAdminPlan, getShopSubscription, isServable, pricingUrlFor } from '../billing.server'
import { ANALYTICS_SCOPES, pixelState, readSettings, setGoogleEvents, turnOff, turnOn } from '../analyticsSettings.server'
import { APP_HANDLE } from '../appEvents.server'
import { fetchProductsByIds } from '../products.server'
import { PERIODS, productClicks, summarize } from '../tryonAnalytics.server'
import { shopifyQuery } from '../analyticsView'
import { CopyButton } from '../components/ShopperLinkCopy'
import TopLevelAdminAction from '../components/TopLevelAdminAction'
import TryonClicks from '../components/TryonClicks'
import TryonResults from '../components/TryonResults'
import workspaceStyles from '../styles/workspace.css?url'
import bulkStyles from '../styles/bulk.css?url'

export const links = () => [
  { rel: 'stylesheet', href: workspaceStyles },
  { rel: 'stylesheet', href: bulkStyles },
]

// The numbers matter more than the names: without an answer from Shopify the
// table shows product numbers instead.
async function withTitles(admin, clicks) {
  let products = new Map()
  try {
    // shortcut: Shopify names at most 250 products a request, page through them when a store clicks past that.
    products = await fetchProductsByIds(admin, clicks.slice(0, 250).map((row) => row.productId))
  } catch (error) {
    console.error('analytics: product names failed', error)
  }
  return clicks.map((row) => ({ ...row, title: products.get(row.productId)?.title ?? null }))
}

export const loader = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request)
  const { shop } = session
  const asked = Number(new URL(request.url).searchParams.get('days'))
  const days = PERIODS.includes(asked) ? asked : 30
  const [{ paid }, settings] = await Promise.all([getAdminPlan(admin, shop), readSettings(db, shop)])
  // On in our settings, but the pixel is gone: reinstalled, or the merchant
  // took the permission back. Nothing is being counted, so don't say it is.
  const since = settings.analyticsSince
  const removed = Boolean(since) && (await pixelState(admin)) === 'missing'
  const on = Boolean(since) && !removed
  // Same rule as api.tryon-events: a lapsed store is counted until its grace days end.
  const counting = on && (paid || isServable(await getShopSubscription(db, shop), new Date()))
  const [totals, clicks] = on && paid
    ? await Promise.all([
      summarize(db, { shop, days, since }),
      productClicks(db, { shop, days, since }).then((rows) => withTitles(admin, rows)),
    ])
    : [null, null]
  return {
    needsPlan: !paid,
    pricingUrl: pricingUrlFor(shop),
    on,
    removed,
    counting,
    since: since?.toISOString() ?? null,
    google: settings.googleEvents,
    totals,
    clicks,
    days,
    scopes: ANALYTICS_SCOPES,
    query: shopifyQuery(APP_HANDLE, days),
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

const TURN_OFF = 'turn-off-analytics'

function useSavedToast(fetcher) {
  const shopify = useAppBridge()
  const seen = useRef(null)
  const result = fetcher.data
  useEffect(() => {
    if (!result || seen.current === result) return
    seen.current = result
    if (result.ok) shopify.toast.show(TOASTS[result.intent])
  }, [result, shopify])
}

const errorOf = ({ state, data }) => (state !== 'submitting' && data && !data.ok ? data.error : null)

export default function AnalyticsPage() {
  const { needsPlan, pricingUrl, on, removed, counting, since, google, totals, clicks, days, scopes, query } = useLoaderData()
  const shopify = useAppBridge()
  // One each, so saving one setting never blocks or spins the other.
  const fetcher = useFetcher()
  const googleFetcher = useFetcher()
  useSavedToast(fetcher)
  useSavedToast(googleFetcher)
  const navigation = useNavigation()
  const [, setSearchParams] = useSearchParams()
  const [asking, setAsking] = useState(false)
  const [declined, setDeclined] = useState(null)
  const busy = asking || fetcher.state !== 'idle'
  const error = declined ?? errorOf(fetcher)
  const googleError = errorOf(googleFetcher)
  // The period being loaded, shown as chosen at once.
  const asked = Number(new URLSearchParams(navigation.location?.search).get('days'))
  const loading = asked > 0 && asked !== days

  const send = (intent) => { setDeclined(null); fetcher.submit({ intent }, { method: 'post' }) }

  // Shopify shows its own approval window; only then can the pixel be connected.
  const turnOnAnalytics = async () => {
    setAsking(true)
    setDeclined(null)
    try {
      const answer = await shopify.scopes.request(scopes)
      if (answer?.result === 'granted-all') send('turn-on')
      else setDeclined('Analytics stays off: Shopify needs your approval to count visits, carts and purchases.')
    } catch {
      setDeclined('Shopify did not open the approval window. Reload the page and try again.')
    } finally {
      setAsking(false)
    }
  }

  // Beside the buttons they belong to: at the top of the page a phone hides them.
  const errorBanner = error && <s-banner tone="critical">{error}</s-banner>
  const turnOffButton = on && (
    <s-button commandFor={TURN_OFF} command="--show" disabled={busy} {...(busy ? { loading: true } : {})}>Turn off</s-button>
  )

  return (
    <s-page heading="Analytics">
      <s-section heading="Try-on and sales">
        {needsPlan ? (
          <s-stack direction="block" gap="base">
            {on && !counting && (
              <s-banner tone="warning">Counting is paused because your store has no active plan. It continues when you choose one.</s-banner>
            )}
            <s-paragraph>See how many visitors use try-on, and how many go on to buy. Comes with every paid plan.</s-paragraph>
            {errorBanner}
            <s-stack direction="inline" gap="base">
              {pricingUrl && <TopLevelAdminAction href={pricingUrl} variant="primary">Choose a plan</TopLevelAdminAction>}
              {turnOffButton}
            </s-stack>
          </s-stack>
        ) : on ? (
          <s-stack direction="block" gap="base">
            <TryonResults
              totals={totals}
              days={loading ? asked : days}
              since={since}
              loading={loading}
              onPeriod={(period) => setSearchParams({ days: String(period) }, { replace: true, preventScrollReset: true })}
            />
            {errorBanner}
            <s-stack direction="inline">{turnOffButton}</s-stack>
          </s-stack>
        ) : (
          <s-stack direction="block" gap="base">
            {removed && (
              <s-banner tone="warning">
                Counting has stopped: the app&apos;s tracking pixel is no longer connected to your store. Turn analytics on
                again to reconnect it. Counting then starts over.
              </s-banner>
            )}
            <s-paragraph>
              See how many visitors use try-on, on which products, how many then add to the cart or buy, and how that
              compares with visitors who don&apos;t use it. Counting starts when you turn it on.
            </s-paragraph>
            <s-paragraph>
              Shopify will ask you to approve two permissions: adding a tracking pixel, and reading storefront events. We
              count only visitors who allow analytics in your cookie banner, and we never store names, emails, addresses
              or order amounts.
            </s-paragraph>
            {errorBanner}
            <s-stack direction="inline">
              <s-button variant="primary" disabled={busy} {...(busy ? { loading: true } : {})} onClick={turnOnAnalytics}>
                Turn on analytics
              </s-button>
            </s-stack>
          </s-stack>
        )}
      </s-section>

      {clicks && (
        <s-section heading="Clicks on the try-on button">
          <TryonClicks clicks={clicks} days={days} loading={loading} />
        </s-section>
      )}

      <s-section heading="Google Analytics 4">
        <s-stack direction="block" gap="base">
          {/* Native checkbox: React 18 drops onChange on Polaris elements. Not disabled while
              saving, which would take the keyboard focus away; a second click is ignored. */}
          <label className="analytics-switch">
            <input
              type="checkbox"
              checked={googleFetcher.formData ? googleFetcher.formData.get('on') === 'true' : google}
              onChange={(event) => {
                if (googleFetcher.state !== 'submitting') googleFetcher.submit({ intent: 'google', on: String(event.currentTarget.checked) }, { method: 'post' })
              }}
            />
            Send try-ons to Google Analytics
          </label>
          {googleError && <s-banner tone="critical">{googleError}</s-banner>}
          <s-paragraph>
            Each time a shopper opens try-on, your store&apos;s own Google tag gets the event <strong>ar_tryon_open</strong> with
            the product. In GA4 you can then compare those shoppers with everyone else, next to the cart and purchase
            events you already have. Sent only when the shopper allows analytics.
          </s-paragraph>
          <details>
            <summary style={{ padding: '12px 0', cursor: 'pointer' }}>How to set it up</summary>
            <s-ordered-list>
              <s-list-item>
                Check that your theme has a Google tag (gtag.js or Tag Manager). If Google runs only through the Google
                &amp; YouTube app, the event may not arrive.
              </s-list-item>
              <s-list-item>If you use Tag Manager alone, add a trigger for ar_tryon_open.</s-list-item>
              <s-list-item>Tick the box above, and wait a few minutes for the change to reach your store.</s-list-item>
              <s-list-item>Open try-on on your store, then look for ar_tryon_open in GA4 under Reports, Realtime.</s-list-item>
            </s-ordered-list>
          </details>
        </s-stack>
      </s-section>

      <s-section heading="Shopify Analytics">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            {counting
              ? 'Try-ons, and carts and purchases that follow them, are also sent to Shopify Analytics. To chart them, open Analytics in Shopify, start a new exploration and paste this query:'
              : 'While analytics is counting, try-ons, and carts and purchases that follow them, are also sent to Shopify Analytics, where you can chart them.'}
          </s-paragraph>
          {counting && (
            <>
              <pre className="analytics-query">{query}</pre>
              <s-stack direction="inline"><CopyButton key={query} text={query} label="Copy query" /></s-stack>
              <s-text color="subdued">
                Shopify Analytics counts each visitor at most once a day for each step. The tables on this page count
                differently, so the numbers will not match exactly.
              </s-text>
            </>
          )}
        </s-stack>
      </s-section>

      {on && (
        <s-modal id={TURN_OFF} heading="Turn off analytics?">
          <s-paragraph>
            Counting stops here and in Shopify Analytics. If you turn it on again later, the numbers on this page start over
            from that day.
          </s-paragraph>
          <s-button slot="secondary-actions" commandFor={TURN_OFF} command="--hide">Cancel</s-button>
          <s-button slot="primary-action" variant="primary" tone="critical" commandFor={TURN_OFF} command="--hide" onClick={() => send('turn-off')}>
            Turn off
          </s-button>
        </s-modal>
      )}
    </s-page>
  )
}

export const headers = (headersArgs) => boundary.headers(headersArgs)
