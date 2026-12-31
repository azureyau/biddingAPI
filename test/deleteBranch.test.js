const test = require('node:test')
const assert = require('node:assert/strict')
const { processBranch, branchHandler, planBranch } = require('../modules/deleteBranch')
const { playerAccess } = require('../modules/playerAccess')

const [a, b, c, d, pass, other] = [...'abcdef'].map(x => x.repeat(24))
const bid = (_id, response = [], previous_seq = []) => ({
  _id, bidName: '1c', meaning: 'Natural', response, previous_seq,
})
function tree() {
  return [
    bid(a, [b, d]), bid(b, [c, pass], [a, pass]), bid(c, [], [a, pass, b]),
    bid(d, [], [a]), { ...bid(pass), universal: true }, bid(other),
  ]
}

function fixture(fail = '') {
  let rows = tree()
  let draft
  const tx = {}
  const model = {
    db: {
      async transaction(fn) {
        draft = structuredClone(rows)
        const value = await fn(tx)
        rows = draft
        return value
      },
    },
    find() {
      return { session: session => ({ lean: () => session === tx ? draft : rows }) }
    },
    async updateOne(filter, update, options) {
      assert.equal(options.session, tx)
      assert.equal(filter.response, update.$pull.response)
      const row = draft.find(x => x._id === filter._id)
      if (fail === 'parent') return { modifiedCount: 0 }
      row.response = row.response.filter(id => id !== filter.response)
      return { modifiedCount: 1 }
    },
    async deleteMany(filter, options) {
      assert.equal(options.session, tx)
      assert.equal(filter.universal.$ne, true)
      const ids = filter._id.$in
      draft = draft.filter(row => !ids.includes(row._id))
      return { deletedCount: ids.length - Number(fail === 'partial') }
    },
  }
  return {
    rows: () => rows, model,
    preview: (id, parentId) => processBranch(model, 'test', id, { parentId }, false),
    remove: preview => processBranch(model, 'test', preview.rootId, preview, true),
  }
}

test('preview writes nothing, delete detaches only the chosen subtree and preserves Pass', async () => {
  const f = fixture()
  const preview = await f.preview(b, a)
  assert.equal(preview.count, 2)
  assert.deepEqual(f.rows(), tree())
  assert.equal((await f.remove(preview)).deletedCount, 2)
  assert.deepEqual(f.rows().map(x => x._id), [a, d, pass, other])
  assert.deepEqual(f.rows()[0].response, [d])
  await assert.rejects(f.remove(preview), { status: 404 })
})

test('opening, leaf and nested bids are supported', async () => {
  const f = fixture()
  await f.remove(await f.preview(c, b))
  assert.deepEqual(f.rows()[1].response, [pass])
  await f.remove(await f.preview(a, null))
  assert.deepEqual(f.rows().map(x => x._id), [pass, other])
})

test('block shared, broken, circular, duplicate and external history links', () => {
  for (const mutate of [
    t => t[3].response.push(c), t => t[1].response.push('missing'),
    t => t[2].response.push(b), t => t[1].response.push(c),
    t => t[3].previous_seq.push(c), t => { t[0].response = [] },
    t => { t[2].previous_seq = [] },
  ]) {
    const rows = tree()
    mutate(rows)
    assert.throws(() => planBranch(rows, 'test', b, a), { status: 409 })
  }
})

test('reject universal targets, wrong parent, wrong profile revision and missing preview', async () => {
  const f = fixture()
  await assert.rejects(f.preview(pass, null), { status: 409 })
  await assert.rejects(f.preview(b, null), { status: 409 })
  await assert.rejects(f.remove({ rootId: b, parentId: a }), { status: 400 })
  const preview = await f.preview(b, a)
  await assert.rejects(processBranch(f.model, 'rani', b, preview, true), { status: 409 })
  assert.deepEqual(f.rows(), tree())
})

test('reject a change to a descendant even when count stays the same', async () => {
  const f = fixture()
  const preview = await f.preview(b, a)
  f.rows()[2].meaning = 'New'
  await assert.rejects(f.remove(preview), { status: 409 })
  assert.equal(f.rows().length, 6)
})

test('failure to detach or partial removal aborts the transaction', async () => {
  for (const failure of ['parent', 'partial']) {
    const f = fixture(failure)
    await assert.rejects(f.remove(await f.preview(b, a)), { status: 409 })
    assert.deepEqual(f.rows(), tree())
  }
})

test('only authenticated jeff can preview or delete, on both private and public profiles', async () => {
  for (const playerName of ['test', 'daniel']) {
    for (const userName of [null, 'daniel', 'rani', 'jeff']) {
      const f = fixture()
      const db = { Biddinglist: { [playerName]: f.model } }
      const passport = { authenticate: (s, o, cb) => () => cb(null, userName && { userName }) }
      const req = { params: { playerName }, query: { objID: b }, body: { parentId: a, userName: 'jeff' } }
      for (const deleting of [false, true]) {
        req.method = deleting ? 'DELETE' : 'POST'
        const res = { code: 200, set() {}, status(n) { this.code = n; return this }, json(x) { return x } }
        const result = await playerAccess(passport)(req, res, () =>
          branchHandler(db, deleting)(req, res, error => { throw error }))
        assert.equal(res.code, !userName ? 401 : userName === 'jeff' ? 200 : 403)
        if (!deleting && userName === 'jeff') req.body.revision = result.revision
      }
      assert.equal(f.rows().length, userName === 'jeff' ? 4 : 6)
    }
  }
})

test('large opening only affects its own profile and does not depend on query order', () => {
  const rows = [bid(a), bid(other)]
  for (let i = 0; i < 2500; i++) {
    const key = i.toString(16).padStart(24, '0')
    rows[0].response.push(key)
    rows.push(bid(key, [], [a]))
  }
  const plan = planBranch(rows, 'test', a, null)
  assert.equal(plan.preview.count, 2501)
  assert.equal(plan.ids.includes(other), false)
  assert.equal(planBranch(rows.reverse(), 'test', a, null).preview.revision, plan.preview.revision)
})
