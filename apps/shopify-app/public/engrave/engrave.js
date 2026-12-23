/*
 * Designer page for custom engraving (public/engrave/index.html).
 *
 * Runs in an iframe the theme snippet (tryon_core.liquid) opens on an
 * engravable product page:
 *   /engrave/index.html?shop=<myshopify>&productId=<gid>&variantId=<gid>&lang=ar|en
 *
 * 1. GET  /api/engrave?shop&productId   -> what this product offers
 *    { shape, hasBackOption, rimText, styles }
 * 2. POST /api/engrave step=preview     -> the design, its three pictures and
 *    the variant the server locked for the cart (Ruling R9: always use the
 *    response's variantId, never the page's).
 * 3. "Add to cart" posts { type: 'ar-engrave:add', designId, code, token,
 *    variantId, filesUrl } to the theme page, whose engrave-cart.js calls
 *    step=cart and /cart/add.js and answers { type: 'ar-engrave:added', ok, error? }.
 *
 * The theme's origin is unknown here, so the message goes out with
 * targetOrigin '*': it carries nothing beyond what goes on the cart line
 * anyway (design code and files link). Replies are accepted only from
 * window.parent.
 *
 * A plain script (no bundler). In the browser it starts itself; tests load it
 * with a stand-in `module` and call start() with a fake fetch.
 */
