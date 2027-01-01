import * as THREE from 'three'
import { FaceTracker } from '../../tracking/FaceTracker.js'
import { LandmarkProcessor } from '../../tracking/LandmarkProcessor.js'
import { VectorFilter } from '../../filters/VectorFilter.js'
import { QuaternionFilter } from '../../filters/QuaternionFilter.js'
import { FaceOccluder } from '../../occlusion/FaceOccluder.js'
import { GlassesModelLoader } from '../../models/GlassesModelLoader.js'
import { fetchModelBytes } from '../../models/modelDownload.js'
import { DebugHUD } from '../../debug/DebugHUD.js'
import { RenderLoop } from '../../core/RenderLoop.js'
import { LocalFaceScanner } from '../../fit/LocalFaceScanner.js'
import { getGlassesConfig, getGlassesModelUrl } from '../../config/arConfig.js'
import { TryOnEventEmitter } from '../TryOnEventEmitter.js'
import { CameraError, describeCameraError } from '../../support/capabilities.js'
import { TryOnError, graphicsError } from '../../support/tryOnError.js'
import { watchCamera } from '../../support/watchCamera.js'
import { whenShown } from '../../support/whenShown.js'
import { whenVisible } from '../../support/whenVisible.js'

/** How long a camera that was allowed may take to send its first picture. */
const FIRST_PICTURE_MS = 15_000
/** A camera that stops again this soon after being restarted is not restarted again. */
const CAMERA_RELAPSE_MS = 30_000
// The swap to the GPU tracker freezes the try-on for seconds. Someone who opens
// it does so early on, so wait until that has become unlikely.
const TRACKER_UPGRADE_AFTER_MS = 20_000

function stopStream(stream) {
  stream?.getTracks?.().forEach((track) => track.stop())
}

/** Rejects if `showing` takes longer than FIRST_PICTURE_MS with the page in view. */
async function withinPictureTime(showing) {
  let timer
  const late = Symbol('late')
  const wait = () => new Promise((resolve) => { timer = setTimeout(() => resolve(late), FIRST_PICTURE_MS) })
  try {
    let result = await Promise.race([showing, wait()])
    // A page in the background gets no pictures; that time does not count.
    while (result === late && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      result = await Promise.race([showing, whenVisible().then(wait)])
    }
    if (result === late) {
      throw new TryOnError('camera-silent', 'Your camera isn’t sending a picture. Close other apps that use it, then tap “Try again”.')
    }
  } finally {
    clearTimeout(timer)
  }
}

export class MediaPipeThreeProvider extends TryOnEventEmitter {
  constructor() {
    super()
    this.name = 'mediapipe'
    this.container = null
    this.video = null
    this.canvas = null
    this.loadingEl = null
    this.config = null
    this.stream = null
    this.renderLoop = null
    this.faceTracker = null
    this.landmarkProcessor = null
    this.glassesLoader = null
    this.currentSkuKey = null
    this.resizeHandler = null
    this.debugEnabled = false
    this._prepared = null
    this._trackerReady = null
    this._opened = false
    this._prepareFailed = false
    this._abandoned = false
    this._running = false
    /** What is being recovered right now: 'camera', 'tracker'. */
    this._outages = new Set()
    this._trackerError = null
    this._cameraRestartedAt = -Infinity
    this._stopWatchingCamera = null
  }

