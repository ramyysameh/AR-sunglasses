/**
 * The face tracker's own files: its WASM runtime (loader + binary) and the face
 * model. Served by this app, from public/tracker/, so the try-on does not hang
 * on two other companies' servers; those stay as a last resort.
 *
 * They are downloaded here rather than by MediaPipe, which has no time limit
 * and no second try: one stalled request used to leave the shopper on the
 * loading screen for good.
 */
import { FilesetResolver } from '@mediapipe/tasks-vision'
import { readBytes, requestWithRetry } from '../support/requestWithRetry.js'
import { TryOnError } from '../support/tryOnError.js'

// Must be the installed @mediapipe/tasks-vision version. After upgrading it,
// copy its wasm/vision_wasm_internal.{js,wasm} to public/tracker/<version>/, run
// scripts/prepare-tracker-files.mjs and change this; trackerFiles.test.js checks it all.
export const TRACKER_VERSION = '0.10.35'

const OWN_ROOT = `${import.meta.env?.BASE_URL ?? '/'}tracker/${TRACKER_VERSION}`
const PUBLIC_WASM_ROOT = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TRACKER_VERSION}/wasm`
const PUBLIC_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'

// The .br copy arrives unpacked only from a host that sends it as Brotli
// (apps/shopify-app/vercel.json). Anywhere else the plain copy is next in line.
async function readWasm(response, heard) {
  const bytes = await readBytes(response, heard)
  if (String(new Uint8Array(bytes, 0, 4)) !== '0,97,115,109') throw new Error('not a WebAssembly file')
  return bytes
}

function download(what, urls, read = readBytes) {
  return requestWithRetry(urls, {
    what: `face tracker ${what}`,
    read,
    // Silence, not total time: ~6 MB may take a minute on a slow phone.
    silenceMs: 10_000,
    lastStartMs: 30_000,
  })
}

async function loadAll() {
  const simd = await FilesetResolver.isSimdSupported()
  // Phones from before about 2021 need the slower build. Too few to host it for.
  const wasmUrls = (extension, first = extension) => (simd
    ? [`${OWN_ROOT}/vision_wasm_internal.${first}`, `${OWN_ROOT}/vision_wasm_internal.${extension}`, `${PUBLIC_WASM_ROOT}/vision_wasm_internal.${extension}`]
    : Array(3).fill(`${PUBLIC_WASM_ROOT}/vision_wasm_nosimd_internal.${extension}`))
  // Google's model without the expression part, which we never switch on.
  const ownModel = `${OWN_ROOT}/face_tracker.task`

  const [loader, binary, model] = await Promise.all([
    download('loader', wasmUrls('js')),
    download('runtime', wasmUrls('wasm', 'wasm.br'), readWasm),
    download('model', [ownModel, ownModel, PUBLIC_MODEL_URL]),
  ])
  const urlFor = (bytes, type) => URL.createObjectURL(new Blob([bytes], { type }))
  return {
    fileset: {
      wasmLoaderPath: urlFor(loader, 'text/javascript'),
      wasmBinaryPath: urlFor(binary, 'application/wasm'),
    },
    model: new Uint8Array(model),
  }
}

/** Downloads the files on first use and keeps them, for trackers started later. */
export function createTrackerFiles() {
  let loading = null
  return {
    /** @returns {Promise<{ fileset: { wasmLoaderPath: string, wasmBinaryPath: string }, model: Uint8Array }>} */
    load() {
      loading ??= loadAll().catch((cause) => {
        loading = null
        throw new TryOnError(
          'tracker-download',
          'The try-on couldn’t finish loading. Check your internet connection, then try again.',
          { cause },
        )
      })
      return loading
    },
  }
}

export const trackerFiles = createTrackerFiles()
