import * as THREE from 'three'

// Front view only: shoppers aren't asked to turn their head. Nothing downstream
// reads the yaw-stage poses, so they only delayed the glasses appearing. The
// stages stay available via `options.stageTargets`.
const DEFAULT_STAGE_TARGETS = {
  front: 12,
  yawLeft: 0,
  yawRight: 0,
  neutralReturn: 0,
}

// Someone who holds the phone off to one side never gives a front view, and used
// to wait forever for glasses. After this long the scan takes the turned view
// instead; the fit corrects itself the first time they face the camera.
const TURNED_WAIT_MS = 1200
const TURNED_MAX_YAW_DEG = 35

const DEFAULT_MIN_POSE_QUALITY = 0.64
const DEFAULT_MAX_ANCHOR_VELOCITY = 0.014

function average(values) {
  if (!values.length) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function averageAnchor(samples, key) {
  const values = samples
    .map((sample) => sample.pose.anchorPoints?.[key])
    .filter(Boolean)

  if (!values.length) return null

  return {
    x: average(values.map((value) => value.x)),
    y: average(values.map((value) => value.y)),
    z: average(values.map((value) => value.z ?? 0)),
  }
}

function anchorVelocity(a, b) {
  if (!a || !b) return 0

  const dx = a.x - b.x
  const dy = a.y - b.y
  const dz = (a.z ?? 0) - (b.z ?? 0)

  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

function matrixPosition(matrix) {
  const position = new THREE.Vector3()
  const quaternion = new THREE.Quaternion()
  const scale = new THREE.Vector3()

  matrix?.decompose?.(position, quaternion, scale)

  return position
}

function yawFromPose(pose) {
  return THREE.MathUtils.radToDeg(pose?.rawPose?.euler?.y ?? 0)
}

function stageForYaw(yaw) {
  if (yaw <= -8) return 'yawLeft'
  if (yaw >= 8) return 'yawRight'
  return 'front'
}

function isStablePose(pose, previousPose, minQuality, maxAnchorVelocity) {
  if ((pose?.poseQuality ?? 0) < minQuality) {
    return false
  }

  const bridgeVelocity = anchorVelocity(
    pose.anchorPoints?.bridgeCenter,
    previousPose?.anchorPoints?.bridgeCenter
  )
  const irisVelocity = anchorVelocity(
    pose.anchorPoints?.irisCenter,
    previousPose?.anchorPoints?.irisCenter
  )

  return bridgeVelocity <= maxAnchorVelocity && irisVelocity <= maxAnchorVelocity
}

export class LocalFaceScanner {
  constructor(options = {}) {
    this.stageTargets = options.stageTargets ?? DEFAULT_STAGE_TARGETS
    this.minPoseQuality = options.minPoseQuality ?? DEFAULT_MIN_POSE_QUALITY
    this.maxAnchorVelocity = options.maxAnchorVelocity ?? DEFAULT_MAX_ANCHOR_VELOCITY
    this.now = options.now ?? (() => performance.now())
    this.samples = {
      front: [],
      yawLeft: [],
      yawRight: [],
      neutralReturn: [],
    }
    this.turnedSamples = []
    this.firstPoseAt = null
    this.lastPose = null
    this.profile = null
    this.frozen = false
  }

  reset() {
    if (this.frozen && this.profile) return

    this.samples = {
      front: [],
      yawLeft: [],
      yawRight: [],
      neutralReturn: [],
    }
    this.turnedSamples = []
    this.firstPoseAt = null
    this.lastPose = null
    this.profile = null
  }

  setFrozen(frozen) {
    this.frozen = Boolean(frozen)
  }

  update(pose, allowResume = false) {
    if (!pose?.anchorPoints || !pose?.rawMatrix || !pose?.faceMetrics) {
      return this.getState()
    }

    if (this.frozen && this.profile) {
      return this.getState()
    }

    this.firstPoseAt ??= this.now()

    const stable = isStablePose(
      pose,
      this.lastPose,
      this.minPoseQuality,
      this.maxAnchorVelocity
    )
    this.lastPose = pose

    if (!stable) {
      return this.getState()
    }

    const yaw = yawFromPose(pose)
    const stage = this._stageForPoseYaw(yaw)
    const sample = {
      pose,
      yaw,
      headPosition: matrixPosition(pose.rawMatrix),
      createdAt: performance.now(),
    }
    if (allowResume && !this.profile && Math.abs(yaw) <= TURNED_MAX_YAW_DEG) {
      // A provisional profile omits foreshortened width. Normal sampling
      // replaces it when enough frontal observations have accumulated.
      this.profile = { ...this._buildProfile([sample]), faceWidth: null, scale: null }
    }
    if (!stage) {
      this._addTurnedSample(sample)
      return this.getState()
    }

    this.samples[stage].push(sample)
    if (this.samples[stage].length > this.stageTargets[stage]) {
      this.samples[stage].shift()
    }

    if (this._hasEnoughSamples()) {
      this.profile = this._buildProfile()
    }

    return this.getState()
  }

  /** Falls back to a turned view once a front one has had its chance. */
  _addTurnedSample(sample) {
    if (this.profile || Math.abs(sample.yaw) > TURNED_MAX_YAW_DEG) return

    this.turnedSamples.push(sample)
    if (this.turnedSamples.length > this.stageTargets.front) this.turnedSamples.shift()

    if (
      this.turnedSamples.length >= this.stageTargets.front &&
      this.now() - this.firstPoseAt >= TURNED_WAIT_MS
    ) {
      // A turned face measures too narrow, so leave the width out: readers fall
      // back to the live measurement.
      this.profile = { ...this._buildProfile(this.turnedSamples), faceWidth: null, scale: null }
    }
  }

  _hasEnoughSamples() {
    return this.samples.front.length >= this.stageTargets.front &&
      this.samples.yawLeft.length >= this.stageTargets.yawLeft &&
      this.samples.yawRight.length >= this.stageTargets.yawRight &&
      this.samples.neutralReturn.length >= this.stageTargets.neutralReturn
  }

  _stageForPoseYaw(yaw) {
    if (this.samples.front.length < this.stageTargets.front && Math.abs(yaw) < 8) {
      return 'front'
    }

    if (this.samples.yawLeft.length < this.stageTargets.yawLeft && yaw <= -8) {
      return 'yawLeft'
    }

    if (this.samples.yawRight.length < this.stageTargets.yawRight && yaw >= 8) {
      return 'yawRight'
    }

    if (
      this.samples.yawLeft.length >= this.stageTargets.yawLeft &&
      this.samples.yawRight.length >= this.stageTargets.yawRight &&
      this.samples.neutralReturn.length < this.stageTargets.neutralReturn &&
      Math.abs(yaw) < 7
    ) {
      return 'neutralReturn'
    }

    return null
  }

  _stageProgress(stage) {
    const target = this.stageTargets[stage]
    if (!target) return 1
    return Math.min(1, this.samples[stage].length / target)
  }

  _buildProfile(frontSamples = this.samples.front) {
    const allSamples = [
      ...frontSamples,
      ...this.samples.yawLeft,
      ...this.samples.yawRight,
    ]
    const leftIris = averageAnchor(frontSamples, 'leftIris')
    const rightIris = averageAnchor(frontSamples, 'rightIris')
    const leftCheek = averageAnchor(frontSamples, 'leftCheek')
    const rightCheek = averageAnchor(frontSamples, 'rightCheek')
    const bridgeAnchor = averageAnchor(frontSamples, 'bridgeCenter')
    const bridgeTop = averageAnchor(frontSamples, 'bridgeTop')
    const noseTip = averageAnchor(frontSamples, 'noseTip')

    return {
      isReady: true,
      quality: 1,
      frontPose: this._averageStagePose(frontSamples),
      yawLeftPose: this._averageStagePose(this.samples.yawLeft),
      yawRightPose: this._averageStagePose(this.samples.yawRight),
      faceWidth: average(frontSamples.map((sample) => sample.pose.faceMetrics.weightedFaceSpan)),
      bridgeAnchor,
      eyeLine: {
        left: leftIris,
        right: rightIris,
        center: averageAnchor(frontSamples, 'irisCenter'),
      },
      cheekPlane: {
        left: leftCheek,
        right: rightCheek,
        center: averageAnchor(frontSamples, 'bridgeCenter'),
      },
      noseProtrusion: Math.abs((noseTip?.z ?? 0) - (bridgeAnchor?.z ?? 0)),
      bridgeToBrow: Math.abs((bridgeAnchor?.y ?? 0) - (bridgeTop?.y ?? 0)),
      scale: average(frontSamples.map((sample) => sample.pose.faceMetrics.weightedFaceSpan)),
      headDepth: average(allSamples.map((sample) => sample.headPosition.z).filter(Number.isFinite)),
      yawBaseline: average(frontSamples.map((sample) => sample.yaw)),
      createdAt: performance.now(),
    }
  }

  _averageStagePose(samples) {
    return {
      yaw: average(samples.map((sample) => sample.yaw)),
      headDepth: average(samples.map((sample) => sample.headPosition.z).filter(Number.isFinite)),
      sampleCount: samples.length,
    }
  }

  getState() {
    const sampleCount = this.samples.front.length +
      this.samples.yawLeft.length +
      this.samples.yawRight.length +
      this.samples.neutralReturn.length
    const targetSamples = this.stageTargets.front +
      this.stageTargets.yawLeft +
      this.stageTargets.yawRight +
      this.stageTargets.neutralReturn
    // Weighted by sample count, so stages with a 0 target don't count.
    const progress = this.profile
      ? 1
      : Math.min(1, sampleCount / Math.max(1, targetSamples))

    return {
      isReady: Boolean(this.profile),
      quality: progress,
      sampleCount,
      targetSamples,
      stageProgress: {
        front: this._stageProgress('front'),
        yawLeft: this._stageProgress('yawLeft'),
        yawRight: this._stageProgress('yawRight'),
        neutralReturn: this._stageProgress('neutralReturn'),
      },
      activeStage: this.profile ? 'ready' : this._nextStage(),
      profile: this.profile,
      frozen: this.frozen,
    }
  }

  _nextStage() {
    for (const stage of ['front', 'yawLeft', 'yawRight', 'neutralReturn']) {
      if (this.samples[stage].length < this.stageTargets[stage]) {
        return stage
      }
    }

    return 'ready'
  }
}