  async init(container, config = {}) {
    this.container = container
    this.config = config
    this.video = config.video ?? container?.querySelector?.('video')
    this.canvas = config.canvas ?? container?.querySelector?.('canvas')
    this.loadingEl = config.loadingEl ?? container?.querySelector?.('#loading')
    this.debugEnabled = config.debugEnabled ?? false

    if (!this.video || !this.canvas) {
      throw new Error('MediaPipe fallback needs both a video element and an overlay canvas.')
    }

    this._prepareDom()

    // The camera prompt waits on the shopper; the face tracker (~6 MB) and the glasses GLB (1-4 MB) wait on the network. None needs the
    // others, so all three start now. Run in sequence, every byte of those
    // downloads sat behind the shopper's tap on "Allow".
    //
    // `defaultSkuKey` may be a promise: main.js resolves it from the shop's
    // try-on config, and passes it unresolved so none of this waits on that
    // request either. The GLB download starts the moment it resolves.
    const skuKeyReady = Promise.resolve(config.defaultSkuKey)
    const modelDownload = skuKeyReady.then((skuKey) => {
      const url = getGlassesModelUrl(skuKey)
      return { url, bytes: fetchModelBytes(url) }
    })
    // Fails when either the config or the model cannot be had.
    const glassesReady = modelDownload.then(({ bytes }) => bytes)
    const trackerReady = new FaceTracker({
      onInterrupted: () => this._interrupted('tracker'),
      onRecovered: () => this._recovered('tracker'),
      onFailed: (error) => {
        this._trackerError = error
        this._end(error)
      },
    }).init().then((tracker) => {
      tracker.warmUp()
      return tracker
    })
    // Both are awaited below; this only keeps a failure that lands mid-prompt
    // (or is never awaited, when the camera is refused) from reporting as unhandled.
    for (const pending of [trackerReady, glassesReady]) pending.catch(() => {})
    this._trackerReady = trackerReady

    // Everything that does not need the camera is done without waiting for it,
    // while the try-on is still closed on the product page.
    this._prepared = this._prepare({ skuKeyReady, modelDownload, glassesReady, trackerReady })
    this._prepared.then(
      () => {
        setTimeout(() => this.faceTracker.upgrade(() => !this._opened), TRACKER_UPGRADE_AFTER_MS)
      },
      () => { this._prepareFailed = true },
    )
    return this.resume()
  }

  /** Whether only the camera is missing, so that resume() is all a retry needs. */
  get canResume() {
    return Boolean(this._prepared) && !this._prepareFailed && !this._trackerError && !this._abandoned
  }

  /**
   * Starts the camera and finishes init. Called again for "Try again" after a
   * refused camera: what was prepared is kept, so nothing is loaded twice and
   * the canvas never gets a second renderer.
   */
  async resume() {
    this._setLoading('Starting camera...')
    // The camera waits until the shopper opens the try-on. If the preparation
    // has already failed by then, it ends here, without a pointless prompt.
    const shown = whenShown().then(() => { this._opened = true })
    try {
      await Promise.race([shown, this._prepared.then(() => shown)])
      await this._startCamera()
      this._setLoading('Bringing your look to life…')
      await this._prepared
    } catch (error) {
      stopStream(this.stream)
      this.stream = null
      throw error
    }
    // The camera's real size is known now.
    this._checkVideoResize()

    // Debug tuning HUD (position/scale/rotation/tracking) — hidden in the
    // customer view; enable it during development with ?debug=1.
    if (this.debugEnabled) {
      const hud = await new DebugHUD().init(this.container, {
        initialParams: this.renderLoop.getFilterSettings(),
        onParamsChange: (params) => this.renderLoop.setFilterParams(params),
      })
      hud.setVisible(true)
      this.renderLoop.setHud(hud)
      this.renderLoop.setFilterParams(hud.params)
    }
    this.emit('ready', { provider: this.name, sku: this.currentSkuKey })

    return this
  }

  /**
   * Builds everything the first frame needs, up to having drawn the glasses once.
   * The tracker is the biggest download, so the glasses are made ready meanwhile.
   * Whichever fails first is reported at once.
   */
  async _prepare({ skuKeyReady, modelDownload, glassesReady, trackerReady }) {
    const [tracker] = await Promise.all([trackerReady, this._prepareGlasses({ skuKeyReady, modelDownload, glassesReady })])
    if (this._abandoned) throw new Error('Try-on start was abandoned')
    this.faceTracker = tracker
  }

