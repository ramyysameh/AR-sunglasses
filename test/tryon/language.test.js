import { readdirSync, readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import { LANGUAGES, pickLanguage, t, useLanguage } from '../../src/support/language.js'

const html = readFileSync('index.html', 'utf8')
const page = () => new JSDOM(html).window.document
afterEach(() => useLanguage('en', page()))

/** Every text a shopper can read: the page's own, and what the code shows. */
function shopperTexts() {
  const texts = new Set()
  for (const el of page().body.querySelectorAll('*')) {
    if (!el.childElementCount && el.textContent.trim()) texts.add(el.textContent.trim())
    for (const name of ['aria-label', 'alt']) if (el.hasAttribute(name)) texts.add(el.getAttribute(name))
  }
  const files = readdirSync('src', { recursive: true }).map((name) => `src/${name}`.replaceAll('\\', '/'))
    .filter((name) => name.endsWith('.js') && !/^src\/(config|debug|support\/language)/.test(name)) // config: model names, never shown
  for (const file of ['main.js', ...files]) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (/^\s*(\*|\/\/)|new Error\(|console\./.test(line)) continue
      for (const [, text] of line.matchAll(/'([A-Z][^'\n]* [^'\n]*)'/g)) texts.add(text)
    }
  }
  return [...texts]
}

describe('which language', () => {
  it.each([
    ['fr', [], 'fr'], ['fr-CA', [], 'fr'], ['AR', [], 'ar'], ['bg_BG', [], 'bg'],
    ['en', ['fr-FR'], 'en'], ['de', ['fr-FR'], 'en'],
    [null, ['bg-BG', 'en'], 'bg'], [null, ['en-GB', 'fr'], 'en'], ['', ['de', 'fr'], 'fr'],
    [null, ['de'], 'en'], [null, undefined, 'en'], ['constructor', [], 'en'],
  ])('store %s, browser %j: %s', (store, browser, expected) => {
    expect(pickLanguage(store, browser)).toBe(expected)
  })
})

describe.each(Object.keys(LANGUAGES))('%s', (code) => {
  const words = LANGUAGES[code]

  it('has every text a shopper can read, and no leftovers', () => {
    const texts = shopperTexts()
    expect(texts.length).toBeGreaterThan(30)
    expect(texts.filter((text) => !words[text])).toEqual([])
    expect(Object.keys(words).filter((text) => !texts.includes(text) && text !== 'Try again')).toEqual([])
  })

  // Shoppers get the built copy in the repository, which `npm run build:engine` makes.
  it('is in the built window', () => {
    const dir = 'apps/shopify-app/public/tryon/assets/'
    const built = readdirSync(dir).filter((name) => name.startsWith('main-') && name.endsWith('.js')).map((name) => readFileSync(dir + name, 'utf8')).join()
    expect(Object.values(words).filter((text) => !built.includes(text))).toEqual([])
  })

  it('names the “Try again” button as it is written on the button', () => {
    for (const [text, translated] of Object.entries(words)) {
      if (text.includes('“Try again”')) expect(translated).toContain(words['Try again'])
    }
  })
})

describe('the page', () => {
  it('is put in the language, with Arabic from right to left', () => {
    const doc = page()
    useLanguage('ar', doc)
    expect(doc.documentElement.lang).toBe('ar')
    expect(doc.documentElement.dir).toBe('rtl')
    expect(doc.getElementById('take-photo').textContent).toBe(LANGUAGES.ar['Take photo'])
    expect(doc.getElementById('photo').getAttribute('aria-label')).toBe(LANGUAGES.ar['Your photo'])
    expect(t('Added to your cart.')).toBe(LANGUAGES.ar['Added to your cart.'])
  })

  it('stays as it is in English, and leaves the store’s own words alone', () => {
    const doc = page()
    useLanguage('en', doc)
    expect(doc.documentElement.outerHTML.replace(' dir="ltr"', '')).toBe(page().documentElement.outerHTML)
    useLanguage('fr', page())
    expect(t('Il n’en reste que 1')).toBe('Il n’en reste que 1')
  })

  it('shows no English while the language is being picked', () => {
    expect(page().getElementById('loading').textContent.trim()).toBe('')
  })
})
