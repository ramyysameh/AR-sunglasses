import { describe, it, expect, vi } from 'vitest'

// The Workspace route (app._index) imports engraveTemplates for
// loadEngravingPanel on every shop's page load: that must not drag in the
// image / tracing / PDF / shaping stack. Each of these throws if it is loaded.
vi.mock('sharp', () => {
  throw new Error('sharp loaded at import time')
})
vi.mock('potrace', () => {
  throw new Error('potrace loaded at import time')
})
vi.mock('pdf-lib', () => {
  throw new Error('pdf-lib loaded at import time')
})
vi.mock('harfbuzzjs', () => {
  throw new Error('harfbuzzjs loaded at import time')
})
vi.mock('../app/engraveLineArt.server.js', () => {
  throw new Error('engraveLineArt loaded at import time')
})
vi.mock('../app/engravePreview.server.js', () => {
  throw new Error('engravePreview loaded at import time')
})
vi.mock('../app/engraveFace.server.js', () => {
  throw new Error('engraveFace loaded at import time')
})

describe('engraveTemplates import cost', () => {
  it('loads without sharp, potrace, pdf-lib, harfbuzz or the line-art module', async () => {
    const mod = await import('../app/engraveTemplates.server.js')
    expect(typeof mod.loadEngravingPanel).toBe('function')
    expect(mod.isSetupComplete(null)).toBe(false)
    expect(await mod.getTemplate({}, '', 'x')).toBeNull()
  })

  it('the admin setup module (same server bundle as the Workspace) loads without them too', async () => {
    const mod = await import('../app/engraveSetup.server.js')
    expect(typeof mod.handleEngravingAction).toBe('function')
    // the heavy part is only reached when a preview is drawn
    await expect(mod.previewTemplate({ template: null })).rejects.toMatchObject({ code: 'NOT_COMPLETE' })
  })
})
