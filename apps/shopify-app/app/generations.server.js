import { generatedAppearance } from './generatedAppearance.server.js'
import { aiModelAllowance, PREVIEW_PLAN } from './billing.server.js'
import { startGeneration, checkGeneration, cancelGeneration } from './modelGenerator.server.js'
import { recordOpenAiUsage } from './openAiUsage.server.js'
import { calibrateUpload } from './calibration.server.js'
import { saveModelGlb, readModelGlb, deleteModelGlb, presignObjectRead } from './storage.server.js'
import { saveCalibratedModel } from './models.server.js'
import { tagged } from './errors.server.js'

/**
 * "Create with AI": turns merchant photos into a saved ModelAsset
 * (spec docs/superpowers/specs/2026-09-30-ai-model-generation-design.md).
 *
 * Lifecycle of a ModelGeneration row:
 *   queued -> running -> collecting -> ready -> saving -> saved
 *                  \-> (one free automatic retry) -> running
 *                  \-> failed           ready -> discarded
 */

export const LIMITS = {
  running: 10,
  perDay: 200,
  // Calendar week, reset every Sunday 00:00 UTC (weekStart). Keeps a shop's
  // OpenAI spend inside what the credit balance is topped up for each week.
  perWeek: 600,
  retries: 3,
  timeoutMs: 15 * 60 * 1000,
  retentionDays: 30,
  stuckMs: 5 * 60 * 1000,
}

// The part of a photo key after generation-photos/<shop>/ (storage.server.js).
const PHOTO_FILE = /^[0-9a-f-]+\.(jpg|png|webp)$/

/** True when `ref` is a photo key that presignPhotoUpload issued for this shop. */
export function isShopPhotoRef(shop, ref) {
  if (typeof shop !== 'string' || typeof ref !== 'string') return false
  const prefix = `generation-photos/${shop.toLowerCase()}/`
  return ref.startsWith(prefix) && PHOTO_FILE.test(ref.slice(prefix.length))
}

const USED_STATUSES = ['saving', 'saved']
const RETRYABLE_STATUSES = ['ready', 'failed', 'discarded']
const IN_FLIGHT_STATUSES = ['queued', 'running', 'collecting']
const DAY_MS = 24 * 60 * 60 * 1000

// OpenAI fetches the photos itself, so it gets short-lived signed URLs.
async function photoUrls(photoRefs) {
  return Promise.all(photoRefs.map((ref) => presignObjectRead(ref)))
}

const PHOTO_SOURCES = ['upload', 'product']

function validPhotoRefs(shop, photoRefs) {
  return Array.isArray(photoRefs)
    && photoRefs.length >= 3
    && photoRefs.length <= 4
    && photoRefs.every((ref) => isShopPhotoRef(shop, ref))
}

// Rows holding one of the shop's running slots: running, collecting, or queued
// and already being started (startedAt set). A waiting row has startedAt null.
async function slotsInUse(prisma, shop) {
  const [active, starting] = await Promise.all([
    prisma.modelGeneration.count({ where: { shop, status: { in: ['running', 'collecting'] } } }),
    prisma.modelGeneration.count({ where: { shop, status: 'queued', startedAt: { not: null } } }),
  ])
  return active + starting
}

/**
 * How many more generations could run right now: free running slots, less the
 * rows already waiting for one. Create in bulk fills only these, so its own
 * queue (BulkItem) is what waits, not photos copied hours ahead.
 */
export async function freeSlots(prisma, shop) {
  const [used, waiting] = await Promise.all([
    slotsInUse(prisma, shop),
    prisma.modelGeneration.count({ where: { shop, status: 'queued', startedAt: null } }),
  ])
  return Math.max(0, LIMITS.running - used - waiting)
}

/**
 * The start guard. AI models are capped at the plan's free allowance (there is
 * no paid overage), so a shop with none left can't start one it couldn't save.
 * Then the cost guards: at most LIMITS.perWeek starts (plus automatic retries)
 * since Sunday 00:00 UTC, and at most LIMITS.perDay in 24 hours. Concurrency is
 * no longer refused: over LIMITS.running, new rows wait in the queue
 * (startQueued). The photo presign runs this first, unlocked, so a start that
 * would be refused doesn't leave uploaded photos behind.
 * `planName` undefined skips the allowance check (internal callers only; every
 * request path passes the shop's plan).
 * On PREVIEW_PLAN (no subscription) the one free model is checked first, so a
 * new set from an unpaid shop is told FREE_MODEL_USED rather than ALLOWANCE_USED.
 * (A retry of the free set can still reach the allowance check; the route
 * words ALLOWANCE_USED as FREE_MODEL_USED for a Preview shop.)
 * `photoSetId` is the set a retry belongs to; without it this is a new set.
 */
