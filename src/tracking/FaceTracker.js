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
  }

  async init() {
    // Given a modelAssetPath, MediaPipe only requests the model (~3.8 MB) once
    // it has downloaded and compiled its WASM runtime (~3 MB), so the two
    // largest downloads in the try-on ran back to back. Start the model now and
    // hand MediaPipe a reader that waits on it: the WASM still loads exactly as
    // before, but by the time MediaPipe asks for the model it is in flight or done.
    const modelAssetBuffer = readerFor(fetchBytes(this.modelAssetPath, 'face tracker model'))
    const filesetResolver = await FilesetResolver.forVisionTasks(this.wasmRoot)

    this.faceLandmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
      baseOptions: {
        modelAssetBuffer,
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: true,
    })

    return this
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

    this.lastResult = this.faceLandmarker.detectForVideo(videoElement, timestamp)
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
    this.faceLandmarker?.close?.()
    this.faceLandmarker = null
    this.lastVideoTime = null
    this.lastResult = null
    this.lastDetectionWasFresh = false
    this.lastDetectionTimestamp = null
    this.frameIntervalMs = 1000 / 30
  }
}
