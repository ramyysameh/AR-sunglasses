import db from '../db.server.js'
import { getDesignByToken, presignDesignFile } from '../engraveStore.server.js'
import { TOKEN_RE, PREVIEW_EXPIRES_IN, esc, htmlResponse, notFound, isBlank, isPhoto } from '../engraveDownload.server.js'

// Workshop page for one custom-engraved order line: previews + real-size files.
// Server-rendered HTML only (no React page); never cached, never indexed.

const faceLabel = (face) => {
  if (!face || face.kind === 'blank') return 'Blank'
  if (face.kind === 'photo') return face.photoKind === 'logo' ? 'Logo (photo)' : 'Portrait (photo)'
  return `Text${face.text ? `: ${face.text}` : ''}`
}

export const loader = async ({ params }) => {
  const token = params.token
  if (!TOKEN_RE.test(token ?? '')) return notFound()
  const design = await getDesignByToken(db, token)
  if (!design) return notFound()

  const backBlank = isBlank(design.back)
  const base = `/d/${token}`
  const previewNames = ['preview-model.jpg', 'preview-front.jpg', ...(backBlank ? [] : ['preview-back.jpg'])]
  const previews = await Promise.all(
    previewNames.map(async (name) => {
      try {
        return { name, url: await presignDesignFile({ shop: design.shop, id: design.id, name, expiresIn: PREVIEW_EXPIRES_IN }) }
      } catch {
        return null
      }
    }),
  )

  const links = [
    ['front.svg', 'Front (SVG)'],
    ['front.pdf', 'Front (PDF)'],
    ...(backBlank ? [] : [['back.svg', 'Back (SVG)'], ['back.pdf', 'Back (PDF)']]),
    ['both.pdf', 'Both faces (PDF)'],
    ...(isPhoto(design.front) ? [['front.orig', 'Front original upload']] : []),
    ...(!backBlank && isPhoto(design.back) ? [['back.orig', 'Back original upload']] : []),
  ]
  const date = design.createdAt ? new Date(design.createdAt).toISOString().slice(0, 10) : ''

  const html = `<!doctype html>
<html lang="en" dir="auto">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Engraving ${esc(design.code)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;max-width:52rem;margin:1.5rem auto;padding:0 1rem;color:#111}
h1{margin:0 0 .25rem}dl{display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1rem}dt{font-weight:600}dd{margin:0}
.previews{display:flex;flex-wrap:wrap;align-items:flex-start;gap:1rem}.previews img{max-width:16rem;height:auto;border:1px solid #ccc}
ul.files{padding:0;list-style:none}ul.files li{margin:.4rem 0}ul.files a{font-weight:600}
@media print{ul.files{display:none}}
</style>
</head>
<body>
<h1>${esc(design.code)}</h1>
<dl>
<dt>Date</dt><dd>${esc(date)}</dd>
<dt>Product</dt><dd>${esc(design.productId)}</dd>
<dt>Front</dt><dd>${esc(faceLabel(design.front))}</dd>
<dt>Back</dt><dd>${esc(faceLabel(design.back))}</dd>
</dl>
<h2>Previews</h2>
<div class="previews">
${previews.filter(Boolean).map((p) => `<img src="${esc(p.url)}" alt="${esc(p.name)}">`).join('\n')}
</div>
<h2>Files</h2>
<ul class="files">
${links.map(([f, label]) => `<li><a href="${esc(`${base}/${f}`)}">${esc(label)}</a></li>`).join('\n')}
</ul>
</body>
</html>`
  return htmlResponse(html)
}
