const { randomUUID } = require('node:crypto')

function logFailures(req, res, next) {
  const requestId = randomUUID()
  res.set('X-Request-ID', requestId)
  res.on('finish', () => {
    if (res.statusCode < 400) return
    // Never log raw URLs, bodies, credentials or database error messages.
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(), requestId,
      method: req.method, route: req.route?.path ?? 'unmatched',
      status: res.statusCode, error: res.locals.errorType ?? 'RequestRejected',
      source: res.locals.errorSource,
    }))
  })
  next()
}

function apiError(error, req, res, next) {
  if (res.headersSent) return next(error)
  res.locals.errorType = error.name || 'Error'
  res.locals.errorSource = error.stack?.match(/(?:server|user-service|modules\/[\w-]+)\.js:\d+:\d+/)?.[0]
  const status = error.status >= 400 && error.status < 500 ? error.status : 500
  res.status(status).json({ message: status === 500 ? 'Internal server error.' : 'Invalid request.' })
}

module.exports = { logFailures, apiError }
