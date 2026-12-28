import { randomUUID } from 'node:crypto'

// In-memory stand-in for the parts of Prisma that generations.server.js uses
// (modelGeneration, modelAsset.findUnique by id and findMany, freeModelClaim),
// so its tests never touch the shared Neon database. Supports equality,
// { in }, { not }, { gte } and { lt } filters, orderBy { createdAt: 'desc' },
// and plain-value updates -- nothing more. Anything else THROWS instead of
// quietly matching the wrong rows, and NULL follows SQL: it never satisfies
// gte / lt / not.
const OPERATORS = ['in', 'not', 'gte', 'lt', 'contains']
const unsupported = (what) => new Error(`fakePrisma: unsupported ${what}`)
const isPlainObject = (v) => v !== null && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)
const isNil = (v) => v === null || v === undefined

function matches(row, where = {}) {
  return Object.entries(where).every(([key, cond]) => {
    if (['OR', 'AND', 'NOT'].includes(key)) throw unsupported(`where key ${key}`)
    const value = row[key]
    if (isPlainObject(cond)) {
      for (const op of Object.keys(cond)) {
        if (!OPERATORS.includes(op)) throw unsupported(`filter operator ${op} on ${key}`)
      }
      if ('in' in cond && !cond.in.includes(value)) return false
      if ('not' in cond) {
        if (isNil(value)) return false
        if (value === cond.not) return false
      }
      if ('gte' in cond && (isNil(value) || !(value >= cond.gte))) return false
      if ('lt' in cond && (isNil(value) || !(value < cond.lt))) return false
      if ('contains' in cond && (isNil(value) || !String(value).includes(cond.contains))) return false
      return true
    }
    if (value instanceof Date && cond instanceof Date) return value.getTime() === cond.getTime()
    if (cond === null) return isNil(value)
    return value === cond
  })
}

function idOnly(where, method) {
  const keys = Object.keys(where ?? {})
  if (keys.length !== 1 || keys[0] !== 'id') throw unsupported(`${method} where ${JSON.stringify(keys)}; only { id } is supported`)
  return where.id
}

function checkOrderBy(orderBy) {
  if (orderBy === undefined) return
  const keys = isPlainObject(orderBy) ? Object.keys(orderBy) : []
  if (keys.length !== 1 || keys[0] !== 'createdAt' || orderBy.createdAt !== 'desc') {
    throw unsupported(`orderBy ${JSON.stringify(orderBy)}; only { createdAt: 'desc' } is supported`)
  }
}

// Prisma ignores undefined fields; operator objects ({ increment: 1 }) are not
// modelled, so refuse them. Arrays (photoRefs) and Json columns (calibration)
// are stored as-is.
const JSON_FIELDS = ['calibration', 'front', 'back', 'modelEllipse', 'closeupMark']
function checkedData(data, method) {
  const out = {}
  for (const [key, value] of Object.entries(data ?? {})) {
    if (value === undefined) continue
    if (isPlainObject(value) && !JSON_FIELDS.includes(key)) {
      throw unsupported(`${method} data operator object on ${key}`)
    }
    out[key] = value
  }
  return out
}

const DEFAULTS = {
  retryIndex: 0,
  photoSource: 'upload',
  productId: null,
  productTitle: null,
  productHandle: null,
  autoRetried: false,
  providerJobId: null,
  error: null,
  glbRef: null,
  calibration: null,
  paid: null,
  chargeReported: false,
  modelAssetId: null,
  startedAt: null,
  savedAt: null,
}

