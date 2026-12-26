import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { redirect, useLoaderData } from 'react-router'
import { useAppBridge } from '@shopify/app-bridge-react'
import { boundary } from '@shopify/shopify-app-react-router/server'
import { authenticate } from '../shopify.server'
import { PREVIEW_PLAN, getAdminPlan, pricingUrlFor } from '../billing.server'
import { LIMITS, aiGenerationEnabled } from '../generations.server'
import { MAX_BATCH } from '../bulkCreate.server'
import BulkPicker from '../components/BulkPicker'
import BulkProgress from '../components/BulkProgress'
import TopLevelAdminAction from '../components/TopLevelAdminAction'
import { chunk, continueDelay, defaultTab, overPlanNotice, saveSummary, startSummary } from '../bulkView'
import workspaceStyles from '../styles/workspace.css?url'
import bulkStyles from '../styles/bulk.css?url'

// Create in bulk: 3D models for a large part of the catalogue. All data goes
// through /api/bulk; saving and discarding use /api/generations like the
// Models page does.

export const links = () => [
  { rel: 'stylesheet', href: workspaceStyles },
  { rel: 'stylesheet', href: bulkStyles },
]

export const loader = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request)
  if (!aiGenerationEnabled(session.shop)) return redirect('/app')
  const { planName } = await getAdminPlan(admin, session.shop)
  return {
    needsPlan: planName === PREVIEW_PLAN,
    pricingUrl: pricingUrlFor(session.shop),
    maxBatch: MAX_BATCH,
    limits: { perDay: LIMITS.perDay, perWeek: LIMITS.perWeek },
  }
}

const NETWORK_ERROR = 'Something went wrong. Check your connection and try again.'
// The admin list is for choosing, not browsing: past this, choose a collection.
const MAX_CATALOGUE = 5000

async function call(url, fields) {
  let init
  if (fields) {
    const body = new FormData()
    for (const [key, value] of Object.entries(fields)) body.set(key, value)
    init = { method: 'POST', body }
  }
  const res = await fetch(url, init)
  const body = await res.json().catch(() => null)
  if (!res.ok || !body) throw Object.assign(new Error(body?.error || NETWORK_ERROR), { shown: Boolean(body?.error), code: body?.code })
  return body
}
const messageOf = (error) => (error.shown ? error.message : NETWORK_ERROR)

