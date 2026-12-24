import { describe, it, expect, vi, beforeEach } from 'vitest'

// Workshop download page. The database, S3 presigning and the store module are
// mocked; nothing here touches a real bucket or DB.

const h = vi.hoisted(() => ({ design: null, lookups: [], presigns: [], presignError: null }))

vi.mock('../app/db.server.js', () => ({ default: { tag: 'db' } }))
vi.mock('../app/engraveStore.server.js', () => ({
  getDesignByToken: vi.fn(async (_db, token) => {
    h.lookups.push(token)
    return h.design && h.design.token === token ? h.design : null
  }),
  presignDesignFile: vi.fn(async (args) => {
    h.presigns.push(args)
    if (h.presignError) throw h.presignError
    return `https://s3.test/${args.shop}/${args.id}/${args.name}?sig=abc&dl=${args.download ? 1 : 0}`
  }),
}))

const page = await import('../app/routes/d.$token.jsx')
const file = await import('../app/routes/d.$token.$file.jsx')

const TOKEN = 'a'.repeat(31) + '1'
const design = (over = {}) => ({
  id: 'des-1',
  shop: 'luly.myshopify.com',
  productId: 'gid://shopify/Product/9',
  token: TOKEN,
  code: 'LU-7K2MX',
  front: { kind: 'text', text: '<script>alert(1)</script>', style: 'script' },
  back: { kind: 'text', text: 'Mom', style: 'script' },
  status: 'in_cart',
  createdAt: new Date('2026-12-20T10:00:00Z'),
  ...over,
})
const getPage = (token) => page.loader({ request: new Request(`https://app.test/d/${token}`), params: { token } })
const getFile = (token, name) =>
  file.loader({ request: new Request(`https://app.test/d/${token}/${name}`), params: { token, file: name } })

beforeEach(() => {
  h.design = design()
  h.lookups = []
  h.presigns = []
  h.presignError = null
})

describe('GET /d/<token>', () => {
  it('404s an unknown token with no shop domain or code in the body', async () => {
    h.design = design({ token: 'b'.repeat(32) })
    const res = await getPage(TOKEN)
    expect(res.status).toBe(404)
    const body = await res.text()
    expect(body).not.toContain('luly.myshopify.com')
    expect(body).not.toContain('LU-7K2MX')
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  })

  it.each(['short', 'A'.repeat(32), 'g'.repeat(32), `${'a'.repeat(32)}0`, '../etc/passwd'])(
    'rejects malformed token %s without a DB lookup',
    async (t) => {
      const res = await getPage(t)
      expect(res.status).toBe(404)
      expect(h.lookups).toEqual([])
    },
  )

  it('renders a two-face design with 5 file links, noindex and no-store headers', async () => {
    const res = await getPage(TOKEN)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('content-type')).toMatch(/text\/html.*utf-8/i)
    const body = await res.text()
    expect(body).toContain('<meta name="robots" content="noindex,nofollow">')
    expect(body).toContain('LU-7K2MX')
    for (const f of ['front.svg', 'front.pdf', 'back.svg', 'back.pdf', 'both.pdf']) {
      expect(body).toContain(`href="/d/${TOKEN}/${f}"`)
    }
    expect(body).toContain('preview-back.jpg')
  })

  // Flex rows stretch their items by default, which drew the square close-up as
  // an oval beside the taller model photo.
  it('never stretches a preview to the height of its neighbour', async () => {
    const body = await (await getPage(TOKEN)).text()
    expect(body).toMatch(/\.previews\{[^}]*align-items:flex-start/)
  })

  it('escapes stored strings', async () => {
    h.design = design({ code: '<b>LU</b>' })
    const body = await (await getPage(TOKEN)).text()
    expect(body).not.toContain('<b>LU</b>')
    expect(body).toContain('&lt;b&gt;LU&lt;/b&gt;')
  })

  it('hides back links and back preview when the back is blank (3 file links)', async () => {
    h.design = design({ back: { kind: 'blank' } })
    const body = await (await getPage(TOKEN)).text()
    expect(body).toContain(`/d/${TOKEN}/front.svg`)
    expect(body).toContain(`/d/${TOKEN}/front.pdf`)
    expect(body).toContain(`/d/${TOKEN}/both.pdf`)
    expect(body).not.toContain('back.svg')
    expect(body).not.toContain('back.pdf')
    expect(body).not.toContain('preview-back.jpg')
    expect((body.match(new RegExp(`href="/d/${TOKEN}/`, 'g')) ?? []).length).toBe(3)
  })

  it('links original uploads only for photo faces', async () => {
    h.design = design({ front: { kind: 'photo', photoKind: 'person' } })
    const body = await (await getPage(TOKEN)).text()
    expect(body).toContain(`/d/${TOKEN}/front.orig`)
    expect(body).not.toContain(`/d/${TOKEN}/back.orig`)
  })

  it('shows presigned preview URLs with a short expiry, never raw S3 paths', async () => {
    const body = await (await getPage(TOKEN)).text()
    expect(body).toContain('https://s3.test/luly.myshopify.com/des-1/preview-model.jpg?sig=abc')
    for (const p of h.presigns) expect(p.expiresIn).toBeLessThanOrEqual(600)
  })

  it('still renders when a preview cannot be presigned', async () => {
    h.presignError = new Error('s3 down')
    const res = await getPage(TOKEN)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('LU-7K2MX')
  })
})

