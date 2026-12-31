// playerAccess authenticates every write before these fields are built.
function bidMetadata(user) {
  return {
    author: user.userName,
    update_date: new Date().toLocaleDateString('en-GB', {
      day: 'numeric', month: 'short', year: 'numeric',
    }),
  }
}

function newBidFields({ body, user }) {
  return { ...body, ...bidMetadata(user) }
}

function explanationFields({ body, user }) {
  if (typeof body?.meaning !== 'string' || !body.meaning.trim()) return null
  // Older clients send a snapshot that can contain stale response links and flags.
  return { meaning: body.meaning, ...bidMetadata(user) }
}

module.exports = { newBidFields, explanationFields }
