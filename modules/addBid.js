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
    for (const id of [...previous].reverse()) {
      const bid = await Model.findById(id).session(session)
      if (!bid) throw new BidError(404, 'Previous bid not found. Reload the sequence.')
      if (!bid.universal) {
        parent = bid
        break
      }
    }
    if (!parent && previous.length) {
      throw new BidError(400, 'Select an opening bid before adding a response.')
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
