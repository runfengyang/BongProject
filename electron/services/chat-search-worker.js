const { parentPort, workerData } = require('node:worker_threads')
const Database = require('better-sqlite3')
const { buildSnippetSegments } = require('../shared/chat-search-snippet.cjs')

const CHAT_PARSER_VERSION = 11
const MAX_SESSION_IDS = 500

let db = null

function connection() {
  if (db) return db
  db = new Database(workerData.dbPath, { readonly: true, fileMustExist: true, timeout: 5000 })
  db.pragma('query_only = ON')
  return db
}

parentPort.on('message', message => {
  const id = Number(message?.id) || 0
  if (!id) return
  try {
    const projectId = Number(message.projectId)
    const needle = String(message.query || '').toLowerCase()
    if (!Number.isSafeInteger(projectId) || projectId < 0 || !needle) {
      parentPort.postMessage({ id, ok: true, result: message.withSnippets ? { sessionIds: [], snippets: {} } : { sessionIds: [] } })
      return
    }
    // 消息正文搜索是同步全表 LIKE（大项目 100ms–500ms）：在 worker 里跑，主进程只负责标题匹配。
    // projectId = 0 表示全局模式：搜索所有项目及大总管会话。
    const scopeSql = projectId > 0 ? 'cs.project_id = ? AND COALESCE(cs.is_hub, 0) = 0' : 'cs.is_hub = 1'
    if (message.withSnippets) {
      const limit = Math.max(1, Math.min(200, Number(message.limit) || 80))
      const params = projectId > 0
        ? [projectId, CHAT_PARSER_VERSION, needle, limit]
        : [CHAT_PARSER_VERSION, needle, limit]
      const rows = connection().prepare(`
        SELECT DISTINCT m.session_id AS id FROM chat_messages m JOIN chat_sessions cs ON cs.id = m.session_id
        WHERE ${scopeSql} AND cs.parser_version = ? AND m.role IN ('user', 'assistant')
          AND instr(lower(m.content), ?) > 0
        LIMIT ?
      `).all(...params)
      const snippetStmt = connection().prepare(`
        SELECT content FROM chat_messages
        WHERE session_id = ? AND role IN ('user', 'assistant') AND instr(lower(content), ?) > 0
        ORDER BY seq DESC LIMIT 1
      `)
      const snippets = {}
      for (const row of rows) {
        const hit = snippetStmt.get(row.id, needle)
        if (hit) snippets[row.id] = buildSnippetSegments(hit.content, message.query)
      }
      parentPort.postMessage({ id, ok: true, result: { sessionIds: rows.map(row => row.id), snippets } })
      return
    }
    const params = projectId > 0
      ? [projectId, CHAT_PARSER_VERSION, needle, MAX_SESSION_IDS]
      : [CHAT_PARSER_VERSION, needle, MAX_SESSION_IDS]
    const rows = connection().prepare(`
      SELECT DISTINCT m.session_id AS id FROM chat_messages m JOIN chat_sessions cs ON cs.id = m.session_id
      WHERE ${scopeSql} AND cs.parser_version = ? AND m.role IN ('user', 'assistant')
        AND instr(lower(m.content), ?) > 0
      LIMIT ?
    `).all(...params)
    parentPort.postMessage({ id, ok: true, result: { sessionIds: rows.map(row => row.id) } })
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: String(error?.message || error) })
  }
})