export function createFakePrisma() {
  const rows = []
  const copy = (row) => (row ? { ...row } : null)
  const modelGeneration = {
    rows,
    async create({ data }) {
      const now = new Date()
      const fields = checkedData(data, 'create')
      const row = { id: randomUUID(), ...DEFAULTS, createdAt: now, ...fields, updatedAt: fields.updatedAt ?? now }
      rows.push(row)
      return copy(row)
    },
    async findUnique({ where }) {
      const id = idOnly(where, 'findUnique')
      return copy(rows.find((row) => row.id === id))
    },
    async findFirst({ where }) {
      return copy(rows.find((row) => matches(row, where)))
    },
    async findMany({ where, orderBy, take } = {}) {
      checkOrderBy(orderBy)
      let out = rows.filter((row) => matches(row, where))
      if (orderBy) out = [...out].sort((a, b) => b.createdAt - a.createdAt)
      if (take) out = out.slice(0, take)
      return out.map(copy)
    },
    async count({ where } = {}) {
      return rows.filter((row) => matches(row, where)).length
    },
    async update({ where, data }) {
      const id = idOnly(where, 'update')
      const fields = checkedData(data, 'update')
      const row = rows.find((r) => r.id === id)
      if (!row) throw new Error(`fakePrisma: no row ${id}`)
      Object.assign(row, fields, { updatedAt: new Date() })
      return copy(row)
    },
    async updateMany({ where, data }) {
      const fields = checkedData(data, 'updateMany')
      const hit = rows.filter((row) => matches(row, where))
      for (const row of hit) Object.assign(row, fields, { updatedAt: new Date() })
      return { count: hit.length }
    },
    async delete({ where }) {
      const id = idOnly(where, 'delete')
      const index = rows.findIndex((row) => row.id === id)
      if (index < 0) throw new Error(`fakePrisma: no row ${id}`)
      return copy(rows.splice(index, 1)[0])
    },
    async deleteMany({ where }) {
      const keep = rows.filter((row) => !matches(row, where))
      const count = rows.length - keep.length
      rows.splice(0, rows.length, ...keep)
      return { count }
    },
  }
  // saveGeneration / listGenerations only look an asset up by id; tests seed
  // `assets` (id -> row) directly. Nothing else is modelled.
  const assets = new Map()
  const modelAsset = {
    assets,
    async findUnique({ where }) {
      const id = idOnly(where, 'modelAsset.findUnique')
      return copy(assets.get(id))
    },
    async findMany({ where } = {}) {
      return [...assets.values()].filter((asset) => matches(asset, where)).map(copy)
    },
  }
  // The one free model of an unpaid shop, keyed by shop. findUnique by shop,
  // upsert and updateMany are all generations.server.js uses; tests read and
  // seed `rows` directly.
  const claims = []
  const freeModelClaim = {
    rows: claims,
    async findUnique({ where }) {
      const keys = Object.keys(where ?? {})
      if (keys.length !== 1 || keys[0] !== 'shop') throw unsupported(`freeModelClaim.findUnique where ${JSON.stringify(keys)}`)
      return copy(claims.find((claim) => claim.shop === where.shop))
    },
    async upsert({ where, create, update }) {
      const keys = Object.keys(where ?? {})
      if (keys.length !== 1 || keys[0] !== 'shop') throw unsupported(`freeModelClaim.upsert where ${JSON.stringify(keys)}`)
      const existing = claims.find((claim) => claim.shop === where.shop)
      if (existing) {
        Object.assign(existing, checkedData(update, 'freeModelClaim.upsert'))
        return copy(existing)
      }
      const row = { claimedAt: new Date(), consumedAt: null, ...checkedData(create, 'freeModelClaim.upsert') }
      claims.push(row)
      return copy(row)
    },
    async updateMany({ where, data }) {
      const fields = checkedData(data, 'freeModelClaim.updateMany')
      const hit = claims.filter((claim) => matches(claim, where))
      for (const claim of hit) Object.assign(claim, fields)
      return { count: hit.length }
    },
  }
  // Per-shopper / per-shop attempt counter (engraveGate.server.js): count,
  // createMany (rows may carry their own id) and deleteMany by filter.
  const attempts = []
  const engraveAttempt = {
    rows: attempts,
    async count({ where } = {}) {
      return attempts.filter((row) => matches(row, where)).length
    },
    async createMany({ data }) {
      const now = new Date()
      for (const item of data) attempts.push({ id: randomUUID(), createdAt: now, ...checkedData(item, 'engraveAttempt.createMany') })
      return { count: data.length }
    },
    async deleteMany({ where }) {
      const keep = attempts.filter((row) => !matches(row, where))
      const count = attempts.length - keep.length
      attempts.splice(0, attempts.length, ...keep)
      return { count }
    },
  }
  // Custom-engraving designs (engraveStore.server.js). Unique token / code
  // violations throw a P2002-coded error like Prisma; findMany adds
  // cursor + skip (cursor { id }); updateMany/delete/deleteMany as above.
  const designs = []
  const designDefaults = { variantId: null, status: 'preview', keep: false, inCartAt: null }
  const engraveDesign = {
    rows: designs,
    async create({ data }) {
      const fields = checkedData(data, 'engraveDesign.create')
      for (const unique of ['token', 'code']) {
        if (designs.some((row) => row[unique] === fields[unique])) {
          throw Object.assign(new Error(`Unique constraint failed on ${unique}`), { code: 'P2002' })
        }
      }
      const row = { id: randomUUID(), ...designDefaults, createdAt: new Date(), ...fields }
      designs.push(row)
      return copy(row)
    },
    async findUnique({ where }) {
      const keys = Object.keys(where ?? {})
      if (keys.length !== 1 || !['id', 'token', 'code'].includes(keys[0])) throw unsupported(`engraveDesign.findUnique where ${JSON.stringify(keys)}`)
      return copy(designs.find((row) => row[keys[0]] === where[keys[0]]))
    },
    async findMany({ where, orderBy, take, cursor, skip = 0 } = {}) {
      checkOrderBy(orderBy)
      let out = designs.filter((row) => matches(row, where))
      if (orderBy) out = [...out].sort((a, b) => b.createdAt - a.createdAt)
      if (cursor) {
        const at = out.findIndex((row) => row.id === cursor.id)
        out = at < 0 ? [] : out.slice(at)
      }
      out = out.slice(skip)
      if (take) out = out.slice(0, take)
      return out.map(copy)
    },
    async updateMany({ where, data }) {
      const fields = checkedData(data, 'engraveDesign.updateMany')
      const hit = designs.filter((row) => matches(row, where))
      for (const row of hit) Object.assign(row, fields)
      return { count: hit.length }
    },
    async delete({ where }) {
      const id = idOnly(where, 'engraveDesign.delete')
      const index = designs.findIndex((row) => row.id === id)
      if (index < 0) throw new Error(`fakePrisma: no row ${id}`)
      return copy(designs.splice(index, 1)[0])
    },
    async deleteMany({ where }) {
      const keep = designs.filter((row) => !matches(row, where))
      const count = designs.length - keep.length
      designs.splice(0, designs.length, ...keep)
      return { count }
    },
  }
  // Custom-engraving templates (engraveTemplates.server.js): one row per
  // (shop, productId). findUnique / upsert / update take the compound
  // { shop_productId: { shop, productId } } key, as Prisma does.
  const templates = []
  const templateDefaults = {
    holeDmm: null, holeOffsetMm: null, border: 'none', includeOutline: true, mirror: false, hairlineMm: 0.1,
    rimFontMm: 2.6, backOptionName: null, backEngravedValue: null, backBlankValue: null, modelPhotoRef: null,
    modelEllipse: null, closeupPhotoRef: null, closeupMark: null, enabled: false,
  }
  const compoundKey = (where, method) => {
    const key = where?.shop_productId
    if (Object.keys(where ?? {}).length !== 1 || !key) throw unsupported(`engraveTemplate.${method} where ${JSON.stringify(Object.keys(where ?? {}))}`)
    return key
  }
  const findTemplate = ({ shop, productId }) => templates.find((row) => row.shop === shop && row.productId === productId)
  const engraveTemplate = {
    rows: templates,
    async findUnique({ where }) {
      return copy(findTemplate(compoundKey(where, 'findUnique')))
    },
    async findMany({ where } = {}) {
      return templates.filter((row) => matches(row, where)).map(copy)
    },
    async upsert({ where, create, update }) {
      const existing = findTemplate(compoundKey(where, 'upsert'))
      if (existing) {
        Object.assign(existing, checkedData(update, 'engraveTemplate.upsert'), { updatedAt: new Date() })
        return copy(existing)
      }
      const row = { id: randomUUID(), ...templateDefaults, ...checkedData(create, 'engraveTemplate.upsert'), updatedAt: new Date() }
      templates.push(row)
      return copy(row)
    },
    async update({ where, data }) {
      const row = findTemplate(compoundKey(where, 'update'))
      if (!row) throw new Error('fakePrisma: no engraveTemplate row')
      Object.assign(row, checkedData(data, 'engraveTemplate.update'), { updatedAt: new Date() })
      return copy(row)
    },
    async deleteMany({ where }) {
      const keep = templates.filter((row) => !matches(row, where))
      const count = templates.length - keep.length
      templates.splice(0, templates.length, ...keep)
      return { count }
    },
  }
  // Bulk creation queue (bulkCreate.server.js) and per-visitor analytics rows
  // (tryonAnalytics.server.js): plain tables with one compound unique key.
  // orderBy { createdAt: 'asc' } is what the bulk queue reads in.
  const table = (name, uniqueKey, defaults) => {
    const list = []
    const clash = (fields) => list.some((row) => uniqueKey.every((key) => matches(row, { [key]: fields[key] })))
    const insert = (data, method) => {
      const fields = checkedData(data, `${name}.${method}`)
      if (clash(fields)) throw Object.assign(new Error(`Unique constraint failed on ${name}`), { code: 'P2002' })
      const now = new Date()
      const row = { id: randomUUID(), ...defaults, createdAt: now, updatedAt: now, ...fields }
      list.push(row)
      return row
    }
    const select = ({ where, orderBy, take, skip = 0 } = {}) => {
      let out = list.filter((row) => matches(row, where))
      if (orderBy) {
        if (Object.keys(orderBy).length !== 1 || !['asc', 'desc'].includes(orderBy.createdAt)) throw unsupported(`${name} orderBy ${JSON.stringify(orderBy)}`)
        const sign = orderBy.createdAt === 'asc' ? 1 : -1
        out = [...out].sort((a, b) => sign * (a.createdAt - b.createdAt))
      }
      out = out.slice(skip)
      return (take ? out.slice(0, take) : out).map(copy)
    }
    return {
      rows: list,
      async create({ data }) { return copy(insert(data, 'create')) },
      async createMany({ data, skipDuplicates = false }) {
        let count = 0
        for (const item of data) {
          if (skipDuplicates && clash(item)) continue
          insert(item, 'createMany')
          count += 1
        }
        return { count }
      },
      async findFirst(args) { return select(args)[0] ?? null },
      async findMany(args) { return select(args) },
      async count({ where } = {}) { return select({ where }).length },
      async groupBy({ by, where, _sum = {} }) {
        const seen = new Map()
        for (const row of select({ where })) {
          const id = by.map((key) => row[key]).join('|')
          const group = seen.get(id) ?? { ...Object.fromEntries(by.map((key) => [key, row[key]])), _sum: {} }
          for (const key of Object.keys(_sum)) group._sum[key] = (group._sum[key] ?? 0) + row[key]
          seen.set(id, group)
        }
        return [...seen.values()]
      },
      async updateMany({ where, data }) {
        const fields = checkedData(data, `${name}.updateMany`)
        const hit = list.filter((row) => matches(row, where))
        for (const row of hit) Object.assign(row, fields, { updatedAt: new Date() })
        return { count: hit.length }
      },
      async deleteMany({ where } = {}) {
        const keep = list.filter((row) => !matches(row, where))
        const count = list.length - keep.length
        list.splice(0, list.length, ...keep)
        return { count }
      },
    }
  }
  const bulkItem = table('bulkItem', ['shop', 'productId'], {
    productHandle: null, imageUrl: null, status: 'waiting', error: null, attempts: 0, generationId: null, claimedAt: null,
  })
  const tryonVisitorDay = table('tryonVisitorDay', ['shop', 'day', 'visitor'], {
    viewedAt: null, triedAt: null, cartAt: null, boughtAt: null,
  })
  // Clicks per product and day; upsert knows only { opens: { increment } }.
  const tryonProductDay = table('tryonProductDay', ['shop', 'day', 'productId'], { opens: 0 })
  tryonProductDay.upsert = async ({ where, create, update }) => {
    const key = where.shop_day_productId
    const row = tryonProductDay.rows.find((item) => matches(item, key))
    if (!row) return tryonProductDay.create({ data: create })
    row.opens += update.opens.increment
    return copy(row)
  }
  const prisma = {
    bulkItem,
    tryonVisitorDay,
    tryonProductDay,
    modelGeneration,
    engraveDesign,
    engraveTemplate,
    engraveAttempt,
    modelAsset,
    freeModelClaim,
    locks: [],
    async $executeRaw(_strings, ...values) {
      prisma.locks.push(values)
      return 1
    },
    async $transaction(fn) {
      return fn(prisma)
    },
  }
  return prisma
}
