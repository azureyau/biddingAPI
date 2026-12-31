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

app.use(express.json())
let ExtractJwt = passportJWT.ExtractJwt
let JwtStrategy = passportJWT.Strategy

// Configure its options
let jwtOptions = {
  jwtFromRequest: ExtractJwt.fromAuthHeaderWithScheme('jwt'),
  secretOrKey: process.env.SECRET_KEY,
}

const { playerAccess, verifyClaims } = require('./modules/playerAccess')
const authorizePlayer = playerAccess(passport)
passport.use(new JwtStrategy(jwtOptions, verifyClaims))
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
      callback(new Error('Not allowed by CORS'))
    }
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}
app.use((req, res, next) => {
  if (req.method === 'GET') {
    cors({
      origin: corsOptions.origin,
      methods: ['GET'],
      allowedHeaders: corsOptions.allowedHeaders,
    })(req, res, next)
  } else {
    cors(corsOptions)(req, res, next) // Apply CORS for non-GET requests
  }
})

// app.post('/api/register', (req, res) => {
//   userService
//     .registerUser(req.body)
//     .then((msg) => {
//       res.json({ message: msg })
//     })
//     .catch((msg) => {
//       res.status(422).json({ message: msg })
//     })
// })

app.put(
  '/api/listings/:playerName',
  authorizePlayer,
  async (req, res) => {
    try {
      const { playerName } = req.params
      const { objID } = req.query
      const updateData = explanationFields(req)
      if (!updateData) {
        return res.status(400).json({ message: 'Enter an explanation.' })
      }

      // Validate parameters
      if (!objID) {
        return res
          .status(400)
          .json({ message: 'objID is required as a query parameter.' })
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
      res.status(500).json({ message: error.message })
    }
  }
)

app.post('/api/login', (req, res) => {
  userService
    .checkUser(req.body)
    .then((user) => {
      let payload = {
        _id: user._id,
        userName: user.userName,
        fullName: user.fullName,
        role: user.role,
      }

      const token = jwt.sign(payload, jwtOptions.secretOrKey)
      res.set('Cache-Control', 'no-store')

      res.json({ message: 'login successful', token: token })
    })
    .catch((msg) => {
      res.status(422).json({ message: msg })
    })
})

app.get('/api/listing/test/:objID', async (req, res) => {
  try {
    console.log(req.params.objID)
    const obj = await db.getBidByID('standard', req.params.objID)
    if (obj) {
      res.status(200).json(obj)
    } else {
      res.status(404).json({ message: 'data not found' })
    }
  } catch (error) {
    res.status(500).json({ message: error })
  }
})

app.get('/api/listings/:playerName', authorizePlayer, async (req, res) => {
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
      console.log('data note found')
      res.status(404).json({ message: 'data not found' })
    }
  } catch (error) {
    res.status(500).json({ message: error })
  }
})

app.get('/', async (req, res) => {
  res.sendFile(path.join(__dirname, 'test.json'))
})

app.get('/ping', (req, res) => {
  res.status(200).send('pong')
})

app.post(
  '/api/listings/:playerName',
  authorizePlayer,
  async (req, res) => {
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
      console.error('Error saving bid:', error)
      res.status(500).json({ message: 'Could not save the bid.' })
    }
  }
)

// app.post('/api/listings/1', async (req, res) => {
//   try {
//     const listing = await db.addNewResponse(
//       req.body.playerName,
//       req.body.bidSequence,
//       req.body.newBid
//     )
//     res.status(201).json(listing)
//   } catch (error) {
//     res.status(500).json({ message: error.message })
//   }
// })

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
    console.error('Error initializing databases:', err)
    process.exit(1) // Exit the application if initialization fails
  })

app.use((req, res) => {
  res.status(404).json({ message: '404: Page Not Found' })
})
