const mongoose = require('mongoose')

let Schema = mongoose.Schema

let UserSchema = new Schema({
  userName: {
    type: String,
    unique: true,
  },
  password: String,
  sessionVersion: { type: Number, default: 0 },
  fullName: String,
  role: String,
})

module.exports = UserSchema
