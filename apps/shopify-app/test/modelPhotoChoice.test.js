import { describe, it, expect } from 'vitest'
import { chooseModelPhotos } from '../app/modelPhotoChoice.js'

const img = (id, url = `https://cdn.shopify.com/${id}.jpg?v=1`) => ({ id, url })
const ids = (images) => images.map((i) => i.id)

describe('chooseModelPhotos', () => {
  it('takes the first four photos of a one-colour product', () => {
    expect(ids(chooseModelPhotos(['a', 'b', 'c', 'd', 'e'].map((i) => img(i))))).toEqual(['a', 'b', 'c', 'd'])
  })

  it('stops at the first photo of another colour, so two colours are not mixed', () => {
    const images = ['black1', 'black2', 'black3', 'red1', 'red2', 'red3'].map((i) => img(i))
    expect(ids(chooseModelPhotos(images, ['black1', 'red1']))).toEqual(['black1', 'black2', 'black3'])
  })

  it('allows a general photo before the first colour', () => {
    const images = ['hero', 'black1', 'black2', 'black3', 'red1'].map((i) => img(i))
    expect(ids(chooseModelPhotos(images, ['black1', 'red1']))).toEqual(['hero', 'black1', 'black2', 'black3'])
  })

  it('falls back to the first photos when one colour has too few of its own', () => {
    const images = ['black', 'red', 'blue', 'green', 'pink'].map((i) => img(i))
    expect(ids(chooseModelPhotos(images, ['black', 'red', 'blue']))).toEqual(['black', 'red', 'blue', 'green'])
  })

  it('counts the same picture once', () => {
    const images = [img('a', 'https://cdn.shopify.com/x.jpg?v=1'), img('b', 'https://cdn.shopify.com/x.jpg?v=2'), img('c'), img('d')]
    expect(ids(chooseModelPhotos(images))).toEqual(['a', 'c', 'd'])
  })

  it('returns nothing when there are fewer than three different photos', () => {
    expect(chooseModelPhotos([img('a'), img('b')])).toEqual([])
    expect(chooseModelPhotos([])).toEqual([])
  })
})