export async function assertCanStartGeneration(prisma, shop, now = new Date(), planName = undefined, { photoSetId } = {}) {
  if (planName === PREVIEW_PLAN) await assertFreeModelLeft(prisma, shop, photoSetId)
  if (planName !== undefined) await assertAllowanceLeft(prisma, shop, planName)
  const { remaining, code, used } = await startLimits(prisma, shop, now)
  if (remaining <= 0) {
    throw tagged(code, code === 'WEEKLY_LIMIT'
      ? `shop started ${used.week} generations since ${weekStart(now).toISOString()}`
      : `shop started ${used.day} generations in 24h`)
  }
}

const freeModelUsed = (detail) => tagged('FREE_MODEL_USED', `the free AI model is used: ${detail}`)

/**
 * A shop with no plan gets one free AI model, ever: one photo set (the first
 * run plus the LIMITS.retries merchant retries RETRY_LIMIT already allows).
 * - A retry must be of the claimed set.
 * - A new set is refused once the claim was consumed (a run of it reached
 *   OpenAI; the claim outlives purged generations), or while the shop has any
 *   generation other than a start_failed one. A set whose runs all failed to
 *   start never reached OpenAI, so it gives the free model back.
 */
async function assertFreeModelLeft(prisma, shop, photoSetId) {
  const claim = await prisma.freeModelClaim.findUnique({ where: { shop } })
  if (photoSetId) {
    if (claim?.photoSetId !== photoSetId) throw freeModelUsed('retry of a set that is not the free one')
    return
  }
  if (claim?.consumedAt) throw freeModelUsed(`free model consumed at ${claim.consumedAt.toISOString()}`)
  if (await hasCountingGenerations(prisma, shop)) throw freeModelUsed('shop already has AI generations')
}

// Any generation other than a start_failed one counts as the free model.
// Filtered here, not with NOT in the query: the fake Prisma has no NOT.
async function hasCountingGenerations(prisma, shop) {
  const rows = await prisma.modelGeneration.findMany({ where: { shop }, select: { status: true, error: true } })
  return rows.some((r) => !(r.status === 'failed' && r.error === 'start_failed'))
}

/**
 * Whether a new AI set would be refused as FREE_MODEL_USED right now: the claim
 * is consumed, or the shop has any generation that is not a start_failed one
 * (a shop that lapsed from a paid plan never wrote a claim but has rows).
 * The same rule assertFreeModelLeft applies to a new set.
 */
export async function freeModelUsedFor(prisma, shop) {
  const claim = await prisma.freeModelClaim.findUnique({ where: { shop } })
  if (claim?.consumedAt) return true
  return hasCountingGenerations(prisma, shop)
}

async function assertAllowanceLeft(prisma, shop, planName) {
  const { unlimited, freeRemaining, allowance } = await getAllowance(prisma, shop, planName)
  if (!unlimited && freeRemaining <= 0) {
    throw tagged('ALLOWANCE_USED', `all ${allowance} AI models on the plan are used`)
  }
}

/** The most recent Sunday 00:00 UTC at or before `now`: when the weekly cap resets. */
export function weekStart(now) {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  day.setUTCDate(day.getUTCDate() - day.getUTCDay())
  return day
}

// Starts plus automatic retries since `since`: what the caps count.
async function startsSince(prisma, shop, since) {
  const [started, autoRetries] = await Promise.all([
    prisma.modelGeneration.count({ where: { shop, createdAt: { gte: since } } }),
    prisma.modelGeneration.count({ where: { shop, createdAt: { gte: since }, autoRetried: true } }),
  ])
  return started + autoRetries
}

// Both caps at once. `code` names the cap that runs out first (the weekly one
// on a tie, since waiting a day won't help then).
async function startLimits(prisma, shop, now) {
  const [day, week] = await Promise.all([
    startsSince(prisma, shop, new Date(now.getTime() - DAY_MS)),
    startsSince(prisma, shop, weekStart(now)),
  ])
  const leftToday = Math.max(0, LIMITS.perDay - day)
  const leftThisWeek = Math.max(0, LIMITS.perWeek - week)
  return leftThisWeek <= leftToday
    ? { remaining: leftThisWeek, code: 'WEEKLY_LIMIT', used: { day, week } }
    : { remaining: leftToday, code: 'DAILY_LIMIT', used: { day, week } }
}

