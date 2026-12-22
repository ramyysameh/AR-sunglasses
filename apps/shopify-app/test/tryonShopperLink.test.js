import { readFileSync } from 'node:fs'
import { describe, it, expect, vi } from 'vitest'

// The live Try-on control is a real link to the public shopper try-on page
// (<app>/try/<store>/<handle>), so shopping agents and open-in-new-tab reach a
// working page. A plain click must still open the dialog on the product page,
// exactly as the button did. And the app embed adds JSON-LD that points agents
// at the same page. All of it ships in the storefront snippet, read as text.
const liquid = readFileSync(
  new URL('../extensions/tryon-button/snippets/tryon_core.liquid', import.meta.url),
  'utf8',
)
const scriptBody = liquid.slice(liquid.indexOf('<script>') + '<script>'.length, liquid.indexOf('</script>'))
const styles = liquid.slice(liquid.indexOf('<style>'), liquid.indexOf('</style>'))

const PAGE_URL_RE =
  /\{\{ app_origin \}\}\/try\/\{\{ shop\.permanent_domain \| remove: '\.myshopify\.com' \}\}\/\{\{ product\.handle \}\}/

// The opening tag of the live try-on link.
const linkTag = () => {
  const start = liquid.indexOf('<a class="ar-tryon__open"')
  return start === -1 ? '' : liquid.slice(start, liquid.indexOf('>', start) + 1)
}

// The page URL, as the snippet captures it once for the link and the JSON-LD.
const capturedPageUrl = () => {
  const m = liquid.match(/\{% capture tryon_page_url %\}([^]*?)\{% endcapture %\}/)
  return m ? m[1] : ''
}

describe('live try-on link markup', () => {
  it('is an <a class="ar-tryon__open"> inside the tryon_enabled branch', () => {
    const tag = linkTag()
    expect(tag).not.toBe('')
    const enabledAt = liquid.indexOf('{% if tryon_enabled %}')
    expect(enabledAt).toBeGreaterThan(-1)
    expect(liquid.indexOf('<a class="ar-tryon__open"')).toBeGreaterThan(enabledAt)
    // No live-try-on <button> left behind.
    expect(liquid).not.toMatch(/<button class="ar-tryon__open"/)
  })

  it('is nofollow and announces the dialog', () => {
    const tag = linkTag()
    expect(tag).toContain('rel="nofollow"')
    expect(tag).toContain('aria-haspopup="dialog"')
  })

  it('links to <app_origin>/try/<store subdomain>/<handle>', () => {
    expect(capturedPageUrl()).toMatch(PAGE_URL_RE)
    // Capture keeps every character: no stray whitespace outside the tags.
    expect(capturedPageUrl().replace(/\{\{[^}]*\}\}/g, '')).not.toMatch(/\s/)
    expect(linkTag()).toMatch(/href="\{\{ tryon_page_url \}\}\?utm_source=store/)
    // app_origin is the existing constant, not a second copy of the host.
    expect(liquid).toMatch(/\{% assign app_origin = 'https:\/\/ar-sunglasses-tryon\.vercel\.app' %\}/)
  })

  it('adds size= only when the merchant changed the glasses size', () => {
    expect(linkTag()).toMatch(
      /href="\{\{ tryon_page_url \}\}\?utm_source=store\{% if gscale != 1 %\}&size=\{\{ gscale \}\}\{% endif %\}"/,
    )
  })

  it('names its dialog in a data attribute (commandfor only works on <button>)', () => {
    expect(linkTag()).toMatch(/data-ar-tryon-dialog="\{\{ dialog_id \}\}"/)
    expect(liquid).toMatch(/<dialog id="\{\{ dialog_id \}\}"/)
  })

  it('keeps the photo try-on control a <button> with commandfor', () => {
    expect(liquid).toMatch(
      /<button class="ar-tryon__open ar-tryon__open--photo[^"]*" type="button" commandfor="\{\{ photo_dialog_id \}\}" command="show-modal">/,
    )
  })
})