describe('GET /d/<token>/<file>', () => {
  it('404s names outside the whitelist and never presigns them', async () => {
    for (const name of ['evil.txt', '../front.pdf', 'front.pdf/x', 'front.lineart.png', 'FRONT.PDF', 'preview-model.jpg']) {
      const res = await getFile(TOKEN, name)
      expect(res.status).toBe(404)
    }
    expect(h.presigns).toEqual([])
  })

  it('404s a malformed or unknown token', async () => {
    expect((await getFile('xyz', 'front.pdf')).status).toBe(404)
    expect(h.lookups).toEqual([])
    h.design = null
    expect((await getFile(TOKEN, 'front.pdf')).status).toBe(404)
  })

  it('302s to a 5-minute presigned attachment URL named <code>-<file>', async () => {
    const res = await getFile(TOKEN, 'front.pdf')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toContain('https://s3.test/luly.myshopify.com/des-1/front.pdf')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(h.presigns).toHaveLength(1)
    expect(h.presigns[0]).toMatchObject({ shop: 'luly.myshopify.com', id: 'des-1', name: 'front.pdf', expiresIn: 300, download: true })
    expect(h.presigns[0].filename.startsWith('LU-7K2MX')).toBe(true)
    expect(h.presigns[0].filename).toBe('LU-7K2MX-front.pdf')
  })

  it('404s back files when the back is blank', async () => {
    h.design = design({ back: { kind: 'blank' } })
    for (const name of ['back.svg', 'back.pdf', 'back.orig']) expect((await getFile(TOKEN, name)).status).toBe(404)
    expect((await getFile(TOKEN, 'both.pdf')).status).toBe(302)
  })

  it('names original uploads <code>-<side>-original.<ext> by their stored type', async () => {
    h.design = design({ front: { kind: 'photo', photoKind: 'person', photoType: 'image/png' }, back: { kind: 'photo', photoKind: 'logo', photoType: 'image/jpeg' } })
    expect((await getFile(TOKEN, 'front.orig')).status).toBe(302)
    expect((await getFile(TOKEN, 'back.orig')).status).toBe(302)
    expect(h.presigns.map((p) => [p.name, p.filename])).toEqual([
      ['front.orig', 'LU-7K2MX-front-original.png'],
      ['back.orig', 'LU-7K2MX-back-original.jpg'],
    ])
    h.presigns.length = 0
    h.design = design({ front: { kind: 'photo', photoKind: 'person', photoType: 'image/webp' } })
    await getFile(TOKEN, 'front.orig')
    expect(h.presigns[0].filename).toBe('LU-7K2MX-front-original.webp')
  })

  it('404s originals for non-photo faces, serves them for photo faces', async () => {
    expect((await getFile(TOKEN, 'front.orig')).status).toBe(404)
    h.design = design({ front: { kind: 'photo', photoKind: 'logo' } })
    expect((await getFile(TOKEN, 'front.orig')).status).toBe(302)
  })
})
