const CLIENT_LABELS = { kimi: 'Kimi', codex: 'Codex', hermes: 'Hermes', dsh: 'DSH', opencode: 'OpenCode' }
const CLIENT_COLORS = { kimi: '#7d9f8d', codex: '#7a8fab', hermes: '#b08a79', dsh: '#a58f61', opencode: '#91829c' }
const FALLBACK_COLORS = ['#7d9f8d', '#7a8fab', '#b08a79', '#a58f61', '#91829c', '#d9d6cf']

function dayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function recentDays(count) {
  const base = new Date()
  base.setHours(0, 0, 0, 0)
  const dates = []
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const date = new Date(base)
    date.setDate(date.getDate() - offset)
    dates.push(dayKey(date))
  }
  return dates
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

function round4(value) {
  return Math.round((Number(value) + Number.EPSILON) * 10000) / 10000
}

function dayToUtc(day) {
  const [y, m, d] = String(day || '').split('-').map(Number)
  if (!y || !m || !d) return 0
  return Date.UTC(y, m - 1, d)
}

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

function buildArchiveSummary(db) {
  const totals = db.prepare(`SELECT COUNT(*) AS observations, COUNT(DISTINCT day) AS days, COUNT(DISTINCT client) AS client_count,
    COALESCE(SUM(tokens), 0) AS tokens, COALESCE(SUM(cost), 0) AS cost, MIN(day) AS first_day, MAX(day) AS last_day
    FROM token_monitor_daily`).get()
  if (!totals || !Number(totals.days)) return null
  let sessions = 0
  try { sessions = Number(db.prepare('SELECT COUNT(*) AS count FROM token_monitor_sessions').get().count) || 0 } catch { sessions = 0 }
  const clientRows = db.prepare(`SELECT client, COALESCE(SUM(tokens), 0) AS tokens, COALESCE(SUM(cost), 0) AS cost
    FROM token_monitor_daily GROUP BY client ORDER BY cost DESC, tokens DESC`).all()
  const totalCost = round2(totals.cost)
  const totalTokens = Math.round(Number(totals.tokens) || 0)
  const metric = totalCost > 0 ? 'currency' : 'tokens'
  const clients = clientRows.map((row, index) => {
    const key = String(row.client || 'unknown')
    return {
      key,
      label: CLIENT_LABELS[key] || key,
      color: CLIENT_COLORS[key] || FALLBACK_COLORS[index % FALLBACK_COLORS.length],
      tokens: Math.round(Number(row.tokens) || 0),
      cost: round2(row.cost),
      value: metric === 'currency' ? round2(row.cost) : Math.round(Number(row.tokens) || 0)
    }
  })
  const dailyRows = db.prepare(`SELECT day, client, COALESCE(SUM(cost), 0) AS cost, COALESCE(SUM(tokens), 0) AS tokens
    FROM token_monitor_daily GROUP BY day, client ORDER BY day`).all()
  const byDay = new Map()
  for (const row of dailyRows) {
    const day = String(row.day || '')
    if (!byDay.has(day)) byDay.set(day, {})
    const target = byDay.get(day)
    const client = String(row.client || 'unknown')
    target[client] = round4(target[client] || 0) + (metric === 'currency' ? Number(row.cost) || 0 : Number(row.tokens) || 0)
  }
  const makePoint = (date) => {
    const byClient = {}
    let total = 0
    for (const client of clients) {
      const value = Number(byDay.get(date)?.[client.key]) || 0
      if (value > 0) { byClient[client.key] = round4(value); total += value }
    }
    return { date, label: date.slice(5), total: metric === 'currency' ? round2(total) : Math.round(total), byClient }
  }
  const month = recentDays(30).map(makePoint)
  const firstMs = dayToUtc(totals.first_day)
  const lastMs = dayToUtc(totals.last_day)
  const weekCount = firstMs && lastMs >= firstMs ? Math.floor((lastMs - firstMs) / (7 * 86400000)) + 1 : 0
  const all = []
  for (let index = 0; index < weekCount; index += 1) {
    const start = firstMs + index * 7 * 86400000
    const byClient = {}
    let total = 0
    for (let offset = 0; offset < 7; offset += 1) {
      const row = byDay.get(utcDay(start + offset * 86400000))
      if (!row) continue
      for (const [client, value] of Object.entries(row)) {
        byClient[client] = round4((byClient[client] || 0) + (Number(value) || 0))
        total += Number(value) || 0
      }
    }
    const date = utcDay(start)
    all.push({ date, label: date.slice(5), total: metric === 'currency' ? round2(total) : Math.round(total), byClient })
  }
  const days = Number(totals.days) || 0
  return {
    days,
    observations: Number(totals.observations) || 0,
    sessions,
    firstDay: String(totals.first_day || ''),
    lastDay: String(totals.last_day || ''),
    tokens: totalTokens,
    cost: totalCost,
    metric,
    avgDailyCost: round2(totalCost / Math.max(1, days)),
    avgDailyTokens: Math.round(totalTokens / Math.max(1, days)),
    clients,
    rhythm: { month, all }
  }
}

function attachQuotaHistory(result, db) {
  if (!result || !db) return result
  try { result.archive = buildArchiveSummary(db) } catch { result.archive = null }
  return result
}

module.exports = { attachQuotaHistory, buildArchiveSummary }
