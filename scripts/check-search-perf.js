const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { ChatService } = require('../electron/services/chat-service')
const { DbWorkerService } = require('../electron/services/db-worker-service')
const { SEARCH_CANDIDATE_LIMIT } = require('../electron/services/asset-search')
const assetQuery = require('../electron/shared/asset-query.mjs')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-search-perf-'))
const dbPath = path.join(tmp, 'search.db')
const database = new DatabaseService(dbPath)
const chat = new ChatService(database, { home: tmp })

;(async () => {
  const project = database.saveProject({ name: 'Search perf', status: '进行中' })
  const sourceId = database.db.prepare("INSERT INTO sources (project_id, name, path, kind, device) VALUES (?, 'tmp', ?, 'directory', '1')")
    .run(project.id, tmp).lastInsertRowid
  const insert = database.db.prepare(`INSERT INTO assets (source_id, path, name, kind, size, modified_at, seen_at, present, cloud_only, pinyin)
    VALUES (?, ?, ?, 'other', 1, 1, 1, 1, 0, '')`)
  const total = SEARCH_CANDIDATE_LIMIT + 25
  database.db.transaction(() => {
    for (let index = 0; index < total; index += 1) insert.run(sourceId, `dir/report_${index}.txt`, `report_${index}.txt`)
  })()
  // 1) 命中数超过候选上限：截断并标记 truncated
  const truncated = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('report'), { limit: 50 })
  assert.equal(truncated.truncated, true, '命中超过候选上限时标记 truncated')
  assert.equal(truncated.candidateLimit, SEARCH_CANDIDATE_LIMIT)
  assert.equal(truncated.rows.length, 50)
  assert.equal(truncated.total, SEARCH_CANDIDATE_LIMIT, 'total 为候选集大小')
  // 2) 少量命中不截断
  const small = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('report_7.txt'), {})
  assert.equal(small.truncated, false)
  assert.equal(small.rows.length, 1)
  // 3) 非 ASCII 关键词跳过 pinyin 列（结果仍正确）
  const chinese = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('报告'), {})
  assert.equal(chinese.truncated, false)
  assert.equal(chinese.rows.length, 0)

  // 4) 聊天搜索：标题命中 + 内容命中（worker 预扫描结果）合并
  const pid = database.saveProject({ name: 'Chat search', status: '进行中' }).id
  const stamp = new Date(1700000000000).toISOString()
  const addSession = (id, title, messages) => {
    database.db.prepare(`INSERT INTO chat_sessions (id, source, source_session_id, title, cwd, model, project_id, link_mode, parent_id, agent_kind, agent_name,
      started_at, updated_at, message_count, file_path, file_size, file_mtime, indexed_at, parser_version)
      VALUES (?, 'opencode', ?, ?, '/tmp', '', ?, 'cwd', NULL, 'main', '', 1, ?, ?, '', 0, 0, 1, 11)`)
      .run(id, id.replace('opencode:', ''), title, pid, Date.parse(stamp), messages.length)
    messages.forEach((message, seq) => {
      database.db.prepare("INSERT INTO chat_messages (session_id, seq, role, content, created_at, tool_name, metadata_json) VALUES (?, ?, ?, ?, 1, '', '{}')")
        .run(id, seq, message.role, message.content)
    })
  }
  addSession('opencode:ses_title', 'Factor timing', [{ role: 'user', content: 'hello' }])
  addSession('opencode:ses_body', 'Other chat', [{ role: 'user', content: 'let us discuss the FACTOR model' }])
  addSession('opencode:ses_tool', 'Tool only', [{ role: 'tool', content: 'factor in tool output' }])
  assert.deepEqual(chat.listSessionsWithContentIds(pid, 'factor', ['opencode:ses_body']).map(row => row.id).sort(), ['opencode:ses_body', 'opencode:ses_title'], '标题命中与正文命中合并')
  assert.deepEqual(chat.listSessionsWithContentIds(pid, 'factor', []).map(row => row.id), ['opencode:ses_title'], '正文结果为空时只剩标题命中')

  // 5) DbWorkerService：真实 worker 查询 + 同 key 新请求取代旧请求
  const workerPath = path.join(__dirname, '..', 'electron', 'services', 'chat-search-worker.js')
  const worker = new DbWorkerService({ workerPath, dbPath, keyOf: payload => `chat:${payload.projectId}` })
  const first = worker.request({ projectId: pid, query: 'hello' })
  const second = worker.request({ projectId: pid, query: 'factor' })
  const [firstResult, secondResult] = await Promise.all([first, second])
  assert.equal(firstResult.canceled, true, '同一项目的新搜索会取消旧请求')
  assert.deepEqual((secondResult.sessionIds || []).sort(), ['opencode:ses_body'], 'worker 返回正文命中的 session id（只算 user/assistant，工具输出不算）')
  const none = await worker.request({ projectId: pid, query: 'zzz-not-found' })
  assert.deepEqual(none.sessionIds, [])
  worker.dispose()
  console.log('search perf check passed')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  try { database.db.close() } catch { /* ignore */ }
  fs.rmSync(tmp, { recursive: true, force: true })
})
