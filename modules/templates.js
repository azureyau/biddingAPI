const { BidError } = require('./addBid')
const { allowedProfiles } = require('./playerAccess')
const { check, validId, cleanTree, capture, applyTemplate } = require('./templatePlan')

function templateModel(db, Schema) {
  return db.model('ResponseTemplate', new Schema({
    name: { type: String, required: true },
    owner: { type: String, required: true },
    profile: { type: String, required: true },
    shared: [String],
    nodes: { type: [Schema.Types.Mixed], required: true },
    version: { type: Number, default: 1 },
  }, { collection: 'responseTemplates', timestamps: true }))
}

async function library(Template, profile, user, action, body) {
  const owner = user.userName
  const profiles = allowedProfiles(owner)
  check(profiles.includes(profile), 'Access denied.', 403)
  if (action === 'list') {
    // A private source remains private, even when shared into a public profile.
    return Template.find({ profile: { $in: profiles }, $or: [{ profile }, { shared: profile }] })
      .sort({ name: 1 }).lean()
  }
  const editing = action === 'remove' || body.id !== undefined
  if (editing) {
    check(validId(body.id) && Number.isSafeInteger(body.version), 'Invalid template version.')
  }
  const filter = { _id: body.id, profile, version: body.version, owner }
  if (action === 'remove') {
    const result = await Template.deleteOne(filter)
    check(result.deletedCount === 1, 'Only the creator can delete the current version.', 409)
    return { removed: true }
  }
  check(typeof body.name === 'string' && body.name.trim() && body.name.length <= 100, 'Enter a template name.')
  check(Array.isArray(body.shared) && body.shared.every(p => p !== profile && profiles.includes(p)),
    'Invalid sharing destination.', 403)
  const fields = { name: body.name.trim(), shared: [...new Set(body.shared)], nodes: cleanTree(body.nodes) }
  if (!editing) return Template.create({ ...fields, owner, profile })
  const updated = await Template.findOneAndUpdate(filter, { $set: fields, $inc: { version: 1 } },
    { new: true, runValidators: true })
  check(updated, 'Template changed or unavailable. Reload before editing.', 409)
  return updated
}

function registerTemplates(app, authorize, db) {
  // Use authenticated POST even for previews. Public listing GETs allow guests.
  for (const action of ['list', 'save', 'remove', 'capture', 'preview', 'apply']) {
    app.post('/api/templates/:playerName/' + action, authorize, async (req, res, next) => {
      try {
        const player = req.params.playerName
        const model = db.Biddinglist[player]
        const body = req.body || {}
        if (action === 'capture') {
          const rows = await model.find({}).lean()
          return res.json({ nodes: capture(rows, body.sequence) })
        }
        if (action === 'preview' || action === 'apply') {
          return res.json(await applyTemplate(model, player, req.user, body, action === 'apply'))
        }
        return res.json(await library(db.templates, player, req.user, action, body))
      } catch (error) {
        if (error instanceof BidError) return res.status(error.status).json({ message: error.message })
        next(error)
      }
    })
  }
}

module.exports = { templateModel, library, registerTemplates }
