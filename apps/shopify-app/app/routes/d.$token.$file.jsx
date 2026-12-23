import db from '../db.server.js'
import { getDesignByToken, presignDesignFile } from '../engraveStore.server.js'
import { TOKEN_RE, DOWNLOAD_EXPIRES_IN, SAFE_HEADERS, notFound, hasFile } from '../engraveDownload.server.js'

// Resource route: 302 to a 5-minute presigned S3 URL, as an attachment named
// <code>-<file> (originals: <code>-<side>-original.<jpg|png|webp>, from the
// type saved on the face). The file name is checked against a strict whitelist first.

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

function downloadName(design, file) {
  const side = /^(front|back)\.orig$/.exec(file)?.[1]
  if (!side) return `${design.code}-${file}`
  // The upload route only accepts these three types; a face saved without one is a JPEG guess.
  return `${design.code}-${side}-original.${EXT[design[side]?.photoType] ?? 'jpg'}`
}

export const loader = async ({ params }) => {
  const { token, file } = params
  if (!TOKEN_RE.test(token ?? '')) return notFound()
  const design = await getDesignByToken(db, token)
  if (!design || !hasFile(design, file)) return notFound()

  const url = await presignDesignFile({
    shop: design.shop,
    id: design.id,
    name: file,
    expiresIn: DOWNLOAD_EXPIRES_IN,
    download: true,
    filename: downloadName(design, file),
  })
  return new Response(null, { status: 302, headers: { ...SAFE_HEADERS, Location: url } })
}
