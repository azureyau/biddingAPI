// Same contract in the API and the editor. Only the server's calculation can authorize a write.
const calls = Array.from({ length: 35 }, (_, index) =>
  String(1 + Math.floor(index / 5)) + 'cdhsn'[index % 5])
const rank = name => calls.indexOf(String(name).toLowerCase())
const label = name => rank(name) < 0 ? '—' :
  name[0] + ['♣', '♦', '♥', '♠', 'NT'][rank(name) % 5]

function inspect(nodes, base, existing = []) {
  const errors = []
  let adding = 0
  const kept = []
  function level(group, parent, options, inactive = false) {
    const seen = new Set()
    return group.map(node => {
      const fixed = node.mode === 'fixed'
      const index = fixed ? rank(node.value) : parent + Number(node.value)
      const bidName = calls[index]
      const current = bidName && options.find(b => rank(b.bidName) === index)
      const skip = inactive || !!node.skip
      const keep = !!current && !skip && current._id !== node.replaceId
      let error = ''
      if (!skip) {
        if (parent < 0 || !bidName || index <= parent) error = 'Choose a higher bid up to 7NT.'
        else if (seen.has(index)) error = 'Duplicate response at this level.'
        else if (node.replaceId && current?._id !== node.replaceId) error = 'Replacement target changed.'
        else if (!keep && !node.meaning.trim()) error = 'Enter an explanation.'
        if (error) errors.push(error)
        else if (keep) kept.push(bidName)
        else adding++
        seen.add(index)
      }
      // Option A: an unchecked match stops the entire incoming branch.
      const children = level(node.children, index, [], skip || keep || !!error)
      return { bidName, current, skip, keep, error, children }
    })
  }
  const tree = level(nodes, rank(base), existing)
  return { tree, errors, adding, kept }
}

module.exports = { calls, rank, label, inspect }
