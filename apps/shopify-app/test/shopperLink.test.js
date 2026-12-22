import { describe, expect, it } from 'vitest'
import {
  TRYON_PROXY_PATH,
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
  it('builds a bare link', () => {
    expect(TRYON_PROXY_PATH).toBe('/apps/try-on')
    expect(shopperLinkUrl('https://shop.com', 'classic-aviator')).toBe(
      'https://shop.com/apps/try-on/classic-aviator',
    )
  })
  it('adds size and utm_source', () => {
    expect(shopperLinkUrl('https://shop.com', 'classic-aviator', { size: 1.6, source: 'store' })).toBe(
      'https://shop.com/apps/try-on/classic-aviator?size=1.6&utm_source=store',
    )
  })
  it('omits size when it is 1', () => {
    expect(shopperLinkUrl('https://shop.com', 'a', { size: 1 })).toBe('https://shop.com/apps/try-on/a')
  })
  it.each(['"><script>', '../x', 'a?b', '{{x}}', 'Bad', ''])('throws on bad handle %j', (h) => {
    expect(() => shopperLinkUrl('https://shop.com', h)).toThrow(TypeError)
  })
  it.each(['javascript:alert(1)', 'http://shop.com', 'garbage', 'https://s.com"><img'])('throws on bad origin %j', (o) => {
    expect(() => shopperLinkUrl(o, 'a')).toThrow(TypeError)
  })
  it('drops path, query and fragment from the origin', () => {
    expect(shopperLinkUrl('https://shop.com/some/path?q=1#f', 'h')).toBe('https://shop.com/apps/try-on/h')
  })
  it('clamps and sanitises size', () => {
    expect(shopperLinkUrl('https://shop.com', 'a', { size: 99 })).toBe('https://shop.com/apps/try-on/a?size=2.5')
    expect(shopperLinkUrl('https://shop.com', 'a', { size: NaN })).toBe('https://shop.com/apps/try-on/a')
    expect(shopperLinkUrl('https://shop.com', 'a', { size: 'abc' })).toBe('https://shop.com/apps/try-on/a')
    expect(shopperLinkUrl('https://shop.com', 'a', { size: Infinity })).toBe('https://shop.com/apps/try-on/a')
    expect(shopperLinkUrl('https://shop.com', 'a', { size: 1.6 })).toBe('https://shop.com/apps/try-on/a?size=1.6')
  })
  it('does not double the slash', () => {
    expect(shopperLinkUrl('https://shop.com/', 'a')).toBe('https://shop.com/apps/try-on/a')
  })
})

describe('visitSource', () => {
  it.each([
    [{ utmSource: 'chatgpt.com' }, 'chatgpt'],
    [{ utmSource: 'https://chatgpt.com/' }, 'chatgpt'],
    [{ utmSource: 'store' }, 'store'],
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
