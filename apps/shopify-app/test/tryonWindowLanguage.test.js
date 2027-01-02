import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { tryonCore } from './helpers/tryonCore.js'

const read = (path) => readFileSync(`extensions/tryon-button/${path}`, 'utf8')
const collection = read('snippets/tryon_collection.liquid')
const LANG = '&lang={{ request.locale.iso_code | url_encode }}'

describe('the try-on window gets the store’s language', () => {
  it('on a product page and from a collection card', () => {
    expect(tryonCore.match(/src="{{ engine_url }}[^"]*"/)[0]).toContain(LANG)
    // The script appends the product to this address, so the language comes before it.
    expect(collection.match(/data-engine-url="[^"]*"/)[0]).toMatch(/&lang={{ request\.locale\.iso_code \| url_encode }}&productId="$/)
  })

  it('and so do the names screen readers give the window and its close button', () => {
    for (const source of [tryonCore, collection]) {
      expect(source).toContain(`aria-label="{{ 'tryon.dialog_label' | t | escape }}"`)
      expect(source).toContain(`aria-label="{{ 'tryon.close' | t | escape }}"`)
    }
  })

  it.each(['ar', 'bg', 'fr'])('%s has every text of the theme extension', (code) => {
    const keys = (words) => Object.entries(words).flatMap(([group, texts]) => Object.keys(texts).map((key) => `${group}.${key}`)).sort()
    const words = JSON.parse(read(`locales/${code}.json`))
    expect(keys(words)).toEqual(keys(JSON.parse(read('locales/en.default.json'))))
    expect(keys(words)).toContain('tryon.close')
  })
})
