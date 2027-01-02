// Shared by the anonymous daily counters (tryonPageVisits, tryonFailures, tryonAnalytics).
import { isbot } from 'isbot'

export const DAY_MS = 24 * 60 * 60 * 1000

export function utcMidnight(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

/**
 * True for search, social and AI crawlers, which are not shoppers. The browser
 * name is only looked at, never stored.
 * shortcut: a crawler posing as a normal browser still counts; check the sender's
 * address too if the counts stay implausible.
 */
export const isCrawler = (request) => isbot(request.headers.get('user-agent'))

/**
 * Runs a bookkeeping write. Never throws and never waits longer than
 * `timeoutMs`: a slow or failing database must not slow or break the page.
 */
export async function bookkeep(write, timeoutMs = 300) {
  let timer
  try {
    const writing = Promise.resolve(write())
    writing.catch(() => {}) // a late rejection after the timeout must not go unhandled
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
    await Promise.race([writing, timeout])
  } catch {
    // swallowed on purpose
  } finally {
    clearTimeout(timer)
  }
}
