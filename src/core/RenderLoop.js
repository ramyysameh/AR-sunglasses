/**
 * Main AR render loop that fuses face tracking, pose filtering, occlusion, and Three.js rendering.
 */
import * as THREE from 'three'
import { TEMPLE_BEHIND_EAR_KEEP_M, TEMPLE_CURL_RAD, TEMPLE_CUT_BEHIND_EAR_M, applyCurl, applyNearArmClip, applyOffset, applySplay, nearArmSide, buildHinges, resolveTempleClearance, solveSplay } from '../models/templeHinge.js'
import { EAR_LANDMARKS, EYE_LANDMARKS, NOSE_LANDMARK, headFrame } from '../occlusion/headFrame.js'
import { halfWidthAt, toWorldPositions } from '../occlusion/headWidth.js'
import { SHELL_INDEX_START } from '../occlusion/FaceOccluder.js'
import { scaleMultiplier, xOffset, yOffset, zOffset, rotOffsetX, rotOffsetY, rotOffsetZ, trackingSmoothness } from '../config/poseConfig.js'
import { FitCalibrator } from '../fit/FitCalibrator.js'
import { LocalFaceScanner } from '../fit/LocalFaceScanner.js'
import { FaceFitSolver, repinSaddle } from '../fit/FaceFitSolver.js'
import { coverNDC } from '../fit/coverMap.js'
import { resolveGlassesScaleMultiplier, resolveModelSizeMultiplier } from './glassesScale.js'
import { createLensEnvironment } from './lensEnvironment.js'
import { resolveLensReflectionConfig, resolveEnvironmentName} from './lensReflection.js'
import { resolveFrameReflectionConfig } from './frameReflection.js'
import { ContactShadow, resolveContactShadowConfig } from './contactShadow.js'
import { LensFilterLayer } from './lensFilter.js'
import { LensSeeThrough, resolveSeeThrough } from './lensSeeThrough.js'
import { LightEstimateSmoother, estimateCameraLight, resolveLightEstimateEnabled } from './cameraLightEstimate.js'
import { OcclusionProbe, compositeFrame, evaluate } from '../debug/occlusionProbe.js'
import { PoseInterpolator } from '../tracking/PoseInterpolator.js'
import { ProfileGuard, resolveProfileGuardEnabled } from '../tracking/profileGuard.js'
import { intrinsicsFromFov } from '../tracking/headPoseSolver.js'

const TRACK_LOSS_RESET_MS = 180
// How long a detection miss keeps the last drawn pose (~4 frames at 30 fps).
// Under TRACK_LOSS_RESET_MS, so a real loss still hides and then resets.
const TRACK_DROPOUT_HOLD_MS = 140
// Room-light sampling: a 32x18 thumbnail of the camera image, four times a
// second. The estimate is smoothed over ~1.2 s anyway, so sampling every frame
// would only spend readback time on numbers the smoother throws away.
const LIGHT_SAMPLE_W = 32
const LIGHT_SAMPLE_H = 18
const LIGHT_SAMPLE_INTERVAL_MS = 250
// Bounded translation lead to compensate camera + detector + filter latency.
// Time-based rather than "frames ahead" so behavior is stable across 30/60 Hz.
const POSITION_LEAD_MS = 60
const MAX_PREDICTION_SPEED = 1.2
const MAX_POSITION_LEAD_M = 0.035
// Rotation lead (ms) to cancel capture->detect->render latency during turns.
const ROT_LEAD_MS = 75
const MAX_ROT_LEAD_FRAMES = 1
const FALLBACK_FACE_DEPTH = -0.78
const NEAREST_DISPLAY_DEPTH = -0.62
// How many frontal samples the running size estimate averages over. Capped so it
// remains a long moving average and can still follow a genuine change of face.
const FRONTAL_SCALE_SAMPLES = 120
// Beyond this yaw the face mesh is too foreshortened to measure head width from.
const SPLAY_MEASURE_YAW_DEG = 12
// Sanity bounds on the measured head half-width, guarding against acting on an
// occluder that has not been populated yet.
const MIN_PLAUSIBLE_HEAD_HALF_M = 0.05
const MAX_PLAUSIBLE_HEAD_HALF_M = 0.13
// Frontal samples the head-width estimate averages over before the arms are
// opened, and how far that average must move to justify re-solving.
const HEAD_WIDTH_SAMPLES = 90
const HEAD_WIDTH_RESOLVE_M = 0.004
/** Re-solve once glasses scale drifts by 1%; roughly half a degree of splay. */
const SPLAY_SCALE_RESOLVE = 0.01
/**
 * Samples required before the resolve latch is set, so the mean has settled
 * before the solve stops being revisited. The SOLVE itself runs on every
 * qualifying frame regardless -- gating the solve on this count instead meant
 * a head that was near-frontal for only a few frames before turning away
 * never got splay or curl at all.
 */
const HEAD_WIDTH_MIN_SAMPLES = 10

// Longest wait for the browser to compile the glasses' programs by itself.
const COMPILE_WAIT_MS = 8000

export class RenderLoop {
  constructor(options = {}) {
    this.canvas = options.canvas ?? null
    this.video = options.video ?? null
    this.renderer = null
    this.scene = null
    this.camera = null
    this.running = false
    this.rafId = null
    this.faceTracker = null
    this.landmarkProcessor = null
    this.positionFilter = options.positionFilter ?? null
    this.rotationFilter = options.rotationFilter ?? null
    this.fitCalibrator = options.fitCalibrator ?? new FitCalibrator()
    this.localFaceScanner = options.localFaceScanner ?? new LocalFaceScanner()
    this.faceFitSolver = options.faceFitSolver ?? new FaceFitSolver()
    this.onScanStateChange = options.onScanStateChange ?? null
    this.modelConfig = options.modelConfig ?? null
    this.glassesRoot = null
    this.faceOccluder = null
    this.contactShadow = null
    this.hud = null
    this.lastWidth = 0
    this.lastHeight = 0
    this.filterSettings = {
      positionMinCutoff: 1.0,
      positionBeta: 0.007,
      rotationMinCutoff: 0.5,
      rotationBeta: 0.05,
    }
    this.lastHeadQuaternion = new THREE.Quaternion()
    this.lastHeadPosition = new THREE.Vector3()
    this.lastScaleFactor = 1
    this.lastTempleSpan = 0
    this.lastFitScale = 1
    this.lastNoseBridgeZ = 0
    this.prevFilteredPos = null
    this.predictionDelta = 0
    this.lastTrackingTimestamp = null
    this.filtersNeedReset = false
    this.lastRawPosition = null
    this.lastRawQuat = null
    this.lastRawTimestamp = null
    this.lastGoodTransform = null
    this.lowQualityFrames = 0
    this.smoothedScale = null
    this.smoothedDepth = null
    this._frontalScaleMean = null
    this._frontalScaleCount = 0
    this.lastPredictionTimestamp = null
    this.poseInterpolator = new PoseInterpolator()
    // Fades the glasses out near profile and as the face leaves the frame, where
    // the landmarks stop being trustworthy and any pose drawn from them floats
    // off the face (profileGuard.js). Off by default; ?profileguard=1 turns it on.
    this.profileGuard = options.profileGuard ?? (
      resolveProfileGuardEnabled(typeof window !== 'undefined' ? window.location.search : '') ? new ProfileGuard() : null
    )
    this.guardOpacity = 1
    this.occlusionEnabled = true
    // A real shadow map of the frame on the face mesh now (contactShadow.js);
    // the old flat disc read as a grey blob on the nose. ?shadow=0 turns it off,
    // and the debug HUD toggle flips this at runtime.
    this.contactShadowConfig = resolveContactShadowConfig(
      typeof window !== 'undefined' ? window.location.search : '',
    )
    this.contactShadowEnabled = this.contactShadowConfig.enabled
    this.lightEstimateEnabled = resolveLightEstimateEnabled(
      typeof window !== 'undefined' ? window.location.search : '',
    )
    this.lightSmoother = new LightEstimateSmoother()
    this.lastLightSampleTime = -Infinity
    this.ambientLight = null
    this.lightEstimate = null
    /** @type {Map<import('three').Material, number>} authored env intensity per glasses material */
    this._baseEnvIntensity = new Map()
    this.filterMode = 'still'
    this.motionLevel = 0
    this.lastScanStateKey = ''
    // Read here rather than in init(): setGlassesRoot/setFaceOccluder can run
    // before init, and a flag set later would leave both of them early-returning
    // with nothing ever installing the probe.
    this.probeEnabled = typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('probe') === '1'
    this._probe = null
  }