describe('link look', () => {
  it('keeps the control looking like the button', () => {
    const base = styles.match(/\n {2}\.ar-tryon__open \{([^}]*)\}/)
    expect(base).not.toBeNull()
    expect(base[1]).toMatch(/display: inline-flex;/)
    expect(base[1]).toMatch(/text-decoration: none;/)
    expect(base[1]).toMatch(/cursor: pointer;/)
    expect(base[1]).toMatch(/color: var\(--ar-tryon-label, #ffffff\);/)
    expect(base[1]).toMatch(/box-sizing: border-box;/)
  })

  it('wins over theme link colours and underlines in every state', () => {
    // Filled: the label colour. Outline: the button colour, as for the button.
    expect(styles).toMatch(
      /\.ar-tryon a\.ar-tryon__open,\s*\.ar-tryon a\.ar-tryon__open:hover,\s*\.ar-tryon a\.ar-tryon__open:visited,\s*\.ar-tryon a\.ar-tryon__open:focus\s*\{\s*color: var\(--ar-tryon-label, #ffffff\);\s*text-decoration: none;/,
    )
    expect(styles).toMatch(
      /\.ar-tryon\.ar-tryon--outline a\.ar-tryon__open,\s*\.ar-tryon\.ar-tryon--outline a\.ar-tryon__open:hover,\s*\.ar-tryon\.ar-tryon--outline a\.ar-tryon__open:visited,\s*\.ar-tryon\.ar-tryon--outline a\.ar-tryon__open:focus\s*\{\s*color: var\(--ar-tryon-color, #171717\);/,
    )
  })
})

describe('JSON-LD for shopping agents', () => {
  const ldStart = liquid.indexOf('<script type="application/ld+json">')
  const ld = ldStart === -1 ? '' : liquid.slice(ldStart, liquid.indexOf('</script>', ldStart))

  it('renders a ViewAction', () => {
    expect(ld).toContain('"@type": "ViewAction"')
  })

  it('renders only for the app embed, only with try-on, never in the theme editor', () => {
    const before = liquid.slice(0, ldStart)
    const open = before.lastIndexOf("{% if tryon_enabled and placement == 'embed' %}")
    expect(open).toBeGreaterThan(-1)
    const designGuard = before.lastIndexOf('{% unless request.design_mode %}')
    expect(designGuard).toBeGreaterThan(open)
    // Both blocks are still open at the script (inner ifs are balanced).
    const depth = (text, opener, closer) =>
      (text.match(opener) || []).length - (text.match(closer) || []).length
    expect(depth(before.slice(open), /\{% if /g, /\{% endif %\}/g)).toBe(1)
    expect(depth(before.slice(designGuard), /\{% unless /g, /\{% endunless %\}/g)).toBe(1)
    // Kept away from the dedupe script, which finds its root as the element
    // right before it, and out of the tests' first-<script> slice.
    expect(ldStart).toBeGreaterThan(liquid.indexOf('</style>'))
  })

  it('uses the exact copy, with every interpolated string through | json', () => {
    expect(ld).toContain('"@context": "https://schema.org"')
    expect(ld).toContain('"@id": {{ tryon_ld_id | json }}')
    expect(liquid).toMatch(/\{% assign tryon_ld_id = request\.origin \| append: product\.url \| append: '#product' %\}/)
    expect(ld).toContain('"name": "Virtual try-on with your camera"')
    expect(ld).toContain('"description": "See this frame on your own face, live, in the browser. No app needed."')
    expect(ld).toContain('"target": {{ tryon_ld_target | json }}')
    expect(ld).toMatch(/"provider": \{\s*"@type": "Organization",\s*"name": "AR Try-on by Zendo Labs",\s*"url": "https:\/\/zendolabs\.org\/ar-try-on\/"\s*\}/)
    // No raw {{ }} output outside | json.
    const outputs = ld.match(/\{\{[^}]*\}\}/g) || []
    expect(outputs.length).toBe(2)
    outputs.forEach((o) => expect(o).toMatch(/\| json \}\}$/))
  })

  it('targets the link URL without utm_source, keeping size', () => {
    expect(liquid).toMatch(
      /\{% capture tryon_ld_target %\}\{\{ tryon_page_url \}\}\{% if gscale != 1 %\}\?size=\{\{ gscale \}\}\{% endif %\}\{% endcapture %\}/,
    )
    const target = liquid.match(/\{% capture tryon_ld_target %\}([^]*?)\{% endcapture %\}/)[1]
    expect(target).not.toContain('utm_source')
  })
})

// ---- Script behaviour, against minimal DOM stand-ins (see tryonBlockDedupe).

class Element {}
class HTMLButtonElement {}

function makeDialog() {
  return {
    open: false,
    showModal: vi.fn(function () { this.open = true }),
    close: vi.fn(function () { this.open = false }),
  }
}

function setup({ nativeCommands = false, noDialog = false } = {}) {
  const dialog = makeDialog()
  const root = {
    dataset: {},
    classList: { contains: (c) => c === 'ar-tryon' },
    remove() {},
    querySelector: (sel) => (sel === '.ar-tryon__dialog' && !noDialog ? dialog : null),
  }
  // The <a>, or its inner <span>/<svg>: closest() finds the link either way.
  const link = Object.assign(new Element(), {
    tagName: 'A',
    classList: { contains: (c) => c === 'ar-tryon__open' },
    getAttribute: (name) => (name === 'data-ar-tryon-dialog' ? 'ar-tryon-dialog-embed-1' : null),
  })
  link.closest = (sel) => {
    if (sel === '.ar-tryon') return root
    if (sel.split(',').map((s) => s.trim()).some((s) => s === 'a.ar-tryon__open' || s === '.ar-tryon__open')) return link
    return null
  }
  // Window capture listeners run first; document ones only if propagation
  // was not stopped (the order a real click takes).
  const windowListeners = {}
  const listeners = {}
  const Button = class extends HTMLButtonElement {}
  if (nativeCommands) Button.prototype.command = ''
  const window = {
    addEventListener: (type, fn, capture) => {
      if (capture === true) (windowListeners[type] ||= []).push(fn)
    },
  }
  const document = {
    currentScript: { previousElementSibling: root },
    readyState: 'complete',
    querySelectorAll: () => [root],
    getElementById: (id) => (id === 'ar-tryon-dialog-embed-1' && !noDialog ? dialog : null),
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn) },
  }
  new Function('window', 'document', 'fetch', 'Element', 'HTMLButtonElement', scriptBody)(
    window, document, () => Promise.resolve(), Element, Button,
  )
  const fire = (type, init = {}) => {
    const event = { target: link, button: 0, defaultPrevented: false, stopped: false, ...init }
    event.preventDefault = vi.fn(() => { event.defaultPrevented = true })
    event.stopPropagation = vi.fn(() => { event.stopped = true })
    ;(windowListeners[type] || []).forEach((fn) => fn(event))
    if (!event.stopped) (listeners[type] || []).forEach((fn) => fn(event))
    return event
  }
  return { dialog, fire, listeners }
}

describe('opening the dialog from the link', () => {
  for (const nativeCommands of [false, true]) {
    const where = nativeCommands ? 'with' : 'without'
    it(`opens the dialog and stays on the page on a plain click (${where} Invoker Commands)`, () => {
      const { dialog, fire } = setup({ nativeCommands })
      const event = fire('click')
      expect(event.preventDefault).toHaveBeenCalledTimes(1)
      expect(dialog.showModal).toHaveBeenCalledTimes(1)
      // Kept from theme handlers that would navigate to the href themselves.
      expect(event.stopPropagation).toHaveBeenCalledTimes(1)
    })
  }

  it('lets the link navigate when its dialog is missing', () => {
    const { dialog, fire } = setup({ noDialog: true })
    const event = fire('click')
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(dialog.showModal).not.toHaveBeenCalled()
  })

  for (const mod of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
    it(`lets a ${mod} click follow the link to the try-on page`, () => {
      const { dialog, fire } = setup()
      const event = fire('click', { [mod]: true })
      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(dialog.showModal).not.toHaveBeenCalled()
    })
  }

  it('lets a middle click follow the link', () => {
    const { dialog, fire } = setup()
    const event = fire('click', { button: 1 })
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(dialog.showModal).not.toHaveBeenCalled()
  })

  it('does not reopen a dialog that is already open', () => {
    const { dialog, fire } = setup()
    fire('click')
    fire('click')
    expect(dialog.showModal).toHaveBeenCalledTimes(1)
  })

  it('opens on Space, which a link would otherwise ignore (Enter already clicks)', () => {
    const { dialog, fire } = setup()
    const event = fire('keydown', { key: ' ' })
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(dialog.showModal).toHaveBeenCalledTimes(1)
  })

  it('ignores other keys', () => {
    const { dialog, fire } = setup()
    const event = fire('keydown', { key: 'a' })
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(dialog.showModal).not.toHaveBeenCalled()
  })

  it('keeps the close-time iframe reset that stops the camera', () => {
    const { listeners } = setup()
    expect(listeners.close).toHaveLength(1)
    expect(scriptBody).toMatch(/frame\.replaceWith\(frame\.cloneNode\(false\)\)/)
  })
})
