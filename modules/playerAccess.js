const publicPlayers = new Set(['rani', 'jacky', 'standard', 'test'])
const privatePlayers = new Set(['daniel', 'danielfv'])
const members = new Set(['daniel', 'jeff'])

// Passport checks signatures and enforces exp when present.
function verifyClaims(payload, done) {
  if (typeof payload?.userName !== 'string' ||
      !payload.userName.trim()) {
    return done(null, false)
  }
  return done(null, {
    _id: payload._id,
    userName: payload.userName,
    fullName: payload.fullName,
    role: payload.role,
  })
}

function playerAccess(passport) {
  return function authorize(req, res, next) {
    const { playerName } = req.params
    const restricted = privatePlayers.has(playerName)
    if (!restricted && !publicPlayers.has(playerName)) {
      return res.status(404).json({ message: 'Unknown player' })
    }
    if (!restricted && ['GET', 'HEAD'].includes(req.method)) return next()

    res.set('Cache-Control', 'private, no-store')
    return passport.authenticate('jwt', { session: false }, (err, user) => {
      if (err) return next(err)
      if (!user) return res.status(401).json({ message: 'Please sign in again' })
      if (restricted && !members.has(user.userName)) {
        return res.status(403).json({ message: 'Access denied' })
      }
      req.user = user
      return next()
    })(req, res, next)
  }
}

function allowedProfiles(userName) {
  return members.has(userName) ? [...publicPlayers, ...privatePlayers] : [...publicPlayers]
}

module.exports = { playerAccess, verifyClaims, allowedProfiles }