/**
 * How many more generations the shop may start now (never negative), and which
 * cap (DAILY_LIMIT or WEEKLY_LIMIT) stops the next one.
 */
export async function remainingStarts(prisma, shop, now = new Date()) {
  const { remaining, code } = await startLimits(prisma, shop, now)
  return { remaining, code }
}

/**
 * Per-shop switch while the feature rolls out. Admin changes are only visible
 * after a production deploy, so it ships dark and is enabled shop by shop.
 * @param {string|null|undefined} shop myshopify domain
 * @param {string|undefined} setting comma-separated domains, or '*'
 */
// eslint-disable-next-line no-undef
export function aiGenerationEnabled(shop, setting = process.env.AI_GENERATION_SHOPS) {
  if (!shop || !setting) return false
  const list = setting.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  return list.includes('*') || list.includes(shop.toLowerCase())
}

/**
 * Free AI models left for a shop. `used` is lifetime: every row that reached
 * saving/saved, whatever the plan was then, so an upgrade tops up
 * (allowance - used) and a downgrade never takes anything back.
 * Unlimited plans come back as nulls so the value survives JSON.
 */
export async function getAllowance(prisma, shop, planName) {
  const allowance = aiModelAllowance(planName)
  const used = await prisma.modelGeneration.count({ where: { shop, status: { in: USED_STATUSES } } })
  if (!Number.isFinite(allowance)) {
    return { allowance: null, used, unlimited: true, freeRemaining: null }
  }
  return { allowance, used, unlimited: false, freeRemaining: Math.max(0, allowance - used) }
}

/** The shape the admin UI sees. Internal states collapse to what a merchant can act on. */
export function toClientGeneration(generation) {
  const waiting = generation.status === 'queued' && !generation.startedAt
  const status = waiting
    ? 'queued'
    : ['queued', 'collecting'].includes(generation.status) ? 'running' : generation.status
  return {
    id: generation.id,
    status,
    error: generation.error,
    retriesLeft: Math.max(0, LIMITS.retries - generation.retryIndex),
    previewUrl: status === 'ready' ? `/generations/${generation.id}.glb` : null,
    confidence: generation.calibration?.confidence ?? null,
    paid: generation.paid,
    photoSource: generation.photoSource ?? 'upload',
    productTitle: generation.productTitle ?? null,
    modelAssetId: generation.modelAssetId,
    createdAt: generation.createdAt,
  }
}

/**
 * Start a generation from fresh photos, or a merchant retry (`retryOf`) that
 * reuses a previous attempt's photos. A retry of a result the merchant hasn't
 * saved discards that result. Failing to reach OpenAI is not an exception: the
 * row comes back `failed`, which is free and shows the merchant a message.
 */
