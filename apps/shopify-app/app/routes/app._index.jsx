/* eslint-disable react/prop-types -- route-local dialogs consume loader-shaped data */
import { boundary } from '@shopify/shopify-app-react-router/server'
import { useAppBridge } from '@shopify/app-bridge-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useFetcher, useLoaderData, useLocation, useRevalidator } from 'react-router'
import { authenticate } from '../shopify.server'
import { handleProductAction } from '../productActions.server'
import { loadWorkspace } from '../workspace.server'
import { embedOffWarning, withEmbedActive } from '../workspaceState.js'
import prisma from '../db.server'
import { aiGenerationEnabled, getAllowance } from '../generations.server'
import { handlePhotoTryonAction, loadPhotoTryonPanel } from '../photoTryonControls.server'
import { loadEngravingPanel } from '../engraveTemplates.server'
import { AddTryOnFlow, isReady as isReadyModel } from '../components/AddTryOnFlow'
import AiModelFlow, { MAX_PRODUCTS } from '../components/AiModelFlow'
import ModelFitReview from '../components/ModelFitReview'
import { useMarkFitReviewed } from '../components/useMarkFitReviewed'
import ModelPicker from '../components/ModelPicker'
import PhotoTryonCard from '../components/PhotoTryonCard'
import EngravingCard from '../components/EngravingCard'
import PlanUsage from '../components/PlanUsage'
import IntroPlanBanner from '../components/IntroPlanBanner'
import PreviewPanel from '../components/PreviewPanel'
import EmbedOffBanner from '../components/EmbedOffBanner'
import SetupSteps from '../components/SetupSteps'
import { useEmbedActive } from '../components/useEmbedActive'
import { useChooseVariants } from '../components/useChooseVariants'
import ShopperVisitsLine from '../components/ShopperVisitsLine'
import AgentListingSwitch from '../components/AgentListingSwitch'
import { handleAgentListingAction } from '../agentListing.server'
import ProductOperationsList, { filterWorkspaceMappings } from '../components/ProductOperationsList'
import WorkspaceFilters from '../components/WorkspaceFilters'
import WorkspaceGuide from '../components/WorkspaceGuide'
import workspaceStyles from '../styles/workspace.css?url'

function resolveEngineUrl(request) {
  return (
    // eslint-disable-next-line no-undef
    process.env.TRYON_ENGINE_URL
    // eslint-disable-next-line no-undef
    || (process.env.SHOPIFY_APP_URL && `${process.env.SHOPIFY_APP_URL}/tryon/index.html`)
    || new URL('/tryon/index.html', request.url).toString()
  )
}

function isReady(asset) {
  if (asset.fitReviewedAt) return true
  return typeof asset.status === 'string' && asset.status.toLowerCase() === 'ready'
}

export function initialAddRequest(search, assets, atLimit = false) {
  const params = new URLSearchParams(search)
  // At the plan limit the flow can only end in a failed publish; the page's
  // plan meter carries the upgrade action instead.
  if (params.get('add') !== '1' || atLimit) return { open: false, modelId: undefined }
  const requestedId = params.get('model')
  const modelId = assets.some((asset) => asset.id === requestedId && isReady(asset))
    ? requestedId
    : undefined
  return { open: true, modelId }
}

function createAddTryOnFocusController({ setOpen, triggerRef, initiallyOpen = false }) {
  let awaitingHide = initiallyOpen

  return {
    open() {
      awaitingHide = true
      setOpen(true)
    },
    afterHide() {
      if (!awaitingHide) return
      awaitingHide = false
      setOpen(false)
      triggerRef.current?.focus()
    },
  }
}

export const links = () => [{ rel: 'stylesheet', href: workspaceStyles }]

