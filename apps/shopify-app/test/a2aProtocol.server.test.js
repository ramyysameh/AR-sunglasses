import { describe, it, expect, vi, beforeEach } from 'vitest'

const search = vi.hoisted(() => {
  class AgentInputError extends Error {}
  return { AgentInputError, findTryonFrames: vi.fn(), getTryonLink: vi.fn() }
})
vi.mock('../app/agentSearch.server.js', () => search)

const { handleA2aRequest } = await import('../app/a2aProtocol.server.js')

const FRAME = (title, storeName) => ({
  title, storeName, storeDomain: 'shop.example', price: { min: 10, max: 10, currency: 'USD' },
  imageUrl: null, productUrl: 'https://shop.example/products/x', tryOnUrl: 'https://app.example/try/x',
})
const rpc = (method, params, id = 7) => ({ jsonrpc: '2.0', id, method, params })
const msg = (parts) => ({ message: { role: 'user', messageId: 'm1', parts } })
const deps = { prisma: {}, now: new Date('2026-12-23T00:00:00Z') }

beforeEach(() => {
  search.findTryonFrames.mockReset()
  search.getTryonLink.mockReset()
  search.findTryonFrames.mockResolvedValue({ frames: [FRAME('Round Black', 'Ar Store'), FRAME('Aviator', 'Other')], excludedOtherCurrency: 0 })
})