export async function createGeneration(prisma, {
  shop, shopGid, photoRefs = null, retryOf = null,
  photoSource = 'upload', productId = null, productTitle = null, productHandle = null,
  planName = undefined, now = new Date(),
}) {
  // The guard and the row it protects are created under one per-shop lock, so
  // two concurrent starts can't both pass the same count.
  const { generation, parent } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${shop}))`

    let photoSetId = globalThis.crypto.randomUUID()
    let retryIndex = 0
    let parentRow = null
    let refs = photoRefs
    let source = { photoSource, productId, productTitle, productHandle }

    if (retryOf) {
      parentRow = await tx.modelGeneration.findFirst({ where: { id: retryOf, shop } })
      if (!parentRow) throw tagged('NOT_FOUND', `generation ${retryOf} not found`)
      if (!RETRYABLE_STATUSES.includes(parentRow.status)) {
        throw tagged('NOT_RETRYABLE', `cannot retry a ${parentRow.status} generation`)
      }
      // Counting the set, not reading parent.retryIndex, so retrying an older
      // attempt can't restart the count.
      const setSize = await tx.modelGeneration.count({ where: { shop, photoSetId: parentRow.photoSetId } })
      if (setSize > LIMITS.retries) throw tagged('RETRY_LIMIT', 'no retries left for this photo set')
      // One attempt at a time per photo set: a waiting or running sibling means
      // this parent was superseded, so a second retry would race the first.
      const inFlight = await tx.modelGeneration.count({
        where: { shop, photoSetId: parentRow.photoSetId, status: { in: IN_FLIGHT_STATUSES } },
      })
      if (inFlight > 0) throw tagged('NOT_RETRYABLE', 'another attempt for this photo set is already in progress')
      refs = parentRow.photoRefs
      photoSetId = parentRow.photoSetId
      retryIndex = setSize
      source = {
        photoSource: parentRow.photoSource,
        productId: parentRow.productId,
        productTitle: parentRow.productTitle,
        productHandle: parentRow.productHandle,
      }
    } else if (!PHOTO_SOURCES.includes(photoSource)) {
      throw tagged('BAD_PHOTOS', 'unknown photo source')
    } else if (!validPhotoRefs(shop, refs)) {
      throw tagged('BAD_PHOTOS', "expected 3 or 4 of this shop's uploaded photos")
    }

    await assertCanStartGeneration(tx, shop, now, planName, { photoSetId: parentRow ? photoSetId : undefined })

    const startNow = (await slotsInUse(tx, shop)) < LIMITS.running
    const created = await tx.modelGeneration.create({
      data: {
        shop, shopGid, photoRefs: refs, photoSetId, retryIndex, ...source,
        status: 'queued', startedAt: startNow ? now : null, createdAt: now,
      },
    })
    // The new set becomes the free one (or replaces one that never reached
    // OpenAI). Consumed only once a run of it starts (startRow).
    if (planName === PREVIEW_PLAN && !parentRow) {
      await tx.freeModelClaim.upsert({
        where: { shop },
        create: { shop, photoSetId },
        update: { photoSetId, consumedAt: null },
      })
    }
    return { generation: created, parent: parentRow }
  })

  // Waiting for a slot: startQueued starts it when one frees up.
  if (!generation.startedAt) return generation
  const result = await startRow(prisma, generation, now)
  // The unsaved result is only thrown away once its replacement is running.
  if (result.status === 'running' && parent?.status === 'ready') await discardGeneration(prisma, shop, parent.id)
  return result
}

// Slow network call: never inside a transaction. Failing to reach OpenAI is
// not an exception: the row comes back `failed` (free).
async function startRow(prisma, generation, now) {
  let providerJobId
  try {
    const started = await startGeneration({
      images: await photoUrls(generation.photoRefs),
      source: generation.photoSource,
    })
    providerJobId = started.providerJobId
  } catch (error) {
    console.error('AI generation start failed', generation.id, error)
    return prisma.modelGeneration.update({
      where: { id: generation.id },
      data: { status: 'failed', error: 'start_failed' },
    })
  }
  // A database error here must surface, not mark a live OpenAI job as failed.
  const running = await prisma.modelGeneration.update({
    where: { id: generation.id },
    data: { status: 'running', providerJobId, startedAt: now },
  })
  // This run reached OpenAI, so an unpaid shop's free model is now used (a
  // no-op for every other set). Logged, not thrown: the job is running and the
  // running row already refuses a second free set.
  try {
    await prisma.freeModelClaim.updateMany({
      where: { shop: generation.shop, photoSetId: generation.photoSetId, consumedAt: null },
      data: { consumedAt: now },
    })
  } catch (error) {
    console.error('Free model claim update failed', generation.id, error)
  }
  return running
}

/**
 * Start waiting rows, oldest first, while the shop has free slots. The slot
 * count, the pick and the claim (startedAt, one row per transaction) happen
 * under the same per-shop lock createGeneration uses, so two webhooks, or a
 * webhook and a poll or a create, can't start a row past LIMITS.running. The
 * OpenAI call (startRow) stays outside the transaction.
 * @returns {Promise<number>} how many rows reached running
 */
export async function startQueued(prisma, shop, now = new Date()) {
  let started = 0
  for (;;) {
    const next = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${shop}))`
      if ((await slotsInUse(tx, shop)) >= LIMITS.running) return null
      // Newest first, take the last: the oldest waiting row (the fake Prisma
      // only supports a descending createdAt order).
      const waiting = await tx.modelGeneration.findMany({
        where: { shop, status: 'queued', startedAt: null },
        orderBy: { createdAt: 'desc' },
      })
      const oldest = waiting.at(-1)
      if (!oldest) return null
      // A retry that waited while its photo set was saved meanwhile is moot:
      // free it (no OpenAI call, no slot held) and look at the next one.
      if (oldest.retryIndex > 0) {
        const used = await tx.modelGeneration.count({
          where: { shop, photoSetId: oldest.photoSetId, status: { in: USED_STATUSES } },
        })
        if (used > 0) {
          await tx.modelGeneration.update({ where: { id: oldest.id }, data: { status: 'discarded' } })
          return { discarded: true }
        }
      }
      await tx.modelGeneration.update({ where: { id: oldest.id }, data: { startedAt: now } })
      return { ...oldest, startedAt: now }
    })
    if (!next) break
    if (next.discarded) continue
    const result = await startRow(prisma, next, now)
    if (result.status !== 'running') continue
    started += 1
    // A retry that waited discards the result it replaces only now that it runs.
    if (next.retryIndex > 0) await discardSupersededParents(prisma, shop, next)
  }
  return started
}

