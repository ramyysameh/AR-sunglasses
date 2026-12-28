// Wording and small decisions for the Create in bulk page (app.bulk.jsx).
// No state and no server imports, so they are testable on their own.
import { failureMessage } from './components/AiModelFlow'

const POLL_MS = 20_000
const OUTAGE_MS = 60_000

/** The groups of the batch, in the order the tabs show them. */
export const TABS = [
  { id: 'review', label: 'Ready to review' },
  { id: 'making', label: 'Being made' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'failed', label: 'Failed' },
  { id: 'saved', label: 'Saved' },
]

/** Open on what needs the merchant: models to review, then whatever has something in it. */
export function defaultTab(counts) {
  return TABS.find((tab) => counts[tab.id] > 0)?.id ?? 'review'
}

const plural = (count, one, many) => (count === 1 ? one : many)

const NOTES = {
  has_tryon: 'Already has try-on',
  in_batch: 'Already in the batch',
  in_progress: 'A model is already on the Models page',
  few_photos: 'Needs at least 3 photos',
}

/** Why a product cannot be ticked, or null when it can. */
export const candidateNote = (status) => NOTES[status] ?? null

export function batchSummary(products) {
  if (products.length === 0) return 'No active products found here.'
  const count = (status) => products.filter((product) => product.status === status).length
  const [ready, has, few, inBatch, inProgress] = ['ready', 'has_tryon', 'few_photos', 'in_batch', 'in_progress'].map(count)
  return [
    `${ready} ${plural(ready, 'product', 'products')} can be made.`,
    has > 0 && `${has} already ${plural(has, 'has', 'have')} try-on.`,
    few > 0 && `${few} ${plural(few, 'has', 'have')} fewer than 3 photos.`,
    inBatch > 0 && `${inBatch} ${plural(inBatch, 'is', 'are')} already in the batch.`,
    inProgress > 0 && `${inProgress} ${plural(inProgress, 'has', 'have')} an unsaved model on the Models page.`,
  ].filter(Boolean).join(' ')
}

export function chunk(list, size) {
  const parts = []
  for (let i = 0; i < list.length; i += size) parts.push(list.slice(i, i + size))
  return parts
}

/** How long the caps make a batch take, so a big one is no surprise. */
export function etaMessage(count, { perDay, perWeek }) {
  if (count <= 0) return null
  if (count <= perDay) {
    return `Up to ${perDay} models are started a day, so these can all start today if you have not made others.`
  }
  if (count <= perWeek) {
    return `Up to ${perDay} models are started a day, so this takes about ${Math.ceil(count / perDay)} days.`
  }
  return `Up to ${perDay} models are started a day and ${perWeek} a week, so this takes about ${Math.ceil(count / perWeek)} weeks.`
}

/** The notice that stays on the page when the plan has no room for some products. */
export function overPlanNotice({ queued, overPlan }) {
  if (!overPlan) return null
  const left = queued > 0
    ? `${overPlan} ${plural(overPlan, 'product was', 'products were')} left out: your plan does not have enough AI models left.`
    : 'Nothing was added: your plan does not have enough AI models left.'
  return `${left} Finished models you have not saved count too, so save or discard those on the Models page, or move to a bigger plan.`
}

export function startSummary({ queued, alreadyQueued, overPlan }) {
  return [
    queued > 0 ? `${queued} ${plural(queued, 'product', 'products')} added to the batch.` : 'Nothing was added.',
    alreadyQueued > 0 && `${alreadyQueued} ${plural(alreadyQueued, 'was', 'were')} already in it.`,
    overPlan > 0 && `${overPlan} ${plural(overPlan, 'was', 'were')} left out because your plan does not have enough AI models left.`,
  ].filter(Boolean).join(' ')
}

/** `saved` counts every saved model; `unmapped` those not put on their product (the plan's product limit). */
export function saveSummary({ saved, unmapped, failed }) {
  const live = saved - unmapped
  return [
    live > 0 && `${live} ${plural(live, 'model', 'models')} saved and added to ${plural(live, 'its product', 'their products')}.`,
    unmapped > 0 && `${unmapped} ${plural(unmapped, 'was', 'were')} saved to your library but not added to ${plural(unmapped, 'its product', 'their products')}.`,
    failed > 0 && `${failed} could not be saved.`,
  ].filter(Boolean).join(' ')
}

export function pausedMessage(code, { perDay, perWeek }) {
  switch (code) {
    case 'DAILY_LIMIT':
      return `Paused: today's limit of ${perDay} models is reached. The rest start by themselves within a day.`
    case 'WEEKLY_LIMIT':
      return `Paused: this week's limit of ${perWeek} models is reached. The rest start by themselves after Sunday.`
    case 'NO_PLAN':
      return 'Paused: choose a plan to continue the batch.'
    case 'ALLOWANCE_USED':
    case 'FREE_MODEL_USED':
      return 'Paused: all the AI models in your plan are used. Upgrade your plan to continue the batch.'
    case 'PROVIDER':
      return 'Paused: the AI service is not answering right now. We will try again by ourselves.'
    default:
      return null
  }
}

/** How far the whole batch is. A failed product is finished too: nothing more happens to it by itself. */
export function batchProgress(counts) {
  const total = TABS.reduce((sum, { id }) => sum + counts[id], 0)
  const finished = total - counts.waiting - counts.making
  return {
    finished,
    total,
    // Rounded down, so the bar is only full when everything is finished.
    percent: total ? Math.floor((finished / total) * 100) : 0,
    text: `${finished} of ${total} ${plural(total, 'product', 'products')} finished${counts.failed ? ` (${counts.failed} failed)` : ''}`,
  }
}

const STEPS = {
  photos: 'Getting the photos ready',
  queued: 'Next in line',
  finishing: 'Checking the finished model',
}

/** What is happening to a product that is being made. */
export function makingText({ step, minutes }) {
  if (STEPS[step]) return STEPS[step]
  return minutes > 0 ? `Building the 3D model, ${minutes} min so far` : 'Building the 3D model, just started'
}

const FAILURES = {
  TOO_FEW_PHOTOS: 'This product has fewer than 3 different photos. Add photos to it, then try again.',
  PRODUCT_NOT_FOUND: 'This product is no longer in your store.',
  BAD_PHOTO: "One of this product's photos can't be used. Use JPG, PNG or WebP photos of 10 MB or less, then try again.",
  START_FAILED: "We couldn't start this one after 3 attempts. Try again.",
}

export const failureText = (error) => FAILURES[error] ?? failureMessage(error)

/** Milliseconds until the open page should move the batch on, or null when it is at rest. */
export function continueDelay(counts, paused) {
  if (counts.waiting + counts.making === 0) return null
  return paused === 'PROVIDER' ? OUTAGE_MS : POLL_MS
}
