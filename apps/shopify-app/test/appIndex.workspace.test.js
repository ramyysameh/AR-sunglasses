import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import WorkspaceGuide from '../app/components/WorkspaceGuide.jsx'
import WorkspaceFilters from '../app/components/WorkspaceFilters.jsx'
import ProductOperationsList, { primaryActionFor } from '../app/components/ProductOperationsList.jsx'
import { AddTryOnFlow } from '../app/components/AddTryOnFlow.jsx'
import TopLevelAdminAction from '../app/components/TopLevelAdminAction.jsx'
import PlanUsage from '../app/components/PlanUsage.jsx'
import AiModelFlow from '../app/components/AiModelFlow.jsx'
import SetupSteps from '../app/components/SetupSteps.jsx'
import ModelFitReview from '../app/components/ModelFitReview.jsx'
import EmbedOffBanner from '../app/components/EmbedOffBanner.jsx'
import PreviewPanel from '../app/components/PreviewPanel.jsx'

const harness = vi.hoisted(() => ({
  data: null,
  location: { search: '' },
  revalidate: vi.fn(),
  toast: vi.fn(),
  embedActive: null,
  checkEmbed: vi.fn(),
  modalShow: vi.fn(),
  modalHide: vi.fn(),
  fetcher: {
    data: null,
    state: 'idle',
    submit: vi.fn(),
    // eslint-disable-next-line react/prop-types -- lightweight fetcher form double
    Form: ({ children, ...props }) => React.createElement('form', props, children),
  },
  state: [],
  stateIndex: 0,
}))

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal()),
  useCallback: (callback) => callback,
  useEffect: () => undefined,
  useMemo: (factory) => factory(),
  useRef: (initial) => {
    const index = harness.stateIndex++
    if (harness.state[index] === undefined) harness.state[index] = { current: initial }
    return harness.state[index]
  },
  useState: (initial) => {
    const index = harness.stateIndex++
    if (harness.state[index] === undefined) harness.state[index] = initial
    return [harness.state[index], (value) => {
      harness.state[index] = typeof value === 'function' ? value(harness.state[index]) : value
    }]
  },
}))
vi.mock('../app/components/useEmbedActive', () => ({
  useEmbedActive: () => ({ active: harness.embedActive ?? null, check: harness.checkEmbed }),
}))

vi.mock('react-router', () => ({
  useFetcher: () => harness.fetcher,
  useLoaderData: () => harness.data,
  useLocation: () => harness.location,
  useRevalidator: () => ({ revalidate: harness.revalidate }),
}))
vi.mock('@shopify/app-bridge-react', () => ({
  useAppBridge: () => ({
    toast: { show: harness.toast },
    modal: { show: harness.modalShow, hide: harness.modalHide },
  }),
}))
vi.mock('../app/shopify.server.js', () => ({
  authenticate: { admin: vi.fn() },
}))
vi.mock('../app/productActions.server.js', () => ({
  handleProductAction: vi.fn(),
}))
vi.mock('../app/db.server.js', () => ({ default: {} }))
vi.mock('../app/generations.server.js', () => ({
  aiGenerationEnabled: vi.fn(() => false),
  getAllowance: vi.fn(),
}))

global.React = React

const {
  default: Workspace,
  initialAddRequest,
  ReviewFitDialog,
} = await import('../app/routes/app._index.jsx')

const readyAsset = { id: 'ready-model', label: 'Ready model', status: 'ready' }

function baseData(overrides = {}) {
  return {
    assets: [readyAsset],
    mappings: [],
    counts: { all: 0, live: 0, needsAttention: 0 },
    usage: { used: 0, limit: 5, atLimit: false, pricingUrl: '/plans' },
    guide: { kind: 'setup', title: 'Add your first product', detail: 'Choose a model.', action: { id: 'add-try-on', label: 'Add try-on' } },
    themeUrl: 'https://shop.test/admin/themes/current/editor?template=product',
    setup: { done: true, steps: [] },
    embedUrl: 'https://shop.test/admin/themes/current/editor?context=apps',
    storefrontUrl: 'https://shop.test',
    aiModels: null,
    ...overrides,
  }
}

function findElements(node, type) {
  if (!node || typeof node !== 'object') return []
  const matches = node.type === type ? [node] : []
  const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]
  return matches.concat(children.flat(Infinity).flatMap((child) => findElements(child, type)))
}

