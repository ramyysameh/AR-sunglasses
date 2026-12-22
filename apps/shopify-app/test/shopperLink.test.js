import { describe, expect, it } from 'vitest'
import {
  TRY_PAGE_ORIGIN,
  isValidHandle,
  parseTryonSize,
  shopperLinkUrl,
  visitSource,
} from '../app/shopperLink.js'

describe('parseTryonSize', () => {
  it.each([
    ['1.6', 1.6],
    ['0.1', 0.5],
    ['99', 2.5],
    ['abc', 1],
    ['', 1],
    [null, 1],
    [undefined, 1],
    ['-1', 0.5],
    ['1e9', 2.5],
    ['NaN', 1],
    [' ', 1],
    [false, 1],
    [[], 1],
    [' 1.6 ', 1.6],
  ])('parses %j -> %j', (input, expected) => {
    expect(parseTryonSize(input)).toBe(expected)
  })
})

describe('shopperLinkUrl', () => {
  const O = 'https://ar-sunglasses-tryon.vercel.app'
  it('builds a bare link on our domain', () => {
    expect(TRY_PAGE_ORIGIN).toBe(O)
    expect(shopperLinkUrl('gripz-co.myshopify.com', 'classic-aviator')).toBe(`${O}/try/gripz-co/classic-aviator`)
  })
  it('adds size and utm_source', () => {
    expect(shopperLinkUrl('gripz-co.myshopify.com', 'classic-aviator', { size: 1.6, source: 'store' })).toBe(
      `${O}/try/gripz-co/classic-aviator?size=1.6&utm_source=store`,
    )
  })
  it('omits size when it is 1', () => {
    expect(shopperLinkUrl('a.myshopify.com', 'a', { size: 1 })).toBe(`${O}/try/a/a`)
  })
  it.each(['"><script>', '../x', 'a?b', '{{x}}', 'Bad', ''])('throws on bad handle %j', (h) => {
    expect(() => shopperLinkUrl('a.myshopify.com', h)).toThrow(TypeError)
  })
  it.each(['evil.com', 'a.myshopify.com.evil.com', '"><x.myshopify.com', 'https://a.myshopify.com', '', '.myshopify.com', 'A.myshopify.com'])(
    'throws on bad shop %j',
    (shop) => {
      expect(() => shopperLinkUrl(shop, 'a')).toThrow(TypeError)
    },
  )
  it('clamps and sanitises size', () => {
    const s = 'a.myshopify.com'
    expect(shopperLinkUrl(s, 'a', { size: 99 })).toBe(`${O}/try/a/a?size=2.5`)
    expect(shopperLinkUrl(s, 'a', { size: NaN })).toBe(`${O}/try/a/a`)
    expect(shopperLinkUrl(s, 'a', { size: 'abc' })).toBe(`${O}/try/a/a`)
    expect(shopperLinkUrl(s, 'a', { size: Infinity })).toBe(`${O}/try/a/a`)
    expect(shopperLinkUrl(s, 'a', { size: 1.6 })).toBe(`${O}/try/a/a?size=1.6`)
  })
})

describe('visitSource', () => {
  it.each([
    [{ utmSource: 'chatgpt.com' }, 'chatgpt'],
    [{ utmSource: 'https://chatgpt.com/' }, 'chatgpt'],
    [{ utmSource: 'store' }, 'store'],
    [{ utmSource: 'ar-tryon-agent' }, 'agent'],
    [{ referer: 'https://www.perplexity.ai/search?q=x' }, 'perplexity'],
    [{ referer: 'https://gemini.google.com/app' }, 'gemini'],
    [{ referer: 'https://www.google.com/' }, 'google'],
    [{ referer: 'https://claude.ai/chat/1' }, 'claude'],
    [{ referer: 'https://copilot.microsoft.com/' }, 'copilot'],
    [{ referer: 'https://www.bing.com/' }, 'bing'],
    [{ referer: 'https://chat.openai.com/' }, 'chatgpt'],
    [{ referer: 'https://example.org/' }, 'other'],
    [{ referer: 'https://notchatgpt.com/' }, 'other'],
    [{ referer: 'https://chatgpt.com.evil.net/' }, 'other'],
    [{ referer: 'https://chatgpt.com@evil.net/' }, 'other'],
    [{ referer: 'not a url' }, 'direct'],
    [{}, 'direct'],
    [{ utmSource: 'chatgpt.com', referer: 'https://www.google.com/' }, 'chatgpt'],
  ])('%j -> %s', (input, expected) => {
    expect(visitSource(input)).toBe(expected)
  })
})

describe('isValidHandle', () => {
  it.each([
    ['classic-aviator', true],
    ['Classic', false],
    ['{{x}}', false],
    ['', false],
    ['-a', false],
    ['café', false],
    ['a'.repeat(255), true],
    ['a'.repeat(256), false],
  ])('%j -> %s', (h, expected) => {
    expect(isValidHandle(h)).toBe(expected)
  })
})
