/*
 * Custom engraving: the storefront half of "Add to cart".
 *
 * Loaded on the product page by the theme snippet (tryon_core.liquid), which
 * calls window.ArEngrave.listen(appOrigin, { shop }). The designer page runs
 * in an iframe on the app origin and can't reach the shop's /cart/add.js, so
 * it posts { type: 'ar-engrave:add', designId, code, token, variantId } here.
 *
 * Order (Ruling R12): tell the app first (POST /api/engrave step=cart, which
 * checks the token and that the variant is the one the preview locked), then
 * add the line to the Shopify cart, then open the cart. Any failure answers
 * the iframe with { type: 'ar-engrave:added', ok: false, error } and stays on
 * the page.
 *
 * Only messages from the app origin count, and, when the designer iframes can
 * be found on the page, only from one of them. The files link on the cart line
 * is built here from the app origin, never taken from the message.
 *
 * UMD: window.ArEngrave in the browser, module.exports in tests.
 */
;(function (root, factory) {
  var api = factory()
  if (typeof module === 'object' && module && module.exports) module.exports = api
  if (root) root.ArEngrave = api
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict'

  var VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/(\d+)$/
  var TOKEN = /^[A-Za-z0-9_-]{1,128}$/

  function numericVariantId(gid) {
    var match = VARIANT_GID.exec(String(gid))
    return match ? Number(match[1]) : null
  }

  /**
   * The /cart/add.js body for one engraved piece. Properties starting with "_"
   * are hidden from the shopper (cart, checkout) but still on the order in the
   * admin: the files link is for the workshop.
   */
  function buildCartAdd(args) {
    return {
      items: [
        {
          id: numericVariantId(args.variantId),
          quantity: 1,
          properties: {
            Design: args.code,
            '_Design files': args.appOrigin + '/d/' + args.token,
            _design_id: args.designId,
          },
        },
      ],
    }
  }

  function validDesign(d) {
    return Boolean(
      d &&
        typeof d.designId === 'string' && d.designId.length > 0 && d.designId.length <= 64 &&
        typeof d.code === 'string' && d.code.length > 0 && d.code.length <= 32 &&
        typeof d.token === 'string' && TOKEN.test(d.token) &&
        typeof d.variantId === 'string' && VARIANT_GID.test(d.variantId),
    )
  }

  /** contentWindows of the designer iframes on this page. */
  function designerFrames(appOrigin) {
    if (typeof document === 'undefined') return []
    var frames = document.querySelectorAll('iframe[src^="' + appOrigin + '/engrave/"]')
    var out = []
    for (var i = 0; i < frames.length; i++) if (frames[i].contentWindow) out.push(frames[i].contentWindow)
    return out
  }

  function readJson(res) {
    return Promise.resolve()
      .then(function () { return res.json() })
      .catch(function () { return {} })
  }

  /**
   * Listen for the designer's add message. Returns a function that stops.
   * options: shop (myshopify domain; default window.Shopify.shop),
   *          fetchImpl, go(url), root (theme routes root, default
   *          window.Shopify.routes.root or '/'), sources() -> allowed windows.
   */
  function listen(appOrigin, options) {
    options = options || {}
    var w = typeof window !== 'undefined' ? window : {}
    var shopify = w.Shopify || {}
    var shop = options.shop || shopify.shop || ''
    var fetchImpl = options.fetchImpl || function (url, init) { return w.fetch(url, init) }
    var go = options.go || function (url) { w.location.assign(url) }
    var root = options.root || (shopify.routes && shopify.routes.root) || '/'
    if (root.charAt(root.length - 1) !== '/') root += '/'
    var sources = options.sources || function () { return designerFrames(appOrigin) }
    var busy = false

    function answer(source, ok, error) {
      if (!source || typeof source.postMessage !== 'function') return
      var message = { type: 'ar-engrave:added', ok: ok }
      if (!ok) message.error = error
      try {
        source.postMessage(message, appOrigin)
      } catch (e) { /* the dialog was closed meanwhile */ }
    }

    function add(d, source) {
      var form = new FormData()
      form.append('step', 'cart')
      form.append('shop', shop)
      form.append('designId', d.designId)
      form.append('token', d.token)
      form.append('variantId', d.variantId)
      return fetchImpl(appOrigin + '/api/engrave', { method: 'POST', body: form, credentials: 'omit' })
        .then(function (res) {
          return readJson(res).then(function (body) {
            if (!res.ok || !body || body.ok !== true) throw { code: (body && body.code) || 'CART_FAILED' }
          })
        })
        .then(function () {
          var line = buildCartAdd({
            variantId: d.variantId,
            code: d.code,
            token: d.token,
            designId: d.designId,
            appOrigin: appOrigin,
          })
          return fetchImpl(root + 'cart/add.js', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(line),
            credentials: 'same-origin',
          })
        })
        .then(function (res) {
          if (!res.ok) throw { code: 'CART_FAILED' }
          answer(source, true)
          go(root + 'cart')
        })
        .catch(function (error) {
          var code = error && typeof error.code === 'string' ? error.code : 'NETWORK'
          answer(source, false, code)
        })
    }

    function onMessage(event) {
      if (!event || event.origin !== appOrigin) return
      var d = event.data
      if (!d || d.type !== 'ar-engrave:add') return
      var allowed = sources()
      if (allowed && allowed.length && allowed.indexOf(event.source) < 0) return
      if (!validDesign(d)) return answer(event.source, false, 'BAD_REQUEST')
      if (busy) return
      busy = true
      add(d, event.source).then(
        function () { busy = false },
        function () { busy = false },
      )
    }

    w.addEventListener('message', onMessage)
    return function stop() {
      w.removeEventListener('message', onMessage)
    }
  }

  return { buildCartAdd: buildCartAdd, listen: listen }
})
