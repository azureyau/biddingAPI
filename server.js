const express = require('express')
const path = require('path')
const app = express()
const cors = require('cors')
const dotenv = require('dotenv').config()
const userService = require('./user-service.js')
const BiddingDB = require('./modules/biddingDB')
const jwt = require('jsonwebtoken')
const passport = require('passport')
const passportJWT = require('passport-jwt')
const { BidError } = require('./modules/addBid')
const { explanationFields } = require('./modules/bidFields')
const db = new BiddingDB()
const port = process.env.PORT || 3000

const { logFailures, apiError } = require('./modules/apiErrors')
app.use(logFailures)
// Template trees include nested explanations. Keep the smaller limit for other routes.
app.use('/api/templates', express.json({ limit: '3mb' }))
app.use(express.json())
let ExtractJwt = passportJWT.ExtractJwt
let JwtStrategy = passportJWT.Strategy

// Configure its options
let jwtOptions = {
  jwtFromRequest: ExtractJwt.fromAuthHeaderWithScheme('jwt'),
  secretOrKey: process.env.SECRET_KEY,
}

const { playerAccess } = require('./modules/playerAccess')
const authorizePlayer = playerAccess(passport)
passport.use(new JwtStrategy(jwtOptions, userService.verifySession))
app.use(passport.initialize())
const corsOptions = {
  origin: function (origin, callback) {
    const allowedOrigins = [
      //'http://localhost:3000', ///to be removed later
      'https://bidding-3h5z.onrender.com',
    ]

    // Allow requests with no origin (e.g., mobile apps or Postman)
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true)
    } else {
      callback(Object.assign(new Error('Origin denied'), { status: 403 }))
    }
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['X-Request-ID'],
}
app.use((req, res, next) => {
  if (req.method === 'GET') {
    cors({
      origin: corsOptions.origin,
      methods: ['GET'],
      allowedHeaders: corsOptions.allowedHeaders,
      exposedHeaders: corsOptions.exposedHeaders,
    })(req, res, next)
  } else {
    cors(corsOptions)(req, res, next) // Apply CORS for non-GET requests
  }
})

function validateId(req, res, next) {
  const id = req.params.objID ?? req.query.objID
  if (id === undefined && ['GET', 'HEAD'].includes(req.method)) return next()
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) {
    return res.status(400).json({ message: 'Enter a valid bid ID.' })
  }
  next()
}

const { registerTemplates } = require('./modules/templates')
registerTemplates(app, authorizePlayer, db)

const { branchHandler } = require('./modules/deleteBranch')
app.post('/api/listings/:playerName/delete-preview', authorizePlayer, validateId, branchHandler(db, false))
app.delete('/api/listings/:playerName', authorizePlayer, validateId, branchHandler(db, true))

app.put(
  '/api/listings/:playerName',
  authorizePlayer,
  validateId,
  async (req, res, next) => {
    try {
      const { playerName } = req.params
      const { objID } = req.query
      const updateData = explanationFields(req)
      if (!updateData) {
        return res.status(400).json({ message: 'Enter an explanation.' })
      }

      // Verify that the playerName exists in the Biddinglist
      if (!db.Biddinglist[playerName]) {
        return res.status(404).json({ message: 'Player collection not found' })
      }

      // Use the specified collection and update the document by ID
      const updatedBidding = await db.updateBid(playerName, objID, updateData)
      if (updatedBidding) {
        res.status(200).json(updatedBidding)
      } else {
        res.status(404).json({ message: 'Document not found' })
      }
    } catch (error) {
      next(error)
    }
  }
)

app.post('/api/login', async (req, res, next) => {
  try {
    const user = await userService.checkUser(req.body)
    if (!user) return res.status(422).json({ message: 'Invalid username or password.' })
    const { _id, userName, fullName, role, sessionVersion = 0 } = user
    const token = jwt.sign({ _id, userName, fullName, role, sessionVersion }, jwtOptions.secretOrKey)
    res.set('Cache-Control', 'no-store')
    res.json({ message: 'login successful', token })
  } catch (error) {
    next(error)
  }
})

app.post('/api/sessions/revoke-all', passport.authenticate('jwt', { session: false }),
  async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store')
      if (!await userService.revokeAll(req.user)) return res.sendStatus(401)
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  }
)

app.get('/api/listing/test/:objID', validateId, async (req, res, next) => {
  try {
    const obj = await db.getBidByID('standard', req.params.objID)
    if (obj) {
      res.status(200).json(obj)
    } else {
      res.status(404).json({ message: 'data not found' })
    }
  } catch (error) {
    next(error)
  }
})

app.get('/api/listings/:playerName', authorizePlayer, validateId, async (req, res, next) => {
  try {
    const { objID } = req.query
    let listing
    if (!objID) {
      listing = await db.getStartBid(req.params.playerName)
    } else {
      listing = await db.getObjResponse(req.params.playerName, objID)
    }

    if (listing) {
      res.status(200).json(listing)
    } else {
      res.status(404).json({ message: 'data not found' })
    }
  } catch (error) {
    next(error)
  }
})

app.get('/', async (req, res, next) => {
  res.sendFile(path.join(__dirname, 'test.json'))
})

app.get('/ping', (req, res) => {
  res.status(200).send('pong')
})

app.post(
  '/api/listings/:playerName',
  authorizePlayer,
  async (req, res, next) => {
    try {
      const listing = await db.addNewResponse(req)
      if (!listing?._id) throw new Error('Missing saved bid')
      res.status(201).json(listing)
    } catch (error) {
      if (error instanceof BidError) {
        return res.status(error.status).json({ message: error.message })
      }
      if (['ValidationError', 'CastError'].includes(error.name)) {
        return res.status(400).json({ message: 'Check the bid, explanation and sequence.' })
      }
      next(error)
    }
  }
)

app.use(apiError)

app.use((req, res) => {
  res.status(404).json({ message: '404: Page Not Found' })
})

module.exports = app

if (require.main === module) {
  Promise.all([
    db.initialize(process.env.MONGODB_CONN_STRING),
    userService.connect(),
  ])
    .then(() => {
      app.listen(port, () => {
        console.log(`Server is running on port ${port}`)
      })
    })
    .catch((err) => {
      console.error('Error initializing databases:', err.name)
      process.exit(1) // Exit the application if initialization fails
    })
}
