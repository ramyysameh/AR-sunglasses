const seen = new WeakSet()

/**
 * Resolves once the page can actually be seen.
 *
 * On a product page the try-on sits in an iframe inside a closed <dialog>, and
 * the browser loads it there with the page (Chrome does so even for a
 * loading="lazy" iframe). That early load is what makes the try-on quick, but
 * it also asked for the camera before the shopper had tapped anything. Nothing
 * in a closed dialog is rendered, so an observer reports the page as visible
 * only once the dialog opens. The storefront does not have to tell us.
 *
 * Page width is no substitute: it keeps its last value after the dialog closes.
 *
 * Once seen, it does not ask again: the observer answers with the next painted
 * frame, which a still page may not get for seconds, and "Try again" is tapped
 * by someone who is looking at it.
 *
 * @param {Element} [target]
 * @returns {Promise<void>}
 */
export function whenShown(target = document.documentElement) {
  if (typeof IntersectionObserver === 'undefined' || seen.has(target)) return Promise.resolve()
  return new Promise((resolve) => {
    const observer = new IntersectionObserver((entries) => {
      if (!entries[entries.length - 1].isIntersecting) return
      observer.disconnect()
      seen.add(target)
      resolve()
    })
    observer.observe(target)
  })
}
