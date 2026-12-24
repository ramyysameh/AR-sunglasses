import { whenVisible } from './whenVisible.js'

const CHECK_MS = 1000
/** Pictures normally arrive 15-30 times a second; phones pause them briefly under load. */
const FROZEN_MS = 7000

/** Resolves when the page next draws. A try-on hidden in a closed dialog does not. */
const nextDraw = () => new Promise((resolve) => requestAnimationFrame(() => resolve()))

/**
 * Watches a running camera and reports, once, that it has stopped: switched
 * off by the browser or another app, or no longer sending pictures. Nothing in
 * the page fails when that happens; the glasses just vanish.
 *
 * Only judged while the shopper is looking. Phones stop the camera of a page
 * in the background and usually give it back.
 * @param {HTMLVideoElement} video
 * @param {MediaStream} stream
 * @param {() => void} onLost
 * @returns {() => void} stops watching
 */
export function watchCamera(video, stream, onLost) {
  let watching = true
  let frameSeen = true
  let pageDrawn = false
  let silentMs = 0
  let frameRequest = null
  let drawRequest = null

  const stop = () => {
    watching = false
    clearInterval(timer)
    cancelAnimationFrame(drawRequest)
    if (frameRequest !== null) video.cancelVideoFrameCallback(frameRequest)
    document.removeEventListener('visibilitychange', onVisibility)
    for (const track of stream.getVideoTracks()) track.removeEventListener('ended', onEnded)
  }

  const lost = () => {
    if (!watching) return
    stop()
    onLost()
  }

  const onEnded = async () => {
    await whenVisible()
    await nextDraw()
    lost()
  }

  const onVisibility = () => {
    silentMs = 0
    // Safari leaves the picture paused after the shopper comes back.
    if (document.visibilityState !== 'hidden' && video.paused) video.play().catch(() => {})
  }

  const onFrame = () => {
    frameSeen = true
    frameRequest = video.requestVideoFrameCallback(onFrame)
  }

  const onDraw = () => {
    pageDrawn = true
    drawRequest = requestAnimationFrame(onDraw)
  }

  const check = () => {
    if (frameSeen || !pageDrawn || document.visibilityState === 'hidden') silentMs = 0
    else silentMs += CHECK_MS
    frameSeen = false
    pageDrawn = false
    if (silentMs >= FROZEN_MS) lost()
  }

  for (const track of stream.getVideoTracks()) track.addEventListener('ended', onEnded)
  document.addEventListener('visibilitychange', onVisibility)
  // Older browsers cannot count frames; there only a switched-off camera is noticed.
  const canCountFrames = typeof video.requestVideoFrameCallback === 'function'
  const timer = canCountFrames ? setInterval(check, CHECK_MS) : null
  if (canCountFrames) {
    onFrame()
    onDraw()
  }
  return stop
}
