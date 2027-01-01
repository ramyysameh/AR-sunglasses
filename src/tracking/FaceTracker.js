/**
 * MediaPipe FaceLandmarker wrapper that returns the raw per-frame result for the AR pipeline.
 */
import { FaceLandmarker } from '@mediapipe/tasks-vision'
import { TryOnError, graphicsError } from '../support/tryOnError.js'
import { whenVisible } from '../support/whenVisible.js'
import { trackerFiles } from './trackerFiles.js'

// Some phones start the GPU tracker without an error, but it never sees the
// camera picture: "no face" forever, or landmarks far outside the picture. The
// shopper then gets a camera with no glasses and no message. After this much
// video without a single face, a CPU tracker fed plain pixels is loaded beside
// it, and takes over only if it finds a face the GPU tracker does not.
const BLIND_AFTER_MS = 2500
// One frame can count for at most this much, so a hidden tab is not "blind".
const MAX_BLIND_STEP_MS = 500
// Frames in a row only the CPU tracker sees a face, before it takes over.
const TAKEOVER_FRAMES = 5
const COPY_MAX_SIDE = 640

// Waits before each try at replacing a tracker whose graphics were taken away.
const RESTART_DELAYS_MS = [0, 1000, 3000]
// Replacements per session. A phone that keeps taking them away is out of memory.
const MAX_RESTARTS = 4

// Windows turns the GPU tracker's programs into Direct3D ones on their first run,
// with the page frozen: 6-9 s on a laptop, where the CPU tracker answers in 0.2 s.
// The CPU one is less smooth afterwards (43 ms a frame against 19-30).
const gpuStartsSlowly = () => typeof navigator !== 'undefined' && /Windows/.test(navigator.userAgent)

const NO_FACE = Object.freeze({ faceLandmarks: [], facialTransformationMatrixes: [] })

/**
 * The canvas MediaPipe draws on, chosen as MediaPipe itself would (Safari
 * before 17 cannot do WebGL off the page). It is made here only so that we can
 * hear when the browser takes its graphics context away: MediaPipe does not
 * notice, and just reports "no face" from then on.
 */
function createTrackerCanvas() {
  if (typeof OffscreenCanvas !== 'undefined') {
    const agent = navigator.userAgent
    const safari = agent.includes('Safari') && !agent.includes('Chrome')
    if (!safari || Number(agent.match(/Version\/(\d+).*Safari/)?.[1]) >= 17) return new OffscreenCanvas(1, 1)
  }
  return typeof document === 'undefined' ? undefined : document.createElement('canvas')
}

/** Whether the first face is somewhere a face in the picture could be. */
function hasUsableFace(result) {
  const landmarks = result?.faceLandmarks?.[0]
  if (!landmarks) return false
  let min = Infinity
  let max = -Infinity
  for (const { x, y } of landmarks) {
    // A face partly out of the picture reaches past 0..1; it is not whole
    // pictures away.
    if (!(x > -2 && x < 3 && y > -2 && y < 3)) return false
    min = Math.min(min, x)
    max = Math.max(max, x)
  }
  // Every point in one spot is a blank readback, not a face.
  return landmarks.length === 0 || max - min > 0.005
}

/**
 * Copies video frames to plain pixels through a software 2D canvas, which avoids
 * the direct camera-to-WebGL upload that fails on those phones.
 * @returns {(video: HTMLVideoElement) => ImageData}
 */
function createFrameCopier() {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { willReadFrequently: true })
  return (video) => {
    const scale = Math.min(1, COPY_MAX_SIDE / Math.max(video.videoWidth, video.videoHeight))
    const width = Math.max(1, Math.round(video.videoWidth * scale))
    const height = Math.max(1, Math.round(video.videoHeight * scale))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    context.drawImage(video, 0, 0, width, height)
    return context.getImageData(0, 0, width, height)
  }
}

/** Runs a tracker once on a blank picture. */
function runOnce(landmarker, delegate) {
  const blank = document.createElement('canvas')
  blank.width = blank.height = 256
  const context = blank.getContext('2d')
  context.fillRect(0, 0, 256, 256)
  // Timestamps must keep increasing, so stay behind any camera frame.
  landmarker?.detectForVideo(delegate === 'CPU' ? context.getImageData(0, 0, 256, 256) : blank, performance.now() - 1)
}