async function discardSupersededParents(prisma, shop, started) {
  try {
    const parents = await prisma.modelGeneration.findMany({
      where: { shop, photoSetId: started.photoSetId, status: 'ready', createdAt: { lt: started.createdAt } },
    })
    for (const parent of parents) await discardGeneration(prisma, shop, parent.id)
  } catch (error) {
    console.error('AI generation parent discard failed', started.id, error)
  }
}

/** Throw away an unsaved result (free). Photos stay: a later retry reuses them. */
export async function discardGeneration(prisma, shop, generationId) {
  const generation = await prisma.modelGeneration.findFirst({ where: { id: generationId, shop } })
  if (!generation) throw tagged('NOT_FOUND', `generation ${generationId} not found`)
  if (!['ready', 'failed'].includes(generation.status)) {
    throw tagged('NOT_READY', `cannot discard a ${generation.status} generation`)
  }
  // Conditional on the status we read, so a save that started meanwhile wins.
  const { count } = await prisma.modelGeneration.updateMany({
    where: { id: generation.id, status: generation.status },
    data: { status: 'discarded', glbRef: null },
  })
  if (count === 0) throw tagged('NOT_READY', `generation ${generationId} changed state`)
  if (generation.glbRef) await deleteModelGlb(generation.glbRef)
  return prisma.modelGeneration.findUnique({ where: { id: generation.id } })
}

// What the automatic retry tells the model about the previous attempt.
const FEEDBACK = {
  timeout: 'The previous attempt took too long. Use simpler geometry (fewer segments) and finish within a few minutes.',
  no_glb_output: 'The previous attempt did not save and cite /mnt/data/model.glb. You must save the GLB there and cite it.',
  glb_too_large: 'The previous GLB was over 25 MB. Reduce the triangle count and texture sizes.',
  low_confidence: 'The previous model could not be fitted to a face reliably. Make sure the front faces +Z, the frame is symmetric about X = 0, and AR_bridge, AR_hinge_L and AR_hinge_R sit exactly at the bridge and the two hinges.',
}

function feedbackFor(rawReason) {
  const reason = rawReason ?? 'unknown_error'
  if (FEEDBACK[reason]) return FEEDBACK[reason]
  if (reason.startsWith('invalid_model')) return `The previous GLB failed validation (${reason.slice('invalid_model: '.length)}). Fix it.`
  return `The previous attempt failed (${reason}). Try again, following every requirement.`
}

// One free automatic retry per generation, then a merchant-visible failure.
async function retryOrFail(prisma, generation, reason, now) {
  if (!generation.autoRetried) {
    try {
      const { providerJobId } = await startGeneration({
        images: await photoUrls(generation.photoRefs),
        feedback: feedbackFor(reason),
        source: generation.photoSource,
      })
      return prisma.modelGeneration.update({
        where: { id: generation.id },
        data: { status: 'running', autoRetried: true, providerJobId, startedAt: now, error: reason },
      })
    } catch (error) {
      console.error('AI generation automatic retry failed to start', generation.id, error)
    }
  }
  return prisma.modelGeneration.update({
    where: { id: generation.id },
    data: { status: 'failed', error: reason },
  })
}

/**
 * Move a running generation forward. Called by the OpenAI webhook and by the
 * admin page's polling, possibly at the same moment -- so a finished job is
 * claimed (running -> collecting, conditional on the same providerJobId)
 * before calibration and storage, so only the claimer calibrates, stores and
 * moves the row on. A concurrent caller may also have downloaded the file
 * (checkGeneration fetches it before the claim); that is harmless.
 */
