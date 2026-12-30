const test = require('node:test')
const assert = require('node:assert/strict')
const { playerAccess, verifyClaims } = require('../modules/playerAccess')

function request(method, playerName, userName) {
  const req = { method, params: { playerName } }
  const res = {
    set() {},
    status(code) { this.code = code; return this },
    json() { return this.code },
  }
  const passport = {
    authenticate(strategy, options, callback) {
      assert.equal(strategy, 'jwt')
      assert.equal(options.session, false)
      return () => callback(null, userName && { userName })
    },
  }
  return playerAccess(passport)(req, res, () => {
    if (req.user) assert.equal(req.user.userName, userName)
    return 200
  })
}

for (const method of ['GET', 'HEAD', 'POST', 'PUT']) {
  test(method + ' on private players', () => {
    for (const player of ['daniel', 'danielfv']) {
      assert.equal(request(method, player), 401)
      assert.equal(request(method, player, 'rani'), 403)
      assert.equal(request(method, player, 'jeff'), 200)
      assert.equal(request(method, player, 'daniel'), 200)
    }
  })
  test(method + ' on public and unknown players', () => {
    for (const player of ['test', 'rani', 'jacky', 'standard']) {
      assert.equal(request(method, player), ['GET', 'HEAD'].includes(method) ? 200 : 401)
      assert.equal(request(method, player, 'rani'), 200)
    }
    assert.equal(request(method, 'unknown', 'jeff'), 404)
  })
}

test('require a username with or without an expiry after JWT verification', () => {
  const check = (payload) => verifyClaims(payload, (err, user) => user)
  assert.equal(check({ userName: 'daniel' }).userName, 'daniel')
  assert.equal(check({ exp: 123 }), false)
  assert.equal(check({ userName: 'jeff', exp: 123 }).userName, 'jeff')
})
