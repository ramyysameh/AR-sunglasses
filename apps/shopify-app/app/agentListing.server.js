/**
 * Whether a store's try-on frames appear in the public A2A agent's AI shopping
 * search. Stored in ShopSetting; a missing row means listed (the default).
 */

export async function getAgentListing(db, shop) {
  try {
    const row = await db.shopSetting.findUnique({ where: { shop }, select: { listedInAgentSearch: true } })
    return row ? row.listedInAgentSearch !== false : true
  } catch (error) {
    // Display only; the catalog sweep reads the table itself and fails closed.
    console.error('agent listing read failed', error)
    return true
  }
}

export async function setAgentListing(db, shop, listed) {
  const value = listed === true
  return db.shopSetting.upsert({
    where: { shop },
    create: { shop, listedInAgentSearch: value },
    update: { listedInAgentSearch: value },
  })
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