export async function advanceGeneration(prisma, generation, now = new Date()) {
  if (generation.status !== 'running') return generation

  const ageMs = now.getTime() - new Date(generation.startedAt).getTime()
  // Past this age a job that still can't be checked or collected is given up
  // on, so it can't hold one of the shop's running slots forever.
  const abandoned = ageMs > 2 * LIMITS.timeoutMs

  let result
  try {
    result = await checkGeneration(generation.providerJobId)
  } catch (error) {
    if (!abandoned) throw error
    console.warn('AI generation check keeps failing; giving up on the job', generation.id, error?.message)
    // The job may still be running (and billing); stop it before it's replaced.
    await cancelGeneration(generation.providerJobId)
    result = { state: 'failed', error: 'check_failed' }
  }
  const timedOut = result.state === 'running' && ageMs > LIMITS.timeoutMs
  if (result.state === 'running' && !timedOut) return generation
  if (timedOut) await cancelGeneration(generation.providerJobId)

  const claim = await prisma.modelGeneration.updateMany({
    where: { id: generation.id, status: 'running', providerJobId: generation.providerJobId },
    data: { status: 'collecting' },
  })
  if (claim.count === 0) return prisma.modelGeneration.findUnique({ where: { id: generation.id } })

  // Only the claimer records, once per OpenAI response.
  if (result.usage) {
    await recordOpenAiUsage(prisma, {
      shop: generation.shop,
      feature: 'model',
      model: result.model,
      ref: generation.providerJobId,
      usage: result.usage,
      containers: result.containers,
    })
  }

  try {
    if (timedOut) return await retryOrFail(prisma, generation, 'timeout', now)
    if (result.state === 'failed') return await retryOrFail(prisma, generation, result.error ?? 'unknown_error', now)

    let calibration
    try {
      calibration = await calibrateUpload(result.glbBytes)
    } catch (error) {
      return await retryOrFail(prisma, generation, `invalid_model: ${String(error.message).slice(0, 300)}`, now)
    }
    if (calibration.needsManual) return await retryOrFail(prisma, generation, 'low_confidence', now)

    const glbRef = `generations/${generation.id}.glb`
    await saveModelGlb(glbRef, result.glbBytes)
    return await prisma.modelGeneration.update({
      where: { id: generation.id },
      data: {
        status: 'ready',
        glbRef,
        error: null,
        calibration: {
          confidence: calibration.confidence?.overall ?? null,
          source: calibration.fitMetadata.provenance.source,
        },
      },
    })
  } catch (error) {
    // Hand the row back so the next webhook or poll retries promptly, instead
    // of leaving it stuck in `collecting` -- unless it has been failing for too
    // long, in which case it fails (free) rather than looping forever.
    console.error('AI generation collect failed', generation.id, error)
    await prisma.modelGeneration.updateMany({
      where: { id: generation.id, status: 'collecting' },
      data: abandoned ? { status: 'failed', error: 'collect_failed' } : { status: 'running' },
    })
    throw error
  }
}

/** Webhook entry point. A stale id (replaced by an automatic retry) matches nothing. */
export async function advanceByProviderJob(prisma, providerJobId, now = new Date()) {
  const generation = await prisma.modelGeneration.findFirst({ where: { providerJobId, status: 'running' } })
  if (!generation) return null
  const advanced = await advanceGeneration(prisma, generation, now)
  if (advanced?.status !== 'running') {
    try {
      await startQueued(prisma, generation.shop, now)
    } catch (error) {
      console.error('AI generation queue start failed', generation.shop, error)
    }
  }
  return advanced
}

// A generation's ModelAsset has the generation's id, so the asset a crashed
// save already created is found instead of made twice.
async function ownAsset(prisma, shop, generationId) {
  const asset = await prisma.modelAsset.findUnique({ where: { id: generationId } })
  return asset?.shop === shop ? asset : null
}

/**
 * The library name for a model generated from a product: the product's title,
 * or "Title (2)", "(3)", ... when the shop already has a model called that.
 */
export async function uniqueAssetLabel(prisma, shop, base) {
  const assets = await prisma.modelAsset.findMany({ where: { shop }, select: { label: true } })
  const taken = new Set(assets.map((asset) => asset.label).filter(Boolean))
  if (!taken.has(base)) return base
  for (let n = 2; ; n += 1) {
    const candidate = `${base} (${n})`
    if (!taken.has(candidate)) return candidate
  }
}

