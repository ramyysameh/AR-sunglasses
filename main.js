import { TryOnEngine } from './src/tryon/TryOnEngine.js'
import { getTryOnRuntimeConfig } from './src/config/tryOnConfig.js'
import { checkEnvironment } from './src/support/capabilities.js'
import { defaultGlassesKey, registerRuntimeGlassesConfig } from './src/config/arConfig.js'
import { toEngineModelConfig } from './src/tryon/fitMetadataAdapter.js'
import { buildRegisterModelUrl } from './src/tryon/registerModelUrl.js'
import { applyPreviewLayout } from './src/tryon/previewLayout.js'
import { fetchTryonConfig } from './src/tryon/tryonConfigRequest.js'
import { createFailureReporter } from './src/support/failureReport.js'
import { toShopperError } from './src/support/tryOnError.js'
import { pickLanguage, t, useLanguage } from './src/support/language.js'
import { createShopperControls } from './src/ui/shopperControls.js'

const video = document.getElementById('camera-feed')
const canvas = document.getElementById('overlay-canvas')
const loadingEl = document.getElementById('loading')
const container = document.getElementById('ar-container')
const params = new URLSearchParams(window.location.search)
const debugEnabled = params.get('debug') === '1'
const provider = params.get('provider') || undefined
const sku = params.get('sku') || undefined
const shop = params.get('shop') || undefined
const productId = params.get('productId') || undefined
const modelUrl = params.get('model') || undefined
const fitFile = params.get('fit') || undefined
const src = params.get('src') || undefined
const previewToken = params.get('pt') || undefined

useLanguage(pickLanguage(params.get('lang'), navigator.languages), document)
applyPreviewLayout(params, document.body)
const reportFailure = createFailureReporter({ shop, src })

let tryOnEngine = null
const controls = createShopperControls({ win: window, capture: async () => tryOnEngine?.capture() })

const REMOTE_SKU_KEY = '__remote__'

/**
 * Fetches this shop+product's fit metadata and model URL from the Shopify app
 * backend and adapts it into the engine's model-config shape. Returns the SKU
 * key to load, or null if the page names no product -- only then may callers
 * use the default SKU. Throws a GlassesUnavailableError when a named product's config
 * cannot be had, so its page never shows somebody else's glasses.
 * @returns {Promise<string | null>}
 */
async function resolveRemoteSkuKey() {
  if (!shop || !productId) {
    return null
  }

  const srcParam = src ? `&src=${encodeURIComponent(src)}` : ''
  const ptParam = previewToken ? `&pt=${encodeURIComponent(previewToken)}` : ''
  const { fitMetadata, modelUrl, sizeMultiplier, frameWidthMm } = await fetchTryonConfig(
    `/api/tryon-config?shop=${encodeURIComponent(shop)}&productId=${encodeURIComponent(productId)}${srcParam}${ptParam}`,
  )
  const engineModelConfig = toEngineModelConfig(fitMetadata, modelUrl, { sizeMultiplier, frameWidthMm })
  return registerRuntimeGlassesConfig(REMOTE_SKU_KEY, engineModelConfig)
}

/**
 * Registers a merchant's block-configured GLB with the app (which calibrates +
 * caches it) and adapts the returned fit metadata into the engine's model
 * config. Returns the SKU key to load, or null if no ?model was given or the
 * registration failed — callers fall back to the shop/product config.
 * @returns {Promise<string | null>}
 */
async function resolveBlockModelKey() {
  if (!modelUrl) {
    return null
  }

  try {
    const response = await fetch(buildRegisterModelUrl(modelUrl, shop))
    if (!response.ok) {
      throw new Error(`register-model request failed with status ${response.status}`)
    }

    const { fitMetadata, modelUrl: servedUrl, sizeMultiplier, frameWidthMm } = await response.json()
    const isValidPayload = Boolean(servedUrl) &&
      fitMetadata &&
      typeof fitMetadata === 'object' &&
      Number.isFinite(fitMetadata.frameWidthMeters) &&
      fitMetadata.bridgeAnchor &&
      fitMetadata.leftHinge &&
      fitMetadata.rightHinge

    if (!isValidPayload) {
      throw new Error('invalid register-model payload')
    }

    const engineModelConfig = toEngineModelConfig(fitMetadata, servedUrl, { sizeMultiplier, frameWidthMm })
    return registerRuntimeGlassesConfig(REMOTE_SKU_KEY, engineModelConfig)
  } catch (error) {
    console.warn('Falling back — could not register block model:', error)
    return null
  }
}

/**
 * Loads a fit-metadata JSON produced by scripts/calibrate-local.mjs straight
 * from the dev server's public/ directory, bypassing the Shopify app entirely.
 *
 * This exists so the calibration pipeline can be evaluated on a real face with
 * no app deploy, no database and no upload: the JSON holds exactly what
 * saveCalibratedModel would have persisted, so what renders here is what a
 * merchant upload would render. Point ?fit= at the -auto or -hand variant of
 * the same model to A/B the estimator against hand-placed anchors.
 *
 * @returns {Promise<string | null>}
 */
