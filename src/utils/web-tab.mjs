export function normalizeWebUrl(input) {
  const value = String(input || '').trim()
  if (!value) throw new Error('请输入网址')
  if (value.length > 4096) throw new Error('网址过长')
  const scheme = value.match(/^[a-z][a-z\d+.-]*:/i)
  const hostPort = scheme && /^\d/.test(value.slice(scheme[0].length))
  const candidate = scheme && !hostPort ? value : `https://${value}`
  let url
  try { url = new URL(candidate) } catch { throw new Error('无效的网址') }
  if (url.protocol === 'file:' && url.pathname.includes('/bongproject-blobs/')) return url.href
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('不支持此网页链接')
  return url.href
}

export function createWebFile(input, key = '') {
  const url = normalizeWebUrl(input)
  const id = String(key || `web:${crypto.randomUUID()}`)
  if (!id.startsWith('web:') || id.length > 4500) throw new Error('无效的网页标签')
  const parsed = new URL(url)
  const name = parsed.protocol === 'file:'
    ? decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '文件')
    : parsed.hostname
  return { type: 'web', key: id, name, kind: 'web', url }
}

export const MAX_WEB_HISTORY = 200

export function normalizeWebHistory(input, limit = MAX_WEB_HISTORY) {
  if (!Array.isArray(input)) return []
  const entries = input.flatMap(entry => {
    try {
      const url = normalizeWebUrl(entry?.url)
      const lastVisitedAt = Math.max(0, Math.floor(Number(entry.lastVisitedAt) || 0))
      const visitCount = Math.max(1, Math.min(1000000, Math.floor(Number(entry.visitCount) || 1)))
      return [{ url, title: String(entry.title || '').slice(0, 300), lastVisitedAt, visitCount }]
    } catch { return [] }
  }).sort((left, right) => right.lastVisitedAt - left.lastVisitedAt)
  const seen = new Map()
  for (const entry of entries) {
    const previous = seen.get(entry.url)
    if (previous) previous.visitCount = Math.min(1000000, previous.visitCount + entry.visitCount)
    else seen.set(entry.url, { ...entry, title: entry.title || new URL(entry.url).hostname })
  }
  return [...seen.values()].sort((left, right) => right.lastVisitedAt - left.lastVisitedAt).slice(0, limit)
}

export function updateWebHistory(input, { url: inputUrl, title = '', visit = true, now = Date.now() }) {
  const url = normalizeWebUrl(inputUrl)
  const history = normalizeWebHistory(input)
  const existing = history.find(entry => entry.url === url)
  const timestamp = Math.max(0, Math.floor(Number(now) || 0))
  const updated = {
    url,
    title: String(title || existing?.title || new URL(url).hostname).slice(0, 300),
    lastVisitedAt: visit ? timestamp : (existing?.lastVisitedAt || timestamp),
    visitCount: Math.min(1000000, (existing?.visitCount || 0) + (visit ? 1 : 0) || 1)
  }
  return normalizeWebHistory([updated, ...history.filter(entry => entry.url !== url)])
}
