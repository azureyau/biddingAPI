class BidError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function addBid(Model, body) {
  if (!Array.isArray(body?.previous_seq) || typeof body.bidName !== 'string' ||
      typeof body.meaning !== 'string' || !body.meaning.trim()) {
    throw new BidError(400, 'Enter a bid and an explanation.')
  }
  if (body.previous_seq.some(id => typeof id !== 'string' ||
      (id !== 'p' && !/^[a-f0-9]{24}$/i.test(id)))) {
    throw new BidError(400, 'Invalid previous bid ID.')
  }
  for (const field of ['fv', 'uf', 'vul', 'non_vul']) {
    if (body[field] !== undefined && typeof body[field] !== 'boolean') {
      throw new BidError(400, 'Bid settings must be boolean.')
    }
  }
  const bidName = body.bidName.trim().toLowerCase()
  if (!/^[1-7][cdhsn]$/.test(bidName)) throw new BidError(400, 'Invalid bid name.')

  return Model.db.transaction(async (session) => {
    const previous = [...body.previous_seq]
    // Automatic passes have no ID in the UI. Resolve them in this player's collection.
    if (previous.includes('p')) {
      const pass = await Model.findOne({ universal: true, bidName: 'p' }).session(session)
      if (!pass) throw new BidError(404, 'This player has no universal pass bid.')
      for (const [i, id] of previous.entries()) if (id === 'p') previous[i] = pass._id
    }
    let parent
    const bids = previous.length ? await Model.find({ _id: { $in: previous } }).session(session) : []
    const byId = new Map(bids.map(bid => [String(bid._id), bid]))
    const visited = new Set()
    for (const id of previous) {
      const key = String(id).toLowerCase()
      const bid = byId.get(key)
      if (!bid) throw new BidError(404, 'Previous bid not found. Reload the sequence.')
      if (bid.universal) continue
      const linked = parent ? parent.response.some(ref => String(ref) === key) : !bid.previous_seq?.length
      if (!linked || visited.has(key)) throw new BidError(400, 'Invalid bid sequence.')
      visited.add(key)
      parent = bid
    }
    if (!parent && previous.length) {
      throw new BidError(400, 'Select an opening bid before adding a response.')
    }
    const rank = name => Number(name[0]) * 5 + 'cdhsn'.indexOf(name[1])
    if (/^[1-7][cdhsn]$/i.test(parent?.bidName) && rank(bidName) <= rank(parent.bidName.toLowerCase())) {
      throw new BidError(400, 'The bid must be larger than the current bid.')
    }
    const siblings = parent ? { _id: { $in: parent.response } } :
      { $or: [{ previous_seq: { $exists: false } }, { previous_seq: { $size: 0 } }] }
    if (await Model.exists({ ...siblings, bidName }).session(session)) {
      throw new BidError(409, 'This bid already exists in this sequence.')
    }
    const saved = new Model({
      ...body, bidName, meaning: body.meaning.trim(), previous_seq: previous, response: [],
    })
    await saved.save({ session })
    if (parent) {
      parent.response.push(saved._id)
      await parent.save({ session })
    }
    return saved
  })
}

module.exports = { addBid, BidError }
