/**
 * MediaPipe FaceLandmarker wrapper that returns the raw per-frame result for the AR pipeline.
 */
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision'
import { fetchBytes } from '../support/fetchBytes.js'

/**
 * A one-chunk stream over bytes that may still be downloading. A failed
 * download errors the stream, so it surfaces from MediaPipe's own read.
 * @param {Promise<ArrayBuffer>} bytes
 */
function readerFor(bytes) {
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(new Uint8Array(await bytes))
      controller.close()
    },
  }).getReader()
}

const DEFAULT_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'
const DEFAULT_WASM_ROOT = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm'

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

const NO_FACE = Object.freeze({ faceLandmarks: [], facialTransformationMatrixes: [] })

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

export class FaceTracker {
  constructor(options = {}) {
    this.modelAssetPath = options.modelAssetPath ?? DEFAULT_MODEL_URL
    this.wasmRoot = options.wasmRoot ?? DEFAULT_WASM_ROOT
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
  }

  async init() {
    this.faceLandmarker = await this._createLandmarker('GPU')
    return this
  }

  async _createLandmarker(delegate) {
    // Given a modelAssetPath, MediaPipe only requests the model (~3.8 MB) once
    // it has downloaded and compiled its WASM runtime (~3 MB), so the two
    // largest downloads in the try-on ran back to back. Start the model now and
    // hand MediaPipe a reader that waits on it: the WASM still loads exactly as
    // before, but by the time MediaPipe asks for the model it is in flight or done.
    const modelAssetBuffer = readerFor(fetchBytes(this.modelAssetPath, 'face tracker model'))
    const filesetResolver = await FilesetResolver.forVisionTasks(this.wasmRoot)

    return FaceLandmarker.createFromOptions(filesetResolver, {
      baseOptions: {
        modelAssetBuffer,
        delegate,
      },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: true,
    })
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
    this._backup.close()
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
      const blank = document.createElement('canvas')
      blank.width = blank.height = 256
      blank.getContext('2d').fillRect(0, 0, 256, 256)
      // Timestamps must keep increasing, so stay behind any camera frame.
      this.faceLandmarker?.detectForVideo(blank, performance.now() - 1)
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