function findComponent(node, type) {
  return findElements(node, type)[0]
}

function render(data, search = '') {
  harness.data = data
  harness.location = { search }
  harness.stateIndex = 0
  return Workspace()
}

beforeEach(() => {
  harness.embedActive = null
  harness.state = []
  harness.stateIndex = 0
  harness.revalidate.mockReset()
  harness.fetcher.submit.mockReset()
  harness.toast.mockReset()
  harness.modalShow.mockReset()
  harness.modalHide.mockReset()
})

describe('Workspace route composition', () => {
  it('warns with a way back when setup is done but the embed is switched off', () => {
    const complete = { kind: 'complete', title: 'Everything is live', detail: '4 products are ready', action: null }
    expect(findComponent(render(baseData({ guide: complete })), EmbedOffBanner)).toBeUndefined()

    harness.embedActive = false
    const page = render(baseData({ guide: complete }))
    const banner = findComponent(page, EmbedOffBanner)
    expect(banner.props.embedUrl).toBe('https://shop.test/admin/themes/current/editor?context=apps')
    // "Everything is live" would contradict the banner.
    expect(findComponent(page, WorkspaceGuide)).toBeUndefined()
    banner.props.onCheckAgain()
    expect(harness.checkEmbed).toHaveBeenCalled()
    expect(harness.revalidate).toHaveBeenCalled()

    // Mid-setup, step 3 already offers the button: no banner.
    const setup = { done: false, steps: [{ id: 'create', state: 'done' }, { id: 'save', state: 'done' }, { id: 'turn-on', state: 'current' }] }
    expect(findComponent(render(baseData({ setup })), EmbedOffBanner)).toBeUndefined()
  })

  it('shows the guided setup instead of the plain guide until setup is done', () => {
    const setup = {
      done: false,
      steps: [
        { id: 'create', title: 'Create 3D models', state: 'current' },
        { id: 'save', title: 'Review and save', state: 'upcoming' },
        { id: 'turn-on', title: 'Turn on try-on in your store', state: 'upcoming' },
      ],
    }
    const page = render(baseData({ setup, aiModels: { used: 0, limit: 10 } }))
    const steps = findComponent(page, SetupSteps)
    expect(steps.props.setup).toBe(setup)
    expect(steps.props.embedUrl).toBe('https://shop.test/admin/themes/current/editor?context=apps')
    expect(steps.props.storefrontUrl).toBe('https://shop.test')
    expect(steps.props.aiEnabled).toBe(true)
    expect(steps.props.children).toBeUndefined()
    // baseData's guide is a 'setup' kind: it duplicates steps 1 and 2.
    expect(findComponent(page, WorkspaceGuide)).toBeUndefined()

    const done = render(baseData())
    expect(findComponent(done, WorkspaceGuide)).toBeDefined()
    expect(findComponent(done, SetupSteps).props.aiEnabled).toBe(false)
  })

  it('shows the phone preview (QR) for the mapped product while an unpaid shop is on the plan step', () => {
    const mapping = {
      id: 'm1',
      productId: 'gid://shopify/Product/1',
      status: 'add-to-theme',
      product: { title: 'Lumen' },
      modelAsset: readyAsset,
      previewUrl: 'https://engine.test/tryon/index.html?token=t',
      qr: 'data:image/png;base64,AAA',
    }
    const setup = {
      done: false,
      steps: [
        { id: 'pick', title: 'Pick a product', state: 'done' },
        { id: 'create', title: 'Create its 3D model (free)', state: 'done' },
        { id: 'try', title: 'Try it on', state: 'done' },
        { id: 'plan', title: 'Choose a plan to go live', state: 'current' },
      ],
    }
    const unpaid = render(baseData({
      paid: false,
      pricingUrl: 'https://admin.shopify.com/pricing',
      mappings: [mapping],
      counts: { all: 1, live: 0, needsAttention: 1 },
      setup,
    }))
    const panel = findComponent(unpaid, PreviewPanel)
    expect(panel.props.mapping).toBe(mapping)
    const steps = findComponent(unpaid, SetupSteps)
    expect(steps.props.pricingUrl).toBe('https://admin.shopify.com/pricing')
    expect(steps.props.freeModelUsed).toBe(false)
    const usedPage = render(baseData({ paid: false, freeModelUsed: true, setup }))
    expect(findComponent(usedPage, SetupSteps).props.freeModelUsed).toBe(true)
    expect(findComponent(usedPage, PlanUsage).props.freeModelUsed).toBe(true)

    // Paid shops, and unpaid shops with nothing mapped yet, do not get it.
    expect(findComponent(render(baseData({ mappings: [mapping], counts: { all: 1, live: 0, needsAttention: 1 } })), PreviewPanel)).toBeUndefined()
    expect(findComponent(render(baseData({ paid: false, setup })), PreviewPanel)).toBeUndefined()
  })

  it('keeps Create with AI mounted while setup is in progress and after it is done', () => {
    const aiModels = { used: 0, limit: 10 }
    const inProgress = { done: false, steps: [{ id: 'create', title: 'a', state: 'done' }, { id: 'save', title: 'b', state: 'done' }, { id: 'turn-on', title: 'c', state: 'current' }] }
    for (const setup of [inProgress, { done: true, steps: [] }]) {
      const flow = findComponent(render(baseData({ setup, aiModels })), AiModelFlow)
      expect(flow.props.initialAllowance).toBe(aiModels)
      expect(flow.props.showBalance).toBe(false)
    }
    expect(findComponent(render(baseData({ aiModels: null })), AiModelFlow)).toBeUndefined()
  })

  it('shows recovery guidance mid-setup except the theme action that duplicates step 3', () => {
    const setup = { done: false, steps: [] }
    const recovery = { kind: 'recovery', title: 'A model needs attention', detail: 'Willow', action: { id: 'choose-model', mappingId: 'issue', label: 'Choose model' } }
    const theme = { kind: 'recovery', title: 'Turn on try-on in your store', detail: 'x', action: { id: 'theme', mappingId: 't', label: 'Turn on try-on' } }
    expect(findComponent(render(baseData({ setup, guide: recovery })), WorkspaceGuide)).toBeDefined()
    expect(findComponent(render(baseData({ setup, guide: theme })), WorkspaceGuide)).toBeUndefined()
    expect(findComponent(render(baseData({ setup, guide: { kind: 'complete', title: 'x', detail: 'y', action: null } })), WorkspaceGuide)).toBeUndefined()
  })

  it('renders merchant-safe page and dialog copy', () => {
    const data = baseData({
      mappings: [{
        id: 'issue',
        productId: 'gid://shopify/Product/1',
        status: 'model-issue',
        product: { title: 'Willow' },
        modelAsset: readyAsset,
      }],
      counts: { all: 1, live: 0, needsAttention: 1 },
      guide: {
        kind: 'recovery',
        title: 'A model needs attention',
        detail: 'Willow',
        action: { id: 'choose-model', mappingId: 'issue', label: 'Choose model' },
      },
    })

    harness.data = data
    harness.location = { search: '' }
    harness.stateIndex = 0
    const html = renderToStaticMarkup(React.createElement(Workspace))

    expect(html).toContain('heading="Workspace"')
    expect(html).toContain('A model needs attention')
    expect(html).toContain('heading="Choose a model"')
    expect(html).toContain('heading="Change model for product"')
    expect(html).toContain('heading="Remove try-on from this product?"')
    expect(html).toContain('heading="Preview try-on"')
    expect(html).toContain('>Close</s-button>')
    expect(html).toContain('>Cancel</s-button>')
    expect(html).toContain('>Change model</s-button>')
    expect(html).toContain('>Remove try-on</s-button>')
    expect(html).not.toMatch(/metafields?|GLB parsing|storage keys?|GraphQL|render pipelines?/i)
  })

  it('restores Add try-on focus once when an opened modal finishes hiding', () => {
    const focus = vi.fn()
    const page = render(baseData({
      mappings: [{ id: 'live', status: 'live', product: { title: 'Aviator' }, modelAsset: readyAsset }],
      counts: { all: 1, live: 1, needsAttention: 0 },
    }))
    const trigger = findElements(page, 's-button')
      .find((button) => button.props.slot === 'primary-action')
    const flow = findComponent(page, AddTryOnFlow)
    trigger.ref.current = { focus }

    trigger.props.onClick()
    flow.props.onClose()
    flow.props.onClose()

    expect(harness.state).toContain(false)
    expect(focus).toHaveBeenCalledTimes(1)
  })

  it('renders the page-level Add try-on primary only when products exist to manage', () => {
    const page = render(baseData())
    expect(page.type).toBe('s-page')
    expect(page.props.heading).toBe('Workspace')
    const pagePrimaries = findElements(page, 's-button').filter((button) => button.props.slot === 'primary-action')
    expect(pagePrimaries).toHaveLength(0)

    const activePage = render(baseData({
      mappings: [{ id: 'live', status: 'live', product: { title: 'Aviator' }, modelAsset: readyAsset }],
      counts: { all: 1, live: 1, needsAttention: 0 },
    }))
    const activePrimaries = findElements(activePage, 's-button').filter((button) => button.props.slot === 'primary-action')
    expect(activePrimaries).toHaveLength(1)
    expect(activePrimaries[0].props.children).toBe('Add try-on')
    expect(activePrimaries[0].props.commandFor).toBe('add-tryon-flow')
    expect(activePrimaries[0].props.command).toBe('--show')
  })

  it.each([
    ['model issue', {
      id: 'issue',
      status: 'model-issue',
      product: { title: 'Willow' },
      modelAsset: readyAsset,
    }, {
      kind: 'recovery',
      title: 'A model needs attention',
      detail: 'Willow',
      action: { id: 'choose-model', mappingId: 'issue', label: 'Choose model' },
    }],
    ['add to theme', {
      id: 'theme',
      status: 'add-to-theme',
      product: { title: 'Lumen' },
      modelAsset: readyAsset,
      themeUrl: '/theme-editor',
    }, {
      kind: 'recovery',
      title: 'Turn on try-on in your store',
      detail: 'In the theme editor, click Save.',
      action: { id: 'theme', mappingId: 'theme', href: '/theme-editor', label: 'Turn on try-on' },
    }],
  ])('shows a compact plan route beside disabled Add while preserving the %s guide', (_case, mapping, guide) => {
    const page = render(baseData({
      mappings: [mapping],
      counts: { all: 1, live: 0, needsAttention: 1 },
      usage: { used: 1, limit: 1, atLimit: true, pricingUrl: '/plans' },
      guide,
    }))
    const addButton = findElements(page, 's-button')
      .find((candidate) => candidate.props.slot === 'primary-action')
    // The standalone "Your plan limit is reached / View plans" banner this
    // used to assert has been removed: PlanUsage is always present, turns
    // amber at the limit and carries its own Upgrade action, and the guide
    // surfaces the limit too, so the banner was a third route to the same
    // pricing page on one screen. The plan route now lives inside PlanUsage,
    // which this helper does not render into (findElements matches element
    // types without invoking function components), so the route-level
    // contract asserted here is that PlanUsage receives the limit state --
    // planUsage.ui.test.js covers the meter and the Upgrade button it builds
    // from it, including that the button is a TopLevelAdminAction and not an
    // <s-button href target="_top"> App Bridge would intercept.
    const planUsage = findComponent(page, PlanUsage)

    expect(addButton.props.disabled).toBe(true)
    expect(planUsage.props.usage).toMatchObject({ atLimit: true, pricingUrl: '/plans' })
    expect(findComponent(page, TopLevelAdminAction)).toBeUndefined()
    expect(findComponent(page, WorkspaceGuide).props.guide).toEqual(guide)
  })

  it('preselects only a ready model from an add deep link', () => {
    expect(initialAddRequest('?add=1&model=ready-model', [readyAsset])).toEqual({
      open: true,
      modelId: 'ready-model',
    })
    expect(initialAddRequest('?add=1&model=processing', [{ id: 'processing', status: 'processing' }]))
      .toEqual({ open: true, modelId: undefined })
    expect(initialAddRequest('?add=1&model=missing-status', [{ id: 'missing-status' }]))
      .toEqual({ open: true, modelId: undefined })
    expect(initialAddRequest('?add=1&model=unknown', [{ id: 'unknown', status: 'unknown' }]))
      .toEqual({ open: true, modelId: undefined })
    expect(initialAddRequest('?add=1&model=uppercase', [{ id: 'uppercase', status: 'READY' }]))
      .toEqual({ open: true, modelId: 'uppercase' })
    // A flagged model the merchant reviewed can be handed off like a ready one.
    expect(initialAddRequest('?add=1&model=reviewed', [{ id: 'reviewed', status: 'needs_manual', fitReviewedAt: '2026-09-20' }]))
      .toEqual({ open: true, modelId: 'reviewed' })
    // At the plan limit the deep link does not open a flow that can only fail.
    expect(initialAddRequest('?add=1&model=ready-model', [readyAsset], true))
      .toEqual({ open: false, modelId: undefined })
    expect(initialAddRequest('?model=ready-model', [readyAsset])).toEqual({ open: false, modelId: undefined })
  })

  it('opens change model for the exact mapping selected by guide recovery', () => {
    const first = { id: 'first', status: 'model-issue', product: { title: 'First' }, modelAsset: readyAsset }
    const selected = { id: 'selected', status: 'model-issue', product: { title: 'Selected' }, modelAsset: readyAsset }
    const data = baseData({
      mappings: [first, selected],
      counts: { all: 2, live: 0, needsAttention: 2 },
      guide: {
        kind: 'recovery',
        title: 'A model needs attention',
        detail: 'Selected',
        action: { id: 'choose-model', mappingId: 'selected', label: 'Choose model' },
      },
    })
    const page = render(data)
    findComponent(page, WorkspaceGuide).props.onAction(data.guide.action)

    expect(harness.state).toContain(selected)
    expect(harness.state).not.toContain(first)
    expect(harness.modalShow).toHaveBeenCalledWith('workspace-change-model')
  })

  it('marks the guided theme row by id when every row shares the embed URL', () => {
    const embedUrl = 'https://shop.test/admin/themes/current/editor?context=apps&activateAppId=key%2Ftryon_embed'
    const page = render(baseData({
      mappings: [
        { id: 'first', status: 'live', product: { title: 'Aviator' }, modelAsset: readyAsset, themeUrl: embedUrl },
        { id: 'theme', status: 'add-to-theme', product: { title: 'Lumen' }, modelAsset: readyAsset, themeUrl: embedUrl },
      ],
      counts: { all: 2, live: 1, needsAttention: 1 },
      guide: {
        kind: 'recovery',
        title: 'Turn on try-on in your store',
        detail: 'In the theme editor, click Save.',
        action: { id: 'theme', mappingId: 'theme', href: embedUrl, label: 'Turn on try-on' },
      },
    }))
    expect(findComponent(page, ProductOperationsList).props.guidedMappingId).toBe('theme')
  })

  it.each([
    ['empty', baseData({ assets: [], guide: { kind: 'setup', title: 'Upload your first model', detail: 'Add a ready-to-use eyewear model.', action: { id: 'add-try-on', label: 'Upload model' } } }), { id: 'add-try-on', label: 'Upload model' }],
    ['live', baseData({ mappings: [{ id: 'live', status: 'live', product: { title: 'Aviator' }, modelAsset: readyAsset }], counts: { all: 1, live: 1, needsAttention: 0 }, guide: { kind: 'complete', title: 'Everything is live', detail: '1 product is ready', action: null } }), { id: 'preview', label: 'Preview' }],
    ['add-to-theme', baseData({ mappings: [{ id: 'theme', status: 'add-to-theme', product: { title: 'Lumen' }, modelAsset: readyAsset, themeUrl: 'https://shop.test/admin/themes/current/editor?context=apps&activateAppId=key%2Ftryon_embed' }], counts: { all: 1, live: 0, needsAttention: 1 }, guide: { kind: 'recovery', title: 'Turn on try-on in your store', detail: 'In the theme editor, click Save.', action: { id: 'theme', mappingId: 'theme', label: 'Turn on try-on', href: 'https://shop.test/admin/themes/current/editor?context=apps&activateAppId=key%2Ftryon_embed' } } }), { id: 'theme', mappingId: 'theme', label: 'Turn on try-on', href: 'https://shop.test/admin/themes/current/editor?context=apps&activateAppId=key%2Ftryon_embed' }],
    ['model-issue', baseData({ mappings: [{ id: 'issue', status: 'model-issue', product: { title: 'Willow' }, modelAsset: readyAsset }], counts: { all: 1, live: 0, needsAttention: 1 }, guide: { kind: 'recovery', title: 'A model needs attention', detail: 'Willow', action: { id: 'choose-model', mappingId: 'issue', label: 'Choose model' } } }), { id: 'choose-model', mappingId: 'issue', label: 'Choose model' }],
    ['plan-limit', baseData({ mappings: [{ id: 'live-limit', status: 'live', product: { title: 'Cedar' }, modelAsset: readyAsset }], counts: { all: 1, live: 1, needsAttention: 0 }, usage: { used: 1, limit: 1, atLimit: true, pricingUrl: '/plans' }, guide: { kind: 'recovery', title: 'Your plan limit is reached', detail: 'Upgrade before adding another product.', action: { id: 'plans', label: 'View plans', href: '/plans' } } }), { id: 'plans', label: 'View plans', href: '/plans' }],
  ])('exposes one merchant-safe contextual primary for %s', (_state, data, expected) => {
    const page = render(data)
    const guideAction = findComponent(page, WorkspaceGuide).props.guide.action
    const list = findComponent(page, ProductOperationsList)
    const rowActions = (list?.props.mappings ?? [])
      .map((mapping) => primaryActionFor(mapping, list.props.pricingUrl))
      .filter(Boolean)
    const contextual = guideAction ? [guideAction] : rowActions

    expect(contextual).toEqual([expected])
    expect(JSON.stringify({ guideAction, rowActions })).not.toMatch(/metafield|GLB parsing|render pipeline/i)
  })

  it.each([
    ['empty', baseData(), false],
    ['live', baseData({ mappings: [{ id: 'live', status: 'live', product: { title: 'Aviator' }, modelAsset: readyAsset }], counts: { all: 1, live: 1, needsAttention: 0 }, guide: { kind: 'complete', title: 'Everything is live', detail: '1 product is ready', action: null } })],
    ['add-to-theme', baseData({ mappings: [{ id: 'theme', status: 'add-to-theme', product: { title: 'Lumen' }, modelAsset: readyAsset, themeUrl: 'https://shop.test/admin/themes/current/editor?context=apps&activateAppId=key%2Ftryon_embed' }], counts: { all: 1, live: 0, needsAttention: 1 } })],
    ['model-issue', baseData({ mappings: [{ id: 'issue', status: 'model-issue', product: { title: 'Willow' }, modelAsset: readyAsset }], counts: { all: 1, live: 0, needsAttention: 1 } })],
    ['plan-limit', baseData({ mappings: [{ id: 'limit', status: 'plan-limit', product: { title: 'Cedar' }, modelAsset: readyAsset }], counts: { all: 1, live: 0, needsAttention: 1 }, usage: { used: 1, limit: 1, atLimit: true, pricingUrl: '/plans' } })],
  ])('keeps setup focused and adds operations only when there are mapped products for %s merchants', (_state, data, hasOperations = true) => {
    const page = render(data)
    expect(findComponent(page, WorkspaceGuide)).toBeDefined()
    const list = findComponent(page, ProductOperationsList)
    expect(Boolean(list)).toBe(hasOperations)
    // Filters render inside the table's own filter bar, not above the card.
    expect(findComponent(page, WorkspaceFilters)).toBeUndefined()
    if (hasOperations) {
      const filters = list.props.renderFilters('filters')
      expect(filters.type).toBe(WorkspaceFilters)
      expect(filters.props.slot).toBe('filters')
    }
    expect(findComponent(page, AddTryOnFlow)).toBeDefined()
  })

  it('passes the exact product theme URL and wires row interactions', () => {
    const mapping = {
      id: 'theme',
      productId: 'gid://shopify/Product/1',
      status: 'add-to-theme',
      product: { title: 'Lumen' },
      modelAsset: readyAsset,
      themeUrl: 'https://shop.test/admin/themes/current/editor?context=apps&activateAppId=key%2Ftryon_embed',
    }
    const page = render(baseData({ mappings: [mapping], counts: { all: 1, live: 0, needsAttention: 1 } }))
    const list = findComponent(page, ProductOperationsList)
    expect(list.props.mappings[0].themeUrl).toBe(mapping.themeUrl)

    list.props.onPreview(mapping)
    expect(harness.modalShow).toHaveBeenCalledWith('workspace-preview')
    list.props.onChangeModel(mapping)
    expect(harness.modalShow).toHaveBeenCalledWith('workspace-change-model')
    list.props.onRemove(mapping)
    expect(harness.modalShow).toHaveBeenCalledWith('workspace-remove-tryon')
    expect(harness.state.filter((value) => value === mapping)).toHaveLength(3)
  })

  it('closes, toasts, and revalidates after publication', () => {
    const page = render(baseData(), '?add=1&model=ready-model')
    const flow = findComponent(page, AddTryOnFlow)
    flow.props.onPublished()
    expect(harness.toast).toHaveBeenCalledWith('Try-on published')
    expect(harness.revalidate).toHaveBeenCalledTimes(1)
  })

  it('reviews a fit in place and offers a model swap from the review', () => {
    const mapping = { id: 'fit', productId: 'gid://shopify/Product/1', modelAssetId: 'asset-1', status: 'review-fit', product: { title: 'Aria' } }
    const onChooseModel = vi.fn()
    const dialog = ReviewFitDialog({ mapping, themeUrl: '/theme', onChooseModel })
    const html = renderToStaticMarkup(dialog)

    expect(dialog.props.id).toBe('workspace-review-fit')
    expect(dialog.props.heading).toBe('Review fit for Aria')
    expect(html).toContain('Review the fit')
    const review = findComponent(dialog, ModelFitReview)
    expect(review.props).toMatchObject({ modelAssetId: 'asset-1', themeUrl: '/theme' })
    const buttons = findElements(dialog, 's-button')
    // Accepting the fit is the primary outcome of a review.
    const accept = buttons.find((button) => button.props.slot === 'primary-action')
    expect(accept.props.children).toBe('Mark as reviewed')
    accept.props.onClick()
    expect(harness.fetcher.submit).toHaveBeenCalledWith(
      { intent: 'mark-fit-reviewed', modelAssetId: 'asset-1' },
      { method: 'POST' },
    )

    const swap = buttons.find((button) => button.props.children === 'Choose a different model')
    expect(swap.props.slot).toBe('secondary-actions')
    swap.props.onClick()
    expect(harness.modalHide).toHaveBeenCalledWith('workspace-review-fit')
    expect(onChooseModel).toHaveBeenCalledWith(mapping)
  })

  it('links Help from the workspace support panel', () => {
    const html = renderToStaticMarkup(render(baseData()))
    expect(html).toContain('<s-link href="/app/additional">Help and troubleshooting</s-link>')
  })

  it('links the Tutorial first in the workspace support panel', () => {
    const html = renderToStaticMarkup(render(baseData()))
    expect(html).toContain('heading="Support"><s-paragraph><s-link href="/app/tutorial">Tutorial</s-link></s-paragraph>')
  })

  it('keeps AI shopping search in the side column, above Support, once the shop has a plan', () => {
    const html = renderToStaticMarkup(render(baseData()))
    expect(html).toMatch(/<s-section slot="aside" heading="AI shopping search"><form[^>]*class="agent-listing"[\s\S]*<\/form><\/s-section><s-section slot="aside" heading="Support">/)
    expect(html.match(/class="agent-listing"/g)).toHaveLength(1)
    expect(renderToStaticMarkup(render(baseData({ paid: false })))).not.toContain('AI shopping search')
  })

  it('opens with the search from ?q= so Models can link to one model\'s products', () => {
    const page = render(baseData({
      mappings: [{ id: 'live', status: 'live', product: { title: 'Aviator' }, modelAsset: readyAsset }],
      counts: { all: 1, live: 1, needsAttention: 0 },
    }), '?q=Pelmo')
    const filters = findComponent(page, ProductOperationsList).props.renderFilters('filters')
    expect(filters.props.query).toBe('Pelmo')
  })
})

describe('planStepCurrent', () => {
  it('is true only while the unpaid "Choose a plan" step is current', async () => {
    const { planStepCurrent } = await import('../app/routes/app._index.jsx')
    const steps = (states) => ({ steps: ['pick', 'create', 'try', 'plan'].map((id, i) => ({ id, state: states[i] })) })
    expect(planStepCurrent(steps(['done', 'done', 'done', 'current']))).toBe(true)
    expect(planStepCurrent(steps(['done', 'current', 'upcoming', 'upcoming']))).toBe(false)
    expect(planStepCurrent({ steps: [{ id: 'create', state: 'current' }] })).toBe(false)
    expect(planStepCurrent(undefined)).toBe(false)
  })
})
