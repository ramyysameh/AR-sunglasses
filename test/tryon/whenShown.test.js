import { afterEach, describe, expect, it, vi } from 'vitest'
import { whenShown } from '../../src/support/whenShown.js'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function fakeObserver() {
  const observer = { observe: vi.fn(), disconnect: vi.fn(), report: null }
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback) { observer.report = (...states) => callback(states.map((isIntersecting) => ({ isIntersecting }))) }
    observe(target) { observer.observe(target) }
    disconnect() { observer.disconnect() }
  })
  return observer
}

afterEach(() => { vi.unstubAllGlobals() })

describe('whenShown', () => {
  it('waits while the page is hidden, e.g. in a closed dialog, and resolves once shown', async () => {
    const observer = fakeObserver()
    const target = {}
    const shown = vi.fn()
    whenShown(target).then(shown)
    expect(observer.observe).toHaveBeenCalledWith(target)
    observer.report(false)
    await flush()
    expect(shown).not.toHaveBeenCalled()

    observer.report(false, true)
    await flush()
    expect(shown).toHaveBeenCalledTimes(1)
    expect(observer.disconnect).toHaveBeenCalledTimes(1)
  })

  it('does not hold a browser that cannot tell', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    await expect(whenShown({})).resolves.toBeUndefined()
  })
})