  async init() {
    // preserveDrawingBuffer stays OFF: on iOS it makes the alpha canvas render
    // as solid green (uninitialized GPU buffer). The occlusion probe reads an
    // offscreen render target instead of the canvas, so pixel verification does
    // not need it -- see src/debug/occlusionProbe.js.
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: true,
      antialias: true,
    })

    this.renderer.setClearColor(0x000000, 0)
    // The near temple is cut at the ear plane rather than occluded there; see
    // applyNearArmClip.
    this.renderer.localClippingEnabled = true
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    // AgX matches Blender's default view transform, so the frame reads with the
    // same richness/contrast as in Blender (ACES was washing it out lighter).
    this.renderer.toneMapping = THREE.AgXToneMapping ?? THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.0
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio ?? 1, 2))

    // Reflections. Ambient light casts no specular, so a glossy surface has
    // nothing to bounce; this env map is the thing being reflected. Assigned
    // per-material (never scene.environment) so lens and frame can be tuned to
    // very different strengths: the lens reads as glass, the frame only picks up
    // a restrained edge highlight. See frameReflection.js for why the frame is
    // no longer excluded outright, and ?framerefl=0 to put it back.
    this.lensReflection = resolveLensReflectionConfig(window.location.search)
    this.frameReflection = resolveFrameReflectionConfig(window.location.search)
    this.lensEnvironment = createLensEnvironment(this.renderer, {
      environment: resolveEnvironmentName(window.location.search),
      sunAzimuthDeg: this.lensReflection.sunAzimuthDeg,
      sunElevationDeg: this.lensReflection.sunElevationDeg,
    })
    this.lensEnvMap = this.lensEnvironment.texture
    this._watchGraphics()

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(48, 1, 0.01, 100)
    
    this.camera._pixelWidth = this.canvas?.clientWidth ?? 640
    this.camera._pixelHeight = this.canvas?.clientHeight ?? 480

    this.camera.position.set(0, 0, 0)
    this.camera.lookAt(0, 0, -1)

    // Ambient-only DIRECT lighting: the directionals stay at 0 intensity. They are
    // what produced the hard white streak sliding across the frame as the head
    // turned, and nothing here re-enables them.
    //
    // AmbientLight contributes zero specular, which is why an authored-glossy
    // frame used to render exactly like a matte one. Specular now comes from the
    // per-material env map (frameReflection.js) instead of a directional: an env
    // reflection is broad and prefiltered, so it reads as sheen along the bevels
    // rather than a single travelling hotspot.
    const ambient = new THREE.AmbientLight(0xffffff, 1.0)
    this.ambientLight = ambient
    const key = new THREE.DirectionalLight(0xffffff, 0)
    key.position.set(0.45, 1.1, 1.8)
    const fill = new THREE.DirectionalLight(0xffffff, 0)
    fill.position.set(-1.1, 0.15, 1.2)
    const rim = new THREE.DirectionalLight(0xcfe6ff, 0)
    rim.position.set(0, 0.2, -1)

    this.scene.add(ambient, key, fill, rim)

    this._syncSize()
    this._installProbe()

    return this
  }

  /**
   * Must run after the renderer is created: three.js listens for the same event,
   * and has to have set its own state up again first.
   */
  _watchGraphics() {
    this._onGraphicsRestored = () => this.lensEnvironment?.redraw()
    this.canvas.addEventListener('webglcontextrestored', this._onGraphicsRestored)
  }

  setFilters(positionFilter, rotationFilter) {
    this.positionFilter = positionFilter
    this.rotationFilter = rotationFilter
  }

  setGlassesRoot(glassesRoot) {
    if (this.glassesRoot && this.scene) {
      this.scene.remove(this.glassesRoot)
    }

    this.glassesRoot = glassesRoot
    // Each arm gets a pivot at its own hinge so it can be opened rigidly. Built
    // per model: a new model needs new pivots, and the old ones went with it.
    this._hinges = glassesRoot ? buildHinges(glassesRoot) : null

    // The head's width survives a frame swap; the SOLVE does not. Without this
    // the resolve latch below never releases -- it used to release by accident,
    // because the old vertex measurement moved 22 mm between models and always
    // blew past HEAD_WIDTH_RESOLVE_M. At 0.8 mm of spread it no longer does, and
    // the new frame would keep its authored, unopened, uncurled arms all session.
    this._splayForWidth = null
    this._splayForScale = null

    if (this.glassesRoot && this.scene) {
      this.scene.add(this.glassesRoot)
    }
    this.contactShadow?.setCasters(this.glassesRoot)
    this.lensSeeThrough?.setGlassesRoot(this.glassesRoot)

    // The env intensities the loader tuned (lens 0.15, frame 0.25, ...) are the
    // neutral-room values; the light estimate scales FROM them, so they must be
    // captured before it touches anything.
    const baseEnv = (this._baseEnvIntensity ??= new Map())
    baseEnv.clear()
    this.glassesRoot?.traverse((child) => {
      if (!child.isMesh) return
      const materials = Array.isArray(child.material) ? child.material : [child.material]
      for (const m of materials) {
        if (m && 'envMapIntensity' in m && !baseEnv.has(m)) {
          baseEnv.set(m, m.envMapIntensity)
        }
      }
    })
    if (this.lightEstimate) this._applyLightEstimate(this.lightEstimate)

    // Authored opacity per material, so the profile guard's fade scales FROM it
    // and can restore it exactly.
    const baseOpacity = (this._baseOpacity ??= new Map())
    baseOpacity.clear()
    this.glassesRoot?.traverse((child) => {
      if (!child.isMesh) return
      const materials = Array.isArray(child.material) ? child.material : [child.material]
      for (const m of materials) {
        if (m && !baseOpacity.has(m)) baseOpacity.set(m, { opacity: m.opacity, transparent: m.transparent })
      }
    })
    this._appliedGuardOpacity = 1

    // The probe needs both the glasses and the occluder; they are set by
    // different callers in either order, so try from both.
    this._installProbe()

    // A new model can have a radically different fitted scale/depth (e.g. a
    // normalized frame ~1.0 vs a raw-unit frame ~0.05). Force a tracking-state
    // reset so the smoothers re-seed to the new model's target on the next
    // frame instead of easing down from the previous model's value — which
    // otherwise makes a swapped-in frame appear huge and shrink over seconds.
    this.filtersNeedReset = true
  }

  setFaceOccluder(faceOccluder) {
    this.faceOccluder = faceOccluder
    this._shellWorld = null

    if (this.faceOccluder?.occluderMesh && this.scene && this.faceOccluder.occluderMesh.parent !== this.scene) {
      this.scene.add(this.faceOccluder.occluderMesh)
    }

    this._installProbe()
  }

  /**
   * Wires up ?probe=1 once both the glasses and the occluder exist -- the probe
   * needs to toggle each of them, and they arrive from different callers.
   */
  _installProbe() {
    if (!this.probeEnabled || !this.glassesRoot || !this.faceOccluder) {
      return
    }
    if (this._probe?.glassesRoot === this.glassesRoot) return
    this._probe?.target?.dispose?.()

    this._probe = new OcclusionProbe({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      glassesRoot: this.glassesRoot,
      faceOccluder: this.faceOccluder,
    })

    // The objects the probe measures, exposed so the HARNESS itself can be
    // debugged. A measurement of zero is ambiguous without them -- nothing drawn
    // because it was occluded, or because the glasses were hidden that frame?
    window.__probeRefs = {
      loop: this,
      glassesRoot: this.glassesRoot,
      faceOccluder: this.faceOccluder,
      scene: this.scene,
      camera: this.camera,
      renderer: this.renderer,
    }

    window.__probe = {
      measure: () => this._probe.measure(THREE.MathUtils.radToDeg(this.headYaw ?? 0)),
      /**
       * Advances the engine by hand: pushes a mock video frame, then runs one
       * tracking+render step for it. Needed because both the mock camera and
       * this loop are rAF-driven, and rAF stops when the page is not painted.
       */
      tick: (frames = 1) => {
        for (let i = 0; i < frames; i += 1) {
          window.__mock?.step(1)
          this._step()
        }
      },
      /**
       * Walks every mock frame and scores the result.
       *
       * Settles by STEPPING FRAMES rather than sleeping. The video frame,
       * MediaPipe's landmarks and the smoothed pose each lag a pin by several
       * frames, so measuring immediately reports the previous pose -- but
       * waiting on wall time made the sweep depend on how fast the page happened
       * to be running, which is exactly what made earlier runs unreproducible
       * (three settings silently sampled three different parts of the turn).
       * A frame count is the same on any machine, and works while throttled.
       *
       * It has to yield between steps even so. requestFrame() only QUEUES a
       * frame onto the capture track; the <video> element picks it up when the
       * event loop turns, so a fully synchronous settle loop leaves the video
       * frozen on the previous pose and every row reports the same angle. The
       * yield is what lets the media pipeline deliver -- the frame count, not
       * the elapsed time, is still what defines the settle.
       */
      /**
       * Captures the composited view at one mock frame and writes it to disk via
       * the harness, returning the path. This is how an automated run SEES its
       * own work instead of asking a human to look.
       */
      shot: async (name, { frame = null, settleFrames = 14 } = {}) => {
        if (frame != null) window.__mock?.pin(frame)
        for (let f = 0; f < settleFrames; f += 1) {
          window.__probe.tick(1)
          await new Promise((r) => setTimeout(r, 16))
        }
        const dataUrl = compositeFrame(this._probe, this.video)
        const response = await fetch('/__shot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, dataUrl }),
        })
        return { ...(await response.json()), yaw: Math.round(THREE.MathUtils.radToDeg(this.headYaw ?? 0) * 10) / 10 }
      },

      /** Captures a whole turn, so a sweep can be reviewed as pictures. */
      sheet: async (prefix, frames, opts) => {
        const shots = []
        for (const frame of frames) shots.push(await window.__probe.shot(`${prefix}-f${frame}`, { frame, ...opts }))
        window.__mock?.release()
        return shots
      },

      /**
       * DISCARD THE FIRST SWEEP AFTER A PAGE LOAD.
       *
       * The fit keeps converging for a few seconds after the scan locks, so the
       * first pass reads worse than the engine settles to. Measured back to back
       * on one pose set: sweep 1 gave 0.123 short with 18 px of hole, sweeps 2-4
       * gave 0.056 and 9. Both are real; only the later ones are the steady
       * state, and a tuning pass driven by the first is chasing a transient.
       */
      sweep: async ({ settleFrames = 14, step = 1 } = {}) => {
        const mock = window.__mock
        if (!mock) return { error: 'no mock camera: use ?mock=turn' }
        const rows = []
        for (let i = 0; i < mock.frameCount; i += step) {
          mock.pin(i)
          for (let f = 0; f < settleFrames; f += 1) {
            window.__probe.tick(1)
            await new Promise((r) => setTimeout(r, 16))
          }
          rows.push({ frame: i, ...window.__probe.measure() })
        }
        mock.release()
        return { rows, ...evaluate(rows) }
      },
    }
  }

  setHud(hud) {
    this.hud = hud

    if (this.hud?.setFreezeFitHandler) {
      this.hud.setFreezeFitHandler((frozen) => {
        this.fitCalibrator?.setFrozen(frozen)
        this.localFaceScanner?.setFrozen(frozen)
      })
    }

    if (this.hud?.setOcclusionToggleHandler) {
      this.hud.setOcclusionToggleHandler((enabled) => {
        this.occlusionEnabled = enabled
        if (!enabled) this.faceOccluder?.hide?.()
      })
    }

    if (this.hud?.setContactShadowToggleHandler) {
      this.hud.setContactShadowToggleHandler((enabled) => {
        this.contactShadowEnabled = enabled
        if (!enabled && this.contactShadow) this.contactShadow.visible = false
      })
    }
  }

  setModelConfig(modelConfig) {
    this.modelConfig = modelConfig
  }

  setFilterParams(params = {}) {
    this.filterSettings = {
      positionMinCutoff: params.positionMinCutoff ?? this.filterSettings.positionMinCutoff,
      positionBeta: params.positionBeta ?? this.filterSettings.positionBeta,
      rotationMinCutoff: params.rotationMinCutoff ?? this.filterSettings.rotationMinCutoff,
      rotationBeta: params.rotationBeta ?? this.filterSettings.rotationBeta,
    }

    this.positionFilter?.setParams({
      minCutoff: this.filterSettings.positionMinCutoff,
      beta: this.filterSettings.positionBeta,
      dCutoff: 1.0,
    })

    this.rotationFilter?.setParams({
      minCutoff: this.filterSettings.rotationMinCutoff,
      beta: this.filterSettings.rotationBeta,
      dCutoff: 1.0,
    })
  }

  getFilterSettings() {
    return { ...this.filterSettings }
  }

  /**
   * @param {{ faceTracker?: object, landmarkProcessor?: object, modelConfig?: object }} [deps]
   */
  start({ faceTracker, landmarkProcessor, modelConfig } = {}) {
    this.faceTracker = faceTracker ?? this.faceTracker
    this.landmarkProcessor = landmarkProcessor ?? this.landmarkProcessor
    this.modelConfig = modelConfig ?? this.modelConfig

    if (!this.running) {
      this.running = true
      this._frame()
    }
  }

  _resetTrackingState() {
    this.positionFilter?.reset?.()
    this.rotationFilter?.reset?.()
    this.prevFilteredPos = null
    this.predictionDelta = 0
    this.filtersNeedReset = false
    this.lastRawPosition = null
    this.lastRawQuat = null
    this.lastRawTimestamp = null
    this.lastGoodTransform = null
    this.lowQualityFrames = 0
    this.lastPredictionTimestamp = null
    this.poseInterpolator?.reset?.()
    this.smoothedScale = null
    this.smoothedDepth = null
    this._frontalScaleMean = null
    this._frontalScaleCount = 0
    this._headWidthMean = null
    this._headWidthCount = 0
    this._splayForWidth = null
    this._splayForScale = null
    this._lastRotQuat = null
    this._angVelQ = null
  }

  // Opt-in live fit readout (visit with ?fitdbg=1). Shows what actually moves
  // during a head turn so the "shrinks / moves forward on big turns" report can
  // be measured on a real camera, which the pre-rendered mock can't reach.
  _updateFitDebugOverlay(data) {
    if (this._fitDbg === undefined) {
      this._fitDbg = new URLSearchParams(window.location.search).get('fitdbg') === '1'
    }
    if (!this._fitDbg) return
    if (!this._fitDbgEl) {
      const el = document.createElement('div')
      el.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99999;font:12px/1.5 monospace;' +
        'color:#7fffd4;background:rgba(0,0,0,.72);padding:8px 10px;border-radius:8px;white-space:pre;pointer-events:none'
      document.body.appendChild(el)
      this._fitDbgEl = el
      this._fitDbgPeak = 0
    }
    const yaw = Math.abs(data.yaw)
    if (yaw > this._fitDbgPeak) this._fitDbgPeak = yaw
    this._fitDbgEl.textContent =
      `yaw      ${data.yaw.toFixed(1)}°  (peak ${this._fitDbgPeak.toFixed(0)}°)\n` +
      // Show what the solver actually asked for whenever the limits overrode it.
      // A frame sitting exactly on its ceiling reads as a confident fit here and
      // is really the solver requesting a size it is not allowed to have.
      `scale    applied ${data.scale.toFixed(4)}  target ${data.raw.toFixed(4)}` +
      `${data.clamped ? `  WANTED ${Number(data.fittedRaw).toFixed(4)}` : ''}\n` +
      `depth z  ${data.z.toFixed(4)}  (more -neg = farther)\n` +
      `fitQual  ${(data.quality ?? 0).toFixed(2)}` +
      // ?truesize=1: the measured eye distance, to hold against a prescription.
      (!data.pd ? '' : `\neye dist ${data.pd.converged ? `${data.pd.pdMm.toFixed(1)} mm` : `measuring (${data.pd.samples})`}` +
        `\nsize     ${this._drawsRealSize() ? `real, ${this.modelConfig.frameWidthMm} mm frame` : 'normal fit (no frame width typed)'}`)
  }

  _hideTrackedObjects(timestamp) {
    // A miss of a frame or two keeps the last drawn pose instead of blinking
    // the glasses off and on. As the face reaches the edge of the picture the
    // detector can miss every other frame, which blinked them at full opacity
    // (real-turn-hf-portrait 240-244) before the profile guard faded them out.
    if (
      this.glassesRoot?.visible &&
      this.lastTrackingTimestamp !== null &&
      timestamp - this.lastTrackingTimestamp <= TRACK_DROPOUT_HOLD_MS
    ) {
      return
    }
    if (this.glassesRoot) {
      this.glassesRoot.visible = false
    }

    if (this.contactShadow) {
      this.contactShadow.visible = false
    }

    this.faceOccluder?.hide?.()

    if (
      this.lastTrackingTimestamp !== null &&
      timestamp - this.lastTrackingTimestamp > TRACK_LOSS_RESET_MS
    ) {
      this.filtersNeedReset = true
      this.prevFilteredPos = null
      this.predictionDelta = 0
      this.fitCalibrator?.reset?.()
      this.localFaceScanner?.reset?.()
      this.profileGuard?.reset?.()
      this.guardOpacity = 1
    }

    this.hud?.update({
      templeSpan: 0,
      irisSpan: 0,
      cheekSpan: 0,
      fitScale: this.lastFitScale,
      predictionDelta: this.predictionDelta,
      calibrationReady: false,
      localScanStage: 'lost',
    })
  }

  _predictPosition(smoothPos, timestamp = performance.now()) {
    if (!this.prevFilteredPos) {
      this.prevFilteredPos = smoothPos.clone()
      this.smoothedVelocity = null
      this.predictionDelta = 0
      this.lastPredictionTimestamp = timestamp
      return smoothPos.clone()
    }

    const dt = Math.max((timestamp - (this.lastPredictionTimestamp ?? timestamp)) / 1000, 1 / 120)
    const observedDelta = smoothPos.clone().sub(this.prevFilteredPos)
    const velocity = observedDelta.clone().multiplyScalar(1 / dt)

    // Smooth the velocity before using it as a lead. Raw per-frame velocity is
    // noisy, and once scaled by the prediction gain that noise becomes visible
    // jitter during turns. An EMA gives a stable lead direction and magnitude.
    if (!this.smoothedVelocity) {
      this.smoothedVelocity = velocity.clone()
    } else {
      this.smoothedVelocity.lerp(velocity, 0.45)
    }

    const speed = this.smoothedVelocity.length()
    if (speed > MAX_PREDICTION_SPEED) {
      this.smoothedVelocity.multiplyScalar(MAX_PREDICTION_SPEED / speed)
    }

    this.prevFilteredPos = smoothPos.clone()
    this.lastPredictionTimestamp = timestamp

    const lead = this.smoothedVelocity.clone().multiplyScalar(
      (POSITION_LEAD_MS / 1000) * (this.motionLevel ?? 0),
    )
    // Never extrapolate farther than the movement we just observed. A large
    // time-based lead can otherwise turn a 10 mm sample into a 45 mm pose,
    // visibly crossing the face before the next sample corrects it.
    const maxLead = Math.min(MAX_POSITION_LEAD_M, observedDelta.length())
    if (lead.length() > maxLead) lead.setLength(maxLead)
    this.predictionDelta = lead.length()
    return smoothPos.clone().add(lead)
  }

  _predictRotation(quat, timestamp) {
    if (!this._lastRotQuat) {
      this._lastRotQuat = quat.clone()
      this._lastRotT = timestamp
      this._angVelQ = null
      return quat.clone()
    }

    const dt = Math.max((timestamp - (this._lastRotT ?? timestamp)) / 1000, 1 / 120)
    // Incremental rotation since last frame (the per-frame angular velocity).
    const delta = this._lastRotQuat.clone().invert().multiply(quat)
    this._lastRotQuat = quat.clone()
    this._lastRotT = timestamp

    // Smooth the angular velocity so the lead doesn't amplify per-frame noise.
    if (!this._angVelQ) {
      this._angVelQ = delta.clone()
    } else {
      this._angVelQ.slerp(delta, 0.4)
    }

    const motion = this.motionLevel ?? 0
    // Predict ahead by ~ROT_LEAD_MS, scaled by how much the head is actually
    // moving (zero lead at rest -> no jitter; full lead mid-turn -> no trailing).
    const leadFrames = THREE.MathUtils.clamp((ROT_LEAD_MS / 1000) / dt, 0, MAX_ROT_LEAD_FRAMES) * motion
    if (leadFrames <= 0.01) {
      return quat.clone()
    }

    // slerp(t>1) extrapolates along the same arc -> leads the rotation.
    const lead = new THREE.Quaternion().slerp(this._angVelQ, leadFrames)
    return quat.clone().multiply(lead)
  }

  _updateAdaptiveFilters(rawPosition, rawQuat, timestamp) {
    if (!this.lastRawPosition || this.lastRawTimestamp === null) {
      this.lastRawPosition = rawPosition.clone()
      this.lastRawQuat = rawQuat?.clone() ?? null
      this.lastRawTimestamp = timestamp
      return
    }

    const dt = Math.max((timestamp - this.lastRawTimestamp) / 1000, 1e-3)
    const linearSpeed = rawPosition.distanceTo(this.lastRawPosition) / dt
    // Reach full response at ordinary deliberate movement. The previous 0.4
    // m/s ceiling classified normal lateral motion as nearly still, leaving the
    // rest filter engaged while the face was visibly moving.
    const linearMotion = THREE.MathUtils.clamp(linearSpeed / 0.25, 0, 1)

    // A head tilt/turn is mostly rotation with little translation. Without this,
    // the gate reads a tilt as "still" and over-smooths the rotation, so the
    // glasses appear not to follow the head. Fold angular speed into the motion.
    let angularMotion = 0
    if (rawQuat && this.lastRawQuat) {
      const angularSpeed = rawQuat.angleTo(this.lastRawQuat) / dt // rad/s
      // More sensitive: a head turn should hit full motion quickly so the filters
      // open up immediately and the glasses don't trail the turn.
      angularMotion = THREE.MathUtils.clamp(angularSpeed / 0.35, 0, 1)
    }

    const rawMotion = Math.max(linearMotion, angularMotion)
    // Deadzone: ignore tiny motion (landmark noise + involuntary sway) so the
    // filter stays in its heavily-smoothed "still" mode at rest and doesn't jitter.
    // Real movement still ramps motion to 1 for full responsiveness.
    // Duplicate-frame inference and false derivative motion are now removed at
    // their sources, so this no longer needs the oversized 0.28 deadzone that
    // made slow, intentional movement trail the face.
    const deadzone = 0.22
    const motion = THREE.MathUtils.clamp((rawMotion - deadzone) / (1 - deadzone), 0, 1)
    // The detector runs slower than the render loop, so a fresh pose arrives only
    // every ~2nd frame; the in-between (near-duplicate) frame reads as "still".
    // Using that raw value directly whipsaws motion 1->0->1 each frame, which flips
    // the filter cutoffs and the rotation lead on/off and shows up as rotational
    // shake on a tilt. Fast attack (follow real acceleration immediately), slow
    // release (ride through the duplicate frame instead of collapsing to 0).
    const prevMotion = this.motionLevel ?? 0
    this.motionLevel = motion > prevMotion
      ? motion
      : THREE.MathUtils.lerp(prevMotion, motion, 0.3)
    const smoothedMotion = this.motionLevel
    this.filterMode = smoothedMotion > 0.55 ? 'fast' : smoothedMotion > 0.2 ? 'moving' : 'still'

    // Global user smoothness knob (debug panel). Neutral at 0.5; >0.5 lowers the
    // cutoffs (smoother/laggier), <0.5 raises them (snappier/jitterier).
    const smoothFactor = Math.pow(0.4, (trackingSmoothness - 0.5) * 2)

    // Very low base cutoff = strong smoothing on any held pose (no jitter); high
    // ceiling = tight tracking during real movement so the face doesn't clip the frame.
    // Lower rest cutoffs = stronger smoothing when (nearly) still, so residual
    // landmark noise doesn't jitter the frame; high ceilings keep it responsive
    // once real movement ramps `motion` up.
    this.positionFilter?.setParams({
      minCutoff: THREE.MathUtils.lerp(0.40, 30.0, smoothedMotion) * smoothFactor,
      beta: THREE.MathUtils.lerp(0.010, 0.28, smoothedMotion) * smoothFactor,
      dCutoff: 1.0,
    })

    this.rotationFilter?.setParams({
      minCutoff: THREE.MathUtils.lerp(0.35, 30.0, smoothedMotion) * smoothFactor,
      beta: THREE.MathUtils.lerp(0.02, 0.36, smoothedMotion) * smoothFactor,
      dCutoff: 1.0,
    })

    this.lastRawPosition = rawPosition.clone()
    this.lastRawQuat = rawQuat?.clone() ?? this.lastRawQuat
    this.lastRawTimestamp = timestamp
  }

  _anchorToWorld(anchor, depth) {
    if (!anchor || !this.camera?.isPerspectiveCamera) {
      return null
    }

    const distance = Math.abs(depth)
    const halfFov = THREE.MathUtils.degToRad(this.camera.fov) * 0.5
    const halfHeight = Math.tan(halfFov) * distance
    const halfWidth = halfHeight * this.camera.aspect
    const { ndcX, ndcY } = coverNDC(anchor, this.camera)

    return new THREE.Vector3(ndcX * halfWidth, ndcY * halfHeight, depth)
  }

  _validDepth(depth) {
    return Number.isFinite(depth) && depth < -0.05 && depth > -2
  }

  _getDisplayDepth(pose, calibrationState) {
    const matrixDepth = pose?.rawPose?.position?.z ?? pose?.position?.z
    if (this._validDepth(matrixDepth)) {
      return Math.min(matrixDepth, NEAREST_DISPLAY_DEPTH)
    }

    const calibratedDepth = calibrationState?.faceProfile?.headDepth
    return this._validDepth(calibratedDepth)
      ? Math.min(calibratedDepth, NEAREST_DISPLAY_DEPTH)
      : FALLBACK_FACE_DEPTH
  }

  _buildAnchorWorldPoints(anchorPoints, depth) {
    return Object.fromEntries(
      Object.entries(anchorPoints ?? {}).map(([key, anchor]) => [key, this._anchorToWorld(anchor, depth)])
    )
  }

  _getDisplayPosition(pose, calibrationState, depth) {
    const anchors = pose.anchorPoints ?? {}
    const bridgeAnchor = anchors.bridgeCenter ?? anchors.irisCenter
    const bridgeWorld = this._anchorToWorld(bridgeAnchor, depth)

    if (!bridgeWorld) {
      return pose.position.clone()
    }

    const bridgeOffset = this.modelConfig?.bridgeLocalOffset ?? this.modelConfig?.canonicalOffset ?? new THREE.Vector3()
    const lensOffset = this.modelConfig?.lensCenterOffset ?? new THREE.Vector3()
    const localOffset = bridgeOffset.clone().add(lensOffset).applyQuaternion(pose.quaternion)

    if (calibrationState?.isReady && calibrationState.stableAnchors?.bridgeCenter) {
      const stableBridgeWorld = this._anchorToWorld(calibrationState.stableAnchors.bridgeCenter, depth)
      if (stableBridgeWorld) {
        return bridgeWorld.lerp(stableBridgeWorld, 0.18).add(localOffset)
      }
    }

    return bridgeWorld.add(localOffset)
  }

  _computeStableScale(pose, calibrationState) {
    const globalScale = Number.isFinite(scaleMultiplier) ? scaleMultiplier : 1
    const baselineSpan = calibrationState?.scaleBaseline?.weightedFaceSpan
    const currentSpan = pose.faceMetrics?.weightedFaceSpan ?? baselineSpan
    const spanCorrection = baselineSpan > 0 && currentSpan > 0
      ? THREE.MathUtils.clamp(currentSpan / baselineSpan, 0.94, 1.06)
      : 1
    const configScale = Number.isFinite(this.modelConfig?.scaleMultiplier)
      ? this.modelConfig.scaleMultiplier
      : 1
    const targetScale = this.modelConfig?.modelUnit === 'meters'
      ? spanCorrection * globalScale
      : pose.fitScale * configScale * globalScale
    const limits = this.modelConfig?.scaleLimits ?? { min: 0.5, max: 1.8 }
    const clampedScale = THREE.MathUtils.clamp(targetScale, limits.min, limits.max)
    const damping = Number.isFinite(this.modelConfig?.fitDamping) ? this.modelConfig.fitDamping : 0.16

    this.smoothedScale = this.smoothedScale === null
      ? clampedScale
      : THREE.MathUtils.lerp(this.smoothedScale, clampedScale, damping)

    return this.smoothedScale
  }

  _smoothSolvedScale(targetScale) {
    const globalScale = Number.isFinite(scaleMultiplier) ? scaleMultiplier : 1
    const limits = this.modelConfig?.scaleLimits ?? { min: 0.85, max: 1.15 }
    // At real size the solver has already applied the limits, moved by the real width.
    const clampedScale = this._drawsRealSize()
      ? targetScale
      : THREE.MathUtils.clamp(targetScale * globalScale, limits.min, limits.max)
    const baseDamping = Number.isFinite(this.modelConfig?.fitDamping) ? this.modelConfig.fitDamping : 0.18

    // Every 2D face metric foreshortens with yaw, so the fitted size wobbles when
    // the head isn't frontal. Only re-fit the size when near-frontal AND fairly
    // still; hold it steady through turns (the face isn't actually resizing).
    const yawAbs = Math.abs(this.headYaw ?? 0)
    const frontal = yawAbs < THREE.MathUtils.degToRad(5)

    // Frontal samples feed a RUNNING MEAN rather than easing an EMA toward
    // whatever the latest sample happens to be.
    //
    // The freeze below holds the size through a turn, so the held value is
    // whatever the EMA reached during the brief window the head was frontal --
    // and that window is short, so it never fully converged. Each pass latched a
    // different number and the whole turn inherited it: measured 1.1966 sweeping
    // one way against 1.1755 the other, a 1.8% step at the crossing that read as
    // the frame changing size depending on which way the head had turned.
    //
    // A face's width does not change, so every good frontal sample is an
    // estimate of the same constant and averaging them is strictly better than
    // taking the most recent. The mean is direction-independent, which is what
    // removes the hysteresis, and it keeps converging the longer a face is seen.
    if (frontal && Number.isFinite(clampedScale)) {
      this._frontalScaleCount = Math.min((this._frontalScaleCount ?? 0) + 1, FRONTAL_SCALE_SAMPLES)
      this._frontalScaleMean = this._frontalScaleMean == null
        ? clampedScale
        : this._frontalScaleMean + (clampedScale - this._frontalScaleMean) / this._frontalScaleCount
    }

    // Capped count, so it stays a long moving average rather than becoming
    // immovable -- a different person in front of the camera still takes effect.
    const target = this._frontalScaleMean ?? clampedScale
    const damping = frontal
      ? THREE.MathUtils.lerp(baseDamping, 0.004, this.motionLevel ?? 0)
      : 0.0

    this.smoothedScale = this.smoothedScale === null
      ? target
      : THREE.MathUtils.lerp(this.smoothedScale, target, damping)

    return this.smoothedScale
  }

  /** Real-size test mode (?truesize=1) with a typed frame width; see FaceFitSolver. */
  _drawsRealSize() {
    return Boolean(this.faceFitSolver?.drawsRealSize?.(this.modelConfig))
  }

  _applyTransform(transform) {
    if (!this.glassesRoot || !transform) {
      return
    }

    // Global glasses-size fine-tune — see src/core/glassesScale.js. Fit scale
    // is computed device/container-independently at the source (FaceFitSolver),
    // so this is just a manual ?gscale=<n> override, 1.0 otherwise.
    if (this._glassesScaleMultiplier == null) {
      this._glassesScaleMultiplier = resolveGlassesScaleMultiplier(window.location.search)
    }
    // Vertical placement fine-tune, in world metres (negative = lower on the
    // nose). ?voffset=<n> overrides for live tuning; otherwise the per-model
    // config value (block models nudge down slightly); 0 by default.
    if (this._urlVerticalOffset === undefined) {
      const v = parseFloat(new URLSearchParams(window.location.search).get('voffset'))
      this._urlVerticalOffset = Number.isFinite(v) ? v : null
    }
    const verticalOffset = this._urlVerticalOffset ?? this.modelConfig?.verticalOffset ?? 0
    // Applied after the fit solver's scaleLimits clamp, like ?gscale, so the
    // merchant's per-model size is never silently swallowed by it. Neither
    // applies at real size: adjusted, it would not be the real size any more.
    const scale = this._drawsRealSize()
      ? transform.scale
      : transform.scale * this._glassesScaleMultiplier * resolveModelSizeMultiplier(this.modelConfig)

    this.glassesRoot.visible = this._applyGuardOpacity(this.guardOpacity ?? 1)
    this.glassesRoot.position.copy(transform.position)
    this.glassesRoot.position.y += verticalOffset
    this.glassesRoot.quaternion.copy(transform.quaternion)
    this.glassesRoot.scale.setScalar(scale)

    if (!this.occlusionEnabled) {
      this.faceOccluder?.hide?.()
    } else if (transform.occlusionMesh?.faceWorldPoints) {
      // Smooth the mask like the frame: heavy at rest (kills nose-bridge jitter),
      // tight during motion so the mask still tracks the face without lag.
      const occluderAlpha = THREE.MathUtils.lerp(0.15, 0.9, this.motionLevel ?? 0)
      this.faceOccluder?.updateFromFaceMesh?.(
        transform.occlusionMesh.faceWorldPoints,
        transform.anchorWorldPoints,
        occluderAlpha,
        transform.occluderCorrection,
        // The frame's OWN rotation, for the same reason occluderCorrection is the
        // frame's own position delta: the head shell extrudes along this axis, so
        // the surface the temple arm hides behind is locked to the arm by
        // construction instead of by two smoothing curves agreeing.
        transform.quaternion,
        transform.occluderRotation,
        transform.occluderPivot,
      )
    } else if (transform.anchorWorldPoints) {
      this.faceOccluder?.updateFromAnchors(transform.anchorWorldPoints)
    } else if (transform.occluderMatrix) {
      this.faceOccluder?.update(transform.occluderMatrix)
    }

    this._openTemples(transform)
    this._clipNearArm(transform)
  }

  /**
   * Scales every glasses material's authored opacity by the profile guard's
   * fade. Returns whether the glasses should be drawn at all: below a sliver of
   * opacity they are simply hidden. (The shadow follows in _render.)
   */
  _applyGuardOpacity(opacity) {
    const o = Math.min(1, Math.max(0, opacity))
    const adopted = this._adoptGuardMaterials()
    if (o === this._appliedGuardOpacity && !adopted) return o > 0.02
    this._appliedGuardOpacity = o
    for (const [material, base] of this._baseOpacity ?? []) {
      const transparent = o < 1 ? true : base.transparent
      if (material.transparent !== transparent) material.needsUpdate = true
      material.transparent = transparent
      material.opacity = base.opacity * o
    }
    return o > 0.02
  }

  /**
   * Adds glasses materials the fade has not seen yet to `_baseOpacity`.
   *
   * The authored opacities are captured when the glasses arrive, but the temple
   * arms get new materials after that: the near-arm clip clones them on the
   * first tracked frame, and so does its behind-the-ear remainder. Missing from
   * the list, they never faded -- the guard hid the frame and left a bare arm
   * hanging from the ear. The clones are made while the fade is at rest, so
   * their current opacity IS the authored one; dividing by the applied fade
   * recovers it should one ever appear mid-fade.
   *
   * @returns {boolean} whether any were added
   */
  _adoptGuardMaterials() {
    const base = (this._baseOpacity ??= new Map())
    const applied = this._appliedGuardOpacity ?? 1
    let adopted = false
    this.glassesRoot?.traverse((child) => {
      if (!child.isMesh) return
      const materials = Array.isArray(child.material) ? child.material : [child.material]
      for (const m of materials) {
        if (!m || base.has(m)) continue
        base.set(m, {
          opacity: applied > 0.02 ? Math.min(1, m.opacity / applied) : m.opacity,
          transparent: m.transparent,
        })
        adopted = true
      }
    })
    return adopted
  }

  /**
   * Opens both temples far enough to clear the head they are being worn on.
   *
   * Measured NEAR-FRONTAL only and then held. Off-frontal the face mesh is
   * foreshortened and half self-occluded so its apparent width shrinks with yaw;
   * re-measuring through a turn would open and close the arms as the head moved.
   * A head's width does not change, so measuring it once is right.
   *
   * Both arms take the SAME angle, the larger of the two solves: letting each
   * side follow its own measurement turns noise into a visibly crooked frame.
   */
  _openTemples(transform) {
    if (!this._hinges?.length || !this.faceOccluder?.occluderMesh) {
      return
    }
    if (!this.faceOccluder.occluderMesh.visible) {
      return
    }
    if (Math.abs(THREE.MathUtils.radToDeg(this.headYaw ?? 0)) > SPLAY_MEASURE_YAW_DEG) {
      return
    }

    const position = this.faceOccluder.occluderMesh.geometry.attributes.position
    if (position.count <= Math.max(...EAR_LANDMARKS)) {
      return
    }

    // About the EAR MIDPOINT, not the frame's own anchors. A head's width is a
    // property of the head, and measuring it from wherever a particular model
    // happens to put its temple anchors makes it a property of the glasses:
    // on one mock head GRIPZ read 105.2 mm and WILLOW 111.9 mm, which is enough
    // to send a solve keyed on it 3 degrees apart between two frames that need
    // the same answer.
    const axX = (this._splayAxX ??= new THREE.Vector3()).set(1, 0, 0).applyQuaternion(transform.quaternion)
    const axY = (this._splayAxY ??= new THREE.Vector3()).set(0, 1, 0).applyQuaternion(transform.quaternion)
    const mid = (this._splayMid ??= new THREE.Vector3())
    const ear = (this._splayEar ??= new THREE.Vector3())
    mid.set(0, 0, 0)
    for (const index of EAR_LANDMARKS) {
      ear.fromBufferAttribute(position, index).applyMatrix4(this.faceOccluder.occluderMesh.matrixWorld)
      mid.add(ear)
    }
    mid.multiplyScalar(1 / EAR_LANDMARKS.length)

    // How high the arm rides above the ear plane, so the head can be measured
    // at THAT height rather than at its widest point anywhere.
    const armTmp = (this._splayArmTmp ??= new THREE.Vector3())
    let armHeight = 0
    let armHeightCount = 0
    for (const hinge of this._hinges) {
      if (!hinge.curl) continue
      hinge.curl.getWorldPosition(armTmp)
      armHeight += armTmp.sub(mid).dot(axY)
      armHeightCount += 1
    }
    if (armHeightCount === 0) return
    armHeight /= armHeightCount

    // The head's half-width WHERE THE TEMPLE RUNS, not at the head's widest
    // point -- measuring anywhere else aims the arm at a different height than
    // the one it actually needs to clear.
    // Cast, do not scan vertices. The shell is a few sparse rings, so the widest
    // vertex within a slab steps by ~5 mm as the slab catches a ring or falls
    // between two -- which put this same head at 72.5, 84.9 and 94.4 mm on three
    // different frames, purely because their temples ride at different heights.
    const mesh = this.faceOccluder.occluderMesh
    const world = toWorldPositions(
      position.array,
      mesh.matrixWorld.elements,
      (this._shellWorld ??= new Float64Array(position.array.length)),
    )
    // Only the SHELL's own triangles: the index buffer is the face tessellation
    // followed by the shell (see SHELL_INDEX_START), and a cast against the whole
    // thing hits the face mesh first -- it sits inboard of the shell wall, so the
    // nearest-hit cast would measure the skin instead of the wall the temple
    // actually has to clear.
    const headHalfWidth = halfWidthAt(
      world,
      mesh.geometry.index.array.subarray(SHELL_INDEX_START),
      [mid.x, mid.y, mid.z],
      [axX.x, axX.y, axX.z],
      [axY.x, axY.y, axY.z],
      armHeight,
    )
    if (headHalfWidth == null) {
      return
    }
    // A plausible human half-head is ~0.05-0.13 m in this space. Outside that
    // the occluder was not ready, and acting on it opens the arms to fit a head
    // that is not there.
    if (!(headHalfWidth > MIN_PLAUSIBLE_HEAD_HALF_M && headHalfWidth < MAX_PLAUSIBLE_HEAD_HALF_M)) {
      return
    }
    // Average before acting. A head's width does not change but the MEASURED
    // width does: inside this same gate the ray-cast reads 78.9 / 78.7 / 79.5 mm
    // on the mock across the three known-good frames, and the solve is no longer
    // saturated, so that would now be visible movement rather than a number
    // nobody sees.
    this._headWidthCount = Math.min((this._headWidthCount ?? 0) + 1, HEAD_WIDTH_SAMPLES)
    this._headWidthMean = this._headWidthMean == null
      ? headHalfWidth
      : this._headWidthMean + (headHalfWidth - this._headWidthMean) / this._headWidthCount
    const scale = this.glassesRoot?.scale?.x || 1
    if (
      this._splayForWidth != null &&
      Math.abs(this._headWidthMean - this._splayForWidth) < HEAD_WIDTH_RESOLVE_M &&
      Math.abs(scale - (this._splayForScale ?? 0)) < SPLAY_SCALE_RESOLVE
    ) {
      return
    }

    let angle = 0
    for (const hinge of this._hinges) {
      this._templeClearance ??= resolveTempleClearance(typeof window !== 'undefined' ? window.location.search : '')
      const solved = solveSplay(this._headWidthMean, hinge.armLateral * scale, hinge.jointDepth * scale, this._templeClearance)
      if (solved > angle) angle = solved
    }

    applyOffset(this._hinges, 0)
    applySplay(this._hinges, angle)
    applyCurl(this._hinges, TEMPLE_CURL_RAD)
    this.glassesRoot?.updateWorldMatrix(true, true)
    // Latch only once the mean has samples behind it, so the first solve is not
    // frozen in on a single measurement -- but SOLVE every qualifying frame
    // regardless. Gating the solve itself on the count meant a head that turned
    // away after five frames never got splay or curl at all: measured on WILLOW,
    // headWidthCount 5, splay null, both hinge and curl rotations 0, and 44% of
    // the temple hidden with earGapRatio +0.145.
    if (this._headWidthCount >= HEAD_WIDTH_MIN_SAMPLES) {
      this._splayForWidth = this._headWidthMean
      this._splayForScale = scale
    }
    this._splayAngle = angle
  }

  /**
   * Points the near-arm cut at the ear plane, once per frame.
   *
   * The plane has to be rebuilt every frame because it is the HEAD's, and it
   * moves with the head; the arm's own geometry cannot stand in for it. An
   * earlier version cut at the articulation joint instead, which is fixed in the
   * frame's own space -- it drifts up to 18 mm from the ear plane as the head
   * turns, and the arm visibly ended short of the ear at some angles and left a
   * detached fragment past it at others.
   */
  _clipNearArm(transform) {
    if (!this._hinges?.length) {
      this.faceOccluder?.aimTempleFloor?.(null)
      return
    }
    if (!this.faceOccluder?.occluderMesh) {
      return
    }
    const position = this.faceOccluder.occluderMesh.geometry.attributes.position
    if (!this.faceOccluder.occluderMesh.visible || position.count <= Math.max(...EAR_LANDMARKS)) {
      this.faceOccluder.aimTempleFloor?.(null)
      applyNearArmClip(this._hinges, 0, null, null)
      this._nearArmSide = 0
      return
    }

    const displayedYaw = transform?.quaternion
      ? new THREE.Euler().setFromQuaternion(transform.quaternion, 'YXZ').y
      : this.headYaw
    const yaw = THREE.MathUtils.radToDeg(displayedYaw ?? 0)
    const nearSide = nearArmSide(yaw, this._nearArmSide ?? 0)
    this._nearArmSide = nearSide
    if (nearSide === 0) {
      this.faceOccluder.aimTempleFloor?.(null)
      applyNearArmClip(this._hinges, 0, null, null)
      return
    }

    // The head's OWN frame, not the pose quaternion's +Z. Those sit about 29
    // degrees apart, and the cut has to be the same plane the metric measures
    // against or the arm being scored is not the arm being drawn.
    const world = this.faceOccluder.occluderMesh.matrixWorld
    const at = (index, into) => into.fromBufferAttribute(position, index).applyMatrix4(world)
    const frame = headFrame(
      at(EAR_LANDMARKS[0], (this._clipA ??= new THREE.Vector3())),
      at(EAR_LANDMARKS[1], (this._clipB ??= new THREE.Vector3())),
      at(EYE_LANDMARKS[0], (this._clipC ??= new THREE.Vector3())),
      at(EYE_LANDMARKS[1], (this._clipD ??= new THREE.Vector3())),
      at(NOSE_LANDMARK, (this._clipE ??= new THREE.Vector3())),
      { origin: (this._clipMid ??= new THREE.Vector3()), forward: (this._clipForward ??= new THREE.Vector3()) },
    )
    if (!frame) {
      this.faceOccluder.aimTempleFloor?.(null)
      applyNearArmClip(this._hinges, 0, null, null)
      return
    }

    // Behind the tragion, not on it: the tragion is the ear's FRONT edge, so a
    // cut there sits on bare skin instead of inside the ear's outline.
    const cutAt = (this._clipCutAt ??= new THREE.Vector3())
      .copy(frame.origin)
      .addScaledVector(frame.forward, -TEMPLE_CUT_BEHIND_EAR_M)
    const plane = (this._clipPlane ??= new THREE.Plane())
    plane.setFromNormalAndCoplanarPoint(frame.forward, cutAt)
    const behind = (this._clipBehind ??= new THREE.Plane())
    behind.setFromNormalAndCoplanarPoint(
      (this._clipBack ??= new THREE.Vector3()).copy(frame.forward).negate(),
      cutAt,
    )
    // ...and stop that stretch short of the curled tip, which hangs down behind
    // the ear where the occluder (no outer ear) cannot hide it. ?templekeep=<mm>
    // overrides the length kept, for tuning.
    if (this._templeKeepM === undefined) {
      const mm = parseFloat(new URLSearchParams(window.location.search).get('templekeep'))
      this._templeKeepM = Number.isFinite(mm) ? mm / 1000 : TEMPLE_BEHIND_EAR_KEEP_M
    }
    const end = (this._clipEnd ??= new THREE.Plane())
    end.setFromNormalAndCoplanarPoint(
      frame.forward,
      (this._clipEndAt ??= new THREE.Vector3()).copy(cutAt).addScaledVector(frame.forward, -this._templeKeepM),
    )
    // The floor under the lifted arm. Aimed here because this is where the head
    // frame already exists, and only on the path that actually lifts something:
    // an inner shell left on while nothing is lifted is pure cost, and one left
    // aimed at a stale head punches a hole wherever that head used to be.
    this.faceOccluder.aimTempleFloor?.(
      this.camera.getWorldDirection((this._floorView ??= new THREE.Vector3())),
    )

    applyNearArmClip(this._hinges, nearSide, plane, behind, end)
  }

  _isPositionInCameraView(position) {
    if (!this.camera || !position) {
      return false
    }

    const ndc = position.clone().project(this.camera)

    return Number.isFinite(ndc.x) &&
      Number.isFinite(ndc.y) &&
      Number.isFinite(ndc.z) &&
      Math.abs(ndc.x) <= 1.4 &&
      Math.abs(ndc.y) <= 1.4 &&
      ndc.z >= -1 &&
      ndc.z <= 1
  }

  _landmarkAnchorPosition(landmarks, matrixPosition) {
    const leftIris = landmarks?.[468]
    const rightIris = landmarks?.[473]
    const bridge = landmarks?.[6]
    const anchor = leftIris && rightIris
      ? {
          x: (leftIris.x + rightIris.x) * 0.5,
          y: (leftIris.y + rightIris.y) * 0.5,
        }
      : bridge

    if (!anchor || !this.camera?.isPerspectiveCamera) {
      return matrixPosition.clone()
    }

    const depth = this._validDepth(matrixPosition.z)
      ? matrixPosition.z
      : FALLBACK_FACE_DEPTH
    const distance = Math.abs(depth)
    const halfFov = THREE.MathUtils.degToRad(this.camera.fov) * 0.5
    const halfHeight = Math.tan(halfFov) * distance
    const halfWidth = halfHeight * this.camera.aspect
    const { ndcX, ndcY } = coverNDC(anchor, this.camera)

    return new THREE.Vector3(
      ndcX * halfWidth,
      ndcY * halfHeight,
      depth
    )
  }

  _projectDebugPoints(anchorWorldPoints) {
    if (!this.camera || !anchorWorldPoints) {
      return null
    }

    const width = this.canvas?.clientWidth || this.lastWidth || 1
    const height = this.canvas?.clientHeight || this.lastHeight || 1
    const keys = ['bridgeCenter', 'irisCenter', 'leftTemple', 'rightTemple']

    return Object.fromEntries(keys.map((key) => {
      const point = anchorWorldPoints[key]
      if (!point) {
        return [key, null]
      }

      const ndc = point.clone().project(this.camera)
      return [key, {
        x: (ndc.x * 0.5 + 0.5) * width,
        y: (-ndc.y * 0.5 + 0.5) * height,
      }]
    }))
  }

  /**
   * Builds the contact shadow once the pieces it needs exist. Lazy because the
   * renderer comes from init() while the occluder (whose face surface receives
   * the shadow) is handed over separately, in either order.
   */
  _ensureContactShadow() {
    if (this.contactShadow || !this.contactShadowConfig?.enabled) return
    const occluderGeometry = this.faceOccluder?.occluderMesh?.geometry
    if (!this.renderer || !this.scene || !occluderGeometry) return
    this.contactShadow = new ContactShadow({
      scene: this.scene,
      renderer: this.renderer,
      faceGeometry: occluderGeometry,
      faceIndexCount: SHELL_INDEX_START,
      config: this.contactShadowConfig,
    })
    this.contactShadow.setCasters(this.glassesRoot)
  }

  _ensureLensSeeThrough() {
    if (this.lensSeeThrough) return
    this.lensSeeThrough = new LensSeeThrough(resolveSeeThrough(window.location.search))
    this.lensSeeThrough.setGlassesRoot(this.glassesRoot)
  }

  /** Not three's compileAsync: it throws from a timer if disposed of meanwhile. */
  async _compilePrograms() {
    try {
      this._ensureContactShadow()
      this._ensureLensSeeThrough()
      this.lensSeeThrough.patchMaterials()
      this.renderer.compile(this.scene, this.camera)
      const giveUpAt = performance.now() + COMPILE_WAIT_MS
      while (this.renderer?.info.programs.some((program) => !program.isReady()) && performance.now() < giveUpAt) {
        await new Promise((resolve) => { setTimeout(resolve, 10) })
      }
    } catch (error) {
      console.warn('Compiling the glasses ahead skipped:', error)
    }
  }

  /**
   * Draws the glasses once before there is a face to put them on, so their
   * programs are compiled by then. The browser compiles them all at the same
   * time, without freezing the page, if it is asked before the first draw: one
   * by one they took 4-5 s in Chrome on Windows, together 1.6 s. What changes a
   * program (shadow, lens fade) must therefore be in place first. The empty
   * draw that follows is in the same task, so the glasses are never seen.
   */
  async warmUp() {
    const root = this.glassesRoot
    if (!this.renderer || !root) return
    await this._compilePrograms()
    if (!this.renderer) return
    const occluder = this.faceOccluder?.occluderMesh
    const parts = [root, occluder].filter(Boolean).map((o) => ({ o, visible: o.visible }))
    const position = root.position.clone()
    try {
      // In front of the camera: what is out of view is not drawn at all.
      root.position.set(0, 0, -0.5)
      for (const { o } of parts) o.visible = true
      this._render()
      root.position.copy(position)
      for (const { o } of parts) o.visible = false
      this._render()
    } catch (error) {
      console.warn('Glasses warm-up skipped:', error)
    } finally {
      root.position.copy(position)
      for (const { o, visible } of parts) o.visible = visible
    }
  }

  /**
   * The one place a frame is drawn. The shadow is re-aimed here rather than in
   * _applyTransform so every hide path (track loss, scan not ready, occlusion
   * toggled off) is covered by the same visibility rule: the shadow shows only
   * while the frame AND the face surface it falls on are both on screen.
   */
  _render() {
    if (!this.renderer) return
    this._sampleRoomLight(performance.now())
    this._ensureContactShadow()
    this.contactShadow?.update(
      this.contactShadowEnabled &&
        Boolean(this.glassesRoot?.visible) &&
        // A half-faded frame casting a full-strength shadow reads as a stain.
        (this._appliedGuardOpacity ?? 1) >= 0.5 &&
        Boolean(this.faceOccluder?.occluderMesh?.visible),
    )
    // The arms fade out behind a lens instead of showing their rear through it.
    this._ensureLensSeeThrough()
    this.lensSeeThrough.update(this.renderer, this.scene, this.camera)
    // Clear tinted lenses multiply the video beneath this canvas (lensFilter.js).
    // A no-op that keeps its canvas hidden unless the model has such a lens.
    this.lensFilter ??= new LensFilterLayer(this.canvas)
    this.lensFilter.render(this.renderer, this.scene, this.camera, this.glassesRoot)
    this.renderer.render(this.scene, this.camera)
  }

  /**
   * The layers on screen as one picture, or null while there are no glasses on
   * a face. Draws first: without preserveDrawingBuffer the canvas can only be
   * read in the same task as the draw.
   * @returns {HTMLCanvasElement | null}
   */
  picture() {
    if (!this.running || !this.glassesRoot?.visible || !this.video?.videoWidth) return null
    this._render()
    const { width, height } = this.canvas
    const out = document.createElement('canvas')
    out.width = width
    out.height = height
    const ctx = out.getContext('2d')

    // The camera as style.css and the provider show it: object-fit: cover, mirrored.
    const { videoWidth, videoHeight } = this.video
    const scale = Math.max(width / videoWidth, height / videoHeight)
    const w = videoWidth * scale
    const h = videoHeight * scale
    ctx.setTransform(-1, 0, 0, 1, width, 0)
    ctx.drawImage(this.video, (width - w) / 2, (height - h) / 2, w, h)
    ctx.resetTransform()

    if (this.lensFilter?.showing) {
      ctx.globalCompositeOperation = 'multiply'
      ctx.drawImage(this.lensFilter.canvas, 0, 0, width, height)
      ctx.globalCompositeOperation = 'source-over'
    }
    ctx.drawImage(this.canvas, 0, 0)
    return out
  }

  /**
   * Reads a thumbnail of the camera frame and nudges the frame's lighting toward
   * the room's. See cameraLightEstimate.js for what is and is not estimated.
   */
  _sampleRoomLight(now) {
    if (!this.lightEstimateEnabled || now - this.lastLightSampleTime < LIGHT_SAMPLE_INTERVAL_MS) return
    this.lastLightSampleTime = now
    const video = this.video
    if (!video || video.readyState < 2 || !video.videoWidth) return
    try {
      if (!this._lightCtx) {
        const canvas = typeof OffscreenCanvas !== 'undefined'
          ? new OffscreenCanvas(LIGHT_SAMPLE_W, LIGHT_SAMPLE_H)
          : Object.assign(document.createElement('canvas'), { width: LIGHT_SAMPLE_W, height: LIGHT_SAMPLE_H })
        this._lightCtx = canvas.getContext('2d', { willReadFrequently: true })
      }
      const ctx = this._lightCtx
      ctx.drawImage(video, 0, 0, LIGHT_SAMPLE_W, LIGHT_SAMPLE_H)
      const { data } = ctx.getImageData(0, 0, LIGHT_SAMPLE_W, LIGHT_SAMPLE_H)
      const estimate = this.lightSmoother.push(estimateCameraLight(data, LIGHT_SAMPLE_W, LIGHT_SAMPLE_H), now)
      if (estimate) {
        this.lightEstimate = estimate
        this._applyLightEstimate(estimate)
      }
    } catch (error) {
      // A readback that throws once (tainted or detached source) will keep
      // throwing; fall back to the fixed studio look rather than retrying 4x/s.
      console.warn('Room light estimate disabled:', error)
      this.lightEstimateEnabled = false
    }
  }

  /** @param {{ intensity: number, color: { r: number, g: number, b: number } }} estimate */
  _applyLightEstimate(estimate) {
    if (this.ambientLight) {
      this.ambientLight.color.setRGB(estimate.color.r, estimate.color.g, estimate.color.b)
      this.ambientLight.intensity = estimate.intensity
    }
    // Reflections follow the same intensity: a frame in a dim room that still
    // mirrors a bright studio reads as lit from nowhere.
    for (const [material, base] of this._baseEnvIntensity) {
      material.envMapIntensity = base * estimate.intensity
    }
  }

  stop() {
    this.running = false
    this.lensFilter?.hide()

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
  }

  dispose() {
    this.stop()
    this.canvas?.removeEventListener('webglcontextrestored', this._onGraphicsRestored)
    this.contactShadow?.dispose()
    this.contactShadow = null
    this.lensFilter?.dispose()
    this.lensFilter = null
    this.lensSeeThrough?.dispose()
    this.lensSeeThrough = null
    this.lensEnvironment?.dispose?.()
    this.lensEnvironment = null
    this.lensEnvMap = null
    // A retry starts a new renderer on this same canvas, and so on this same
    // GL context: put its state back to the defaults a new renderer expects.
    this.renderer?.resetState()
    this.renderer?.dispose()
    this.renderer = null
  }

  _syncSize() {
    if (!this.renderer || !this.camera) {
      return
    }

    // Render at the DISPLAY (canvas) size so the overlay buffer matches what's
    // on screen — never CSS-stretched to a different aspect than it was rendered.
    const dispW = this.canvas?.clientWidth || this.video?.videoWidth || this.lastWidth || 1
    const dispH = this.canvas?.clientHeight || this.video?.videoHeight || this.lastHeight || 1

    // Keep both coordinate spaces so landmark projection can undo the video's
    // object-fit:cover crop (see coverNDC).
    this.camera._videoW = this.video?.videoWidth || dispW
    this.camera._videoH = this.video?.videoHeight || dispH
    this.camera._clientW = dispW
    this.camera._clientH = dispH
    this.camera._pixelWidth = dispW
    this.camera._pixelHeight = dispH

    // Always keep the camera aspect locked to the DISPLAY — covers the case where
    // the camera was just rebuilt (video change) with a different aspect.
    const aspect = dispW / dispH
    if (this.camera.aspect !== aspect) {
      this.camera.aspect = aspect
      this.camera.updateProjectionMatrix()
    }

    if (dispW === this.lastWidth && dispH === this.lastHeight) {
      return
    }

    this.lastWidth = dispW
    this.lastHeight = dispH
    this.renderer.setSize(dispW, dispH, false)
  }

  _frame() {
    if (!this.running) {
      return
    }

    this.rafId = requestAnimationFrame(() => this._frame())
    this._step()
  }

  /**
   * One frame of tracking and rendering, with no scheduling of its own.
   *
   * Split out so a harness can drive the engine directly. requestAnimationFrame
   * is throttled to a crawl whenever the page is not being painted, so with the
   * preview pane hidden the whole pipeline stalls: the scan never locks, the
   * glasses stay hidden, and every measurement comes back empty. Stepping this
   * by hand makes automated runs independent of whether anyone is watching --
   * and deterministic, since a step is a frame rather than a slice of wall time.
   */
  _step() {
    try {
      this._syncSize()

      const timestamp = performance.now()
      const result = this.faceTracker?.detect(this.video, timestamp)

      if (!result?.facialTransformationMatrixes?.length) {
        this._hideTrackedObjects(timestamp)
        this._render()
        return
      }

      const landmarks = result.faceLandmarks?.[0]
      if (!landmarks?.length) {
        this._hideTrackedObjects(timestamp)
        this._render()
        return
      }

      const glassesModel = this.glassesRoot
      if (!glassesModel) {
        return
      }
      if (!glassesModel.parent) {
        return
      }

      if (this.filtersNeedReset) {
        this._resetTrackingState()
      }

      const pose = this.landmarkProcessor?.processLandmarks(
        result,
        this.modelConfig,
        glassesModel.userData.naturalWidth,
        this.camera,
      )

      if (!pose) {
        this._hideTrackedObjects(timestamp)
        this._render()
        return
      }

      // On fresh detections only: the guard's fade is time-based, and a repeated
      // camera frame carries no new evidence about the landmarks.
      if (this.profileGuard && this.faceTracker?.lastDetectionWasFresh !== false &&
        this.camera?._videoW > 0 && this.camera?._videoH > 0) {
        this.guardOpacity = this.profileGuard.update(
          landmarks,
          intrinsicsFromFov(this.camera._videoW, this.camera._videoH, this.camera.fov),
          result.facialTransformationMatrixes[0]?.data,
          timestamp,
          this.video,
        )
      }

      const scanState = this.localFaceScanner.update(pose)
      this.fitCalibrator.update(pose)
      // The picture these landmarks came from, for measuring the eyes in it. A
      // repeated draw of the same detection has nothing new to measure.
      const freshVideo = this.faceTracker?.lastDetectionWasFresh !== false ? this.video : null

      if (!scanState.isReady) {
        const scanStateKey = `${scanState.activeStage}:${scanState.sampleCount}:${scanState.targetSamples}`
        if (scanStateKey !== this.lastScanStateKey) {
          this.lastScanStateKey = scanStateKey
          this.onScanStateChange?.(scanState)
        }
        if (this.glassesRoot) this.glassesRoot.visible = false
        if (this.contactShadow) this.contactShadow.visible = false
        this.faceOccluder?.hide?.()
        // The scan's frontal frames are the best ones for measuring the wearer's PD.
        this.faceFitSolver?.observeFace?.({ landmarks, faceMatrix: pose.rawMatrix, camera: this.camera, video: freshVideo })
        this.hud?.update({
          calibrationReady: false,
          calibrationProgress: scanState.quality,
          calibrationSamples: scanState.sampleCount,
          calibrationTarget: scanState.targetSamples,
          localScanStage: scanState.activeStage,
          poseQuality: pose.poseQuality,
          templeSpan: pose.metrics?.templeSpan ?? 0,
          irisSpan: pose.metrics?.irisSpan ?? 0,
          cheekSpan: pose.metrics?.cheekSpan ?? 0,
          weightedFaceSpan: pose.faceMetrics?.weightedFaceSpan ?? 0,
          fitScale: this.lastFitScale,
          headQuaternion: pose.quaternion,
          headPosition: pose.rawPose?.position,
          predictionDelta: this.predictionDelta ?? 0,
        })
        this._render()
        return
      }

      if (this.lastScanStateKey !== 'ready') {
        this.lastScanStateKey = 'ready'
        this.onScanStateChange?.(scanState)
      }

      const fitSolution = this.faceFitSolver.solve({
        pose,
        landmarks,
        faceMatrix: pose.rawMatrix,
        scanProfile: scanState,
        skuFitMetadata: this.modelConfig,
        camera: this.camera,
        video: freshVideo,
        fileWidthMeters: this.glassesRoot?.userData.frontWidthMeters,
      })

      if (!fitSolution) {
        this._hideTrackedObjects(timestamp)
        this._render()
        return
      }

      const anchorWorldPoints = fitSolution.anchorWorldPoints
      const basePosition = fitSolution.glassesTransform.position
      const tunedPosition = basePosition.clone().add(new THREE.Vector3(xOffset, yOffset, zOffset))

      // A 60 Hz render loop commonly sees each 30 Hz camera frame twice. Keep
      // filtering toward the cached target on the in-between render, but only
      // update motion classification from a genuinely new observation.
      if (this.faceTracker?.lastDetectionWasFresh !== false) {
        this._updateAdaptiveFilters(tunedPosition, fitSolution.glassesTransform.quaternion, timestamp)
      }

      const smoothPos = this.positionFilter
        ? this.positionFilter.filter(tunedPosition, timestamp)
        : tunedPosition
      const filteredQuat = this.rotationFilter
        ? this.rotationFilter.filter(fitSolution.glassesTransform.quaternion, timestamp)
        : fitSolution.glassesTransform.quaternion.clone()
      // Apply the user's rotation fine-tune (debug panel) on top of the tracked pose.
      const smoothQuat = filteredQuat.clone()
      if (rotOffsetX || rotOffsetY || rotOffsetZ) {
        smoothQuat.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(
          THREE.MathUtils.degToRad(rotOffsetX),
          THREE.MathUtils.degToRad(rotOffsetY),
          THREE.MathUtils.degToRad(rotOffsetZ),
          'XYZ'
        )))
      }
      // Lead the rotation to cancel pipeline latency so it doesn't trail a turn.
      const predictedQuat = this._predictRotation(smoothQuat, timestamp)

      // Use the SAME yaw the solver used for its depth-hold, so the size-freeze and
      // the depth-hold engage together (no out-of-sync transition that shrinks).
      this.headYaw = Number.isFinite(fitSolution.headYaw)
        ? fitSolution.headYaw
        : new THREE.Euler().setFromQuaternion(predictedQuat, 'YXZ').y

      const predictedPos = this._predictPosition(smoothPos, timestamp)
      // Depth (z) jitter damping. (Yaw-induced depth inflation is now handled at
      // the source in FaceFitSolver, so x/y/z stay consistent.)
      const depthAlpha = THREE.MathUtils.lerp(0.05, 0.85, this.motionLevel ?? 0)
      this.smoothedDepth = this.smoothedDepth == null
        ? predictedPos.z
        : THREE.MathUtils.lerp(this.smoothedDepth, predictedPos.z, depthAlpha)
      predictedPos.z = this.smoothedDepth
      const freshDetection = this.faceTracker?.lastDetectionWasFresh !== false
      if (freshDetection) {
        this.poseInterpolator.push(
          predictedPos,
          predictedQuat,
          timestamp,
          this.faceTracker?.frameIntervalMs,
        )
      }
      const displayPose = this.poseInterpolator.sample(timestamp)
      const displayPos = displayPose?.position ?? predictedPos
      const displayQuat = displayPose?.quaternion ?? predictedQuat
      // The occluder mesh is built from RAW per-frame landmarks (it has to be,
      // to deform to the actual face shape), while the frame above just went
      // through OneEuro smoothing + predictive lead + this same depth damping.
      // Two independently-filtered systems drift relative to each other frame
      // to frame, which shows up as jitter exactly where they visually meet
      // (the nose bridge). Passing this exact delta into the occluder locks
      // its OVERALL position to the frame's, by construction, instead of
      // hoping two separately-tuned smoothing curves happen to agree.
      const occluderCorrection = displayPos.clone().sub(tunedPosition)
      const occluderRotation = displayQuat.clone().multiply(
        fitSolution.glassesTransform.quaternion.clone().invert(),
      )
      const occluderPivot = tunedPosition.clone()
      // Sizes averaged on the assumed eye distance say nothing once it is measured.
      if (fitSolution.pd?.converged && !this._pdKnown && this._drawsRealSize()) {
        this._frontalScaleMean = null
        this._frontalScaleCount = 0
      }
      this._pdKnown = Boolean(fitSolution.pd?.converged)
      const fitScale = this._smoothSolvedScale(fitSolution.glassesTransform.scale)
      // The solver pinned the nose saddle at ITS scale; the frame is drawn at
      // fitScale, held frontal through turns. Re-pin at the drawn one, or the
      // saddle lifts off the nose as the head turns (see repinSaddle). After the
      // occluder correction on purpose: the face did not move, only the frame.
      const framePos = this.modelConfig?.anchorMode === 'saddle'
        ? repinSaddle(displayPos.clone(), this.modelConfig.bridgePivot, fitSolution.glassesTransform.scale, fitScale, displayQuat)
        : displayPos
      this._updateFitDebugOverlay({
        yaw: THREE.MathUtils.radToDeg(this.headYaw ?? 0),
        scale: fitScale,
        raw: fitSolution.glassesTransform.scale,
        fittedRaw: fitSolution.fittedScaleRaw,
        clamped: fitSolution.scaleClamped,
        z: displayPos.z,
        quality: fitSolution.fitQuality,
        pd: fitSolution.pd,
      })
      const transform = {
        position: framePos,
        quaternion: displayQuat,
        scale: fitScale,
        anchorWorldPoints,
        occlusionMesh: fitSolution.occlusionMesh,
        occluderCorrection,
        occluderRotation,
        occluderPivot,
        fitSolution,
      }

      this._applyTransform(transform)
      this.lastGoodTransform = {
        position: framePos.clone(),
        quaternion: displayQuat.clone(),
        scale: fitScale,
        anchorWorldPoints,
        occlusionMesh: fitSolution.occlusionMesh,
        occluderCorrection: occluderCorrection.clone(),
        occluderRotation: occluderRotation.clone(),
        occluderPivot: occluderPivot.clone(),
        fitSolution,
      }
      this.lastTrackingTimestamp = timestamp

      if (this.hud?.update) {
        this.hud.update({
          calibrationReady: scanState.isReady,
          calibrationProgress: scanState.quality,
          calibrationSamples: scanState.sampleCount,
          calibrationTarget: scanState.targetSamples,
          fitFrozen: scanState.frozen,
          localScanStage: scanState.activeStage,
          poseQuality: pose.poseQuality,
          fitQuality: fitSolution.fitQuality,
          surfaceQuality: fitSolution.fitQuality,
          frameDepth: fitSolution.debugMetrics?.frameDepth,
          surfaceDepth: fitSolution.debugMetrics?.surfaceDepth,
          bridgeClearance: this.modelConfig?.frontFrameClearanceMeters ?? 0,
          filterMode: this.filterMode,
          trackingDelta: pose.rawPose?.position?.distanceTo?.(displayPos) ?? 0,
          templeSpan: pose.metrics?.templeSpan ?? 0,
          irisSpan: pose.metrics?.irisSpan ?? 0,
          cheekSpan: pose.metrics?.cheekSpan ?? 0,
          weightedFaceSpan: pose.faceMetrics?.weightedFaceSpan ?? 0,
          rawFitScale: fitSolution.glassesTransform.scale,
          fitScale,
          frameWidthMeters: glassesModel.userData.frameWidthMeters,
          rawModelWidth: glassesModel.userData.rawBounds?.size?.[0],
          normalizedModelWidth: glassesModel.userData.normalizedBounds?.size?.[0],
          modelDepth: glassesModel.userData.naturalDepth,
          depthPivot: glassesModel.userData.depthPivot,
          noseBridgeZ: smoothPos.z,
          headQuaternion: displayQuat ?? this.lastHeadQuaternion,
          headPosition: displayPos ?? this.lastHeadPosition,
          predictionDelta: this.predictionDelta ?? 0,
          debugPoints: this._projectDebugPoints(anchorWorldPoints),
        })
      }

      this.lastFitScale = fitScale
      this.lastTempleSpan = pose.metrics?.templeSpan ?? 0

      this._render()
    } catch (error) {
      console.error('Render loop error:', error)
    }
  }
}
