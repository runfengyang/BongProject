const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { ChatService } = require('../electron/services/chat-service')
const { OpenCodeKernelService } = require('../electron/services/opencode-kernel-service')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-chat-incremental-'))
const db = new DatabaseService(path.join(tmp, 'chat.db'))
const chat = new ChatService(db, { home: tmp })

const sessionRow = (updatedAt, extra = {}) => ({
  id: 'ses_inc_1',
  title: '增量会话',
  cwd: '/tmp/inc',
  model: 'mock/m',
  created_at: new Date(1700000000000).toISOString(),
  updated_at: new Date(updatedAt).toISOString(),
  archived: false,
  ...extra
})
const msg = (role, content, createdAt) => ({ role, content, createdAt, metadata: { turnId: 't', ordinal: 1 } })

;(async () => {
  // 1) 全量同步写入断点
  const fullMessages = [msg('user', '第一问', 1000), msg('assistant', '第一答', 2000), msg('assistant', '继续', 2500)]
  const fullUsage = [{ day: '2026-01-01', model: 'mock/m', input: 10, output: 5, cacheRead: 2, cacheWrite: 0 }]
  chat.upsertOpenCodeSession(sessionRow(3000), fullMessages, fullUsage, { syncMeta: { v: 2, rawId: 'm3', rawTime: 3000, turnId: 't1', ordinal: 1 } })
  const rowId = 'opencode:ses_inc_1'
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ?').get(rowId).n, 3)
  let state = chat.openCodeSyncState('ses_inc_1')
  assert.equal(state.rawId, 'm3')
  assert.equal(state.messageCount, 3, '断点记录本地消息总数，用于校验本地索引完整')
  assert.equal(state.turnId, 't1')

  // 2) 增量追加：只插入新消息 + 累加 token_usage + 更新元数据
  chat.upsertOpenCodeSession(sessionRow(5000, { title: '增量会话（改名）' }), [msg('user', '第二问', 4000), msg('assistant', '第二答', 5000)], fullUsage, {
    append: true,
    syncMeta: { v: 2, rawId: 'm5', rawTime: 5000, turnId: 't2', ordinal: 2 }
  })
  const rows = db.db.prepare('SELECT seq, role, content FROM chat_messages WHERE session_id = ? ORDER BY seq').all(rowId)
  assert.deepEqual(rows.map(row => row.seq), [0, 1, 2, 3, 4], '追加消息 seq 连续')
  assert.deepEqual(rows.slice(3).map(row => row.content), ['第二问', '第二答'])
  const session = db.db.prepare('SELECT title, message_count, updated_at, sync_meta FROM chat_sessions WHERE id = ?').get(rowId)
  assert.equal(session.title, '增量会话（改名）')
  assert.equal(session.message_count, 5)
  assert.equal(session.updated_at, Date.parse(new Date(5000).toISOString()))
  const usage = db.db.prepare('SELECT input_tokens, output_tokens, cache_read_tokens FROM token_usage WHERE session_id = ?').get(rowId)
  assert.equal(usage.input_tokens, 20, '增量追加的用量累加进当天记录')
  assert.equal(usage.output_tokens, 10)
  state = chat.openCodeSyncState('ses_inc_1')
  assert.equal(state.rawId, 'm5')
  assert.equal(state.messageCount, 5)

  // 3) 增量只更新元数据（没有新消息）也能保存
  chat.upsertOpenCodeSession(sessionRow(6000, { title: '再次改名' }), [], [], { append: true, syncMeta: { v: 2, rawId: 'm5', rawTime: 5000, turnId: 't2', ordinal: 2 } })
  assert.equal(db.db.prepare('SELECT title FROM chat_sessions WHERE id = ?').get(rowId).title, '再次改名')
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ?').get(rowId).n, 5)
  const legacyMetaRow = db.db.prepare('SELECT sync_meta FROM chat_sessions WHERE id = ?').get(rowId)
  assert.equal(chat.openCodeSyncState('ses_inc_1').messageCount, 5)
  assert.equal(chat.needsOpenCodeSync('ses_inc_1', 6000), false)
  // 3b) 旧版断点（无 v 或 v < 2）不能继续增量：即使 updated_at 一致也要回退全量重写，
  // 从而修复历史上因旧增量丢消息的会话。
  db.db.prepare('UPDATE chat_sessions SET sync_meta = ? WHERE id = ?').run(JSON.stringify({ rawId: 'm5', rawTime: 5000, turnId: 't2', ordinal: 2, messageCount: 5 }), rowId)
  assert.equal(chat.needsOpenCodeSync('ses_inc_1', 6000), true, '旧版断点即使时间一致也要重新全量同步')
  assert.equal(chat.openCodeSyncState('ses_inc_1'), null, '旧版断点不能用于增量同步')
  db.db.prepare('UPDATE chat_sessions SET sync_meta = ? WHERE id = ?').run(legacyMetaRow.sync_meta, rowId)
  assert.equal(chat.openCodeSyncState('ses_inc_1').v, 2)

  // 4) 本地索引不完整时断点失效（回退全量）
  db.db.prepare("INSERT INTO chat_messages (session_id, seq, role, content, created_at, tool_name, metadata_json) VALUES (?, 99, 'user', 'x', 1, '', '{}')").run(rowId)
  assert.equal(chat.openCodeSyncState('ses_inc_1'), null, '本地消息数与断点不一致时不能继续增量')
  db.db.prepare("DELETE FROM chat_messages WHERE session_id = ? AND seq = 99").run(rowId)

  // 5) 断点结构：流式中未完成的 assistant 不能当断点
  const service = new OpenCodeKernelService({ profileDir: path.join(tmp, 'profile') })
  const rawDone = [
    { id: 'r1', type: 'user', time: { created: 100 } },
    { id: 'r2', type: 'assistant', time: { created: 200, completed: 300 } },
    { id: 'r3', type: 'idle', time: { created: 400 } }
  ]
  const metaFull = service.syncMetaFrom(rawDone, [{ turn_id: 'r1', ordinal: 1 }])
  assert.equal(metaFull.v, 2)
  assert.equal(metaFull.rawId, 'r3')
  assert.equal(metaFull.rawTime, 400)
  assert.equal(metaFull.turnId, 'r1')
  assert.equal(metaFull.ordinal, 1)
  const streaming = [{ id: 'r1', type: 'user', time: { created: 100 } }, { id: 'r2', type: 'assistant', time: { created: 200 } }]
  const metaStreaming = service.syncMetaFrom(streaming, [{ turn_id: 'r1', ordinal: 1 }])
  assert.equal(metaStreaming.rawId, 'r1', '未完成的 assistant 消息不作断点，退回到已完成的用户消息')
  assert.equal(metaStreaming.turnId, 'r1')
  assert.equal(service.syncMetaFrom([{ id: 'r2', type: 'assistant', time: { created: 200 } }], []), null, '没有已完成消息时不产生断点')

  // 6) 增量拉取：从最新往前翻页直到断点，结果按时间升序；找不到断点回退全量
  const server = new Map([
    ['m1', { id: 'm1', type: 'user', time: { created: 10 } }],
    ['m2', { id: 'm2', type: 'assistant', time: { created: 20, completed: 30 } }],
    ['m3', { id: 'm3', type: 'idle', time: { created: 40 } }],
    ['m4', { id: 'm4', type: 'user', time: { created: 50 } }],
    ['m5', { id: 'm5', type: 'assistant', content: [{ type: 'text', text: '第二答' }], time: { created: 60, completed: 70 } }],
    ['m6', { id: 'm6', type: 'idle', time: { created: 80 } }]
  ])
  const pagesDesc = [['m6', 'm5', 'm4'], ['m3', 'm2', 'm1']]
  service.request = async (method, route, options = {}) => {
    assert.equal(method, 'GET')
    assert.match(route, /\/api\/session\/ses_inc_1\/message$/)
    const cursor = options.query?.cursor
    const pageIndex = cursor ? Number(cursor) : 0
    const ids = pagesDesc[pageIndex] || []
    return { data: ids.map(id => server.get(id)), cursor: { next: pageIndex + 1 < pagesDesc.length ? String(pageIndex + 1) : '' } }
  }
  const since = await service.fetchMessagesSince('ses_inc_1', { rawId: 'm3', rawTime: 40 })
  assert.equal(since.full, false)
  assert.deepEqual(since.messages.map(m => m.id), ['m4', 'm5', 'm6'], '断点之后的消息按时间升序返回')
  const nothing = await service.fetchMessagesSince('ses_inc_1', { rawId: 'm6', rawTime: 80 })
  assert.deepEqual(nothing.messages, [], '没有新消息时返回空增量')
  const missing = await service.fetchMessagesSince('ses_inc_1', { rawId: 'gone', rawTime: 1 })
  assert.equal(missing.full, true, '断点不在远端时回退全量同步')
  const rewritten = await service.fetchMessagesSince('ses_inc_1', { rawId: 'm3', rawTime: 41 })
  assert.equal(rewritten.full, true, '断点时间戳不一致（历史被重写）时回退全量同步')

  // 7) 增量转换的 ordinal 连续
  service.apiData = async () => ({ id: 'ses_inc_1', title: 'x', location: { directory: '/tmp' }, time: { created: 1, updated: 2 } })
  const delta = await service.getSessionDelta('ses_inc_1', { rawId: 'm3', rawTime: 40, turnId: 'm3', ordinal: 1 })
  assert.equal(delta.full, false)
  assert.deepEqual(delta.messages.map(m => m.role), ['user', 'assistant'], '新增的 user / assistant 转成两条本地消息（idle 只结束回合）')
  assert.equal(delta.messages[1].content, '第二答')
  const userMeta = delta.messages[0].metadata
  assert.equal(userMeta.ordinal, 2, '增量回合的 ordinal 接续上一回合')
  assert.equal(userMeta.turnId, 'm4')
  assert.equal(delta.syncMeta.rawId, 'm6')
  assert.equal(delta.syncMeta.ordinal, 2)
  assert.equal(delta.syncMeta.v, 2)

  // 8) 断点落在 user 消息上（回复还没开始或中途同步过）：后续 assistant 回复归入同一回合，不能丢
  const afterUser = await service.getSessionDelta('ses_inc_1', { v: 2, rawId: 'm4', rawTime: 50, turnId: 'm4', ordinal: 2 })
  assert.equal(afterUser.full, false)
  assert.deepEqual(afterUser.messages.map(m => m.role), ['assistant'], '断点在 user 消息后时，后续 assistant 回复必须写入增量')
  assert.equal(afterUser.messages[0].content, '第二答')
  assert.equal(afterUser.messages[0].metadata.turnId, 'm4', '增量回复沿用原回合 turnId')
  assert.equal(afterUser.messages[0].metadata.ordinal, 2, '增量回复沿用原回合 ordinal')
  assert.equal(afterUser.syncMeta.rawId, 'm6')
  assert.equal(afterUser.syncMeta.turnId, 'm4')

  // 9) 断点落在回合中间：同回合后续 assistant 消息必须归入 initialTurn，而不是被丢弃
  const partial = await service.convertMessagesToTurns([
    { id: 'm2b', type: 'assistant', time: { created: 35, completed: 38 }, content: [{ type: 'reasoning', text: '继续思考' }, { type: 'text', text: '同回合后续' }] },
    { id: 'm4', type: 'user', text: '第二问', time: { created: 50 } },
    { id: 'm5', type: 'assistant', time: { created: 60, completed: 70 }, content: [{ type: 'text', text: '第二答' }] }
  ], { sessionId: 'ses_inc_1', initialTurn: { turn_id: 'm1', ordinal: 1 } })
  assert.equal(partial.length, 2, 'initialTurn 应作为第一个回合保留')
  assert.equal(partial[0].turn_id, 'm1')
  assert.equal(partial[0].ordinal, 1)
  assert.ok(partial[0].items.some(item => item.type === 'assistant_message' && item.text === '同回合后续'), '断点后的同回合消息不能丢')
  assert.equal(partial[1].turn_id, 'm4')
  assert.equal(partial[1].ordinal, 2)
  const partialChat = service.chatMessagesFromTurns(partial)
  assert.ok(partialChat.some(message => message.role === 'assistant' && message.content === '同回合后续'))
  assert.equal(partialChat.find(message => message.role === 'assistant' && message.content === '同回合后续').metadata.turnId, 'm1')
  console.log('chat incremental sync check passed')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  try { db.db.close() } catch { /* ignore */ }
  fs.rmSync(tmp, { recursive: true, force: true })
})
