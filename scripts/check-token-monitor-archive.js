const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')
const { DatabaseService } = require('../electron/services/database-service')
const { importTokenMonitorArchive, mergeDeepSeekStore } = require('../electron/services/token-monitor-archive')
const { buildArchiveSummary } = require('../electron/services/quota-history')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-tm-archive-'))
const home = path.join(tmp, 'home')
const monitor = path.join(home, 'Library', 'Application Support', 'Token Monitor')
const dataDir = path.join(tmp, 'data')
fs.mkdirSync(monitor, { recursive: true })
fs.mkdirSync(dataDir, { recursive: true })

fs.writeFileSync(path.join(monitor, 'daily-history-archive.json'), JSON.stringify({
  version: 1,
  days: {
    '2026-12-17': {
      date: '2026-12-17',
      activeTimeMs: 1000,
      observations: {
        '["kimi","m"]': { client: 'kimi', modelId: 'm', providerId: 'moonshot', tokens: 100, cost: 0.5, messages: 2, tokenComponentsAvailable: true, outputTokens: 30, cacheReadTokens: 70, reasoningTokens: 10 }
      }
    },
    '2026-12-18': {
      date: '2026-12-18',
      activeTimeMs: 2000,
      observations: {
        '["codex","m2"]': { client: 'codex', modelId: 'm2', providerId: 'openai', tokens: 50, cost: 0.2, messages: 1, tokenComponentsAvailable: false }
      }
    }
  },
  liveDays: {}
}))
const sessions = new Database(path.join(monitor, 'session-usage-archive.sqlite'))
sessions.exec('CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE sessions (session_key TEXT PRIMARY KEY, entry_json TEXT NOT NULL, revision INTEGER NOT NULL);')
sessions.prepare('INSERT INTO sessions (session_key, entry_json, revision) VALUES (?, ?, ?)').run(
  'kimi:1',
  JSON.stringify({ client: 'kimi', sessionId: '1', day: '2026-12-18', capturedAt: '2026-12-18T02:00:00Z', periods: { allTime: { totalTokens: 100, costUsd: 0.5, lastUsedAt: '2026-12-18T01:00:00Z', models: { m: 100 }, title: 'T', projectLabel: '/p' } } }),
  3
)
sessions.close()
fs.writeFileSync(path.join(monitor, 'deepseek-balance-v2.json'), JSON.stringify({
  'acc-1': { version: 2, currency: 'CNY', trackingSince: 1000, lastPaid: 500, allTimeSpend: 100, dailySpend: { '2026-12-17': 10, '2026-12-18': 20 } },
  'acc-2': { version: 2, currency: 'CNY', trackingSince: 2000, lastPaid: 450, allTimeSpend: 19, dailySpend: { '2026-08-23': 12, '2026-08-24': 7 } }
}))
fs.writeFileSync(path.join(dataDir, 'quota-deepseek-balance.json'), JSON.stringify({
  'acc-1': { version: 2, currency: 'CNY', trackingSince: 1500, lastPaid: 480, allTimeSpend: 40, dailySpend: { '2026-12-17': 12, '2026-12-18': 5 } }
}))

const database = new DatabaseService(path.join(tmp, 'bp.db'))
try {
  const first = importTokenMonitorArchive(database.db, { home, dataDir })
  assert.equal(first.skipped, false)
  assert.equal(first.days, 2)
  assert.equal(first.dailyRows, 2)
  assert.equal(first.sessions, 1)
  assert.equal(first.spendDays, 4)
  assert.equal(first.merged, true)
  assert.equal(database.db.prepare('SELECT count(*) AS count FROM token_monitor_days').get().count, 2)
  const daily = database.db.prepare('SELECT count(*) AS count, sum(tokens) AS tokens, sum(cost) AS cost FROM token_monitor_daily').get()
  assert.equal(daily.count, 2)
  assert.equal(daily.tokens, 150)
  assert.ok(Math.abs(daily.cost - 0.7) < 1e-9)
  const storedSession = database.db.prepare('SELECT client, total_tokens, title FROM token_monitor_sessions').get()
  assert.deepEqual({ client: storedSession.client, total_tokens: storedSession.total_tokens, title: storedSession.title }, { client: 'kimi', total_tokens: 100, title: 'T' })
  const spend = database.db.prepare('SELECT count(*) AS count, sum(amount) AS amount FROM token_monitor_spend').get()
  assert.equal(spend.count, 4)
  assert.equal(spend.amount, 49)

  const merged = JSON.parse(fs.readFileSync(path.join(dataDir, 'quota-deepseek-balance.json'), 'utf8'))
  assert.equal(merged['acc-1'].trackingSince, 1000)
  assert.equal(merged['acc-1'].lastPaid, 480)
  assert.equal(merged['acc-1'].allTimeSpend, 100)
  assert.deepEqual(merged['acc-1'].dailySpend, { '2026-12-17': 12, '2026-12-18': 20 })
  assert.deepEqual(merged['acc-2'].dailySpend, { '2026-08-23': 12, '2026-08-24': 7 })

  const archive = buildArchiveSummary(database.db)
  assert.equal(archive.days, 2)
  assert.equal(archive.sessions, 1)
  assert.equal(archive.tokens, 150)
  assert.equal(archive.cost, 0.7)
  assert.equal(archive.clients.length, 2)
  assert.equal(archive.rhythm.month.length, 30)
  assert.equal(archive.rhythm.month.at(-2).total, 0.5)
  assert.equal(archive.rhythm.all.length, 1)
  assert.equal(archive.rhythm.all[0].total, 0.7)

  const second = importTokenMonitorArchive(database.db, { home, dataDir, previousSignature: first.signature })
  assert.equal(second.skipped, true)

  const missing = importTokenMonitorArchive(database.db, { home: path.join(tmp, 'missing'), dataDir })
  assert.equal(missing.skipped, true)
  assert.equal(database.db.prepare('SELECT count(*) AS count FROM token_monitor_sessions').get().count, 1)
} finally {
  database.db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log('token monitor archive check passed')