  /** Stops at the next step once destroyed: a new start uses the same canvas. */
  async _prepareGlasses({ skuKeyReady, modelDownload, glassesReady }) {
    const stopIfAbandoned = () => {
      if (this._abandoned) throw new Error('Try-on start was abandoned')
    }
    // Setting up the graphics blocks the page, which would hold back the start
    // of the other downloads. By now they are all under way.
    await glassesReady
    stopIfAbandoned()
    this.landmarkProcessor = new LandmarkProcessor()

    // In mock mode the "face" is a static image — lock on after fewer front samples.
    const mockParam = new URLSearchParams(window.location.search).get('mock')
    const mockMode = Boolean(mockParam)
    const localFaceScanner = mockMode
      ? new LocalFaceScanner({ stageTargets: { front: 5, yawLeft: 0, yawRight: 0, neutralReturn: 0 } })
      : undefined
    // Kept before it starts, so destroy() can always reach it.
    this.renderLoop = new RenderLoop({
      canvas: this.canvas,
      video: this.video,
      positionFilter: new VectorFilter(),
      rotationFilter: new QuaternionFilter(),
      onScanStateChange: (scanState) => this._updateScanMessage(scanState),
      ...(localFaceScanner ? { localFaceScanner } : {}),
    })
    try {
      await this.renderLoop.init()
    } catch (error) {
      throw graphicsError(error)
    }
    stopIfAbandoned()

    // Sized for a stand-in picture until the camera's own size is known.
    this.renderLoop.camera = this._initCamera()
    this.resizeHandler = () => this._checkVideoResize()
    this.video.addEventListener('loadedmetadata', this.resizeHandler)
    window.addEventListener('resize', this.resizeHandler)

    this.glassesLoader = await new GlassesModelLoader({
      lensEnvMap: this.renderLoop.lensEnvMap,
      lensReflection: this.renderLoop.lensReflection,
      frameReflection: this.renderLoop.frameReflection,
    }).init()
    await this.loadSku(await skuKeyReady, await modelDownload)
    stopIfAbandoned()

    const faceOccluder = await new FaceOccluder().init(this.renderLoop.scene)
    this.renderLoop.setFaceOccluder(faceOccluder)
    await this.renderLoop.warmUp()
  }

  async start() {
    // It can fail while the try-on is still waiting to be opened.
    if (this._trackerError) throw this._trackerError
    const modelConfig = getGlassesConfig(this.currentSkuKey)
    this.renderLoop.start({
      faceTracker: this.faceTracker,
      landmarkProcessor: this.landmarkProcessor,
      modelConfig,
    })
    this._running = true
    this.canvas.style.visibility = ''
    this._watchCamera()
    this.emit('tracking', { provider: this.name, sku: this.currentSkuKey })
  }

  async stop() {
    this._halt()
    this.emit('trackingLost', { provider: this.name })
  }

  _halt() {
    this._running = false
    this._stopWatchingCamera?.()
    this._stopWatchingCamera = null
    this._outages.clear()
    this.renderLoop?.stop?.()
  }

  /** Ends a running session for good, saying why. */
  _end(error) {
    if (!this._running) return
    this._halt()
    stopStream(this.stream)
    this.stream = null
    // Or the last drawn glasses hang behind the message.
    this.canvas.style.visibility = 'hidden'
    this.emit('failed', { error })
  }

  /** Something stopped that is being started again: tell the shopper to wait. */
  _interrupted(part) {
    if (!this._running) return
    this._outages.add(part)
    this._setLoading('One moment…')
  }

  _recovered(part) {
    if (!this._outages.delete(part)) return
    if (!this._outages.size) this._setLoading('')
    this.emit('recovered', { part })
  }

  _watchCamera() {
    // The ?mock= camera is stepped by hand in test runs, so it often stands still.
    if (!this.stream || new URLSearchParams(window.location.search).has('mock')) return
    this._stopWatchingCamera = watchCamera(this.video, this.stream, () => this._restartCamera())
  }

  async _restartCamera() {
    this._stopWatchingCamera = null
    if (Date.now() - this._cameraRestartedAt < CAMERA_RELAPSE_MS) {
      this._end(new TryOnError('camera-lost', 'Your camera stopped. Close other apps that use it, then tap “Try again”.'))
      return
    }
    this._interrupted('camera')
    stopStream(this.stream)
    this.stream = null
    try {
      await this._startCamera()
    } catch (error) {
      this._end(error)
      return
    }
    if (!this._running) {
      // Closed or ended meanwhile: never leave a camera on that nobody asked for.
      stopStream(this.stream)
      this.stream = null
      return
    }
    this._cameraRestartedAt = Date.now()
    this._checkVideoResize()
    this._watchCamera()
    this._recovered('camera')
  }