async function assetForGeneration(prisma, shop, generation) {
  const existing = await ownAsset(prisma, shop, generation.id)
  if (existing) return { assetId: existing.id }
  const bytes = await readModelGlb(generation.glbRef)
  if (!bytes) throw tagged('GLB_MISSING', `pending model ${generation.glbRef} is gone`)
  const label = generation.photoSource === 'product' && generation.productTitle
    ? await uniqueAssetLabel(prisma, shop, generation.productTitle)
    : null
  try {
    const appearance = await generatedAppearance(generation.photoRefs, readModelGlb)
    return await saveCalibratedModel(prisma, shop, bytes, 'AI model', { id: generation.id, label, appearance })
  } catch (error) {
    // P2002: another save created it between our lookup and our create.
    if (error?.code !== 'P2002') throw error
    const raced = await ownAsset(prisma, shop, generation.id)
    if (!raced) throw error
    return { assetId: raced.id }
  }
}

/**
 * Keep a result: it becomes an ordinary ModelAsset. This is the only step that
 * uses the allowance, and it is refused once the allowance is used (no overage).
 *
 * 1. Claim, under a per-shop advisory lock, so two simultaneous saves can't
 *    both take the last free slot. No free slot left = refused (ALLOWANCE_USED).
 * 2. Create the asset outside the transaction (S3 read + calibration are too
 *    slow to hold a pooled connection), with the generation's id, so a save
 *    re-run after a crash reuses it. If that fails, nothing was used and
 *    the row goes back to ready.
 */
