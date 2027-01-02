// Adds the Try-on button to a collection page's product cards. Loaded by
// snippets/tryon_collection.liquid, after the shared script (tryon_shared),
// which opens and closes the dialog, stops the camera and counts.
(() => {
  const config = document.getElementById('ar-tryon-collection')
  const template = config && config.querySelector('template')
  const dialog = config && config.querySelector('dialog')
  if (!template || !dialog || window.__arTryonCollection) return
  window.__arTryonCollection = true

  const LINKS = 'a[href*="/products/"]:not(.ar-tryon__open)'
  // px. Smaller pictures are swatches and icons; eyewear pictures are often low.
  const MIN_WIDTH = 80
  const MIN_HEIGHT = 40
  // Below either, the small button: two columns on a phone, or low eyewear pictures.
  const SMALL_WIDTH = 200
  const SMALL_HEIGHT = 110
  let products = {}

  // Every theme builds its cards differently, but all link to the product.
  const handleOf = (link) => {
    const match = /\/products\/([^/]+)/.exec(link.pathname)
    try { return match && decodeURIComponent(match[1]) } catch (e) { return null }
  }
  // The card: the largest element around the link with links to this product only.
  const cardOf = (link, handle, area) => {
    let card = link
    while (card.tagName !== 'LI' && card.parentElement && card.parentElement !== area &&
      [...card.parentElement.querySelectorAll(LINKS)].every((other) => handleOf(other) === handle)) {
      card = card.parentElement
    }
    return card
  }
  // The visible part of the card's first real picture, measured from the card.
  const pictureIn = (card) => {
    const box = card.getBoundingClientRect()
    for (const img of card.querySelectorAll('img')) {
      const rect = img.getBoundingClientRect()
      const left = Math.max(rect.left, box.left)
      const top = Math.max(rect.top, box.top)
      const width = Math.min(rect.right, box.right) - left
      const height = Math.min(rect.bottom, box.bottom) - top
      if (width >= MIN_WIDTH && height >= MIN_HEIGHT) {
        // Some themes lift the picture with a z-index. Going as high as that, and
        // no higher, keeps the button above it and below the sticky header.
        let layer = 2
        for (let el = img; el !== card; el = el.parentElement) layer = Math.max(layer, Number(getComputedStyle(el).zIndex) || 0)
        return { left: left - box.left - card.clientLeft, top: top - box.top - card.clientTop, width, height, layer }
      }
    }
    return null
  }
  const place = (root) => {
    const picture = pictureIn(root.parentElement)
    root.style.display = picture ? '' : 'none'
    if (!picture) return
    for (const side of ['left', 'top', 'width', 'height']) root.style[side] = picture[side] + 'px'
    root.style.zIndex = picture.layer
    root.classList.toggle('ar-tryon--small', picture.width < SMALL_WIDTH || picture.height < SMALL_HEIGHT)
  }
  const resized = typeof ResizeObserver === 'function'
    ? new ResizeObserver((entries) => entries.forEach(({ target }) => {
      const root = target.querySelector(':scope > .ar-tryon--card')
      if (root) place(root)
    }))
    : null

  // What a screen reader and the store's analytics call the product.
  const titleOf = (card, link, handle) => [
    ...[...card.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((el) => el.textContent),
    ...[...card.querySelectorAll('img')].map((el) => el.alt),
    link.textContent,
  ].map((text) => text.replace(/\s+/g, ' ').trim()).find(Boolean) || handle

  const addButton = (card, handle, title) => {
    const root = template.content.firstElementChild.cloneNode(true)
    const link = root.querySelector('a')
    root.dataset.arTryonHandle = handle
    root.dataset.arTryonProduct = products[handle]
    root.dataset.arTryonProductTitle = title
    link.href = config.dataset.pageUrl + encodeURIComponent(handle) + '?utm_source=store'
    link.setAttribute('aria-label', link.textContent.trim() + ': ' + title)
    if (getComputedStyle(card).position === 'static') card.style.position = 'relative'
    card.append(root)
    place(root)
    if (resized) resized.observe(card)
  }

  const update = () => {
    // A theme can reuse a card for another product when filters change.
    document.querySelectorAll('.ar-tryon--card').forEach((root) => {
      const own = [...root.parentElement.querySelectorAll(LINKS), root.parentElement]
      if (!own.some((el) => el.pathname && handleOf(el) === root.dataset.arTryonHandle)) root.remove()
      else place(root)
    })
    // Menus and footers link to products too; only the page's own content counts.
    const area = document.querySelector('main, [role="main"]') || document.body
    area.querySelectorAll(LINKS).forEach((link) => {
      const handle = handleOf(link)
      if (!handle || !Object.hasOwn(products, handle)) return
      const card = cardOf(link, handle, area)
      if (card.querySelector('.ar-tryon--card') || !card.querySelector('img')) return
      addButton(card, handle, titleOf(card, link, handle))
    })
  }

  // The shared script has just opened the dialog for this same click or key;
  // give it the card's product. A fresh frame each time, so switching products
  // adds nothing to the browser's Back history.
  const load = (event) => {
    const link = event.target instanceof Element && event.target.closest('.ar-tryon--card a')
    if (!link || !dialog.open) return
    const frame = dialog.querySelector('iframe')
    const fresh = frame.cloneNode(false)
    fresh.src = config.dataset.engineUrl +
      encodeURIComponent('gid://shopify/Product/' + link.closest('.ar-tryon--card').dataset.arTryonProduct)
    frame.replaceWith(fresh)
  }
  window.addEventListener('click', load, true)
  window.addEventListener('keydown', load, true)

  const answer = fetch(config.dataset.productsUrl, { credentials: 'omit' })
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null)
  // What the merchant switched on; read by the shared script when it counts.
  window.__arTryonFlags = answer.then((body) => body || {})
  answer.then((body) => {
    if (!body || !body.available) return
    products = body.products
    let timer
    const later = () => { clearTimeout(timer); timer = setTimeout(update, 120) }
    update()
    // "Load more", filters, and pictures that get their size once loaded.
    new MutationObserver(later).observe(document.body, { childList: true, subtree: true })
    document.addEventListener('load', later, true)
  }).catch(() => {})
})()