export const loader = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request)
  const workspace = await loadWorkspace({ admin, shop: session.shop, engineUrl: resolveEngineUrl(request) })
  const aiModels = aiGenerationEnabled(session.shop) && workspace.usage.planName
    ? await getAllowance(prisma, session.shop, workspace.usage.planName)
    : null
  // Only shops with photo try-on get the card (null otherwise). A failure here
  // must not take the whole Workspace down with it.
  let photoTryon = null
  try {
    photoTryon = await loadPhotoTryonPanel({ db: prisma, admin, shop: session.shop })
  } catch (error) {
    console.error('photo try-on panel failed to load', error)
  }
  // Same for custom engraving: null (no card) unless the shop has it.
  let engraving = null
  try {
    engraving = await loadEngravingPanel({ db: prisma, admin, shop: session.shop })
  } catch (error) {
    console.error('engraving panel failed to load', error)
  }
  return { ...workspace, aiModels, photoTryon, engraving }
}

export const action = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request)
  // Photo try-on switches post here too; peek at the intent on a clone so
  // handleProductAction can still read the original body.
  const form = await request.clone().formData()
  if (form.get('intent') === 'photo-tryon') {
    return handlePhotoTryonAction({ form, db: prisma, admin, shop: session.shop })
  }
  if (form.get('intent') === 'set-agent-listing') {
    return { agentListing: await handleAgentListingAction({ form, db: prisma, shop: session.shop }) }
  }
  return handleProductAction({ request, admin, shop: session.shop })
}

function AgentListingControl({ listed }) {
  const fetcher = useFetcher()
  const pending = fetcher.state !== 'idle'
  const saved = fetcher.data?.agentListing
  const shown = pending && fetcher.formData ? fetcher.formData.get('listed') === 'true' : listed
  return (
    <AgentListingSwitch
      listed={shown}
      pending={pending}
      error={saved && saved.ok === false ? saved.error : null}
      onToggle={(formData) => fetcher.submit(formData, { method: 'post' })}
    />
  )
}

export function ChangeModelDialog({ mapping, assets, onDone, session = 0 }) {
  const fetcher = useFetcher()
  const shopify = useAppBridge()
  const attemptRef = useRef({ session, mappingId: mapping?.id, modelAssetId: mapping?.modelAssetId, submission: null })
  const modalRef = useRef(null)
  const [modelAssetId, setModelAssetId] = useState(mapping?.modelAssetId ?? '')
  const attempt = attemptRef.current
  if (
    attempt.session !== session
    || attempt.mappingId !== mapping?.id
    || attempt.modelAssetId !== mapping?.modelAssetId
  ) {
    attemptRef.current = {
      session,
      mappingId: mapping?.id,
      modelAssetId: mapping?.modelAssetId,
      submission: null,
    }
  }
  const submission = attemptRef.current.submission
  const retryable = Boolean(
    submission
    && submission.priorData !== fetcher.data
    && fetcher.data?.retryable
    && fetcher.data.productId === submission.productId
    && fetcher.data.modelAssetId === submission.modelAssetId
    && submission.productId === mapping?.productId
    && submission.modelAssetId === modelAssetId,
  )
  // Same choice Add try-on offers (ready models only), plus the product's
  // current model so the picker can show what is selected today.
  const choosableAssets = assets.filter((asset) => (
    isReadyModel(asset) || asset.id === mapping?.modelAssetId
  ))
  const submitDisabled = !mapping
    || !modelAssetId
    || (modelAssetId === mapping.modelAssetId && !retryable)

  useEffect(() => {
    setModelAssetId(mapping?.modelAssetId ?? '')
  }, [mapping?.id, mapping?.modelAssetId, session])

  useEffect(() => {
    const submission = attemptRef.current.submission
    if (!fetcher.data || !submission || submission.priorData === fetcher.data) return
    if (!fetcher.data.mapped) return
    attemptRef.current.submission = null
    shopify.toast.show('Model changed')
    shopify.modal.hide('workspace-change-model')
    onDone()
  }, [fetcher.data, onDone, shopify])

  useEffect(() => {
    const modal = modalRef.current
    if (!modal) return undefined
    const invalidateRetry = () => { attemptRef.current.submission = null }
    modal.addEventListener('hide', invalidateRetry)
    return () => modal.removeEventListener('hide', invalidateRetry)
  }, [])

  const selectModel = (selectedModelAssetId) => {
    attemptRef.current.submission = null
    setModelAssetId(selectedModelAssetId)
  }

  const beginSubmit = () => {
    attemptRef.current.submission = {
      priorData: fetcher.data,
      productId: mapping?.productId,
      modelAssetId,
    }
  }

  return (
    <s-modal ref={modalRef} id="workspace-change-model" heading={`Change model for ${mapping?.product?.title ?? 'product'}`}>
      <s-stack direction="block" gap="base">
        <s-paragraph>Choose the frames shoppers should see for this product.</s-paragraph>
        {mapping && <ModelPicker assets={choosableAssets} value={modelAssetId} onChange={selectModel} />}
        {fetcher.data?.error && (
          <s-banner heading="Could not change model" tone="critical">{fetcher.data.error}</s-banner>
        )}
      </s-stack>
      <s-button slot="secondary-actions" commandFor="workspace-change-model" command="--hide">Cancel</s-button>
      <fetcher.Form
        method="post"
        onSubmit={beginSubmit}
      >
        <input type="hidden" name="intent" value="map" />
        <input type="hidden" name="productId" value={mapping?.productId ?? ''} />
        <input type="hidden" name="modelAssetId" value={modelAssetId} />
        <s-button slot="primary-action" type="submit" variant="primary" disabled={submitDisabled} loading={fetcher.state !== 'idle'}>{retryable ? 'Try again' : 'Change model'}</s-button>
      </fetcher.Form>
    </s-modal>
  )
}

