const test = require('node:test')
const assert = require('node:assert/strict')
const { cleanTree, capture, plan, applyTemplate } = require('../modules/templatePlan')
const { library, registerTemplates } = require('../modules/templates')
const { playerAccess } = require('../modules/playerAccess')

const [ask, old, leaf, sibling, pass] = [...'abcde'].map(c => c.repeat(24))
const jeff = { userName: 'jeff' }
const daniel = { userName: 'daniel' }
const rani = { userName: 'rani' }
const relative = (value, children = []) => ({ mode: 'relative', value, meaning: 'Step ' + value, children })
const fixed = value => ({ ...relative(1), mode: 'fixed', value })
function rows() {
  return [
    { _id: ask, bidName: '2n', meaning: 'Ask', response: [old, sibling], previous_seq: [] },
    { _id: old, bidName: '3c', meaning: 'Original', previous_seq: [ask, pass], response: [leaf] },
    { _id: leaf, bidName: '3d', meaning: 'Original relay', previous_seq: [ask, pass, old, pass], response: [] },
    { _id: sibling, bidName: '3s', meaning: 'Other', previous_seq: [ask, pass], response: [] },
    { _id: pass, bidName: 'p', universal: true, response: [] },
  ]
}
function request(replace = false) {
  const first = relative(1, [relative(2)])
  if (replace) first.replaceId = old
  return { sequence: [ask, 'p'], parentId: ask, nodes: [first, relative(2, [fixed('4n')])] }
}
function database(failure) {
  let data = rows()
  let serial = 0
  class Model {
    constructor(item) { Object.assign(this, item, { _id: String(++serial).padStart(24, '0') }) }
    static db = {
      async transaction(fn) {
        const session = { data: structuredClone(data) }
        const result = await fn(session)
        data = session.data
        return result
      },
    }
    static find() {
      return { session: s => ({ lean: () => structuredClone(s ? s.data : data) }) }
    }
    static async updateOne(filter, update, { session }) {
      const row = session.data.find(r => r._id === filter._id)
      Object.assign(row, update.$set)
      return { modifiedCount: failure === 'parent' ? 0 : 1 }
    }
    static async deleteMany(filter, { session }) {
      const ids = filter._id.$in
      assert.equal(filter.universal.$ne, true)
      const before = session.data.length
      session.data = session.data.filter(r => !ids.includes(r._id))
      return { deletedCount: failure === 'delete' ? 0 : before - session.data.length }
    }
    static async insertMany(docs, { session }) {
      session.data.push(...docs)
      if (failure === 'insert') throw new Error('Write failed')
      return docs
    }
  }
  return {
    data: () => data,
    preview: body => applyTemplate(Model, 'test', jeff, body, false),
    apply: body => applyTemplate(Model, 'test', jeff, body, true),
  }
}

test('unchecked 3C preserves its entire subtree and does not renumber 3D', async () => {
  const db = database()
  const input = request()
  const summary = await db.preview(input)
  assert.deepEqual(db.data(), rows())
  assert.deepEqual(summary.kept, ['3c'])
  assert.equal(summary.adding, 2)
  assert.equal(summary.deleting, 0)
  await db.apply({ ...input, revision: summary.revision })
  const data = db.data()
  assert.deepEqual(data.slice(1, 5), rows().slice(1))
  const [added, next] = data.slice(5)
  assert.equal(added.bidName, '3d')
  assert.equal(next.bidName, '4n')
  assert.equal(next.author, 'jeff')
  assert.deepEqual(next.previous_seq, [ask, pass, added._id, pass])
  assert.deepEqual(added.response, [next._id])
  assert.deepEqual(data[0].response, [old, sibling, added._id])
  input.nodes[1].meaning = 'Later edit'
  assert.equal(added.meaning, 'Step 2')
  assert.equal(added.nodes, undefined)
  await assert.rejects(db.apply({ ...input, revision: summary.revision }), { status: 409 })
})

test('only jeff can replace and must separately confirm the reviewed branch', async () => {
  const body = request(true)
  assert.throws(() => plan(rows(), 'daniel', daniel, body), { status: 403 })
  const db = database()
  const summary = await db.preview(body)
  assert.equal(summary.deleting, 2)
  assert.equal(summary.adding, 4)
  body.revision = summary.revision
  await assert.rejects(db.apply(body), { status: 400 })
  assert.deepEqual(db.data(), rows())
  await db.apply({ ...body, confirmReplace: true })
  assert.deepEqual(db.data().map(r => r.bidName), ['2n', '3s', 'p', '3c', '3h', '3d', '4n'])
  assert.ok(!db.data().some(r => [old, leaf].includes(r._id)))
  assert.deepEqual(db.data()[1], rows()[3])
  assert.deepEqual(db.data()[2], rows()[4])
})

