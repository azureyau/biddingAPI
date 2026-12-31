const { createHash } = require('node:crypto')
const { BidError } = require('./addBid')
const { planBranch } = require('./deleteBranch')
const { rank, calls, inspect } = require('./templateTree.cjs')
const { bidMetadata } = require('./bidFields')

function check(condition, message, status = 400) {
  if (!condition) throw new BidError(status, message)
}
const validId = id => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)

function cleanTree(nodes, applying = false) {
  let count = 0
  function walk(group, depth) {
    check(Array.isArray(group), 'A list of responses is required.')
    return group.map(node => {
      check(++count <= 500 && depth <= 34, 'Use at most 500 responses and 34 levels.')
      const { mode, value, meaning, children, replaceId, skip } = node || {}
      check(mode === 'relative' ? Number.isInteger(value) && value > 0 && value < 35 :
        mode === 'fixed' && typeof value === 'string' && calls.includes(value), 'Invalid step or fixed bid.')
      check(typeof meaning === 'string' && meaning.length <= 4000, 'Explanations can contain up to 4000 characters.')
      const result = { mode, value, meaning: meaning.trim(), children: walk(children, depth + 1) }
      if (applying && skip === true) result.skip = true
      if (applying && replaceId != null) {
        check(depth === 1 && validId(replaceId) && !result.skip, 'Invalid replacement.')
        result.replaceId = replaceId
      }
      return result
    })
  }
  const tree = walk(nodes, 1)
  check(count, 'Add at least one response.')
  if (!applying) {
    check(calls.some(base => !inspect(tree, base).errors.length),
      'This template has no valid asking bid. Check explanations, duplicate bids and step ranges.')
  }
  return tree
}

function auction(rows, sequence) {
  const byId = new Map(rows.map(row => [String(row._id), row]))
  const id = row => String(row._id)
  const pass = rows.find(row => row.universal && row.bidName === 'p')
  check(Array.isArray(sequence) && sequence.length && sequence.length <= 70, 'Choose an asking bid first.')
  let parent
  const previous = []
  for (const ref of sequence) {
    const row = ref === 'p' ? pass : validId(ref) && byId.get(ref)
    check(row, 'Bid or automatic pass missing. Refresh the auction.', 409)
    if (row.universal) {
      check(parent && row.bidName === 'p', 'Use an uncontested sequence.')
    } else {
      check(rank(row.bidName) >= 0 && (parent ?
        rank(row.bidName) > rank(parent.bidName) && parent.response?.some(r => String(r) === ref) :
        !row.previous_seq?.length), 'The auction path has changed. Refresh the list.', 409)
      parent = row
    }
    previous.push(id(row))
  }
  function children(row) {
    const names = new Set()
    return (row.response || []).map(ref => {
      const item = byId.get(String(ref))
      check(item, 'Broken response link. Review the auction.', 409)
      return item
    }).filter(item => !item.universal).map(item => {
      const name = item.bidName.toLowerCase()
      check(!names.has(name), 'Duplicate response in the existing system.', 409)
      names.add(name)
      return { ...item, _id: id(item), bidName: name }
    })
  }
  return { parent, previous, passId: pass && id(pass), children }
}

function capture(rows, sequence) {
  const { parent, children } = auction(rows, sequence)
  const seen = new Set([String(parent._id)])
  function walk(bid) {
    return children(bid).map(child => {
      const step = rank(child.bidName) - rank(bid.bidName)
      check(!seen.has(child._id) && step > 0 && seen.size <= 500,
        'Cannot copy shared, circular, invalid or oversized response trees.', 409)
      seen.add(child._id)
      return { mode: 'relative', value: step, meaning: child.meaning, children: walk(child) }
    })
  }
  return cleanTree(walk(parent))
}

function plan(rows, player, user, body) {
  const { parent, previous, passId, children } = auction(rows, body.sequence)
  const parentId = String(parent._id)
  check(body.parentId === parentId, 'Wrong asking bid. Refresh the list.', 409)
  const nodes = cleanTree(body.nodes, true)
  const existing = children(parent)
  const view = inspect(nodes, parent.bidName, existing)
  check(!view.errors.length, view.errors[0])
  const remove = []
  const replaced = []
  const revisions = []
  const reserved = new Set(rows.filter(b => b.universal).map(b => rank(b.bidName)))
  function collect(group, resolved) {
    const out = []
    group.forEach((node, i) => {
      const item = resolved[i]
      if (item.skip || item.keep) return
      if (node.replaceId) {
        check(user.userName === 'jeff', 'Only jeff can replace branches.', 403)
        const { ids, preview } = planBranch(rows, player, node.replaceId, parentId)
        remove.push(...ids)
        revisions.push(preview.revision)
        replaced.push({ bidName: item.bidName, count: ids.length, meaning: preview.meaning })
      }
      check(!reserved.has(rank(item.bidName)),
        'A universal bid occupies this response.', 409)
      const result = { bidName: item.bidName, meaning: node.meaning, children: collect(node.children, item.children) }
      out.push(result)
    })
    return out
  }
  const additions = collect(nodes, view.tree)
  check(!additions.some(n => n.children.length) || passId, 'This profile needs a universal pass for nested responses.', 409)
  const summary = { askingBid: parent.bidName.toLowerCase(), adding: view.adding, kept: view.kept, replaced, deleting: remove.length }
  const revision = createHash('sha256').update(JSON.stringify([
    player, user.userName, parent, previous, passId, nodes, existing, revisions, summary,
  ])).digest('hex')
  return { parent, previous, passId, remove, additions, summary: { ...summary, revision } }
}

async function applyTemplate(Model, player, user, body, commit) {
  const calculate = async session => plan(await Model.find({}).session(session).lean(), player, user, body)
  if (!commit) return (await calculate(null)).summary
  return Model.db.transaction(async session => {
    const { parent, previous, passId, remove, additions, summary } = await calculate(session)
    check(body.revision === summary.revision, 'Preview is out of date. Review changes again.', 409)
    check(summary.adding > 0, 'Nothing to add.')
    check(!remove.length || body.confirmReplace === true, 'Confirm branch replacement first.')
    const metadata = bidMetadata(user)
    const documents = []
    function build(group, path) {
      return group.map(item => {
        const doc = new Model({
          bidName: item.bidName, meaning: item.meaning, previous_seq: path, ...metadata,
        })
        documents.push(doc)
        doc.response = build(item.children, [...path, doc._id, passId])
        return doc._id
      })
    }
    const removedIds = new Set(remove)
    const retained = (parent.response || []).filter(id => !removedIds.has(String(id)))
    const response = retained.concat(build(additions, previous))
    check(documents.length === summary.adding, 'Invalid branch count.', 409)
    const update = await Model.updateOne({ _id: parent._id }, { $set: { response } }, { session })
    check(update.modifiedCount === 1, 'The asking bid changed.', 409)
    if (remove.length) {
      const result = await Model.deleteMany({ _id: { $in: remove }, universal: { $ne: true } }, { session })
      check(result.deletedCount === remove.length, 'Branch changed. Replacement cancelled.', 409)
    }
    const saved = await Model.insertMany(documents, { session, ordered: true })
    check(saved.length === documents.length, 'Incomplete save. Transaction cancelled.', 409)
    return summary
  }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } })
}

module.exports = { check, validId, cleanTree, capture, plan, applyTemplate }
