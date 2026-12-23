import { describe, it, expect } from 'vitest'
import { createFakePrisma } from './helpers/fakePrisma.js'
import {
  engraveEnabled,
  ENGRAVE_LIMITS,
  reserveEngraveAttempt,
  releaseEngraveAttempts,
} from '../app/engraveGate.server.js'
import { parseShopList } from '../app/photoTryon.server.js'

const NOW = new Date('2026-12-23T12:00:00Z')
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600_000)
const args = (over = {}) => ({ shop: 'luly.myshopify.com', clientKey: 'c1', kind: 'ai', now: NOW, ...over })

describe('engraveEnabled', () => {
  const shops = parseShopList('luly.myshopify.com')
  it('allows only listed shops', () => {
    expect(engraveEnabled('luly.myshopify.com', shops)).toBe(true)
    expect(engraveEnabled('LULY.myshopify.com', shops)).toBe(true)
    expect(engraveEnabled('other.myshopify.com', shops)).toBe(false)
    expect(engraveEnabled(undefined, shops)).toBe(false)
  })
  it('an empty list enables no shop', () => {
    const none = parseShopList('')
    expect(engraveEnabled('luly.myshopify.com', none)).toBe(false)
  })
})

describe('limits', () => {
  it('has the agreed defaults', () => {
    expect(ENGRAVE_LIMITS).toEqual({ perClient: 10, perShop: 300, textPerClient: 100 })
  })
})

describe('reserveEngraveAttempt', () => {
  it('allows perClient ai attempts then throws LIMIT_CLIENT', async () => {
    const db = createFakePrisma()
    for (let i = 0; i < ENGRAVE_LIMITS.perClient; i++) await reserveEngraveAttempt(db, args())
    await expect(reserveEngraveAttempt(db, args())).rejects.toMatchObject({ code: 'LIMIT_CLIENT' })
  })

  it('ignores reservations older than 24 h', async () => {
    const db = createFakePrisma()
    for (let i = 0; i < 10; i++) db.engraveAttempt.rows.push({ id: `old${i}`, shop: 'luly.myshopify.com', clientKey: 'c1', kind: 'ai', createdAt: hoursAgo(25) })
    await expect(reserveEngraveAttempt(db, args())).resolves.toHaveLength(1)
  })

  it('count 2 with 9 used throws and creates no rows', async () => {
    const db = createFakePrisma()
    await reserveEngraveAttempt(db, args({ count: 9 }))
    await expect(reserveEngraveAttempt(db, args({ count: 2 }))).rejects.toMatchObject({ code: 'LIMIT_CLIENT' })
    expect(db.engraveAttempt.rows).toHaveLength(9)
  })

  it('returns one id per reserved attempt', async () => {
    const db = createFakePrisma()
    const ids = await reserveEngraveAttempt(db, args({ count: 3 }))
    expect(ids).toHaveLength(3)
    expect(new Set(ids).size).toBe(3)
    expect(db.engraveAttempt.rows.map((r) => r.id).sort()).toEqual([...ids].sort())
  })

  it('300 ai rows for the shop -> LIMIT_SHOP', async () => {
    const db = createFakePrisma()
    for (let i = 0; i < 300; i++) db.engraveAttempt.rows.push({ id: `s${i}`, shop: 'luly.myshopify.com', clientKey: `k${i}`, kind: 'ai', createdAt: hoursAgo(1) })
    await expect(reserveEngraveAttempt(db, args({ clientKey: 'fresh' }))).rejects.toMatchObject({ code: 'LIMIT_SHOP' })
  })

  it('shop limit counts only ai rows; text is not capped per shop', async () => {
    const db = createFakePrisma()
    for (let i = 0; i < 300; i++) db.engraveAttempt.rows.push({ id: `t${i}`, shop: 'luly.myshopify.com', clientKey: `k${i}`, kind: 'text', createdAt: hoursAgo(1) })
    await expect(reserveEngraveAttempt(db, args({ clientKey: 'fresh' }))).resolves.toHaveLength(1)
    await expect(reserveEngraveAttempt(db, args({ clientKey: 'fresh2', kind: 'text' }))).resolves.toHaveLength(1)
  })

  it('text and ai do not count against each other per client', async () => {
    const db = createFakePrisma()
    for (let i = 0; i < 10; i++) await reserveEngraveAttempt(db, args({ kind: 'text' }))
    await expect(reserveEngraveAttempt(db, args({ kind: 'ai' }))).resolves.toHaveLength(1)
    for (let i = 0; i < 9; i++) await reserveEngraveAttempt(db, args({ kind: 'ai' }))
    await expect(reserveEngraveAttempt(db, args({ kind: 'text' }))).resolves.toHaveLength(1)
  })

  it('text is capped at textPerClient', async () => {
    const db = createFakePrisma()
    await reserveEngraveAttempt(db, args({ kind: 'text', count: ENGRAVE_LIMITS.textPerClient }))
    await expect(reserveEngraveAttempt(db, args({ kind: 'text' }))).rejects.toMatchObject({ code: 'LIMIT_CLIENT' })
  })
})

describe('releaseEngraveAttempts', () => {
  it('removes exactly the given rows', async () => {
    const db = createFakePrisma()
    const a = await reserveEngraveAttempt(db, args({ count: 3 }))
    const b = await reserveEngraveAttempt(db, args({ clientKey: 'c2' }))
    await releaseEngraveAttempts(db, a.slice(0, 2))
    expect(db.engraveAttempt.rows.map((r) => r.id).sort()).toEqual([a[2], b[0]].sort())
  })
  it('is a no-op for an empty list', async () => {
    const db = createFakePrisma()
    await reserveEngraveAttempt(db, args())
    await releaseEngraveAttempts(db, [])
    expect(db.engraveAttempt.rows).toHaveLength(1)
  })
})
