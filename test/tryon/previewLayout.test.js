import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { applyPreviewLayout } from '../../src/tryon/previewLayout.js'

function fakeBody() {
  const names = new Set()
  return { names, classList: { add: (n) => names.add(n) } }
}

describe('applyPreviewLayout', () => {
  it('marks the page when opened from the admin preview link', () => {
    const body = fakeBody()
    expect(applyPreviewLayout(new URLSearchParams('shop=a.myshopify.com&src=preview&pt=x'), body)).toBe(true)
    expect(body.names.has('is-preview')).toBe(true)
  })

  it('leaves storefront and other embeds alone', () => {
    for (const query of ['shop=a.myshopify.com&productId=1', 'src=storefront', '']) {
      const body = fakeBody()
      expect(applyPreviewLayout(new URLSearchParams(query), body)).toBe(false)
      expect(body.names.size).toBe(0)
    }
  })
})

describe('preview panel styles', () => {
  const css = readFileSync(new URL('../../style.css', import.meta.url), 'utf8')

  it('frames the preview as a 2:3 portrait panel only on wide screens', () => {
    const media = css.slice(css.indexOf('@media (min-width: 700px) and (min-aspect-ratio: 3/4)'))
    expect(media).toContain('body.is-preview #ar-container')
    expect(media).toContain('aspect-ratio: 2 / 3')
    expect(media).toContain('min(92dvh, 1100px)')
  })
})
