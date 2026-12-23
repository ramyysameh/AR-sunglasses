import db from '../db.server.js'
import { getDesignByToken, presignDesignFile } from '../engraveStore.server.js'
import { TOKEN_RE, DOWNLOAD_EXPIRES_IN, SAFE_HEADERS, notFound, hasFile } from '../engraveDownload.server.js'

// Resource route: 302 to a 5-minute presigned S3 URL, as an attachment named
// <code>-<file>. The file name is checked against a strict whitelist first.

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
    filename: `${design.code}-${file}`,
  })
  return new Response(null, { status: 302, headers: { ...SAFE_HEADERS, Location: url } })
}