export function RemoveTryOnDialog({ mapping, onDone }) {
  const fetcher = useFetcher()
  const shopify = useAppBridge()
  const submissionRef = useRef(null)

  useEffect(() => {
    const submission = submissionRef.current
    if (!fetcher.data || !submission || submission.priorData === fetcher.data) return
    submissionRef.current = null
    if (!fetcher.data.unmapped) return
    shopify.toast.show('Try-on removed')
    shopify.modal.hide('workspace-remove-tryon')
    onDone()
  }, [fetcher.data, onDone, shopify])

  return (
    <s-modal id="workspace-remove-tryon" heading={`Remove try-on from ${mapping?.product?.title ?? 'this product'}?`}>
      <s-paragraph>Shoppers will no longer see try-on on this product page.</s-paragraph>
      {fetcher.data?.error && (
        <s-banner heading="Could not remove try-on" tone="critical">{fetcher.data.error}</s-banner>
      )}
      <s-button slot="secondary-actions" commandFor="workspace-remove-tryon" command="--hide">Cancel</s-button>
      <fetcher.Form
        method="post"
        onSubmit={() => { submissionRef.current = { priorData: fetcher.data } }}
      >
        <input type="hidden" name="intent" value="unmap" />
        <input type="hidden" name="productId" value={mapping?.productId ?? ''} />
        <s-button slot="primary-action" type="submit" variant="primary" tone="critical" disabled={!mapping} loading={fetcher.state !== 'idle'}>Remove try-on</s-button>
      </fetcher.Form>
    </s-modal>
  )
}