/** Closing a tracker without a graphics context may throw; it is gone either way. */
function closeQuietly(landmarker) {
  try {
    landmarker?.close?.()
  } catch (error) {
    console.warn('Face tracker did not close cleanly:', error)
  }
}

export class FaceTracker {
  /**
   * @param {object} [options]
   * @param {{ load: () => Promise<{ fileset: object, model: Uint8Array }> }} [options.files]
   * @param {(video: HTMLVideoElement) => ImageData} [options.copyFrame]
   * @param {() => void} [options.onInterrupted] its graphics were taken away; it is being replaced
   * @param {() => void} [options.onRecovered] the replacement is running
   * @param {(error: TryOnError) => void} [options.onFailed] it could not be replaced
   */
  constructor(options = {}) {
    this._files = options.files ?? trackerFiles
    this._on = options
    this.faceLandmarker = null
    this.lastVideoTime = null
    this.lastResult = null
    this.lastDetectionWasFresh = false
    this.lastDetectionTimestamp = null
    this.frameIntervalMs = 1000 / 30
    this.delegate = 'GPU'
    this._copyFrame = options.copyFrame ?? null
    this._disposed = false
    this._gpuWorks = false
    this._blindMs = 0
    this._backup = null
    this._backupRequested = false
    this._backupOnlyFrames = 0
    this._restarts = 0
  }

  async init() {
    try {
      if (gpuStartsSlowly()) {
        this.delegate = 'CPU'
        this._copyFrame ??= createFrameCopier()
      }
      this.faceLandmarker = await this._createLandmarker(this.delegate)
    } catch (error) {
      // Files that did not arrive have a message of their own.
      throw error instanceof TryOnError ? error : graphicsError(error)
    }
    return this
  }

  /**
   * Swaps a tracker that was started on the CPU for quickness for the smoother
   * GPU one. Its first run freezes the page, so that happens only while the
   * try-on is closed. Whatever goes wrong, the CPU tracker carries on.
   * @param {() => boolean} stillClosed
   */
  async upgrade(stillClosed) {
    if (this.delegate !== 'CPU' || this._disposed || !stillClosed()) return
    let gpu
    try {
      gpu = await this._createLandmarker('GPU')
      if (this._disposed || !stillClosed()) {
        closeQuietly(gpu)
        return
      }
      runOnce(gpu, 'GPU')
    } catch (error) {
      console.warn('Staying on the CPU face tracker:', error)
      closeQuietly(gpu)
      return
    }
    closeQuietly(this.faceLandmarker)
    this.faceLandmarker = gpu
    this.delegate = 'GPU'
  }

