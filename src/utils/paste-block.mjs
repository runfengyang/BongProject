import { buildQuoteMessage } from './quote-to-chat.mjs'

export const PASTE_COLLAPSE_CHARS = 600
export const PASTE_COLLAPSE_LINES = 12

export function normalizeBlockText(raw) {
  return String(raw ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/g, '')
}

export function blockStats(raw) {
  const text = normalizeBlockText(raw)
  return {
    lines: text ? text.split('\n').length : 0,
    chars: Array.from(text).length
  }
}

export function shouldCollapsePaste(raw) {
  const { lines, chars } = blockStats(raw)
  return chars > PASTE_COLLAPSE_CHARS || lines > PASTE_COLLAPSE_LINES
}

export function formatCharCount(value) {
  return Math.max(0, Number(value) || 0).toLocaleString('en-US')
}

export function blockExcerpt(raw, limit = 24) {
  const lines = normalizeBlockText(raw).split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const first = lines[0] || ''
  if (!first) return '文本片段'
  const chars = Array.from(first)
  return chars.length > limit ? `${chars.slice(0, Math.max(1, limit)).join('')}…` : first
}

function cleanLabel(value) {
  return String(value || '').replace(/`/g, '').trim()
}

export function quoteOriginLabel(source = {}) {
  if (!source || typeof source !== 'object') return ''
  const kind = String(source.kind || '')
  if (kind === 'web') return cleanLabel(source.title || source.url || '')
  const label = cleanLabel(source.label)
  if (!label) return ''
  if (kind === 'pdf' && Number(source.page) > 0) {
    const page = Number(source.page)
    const end = Number(source.endPage) || page
    return `${label} · ${end > page ? `第 ${page}–${end} 页` : `第 ${page} 页`}`
  }
  if (kind === 'code' && Number(source.startLine) > 0) {
    const start = Number(source.startLine)
    const end = Number(source.endLine) || start
    return `${label} · ${end > start ? `第 ${start}–${end} 行` : `第 ${start} 行`}`
  }
  return label
}

export function makePasteBlock(raw) {
  const content = normalizeBlockText(raw)
  return { kind: 'paste', title: '粘贴的文本', originLabel: '', content, promptText: content }
}

export function makeQuoteBlock({ rawText, formatted, source } = {}) {
  const content = normalizeBlockText(rawText)
  const promptText = String(formatted || '') || buildQuoteMessage({ text: content, source })
  return { kind: 'quote', title: '引用文本', originLabel: quoteOriginLabel(source), content, promptText }
}
