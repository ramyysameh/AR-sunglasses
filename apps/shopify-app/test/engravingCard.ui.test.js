import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import EngravingCard, { rowAction } from '../app/components/EngravingCard.jsx'

global.React = React

const product = (n, setup, enabled = false) => ({
  productId: `gid://shopify/Product/${n}`,
  title: `Piece ${n}`,
  image: n === 1 ? 'https://cdn.example/1.jpg' : null,
  setup,
  enabled,
})

describe('EngravingCard', () => {
  it('renders nothing when the shop does not have custom engraving', () => {
    expect(renderToStaticMarkup(React.createElement(EngravingCard, { panel: null }))).toBe('')
  })

  it('shows Set up / Finish setup / On / Off per product state, each linking to its setup page', () => {
    const html = renderToStaticMarkup(
      React.createElement(EngravingCard, {
        panel: {
          hasMore: false,
          products: [product(1, 'none'), product(2, 'partial'), product(3, 'complete', true), product(4, 'complete', false)],
        },
      }),
    )
    expect(html).toContain('<s-link href="/app/engraving/1">Set up</s-link>')
    expect(html).toContain('<s-link href="/app/engraving/2">Finish setup</s-link>')
    expect(html).toContain('<s-link href="/app/engraving/3">Edit</s-link>')
    expect(html).toMatch(/<s-badge tone="success">On<\/s-badge>/)
    expect(html).toMatch(/<s-badge tone="neutral">Off<\/s-badge>/)
    expect(html).toContain('<s-link href="/app/designs">')
    expect(html).toContain('<s-thumbnail src="https://cdn.example/1.jpg"')
  })

  it('maps each state to one action label', () => {
    expect(rowAction(product(1, 'none'))).toEqual({ label: 'Set up', href: '/app/engraving/1' })
    expect(rowAction(product(1, 'partial')).label).toBe('Finish setup')
    expect(rowAction(product(1, 'complete', true)).label).toBe('Edit')
  })

  it('says so when the store has no products', () => {
    const html = renderToStaticMarkup(React.createElement(EngravingCard, { panel: { hasMore: false, products: [] } }))
    expect(html).toContain('Add products to your store')
  })
})
