/**
 * Resolves once the browser is showing the page: at once, or when the shopper
 * comes back to the tab or unlocks the phone. A hidden page may not use the
 * camera or get its graphics back, so there is no point trying until then.
 * @returns {Promise<void>}
 */
export function whenVisible() {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return Promise.resolve()
  return new Promise((resolve) => {
    const check = () => {
      if (document.visibilityState === 'hidden') return
      document.removeEventListener('visibilitychange', check)
      resolve()
    }
    document.addEventListener('visibilitychange', check)
  })
}
