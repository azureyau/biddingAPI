const test = require('node:test')
const assert = require('node:assert/strict')
const { addBid } = require('../modules/addBid')

const opening = 'a'.repeat(24)
const input = { bidName: ' 2H ', meaning: 'Natural', previous_seq: [opening, 'p'] }

function fixture({ duplicate, fail, missing } = {}) {
  const writes = []
  const session = {}
  const query = (value) => ({
    session(s) {
      assert.equal(s, session)
      return value
    },
  })
  function write(name, options) {
    assert.equal(options.session, session)
    if (fail === name) return Promise.reject(new Error(name + ' failed'))
    writes.push(name)
  }
  const parent = { _id: opening, bidName: '1c', response: [], save: (opts) => write('parent', opts) }
  class Model {
    static db = { transaction: async (fn) => fn(session) }
    static findOne() { return query({ _id: 'local-pass' }) }
    static find() {
      return query(missing ? [] : [parent, { _id: 'local-pass', universal: true }])
    }
    static exists(filter) {
      assert.equal(filter.bidName, '2h')
      return query(duplicate)
    }
    constructor(data) { Object.assign(this, data, { _id: 'new' }) }
    save(opts) { return write('child', opts) }
  }
  return { Model, writes, parent }
}

test('resolve automatic pass for this player and await both writes', async () => {
  const { Model, parent, writes } = fixture()
  const result = await addBid(Model, input)
  assert.deepEqual(result.previous_seq, [opening, 'local-pass'])
  assert.deepEqual(parent.response, ['new'])
  assert.deepEqual(writes, ['child', 'parent'])
})

test('opening bid needs only one write', async () => {
  const { Model, writes } = fixture()
  await addBid(Model, { ...input, previous_seq: [] })
  assert.deepEqual(writes, ['child'])
})

test('invalid explanations, missing parents and duplicates fail before writing', async () => {
  for (const [opts, data, status] of [
    [{}, { ...input, meaning: ' ' }, 400],
    [{ missing: true }, input, 404],
    [{ duplicate: true }, input, 409],
    [{ duplicate: true }, { ...input, previous_seq: [] }, 409],
  ]) {
    const { Model, writes } = fixture(opts)
    await assert.rejects(addBid(Model, data), { status })
    assert.deepEqual(writes, [])
  }
})

for (const fail of ['child', 'parent']) {
  test(fail + ' save rejection reaches the caller', async () => {
    const { Model } = fixture({ fail })
    await assert.rejects(addBid(Model, input), new RegExp(fail + ' failed'))
  })
}

test('reject invalid flags, ID types, broken links and insufficient bids before writing', async () => {
  for (const change of [
    { uf: 'true' }, { previous_seq: [{ id: opening }] }, { previous_seq: ['bogus'] },
    { previous_seq: [opening, opening] }, { bidName: '1c' },
  ]) {
    const { Model, writes } = fixture()
    await assert.rejects(addBid(Model, { ...input, ...change }), { status: 400 })
    assert.deepEqual(writes, [])
  }
})
