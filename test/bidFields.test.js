const test = require('node:test')
const assert = require('node:assert/strict')
const { newBidFields, explanationFields } = require('../modules/bidFields')

test('new bids use the authenticated author and retain selected settings', () => {
  const fields = newBidFields({
    user: { userName: 'daniel' },
    body: { author: 'JY', meaning: 'Natural', fv: true, previous_seq: ['parent'] },
  })
  assert.equal(fields.author, 'daniel')
  assert.equal(fields.fv, true)
  assert.deepEqual(fields.previous_seq, ['parent'])
})

test('legacy edits cannot overwrite settings or concurrent response links', () => {
  const fields = explanationFields({
    user: { userName: 'jeff' },
    body: {
      meaning: 'Natural', author: 'JY', update_date: 'old', response: [],
      previous_seq: [], bidName: '1c', fv: false, uf: false, vul: false, non_vul: false,
      $unset: { response: 1 },
    },
  })
  const { update_date, ...rest } = fields
  assert.ok(update_date && update_date !== 'old')
  assert.deepEqual(rest, { meaning: 'Natural', author: 'jeff' })
})

test('invalid edits cannot change attribution', () => {
  for (const meaning of [undefined, '  ', {}]) {
    assert.equal(explanationFields({ body: { meaning }, user: { userName: 'jeff' } }), null)
  }
})

test('clients cannot set identity, universal flags or response links when adding', () => {
  const fields = newBidFields({
    body: { _id: 'other', response: ['other'], universal: true, opp_bid: true, $set: {} },
    user: { userName: 'jeff' },
  })
  for (const key of ['_id', 'response', 'universal', 'opp_bid', '$set']) {
    assert.equal(Object.hasOwn(fields, key), false)
  }
})
