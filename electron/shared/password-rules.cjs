const crypto = require('node:crypto')

const MULTI_PART_SUFFIXES = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'co.uk', 'org.uk', 'ac.uk', 'com.au', 'net.au', 'org.au',
  'co.jp', 'ne.jp', 'or.jp', 'co.kr', 'com.hk', 'com.tw', 'com.sg'
])

function normalizeOrigin(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const candidates = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? [raw] : [`https://${raw}`]
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate)
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) continue
      return url.origin.toLowerCase()
    } catch { /* try next candidate */ }
  }
  return ''
}

function isSavableUrl(origin) {
  try {
    const url = new URL(String(origin || ''))
    if (url.protocol === 'https:') return true
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname)
  } catch {
    return false
  }
}

function displayHost(origin) {
  try {
    const url = new URL(String(origin || ''))
    return url.hostname.replace(/^www\./, '') + (url.port ? `:${url.port}` : '')
  } catch {
    return String(origin || '')
  }
}

function siteKeyFor(value) {
  let host = ''
  try {
    host = new URL(String(value || '')).hostname.toLowerCase()
  } catch {
    host = String(value || '').trim().toLowerCase().split('/')[0].split(':')[0]
  }
  if (!host) return ''
  host = host.replace(/^www\./, '')
  if (host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return host
  const labels = host.split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const last2 = labels.slice(-2).join('.')
  if (MULTI_PART_SUFFIXES.has(last2)) return labels.slice(-3).join('.')
  return last2
}

function entryIdFor(origin, username) {
  return `pw_${crypto.createHash('sha256').update(`${origin}\0${String(username || '')}`).digest('hex').slice(0, 20)}`
}

function matchEntriesForUrl(entries, rawUrl) {
  const origin = normalizeOrigin(rawUrl)
  if (!origin) return { origin: '', host: '', items: [] }
  const site = siteKeyFor(origin)
  const sorted = (Array.isArray(entries) ? entries : []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  const exact = sorted.filter(entry => entry.origin === origin)
  const related = sorted.filter(entry => entry.origin !== origin && site && siteKeyFor(entry.origin) === site)
  const items = [
    ...exact.map(entry => ({ entry, exact: true })),
    ...related.map(entry => ({ entry, exact: false }))
  ].slice(0, 20)
  return { origin, host: displayHost(origin), items }
}

module.exports = {
  normalizeOrigin,
  isSavableUrl,
  displayHost,
  siteKeyFor,
  entryIdFor,
  matchEntriesForUrl
}