describe('SendMessage', () => {
  it('runs find_tryon_frames from a data part', async () => {
    const body = rpc('SendMessage', msg([{ data: { skill: 'find_tryon_frames', query: 'round' }, mediaType: 'application/json' }]))
    const { status, json } = await handleA2aRequest(body, deps)
    expect(status).toBe(200)
    expect(json.jsonrpc).toBe('2.0')
    expect(json.id).toBe(7)
    const message = json.result.message
    expect(message.role).toBe('agent')
    expect(typeof message.messageId).toBe('string')
    expect(message.parts[0].text).toMatch(/^Found 2 frames/)
    expect(message.parts[0].text).toContain('Round Black from Ar Store; Aviator from Other')
    expect(message.parts[0].text).toContain("Open a frame's tryOnUrl on the shopper's own phone or computer to try it on.")
    expect(message.parts[0].text).not.toMatch(/https?:/)
    expect(message.parts[1].mediaType).toBe('application/json')
    expect(message.parts[1].data.skill).toBe('find_tryon_frames')
    expect(message.parts[1].data.frames).toHaveLength(2)
    expect(search.findTryonFrames).toHaveBeenCalledWith(deps.prisma, { query: 'round', maxPrice: undefined, currency: undefined, limit: undefined }, deps.now)
  })

  it('passes price, currency and limit filters through', async () => {
    const body = rpc('SendMessage', msg([{ data: { skill: 'find_tryon_frames', query: 'aviator', maxPrice: 80, currency: 'USD', limit: 3 } }]))
    await handleA2aRequest(body, deps)
    expect(search.findTryonFrames).toHaveBeenCalledWith(deps.prisma, { query: 'aviator', maxPrice: 80, currency: 'USD', limit: 3 }, deps.now)
  })

  it('treats a text part as a find query with no price parsing', async () => {
    const { json } = await handleA2aRequest(rpc('SendMessage', msg([{ text: 'aviator under 80' }])), deps)
    expect(json.result.message.parts[0].text).toMatch(/^Found/)
    expect(search.findTryonFrames).toHaveBeenCalledWith(deps.prisma, { query: 'aviator under 80', maxPrice: undefined, currency: undefined, limit: undefined }, deps.now)
  })

  it('accepts the v0.3 part shapes under the message/send alias', async () => {
    const a = await handleA2aRequest(rpc('message/send', msg([{ kind: 'text', text: 'round' }])), deps)
    expect(a.json.result.message.parts[0].text).toMatch(/^Found/)
    const b = await handleA2aRequest(rpc('message/send', msg([{ kind: 'data', data: { skill: 'find_tryon_frames', query: 'x' } }])), deps)
    expect(b.json.result.message.parts[1].data.skill).toBe('find_tryon_frames')
  })

  it('says so when nothing matches', async () => {
    search.findTryonFrames.mockResolvedValue({ frames: [], excludedOtherCurrency: 0 })
    const { json } = await handleA2aRequest(rpc('SendMessage', msg([{ text: 'zzz' }])), deps)
    expect(json.result.message.parts[0].text).toBe('No frames you can try on matched that search.')
    expect(json.result.message.parts[1].data.frames).toEqual([])
  })

  it('mentions other currencies only when a currency was asked for and some were left out', async () => {
    search.findTryonFrames.mockResolvedValue({ frames: [FRAME('A', 'S')], excludedOtherCurrency: 4 })
    const withCur = await handleA2aRequest(rpc('SendMessage', msg([{ data: { skill: 'find_tryon_frames', query: 'a', currency: 'USD' } }])), deps)
    expect(withCur.json.result.message.parts[0].text).toContain('There are also frames priced in other currencies.')
    expect(withCur.json.result.message.parts[0].text).not.toMatch(/\b4\b/)
    const without = await handleA2aRequest(rpc('SendMessage', msg([{ data: { skill: 'find_tryon_frames', query: 'a' } }])), deps)
    expect(without.json.result.message.parts[0].text).not.toContain('other currencies')
  })

  it('runs get_tryon_link', async () => {
    search.getTryonLink.mockResolvedValue({ hasTryon: true, tryOnUrl: 'https://app.example/try/y', title: 'Sappada', storeName: 'Gripz', productUrl: 'https://gripz.co/products/sappada-brown' })
    const body = rpc('SendMessage', msg([{ data: { skill: 'get_tryon_link', productUrl: 'https://gripz.co/products/sappada-brown' } }]))
    const { status, json } = await handleA2aRequest(body, deps)
    expect(status).toBe(200)
    const [text, data] = json.result.message.parts
    expect(text.text).toContain('Sappada')
    expect(text.text).not.toMatch(/https?:/)
    expect(data.data).toMatchObject({ skill: 'get_tryon_link', hasTryon: true, tryOnUrl: 'https://app.example/try/y' })
    expect(search.getTryonLink).toHaveBeenCalledWith(deps.prisma, { store: undefined, handle: undefined, productUrl: 'https://gripz.co/products/sappada-brown' }, deps.now)
  })

  it('reports a frame with no try-on in plain words', async () => {
    search.getTryonLink.mockResolvedValue({ hasTryon: false, reason: 'unknown_store' })
    const { json } = await handleA2aRequest(rpc('SendMessage', msg([{ data: { skill: 'get_tryon_link', productUrl: 'https://nope.example/products/x' } }])), deps)
    expect(json.result.message.parts[0].text).toMatch(/can't be tried on/i)
    expect(json.result.message.parts[1].data).toMatchObject({ skill: 'get_tryon_link', hasTryon: false, reason: 'unknown_store' })
  })

  it('echoes string and null ids', async () => {
    const s = await handleA2aRequest(rpc('SendMessage', msg([{ text: 'a' }]), 'abc'), deps)
    expect(s.json.id).toBe('abc')
    const n = await handleA2aRequest(rpc('SendMessage', msg([{ text: 'a' }]), null), deps)
    expect(n.json.id).toBeNull()
  })
})

describe('errors', () => {
  const code = async (body) => (await handleA2aRequest(body, deps)).json.error?.code
  it('-32601 for an unknown method', async () => {
    const r = await handleA2aRequest(rpc('tasks/get', {}), deps)
    expect(r.json.error.code).toBe(-32601)
    expect(r.json.id).toBe(7)
  })
  it('-32600 for a batch or a non-request', async () => {
    expect(await code([rpc('SendMessage', {})])).toBe(-32600)
    expect(await code('hello')).toBe(-32600)
    expect(await code({ id: 1, method: 'SendMessage' })).toBe(-32600)
  })
  it('-32602 for missing message, empty parts, unknown skill, bad query', async () => {
    expect(await code(rpc('SendMessage', {}))).toBe(-32602)
    expect(await code(rpc('SendMessage', msg([])))).toBe(-32602)
    expect(await code(rpc('SendMessage', msg([{ data: { skill: 'nope' } }])))).toBe(-32602)
    expect(await code(rpc('SendMessage', msg([{ data: { skill: 'find_tryon_frames' } }])))).toBe(-32602)
    expect(await code(rpc('SendMessage', msg([{ text: '   ' }])))).toBe(-32602)
  })
  it('maps AgentInputError to -32602 with its message', async () => {
    search.findTryonFrames.mockRejectedValue(new search.AgentInputError('maxPrice must be a number'))
    const r = await handleA2aRequest(rpc('SendMessage', msg([{ data: { skill: 'find_tryon_frames', query: 'a', maxPrice: 'x' } }])), deps)
    expect(r.json.error).toMatchObject({ code: -32602, message: 'maxPrice must be a number' })
  })
  it('-32603 for an unexpected failure, without leaking its message', async () => {
    search.findTryonFrames.mockRejectedValue(new Error('db password is hunter2'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = await handleA2aRequest(rpc('SendMessage', msg([{ text: 'a' }])), deps)
    expect(r.status).toBe(500)
    expect(r.json.error.code).toBe(-32603)
    expect(JSON.stringify(r.json)).not.toContain('hunter2')
  })
})