export default function BulkPage() {
  const { needsPlan, pricingUrl, maxBatch, limits } = useLoaderData()
  const shopify = useAppBridge()
  const [view, setView] = useState(null)
  const [tab, setTab] = useState(null)
  const [page, setPage] = useState(0)
  const [outage, setOutage] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [products, setProducts] = useState(null)
  const [source, setSource] = useState(null)
  const [reading, setReading] = useState(false)
  const [truncated, setTruncated] = useState(false)
  const [ticked, setTicked] = useState(() => new Set())
  const [starting, setStarting] = useState(false)
  const [saving, setSaving] = useState(null)
  const [busyIds, setBusyIds] = useState(() => new Set())
  const readRun = useRef(0)
  const refreshRun = useRef(0)
  const shown = tab ?? (view ? defaultTab(view.counts) : 'review')

  const refresh = useCallback(async () => {
    const run = ++refreshRun.current
    try {
      let next = await call(`/api/bulk?group=${tab ?? 'review'}&page=${page}`)
      // First load: open the tab that has something in it.
      const open = tab ?? defaultTab(next.counts)
      if (!tab && open !== 'review') next = await call(`/api/bulk?group=${open}&page=${page}`)
      // A slower, older answer must not replace a newer one.
      if (run === refreshRun.current) setView(next)
    } catch (err) {
      if (run === refreshRun.current) setError(messageOf(err))
    }
  }, [tab, page])

  useEffect(() => { refresh() }, [refresh])

  // Keep the batch moving while the page is open. The server carries on without
  // it (each finished model starts the next); this makes it prompt and visible.
  const paused = outage ? 'PROVIDER' : view?.paused ?? null
  const delay = view ? continueDelay(view.counts, paused) : null
  useEffect(() => {
    if (delay === null) return undefined
    let stopped = false
    let timer
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        try {
          const result = await call('/api/bulk', { intent: 'continue' })
          if (stopped) return
          setOutage(result.paused === 'PROVIDER')
        } catch {
          // The next tick tries again; the batch itself is safe on the server.
        }
        if (stopped) return
        await refresh()
      }
      if (!stopped) timer = setTimeout(tick, delay)
    }
    timer = setTimeout(tick, delay)
    return () => { stopped = true; clearTimeout(timer) }
  }, [delay, refresh])

  const readCatalogue = async (collection) => {
    const run = ++readRun.current
    setError(null)
    setSource(collection ? collection.title : 'your whole catalogue')
    setProducts([])
    setTicked(new Set())
    setTruncated(false)
    setReading(true)
    try {
      let cursor = null
      let total = 0
      do {
        const query = new URLSearchParams({ catalogue: '1' })
        if (collection) query.set('collection', collection.id)
        if (cursor) query.set('cursor', cursor)
        const next = await call(`/api/bulk?${query}`)
        if (run !== readRun.current) return
        total += next.products.length
        setProducts((current) => [...current, ...next.products])
        setTicked((current) => new Set([...current, ...next.products.filter((p) => p.status === 'ready').map((p) => p.productId)]))
        cursor = next.nextCursor
      } while (cursor && total < MAX_CATALOGUE)
      setTruncated(Boolean(cursor))
    } catch (err) {
      if (run === readRun.current) setError(messageOf(err))
    } finally {
      if (run === readRun.current) setReading(false)
    }
  }

  const chooseCollection = async () => {
    const picked = await shopify.resourcePicker({ type: 'collection', action: 'select', multiple: false })
    if (picked?.[0]) await readCatalogue({ id: picked[0].id, title: picked[0].title })
  }

  const start = async () => {
    setStarting(true)
    setError(null)
    setNotice(null)
    const totals = { queued: 0, alreadyQueued: 0, overPlan: 0 }
    const chosen = products.filter((product) => ticked.has(product.productId))
    try {
      for (const part of chunk(chosen, maxBatch)) {
        const items = part.map(({ productId, title, handle, imageUrl }) => ({ productId, title, handle, imageUrl }))
        const result = await call('/api/bulk', { intent: 'start', items: JSON.stringify(items) })
        for (const key of Object.keys(totals)) totals[key] += result[key]
      }
      shopify.toast.show(startSummary(totals), { duration: 8000 })
      setNotice(overPlanNotice(totals))
      // Nothing started: keep the list, so the merchant doesn't have to tick it all again.
      if (totals.queued === 0 && totals.overPlan > 0) return
      setProducts(null)
      setTicked(new Set())
      setTab('making')
      setPage(0)
      // Start the first ones now rather than at the next tick.
      call('/api/bulk', { intent: 'continue' })
        .then((result) => setOutage(result.paused === 'PROVIDER'))
        .catch(() => {})
        .finally(refresh)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setStarting(false)
      refresh()
    }
  }

  const saveOne = async (generationId) => {
    const saved = await call('/api/generations', { intent: 'save', generationId })
    return { unmapped: saved.mapping?.mapped !== true }
  }

  const saveAll = async () => {
    const ids = [...view.reviewIds]
    const result = { saved: 0, unmapped: 0, failed: 0 }
    let stop = null
    setError(null)
    setSaving({ done: 0, total: ids.length })
    for (const part of chunk(ids, 3)) {
      const outcomes = await Promise.allSettled(part.map(saveOne))
      for (const outcome of outcomes) {
        if (outcome.status === 'fulfilled') {
          result.saved += 1
          if (outcome.value.unmapped) result.unmapped += 1
        } else {
          result.failed += 1
          if (outcome.reason?.code === 'ALLOWANCE_USED') stop = messageOf(outcome.reason)
        }
      }
      setSaving((current) => ({ ...current, done: result.saved + result.failed }))
      if (stop) break
    }
    setSaving(null)
    if (stop) setError(stop)
    shopify.toast.show(saveSummary(result), { duration: 8000 })
    refresh()
  }

  // One action on one row: lock the row, run it, show the result, reload.
  const onItem = async (item, run, done) => {
    setBusyIds((current) => new Set(current).add(item.id))
    setError(null)
    try {
      const message = await run()
      shopify.toast.show(message ?? done)
    } catch (err) {
      setError(messageOf(err))
    }
    await refresh()
    setBusyIds((current) => {
      const next = new Set(current)
      next.delete(item.id)
      return next
    })
  }

  const onBatch = async (intent, done) => {
    setError(null)
    try {
      const { count } = await call('/api/bulk', { intent })
      shopify.toast.show(done(count))
    } catch (err) {
      setError(messageOf(err))
    }
    refresh()
  }

  const selectable = useMemo(() => (products ?? []).filter((p) => p.status === 'ready').map((p) => p.productId), [products])
  const hasBatch = view && Object.values(view.counts).some((count) => count > 0)

  return (
    <s-page heading="Create in bulk">
      <s-link slot="breadcrumb-actions" href="/app/models">Models</s-link>
      {error && <s-banner tone="critical">{error}</s-banner>}
      {notice && (
        <s-banner tone="warning">
          <s-stack direction="block" gap="small-200">
            <s-text>{notice}</s-text>
            <s-link href="/app/models">Open Models</s-link>
          </s-stack>
        </s-banner>
      )}
      {hasBatch && (
        <s-section heading="Your batch">
          <BulkProgress
            view={view}
            tab={shown}
            limits={limits}
            paused={view.counts.waiting > 0 ? paused : null}
            busyIds={busyIds}
            saving={saving}
            onTab={(next) => { setTab(next); setPage(0) }}
            onPage={setPage}
            onSave={(item) => onItem(item, async () => saveSummary({ saved: 1, unmapped: (await saveOne(item.generationId)).unmapped ? 1 : 0, failed: 0 }))}
            onSaveAll={saveAll}
            onRetry={(item) => onItem(item, () => call('/api/bulk', { intent: 'retry', itemId: item.id }).then(() => null), 'Added back to the batch')}
            onRetryAll={() => onBatch('retry', (count) => `${count} added back to the batch`)}
            onDiscard={(item) => onItem(item, () => call('/api/generations', { intent: 'discard', generationId: item.generationId }).then(() => null), 'Model discarded')}
            onCancel={() => onBatch('cancel', (count) => `${count} taken out of the batch`)}
            onClear={() => onBatch('clear', () => 'List cleared')}
          />
        </s-section>
      )}
      <s-section heading={hasBatch ? 'Add more products' : 'Choose products'}>
        {needsPlan ? (
          <s-stack direction="block" gap="base">
            <s-paragraph>Creating models in bulk comes with every paid plan.</s-paragraph>
            {pricingUrl && <TopLevelAdminAction href={pricingUrl} variant="primary">Choose a plan</TopLevelAdminAction>}
          </s-stack>
        ) : (
          <s-stack direction="block" gap="base">
            <s-paragraph>
              We build a 3D model for each product you tick, from its own photos. We pick the photos: the first 3 or 4,
              without mixing colours. Untick anything that is not eyewear, and check each model before you save it.
            </s-paragraph>
            <s-stack direction="inline" gap="small-200">
              <s-button variant={products ? 'secondary' : 'primary'} disabled={starting} onClick={() => readCatalogue(null)}>
                Whole catalogue
              </s-button>
              <s-button disabled={starting} onClick={chooseCollection}>One collection</s-button>
            </s-stack>
            {products && <s-text type="strong">Showing {source}</s-text>}
            {truncated && (
              <s-text color="subdued">This shows the first {products.length} products. Choose a collection to reach the others.</s-text>
            )}
            {products && products.length === 0 && reading && <s-spinner accessibilityLabel="Reading your products"></s-spinner>}
            {products && (products.length > 0 || !reading) && (
              <BulkPicker
                products={products}
                ticked={ticked}
                limits={limits}
                loading={reading}
                starting={starting}
                onToggle={(id) => setTicked((current) => {
                  const next = new Set(current)
                  if (!next.delete(id)) next.add(id)
                  return next
                })}
                onTickAll={() => setTicked(new Set(selectable))}
                onUntickAll={() => setTicked(new Set())}
                onStart={start}
              />
            )}
          </s-stack>
        )}
      </s-section>
    </s-page>
  )
}

export const headers = (headersArgs) => boundary.headers(headersArgs)
