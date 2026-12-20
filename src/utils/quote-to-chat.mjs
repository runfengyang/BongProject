export const QUOTE_CHAT_EVENT = 'bp:quote-to-chat'
export const QUOTE_MAX_CHARS = 10000

function countNewlines(value) {
  let count = 0
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) === 10) count += 1
  }
  return count
}

export function lineRangeFromText(beforeStart, beforeEnd) {
  const startText = String(beforeStart ?? '')
  const endText = String(beforeEnd ?? '')
  const startLine = countNewlines(startText) + 1
  const endCount = countNewlines(endText)
  const endLine = Math.max(startLine, endText.endsWith('\n') ? endCount : endCount + 1)
  return { startLine, endLine }
}

function normalizeQuoteText(raw) {
  return String(raw ?? '').replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '').trimEnd()
}

function quoteOrigin(source = {}) {
  const kind = String(source.kind || '')
  if (kind === 'web') {
    const title = String(source.title || '').trim()
    const url = String(source.url || '').trim()
    if (title && url) return `—— 引用自 ${title}（${url}）`
    if (title || url) return `—— 引用自 ${title || url}`
    return ''
  }
  const label = String(source.label || '').trim()
  if (!label) return ''
  const parts = [`\`${label}\``]
  if (kind === 'code' && Number(source.startLine) > 0) {
    const start = Number(source.startLine)
    const end = Number(source.endLine) || start
    parts.push(end > start ? `第 ${start}–${end} 行` : `第 ${start} 行`)
  }
  if (kind === 'pdf' && Number(source.page) > 0) {
    const page = Number(source.page)
    const end = Number(source.endPage) || page
    parts.push(end > page ? `第 ${page}–${end} 页` : `第 ${page} 页`)
  }
  return `—— 引用自 ${parts.join(' · ')}`
}

export function buildQuoteMessage(input = {}, limit = QUOTE_MAX_CHARS) {
  const text = normalizeQuoteText(input?.text)
  if (!text.trim()) return ''
  const chars = Array.from(text)
  const clipped = chars.length > limit
  const body = clipped ? `${chars.slice(0, limit).join('')}…` : text
  const quoted = body.split('\n').map(line => (line ? `> ${line}` : '>')).join('\n')
  const note = clipped ? `（引用内容过长，已截断为前 ${limit} 个字符）` : ''
  const origin = quoteOrigin(input?.source)
  return [quoted, note, origin].filter(Boolean).join('\n\n')
}