// Opened from a "Needs fit review" row or the guide. The review itself is
// the shared ModelFitReview surface (same as Models); swapping frames is the
// other way to resolve a fit the merchant is not happy with, so it is offered
// here rather than only in the row menu.
export function ReviewFitDialog({ mapping, themeUrl, onChooseModel }) {
  const shopify = useAppBridge()
  const markReviewed = useMarkFitReviewed('workspace-review-fit')

  const chooseModel = () => {
    if (!mapping) return
    shopify.modal.hide('workspace-review-fit')
    onChooseModel(mapping)
  }

  return (
    <s-modal id="workspace-review-fit" heading={`Review fit for ${mapping?.product?.title ?? 'product'}`}>
      <s-stack direction="block" gap="base">
        {mapping && <ModelFitReview modelAssetId={mapping.modelAssetId} themeUrl={themeUrl} />}
        {markReviewed.error && (
          <s-banner heading="Could not mark fit as reviewed" tone="critical">{markReviewed.error}</s-banner>
        )}
      </s-stack>
      <s-button slot="secondary-actions" commandFor="workspace-review-fit" command="--hide">Close</s-button>
      <s-button slot="secondary-actions" disabled={!mapping} onClick={chooseModel}>
        Choose a different model
      </s-button>
      {/* Accepting the fit is the common outcome of a review, so it is the
          primary action; it clears "Needs fit review" for every product using
          this model. */}
      <s-button
        slot="primary-action"
        variant="primary"
        disabled={!mapping || markReviewed.busy}
        {...(markReviewed.busy ? { loading: true } : {})}
        onClick={() => markReviewed.submit(mapping?.modelAssetId)}
      >
        Mark as reviewed
      </s-button>
    </s-modal>
  )
}

// Setup done: the usual guide. Mid-setup: the guide only for recovery states
// the steps don't cover (the theme action duplicates step 3; 'setup' kinds
// duplicate steps 1 and 2).
// True while the unpaid setup's "Choose a plan to go live" step is the current
// one: that step carries the Choose a plan button, so PlanUsage hides its own.
export function planStepCurrent(setup) {
  return Boolean(setup?.steps?.some((s) => s.id === 'plan' && s.state === 'current'))
}

export function showGuide(setup, guide) {
  if (setup?.done) return true
  return guide?.kind === 'recovery' && guide.action?.id !== 'theme'
}

