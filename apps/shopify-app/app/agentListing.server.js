/**
 * Whether a store's try-on frames appear in the public A2A agent's AI shopping
 * search. Stored in ShopSetting; a missing row means listed (the default).
 */

/** true/false, or null when the setting could not be read (never guess "listed"). */
export async function getAgentListing(db, shop) {
  try {
    const row = await db.shopSetting.findUnique({ where: { shop }, select: { listedInAgentSearch: true } })
    return row ? row.listedInAgentSearch !== false : true
  } catch (error) {
    console.error('agent listing read failed', error)
    return null
  }
}

/** True only when the shop opted out. Throws if the setting cannot be read. */
export async function isOptedOut(db, shop) {
  const row = await db.shopSetting.findUnique({ where: { shop }, select: { listedInAgentSearch: true } })
  return row?.listedInAgentSearch === false
}

export async function setAgentListing(db, shop, listed) {
  const value = listed === true
  const save = db.shopSetting.upsert({
    where: { shop },
    create: { shop, listedInAgentSearch: value },
    update: { listedInAgentSearch: value },
  })
  if (value) return save
  // Opting out drops the shop's catalog rows in the same transaction: either
  // both happen or the error reaches the caller and nothing is reported saved.
  const [row] = await db.$transaction([save, db.tryonCatalogItem.deleteMany({ where: { shop } })])
  return row
}

/** Workspace action for intent=set-agent-listing; `listed` must be "true" or "false". */
export async function handleAgentListingAction({ form, db, shop }) {
  const raw = form.get('listed')
  if (raw !== 'true' && raw !== 'false') {
    return { ok: false, error: 'Choose whether to list your frames.' }
  }
  const listed = raw === 'true'
  try {
    await setAgentListing(db, shop, listed)
  } catch (error) {
    console.error('agent listing save failed', error)
    return { ok: false, error: 'Could not save that. Try again.' }
  }
  return { ok: true, listedInAgentSearch: listed }
}
