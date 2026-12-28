import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import WorkspaceGuide from '../app/components/WorkspaceGuide.jsx'
import WorkspaceFilters, { filterLabel, FILTERS } from '../app/components/WorkspaceFilters.jsx'
import ProductOperationsList, {
  filterWorkspaceMappings,
  primaryActionFor,
  statusDetails,
} from '../app/components/ProductOperationsList.jsx'
import ShopperVisitsLine, { visitsLineText } from '../app/components/ShopperVisitsLine.jsx'
import AgentListingSwitch from '../app/components/AgentListingSwitch.jsx'
import { workspaceGuide } from '../app/workspace.server.js'

global.React = React

// Newlines normalized to \n: the selector preludes below are written as
// literal multi-line strings and matched with indexOf, but git checks this
// repo out with CRLF on Windows, so the raw file would never contain the \n
// these preludes carry. Normalizing here keeps the assertions exactly as
// strict while making them independent of the checkout's line endings.
const workspaceCss = readFileSync(new URL('../app/styles/workspace.css', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')

function extractCssBlock(css, prelude) {
  const preludeIndex = css.indexOf(prelude)
  if (preludeIndex < 0) throw new Error(`Missing CSS block: ${prelude}`)
  const openingBrace = css.indexOf('{', preludeIndex + prelude.length)
  if (openingBrace < 0) throw new Error(`Missing opening brace: ${prelude}`)

  let depth = 1
  for (let index = openingBrace + 1; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1
    if (css[index] === '}') depth -= 1
    if (depth === 0) return css.slice(openingBrace + 1, index)
  }
  throw new Error(`Missing closing brace: ${prelude}`)
}

function findElements(node, type) {
  if (!node || typeof node !== 'object') return []
  if (typeof node.type === 'function') return findElements(node.type(node.props), type)

  const matches = node.type === type ? [node] : []
  const children = Array.isArray(node.props?.children)
    ? node.props.children
    : [node.props?.children]
  return matches.concat(children.flat(Infinity).flatMap((child) => findElements(child, type)))
}

function buttonWithLabel(node, label) {
  return findElements(node, 's-button').find((button) => button.props.children === label)
}

const rows = [
  {
    id: 'live',
    status: 'live',
    product: { title: 'Willow', imageUrl: 'https://cdn.example/willow.jpg', imageAlt: 'Willow glasses' },
    modelAsset: { displayName: 'Clear' },
  },
  {
    id: 'model',
    status: 'model-issue',
    product: { title: 'Gripz', imageUrl: null },
    modelAsset: { originalFilename: 'Black.glb' },
  },
  {
    id: 'theme',
    status: 'add-to-theme',
    product: { title: 'Lumen', imageUrl: null },
    modelAsset: { displayName: 'Tortoise' },
    themeUrl: 'https://admin.shopify.com/themes/current/editor?previewPath=%2Fproducts%2Flumen',
  },
]

describe('workspace filtering and contextual actions', () => {
  it('combines status and case-insensitive product or model search without reordering rows', () => {
    expect(filterWorkspaceMappings(rows, { status: 'needs-attention', query: 'BLACK' }).map((row) => row.id))
      .toEqual(['model'])
    expect(filterWorkspaceMappings(rows, { status: 'all', query: 'l' }).map((row) => row.id))
      .toEqual(['live', 'model', 'theme'])
    expect(filterWorkspaceMappings(rows, { status: 'live', query: 'tortoise' }))
      .toEqual([])
  })

  it('selects exactly one recovery action and receives pricing from page state', () => {
    expect(primaryActionFor(rows[0], '/plans')).toEqual({ id: 'preview', label: 'Preview' })
    expect(primaryActionFor(rows[1], '/plans')).toEqual({ id: 'choose-model', label: 'Choose model' })
    expect(primaryActionFor(rows[2], '/plans')).toEqual({
      id: 'theme',
      label: 'Turn on try-on',
      href: rows[2].themeUrl,
    })
    expect(primaryActionFor({ id: 'limited', status: 'plan-limit', usage: { pricingUrl: '/wrong' } }, '/plans'))
      .toEqual({ id: 'plans', label: 'View plans', href: '/plans' })
    expect(primaryActionFor({ id: 'limited', status: 'plan-limit' }, null)).toBeNull()
    expect(primaryActionFor({ id: 'unknown', status: 'unexpected' }, '/plans')).toBeNull()
  })
})

describe('workspace component accessibility contracts', () => {
  it('keeps all rendered guide, status, and empty-state copy merchant-safe', () => {
    const readyAsset = { id: 'ready', status: 'ready' }
    const live = { ...rows[0], modelAsset: readyAsset }
    const guides = [
      workspaceGuide({ assets: [], mappings: [], usage: { atLimit: false } }),
      workspaceGuide({ assets: [readyAsset], mappings: [], usage: { atLimit: false } }),
      workspaceGuide({ assets: [readyAsset], mappings: [rows[1]], usage: { atLimit: false } }),
      workspaceGuide({ assets: [readyAsset], mappings: [rows[2]], usage: { atLimit: false } }),
      workspaceGuide({ assets: [readyAsset], mappings: [live], usage: { atLimit: true, pricingUrl: '/plans' } }),
      workspaceGuide({ assets: [readyAsset], mappings: [live], usage: { atLimit: false } }),
    ]
    const rendered = [
      ...guides.map((guide) => renderToStaticMarkup(React.createElement(WorkspaceGuide, { guide, onAction: vi.fn() }))),
      renderToStaticMarkup(React.createElement(ProductOperationsList, {
        mappings: rows,
        pricingUrl: '/plans',
        onPreview: vi.fn(),
        onChangeModel: vi.fn(),
        onRemove: vi.fn(),
      })),
      renderToStaticMarkup(React.createElement(ProductOperationsList, {
        mappings: [],
        totalCount: 0,
        pricingUrl: '/plans',
        onPreview: vi.fn(),
        onChangeModel: vi.fn(),
        onRemove: vi.fn(),
      })),
      renderToStaticMarkup(React.createElement(ProductOperationsList, {
        mappings: [],
        totalCount: 3,
        pricingUrl: '/plans',
        onPreview: vi.fn(),
        onChangeModel: vi.fn(),
        onRemove: vi.fn(),
      })),
    ].join(' ')

    expect(rendered).toContain('No products match these filters')
    expect(guides.map((guide) => [guide.kind, guide.action?.id ?? null])).toEqual([
      ['setup', 'add-try-on'],
      ['setup', 'add-try-on'],
      ['recovery', 'choose-model'],
      ['recovery', 'theme'],
      ['recovery', 'plans'],
      ['complete', null],
    ])
    expect(rendered).not.toMatch(/metafields?|GLB parsing|storage keys?|GraphQL|render pipelines?/i)
  })

  it('labels search, overflow controls, and product images', () => {
    const filters = renderToStaticMarkup(React.createElement(WorkspaceFilters, {
      counts: { all: 3, live: 1, needsAttention: 2 },
      status: 'all',
      query: '',
      onStatusChange: vi.fn(),
      onQueryChange: vi.fn(),
    }))
    const list = renderToStaticMarkup(React.createElement(ProductOperationsList, {
      mappings: rows,
      pricingUrl: '/plans',
      onPreview: vi.fn(),
      onChangeModel: vi.fn(),
      onRemove: vi.fn(),
    }))

    // `label` + labelAccessibilityVisibility, not aria-label: on a Polaris
    // custom element aria-label lands on the wrapper and does not reliably
    // reach the inner input, so the field could have had no accessible name.
    expect(filters).toContain('label="Search products and models"')
    expect(filters).toContain('labelAccessibilityVisibility="exclusive"')
    expect(list).toContain('alt="Willow glasses"')
    expect(list).toContain('accessibilityLabel="Actions for Willow"')
    expect(list).toContain('accessibilityLabel="Actions for Gripz"')
    expect(list).toContain('accessibilityLabel="Actions for Lumen"')
  })

  it('keeps table rows aligned with their headers, motion reduced, and no hand-built filter styling', () => {
    const reducedMotion = extractCssBlock(workspaceCss, '@media (prefers-reduced-motion: reduce)')
    const reducedWorkspace = extractCssBlock(reducedMotion, '.workspace-shell *,\n  .workspace-shell *::before,\n  .workspace-shell *::after')

    expect(workspaceCss).not.toMatch(/\.workspace-row\s*\{[\s\S]*?display:\s*grid/)
    // The filter cards were the last custom control; Polaris now draws the
    // filter bar and every focus ring.
    expect(workspaceCss).not.toMatch(/workspace-(filter|summary)|:focus-visible/)
    expect(reducedWorkspace).toMatch(/scroll-behavior:\s*auto\s*!important/)
    expect(reducedWorkspace).toMatch(/transition-duration:\s*0\.01ms\s*!important/)
    expect(reducedWorkspace).toMatch(/animation-duration:\s*0\.01ms\s*!important/)
    expect(reducedWorkspace).toMatch(/animation-iteration-count:\s*1\s*!important/)
  })

  it('distinguishes first-run setup from a filter with no matches', () => {
    const firstRun = renderToStaticMarkup(React.createElement(ProductOperationsList, {
      mappings: [],
      totalCount: 0,
      pricingUrl: '/plans',
      onPreview: vi.fn(),
      onChangeModel: vi.fn(),
      onRemove: vi.fn(),
    }))
    const filtered = renderToStaticMarkup(React.createElement(ProductOperationsList, {
      mappings: [],
      totalCount: 3,
      pricingUrl: '/plans',
      onPreview: vi.fn(),
      onChangeModel: vi.fn(),
      onRemove: vi.fn(),
    }))

    expect(firstRun).toContain('Add try-on to your first product')
    expect(firstRun).not.toContain('No products match')
    expect(filtered).toContain('No products match these filters')
  })
  it('filters with a labelled Polaris search field and status select, not custom buttons', () => {
    const html = renderToStaticMarkup(React.createElement(WorkspaceFilters, {
      counts: { all: 3, live: 1, needsAttention: 2 },
      status: 'needs-attention',
      query: 'black',
      onStatusChange: vi.fn(),
      onQueryChange: vi.fn(),
    }))

    expect(html).not.toContain('<button')
    expect(html).toContain('<s-search-field')
    expect(html).toContain('label="Search products and models"')
    expect(html).toContain('value="black"')
    expect(html).toMatch(/<s-select label="Status" labelAccessibilityVisibility="exclusive" value="needs-attention">/)
    expect([...html.matchAll(/<s-option ([^>]*)>([^<]*)<\/s-option>/g)].map(([, attrs, label]) => [label, attrs.includes('selected')]))
      .toEqual([
        ['All products (3)', false],
        ['Live (1)', false],
        ['Needs attention (2)', true],
      ])
    // No slot outside the table: a stray slot attribute would hide the bar.
    expect(html).not.toContain('slot=')
    expect(renderToStaticMarkup(React.createElement(WorkspaceFilters, {
      counts: { all: 0, live: 0, needsAttention: 0 },
      status: 'all',
      query: '',
      onStatusChange: vi.fn(),
      onQueryChange: vi.fn(),
      slot: 'filters',
    }))).toMatch(/^<s-grid slot="filters"/)
  })

  it('reports the exact selected status and search value', () => {
    const onStatusChange = vi.fn()
    const onQueryChange = vi.fn()
    const filters = WorkspaceFilters({
      counts: { all: 3, live: 1, needsAttention: 2 },
      status: 'all',
      query: '',
      onStatusChange,
      onQueryChange,
    })

    findElements(filters, 's-select')[0].props.onInput({ currentTarget: { value: 'needs-attention' } })
    findElements(filters, 's-search-field')[0].props.onInput({ currentTarget: { value: 'Black frame' } })

    expect(onStatusChange).toHaveBeenCalledWith('needs-attention')
    expect(onQueryChange).toHaveBeenCalledWith('Black frame')
  })

  it('puts the filter bar in the table, and keeps it when nothing matches', () => {
    const renderFilters = vi.fn((slot) => React.createElement('s-grid', slot ? { slot } : {}, 'filters'))
    const table = renderToStaticMarkup(React.createElement(ProductOperationsList, {
      mappings: rows,
      pricingUrl: '/plans',
      onPreview: vi.fn(),
      onChangeModel: vi.fn(),
      onRemove: vi.fn(),
      renderFilters,
    }))
    expect(table).toMatch(/^<s-table variant="auto"><s-grid slot="filters">filters<\/s-grid>/)

    const noMatches = renderToStaticMarkup(React.createElement(ProductOperationsList, {
      mappings: [],
      totalCount: 3,
      pricingUrl: '/plans',
      onPreview: vi.fn(),
      onChangeModel: vi.fn(),
      onRemove: vi.fn(),
      renderFilters,
    }))
    expect(noMatches).toContain('<s-grid>filters</s-grid>')
    expect(noMatches).toContain('No products match these filters')
  })

  it('renders completed guidance as a slim status row with no action', () => {
    const html = renderToStaticMarkup(React.createElement(WorkspaceGuide, {
      guide: { kind: 'complete', title: 'Everything is live', detail: '3 products are ready', action: null },
      onAction: vi.fn(),
    }))

    expect(html).toContain('Everything is live')
    expect(html).toContain('3 products are ready')
    expect(html).toContain('tone="success"')
    expect(html).not.toContain('<s-button')
    expect(html).not.toContain('workspace-guide-panel')
  })

  it('dispatches guide button actions and preserves external destinations', () => {
    const onSetupAction = vi.fn()
    const setupAction = { id: 'add-try-on', label: 'Add try-on' }
    const setup = WorkspaceGuide({
      guide: { kind: 'setup', title: 'Start', detail: 'Choose a product', action: setupAction },
      onAction: onSetupAction,
    })
    buttonWithLabel(setup, 'Add try-on').props.onClick()
    expect(onSetupAction).toHaveBeenCalledWith(setupAction)

    // A guide action carrying an href is a Shopify admin destination (theme
    // editor, Managed Pricing). It used to render as <s-button href
    // target="_top">, which App Bridge intercepts, and onAction() handles only
    // the dialog-opening ids -- so "Add to theme" and "View plans" rendered and
    // did nothing at all. They now go through TopLevelAdminAction, which opens
    // the destination imperatively, so there is deliberately no href/target on
    // the button and onAction is not called for these.
    const onRecoveryAction = vi.fn()
    const recoveryAction = { id: 'plans', label: 'View plans', href: '/plans' }
    const recovery = WorkspaceGuide({
      guide: { kind: 'recovery', title: 'Plan limit', detail: 'Upgrade to add more', action: recoveryAction },
      onAction: onRecoveryAction,
    })
    const recoveryButton = buttonWithLabel(recovery, 'View plans')
    expect(recoveryButton.props.href).toBeUndefined()
    expect(recoveryButton.props.target).toBeUndefined()
    expect(recoveryButton.props.icon).toBe('external')

    const open = vi.fn()
    vi.stubGlobal('window', { open })
    recoveryButton.props.onClick()
    expect(open).toHaveBeenCalledWith('/plans', '_top')
    vi.unstubAllGlobals()
    expect(onRecoveryAction).not.toHaveBeenCalled()
  })

  it('dispatches primary preview and model actions with the exact mapping', () => {
    const onPreview = vi.fn()
    const onChangeModel = vi.fn()
    const list = ProductOperationsList({
      mappings: [rows[0], rows[1]],
      pricingUrl: '/plans',
      onPreview,
      onChangeModel,
      onRemove: vi.fn(),
    })

    buttonWithLabel(list, 'Preview').props.onClick()
    buttonWithLabel(list, 'Choose model').props.onClick()

    expect(onPreview).toHaveBeenCalledWith(rows[0])
    expect(onChangeModel).toHaveBeenCalledWith(rows[1])
  })

  it('keeps row actions secondary so the page keeps one primary action', () => {
    const html = renderToStaticMarkup(React.createElement(ProductOperationsList, {
      mappings: [...rows, { id: 'fit', status: 'review-fit', product: { title: 'Aria' }, modelAsset: { displayName: 'Smoke' } }],
      pricingUrl: '/plans',
      onPreview: vi.fn(),
      onChangeModel: vi.fn(),
      onReviewFit: vi.fn(),
      onRemove: vi.fn(),
    }))

    expect(html).not.toContain('variant="primary"')
  })

  it('labels a fit review as a warning and resolves it with the fit review', () => {
    const fitRow = { id: 'fit', status: 'review-fit', product: { title: 'Aria' }, modelAsset: { displayName: 'Smoke' } }
    const onReviewFit = vi.fn()
    const onChangeModel = vi.fn()
    const list = ProductOperationsList({
      mappings: [fitRow],
      pricingUrl: '/plans',
      onPreview: vi.fn(),
      onChangeModel,
      onReviewFit,
      onRemove: vi.fn(),
    })

    expect(primaryActionFor(fitRow, '/plans')).toEqual({ id: 'review-fit', label: 'Review fit' })
    expect(renderToStaticMarkup(list)).toContain('<s-badge tone="warning">Needs fit review</s-badge>')
    expect(renderToStaticMarkup(list)).not.toContain('Model issue')
    buttonWithLabel(list, 'Review fit').props.onClick()
    expect(onReviewFit).toHaveBeenCalledWith(fitRow)
    expect(onChangeModel).not.toHaveBeenCalled()
  })

  it('does not repeat the guide action in the matching product row', () => {
    const list = ProductOperationsList({
      mappings: [rows[2]],
      pricingUrl: '/plans',
      guidedMappingId: 'theme',
      onPreview: vi.fn(),
      onChangeModel: vi.fn(),
      onRemove: vi.fn(),
    })

    expect(buttonWithLabel(list, 'Turn on try-on')).toBeUndefined()
    // The row still says what is wrong, as a state rather than an action.
    expect(renderToStaticMarkup(list)).toContain('>Not live yet<')
  })

  it('links plan-limit recovery only to page pricing and never changes the model', () => {
    const mapping = {
      id: 'limited',
      status: 'plan-limit',
      product: { title: 'Cedar', imageUrl: null },
      modelAsset: { displayName: 'Smoke' },
    }
    const onChangeModel = vi.fn()
    const withPricing = ProductOperationsList({
      mappings: [mapping],
      pricingUrl: '/plans',
      onPreview: vi.fn(),
      onChangeModel,
      onRemove: vi.fn(),
    })
    // Same fix as the guide: this row action was an <s-button href
    // target="_top">, which App Bridge intercepts, so "View plans" (and
    // "Add to theme") rendered but never navigated. TopLevelAdminAction opens
    // the admin destination from a click handler instead, so the href/target
    // are deliberately absent and onClick is now the thing that works.
    const plansLink = buttonWithLabel(withPricing, 'View plans')
    expect(plansLink.props.href).toBeUndefined()
    expect(plansLink.props.target).toBeUndefined()
    expect(plansLink.props.icon).toBe('external')

    const open = vi.fn()
    vi.stubGlobal('window', { open })
    plansLink.props.onClick()
    expect(open).toHaveBeenCalledWith('/plans', '_top')
    vi.unstubAllGlobals()

    const withoutPricing = ProductOperationsList({
      mappings: [mapping],
      pricingUrl: null,
      onPreview: vi.fn(),
      onChangeModel,
      onRemove: vi.fn(),
    })
    const unavailableAction = buttonWithLabel(withoutPricing, 'View plans')
    unavailableAction?.props.onClick?.()

    expect(buttonWithLabel(withoutPricing, 'View plans')).toBeUndefined()
    expect(renderToStaticMarkup(withoutPricing)).toContain('>Plan limit<')
    expect(onChangeModel).not.toHaveBeenCalled()
  })

  it('keeps status textual, labels missing product imagery, and limits every overflow menu', () => {
    const html = renderToStaticMarkup(React.createElement(ProductOperationsList, {
      mappings: rows,
      pricingUrl: '/plans',
      onPreview: vi.fn(),
      onChangeModel: vi.fn(),
      onRemove: vi.fn(),
    }))

    expect(html).toContain('alt="Willow glasses"')
    expect(html).toContain('aria-label="No image available for Gripz"')
    expect(html).toContain('>Live<')
    expect(html).toContain('>Model issue<')
    expect(html).toContain('<s-badge tone="warning">Not live yet</s-badge>')
    expect(html.match(/<s-menu/g)).toHaveLength(3)
    const menuLabels = [...html.matchAll(/<s-menu[^>]*>(.*?)<\/s-menu>/g)]
      .map(([, menu]) => [...menu.matchAll(/<s-button[^>]*>(.*?)<\/s-button>/g)]
        .map(([, label]) => label))
    // The menu leaves out whatever the row's own button already does.
    expect(menuLabels).toEqual([
      ['Change model', 'Remove try-on'],
      ['Preview', 'Remove try-on'],
      ['Preview', 'Change model', 'Remove try-on'],
    ])
    expect(html.match(/>Preview<\/s-button>/g)).toHaveLength(3)
    expect(html.match(/>Choose model<\/s-button>/g)).toHaveLength(1)
    expect(html.match(/>Change model<\/s-button>/g)).toHaveLength(2)
    expect(html.match(/>Remove try-on<\/s-button>/g)).toHaveLength(3)
    expect(html).not.toContain('View plans</s-button>')
  })
})

describe('unpaid (Preview) shops are not called Live', () => {
  const liveRow = {
    id: 'm1',
    status: 'live',
    product: { id: 'gid://shopify/Product/1', title: 'Round Black' },
    modelAsset: { id: 'a1', displayName: 'Round Black' },
  }
  const renderList = (extra) => renderToStaticMarkup(React.createElement(ProductOperationsList, {
    mappings: [liveRow], pricingUrl: '/plans', onPreview: vi.fn(), onChangeModel: vi.fn(), onRemove: vi.fn(), ...extra,
  }))

  it('shows Preview only instead of Live for an unpaid shop', () => {
    const html = renderList({ paid: false })
    expect(html).toContain('Preview only')
    expect(html).not.toMatch(/>Live</)
    expect(statusDetails('live', { paid: false })).toEqual({ label: 'Preview only', tone: 'info' })
  })

  it('keeps Live for a paid shop and leaves other statuses alone when unpaid', () => {
    expect(renderList({})).toMatch(/>Live</)
    expect(statusDetails('live')).toEqual({ label: 'Live', tone: 'success' })
    expect(statusDetails('review-fit', { paid: false }).label).toBe('Needs fit review')
  })

  it('names the status filter Preview only for an unpaid shop', () => {
    const live = FILTERS.find((f) => f.id === 'live')
    expect(filterLabel(live, false)).toBe('Preview only')
    expect(filterLabel(live, true)).toBe('Live')
    const html = renderToStaticMarkup(React.createElement(WorkspaceFilters, {
      counts: { all: 1, live: 1, needsAttention: 0 }, status: 'all', query: '',
      onStatusChange: vi.fn(), onQueryChange: vi.fn(), paid: false,
    }))
    expect(html).toContain('Preview only (1)')
    expect(html).not.toContain('Live (1)')
  })
})

describe('shopper link and visits (merchant view)', () => {
  const LINK = 'https://ar-sunglasses-tryon.vercel.app/try/demo/round-black'
  const render = (mappings, extra = {}) => renderToStaticMarkup(React.createElement(ProductOperationsList, {
    mappings,
    pricingUrl: '/plans',
    ...extra,
    onPreview: vi.fn(),
    onChangeModel: vi.fn(),
    onRemove: vi.fn(),
  }))

  it('shows "Shopper link" and a plain Copy button when the row has a link', () => {
    const html = render([{ ...rows[0], shopperLink: LINK }])
    expect(html).toContain('Shopper link')
    expect(html).toContain(LINK)
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Copy<\/button>/)
  })

  it('notes "Works once a plan is chosen" only for an unpaid (Preview) shop', () => {
    const row = [{ ...rows[0], shopperLink: LINK }]
    expect(render(row, { paid: false })).toContain('Works once a plan is chosen')
    expect(render(row, { paid: true })).not.toContain('Works once a plan is chosen')
    expect(render(row)).not.toContain('Works once a plan is chosen')
  })

  it('shows neither the label nor Copy when the product has no link', () => {
    const html = render([{ ...rows[0], shopperLink: null }, rows[1]])
    expect(html).not.toContain('Shopper link')
    expect(html).not.toContain('>Copy<')
  })

  it('wires Copy through a plain button, never onClick on an s-* element', () => {
    const src = readFileSync(new URL('../app/components/ShopperLinkCopy.jsx', import.meta.url), 'utf8')
    expect(src).toContain('navigator.clipboard.writeText')
    expect(src).not.toMatch(/<s-[a-z-]+[^>]*onClick/)
  })

  it('writes the link to the clipboard and shows "Copied"', async () => {
    const { copyShopperLink } = await import('../app/components/ShopperLinkCopy.jsx')
    const writeText = vi.fn().mockResolvedValue()
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await expect(copyShopperLink(LINK)).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith(LINK)
    writeText.mockRejectedValue(new Error('denied'))
    await expect(copyShopperLink(LINK)).resolves.toBe(false)
    vi.unstubAllGlobals()
  })

  it('words the visits line with top sources and friendly names', () => {
    expect(visitsLineText({ total: 111, bySource: { store: 70, chatgpt: 41 } }))
      .toBe('Try-on page visits, last 30 days: 111 (your product pages 70, ChatGPT 41)')
    expect(visitsLineText({ total: 5, bySource: { direct: 5 } }))
      .toBe('Try-on page visits, last 30 days: 5 (direct 5)')
  })

  it('hides the visits line when there are no visits', () => {
    expect(visitsLineText({ total: 0, bySource: {} })).toBeNull()
    expect(visitsLineText(undefined)).toBeNull()
    expect(renderToStaticMarkup(React.createElement(ShopperVisitsLine, { visits: { total: 0, bySource: {} } }))).toBe('')
    expect(renderToStaticMarkup(React.createElement(ShopperVisitsLine, { visits: { total: 3, bySource: { chatgpt: 3 } } })))
      .toContain('Try-on page visits, last 30 days: 3 (ChatGPT 3)')
    expect(visitsLineText({ total: 3, bySource: { agent: 3 } })).toContain('AI agents 3')
  })
})

describe('AgentListingSwitch', () => {
  const markup = (listed) => renderToStaticMarkup(React.createElement(AgentListingSwitch, { listed }))
  const source = readFileSync(new URL('../app/components/AgentListingSwitch.jsx', import.meta.url), 'utf8')

  it('renders checked when listed', () => {
    const html = markup(true)
    expect(html).toContain('List my try-on frames in AI shopping search')
    expect(html).toContain('Lets AI shopping assistants find your try-on frames and send shoppers to them.')
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*checked/)
  })

  it('renders unchecked when not listed', () => {
    expect(markup(false)).not.toMatch(/<input[^>]*type="checkbox"[^>]*checked/)
  })

  it('renders disabled with a message when the setting could not be loaded', () => {
    const html = markup(null)
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*disabled/)
    expect(html).not.toMatch(/<input[^>]*type="checkbox"[^>]*checked/)
    expect(html).toContain("We couldn&#x27;t load this setting. Refresh to try again.")
  })

  it('says frames come back within a day when switched off', () => {
    expect(markup(false)).toContain('Your frames come back to AI shopping search within a day.')
    expect(markup(true)).not.toContain('come back')
  })

  it('posts the set-agent-listing intent with a listed value', () => {
    const html = markup(true)
    expect(html).toContain('method="post"')
    expect(html).toMatch(/<input[^>]*name="intent"[^>]*value="set-agent-listing"/)
    expect(html).toMatch(/<input[^>]*name="listed"[^>]*value="false"/)
    expect(markup(false)).toMatch(/<input[^>]*name="listed"[^>]*value="true"/)
  })

  it('explains itself on request, without naming an assistant', () => {
    for (const listed of [true, false, null]) {
      const text = markup(listed).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
      expect(text).toContain('How it works')
      expect(text).toContain('Never customer or order data.')
      expect(text).toContain('few assistants use it yet')
      expect(text).not.toMatch(/ChatGPT|Gemini|Claude|Copilot|Perplexity|Siri|Alexa/i)
    }
  })

  it('puts no handler on an s-* element', () => {
    expect(source).not.toMatch(/<s-[a-z-]+[^>]*\bon(Click|Change)=/)
  })
})