export default function Workspace() {
  const loaderData = useLoaderData()
  const location = useLocation()
  const revalidator = useRevalidator()
  const shopify = useAppBridge()
  // The loader only knows try-on is live once a product page has rendered the
  // button. App Bridge knows the moment the embed is saved, so its answer
  // upgrades setup and row statuses right away.
  const { active: embedActive, check: checkEmbed } = useEmbedActive(shopify)
  const data = useMemo(() => withEmbedActive(loaderData, embedActive), [loaderData, embedActive])
  // Setup and rows stay "Live" from past storefront views even if the embed
  // was switched off later, so warn (with the way back) when App Bridge says so.
  const embedOff = embedOffWarning(data.setup, embedActive)
  // Confirm the switch only when we saw it go from off to on in this visit
  // (the merchant saved in the theme editor tab and came back), not on every load.
  const previousEmbedActive = useRef(embedActive)
  useEffect(() => {
    if (previousEmbedActive.current === false && embedActive === true) {
      shopify.toast.show('Try-on is live in your store')
    }
    previousEmbedActive.current = embedActive
  }, [embedActive, shopify])
  const initialRequest = initialAddRequest(location.search, data.assets, data.usage?.atLimit)
  const [status, setStatus] = useState('all')
  // Models' "View products" links here with ?q=<model name> so the list opens
  // already narrowed to that model's products.
  const [query, setQuery] = useState(new URLSearchParams(location.search).get('q') ?? '')
  const [addTryOnOpen, setAddTryOnOpen] = useState(initialRequest.open)
  const [initialModelId] = useState(initialRequest.modelId)
  const [previewMapping, setPreviewMapping] = useState(null)
  const [reviewMapping, setReviewMapping] = useState(null)
  const [changeMapping, setChangeMapping] = useState(null)
  const [changeDialogSession, setChangeDialogSession] = useState(0)
  const [removeMapping, setRemoveMapping] = useState(null)
  const addTryOnTriggerRef = useRef(null)
  const addTryOnFocusControllerRef = useRef(null)
  if (!addTryOnFocusControllerRef.current) {
    addTryOnFocusControllerRef.current = createAddTryOnFocusController({
      setOpen: setAddTryOnOpen,
      triggerRef: addTryOnTriggerRef,
      initiallyOpen: initialRequest.open,
    })
  }
  const addTryOnFocusController = addTryOnFocusControllerRef.current
  const visibleMappings = filterWorkspaceMappings(data.mappings, { status, query })
  const hasOperations = data.mappings.length > 0
  const unpaidPreviewMapping = data.paid === false && !data.setup?.done ? data.mappings[0] ?? null : null
  const guideAction = data.guide.action
  // Every mapping's themeUrl is now the same store-wide embed link, so the
  // guided row is identified by the id the guide carries, not by its URL.
  const guidedMappingId = ['choose-model', 'review-fit', 'theme'].includes(guideAction?.id)
    ? guideAction.mappingId ?? null
    : null

  const openAddTryOn = addTryOnFocusController.open
  const handleGuideAction = (guideAction) => {
    if (guideAction.id === 'add-try-on') openAddTryOn()
    if (guideAction.id === 'choose-model') {
      const mapping = data.mappings.find((candidate) => candidate.id === guideAction.mappingId)
      if (mapping) openChangeModel(mapping)
    }
    if (guideAction.id === 'review-fit') {
      const mapping = data.mappings.find((candidate) => candidate.id === guideAction.mappingId)
      if (mapping) openReviewFit(mapping)
    }
  }
  const openPreview = (mapping) => {
    setPreviewMapping(mapping)
    shopify.modal.show('workspace-preview')
  }
  const openReviewFit = (mapping) => {
    setReviewMapping(mapping)
    shopify.modal.show('workspace-review-fit')
  }
  // These two dialogs are keyed by mapping, so picking a different product
  // replaces the <s-modal> element. flushSync puts the new one in the DOM
  // before show() looks it up by id; otherwise show() reaches the element
  // React is about to remove and the first tap on a row opens nothing.
  const openChangeModel = (mapping) => {
    flushSync(() => {
      setChangeMapping(mapping)
      setChangeDialogSession((current) => current + 1)
    })
    shopify.modal.show('workspace-change-model')
  }
  const openRemove = (mapping) => {
    flushSync(() => setRemoveMapping(mapping))
    shopify.modal.show('workspace-remove-tryon')
  }
  const refreshWorkspace = useCallback(() => revalidator.revalidate(), [revalidator])
  const chooseVariants = useChooseVariants({ shopify, onDone: refreshWorkspace })
  const handlePublished = () => {
    shopify.toast.show('Try-on published')
    refreshWorkspace()
  }

  return (
    <s-page heading="Workspace">
      {hasOperations && (
        <s-button
          ref={addTryOnTriggerRef}
          slot="primary-action"
          commandFor="add-tryon-flow"
          command="--show"
          onClick={openAddTryOn}
          disabled={data.usage.atLimit}
        >
          Add try-on
        </s-button>
      )}

      <div className="workspace-shell">
        {/* The standalone "Your plan limit is reached / View plans" banner that
            used to sit here is gone: PlanUsage below is always present, turns
            amber at the limit and carries its own Upgrade action, and the guide
            surfaces the limit too. Three routes to the same pricing page on one
            screen was noise, not urgency. */}
        <IntroPlanBanner intro={data.intro} pricingUrl={data.pricingUrl} />
        <PlanUsage
          usage={data.usage}
          aiModels={data.aiModels}
          freeModelUsed={data.freeModelUsed === true}
          showPlanAction={!planStepCurrent(data.setup)}
        />
        <SetupSteps
          setup={data.setup}
          embedUrl={data.embedUrl}
          storefrontUrl={data.storefrontUrl}
          pricingUrl={data.pricingUrl ?? data.usage?.pricingUrl ?? null}
          freeModelUsed={data.freeModelUsed === true}
          aiEnabled={Boolean(data.aiModels)}
          onUploadModel={openAddTryOn}
          onCheckAgain={() => { checkEmbed(); refreshWorkspace() }}
        />
        {unpaidPreviewMapping && (
          // Unpaid shops cannot go live yet, but the signed preview link works:
          // the QR is how they try their free model on before choosing a plan.
          <s-section heading="Try it on your phone">
            <PreviewPanel mapping={unpaidPreviewMapping} />
          </s-section>
        )}
        {embedOff && (
          <EmbedOffBanner embedUrl={data.embedUrl} onCheckAgain={() => { checkEmbed(); refreshWorkspace() }} />
        )}
        {showGuide(data.setup, data.guide) && !(embedOff && data.guide?.kind === 'complete') && <WorkspaceGuide guide={data.guide} onAction={handleGuideAction} />}
        {/* Always mounted when AI is on, so a bulk run in flight survives the
            setup steps changing underneath it. PlanUsage already shows the AI
            allowance, hence showBalance={false}. */}
        {data.aiModels && <AiModelFlow initialAllowance={data.aiModels} showBalance={false} maxProducts={data.usage?.planName === 'Preview' ? 1 : MAX_PRODUCTS} />}
        <PhotoTryonCard panel={data.photoTryon} />
        <EngravingCard panel={data.engraving} />
        {hasOperations && (
          <>
            <ShopperVisitsLine visits={data.shopperVisits30d} />
            {/* A native Polaris card; padding="none" lets the table run to its edges.
                Search and status live in the table's own filter bar. */}
            <s-section padding="none" accessibilityLabel="Product operations">
              <ProductOperationsList
                mappings={visibleMappings}
                totalCount={data.mappings.length}
                pricingUrl={data.usage.pricingUrl}
                guidedMappingId={guidedMappingId}
                onPreview={openPreview}
                onChangeModel={openChangeModel}
                onReviewFit={openReviewFit}
                onRemove={openRemove}
                onChooseVariants={chooseVariants}
                paid={data.paid !== false}
                renderFilters={(slot) => (
                  <WorkspaceFilters
                    slot={slot}
                    paid={data.paid !== false}
                    counts={data.counts}
                    status={status}
                    query={query}
                    onStatusChange={setStatus}
                    onQueryChange={setQuery}
                  />
                )}
              />
            </s-section>
          </>
        )}
      </div>

      <AddTryOnFlow assets={data.assets} initialModelId={initialModelId} open={addTryOnOpen} onClose={addTryOnFocusController.afterHide} onPublished={handlePublished} />

      <s-modal id="workspace-preview" heading={`Preview ${previewMapping?.product?.title ?? 'try-on'}`}>
        {previewMapping && <PreviewPanel mapping={previewMapping} />}
      </s-modal>
      <ReviewFitDialog mapping={reviewMapping} themeUrl={data.themeUrl} onChooseModel={openChangeModel} />
      <ChangeModelDialog key={changeMapping?.id ?? 'no-change'} mapping={changeMapping} assets={data.assets} onDone={refreshWorkspace} session={changeDialogSession} />
      <RemoveTryOnDialog key={removeMapping?.id ?? 'no-remove'} mapping={removeMapping} onDone={refreshWorkspace} />

      {data.paid !== false && (
        <s-section slot="aside" heading="AI shopping search">
          <AgentListingControl listed={data.listedInAgentSearch ?? null} />
        </s-section>
      )}
      <s-section slot="aside" heading="Support">
        <s-paragraph><s-link href="/app/tutorial">Tutorial</s-link></s-paragraph>
        <s-paragraph><s-link href="/app/additional">Help and troubleshooting</s-link></s-paragraph>
        <s-paragraph><s-link href="/privacy" target="_blank">Privacy policy</s-link></s-paragraph>
        <s-paragraph>Need help? <s-link href="mailto:zendolabs@gmail.com">Contact support</s-link>.</s-paragraph>
      </s-section>
    </s-page>
  )
}

export const headers = (headersArgs) => boundary.headers(headersArgs)