  /**
   * @param {string} skuKey
   * @param {{ url: string, bytes: Promise<ArrayBuffer> } | null} [download]
   *   A download init started early; only used if it is for this SKU's model.
   */
  async loadSku(skuKey, download = null) {
    const modelConfig = getGlassesConfig(skuKey)
    const url = getGlassesModelUrl(skuKey)
    const bytes = download?.url === url ? download.bytes : null
    const glassesRoot = await this.glassesLoader.load(url, skuKey, { bytes })

    this.currentSkuKey = skuKey
    this.renderLoop.setModelConfig(modelConfig)
    this.renderLoop.setGlassesRoot(glassesRoot)
  }

  /**
   * A photo of what the shopper sees.
   * @returns {Promise<Blob | null>} null while there are no glasses on a face
   */
  async capture() {
    const picture = this.renderLoop?.picture()
    if (!picture) return null
    const blob = await new Promise((resolve) => picture.toBlob(resolve, 'image/jpeg', 0.92))
    if (!blob) throw new Error('The browser could not encode the photo.')
    return blob
  }

  async destroy() {
    this._abandoned = true
    await this.stop()
    this.video?.removeEventListener?.('loadedmetadata', this.resizeHandler)
    window.removeEventListener('resize', this.resizeHandler)
    // The tracker holds a WebGL context; one still loading is let go when it is done.
    if (this.faceTracker) this.faceTracker.dispose?.()
    else this._trackerReady?.then((tracker) => tracker.dispose(), () => {})
    this.renderLoop?.dispose?.()
    stopStream(this.stream)
    this.stream = null
    this.container?.classList?.remove('is-mediapipe-provider')
  }

  _prepareDom() {
    this.container?.classList?.add('is-mediapipe-provider')
    this.video.style.display = 'block'
    this.canvas.style.display = 'block'
    this.video.style.transform = 'scaleX(-1)'
  }

