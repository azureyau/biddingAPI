const test = require('node:test')
const assert = require('node:assert/strict')
const jwt = require('jsonwebtoken')
const { sessionVerifier, revokeAll } = require('../modules/sessions')

test('old sessions are valid until revoked, and revocation survives a fresh login', async (t) => {
  process.env.SECRET_KEY = require('node:crypto').randomUUID()
  const service = require('../user-service')
  const account = { _id: 'a'.repeat(24), userName: 'jeff' }
  const logs = []
  t.mock.method(console, 'error', (line) => logs.push(line))
  let unavailable = false
  service.verifySession = sessionVerifier(async id => {
    if (unavailable) throw new Error('private database details')
    return id === account._id ? account : null
  })
  service.checkUser = async () => account
  service.revokeAll = user => revokeAll({
    async updateOne(filter, change) {
      assert.equal(filter._id, account._id)
      assert.deepEqual(filter.$or, [{ sessionVersion: 0 }, { sessionVersion: { $exists: false } }])
      account.sessionVersion = (account.sessionVersion ?? 0) + change.$inc.sessionVersion
      return { modifiedCount: 1 }
    },
  }, user)
  const app = require('../server')
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await require('node:events').once(server, 'listening')
  const api = 'http://127.0.0.1:' + server.address().port + '/api/'
  const login = async () => (await (await fetch(api + 'login', { method: 'POST' })).json()).token
  const request = (token, revoke = false) => fetch(api + (revoke ? 'sessions/revoke-all' : 'listings/test?objID=bad'), {
    method: revoke ? 'POST' : 'PUT',
    headers: { Authorization: 'JWT ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ _id: 'different', password: 'sensitive-input' }),
  })
  const legacy = jwt.sign(account, process.env.SECRET_KEY)
  const first = await login()
  assert.equal(jwt.decode(first).exp, undefined)
  // A malformed ID reaches validation only after successful authentication.
  assert.equal((await request(legacy)).status, 400)
  assert.equal((await request('invalid', true)).status, 401)
  assert.equal((await request(first, true)).status, 204)
  assert.equal((await request(legacy)).status, 401)
  assert.equal((await request(first, true)).status, 401)
  const fresh = await login()
  assert.equal(jwt.decode(fresh).sessionVersion, 1)
  assert.equal((await request(fresh)).status, 400)
  unavailable = true
  const failure = await request(fresh)
  assert.equal(failure.status, 500)
  assert.doesNotMatch(await failure.text(), /private database details/)
  const entry = logs.map(line => JSON.parse(line)).find(item => item.requestId === failure.headers.get('x-request-id'))
  assert.equal(entry.status, 500)
  assert.equal(entry.route, '/api/listings/:playerName')
  assert.doesNotMatch(logs.join(''), /sensitive-input|private database details|objID|eyJ/)
})
