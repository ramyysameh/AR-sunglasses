// Shared bits of the workshop download routes (/d/<token>, /d/<token>/<file>).
// The token is a capability (32 lowercase hex chars): anything else is treated
// exactly like an unknown design, with no database lookup.

export const TOKEN_RE = /^[0-9a-f]{32}$/

// Exactly the objects saveDesign stores that a workshop may download. Anything
// else is refused before it can reach presign.
export const DOWNLOAD_FILES = new Set(['front.svg', 'front.pdf', 'back.svg', 'back.pdf', 'both.pdf', 'front.orig', 'back.orig'])
export const PREVIEW_FILES = ['preview-model.jpg', 'preview-front.jpg', 'preview-back.jpg']

export const PREVIEW_EXPIRES_IN = 600
export const DOWNLOAD_EXPIRES_IN = 300

export const SAFE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  // The token is in the URL: keep it out of any Referer.
  'Referrer-Policy': 'no-referrer',
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c])

export const htmlResponse = (body, status = 200) =>
  new Response(body, { status, headers: { ...SAFE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' } })

/** One page for unknown, malformed and deleted designs: reveals nothing. */
export const notFound = () =>
  htmlResponse(
    `<!doctype html><html lang="en" dir="auto"><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>Not found</h1><p>This design link is not valid, or the design has been deleted.</p></body></html>`,
    404,
  )

export const isBlank = (face) => !face || face.kind === 'blank'
export const isPhoto = (face) => face?.kind === 'photo'

/** Whether this design actually has the given downloadable file. */
export function hasFile(design, name) {
  if (!DOWNLOAD_FILES.has(name)) return false
  if (name.startsWith('back.') && isBlank(design.back)) return false
  if (name === 'front.orig') return isPhoto(design.front)
  if (name === 'back.orig') return isPhoto(design.back)
  return true
}
