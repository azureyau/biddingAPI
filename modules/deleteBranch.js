const { createHash } = require('node:crypto')
const { BidError } = require('./addBid')

function conflict(message) {
  throw new BidError(409, message)
}

function planBranch(rows, player, rootId, parentId) {
  const byId = new Map(rows.map(row => [String(row._id), row]))
  const root = byId.get(rootId)
  if (!root) throw new BidError(404, 'Bid no longer exists. Refresh the list.')
  if (root.universal) conflict('Universal bids cannot be deleted.')
  // response is the direct edge. previous_seq may contain an entire auction
  // including shared passes, so never use it to collect descendants.
  const ids = new Set([rootId])
  const pending = [[root, parentId]]
  const hash = createHash('sha256').update(JSON.stringify([player, rootId, parentId]))
  while (pending.length) {
    const [bid, parent] = pending.pop()
    const previous = bid.previous_seq || []
    const last = [...previous].reverse().map(id => byId.get(String(id)))
      .find(item => item && !item.universal)
    if ((parent === null && previous.length) ||
        (parent !== null && (!last || String(last._id) !== parent))) {
      conflict('The auction path has changed or is inconsistent. Check the parent bid.')
    }
    hash.update(JSON.stringify(bid))
    for (const ref of bid.response || []) {
      const id = String(ref)
      const child = byId.get(id)
      if (!child) conflict('Broken response link. Check this branch before deleting.')
      if (child.universal) continue
      if (ids.has(id)) conflict('Duplicate, shared or circular response link. Nothing deleted.')
      ids.add(id)
      pending.push([child, String(bid._id)])
    }
  }

  // Check inbound references from every other bid in this profile.
  let links = 0
  for (const row of rows) {
    if (ids.has(String(row._id))) continue
    for (const id of row.response || []) {
      if (!ids.has(String(id))) continue
      if (String(row._id) === parentId && String(id) === rootId && !row.universal) links++
      else conflict('Another bid shares this branch. Nothing deleted.')
    }
    if (row.previous_seq?.some(id => ids.has(String(id)))) {
      conflict('Another auction depends on this branch. Nothing deleted.')
    }
  }
  if (links !== (parentId === null ? 0 : 1)) conflict('Parent link changed. Refresh the list.')
  return {
    ids: [...ids],
    preview: {
      player, rootId, parentId, bidName: root.bidName, meaning: root.meaning,
      count: ids.size, revision: hash.digest('hex'),
    },
  }
}

async function processBranch(Model, player, rootId, body, deleting) {
  const { parentId, revision } = body || {}
  if (parentId !== null && (typeof parentId !== 'string' || !/^[a-f0-9]{24}$/.test(parentId))) {
    throw new BidError(400, 'Specify the current parent ID or null for an opening.')
  }
  if (deleting && (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))) {
    throw new BidError(400, 'Preview this branch before deleting it.')
  }
  const read = async session => {
    const rows = await Model.find({}).session(session).lean()
    return planBranch(rows, player, rootId, parentId)
  }
  if (!deleting) return (await read(null)).preview
  return Model.db.transaction(async session => {
    const { ids, preview } = await read(session)
    if (preview.revision !== revision) conflict('Branch changed. Preview again before deleting.')
    if (parentId !== null) {
      const result = await Model.updateOne(
        { _id: parentId, response: rootId }, { $pull: { response: rootId } }, { session }
      )
      if (result.modifiedCount !== 1) conflict('Parent changed. Nothing deleted.')
    }
    const result = await Model.deleteMany(
      { _id: { $in: ids }, universal: { $ne: true } }, { session }
    )
    if (result.deletedCount !== ids.length) conflict('Incomplete deletion. Transaction cancelled.')
    return { player, rootId, deletedCount: result.deletedCount }
  }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } })
}

function branchHandler(db, deleting) {
  return async (req, res, next) => {
    if (req.user?.userName !== 'jeff') {
      return res.status(403).json({ message: 'Only jeff can delete bid branches.' })
    }
    try {
      const { playerName } = req.params
      const result = await processBranch(db.Biddinglist[playerName], playerName,
        req.query.objID.toLowerCase(), req.body, deleting)
      return res.json(result)
    } catch (error) {
      if (error instanceof BidError) return res.status(error.status).json({ message: error.message })
      return next(error)
    }
  }
}

module.exports = { branchHandler, planBranch, processBranch }
