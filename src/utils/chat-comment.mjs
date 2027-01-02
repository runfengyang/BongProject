export function formatCommentMessage(quote, comment) {
  const source = String(quote ?? '').replace(/\r\n?/g, '\n')
  const lines = source.split('\n')
  const quoted = lines.map(line => (line ? `> ${line}` : '>')).join('\n')
  const body = String(comment ?? '').trim()
  if (!quoted.trim()) return body
  return body ? `${quoted}\n\n评论：${body}` : quoted
}

export function commentQuoteExcerpt(quote, limit = 22) {
  const text = String(quote ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return '引用'
  const chars = Array.from(text)
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : text
}

export function parseCommentSegments(content) {
  const raw = String(content ?? '')
  if (!raw) return []
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  const segments = []
  let textLines = []
  const flushText = () => {
    const text = textLines.join('\n').replace(/^\n+|\n+$/g, '')
    if (text) segments.push({ type: 'text', text })
    textLines = []
  }
  let index = 0
  while (index < lines.length) {
    if (/^>/.test(lines[index])) {
      let end = index
      while (end < lines.length && /^>/.test(lines[end])) end += 1
      let next = end
      while (next < lines.length && !lines[next].trim()) next += 1
      const match = next < lines.length ? /^评论[：:]\s*(.*)$/.exec(lines[next]) : null
      if (match) {
        flushText()
        const quote = lines
          .slice(index, end)
          .map(line => line.replace(/^>\s?/, ''))
          .join('\n')
          .trim()
        let after = next + 1
        const extra = []
        while (after < lines.length && lines[after].trim() && !/^>/.test(lines[after]) && !/^评论[：:]/.test(lines[after])) {
          extra.push(lines[after])
          after += 1
        }
        const comment = [match[1], ...extra].join('\n').trim()
        segments.push({ type: 'comment', quote, comment })
        index = after
        continue
      }
    }
    textLines.push(lines[index])
    index += 1
  }
  flushText()
  return segments
}

export const COMMENT_CHAR_MIN = 0xe200
export const COMMENT_CHAR_MAX = 0xe3ff

export function isCommentTokenChar(ch) {
  if (!ch || ch.length !== 1) return false
  const code = ch.charCodeAt(0)
  return code >= COMMENT_CHAR_MIN && code <= COMMENT_CHAR_MAX
}

export function stripExternalCommentChars(text) {
  const re = new RegExp(`[${String.fromCharCode(COMMENT_CHAR_MIN)}-${String.fromCharCode(COMMENT_CHAR_MAX)}]`, 'g')
  return String(text ?? '').replace(re, '')
}

export function buildCommentMessage(text, commentForChar, expandText) {
  const parts = []
  let buf = ''
  const expand = typeof expandText === 'function' ? expandText : value => value
  const flush = () => {
    const piece = String(expand(buf) ?? '').trim()
    if (piece) parts.push(piece)
    buf = ''
  }
  for (const ch of String(text || '')) {
    if (isCommentTokenChar(ch)) {
      const info = commentForChar?.(ch)
      if (info && String(info.quote || '').trim()) {
        flush()
        parts.push(formatCommentMessage(info.quote, info.comment))
      }
    } else {
      buf += ch
    }
  }
  flush()
  return parts.join('\n\n')
}

export function ingestCommentSegments(markdownText, allocChar) {
  const raw = String(markdownText ?? '')
  const segments = parseCommentSegments(raw)
  if (!segments.some(segment => segment.type === 'comment')) return { text: raw, entries: [], found: false }
  const entries = []
  let out = ''
  for (const segment of segments) {
    if (segment.type === 'text') {
      out += segment.text
      continue
    }
    const ch = String(allocChar?.() || '')
    if (ch && isCommentTokenChar(ch)) {
      entries.push({ ch, quote: segment.quote, comment: segment.comment })
      out += ch
    } else {
      out += formatCommentMessage(segment.quote, segment.comment)
    }
  }
  return { text: out, entries, found: true }
}
