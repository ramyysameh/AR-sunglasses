import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import EmbedOffBanner from '../app/components/EmbedOffBanner.jsx'
import { embedOffWarning, setupSteps, tryOnActiveFromExtensions, withEmbedActive, workspaceCounts, workspaceGuide } from '../app/workspaceState.js'

const theme = (blocks) => ({ handle: 'tryon-button', type: 'theme_app_extension', activations: blocks })
const block = (handle, status) => ({ handle, name: handle, target: 'body', status, activations: [] })

global.React = React

describe('tryOnActiveFromExtensions', () => {
  it('is true when the try-on embed is active on the published theme', () => {
    expect(tryOnActiveFromExtensions([theme([block('tryon_embed', 'active')])])).toBe(true)
  })

  it('ignores a product-page block when the embed is off, since the embed off hides its button', () => {
    expect(tryOnActiveFromExtensions([theme([block('tryon_embed', 'available'), block('tryon_button', 'active')])])).toBe(false)
    expect(tryOnActiveFromExtensions([theme([block('tryon_embed', 'active'), block('tryon_button', 'active')])])).toBe(true)
  })

  it('is false when Shopify reports the embed as only available', () => {
    expect(tryOnActiveFromExtensions([theme([block('tryon_embed', 'available'), block('tryon_button', 'available')])])).toBe(false)
  })

  it('ignores other apps-style handles and UI extensions', () => {
    expect(tryOnActiveFromExtensions([
      { handle: 'admin-link', type: 'ui_extension', activations: [{ target: 'admin.product-details.action.render' }] },
      theme([block('something_else', 'active')]),
    ])).toBe(false)
  })

  it('is null when App Bridge gives no usable answer', () => {
    expect(tryOnActiveFromExtensions(undefined)).toBeNull()
    expect(tryOnActiveFromExtensions([])).toBeNull()
    expect(tryOnActiveFromExtensions([{ type: 'ui_extension', activations: [] }])).toBeNull()
  })
})

describe('withEmbedActive', () => {
  const usage = { atLimit: false, pricingUrl: 'https://admin.shopify.com/pricing' }
  const assets = [{ id: 'a1', status: 'ready' }]
  const mappings = [
    { id: 'm1', status: 'add-to-theme', themeUrl: 'https://embed', product: { title: 'Aviator' } },
    { id: 'm2', status: 'review-fit', product: { title: 'Round' } },
  ]
  const loader = {
    assets,
    mappings,
    usage,
    counts: workspaceCounts(mappings),
    guide: workspaceGuide({ assets, mappings, usage }),
    setup: setupSteps({ assets, mappings, storeLive: false }),
    embedUrl: 'https://embed',
  }

  it('leaves the loader data untouched unless the embed is confirmed on', () => {
    expect(withEmbedActive(loader, null)).toBe(loader)
    expect(withEmbedActive(loader, false)).toBe(loader)
  })

  it('finishes setup and turns "Not live yet" rows live once the embed is on', () => {
    expect(loader.setup.steps[2].state).toBe('current')
    const next = withEmbedActive(loader, true)
    expect(next.setup.done).toBe(true)
    expect(next.mappings.find((m) => m.id === 'm1').status).toBe('live')
    // A row that needs a fit review still does.
    expect(next.mappings.find((m) => m.id === 'm2').status).toBe('review-fit')
    expect(next.counts).toEqual({ all: 2, live: 1, needsAttention: 1 })
    expect(next.guide.action.id).toBe('review-fit')
    expect(next.embedUrl).toBe('https://embed')
  })

  it('drops the "Turn on try-on" guide when nothing else needs doing', () => {
    const onlyTheme = { ...loader, mappings: [mappings[0]], guide: workspaceGuide({ assets, mappings: [mappings[0]], usage }) }
    expect(onlyTheme.guide.action.id).toBe('theme')
    expect(withEmbedActive(onlyTheme, true).guide.kind).toBe('complete')
  })
})

describe('embedOffWarning', () => {
  it('warns only after setup is done and App Bridge says the embed is off', () => {
    expect(embedOffWarning({ done: true }, false)).toBe(true)
    expect(embedOffWarning({ done: true }, null)).toBe(false)
    expect(embedOffWarning({ done: true }, true)).toBe(false)
    expect(embedOffWarning({ done: false }, false)).toBe(false)
    expect(embedOffWarning(null, false)).toBe(false)
  })
})

describe('EmbedOffBanner', () => {
  it('explains the problem and offers the one-click switch in a new tab', () => {
    const html = renderToStaticMarkup(React.createElement(EmbedOffBanner, {
      embedUrl: 'https://s.myshopify.com/admin/themes/current/editor?context=apps',
      onCheckAgain: () => {},
    }))
    expect(html).toContain('Try-on is switched off in your theme')
    expect(html).toContain('Turn on try-on')
    expect(html).toContain('opens your theme editor in a new tab')
    expect(html).toContain('Check again')
  })
})

describe('unpaid shops (try before plan)', () => {
  const usage = { atLimit: false, pricingUrl: 'https://admin.shopify.com/pricing' }
  const assets = [{ id: 'a1', status: 'ready' }]
  const mappings = [{ id: 'm1', status: 'add-to-theme', themeUrl: 'https://embed', product: { title: 'Aviator' } }]

  it('guide offers a plan once a mapping exists and the shop is unpaid', () => {
    expect(workspaceGuide({ assets, mappings, usage, paid: false })).toEqual({
      kind: 'setup',
      title: 'Choose a plan to go live',
      detail: 'Shoppers see try-on once you have a plan.',
      action: { id: 'plans', href: usage.pricingUrl, label: 'Choose a plan' },
    })
  })

  it('guide is unchanged for unpaid shops with no mapping and for paid shops', () => {
    expect(workspaceGuide({ assets, mappings: [], usage, paid: false }).action.id).toBe('add-try-on')
    expect(workspaceGuide({ assets, mappings, usage, paid: true }).action.id).toBe('theme')
    expect(workspaceGuide({ assets, mappings, usage }).action.id).toBe('theme')
  })

  it('switching the embed on does not complete setup for an unpaid shop', () => {
    const loader = {
      assets,
      mappings,
      usage,
      paid: false,
      counts: workspaceCounts(mappings),
      guide: workspaceGuide({ assets, mappings, usage, paid: false }),
      setup: setupSteps({ assets, mappings, storeLive: false, paid: false }),
    }
    const next = withEmbedActive(loader, true)
    expect(next.setup.done).toBe(false)
    expect(next.setup.steps.map((s) => s.id)).toEqual(['pick', 'create', 'try', 'plan'])
    expect(next.setup.steps[3].state).toBe('current')
    expect(next.guide.action.id).toBe('plans')
  })
})