  async _createLandmarker(delegate) {
    const { fileset, model } = await this._files.load()
    const canvas = createTrackerCanvas()
    const landmarker = await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: model, delegate },
      canvas,
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: true,
    })
    canvas?.addEventListener('webglcontextlost', () => this._contextLost(landmarker))
    return landmarker
  }

  _contextLost(landmarker) {
    if (this._disposed) return
    if (landmarker === this._backup) this._closeBackup()
    else if (landmarker === this.faceLandmarker) this._restart()
  }

  /** Replaces a tracker whose graphics context is gone. Until then there is no face. */
  async _restart() {
    const lost = this.faceLandmarker
    this.faceLandmarker = null
    this.lastResult = null
    this.lastVideoTime = null
    this._closeBackup()
    closeQuietly(lost)
    this._on.onInterrupted?.()
    this._restarts += 1

    let cause = new Error('the browser keeps taking the graphics away')
    if (this._restarts <= MAX_RESTARTS) {
      for (const delay of RESTART_DELAYS_MS) {
        await new Promise((resolve) => setTimeout(resolve, delay))
        await whenVisible()
        if (this._disposed) return
        try {
          const landmarker = await this._createLandmarker(this.delegate)
          if (this._disposed) {
            closeQuietly(landmarker)
            return
          }
          this.faceLandmarker = landmarker
          this._gpuWorks = false
          this._blindMs = 0
          this._on.onRecovered?.()
          return
        } catch (error) {
          console.warn('Face tracker could not be restarted:', error)
          cause = error
        }
      }
    }
    if (this._disposed) return
    this._on.onFailed?.(new TryOnError('tracker-lost', 'The try-on was interrupted. Please try again.', { cause }))
  }

  /** Loads the CPU tracker beside the GPU one. A failure leaves things as they were. */
  async _loadBackup() {
    this._backupRequested = true
    try {
      const backup = await this._createLandmarker('CPU')
      if (this._disposed || this._gpuWorks) {
        backup.close()
        this._backupRequested = false
        return
      }
      this._copyFrame ??= createFrameCopier()
      this._backup = backup
    } catch (error) {
      console.warn('CPU face tracker unavailable:', error)
    }
  }

  _closeBackup() {
    if (!this._backup) return
    closeQuietly(this._backup)
    this._backup = null
    this._backupRequested = false
    this._backupOnlyFrames = 0
  }

  _detectFrame(videoElement, timestamp) {
    if (this.delegate === 'CPU') {
      return this.faceLandmarker.detectForVideo(this._copyFrame(videoElement), timestamp)
    }

    let result = NO_FACE
    try {
      const detected = this.faceLandmarker.detectForVideo(videoElement, timestamp)
      if (hasUsableFace(detected)) {
        this._gpuWorks = true
        this._blindMs = 0
        this._closeBackup()
        return detected
      }
    } catch (error) {
      if (this._gpuWorks || this._blindMs === 0) console.warn('GPU face tracker failed:', error)
      this._gpuWorks = false
    }
    // It has seen a face on this phone, so there is simply no face right now.
    if (this._gpuWorks) return result

    if (this.lastDetectionTimestamp != null) {
      this._blindMs += Math.min(MAX_BLIND_STEP_MS, Math.max(0, timestamp - this.lastDetectionTimestamp))
    }
    if (this._blindMs >= BLIND_AFTER_MS && !this._backupRequested) this._loadBackup()

    if (this._backup) {
      const copied = this._backup.detectForVideo(this._copyFrame(videoElement), timestamp)
      this._backupOnlyFrames = hasUsableFace(copied) ? this._backupOnlyFrames + 1 : 0
      if (this._backupOnlyFrames >= TAKEOVER_FRAMES) {
        console.warn('GPU face tracker cannot see the camera; using the CPU tracker')
        const gpu = this.faceLandmarker
        this.faceLandmarker = this._backup
        this._backup = null
        this.delegate = 'CPU'
        gpu.close()
        result = copied
      }
    }
    return result
  }

  /**
   * Runs the tracker once on a blank picture. The first run is where MediaPipe
   * compiles its GPU programs, which blocks for seconds (3.5 s in Chrome on
   * Windows). Done while the try-on loads, that wait is over before the shopper
   * opens it. Only a head start: if it fails, the first camera frame does it.
   */
  warmUp() {
    try {
      runOnce(this.faceLandmarker, this.delegate)
    } catch (error) {
      console.warn('Face tracker warm-up skipped:', error)
    }
  }

  detect(videoElement, timestamp = performance.now()) {
    if (!this.faceLandmarker || !videoElement || videoElement.readyState < 2) {
      return null
    }

    const videoTime = Number(videoElement.currentTime)
    if (Number.isFinite(videoTime) && videoTime === this.lastVideoTime) {
      this.lastDetectionWasFresh = false
      return this.lastResult
    }

    this.lastResult = this._detectFrame(videoElement, timestamp)
    if (this.lastDetectionTimestamp != null) {
      const observedInterval = timestamp - this.lastDetectionTimestamp
      if (observedInterval >= 8 && observedInterval <= 100) {
        this.frameIntervalMs += (observedInterval - this.frameIntervalMs) * 0.2
      }
    }
    this.lastDetectionTimestamp = timestamp
    this.lastVideoTime = Number.isFinite(videoTime) ? videoTime : null
    this.lastDetectionWasFresh = true
    return this.lastResult
  }

  dispose() {
    this._disposed = true
    this._closeBackup()
    this.faceLandmarker?.close?.()
    this.faceLandmarker = null
    this.lastVideoTime = null
    this.lastResult = null
    this.lastDetectionWasFresh = false
    this.lastDetectionTimestamp = null
    this.frameIntervalMs = 1000 / 30
  }
}