test('a concurrent edit to a descendant or a changed preview prevents replacement', async () => {
  for (const edit of ['bid', 'preview']) {
    const db = database()
    const body = request(true)
    const { revision } = await db.preview(body)
    if (edit === 'bid') db.data()[2].meaning = 'Edited elsewhere'
    else body.nodes[1].meaning = 'Edited locally'
    await assert.rejects(db.apply({ ...body, revision, confirmReplace: true }), { status: 409 })
    assert.equal(db.data().length, 5)
  }
})

test('failed parent update, incomplete delete or failed insert rolls back everything', async () => {
  for (const failure of ['parent', 'delete', 'insert']) {
    const db = database(failure)
    const body = request(true)
    const { revision } = await db.preview(body)
    await assert.rejects(db.apply({ ...body, revision, confirmReplace: true }))
    assert.deepEqual(db.data(), rows())
  }
})

test('refuse corrupt links and replacements aimed at a different bid', () => {
  const data = rows()
  data[3].response = [leaf]
  assert.throws(() => plan(data, 'test', jeff, request(true)), { status: 409 })
  const body = request(true)
  body.nodes[0].replaceId = sibling
  assert.throws(() => plan(rows(), 'test', jeff, body))
  assert.throws(() => plan(rows(), 'test', jeff, { ...request(), sequence: [leaf] }))
  assert.throws(() => plan(rows(), 'test', jeff, { ...request(), parentId: old }))
})

test('validate all active steps but skip ignored descendants of an existing match', () => {
  const run = nodes => plan(rows(), 'test', jeff, { ...request(), nodes })
  for (const nodes of [[fixed('2n')], [relative(2), fixed('3d')], [relative(33)],
    [relative(2, [fixed('3c')])], [relative(-1)], [relative(1.2)], [relative(2, [relative(0)])]]) {
    assert.throws(() => run(nodes), { status: 400 })
  }
  assert.equal(run([relative(1, [fixed('1c')]), relative(2)]).summary.adding, 1)
  assert.equal(run([{ ...relative(1), skip: true }, relative(3)]).additions[0].bidName, '3h')
  assert.throws(() => cleanTree(Array.from({ length: 501 }, () => relative(1))))
})

test('capture converts each response relative to its own parent, never copying IDs', () => {
  const data = rows()
  data[0].response.push(pass)
  const tree = capture(data, [ask, 'p'])
  assert.deepEqual(tree.map(n => n.value), [1, 4])
  assert.equal(tree[0].children[0].value, 1)
  assert.equal(tree[0].children[0].meaning, 'Original relay')
  assert.ok(!JSON.stringify(tree).includes(ask))
  data[2].response = [old]
  assert.throws(() => capture(data, [ask]), { status: 409 })
})

test('templates scope reads to permitted sources and writes to owner, home and version', async () => {
  const body = { name: ' Relay ', shared: ['test'], owner: 'daniel', nodes: [relative(1)] }
  const model = {
    create: row => row,
    find: query => ({ sort: () => ({ lean: () => query }) }),
    findOneAndUpdate: (query, update) => ({ query, update }),
    deleteOne: () => ({ deletedCount: 0 }),
  }
  const created = await library(model, 'daniel', jeff, 'save', body)
  assert.equal(created.owner, 'jeff')
  assert.equal(created.name, 'Relay')
  const filter = await library(model, 'test', rani, 'list', {})
  assert.ok(!filter.profile.$in.includes('daniel'))
  assert.deepEqual(filter.$or, [{ profile: 'test' }, { shared: 'test' }])
  const updated = await library(model, 'daniel', jeff, 'save', { ...body, id: ask, version: 1 })
  assert.deepEqual(updated.query, { _id: ask, owner: 'jeff', profile: 'daniel', version: 1 })
  assert.equal(updated.update.$inc.version, 1)
  await assert.rejects(library(model, 'test', rani, 'save', { ...body, shared: ['daniel'] }), { status: 403 })
  await assert.rejects(library(model, 'test', daniel, 'remove', { id: ask, version: 1 }), { status: 409 })
})

test('all six endpoints use authenticated profile checks including public previews', () => {
  const authorize = playerAccess({ authenticate: () => (req, res) => res.status(401) })
  const routes = []
  registerTemplates({ post: (path, auth) => {
    assert.equal(auth, authorize)
    const res = { set() {}, status: s => s }
    assert.equal(auth({ method: 'POST', params: { playerName: 'test' } }, res), 401)
    routes.push(path)
  } }, authorize, {})
  assert.equal(routes.length, 6)
})
