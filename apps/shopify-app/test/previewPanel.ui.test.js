import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import PreviewPanel, { openPreviewPopup, previewPopupFeatures } from '../app/components/PreviewPanel.jsx'

global.React = React

describe('preview pop-up window', () => {
  it('matches the storefront dialog: 2:3 portrait at 92% of the screen height, centred', () => {
    expect(previewPopupFeatures({ availWidth: 1920, availHeight: 1000, availLeft: 0, availTop: 0 }))
      .toBe('popup=yes,width=613,height=920,left=654,top=40')
  })

  it('caps the height at 1100px on very tall screens', () => {
    expect(previewPopupFeatures({ availWidth: 3840, availHeight: 2100 })).toContain('width=733,height=1100')
  })

  it('opens a named pop-up with those features', () => {
    const popup = { focus: vi.fn() }
    const win = { open: vi.fn(() => popup), screen: { availWidth: 1920, availHeight: 1000 } }
    openPreviewPopup('https://x/tryon', win)
    expect(win.open).toHaveBeenCalledTimes(1)
    expect(win.open.mock.calls[0][0]).toBe('https://x/tryon')
    expect(win.open.mock.calls[0][1]).toBe('ar-tryon-preview')
    expect(win.open.mock.calls[0][2]).toMatch(/^popup=yes,width=\d+,height=\d+/)
    expect(popup.focus).toHaveBeenCalled()
  })

  it('falls back to a new tab when pop-ups are blocked', () => {
    const win = { open: vi.fn(() => null), screen: {} }
    openPreviewPopup('https://x/tryon', win)
    expect(win.open).toHaveBeenLastCalledWith('https://x/tryon', '_blank', 'noopener')
  })

  it('renders Open on this computer as a button, not a new-tab link', () => {
    const html = renderToStaticMarkup(React.createElement(PreviewPanel, {
      mapping: { qr: 'data:image/png;base64,x', previewUrl: 'https://x/tryon', modelAssetId: 'a1' },
    }))
    expect(html).toContain('Open on this computer')
    expect(html).not.toContain('target="_blank"')
  })
})
