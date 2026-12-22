// Best-effort fixed-window limiter, per server instance. Vercel runs several
// instances, so this only blunts bursts; the limits that protect spending
// (AI starts per day/week, plan allowance) live in the database and are
// enforced by generations.server.js regardless.
const windows = new Map()
const MAX_KEYS = 10_000

export function allowRequest(key, limit, windowMs, now = Date.now()) {
  let entry = windows.get(key)
  if (!entry || now - entry.start >= windowMs) {
    if (windows.size >= MAX_KEYS) windows.clear()
    entry = { start: now, count: 0 }
    windows.set(key, entry)
  }
  entry.count += 1
  return entry.count <= limit
}

export function resetRateLimits() {
  windows.clear()
}
