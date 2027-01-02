function buildSnippetSegments(content, query, radius = 52) {
  const text = String(content || '').replace(/\s+/g, ' ').trim()
  const needle = String(query || '').trim()
  if (!text || !needle) return []
  const lower = text.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const first = lower.indexOf(lowerNeedle)
  if (first < 0) return []
  const start = Math.max(0, first - radius)
  const end = Math.min(text.length, first + needle.length + radius)
  const windowText = text.slice(start, end)
  const segments = []
  const pushText = value => { if (value) segments.push({ text: value, hit: false }) }
  if (start > 0) pushText('…')
  let cursor = 0
  const lowerWindow = windowText.toLowerCase()
  while (cursor < windowText.length) {
    const idx = lowerWindow.indexOf(lowerNeedle, cursor)
    if (idx < 0) { pushText(windowText.slice(cursor)); break }
    pushText(windowText.slice(cursor, idx))
    segments.push({ text: windowText.slice(idx, idx + needle.length), hit: true })
    cursor = idx + needle.length
  }
  if (end < text.length) pushText('…')
  return segments
}

module.exports = { buildSnippetSegments }