export async function saveGeneration(prisma, { shop, generationId, planName, now = new Date() }) {
  const generation = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${shop}))`
    const found = await tx.modelGeneration.findFirst({ where: { id: generationId, shop } })
    if (!found) throw tagged('NOT_FOUND', `generation ${generationId} not found`)
    if (found.status !== 'ready') throw tagged('NOT_READY', `cannot save a ${found.status} generation`)
    await assertAllowanceLeft(tx, shop, planName)
    const claim = await tx.modelGeneration.updateMany({
      where: { id: found.id, status: 'ready' },
      data: { status: 'saving', paid: false },
    })
    if (claim.count === 0) throw tagged('NOT_READY', 'generation is already being saved')
    return found
  })

  let asset
  try {
    asset = await assetForGeneration(prisma, shop, generation)
  } catch (error) {
    // The create may have committed before the call errored (e.g. a connection
    // reset after commit). Reverting then would leave a live model that is
    // never counted, so check for it first and carry on if it's there.
    let committed = null
    try {
      committed = await ownAsset(prisma, shop, generation.id)
    } catch (lookupError) {
      console.error('AI generation save: asset lookup after failure also failed', generation.id, lookupError)
    }
    if (!committed) {
      await prisma.modelGeneration.update({ where: { id: generation.id }, data: { status: 'ready', paid: null } })
      throw error
    }
    console.warn('AI generation save errored after the asset was created; completing the save', generation.id, error?.message)
    asset = { assetId: committed.id }
  }

  await prisma.modelGeneration.update({
    where: { id: generation.id },
    data: { status: 'saved', modelAssetId: asset.assetId, savedAt: now, glbRef: null },
  })
  try {
    await deleteModelGlb(generation.glbRef)
  } catch (error) {
    // The save is committed; an orphaned pending GLB must not undo it.
    console.error('AI generation pending GLB delete failed', generation.id, error)
  }

  return {
    assetId: asset.assetId,
    productId: generation.productId ?? null,
    productHandle: generation.productHandle ?? null,
  }
}

// Photos and unsaved models are kept 30 days. Saved rows stay (the lifetime
// allowance counts them) but lose their photos. Retries reuse their parent's
// photos, so a photo set is swept only once every row in it is old.
async function deleteObjects(keys) {
  for (const key of keys) {
    try {
      await deleteModelGlb(key)
    } catch (error) {
      console.error('AI generation sweep delete failed', key, error)
    }
  }
}

async function sweepExpired(prisma, shop, now) {
  const cutoff = new Date(now.getTime() - LIMITS.retentionDays * DAY_MS)
  const expired = await prisma.modelGeneration.findMany({
    where: { shop, createdAt: { lt: cutoff }, status: { in: ['ready', 'saved', 'discarded', 'failed'] } },
  })
  for (const generation of expired) {
    const photos = Array.isArray(generation.photoRefs) ? generation.photoRefs : []
    if (generation.status === 'saved' && photos.length === 0 && !generation.glbRef) continue
    const freshInSet = await prisma.modelGeneration.count({
      where: { shop, photoSetId: generation.photoSetId, createdAt: { gte: cutoff } },
    })
    if (freshInSet > 0) continue
    // Change the row first and delete objects only if we won: a save that
    // claimed the row in between must keep its pending model.
    const changed = generation.status === 'saved'
      ? await prisma.modelGeneration.updateMany({
        where: { id: generation.id, status: 'saved' },
        data: { photoRefs: [], glbRef: null },
      })
      : await prisma.modelGeneration.deleteMany({ where: { id: generation.id, status: generation.status } })
    if (changed.count === 0) continue
    await deleteObjects(generation.glbRef ? [...photos, generation.glbRef] : photos)
  }
}

/**
 * A crash or timeout between the save claim and the "saved" update leaves a
 * row "saving" that would burn a free slot forever. After 15 minutes (longer
 * than any function run, so an in-flight save is never touched):
 * - if its asset was created, the save happened: roll it forward to "saved",
 *   so the merchant keeps one model;
 * - otherwise hand it back to "ready". The pending GLB is only deleted after
 *   "saved", so nothing is lost.
 */
async function settleStuckSaves(prisma, shop, now) {
  const stuck = await prisma.modelGeneration.findMany({
    where: { shop, status: 'saving', modelAssetId: null, updatedAt: { lt: new Date(now.getTime() - LIMITS.timeoutMs) } },
  })
  for (const generation of stuck) {
    const asset = await ownAsset(prisma, shop, generation.id)
    const where = { id: generation.id, status: 'saving', modelAssetId: null }
    if (!asset) {
      await prisma.modelGeneration.updateMany({ where, data: { status: 'ready', paid: null } })
      continue
    }
    const { count } = await prisma.modelGeneration.updateMany({
      where,
      data: { status: 'saved', modelAssetId: asset.id, savedAt: now, glbRef: null },
    })
    if (count > 0 && generation.glbRef) await deleteObjects([generation.glbRef])
  }
}

/**
 * What the admin page shows, brought up to date first. Also the fallback that
 * collects finished jobs when a webhook was missed.
 */
export async function listGenerations(prisma, shop, now = new Date()) {
  await sweepExpired(prisma, shop, now)

  // A crash between claim and ready leaves a row "collecting"; hand it back.
  await prisma.modelGeneration.updateMany({
    where: { shop, status: 'collecting', updatedAt: { lt: new Date(now.getTime() - LIMITS.stuckMs) } },
    data: { status: 'running' },
  })

  // A crash between claiming a queued row and starting it leaves it holding a
  // slot forever; after 5 minutes give up on it (free).
  await prisma.modelGeneration.updateMany({
    where: { shop, status: 'queued', startedAt: { lt: new Date(now.getTime() - LIMITS.stuckMs) } },
    data: { status: 'failed', error: 'start_failed' },
  })

  await settleStuckSaves(prisma, shop, now)

  const running = await prisma.modelGeneration.findMany({ where: { shop, status: 'running' } })
  for (const generation of running) {
    try {
      await advanceGeneration(prisma, generation, now)
    } catch (error) {
      console.error('AI generation advance failed', generation.id, error)
    }
  }

  try {
    await startQueued(prisma, shop, now)
  } catch (error) {
    console.error('AI generation queue start failed', shop, error)
  }

  const rows = await prisma.modelGeneration.findMany({
    where: { shop, status: { in: ['queued', 'running', 'collecting', 'ready', 'saving', 'failed'] } },
    orderBy: { createdAt: 'desc' },
    take: 20,
  })
  return hideSupersededFailures(prisma, shop, rows)
}

// A failed attempt is only worth showing while it is the latest try of its
// photos. Once a retry exists (whatever became of it), that row is the one the
// merchant acts on and the old failure is just clutter.
async function hideSupersededFailures(prisma, shop, rows) {
  const failedSets = [...new Set(rows.filter((r) => r.status === 'failed').map((r) => r.photoSetId))]
  if (failedSets.length === 0) return rows
  const attempts = await prisma.modelGeneration.findMany({ where: { shop, photoSetId: { in: failedSets } } })
  const latest = new Map()
  for (const attempt of attempts) {
    const seen = latest.get(attempt.photoSetId)
    if (!seen || attempt.createdAt > seen) latest.set(attempt.photoSetId, attempt.createdAt)
  }
  return rows.filter((r) => r.status !== 'failed' || r.createdAt >= latest.get(r.photoSetId))
}
