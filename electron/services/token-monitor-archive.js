const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')

const MONITOR_DIR = path.join('Library', 'Application Support', 'Token Monitor')
const DEEPSEEK_FILE = 'deepseek-balance-v2.json'
const DAILY_FILE = 'daily-history-archive.json'
const SESSIONS_FILE = 'session-usage-archive.sqlite'

function monitorDirectory(home) {
  return path.join(home || os.homedir(), MONITOR_DIR)
}

function fileStamp(file) {
  try {
    const stat = fs.statSync(file)
    return `${stat.mtimeMs}:${stat.size}`
  } catch {
    return '-'
  }
}

function archiveSignature(home) {
  const dir = monitorDirectory(home)
  return [DAILY_FILE, SESSIONS_FILE, DEEPSEEK_FILE].map(name => fileStamp(path.join(dir, name))).join('|')
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function writeJsonAtomic(file, value) {
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`)
  fs.renameSync(temporary, file)
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

function importDaily(db, file) {
  const payload = readJson(file)
  if (!payload || !payload.days || typeof payload.days !== 'object') return 0
  const insertDay = db.prepare(`INSERT INTO token_monitor_days (day, active_ms, observations_json) VALUES (?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET active_ms = excluded.active_ms, observations_json = excluded.observations_json`)
  const insertObs = db.prepare(`INSERT INTO token_monitor_daily
    (day, client, model, provider, tokens, cost, messages, output_tokens, cache_read_tokens, reasoning_tokens, components_available)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, client, model) DO UPDATE SET provider = excluded.provider, tokens = excluded.tokens, cost = excluded.cost,
      messages = excluded.messages, output_tokens = excluded.output_tokens, cache_read_tokens = excluded.cache_read_tokens,
      reasoning_tokens = excluded.reasoning_tokens, components_available = excluded.components_available`)
  let rows = 0
  const days = []
  for (const [key, value] of Object.entries(payload.days)) {
    if (!value || typeof value !== 'object') continue
    const day = String(value.date || key || '').trim()
    if (!day) continue
    days.push(day)
    insertDay.run(day, Math.max(0, Math.round(Number(value.activeTimeMs) || 0)), JSON.stringify(value.observations || {}))
    for (const item of Object.values(value.observations || {})) {
      if (!item || typeof item !== 'object') continue
      let client = String(item.client || '').trim()
      let model = String(item.modelId || item.model || '').trim()
      if ((!client || !model) && typeof item.key === 'string') {
        try {
          const parsed = JSON.parse(item.key)
          if (Array.isArray(parsed)) { client = client || String(parsed[0] || ''); model = model || String(parsed[1] || '') }
        } catch { /* ignore malformed key */ }
      }
      if (!client && !model) continue
      insertObs.run(
        day,
        client,
        model,
        String(item.providerId || ''),
        Math.max(0, Math.round(Number(item.tokens) || 0)),
        Number(item.cost) || 0,
        Math.max(0, Math.round(Number(item.messages) || 0)),
        Math.max(0, Math.round(Number(item.outputTokens) || 0)),
        Math.max(0, Math.round(Number(item.cacheReadTokens) || 0)),
        Math.max(0, Math.round(Number(item.reasoningTokens) || 0)),
        item.tokenComponentsAvailable === true ? 1 : 0
      )
      rows += 1
    }
  }
  const placeholders = days.map(() => '?').join(',')
  if (days.length) db.prepare(`DELETE FROM token_monitor_days WHERE day NOT IN (${placeholders})`).run(...days)
  return rows
}

function readSessionRows(file) {
  if (!fs.existsSync(file)) return null
  let source
  try {
    source = new Database(file, { readonly: true, fileMustExist: true })
    return source.prepare('SELECT session_key, entry_json, revision FROM sessions').all()
  } catch {
    return null
  } finally {
    try { source?.close() } catch { /* ignore */ }
  }
}

function importSessions(db, file) {
  const rows = readSessionRows(file)
  if (!Array.isArray(rows)) return null
  const insert = db.prepare(`INSERT INTO token_monitor_sessions
    (session_key, client, session_id, captured_at, day, month, last_used_at, total_tokens, cost_usd, message_count, title, project_label, revision, entry_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_key) DO UPDATE SET client = excluded.client, session_id = excluded.session_id, captured_at = excluded.captured_at,
      day = excluded.day, month = excluded.month, last_used_at = excluded.last_used_at, total_tokens = excluded.total_tokens,
      cost_usd = excluded.cost_usd, message_count = excluded.message_count, title = excluded.title, project_label = excluded.project_label,
      revision = excluded.revision, entry_json = excluded.entry_json`)
  const keys = []
  let count = 0
  for (const row of rows) {
    let entry = {}
    try { entry = JSON.parse(row.entry_json) || {} } catch { entry = {} }
    const period = entry.periods?.allTime || {}
    const sessionKey = String(row.session_key || '')
    if (!sessionKey) continue
    keys.push(sessionKey)
    insert.run(
      sessionKey,
      String(entry.client || ''),
      String(entry.nativeSessionId || period.sessionId || entry.sessionId || ''),
      String(entry.capturedAt || ''),
      String(entry.day || ''),
      String(entry.month || ''),
      String(period.lastUsedAt || period.startedAt || entry.capturedAt || ''),
      Math.max(0, Math.round(Number(period.totalTokens) || 0)),
      Number(period.costUsd) || 0,
      Math.max(0, Math.round(Number(period.messageCount) || 0)),
      String(period.title || ''),
      String(period.projectLabel || entry.projectLabel || ''),
      Number(row.revision) || 0,
      JSON.stringify(entry)
    )
    count += 1
  }
  if (keys.length) db.prepare(`DELETE FROM token_monitor_sessions WHERE session_key NOT IN (${keys.map(() => '?').join(',')})`).run(...keys)
  return count
}

function importSpend(db, payload) {
  if (!payload || typeof payload !== 'object') return 0
  db.prepare("DELETE FROM token_monitor_spend WHERE provider = 'deepseek'").run()
  const insert = db.prepare(`INSERT INTO token_monitor_spend (provider, account_key, currency, day, amount)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(provider, account_key, currency, day) DO UPDATE SET amount = excluded.amount`)
  let count = 0
  for (const [accountKey, entry] of Object.entries(payload)) {
    if (!entry || typeof entry !== 'object') continue
    const currency = String(entry.currency || '').trim().toUpperCase()
    if (!currency) continue
    for (const [day, amount] of Object.entries(entry.dailySpend || {})) {
      const value = Number(amount)
      if (!Number.isFinite(value) || value <= 0) continue
      insert.run('deepseek', accountKey, currency, day, round2(value))
      count += 1
    }
  }
  return count
}

function mergeDeepSeekStore(payload, dataDir) {
  if (!dataDir || !payload || typeof payload !== 'object') return { changed: false }
  const target = path.join(dataDir, 'quota-deepseek-balance.json')
  const existing = readJson(target) || {}
  const merged = { ...existing }
  let changed = false
  for (const [accountKey, source] of Object.entries(payload)) {
    if (!source || typeof source !== 'object') continue
    const currency = String(source.currency || '').trim().toUpperCase()
    if (!currency) continue
    const current = merged[accountKey]
    if (!current || typeof current !== 'object') {
      merged[accountKey] = {
        version: source.version || 2,
        currency,
        trackingSince: Number(source.trackingSince) || Date.now(),
        lastPaid: source.lastPaid ?? null,
        allTimeSpend: round2(Number(source.allTimeSpend) || 0),
        dailySpend: { ...(source.dailySpend || {}) }
      }
      changed = true
      continue
    }
    if (String(current.currency || '').toUpperCase() !== currency) continue
    const dailySpend = {}
    for (const day of new Set([...Object.keys(current.dailySpend || {}), ...Object.keys(source.dailySpend || {})])) {
      const value = round2(Math.max(Number(current.dailySpend?.[day]) || 0, Number(source.dailySpend?.[day]) || 0))
      if (value > 0) dailySpend[day] = value
    }
    const trackingCandidates = [current.trackingSince, source.trackingSince].map(Number).filter(value => Number.isFinite(value) && value > 0)
    const trackingSince = trackingCandidates.length ? Math.min(...trackingCandidates) : Date.now()
    const dailyTotal = round2(Object.values(dailySpend).reduce((sum, value) => sum + value, 0))
    const allTimeSpend = round2(Math.max(Number(current.allTimeSpend) || 0, Number(source.allTimeSpend) || 0, dailyTotal))
    const next = {
      version: current.version || source.version || 2,
      currency,
      trackingSince,
      lastPaid: current.lastPaid ?? source.lastPaid ?? null,
      allTimeSpend,
      dailySpend
    }
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      merged[accountKey] = next
      changed = true
    }
  }
  if (changed) writeJsonAtomic(target, merged)
  return { changed }
}

function importTokenMonitorArchive(db, options = {}) {
  const signature = archiveSignature(options.home)
  if (!signature || signature === '-|-|-') return { signature: '', skipped: true, days: 0, dailyRows: 0, sessions: 0, spendDays: 0, merged: false }
  if (options.previousSignature && options.previousSignature === signature) {
    return { signature, skipped: true, days: 0, dailyRows: 0, sessions: 0, spendDays: 0, merged: false }
  }
  const dir = monitorDirectory(options.home)
  const dailyFile = path.join(dir, DAILY_FILE)
  const sessionsFile = path.join(dir, SESSIONS_FILE)
  const spendFile = path.join(dir, DEEPSEEK_FILE)
  const dailyDayCount = Object.keys(readJson(dailyFile)?.days || {}).length
  const dailyRows = db.transaction(() => importDaily(db, dailyFile))()
  const sessions = db.transaction(() => importSessions(db, sessionsFile))() || 0
  const spendPayload = readJson(spendFile)
  const spendDays = spendPayload ? db.transaction(() => importSpend(db, spendPayload))() : 0
  const merge = spendPayload ? mergeDeepSeekStore(spendPayload, options.dataDir) : { changed: false }
  return {
    signature,
    skipped: false,
    days: dailyDayCount,
    dailyRows,
    sessions,
    spendDays,
    merged: Boolean(merge.changed)
  }
}

module.exports = {
  archiveSignature,
  importTokenMonitorArchive,
  mergeDeepSeekStore
}
