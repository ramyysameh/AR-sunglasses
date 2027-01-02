/**
 * The buttons over the live picture: take a photo, add to cart.
 *
 * The photo is made and kept in the browser; nothing is uploaded.
 *
 * The cart belongs to the store's page, which this window cannot reach, so the
 * two talk by message (the other half is in tryon_core.liquid):
 *   window -> page  ar-tryon:hello       is there something to add?
 *   page -> window  ar-tryon:cart        yes: show the button
 *   window -> page  ar-tryon:add
 *   page -> window  ar-tryon:added       { ok, error?, message? }
 *   window -> page  ar-tryon:view-cart
 * A page that does not answer (the shopper page, a headless store, an older
 * theme extension) simply never gets the button.
 */

import { t } from '../support/language.js'

const PHOTO_NAME = 'my-try-on.jpg'
const NOTICE_MS = 5000

/** Phones get their share sheet, which is also how a photo reaches the gallery. */
export function canSharePhoto(win, file) {
  return Boolean(win.matchMedia?.('(pointer: coarse)').matches && win.navigator.canShare?.({ files: [file] }))
}

/**
 * @param {{ win: Window, capture: () => Promise<Blob | null | undefined> }} on
 */
export function createShopperControls({ win, capture }) {
  const doc = win.document
  const bar = doc.getElementById('controls')
  const takeBtn = /** @type {HTMLButtonElement} */ (doc.getElementById('take-photo'))
  const cartBtn = /** @type {HTMLButtonElement} */ (doc.getElementById('add-to-cart'))
  const notice = doc.getElementById('notice')
  const photo = /** @type {HTMLDialogElement} */ (doc.getElementById('photo'))
  const photoImg = /** @type {HTMLImageElement} */ (doc.getElementById('photo-image'))
  const saveBtn = doc.getElementById('photo-save')
  const embedded = win.parent !== win

  let file = null
  let inCart = false
  let noticeTimer

  const say = (text) => {
    clearTimeout(noticeTimer)
    notice.textContent = t(text)
    if (text) noticeTimer = setTimeout(() => { notice.textContent = '' }, NOTICE_MS)
  }
  // '*': the store's address is not known here, and the messages say nothing.
  const tellPage = (type) => win.parent.postMessage({ type }, '*')

  takeBtn.addEventListener('click', async () => {
    takeBtn.disabled = true
    try {
      const blob = await capture()
      if (!blob) {
        say('Look at the camera until the glasses appear, then try again.')
        return
      }
      say('')
      file = new File([blob], PHOTO_NAME, { type: blob.type })
      photoImg.src = URL.createObjectURL(file)
      saveBtn.textContent = t(canSharePhoto(win, file) ? 'Save or share' : 'Save photo')
      photo.showModal()
    } catch (error) {
      console.error('Photo failed:', error)
      say('The photo could not be taken. Please try again.')
    } finally {
      takeBtn.disabled = false
    }
  })

  const download = () => {
    const link = doc.createElement('a')
    link.href = photoImg.src
    link.download = PHOTO_NAME
    link.click()
  }
  saveBtn.addEventListener('click', async () => {
    if (!canSharePhoto(win, file)) {
      download()
      return
    }
    try {
      await win.navigator.share({ files: [file] })
    } catch (error) {
      // AbortError: the shopper closed the share sheet.
      if (error?.name !== 'AbortError') download()
    }
  })
  doc.getElementById('photo-back').addEventListener('click', () => photo.close())
  // Also reached with Esc.
  photo.addEventListener('close', () => {
    URL.revokeObjectURL(photoImg.src)
    photoImg.removeAttribute('src')
    file = null
  })

  cartBtn.addEventListener('click', () => {
    if (inCart) {
      tellPage('ar-tryon:view-cart')
      return
    }
    cartBtn.disabled = true
    tellPage('ar-tryon:add')
  })

  if (embedded) {
    win.addEventListener('message', ({ source, data }) => {
      if (source !== win.parent) return
      if (data?.type === 'ar-tryon:cart') {
        cartBtn.hidden = false
      } else if (data?.type === 'ar-tryon:added') {
        cartBtn.disabled = false
        if (data.ok) {
          inCart = true
          cartBtn.textContent = t('View cart')
          say('Added to your cart.')
        } else if (data.error === 'incomplete') {
          say('Close this window and choose your options first.')
        } else {
          // The store's own words, such as "only 1 left", when it gave any.
          say(typeof data.message === 'string' && data.message
            ? data.message.slice(0, 200)
            : 'This could not be added to your cart. Please try again.')
        }
      }
    })
  }

  return {
    show() {
      bar.hidden = false
      if (embedded) tellPage('ar-tryon:hello')
    },
    hide() {
      bar.hidden = true
      say('')
      if (photo.open) photo.close()
    },
  }
}
