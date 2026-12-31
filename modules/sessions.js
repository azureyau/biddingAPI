const { verifyClaims } = require('./playerAccess')

// Tokens and accounts created before revocation support start at version zero.
function sessionVerifier(findAccount) {
  return async function verify(payload, done) {
    const version = payload?.sessionVersion ?? 0
    if (typeof payload?._id !== 'string' || !/^[a-f0-9]{24}$/i.test(payload._id) ||
        !Number.isSafeInteger(version) || version < 0) return done(null, false)
    let account
    try {
      account = await findAccount(payload._id)
    } catch (error) {
      return done(error)
    }
    if (!account || account.userName !== payload.userName ||
        (account.sessionVersion ?? 0) !== version) return done(null, false)
    return verifyClaims(payload, (err, user) =>
      done(err, user && { ...user, sessionVersion: version }))
  }
}

async function revokeAll(User, user) {
  const version = user.sessionVersion
  const filter = { _id: user._id, userName: user.userName }
  // Two simultaneous requests must not invalidate a fresh login between them.
  if (version === 0) filter.$or = [{ sessionVersion: 0 }, { sessionVersion: { $exists: false } }]
  else filter.sessionVersion = version
  const result = await User.updateOne(filter, { $inc: { sessionVersion: 1 } })
  return result.modifiedCount === 1
}

module.exports = { sessionVerifier, revokeAll }