async function resolveLocalFitKey() {
  // DEV ONLY. `fit` names a URL whose contents become the model config,
  // including the GLB the engine then loads -- with none of the origin
  // validation the ?model= path gets from assertAllowedGlbUrl server-side. In
  // production that is an open redirect into a merchant's try-on, so Vite must
  // dead-code-eliminate this whole branch from the bundle. Verify after any
  // change: `npm run build && grep -c resolveLocalFitKey dist/assets/*.js`
  // must find nothing.
  if (!import.meta.env.DEV || !fitFile) {
    return null
  }

  try {
    const response = await fetch(fitFile)
    if (!response.ok) {
      throw new Error(`fit file request failed with status ${response.status}`)
    }

    const { fitMetadata, modelUrl: servedUrl } = await response.json()
    const isValidPayload = Boolean(servedUrl) &&
      fitMetadata &&
      typeof fitMetadata === 'object' &&
      Number.isFinite(fitMetadata.frameWidthMeters) &&
      fitMetadata.bridgeAnchor &&
      fitMetadata.leftHinge &&
      fitMetadata.rightHinge

    if (!isValidPayload) {
      throw new Error('invalid fit file payload')
    }

    console.info(
      `[fit] ${fitFile} source=${fitMetadata.provenance?.source} ` +
      `frameWidth=${(fitMetadata.frameWidthMeters * 1000).toFixed(1)}mm`,
      fitMetadata.provenance?.anchorSources ?? {},
    )
    const engineModelConfig = toEngineModelConfig(fitMetadata, servedUrl)
    return registerRuntimeGlassesConfig(REMOTE_SKU_KEY, engineModelConfig)
  } catch (error) {
    console.warn('Falling back — could not load local fit file:', error)
    return null
  }
}

/**
 * @param {string} message
 * @param {{ isError?: boolean, onRetry?: (() => void) | null }} [options]
 */
function setLoading(message, { isError = false, onRetry = null } = {}) {
  if (!loadingEl) {
    return
  }

  loadingEl.textContent = t(message)
  loadingEl.classList.toggle('is-error', isError)
  loadingEl.style.display = message ? 'flex' : 'none'

  if (onRetry) {
    const retryBtn = document.createElement('button')
    retryBtn.type = 'button'
    retryBtn.className = 'retry-btn'
    retryBtn.textContent = t('Try again')
    retryBtn.addEventListener('click', onRetry, { once: true })
    loadingEl.appendChild(retryBtn)
  }
}

async function resolveSkuKey() {
  const remoteSkuKey = (await resolveLocalFitKey())
    ?? (await resolveBlockModelKey())
    ?? (await resolveRemoteSkuKey())
  return remoteSkuKey ?? sku ?? defaultGlassesKey
}

async function startEngine() {
  const skuKey = resolveSkuKey()
  // The provider awaits this and reports a failure. A refusal can land before
  // the provider's code has even loaded; that must not count as unhandled.
  skuKey.catch(() => {})

  const runtimeConfig = getTryOnRuntimeConfig({
    provider,
    // Unresolved on purpose: /api/tryon-config takes 1-4 s, and only the
    // glasses download needs its answer. The provider starts the camera and
    // face tracker meanwhile -- see MediaPipeThreeProvider.init.
    defaultSkuKey: skuKey,
    video,
    canvas,
    loadingEl,
    debugEnabled,
  })

  setLoading('Preparing your try‑on…')
  tryOnEngine = new TryOnEngine()
  // Went wrong after it was running, and could not be put right by itself.
  tryOnEngine.on('failed', ({ error }) => { showFailure(error) })
  tryOnEngine.on('recovered', ({ part }) => { reportFailure(`recovered-${part}`) })
  tryOnEngine.on('ready', ({ provider: activeProvider }) => {
    container.dataset.provider = activeProvider
  })

  await tryOnEngine.init(container, runtimeConfig)
  await tryOnEngine.start()
  setLoading('')
  controls.show()
}

/** Tells the shopper what went wrong, with "Try again" where that can help. */
async function showFailure(cause) {
  console.error('AR try-on failed:', cause)
  controls.hide()
  const { message, reason, recoverable } = toShopperError(cause)
  reportFailure(reason)
  // Tear down a partial session before a retry, unless only the camera failed
  // (the provider has released that already).
  if (!recoverable || !tryOnEngine?.canResume) {
    await tryOnEngine?.destroy?.().catch(() => {})
    tryOnEngine = null
  }

  setLoading(message, {
    isError: true,
    onRetry: recoverable
      ? () => {
          setLoading('Preparing your try‑on…')
          main()
        }
      : null,
  })
}

async function main() {
  const environment = checkEnvironment()
  if (!environment.ok) {
    reportFailure(environment.reason)
    setLoading(environment.message ?? 'This device can’t run the try-on.', { isError: true })
    return
  }

  try {
    if (tryOnEngine) {
      // Only the camera was missing last time; everything else is still ready.
      await tryOnEngine.resume()
      await tryOnEngine.start()
      setLoading('')
      controls.show()
    } else {
      await startEngine()
    }
  } catch (error) {
    await showFailure(error)
  }
}

window.addEventListener('beforeunload', () => {
  tryOnEngine?.destroy?.()
})

main()