  async _startCamera() {
    // Dev/preview: ?mock=1 feeds a static face image instead of the webcam,
    // so the AR pipeline can be previewed without camera access.
    const mock = new URLSearchParams(window.location.search).get('mock')
    if (mock) {
      await this._startMockCamera()
      return
    }

    let stream
    try {
      // Keep constraints minimal — on iOS Safari, requesting a specific
      // width/height can make it hand back a 1x1 green placeholder instead of a
      // real stream. Just ask for the front camera and take whatever it gives.
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
        audio: false,
      })
    } catch (error) {
      throw new CameraError(describeCameraError(error), error)
    }

    if (this._abandoned) {
      // Closed while the browser was still asking. The video may already
      // belong to a new start.
      stopStream(stream)
      throw new Error('Try-on start was abandoned')
    }

    this.stream = stream
    this.video.srcObject = stream
    this.video.muted = true
    this.video.playsInline = true
    await withinPictureTime(this._showPicture())
  }

  /** Resolves once the camera's picture has a size and is playing. */
  async _showPicture() {
    await new Promise((resolve) => {
      if (this.video.readyState >= 1 && this.video.videoWidth > 0 && this.video.videoHeight > 0) {
        resolve()
        return
      }

      this.video.addEventListener('loadedmetadata', () => resolve(), { once: true })
    })

    try {
      await this.video.play().catch(async (error) => {
        if (error?.name !== 'AbortError') throw error
        await new Promise((resolve) => requestAnimationFrame(() => resolve()))
        await this.video.play()
      })
    } catch (error) {
      // Not a permission problem, whatever its name: the camera is already on.
      throw new CameraError(describeCameraError(null), error)
    }
  }

  async _startMockCamera() {
    // ?mock=1    -> static virtual face
    // ?mock=turn -> virtual face that oscillates left/right (to test head turns)
    // ?mock=pitch-> virtual face that nods up/down.
    //
    // Pitch is a separate sweep because the fit solver's rotation pivot is
    // mathematically INVARIANT under yaw -- a pivot offset along Y is unchanged
    // by a Y rotation -- so the turn sweep cannot see a pivot error at all, no
    // matter how large. Frames are rendered from the same head.glb; see
    // headrender.html ?axis=pitch.
    const mode = new URLSearchParams(window.location.search).get('mock')
    const cb = Date.now()

    let images
    // Any other value names a sweep directory: /mock-<mode>/frame-N.png. Sweeps
    // are rendered, not fixtures, so a new axis costs a render rather than a
    // code change -- see headrender.html. Camera framing must MATCH across
    // sweeps being compared: apparent face size drives the IPD depth estimate,
    // and re-rendering one axis at a different `dist` moved measured scale 9%
    // with nothing about the model or solver changed.
    if (mode && mode !== '1') {
      // ?mockframes=<n> lets a denser turn sequence be dropped in for smoother
      // motion and finer angle steps; the repo ships 9. Frames that are missing
      // resolve to null and get filtered out rather than rejecting the whole
      // Promise.all -- asking for more frames than exist should thin the
      // sequence, not kill the mock camera outright.
      const requested = parseInt(new URLSearchParams(window.location.search).get('mockframes'), 10)
      const N = Number.isFinite(requested) ? Math.min(Math.max(requested, 2), 121) : 9
      const loaded = await Promise.all(
        Array.from({ length: N }, (_, i) => {
          const im = new Image()
          im.crossOrigin = 'anonymous'
          im.src = `/mock-${mode}/frame-${i}.png?v=${cb}`
          return im.decode().then(() => im, () => null)
        })
      )
      images = loaded.filter(Boolean)
      if (!images.length) {
        throw new Error(`mock=${mode}: no /mock-${mode}/frame-*.png could be loaded`)
      }
    } else {
      const im = new Image()
      im.crossOrigin = 'anonymous'
      im.src = `/mock-face.png?v=${cb}`
      await im.decode()
      images = [im]
    }

    const first = images[0]
    const canvas = document.createElement('canvas')
    canvas.width = first.naturalWidth || 720
    canvas.height = first.naturalHeight || 720
    const ctx = canvas.getContext('2d')

    const N = images.length
    const start = performance.now()
    const PERIOD_MS = 2600 // one full left->right->left cycle (brisk, to stress tracking)
    this._oscStart = null
    // Deterministic pose control. Without it every A/B comparison is taken at a
    // slightly different head angle, because the oscillation never stops -- which
    // is how a run comparing three occluder settings ended up silently sampling
    // three different parts of the turn and "proving" the wrong thing. Pinning a
    // frame makes before/after captures differ by exactly one variable.
    //
    // ?mockframe=<n> pins from the start; window.__mock drives it at runtime.
    const pinned = parseInt(new URLSearchParams(window.location.search).get('mockframe'), 10)
    this._mockFrame = Number.isFinite(pinned) ? Math.min(Math.max(pinned, 0), N - 1) : null

    // Which frame the mock shows while the scan runs. The middle one is frontal
    // in a symmetric sweep, which is why it is the default -- but a sweep that
    // holds a yaw while pitching has no frontal frame in its series at all, and
    // the scan will not lock on a turned face. Those sets render an extra
    // square-on frame on the end (headrender ?anchor=1) and point this at it.
    const hold = parseInt(new URLSearchParams(window.location.search).get('mockhold'), 10)
    const HOLD_FRAME = Number.isFinite(hold) ? Math.min(Math.max(hold, 0), N - 1) : (N - 1) >> 1

    const draw = () => {
      let idx = HOLD_FRAME
      // Hold front during init warm-up AND until the face scan locks; only start
      // oscillating once it has, so it never turns before calibration completes.
      const calibrating = !this._scanLocked
      const warmup = performance.now() - start < 2500
      // A pin still waits for calibration: the scan will not lock off-frontal, so
      // pinning a turned frame before it completes means the glasses never appear.
      if (this._mockFrame != null && !calibrating && !warmup) {
        idx = this._mockFrame
      } else if (N > 1 && !calibrating && !warmup) {
        if (this._oscStart == null) this._oscStart = performance.now()
        const phase = Math.sin(((performance.now() - this._oscStart) / PERIOD_MS) * Math.PI * 2) // -1..1
        idx = Math.round((phase * 0.5 + 0.5) * (N - 1))
      }
      paint(idx)
      this._mockRAF = requestAnimationFrame(draw)
    }

    // Manual frame delivery. captureStream(0) hands back a track that only
    // emits when requestFrame() is called, instead of sampling the canvas on a
    // clock. That matters because requestAnimationFrame is throttled to a crawl
    // (or stopped) whenever the page is not being painted -- a hidden or
    // backgrounded preview pane froze the video mid-calibration, the scan never
    // locked, and every probe reading came back "glasses hidden". Pushing frames
    // explicitly makes the mock independent of whether anyone is watching.
    const stream = canvas.captureStream(0)
    const track = stream.getVideoTracks()[0]
    const paint = (idx) => {
      ctx.drawImage(images[idx], 0, 0, canvas.width, canvas.height)
      track.requestFrame?.()
    }

    draw()

    window.__mock = {
      frameCount: N,
      pin: (i) => {
        this._mockFrame = i == null ? null : Math.min(Math.max(i, 0), N - 1)
        return this._mockFrame
      },
      release: () => {
        this._mockFrame = null
        this._oscStart = null
      },
      current: () => this._mockFrame,
      /**
       * Pushes `count` frames by hand, for driving the pipeline while the page
       * is throttled. MediaPipe, the pose filters and the fit solver each lag
       * the input by a few frames, so a single frame is never enough to settle.
       */
      step: (count = 1) => {
        const idx = this._mockFrame ?? ((N - 1) >> 1)
        for (let i = 0; i < count; i += 1) paint(idx)
        return idx
      },
    }

    // Reuses the manual-delivery stream created above; capturing a second one at
    // a fixed frame rate here would silently re-introduce the clock dependency.
    this.stream = stream
    this.video.srcObject = this.stream
    this.video.muted = true
    this.video.playsInline = true

    await new Promise((resolve) => {
      if (this.video.readyState >= 1 && this.video.videoWidth > 0) {
        resolve()
        return
      }
      this.video.addEventListener('loadedmetadata', () => resolve(), { once: true })
    })
    await this.video.play()
  }

  _initCamera() {
    // Vertical FOV from the video (aspect-independent ~45°).
    const vh = this.video.videoHeight || 720
    const fy = vh * 1.2
    const fovY = 2 * Math.atan(vh / (2 * fy)) * (180 / Math.PI)
    // Aspect + render size come from the DISPLAY (canvas), not the video, so the
    // glasses are never horizontally squished when the video aspect differs from
    // the window aspect. RenderLoop._syncSize keeps this in sync every frame.
    const cw = this.canvas?.clientWidth || this.video.videoWidth || 1280
    const ch = this.canvas?.clientHeight || vh || 720
    const camera = new THREE.PerspectiveCamera(fovY, cw / ch, 0.001, 1000)

    camera.position.set(0, 0, 0)
    camera.lookAt(0, 0, -1)
    this.renderLoop.renderer?.setSize(cw, ch, false)

    return camera
  }

  _checkVideoResize() {
    const width = this.video.videoWidth
    const height = this.video.videoHeight
    if (!width || !height || !this.renderLoop) {
      return
    }

    // Only rebuild the camera when the VIDEO intrinsics change; the display
    // aspect is handled continuously by RenderLoop._syncSize().
    if (this._lastVideoW === width && this._lastVideoH === height) {
      return
    }
    this._lastVideoW = width
    this._lastVideoH = height
    this.renderLoop.camera = this._initCamera()
  }

  _setLoading(message) {
    if (this.loadingEl) {
      this.loadingEl.textContent = message
      this.loadingEl.style.display = message ? 'flex' : 'none'
    }
  }

  _updateScanMessage(scanState) {
    // The face scan runs silently -- no overlay -- so the text pill stays clear
    // and the glasses simply appear once it locks.
    this._scanLocked = Boolean(scanState?.isReady)
    this.emit('scan', scanState)
    if (!this._outages.size) this._setLoading('')
  }
}