;(function () {
  'use strict'

  var SIDES = ['front', 'back']
  var BRACKETS = /[()[\]{}]/g
  var MAX_SIDE = 2048
  var JPEG_QUALITY = 0.85
  var ACK_TIMEOUT_MS = 20000

  var STRINGS = {
    en: {
      docTitle: 'See your design',
      title: 'See your design',
      subtitle: 'Choose what to engrave on each side, then tap Show me.',
      loading: 'Loading…',
      front: 'Front',
      back: 'Back',
      kindLegend: 'What to engrave',
      kindPhoto: 'Photo or logo',
      kindText: 'Name or phrase',
      kindBlank: 'Nothing',
      backExtra: 'Engraving the back may cost extra.',
      backFrontOnly: 'Only the front can be engraved on this piece.',
      photoChoose: 'Choose a photo',
      photoChange: 'Change photo',
      photoHint: 'A clear photo with good light works best.',
      photoKindLegend: 'This photo shows',
      person: 'A person',
      logo: 'A logo',
      rimLabel: 'Text around the photo (optional)',
      textLabel: 'Name or phrase',
      textHint: 'One or two lines.',
      dateLabel: 'Date (optional)',
      styleLabel: 'Lettering style',
      styles: { ruqaa: 'Ruqaa (Arabic)', naskh: 'Naskh (Arabic)', kufi: 'Kufi (Arabic)', latin: 'Latin (English)' },
      show: 'Show me',
      workingText: 'Making your design…',
      workingPhoto: 'Turning your photo into line art… This takes about 20–30 seconds per photo.',
      resultTitle: 'Your design',
      resultSubtitle: 'Check the spelling and the picture before you order.',
      viewsLabel: 'Choose a picture',
      viewModel: 'On model',
      viewFront: 'Front',
      viewBack: 'Back',
      altModel: 'The piece on a model, with your front design engraved',
      altFront: 'Close-up of the front with your design',
      altBack: 'Close-up of the back',
      code: 'Design code: {code}',
      add: 'Add to cart',
      addPrice: 'Add to cart — {price}',
      adding: 'Adding to cart…',
      added: 'Added. Opening your cart…',
      change: 'Change design',
      exactNote: 'What you see here is what will be engraved.',
      photoMissing: { front: 'Choose a photo for the front.', back: 'Choose a photo for the back.' },
      errors: {
        BAD_REQUEST: 'Something went wrong. Reload the page and try again.',
        BAD_DESIGN: 'Something went wrong with your design. Reload the page and try again.',
        BAD_PHOTO: "This photo couldn't be opened. Use a JPG, PNG or WebP photo.",
        PHOTO_TOO_BIG: 'This photo is too large. Try another photo.',
        VARIANT_NOT_FOUND: 'This option is no longer available. Reload the page and try again.',
        NOT_ENABLED: 'Custom engraving is not available for this store.',
        NOT_SET_UP: 'Custom engraving is not available for this product.',
        NOT_FOUND: "We couldn't find your design. Make it again to add it to your cart.",
        BACK_UNAVAILABLE: 'Engraving on the back is not available for this product right now.',
        VARIANT_MISMATCH: 'Your choices changed since the preview. Make the design again to add it to your cart.',
        PHOTO_REFUSED: "This photo couldn't be used. Try a different photo.",
        EMPTY_LINE_ART: "We couldn't make a drawing from this photo. Try a different photo.",
        TEXT_EMPTY: 'Type the name or phrase to engrave.',
        TEXT_TOO_LONG: "This text doesn't fit on the piece. Make it shorter.",
        UNSUPPORTED_CHAR: "Some characters can't be engraved. Remove them and try again.",
        UNSUPPORTED_CHAR_LIST: "These characters can't be engraved: {chars}. Remove them and try again.",
        RIM_TOO_LONG: 'The text around the photo is too long. Use up to {maxChars} characters.',
        RIM_TOO_LONG_ANY: "The text around the photo doesn't fit. Make it shorter.",
        RIM_NOT_SUPPORTED: 'Text around the photo is only available on round pieces.',
        LIMIT_CLIENT: "You've reached today's limit of design previews. Try again tomorrow.",
        LIMIT_REACHED: "You've reached today's limit of design previews. Try again tomorrow.",
        LIMIT_SHOP: 'Design previews are busy right now. Try again later.',
        SETUP_ERROR: "Custom engraving isn't working for this product right now. Please contact the store.",
        SERVER_ERROR: 'Something went wrong. Try again.',
        AI_FAILED: "We couldn't create your design. Try again in a moment.",
        UNAVAILABLE: 'Something went wrong. Try again in a moment.',
        CART_FAILED: "We couldn't add this to your cart. Try again.",
        NETWORK: 'Connection problem. Check your internet and try again.',
        NO_PARENT: 'Open this from the product page to add it to your cart.',
      },
    },
    ar: {
      docTitle: 'شاهد تصميمك',
      title: 'شاهد تصميمك',
      subtitle: 'اختر ما تريد نقشه على كل وجه، ثم اضغط «أرني».',
      loading: 'جارٍ التحميل…',
      front: 'الوجه الأمامي',
      back: 'الوجه الخلفي',
      kindLegend: 'ماذا تريد أن تنقش',
      kindPhoto: 'صورة أو شعار',
      kindText: 'اسم أو عبارة',
      kindBlank: 'بدون نقش',
      backExtra: 'قد يكلّف النقش على الوجه الخلفي مبلغًا إضافيًا.',
      backFrontOnly: 'يمكن نقش الوجه الأمامي فقط في هذه القطعة.',
      photoChoose: 'اختر صورة',
      photoChange: 'غيّر الصورة',
      photoHint: 'الصورة الواضحة بإضاءة جيدة تعطي أفضل نتيجة.',
      photoKindLegend: 'هذه الصورة',
      person: 'لشخص',
      logo: 'لشعار',
      rimLabel: 'نص حول الصورة (اختياري)',
      textLabel: 'الاسم أو العبارة',
      textHint: 'سطر أو سطران.',
      dateLabel: 'التاريخ (اختياري)',
      styleLabel: 'نوع الخط',
      styles: { ruqaa: 'رقعة', naskh: 'نسخ', kufi: 'كوفي', latin: 'لاتيني (إنجليزي)' },
      show: 'أرني',
      workingText: 'جارٍ تجهيز تصميمك…',
      workingPhoto: 'جارٍ تحويل صورتك إلى رسم… يستغرق ذلك نحو 20–30 ثانية لكل صورة.',
      resultTitle: 'تصميمك',
      resultSubtitle: 'راجع الإملاء والصورة قبل الطلب.',
      viewsLabel: 'اختر الصورة',
      viewModel: 'على الموديل',
      viewFront: 'الأمام',
      viewBack: 'الخلف',
      altModel: 'القطعة على الموديل وعليها تصميم الوجه الأمامي',
      altFront: 'صورة مقرّبة للوجه الأمامي بتصميمك',
      altBack: 'صورة مقرّبة للوجه الخلفي',
      code: 'رمز التصميم: {code}',
      add: 'أضف إلى السلة',
      addPrice: 'أضف إلى السلة — {price}',
      adding: 'جارٍ الإضافة إلى السلة…',
      added: 'تمت الإضافة. جارٍ فتح السلة…',
      change: 'غيّر التصميم',
      exactNote: 'ما تراه هنا هو ما سيُنقش.',
      photoMissing: { front: 'اختر صورة للوجه الأمامي.', back: 'اختر صورة للوجه الخلفي.' },
      errors: {
        BAD_REQUEST: 'حدث خطأ. أعد تحميل الصفحة وحاول مرة أخرى.',
        BAD_DESIGN: 'حدث خطأ في تصميمك. أعد تحميل الصفحة وحاول مرة أخرى.',
        BAD_PHOTO: 'تعذّر فتح هذه الصورة. استخدم صورة JPG أو PNG أو WebP.',
        PHOTO_TOO_BIG: 'هذه الصورة كبيرة جدًا. جرّب صورة أخرى.',
        VARIANT_NOT_FOUND: 'هذا الاختيار لم يعد متاحًا. أعد تحميل الصفحة وحاول مرة أخرى.',
        NOT_ENABLED: 'النقش حسب الطلب غير متاح في هذا المتجر.',
        NOT_SET_UP: 'النقش حسب الطلب غير متاح لهذا المنتج.',
        NOT_FOUND: 'لم نجد تصميمك. صمّمه من جديد لإضافته إلى السلة.',
        BACK_UNAVAILABLE: 'النقش على الوجه الخلفي غير متاح لهذا المنتج حاليًا.',
        VARIANT_MISMATCH: 'تغيّرت اختياراتك بعد المعاينة. صمّم القطعة من جديد لإضافتها إلى السلة.',
        PHOTO_REFUSED: 'لا يمكن استخدام هذه الصورة. جرّب صورة أخرى.',
        EMPTY_LINE_ART: 'لم نتمكن من تحويل هذه الصورة إلى رسم. جرّب صورة أخرى.',
        TEXT_EMPTY: 'اكتب الاسم أو العبارة المطلوب نقشها.',
        TEXT_TOO_LONG: 'هذا النص لا يتسع على القطعة. اجعله أقصر.',
        UNSUPPORTED_CHAR: 'بعض الحروف لا يمكن نقشها. احذفها وحاول مرة أخرى.',
        UNSUPPORTED_CHAR_LIST: 'لا يمكن نقش هذه الحروف: {chars}. احذفها وحاول مرة أخرى.',
        RIM_TOO_LONG: 'النص حول الصورة طويل جدًا. استخدم {maxChars} حرفًا على الأكثر.',
        RIM_TOO_LONG_ANY: 'النص حول الصورة لا يتسع. اجعله أقصر.',
        RIM_NOT_SUPPORTED: 'النص حول الصورة متاح للقطع الدائرية فقط.',
        LIMIT_CLIENT: 'وصلت إلى الحد اليومي لمعاينات التصميم. حاول مرة أخرى غدًا.',
        LIMIT_REACHED: 'وصلت إلى الحد اليومي لمعاينات التصميم. حاول مرة أخرى غدًا.',
        LIMIT_SHOP: 'معاينات التصميم مشغولة الآن. حاول مرة أخرى لاحقًا.',
        SETUP_ERROR: 'النقش حسب الطلب لا يعمل لهذا المنتج حاليًا. يُرجى التواصل مع المتجر.',
        SERVER_ERROR: 'حدث خطأ. حاول مرة أخرى.',
        AI_FAILED: 'لم نتمكن من إنشاء تصميمك. حاول مرة أخرى بعد قليل.',
        UNAVAILABLE: 'حدث خطأ. حاول مرة أخرى بعد قليل.',
        CART_FAILED: 'تعذّرت الإضافة إلى السلة. حاول مرة أخرى.',
        NETWORK: 'مشكلة في الاتصال. تحقّق من الإنترنت وحاول مرة أخرى.',
        NO_PARENT: 'افتح هذه الصفحة من صفحة المنتج لإضافة التصميم إلى السلة.',
      },
    },
  }

  function fill(template, vars) {
    return String(template).replace(/\{(\w+)\}/g, function (_, k) {
      return vars && vars[k] != null ? String(vars[k]) : ''
    })
  }

  /** The shopper-facing text for an API (or page) error code; never the raw code. */
  function messageFor(lang, code, extra) {
    var errors = (STRINGS[lang] || STRINGS.en).errors
    extra = extra || {}
    if (code === 'RIM_TOO_LONG') {
      return Number.isInteger(extra.maxChars) ? fill(errors.RIM_TOO_LONG, extra) : errors.RIM_TOO_LONG_ANY
    }
    if (code === 'UNSUPPORTED_CHAR' && Array.isArray(extra.chars) && extra.chars.length) {
      return fill(errors.UNSUPPORTED_CHAR_LIST, { chars: extra.chars.join(' ') })
    }
    return Object.prototype.hasOwnProperty.call(errors, code) ? errors[code] : errors.SERVER_ERROR
  }

  /** An error body is { code, error } from this app; accept { error: CODE } too. */
  function codeOf(body, status) {
    if (body && typeof body.code === 'string') return body.code
    if (body && typeof body.error === 'string' && /^[A-Z_]+$/.test(body.error)) return body.error
    if (status === 413) return 'PHOTO_TOO_BIG'
    if (status === 429) return 'LIMIT_CLIENT'
    return 'SERVER_ERROR'
  }

  function pickLang(param, nav) {
    var value = String(param || nav || '').toLowerCase()
    return value.slice(0, 2) === 'ar' ? 'ar' : 'en'
  }

  /** Same clean-up as the server: lines trimmed, empty lines dropped. */
  function cleanText(value) {
    return String(value || '')
      .split('\n')
      .map(function (l) { return l.trim() })
      .filter(Boolean)
      .join('\n')
  }

  /**
   * Shrink a photo to a long side of MAX_SIDE and re-encode it as JPEG: keeps
   * two photos under Vercel's ~4.5 MB body cap and drops EXIF (location).
   * The EXIF rotation is applied while decoding so the drawing is upright.
   */
  function shrinkPhoto(file, win) {
    win = win || window
    var doc = win.document
    function fromBitmap() {
      if (typeof win.createImageBitmap !== 'function') return Promise.resolve(null)
      return win.createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () {
        return win.createImageBitmap(file).catch(function () { return null })
      })
    }
    function fromImg() {
      // <img> decoding honours EXIF orientation (CSS image-orientation: from-image).
      var url = win.URL.createObjectURL(file)
      var img = new win.Image()
      img.src = url
      var done = img.decode ? img.decode() : new Promise(function (res, rej) { img.onload = res; img.onerror = rej })
      return done.then(
        function () { win.URL.revokeObjectURL(url); return img },
        function () { win.URL.revokeObjectURL(url); return null },
      )
    }
    return fromBitmap()
      .then(function (bitmap) { return bitmap || fromImg() })
      .then(function (source) {
        var width = source && (source.naturalWidth || source.width)
        var height = source && (source.naturalHeight || source.height)
        if (!width || !height) throw new Error('decode')
        var scale = Math.min(1, MAX_SIDE / Math.max(width, height))
        var canvas = doc.createElement('canvas')
        canvas.width = Math.round(width * scale)
        canvas.height = Math.round(height * scale)
        var ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('canvas')
        ctx.fillStyle = '#ffffff' // transparent PNG logos: white, not black, behind them
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
        if (source.close) source.close()
        return new Promise(function (resolve, reject) {
          canvas.toBlob(function (blob) { blob ? resolve(blob) : reject(new Error('encode')) }, 'image/jpeg', JPEG_QUALITY)
        })
      })
  }

  /**
   * Wire the page. Options (all optional, for tests):
   *   search     location.search to read the parameters from
   *   fetchImpl  fetch
   *   post       (message) => boolean: hands the add message to the theme page
   *   shrink     (file) => Promise<Blob>
   *   win        window
   * Returns { ready, lang, STRINGS, onParentMessage }.
   */
  function start(options) {
    options = options || {}
    var win = options.win || window
    var doc = win.document
    var fetchImpl = options.fetchImpl || win.fetch.bind(win)
    var shrink = options.shrink || function (file) { return shrinkPhoto(file, win) }
    var post = options.post || function (message) {
      if (!win.parent || win.parent === win) return false
      win.parent.postMessage(message, '*')
      return true
    }

    var params = new URLSearchParams(options.search != null ? options.search : win.location.search)
    var shop = params.get('shop') || ''
    var productId = params.get('productId') || ''
    var pageVariantId = params.get('variantId') || ''
    var lang = pickLang(params.get('lang'), win.navigator && win.navigator.language)
    var S = STRINGS[lang]

    var $ = function (id) { return doc.getElementById(id) }
    var els = {
      loading: $('loading'), error: $('error'), form: $('designer'), show: $('show'),
      result: $('result'), img: $('preview-img'), code: $('code'), add: $('add'), change: $('change'),
      working: $('working'), workingText: $('working-text'),
    }

    var state = {
      config: null,
      files: { front: null, back: null },
      thumbs: { front: null, back: null },
      design: null,
      view: 'model',
      busy: false,
      adding: false,
      ackTimer: null,
    }

    /* ----------------------------------------------------------- language */

    doc.documentElement.setAttribute('lang', lang)
    doc.documentElement.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr')
    doc.title = S.docTitle
    Array.prototype.forEach.call(doc.querySelectorAll('[data-t]'), function (el) {
      var text = S[el.getAttribute('data-t')]
      if (typeof text === 'string') el.textContent = text
    })

    /* ------------------------------------------------------------- errors */

    function showError(text) {
      els.error.textContent = text
      els.error.hidden = false
    }
    function clearError() {
      els.error.hidden = true
      els.error.textContent = ''
    }

    /* -------------------------------------------------------------- faces */

    function kindOf(side) {
      var checked = doc.querySelector('input[name="' + side + '-kind"]:checked')
      return checked ? checked.value : side === 'back' ? 'blank' : 'photo'
    }

    function updateFace(side) {
      var kind = kindOf(side)
      var rim = Boolean(state.config && state.config.rimText)
      $(side + '-photo-fields').hidden = kind !== 'photo'
      $(side + '-text-fields').hidden = kind !== 'text'
      $(side + '-rim-row').hidden = !rim
      // The style is for the name, or for the text around a photo.
      $(side + '-style-row').hidden = kind === 'blank' || (kind === 'photo' && !rim)
    }

    function fillStyles(styles) {
      SIDES.forEach(function (side) {
        var select = $(side + '-style')
        select.replaceChildren.apply(
          select,
          styles.map(function (key) {
            var option = doc.createElement('option')
            option.value = key
            option.textContent = (S.styles && S.styles[key]) || key
            return option
          }),
        )
        // Arabic shoppers start on an Arabic style, others on Latin.
        if (lang !== 'ar' && styles.indexOf('latin') >= 0) select.value = 'latin'
      })
    }

    function applyConfig(config) {
      state.config = config
      fillStyles(Array.isArray(config.styles) && config.styles.length ? config.styles : ['naskh'])
      var backOption = Boolean(config.hasBackOption)
      $('back-kind-photo-choice').hidden = !backOption
      $('back-kind-text-choice').hidden = !backOption
      $('back-extra').hidden = !backOption
      $('back-front-only').hidden = backOption
      if (!backOption) $('back-kind-blank').checked = true
      SIDES.forEach(updateFace)
    }

    SIDES.forEach(function (side) {
      Array.prototype.forEach.call(doc.querySelectorAll('input[name="' + side + '-kind"]'), function (input) {
        input.addEventListener('change', function () { updateFace(side) })
      })
      var fileInput = $(side + '-photo')
      fileInput.addEventListener('change', function () {
        var file = fileInput.files && fileInput.files[0]
        if (!file) return
        state.files[side] = file
        clearError()
        var thumb = $(side + '-thumb')
        if (state.thumbs[side]) win.URL.revokeObjectURL(state.thumbs[side])
        try {
          state.thumbs[side] = win.URL.createObjectURL(file)
          thumb.src = state.thumbs[side]
          thumb.hidden = false
        } catch (e) { /* no preview thumbnail; the upload still works */ }
        $(side + '-photo-label').textContent = S.photoChange
      })
    })

    /* -------------------------------------------------------------- build */

    /** { faces, photos } for the API, or { error } to show. */
    function collect() {
      var faces = {}
      var photos = {}
      var bad = []
      for (var i = 0; i < SIDES.length; i++) {
        var side = SIDES[i]
        var kind = kindOf(side)
        var style = $(side + '-style').value
        if (kind === 'text') {
          var text = cleanText($(side + '-text').value)
          if (!text) return { error: messageFor(lang, 'TEXT_EMPTY') }
          var face = { kind: 'text', text: text, style: style }
          var date = $(side + '-date').value.trim()
          if (date) face.dateLine = date
          faces[side] = face
          bad = bad.concat(text.match(BRACKETS) || [], date.match(BRACKETS) || [])
        } else if (kind === 'photo') {
          if (!state.files[side]) return { error: S.photoMissing[side] }
          var photoKind = (doc.querySelector('input[name="' + side + '-photokind"]:checked') || {}).value || 'person'
          var photoFace = { kind: 'photo', photoKind: photoKind }
          var rimText = state.config && state.config.rimText ? $(side + '-rim').value.trim() : ''
          if (rimText) {
            photoFace.rimText = rimText
            photoFace.rimStyle = style
            bad = bad.concat(rimText.match(BRACKETS) || [])
          }
          faces[side] = photoFace
          photos[side] = state.files[side]
        } else {
          faces[side] = { kind: 'blank' }
        }
      }
      if (bad.length) {
        var unique = bad.filter(function (c, j) { return bad.indexOf(c) === j })
        return { error: messageFor(lang, 'UNSUPPORTED_CHAR', { chars: unique }) }
      }
      return { faces: faces, photos: photos }
    }

    function setWorking(on, text) {
      els.workingText.textContent = text || ''
      els.working.hidden = !on
      els.show.disabled = on
      els.form.setAttribute('aria-busy', on ? 'true' : 'false')
    }

    function readJson(res) {
      return Promise.resolve()
        .then(function () { return res.json() })
        .catch(function () { return {} })
    }

    function submit(event) {
      if (event) event.preventDefault()
      if (state.busy || !state.config) return Promise.resolve()
      clearError()
      var built = collect()
      if (built.error) {
        showError(built.error)
        return Promise.resolve()
      }
      state.busy = true
      var photoSides = Object.keys(built.photos)
      setWorking(true, photoSides.length ? S.workingPhoto : S.workingText)

      return Promise.all(
        photoSides.map(function (side) {
          return shrink(built.photos[side]).then(function (blob) { return [side, blob] })
        }),
      )
        .then(
          function (shrunk) {
            var body = new FormData()
            body.append('step', 'preview')
            body.append('shop', shop)
            body.append('productId', productId)
            body.append('variantId', pageVariantId)
            body.append('front', JSON.stringify(built.faces.front))
            body.append('back', JSON.stringify(built.faces.back))
            shrunk.forEach(function (pair) { body.append(pair[0] + 'Photo', pair[1], pair[0] + '.jpg') })
            return fetchImpl('/api/engrave', { method: 'POST', body: body }).then(
              function (res) {
                return readJson(res).then(function (data) {
                  if (!res.ok) return showError(messageFor(lang, codeOf(data, res.status), data))
                  if (!data || !data.designId || !data.token || !data.variantId || !data.previews) {
                    return showError(messageFor(lang, 'SERVER_ERROR'))
                  }
                  showResult(data)
                })
              },
              function () { showError(messageFor(lang, 'NETWORK')) },
            )
          },
          function () { showError(messageFor(lang, 'BAD_PHOTO')) },
        )
        .then(function () {
          state.busy = false
          setWorking(false)
        })
    }

    /* ------------------------------------------------------------- result */

    function formatPrice(price) {
      if (!price || price.amount == null || !price.currencyCode) return ''
      var amount = Number(price.amount)
      if (!isFinite(amount)) return ''
      try {
        return new Intl.NumberFormat(lang, { style: 'currency', currency: price.currencyCode }).format(amount)
      } catch (e) {
        return price.amount + ' ' + price.currencyCode
      }
    }

    function addLabel() {
      var price = state.design && formatPrice(state.design.price)
      return price ? fill(S.addPrice, { price: price }) : S.add
    }

    var ALT = { model: 'altModel', front: 'altFront', back: 'altBack' }
    function showView(view) {
      var previews = (state.design && state.design.previews) || {}
      if (!previews[view]) return
      state.view = view
      els.img.setAttribute('src', previews[view])
      els.img.setAttribute('alt', S[ALT[view]])
      Array.prototype.forEach.call(doc.querySelectorAll('.views button'), function (button) {
        button.setAttribute('aria-pressed', String(button.getAttribute('data-view') === view))
      })
    }

    function showResult(data) {
      state.design = data
      state.adding = false
      els.code.textContent = fill(S.code, { code: data.code })
      els.add.textContent = addLabel()
      els.add.disabled = false
      els.form.hidden = true
      els.result.hidden = false
      $('title').textContent = S.resultTitle
      showView('model')
      if (els.result.scrollIntoView) els.result.scrollIntoView({ block: 'start' })
    }

    Array.prototype.forEach.call(doc.querySelectorAll('.views button'), function (button) {
      button.addEventListener('click', function () { showView(button.getAttribute('data-view')) })
    })

    els.change.addEventListener('click', function () {
      clearError()
      stopWaiting()
      state.adding = false
      els.result.hidden = true
      els.form.hidden = false
      $('title').textContent = S.title
    })

    /* -------------------------------------------------------- add to cart */

    function stopWaiting() {
      if (state.ackTimer) win.clearTimeout(state.ackTimer)
      state.ackTimer = null
    }

    function resetAdd(code) {
      stopWaiting()
      state.adding = false
      els.add.disabled = false
      els.add.textContent = addLabel()
      if (code) showError(messageFor(lang, code))
    }

    els.add.addEventListener('click', function () {
      var d = state.design
      if (state.adding || !d) return
      clearError()
      state.adding = true
      els.add.disabled = true
      els.add.textContent = S.adding
      var sent = post({
        type: 'ar-engrave:add',
        designId: d.designId,
        code: d.code,
        token: d.token,
        variantId: d.variantId, // the server's pick (R9), not the page's
        filesUrl: win.location.origin + '/d/' + d.token,
      })
      if (sent === false) return resetAdd('NO_PARENT')
      state.ackTimer = win.setTimeout(function () { resetAdd('CART_FAILED') }, ACK_TIMEOUT_MS)
    })

    /** The theme page's answer to an add. */
    function onParentMessage(data) {
      if (!data || data.type !== 'ar-engrave:added' || !state.adding) return
      if (data.ok) {
        stopWaiting()
        els.add.textContent = S.added // the theme page is opening the cart
        return
      }
      resetAdd(typeof data.error === 'string' ? data.error : 'CART_FAILED')
    }

    win.addEventListener('message', function (event) {
      if (!win.parent || win.parent === win || event.source !== win.parent) return
      onParentMessage(event.data)
    })

    els.form.addEventListener('submit', submit)

    /* ------------------------------------------------------------- config */

    function fail(code, extra) {
      els.loading.hidden = true
      els.form.hidden = true
      showError(messageFor(lang, code, extra))
    }

    var ready
    if (!shop || !productId) {
      fail('BAD_REQUEST')
      ready = Promise.resolve()
    } else {
      var url = '/api/engrave?' + new URLSearchParams({ shop: shop, productId: productId }).toString()
      ready = Promise.resolve()
        .then(function () { return fetchImpl(url, { method: 'GET' }) })
        .then(
          function (res) {
            return readJson(res).then(function (data) {
              if (!res.ok) return fail(codeOf(data, res.status), data)
              els.loading.hidden = true
              applyConfig(data || {})
              els.form.hidden = false
            })
          },
          function () { fail('NETWORK') },
        )
    }

    return { ready: ready, lang: lang, STRINGS: STRINGS, onParentMessage: onParentMessage, submit: submit }
  }

  var api = { start: start, messageFor: messageFor, STRINGS: STRINGS, shrinkPhoto: shrinkPhoto }
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api
  } else if (typeof window !== 'undefined') {
    window.ArEngraveDesigner = api
    start()
  }
})()
