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
  chat.upsertOpenCodeSession(sessionRow(3000), fullMessages, fullUsage, { syncMeta: { v: 6, rawId: 'm3', rawTime: 3000, turnId: 't1', ordinal: 1, kernelUpdatedAt: 3000 } })
  const rowId = 'opencode:ses_inc_1'
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ?').get(rowId).n, 3)
  let state = chat.openCodeSyncState('ses_inc_1')
  assert.equal(state.rawId, 'm3')
  assert.equal(state.messageCount, 3, '断点记录本地消息总数，用于校验本地索引完整')
  assert.equal(state.turnId, 't1')

  // 2) 增量追加：只插入新消息 + 累加 token_usage + 更新元数据
  chat.upsertOpenCodeSession(sessionRow(5000, { title: '增量会话（改名）' }), [msg('user', '第二问', 4000), msg('assistant', '第二答', 5000)], fullUsage, {
    append: true,
    syncMeta: { v: 6, rawId: 'm5', rawTime: 5000, turnId: 't2', ordinal: 2, kernelUpdatedAt: 5000 }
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
  chat.upsertOpenCodeSession(sessionRow(6000, { title: '再次改名' }), [], [], { append: true, syncMeta: { v: 6, rawId: 'm5', rawTime: 5000, turnId: 't2', ordinal: 2, kernelUpdatedAt: 6000 } })
  assert.equal(db.db.prepare('SELECT title FROM chat_sessions WHERE id = ?').get(rowId).title, '再次改名')
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ?').get(rowId).n, 5)
  const legacyMetaRow = db.db.prepare('SELECT sync_meta FROM chat_sessions WHERE id = ?').get(rowId)
  assert.equal(chat.openCodeSyncState('ses_inc_1').messageCount, 5)
  assert.equal(chat.needsOpenCodeSync('ses_inc_1', 6000), false)
  // 3b) 旧版断点（无 v 或 v < 3）不能继续增量：即使 updated_at 一致也要回退全量重写，
  // 从而修复历史上因旧增量丢消息的会话。
  db.db.prepare('UPDATE chat_sessions SET sync_meta = ? WHERE id = ?').run(JSON.stringify({ rawId: 'm5', rawTime: 5000, turnId: 't2', ordinal: 2, messageCount: 5 }), rowId)
  assert.equal(chat.needsOpenCodeSync('ses_inc_1', 6000), true, '旧版断点即使时间一致也要重新全量同步')
  assert.equal(chat.openCodeSyncState('ses_inc_1'), null, '旧版断点不能用于增量同步')
  // 3c) v3 及更早断点（压缩卡片口径旧 / 曾重复追加）同样作废：强制全量重写刷新压缩元数据与历史
  db.db.prepare('UPDATE chat_sessions SET sync_meta = ? WHERE id = ?').run(JSON.stringify({ v: 3, rawId: 'm5', rawTime: 5000, turnId: 't2', ordinal: 2, messageCount: 5 }), rowId)
  assert.equal(chat.needsOpenCodeSync('ses_inc_1', 6000), true, 'v3 断点即使时间一致也要重新全量同步')
  assert.equal(chat.openCodeSyncState('ses_inc_1'), null, 'v3 断点不能继续增量')
  db.db.prepare('UPDATE chat_sessions SET sync_meta = ? WHERE id = ?').run(JSON.stringify({ v: 4, rawId: 'm5', rawTime: 5000, turnId: 't2', ordinal: 2, messageCount: 5 }), rowId)
  assert.equal(chat.needsOpenCodeSync('ses_inc_1', 6000), true, 'v4 断点强制全量重写一次以补齐 itemId/stepId')
  assert.equal(chat.openCodeSyncState('ses_inc_1'), null, 'v4 断点不能继续增量')
  db.db.prepare('UPDATE chat_sessions SET sync_meta = ? WHERE id = ?').run(legacyMetaRow.sync_meta, rowId)
  assert.equal(chat.openCodeSyncState('ses_inc_1').v, 6)
  // 3d) 没有断点但本地有消息（旧同步路径写入）：needsOpenCodeHeal 要求全量重写一次以修复重复/缺失
  db.db.prepare('UPDATE chat_sessions SET sync_meta = ? WHERE id = ?').run('', rowId)
  assert.equal(chat.openCodeSyncState('ses_inc_1'), null, '空断点不能增量')
  assert.equal(chat.needsOpenCodeHeal('ses_inc_1'), true, '空断点且有本地消息时需要全量重写')
  db.db.prepare('UPDATE chat_sessions SET message_count = 0 WHERE id = ?').run(rowId)
  assert.equal(chat.needsOpenCodeHeal('ses_inc_1'), false, '空会话不需要重写')
  db.db.prepare('UPDATE chat_sessions SET message_count = 5, link_mode = ? WHERE id = ?').run('manual', rowId)
  assert.equal(chat.needsOpenCodeHeal('ses_inc_1'), false, 'manual / imported 会话不参与修复重写')
  db.db.prepare('UPDATE chat_sessions SET link_mode = ?, sync_meta = ? WHERE id = ?').run('', legacyMetaRow.sync_meta, rowId)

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
  assert.equal(metaFull.v, 6)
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
  assert.equal(delta.syncMeta.v, 6)

  // 8) 断点落在 user 消息上（回复还没开始或中途同步过）：后续 assistant 回复归入同一回合，不能丢
  const afterUser = await service.getSessionDelta('ses_inc_1', { v: 6, rawId: 'm4', rawTime: 50, turnId: 'm4', ordinal: 2 })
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

  // 10) 流式中的 assistant 不能写进增量：写了会留半截，下一轮从旧断点重发又会把整段再追加一遍（重复回复）
  let streamingMsg = { id: 'm7', type: 'assistant', content: [{ type: 'text', text: '半截' }], time: { created: 90 } }
  const tailPages = [['m7', 'm6', 'm5'], ['m4', 'm3', 'm2', 'm1']]
  service.request = async (method, route, options = {}) => {
    const pageIndex = options.query?.cursor ? Number(options.query.cursor) : 0
    const ids = tailPages[pageIndex] || []
    const list = ids.map(id => (id === 'm7' ? streamingMsg : server.get(id)))
    return { data: list, cursor: { next: pageIndex + 1 < tailPages.length ? String(pageIndex + 1) : '' } }
  }
  const pending = await service.getSessionDelta('ses_inc_1', { v: 6, rawId: 'm3', rawTime: 40, turnId: 'm3', ordinal: 1 })
  assert.equal(pending.full, false)
  assert.deepEqual(pending.messages.map(m => m.role), ['user', 'assistant'], '流式中的 assistant 不写入增量')
  assert.equal(pending.messages.some(m => m.content === '半截'), false, '未完成的半截内容不能落库')
  assert.equal(pending.syncMeta.rawId, 'm6', '断点只推进到最后一条已落定的消息')
  chat.upsertOpenCodeSession({ ...sessionRow(8000), title: '流式增量' }, [msg('user', '旧问', 1000), msg('assistant', '旧答', 2000), msg('assistant', '旧继续', 2500)], [], { syncMeta: { v: 6, rawId: 'm3', rawTime: 40, turnId: 'm3', ordinal: 1, kernelUpdatedAt: 8000 } })
  chat.upsertOpenCodeSession(pending.session, pending.messages, pending.usage || [], { append: true, syncMeta: pending.syncMeta })
  streamingMsg = { id: 'm7', type: 'assistant', content: [{ type: 'text', text: '完整回答' }], time: { created: 90, completed: 95 } }
  const finished = await service.getSessionDelta('ses_inc_1', pending.syncMeta)
  assert.equal(finished.full, false)
  assert.deepEqual(finished.messages.map(m => m.content), ['完整回答'], '完成后一次性补写完整回答')
  assert.equal(finished.syncMeta.rawId, 'm7')
  chat.upsertOpenCodeSession(finished.session, finished.messages, finished.usage || [], { append: true, syncMeta: finished.syncMeta })
  const streamRows = db.db.prepare('SELECT role, content FROM chat_messages WHERE session_id = ? ORDER BY seq').all('opencode:ses_inc_1')
  assert.equal(streamRows.filter(row => row.content === '完整回答').length, 1, '完整回答只出现一次（不重复追加）')
  assert.equal(streamRows.some(row => row.content === '半截'), false, '半截内容不能留在本地索引')
  assert.equal(chat.openCodeSyncState('ses_inc_1').rawId, 'm7', '追加完成后断点与本地消息数保持一致')

  // 11) 压缩卡片：tokensAfter 取真实压缩后上下文并支持后续增量原地回填；防爆炸配置与技能白名单
  const { DEFAULT_SKILL_AUTO_LIST } = require('../electron/services/opencode-kernel-service')
  for (const banned of ['using-superpowers', 'brainstorming', 'test-driven-development', 'verification-before-completion', 'systematic-debugging']) {
    assert.ok(!DEFAULT_SKILL_AUTO_LIST.includes(banned), `${banned} 不得进入默认自动技能列表（防止压缩后强制反复重载）`)
  }
  service.ensureProfileConfig()
  const writtenCfg = service.readConfigFile()
  assert.equal(writtenCfg.compaction.background, false, '后台预写摘要默认关闭')
  assert.equal(writtenCfg.compaction.auto, true, '自动压缩保持开启')
  assert.equal(writtenCfg.compaction.keep.tokens, 32768, '压缩保留尾部默认 32k tokens')
  assert.equal(writtenCfg.tool_output.max_lines, 600, '工具输出最大行数收紧到 600')
  assert.equal(writtenCfg.tool_output.max_bytes, 32768, '工具输出最大字节收紧到 32KB')
  const cfgSnapshot = JSON.stringify(writtenCfg)
  service.ensureProfileConfig()
  assert.equal(JSON.stringify(service.readConfigFile()), cfgSnapshot, '上下文预算配置写入必须幂等')
  const customCfg = { compaction: { background: true, keep: { tokens: 65536 } }, tool_output: { max_bytes: 40000 } }
  service.ensureContextBudgetConfig(customCfg)
  assert.equal(customCfg.compaction.background, true, '用户显式配置的 compaction.background 不被覆盖')
  assert.equal(customCfg.compaction.keep.tokens, 65536, '用户显式配置的 keep.tokens 不被覆盖')
  assert.equal(customCfg.tool_output.max_bytes, 40000, '用户显式配置的 max_bytes 不被覆盖')
  assert.equal(customCfg.tool_output.max_lines, 600, '未配置的 max_lines 补默认')

  const summaryBody = '## Objective\n压缩摘要正文测试内容，长度超过十二个字符。'
  const turnsWithAfter = await service.convertMessagesToTurns([
    { id: 'a0', type: 'assistant', model: { id: 'm', providerID: 'mock' }, time: { created: 1000, completed: 1500 }, tokens: { input: 200000, cache: { read: 15000, write: 0 }, output: 50 } },
    { id: 'c1', type: 'compaction', status: 'completed', summary: summaryBody, time: { created: 2000 }, tokens: { input: 8000, cache: { read: 150000, write: 0 }, output: 3563, reasoning: 20 } },
    { id: 'a1', type: 'assistant', time: { created: 2028, completed: 2200 }, tokens: { input: 30000, cache: { read: 8933, write: 0 }, output: 120 }, content: [{ type: 'text', text: '压缩后继续干活' }] }
  ], { sessionId: 'ses_inc_compact' })
  const compItems = turnsWithAfter.flatMap(t => t.items).filter(i => i.type === 'system' && i.summary)
  assert.equal(compItems.length, 1)
  assert.equal(compItems[0].tokens_after, 38933, 'tokens_after 必须取压缩后第一条 assistant 的真实 prompt 输入量')
  assert.equal(compItems[0].tokens_after_real, true)
  assert.equal(compItems[0].tokens_before, 215000, 'tokens_before 取压缩前最后一步输入量（input+cache）')
  const compChat = service.chatMessagesFromTurns(turnsWithAfter).find(m => m.role === 'compaction')
  assert.equal(compChat.metadata.tokensAfter, 38933)
  assert.equal(compChat.metadata.tokensAfterReal, true)

  const pendingTurns = await service.convertMessagesToTurns([
    { id: 'c2', type: 'compaction', status: 'completed', summary: summaryBody, time: { created: 5000 }, tokens: { input: 100, cache: { read: 100000, write: 0 }, output: 3600 } }
  ], { sessionId: 'ses_inc_comp_bf' })
  const pendingCompChat = service.chatMessagesFromTurns(pendingTurns).find(m => m.role === 'compaction')
  assert.equal(pendingCompChat.metadata.tokensAfter, 3600)
  assert.equal(pendingCompChat.metadata.tokensAfterReal, false)
  const bfRow = { ...sessionRow(6000), id: 'ses_inc_comp_bf' }
  chat.upsertOpenCodeSession(bfRow, [pendingCompChat], [], { syncMeta: { v: 6, rawId: 'c2', rawTime: 5000, turnId: 't1', ordinal: 1, kernelUpdatedAt: 6000 } })
  const bfId = 'opencode:ses_inc_comp_bf'
  chat.upsertOpenCodeSession({ ...bfRow, updated_at: new Date(6000).toISOString() }, [{ role: 'assistant', content: '后续回复', createdAt: 5030, metadata: { turnId: 't1', ordinal: 1 } }], [], {
    append: true,
    syncMeta: { v: 6, rawId: 'a2', rawTime: 5040, turnId: 't1', ordinal: 1, kernelUpdatedAt: 6000 },
    compactionCandidates: [{ at: 5028, tokens: 38933 }]
  })
  const bfRows = db.db.prepare('SELECT seq, metadata_json FROM chat_messages WHERE session_id = ? ORDER BY seq').all(bfId)
  assert.equal(bfRows.length, 2, '回填只改 metadata，不增删行（断点 messageCount 不失效）')
  const bfMeta = JSON.parse(bfRows[0].metadata_json)
  assert.equal(bfMeta.tokensAfter, 38933, '后续增量补写真实压缩后上下文')
  assert.equal(bfMeta.tokensAfterReal, true)
  assert.equal(chat.openCodeSyncState('ses_inc_comp_bf').messageCount, 2, '回填后断点与消息数仍一致可继续增量')
  chat.resolvePendingCompactionTokens(bfId, [{ at: 9000, tokens: 199999 }])
  assert.equal(JSON.parse(db.db.prepare('SELECT metadata_json FROM chat_messages WHERE session_id = ? AND seq = 0').get(bfId).metadata_json).tokensAfter, 38933, '已确定的压缩后 token 不被后续步骤覆盖')

  // v5: HTTP text part 无 time 字段时 created_at 对齐前序 reasoning 完成时间，itemId/stepId 使历史+实时 SSE 精确去重并按步骤穿插
  const { turnsToMessages } = await import('../src/utils/kimi-live-transcript.mjs')
  const { mergeChatMessages, buildChatTranscript } = await import('../src/utils/chat-transcript.mjs')
  const v5Text = '我接着核对正式 PDF 和回归结果，重跑上次中断的全量测试。'
  const httpMessages = [
    { id: 'u_1', type: 'user', text: '继续', time: { created: 1000000 } },
    {
      id: 'as_1', type: 'assistant', time: { created: 1000005, completed: 1010000 },
      content: [
        { type: 'reasoning', text: 'Inspecting', time: { created: 1004000, completed: 1008000 } },
        { type: 'text', text: v5Text },
        { type: 'tool', id: 'call_1', name: 'shell', state: { status: 'completed', input: { command: 'ls' }, content: 'ok' }, time: { created: 1010001, completed: 1010200 } }
      ]
    },
    {
      id: 'as_2', type: 'assistant', time: { created: 1011000, completed: 1015000 },
      content: [
        { type: 'reasoning', text: 'Checking', time: { created: 1011000, completed: 1012000 } },
        { type: 'tool', id: 'call_2', name: 'read', state: { status: 'completed', input: { path: 'a.tex' }, content: 'tex' }, time: { created: 1012001, completed: 1013000 } }
      ]
    }
  ]
  const httpTurns = await service.convertMessagesToTurns(httpMessages, { sessionId: 'ses_v5' })
  const histRowsRaw = service.chatMessagesFromTurns(httpTurns)
  const textItem = httpTurns[0].items.find(i => i.type === 'assistant_message')
  assert.equal(textItem.created_at, 1008000, 'HTTP text part 无 time 时 created_at 取前序 reasoning 完成时间')
  assert.equal(textItem.item_id, 'as_1:text:0')
  assert.equal(textItem.step_id, 'as_1')
  assert.equal(histRowsRaw.find(r => r.role === 'assistant').metadata.itemId, 'as_1:text:0')
  assert.equal(histRowsRaw.find(r => r.role === 'assistant').metadata.stepId, 'as_1')
  const histRows = histRowsRaw.map((r, index) => ({ ...r, seq: index, created_at: r.createdAt }))
  const sseTurn = {
    turn_id: 'u_1', ordinal: 1, status: 'running', items: [
      { item_id: 'as_1:reasoning:0', type: 'reasoning', text: 'Inspecting', started_at: 1004000, duration_ms: 4000, status: 'ended' },
      { item_id: 'as_1:text:0', type: 'assistant_message', text: v5Text, created_at: 1008002, status: 'ended' },
      { item_id: 'as_1:tool:call_1', type: 'tool_call', name: 'Bash', input: 'ls', started_at: 1010001, output: 'ok', status: 'ended', outcome: 'completed' },
      { item_id: 'as_2:reasoning:0', type: 'reasoning', text: 'Checking', started_at: 1011000, status: 'ended' },
      { item_id: 'as_2:tool:call_2', type: 'tool_call', name: 'Read', input: 'a.tex', started_at: 1012001, output: 'tex', status: 'ended', outcome: 'completed' }
    ]
  }
  const mergedLiveHist = mergeChatMessages(histRows, turnsToMessages([sseTurn]))
  assert.equal(mergedLiveHist.filter(m => m.content === v5Text).length, 1, '端到端：HTTP 历史 + SSE 实时同一段文本只出现一次')
  assert.equal(mergedLiveHist.filter(m => m.role === 'tool').length, 2, '端到端：同一步工具即使 content 格式不同也不重复')
  const mergedTranscript = buildChatTranscript(mergedLiveHist, { busy: true })
  assert.deepEqual(mergedTranscript.map(t => t.type), ['user', 'reasoning-group', 'assistant', 'activity', 'reasoning-group', 'activity'], '端到端：文本在本步工具卡之前，第二步工具不混入第一步')
  assert.equal(mergedTranscript[2].message.content, v5Text)
  assert.equal(mergedTranscript[3].items.length, 1)


  // v6: kernel time.updated 被权限/模型/metadata 批量刷新时，侧栏对话时间与排序保持真实最后消息时间
  const tSid = 'ses_time_v6'
  const tMsgs = [
    { id: 'tu1', type: 'user', text: '继续', time: { created: 5000 } },
    { id: 'ta1', type: 'assistant', content: [{ type: 'text', text: '完成' }], time: { created: 6000, completed: 9000 } }
  ]
  assert.equal(service.lastActivityAtOf([{ type: 'user', time: { created: 100 } }, { type: 'idle', time: { created: 999 } }], 50), 100, 'idle 事件时间不参与对话时间计算')
  let kernelUpdatedIso = new Date(999000).toISOString()
  service.getSession = async id => ({ id, title: '时间测试', created_at: new Date(1000).toISOString(), updated_at: kernelUpdatedIso, model: 'mock/m' })
  service.fetchMessages = async () => tMsgs
  const fullT = await service.getSessionSync(tSid)
  assert.equal(fullT.session.activity_at, new Date(9000).toISOString(), 'activity_at 取最后一条 assistant 完成时间而非 kernel time.updated')
  assert.equal(fullT.syncMeta.kernelUpdatedAt, 999000)
  assert.equal(fullT.syncMeta.activityAt, 9000)
  assert.equal(fullT.syncMeta.v, 6)
  chat.upsertOpenCodeSession(fullT.session, fullT.messages, fullT.usage || [], { syncMeta: fullT.syncMeta })
  assert.equal(db.db.prepare('SELECT updated_at FROM chat_sessions WHERE id = ?').get('opencode:' + tSid).updated_at, 9000, 'chat_sessions.updated_at 写入最后消息时间')
  assert.equal(chat.openCodeSyncState(tSid).activityAt, 9000)
  assert.equal(chat.needsOpenCodeSync(tSid, 999000), false, 'row.updated_at(9000) 与 kernel time.updated(999000) 不同也不再误报需同步')

  // 权限批量 PATCH 把 kernel time.updated 推到 999999，无新消息 -> 对话时间与排序不变，变更标记吸收
  kernelUpdatedIso = new Date(999999).toISOString()
  assert.equal(chat.needsOpenCodeSync(tSid, 999999), true, 'kernel time.updated 变化仍能触发一次同步')
  const afterPerm = await service.getSessionSync(tSid)
  chat.upsertOpenCodeSession(afterPerm.session, afterPerm.messages, afterPerm.usage || [], { syncMeta: afterPerm.syncMeta })
  assert.equal(db.db.prepare('SELECT updated_at FROM chat_sessions WHERE id = ?').get('opencode:' + tSid).updated_at, 9000, '权限同步刷新 time.updated 后对话显示时间纹丝不动')
  assert.equal(chat.needsOpenCodeSync(tSid, 999999), false, '同步后 kernelUpdatedAt 对齐，不再循环重同步')

  // 新真实用户消息到达 -> 对话时间推进到新消息时间
  tMsgs.push({ id: 'tu2', type: 'user', text: '再改下', time: { created: 12000 } })
  kernelUpdatedIso = new Date(120500).toISOString()
  const afterNewMsg = await service.getSessionSync(tSid)
  chat.upsertOpenCodeSession(afterNewMsg.session, afterNewMsg.messages, afterNewMsg.usage || [], { syncMeta: afterNewMsg.syncMeta })
  assert.equal(db.db.prepare('SELECT updated_at FROM chat_sessions WHERE id = ?').get('opencode:' + tSid).updated_at, 12000, '新对话消息到达后时间正常前进')

  // 增量只有 idle 行（无新 user/assistant）时 activity_at 沿用断点 activityAt
  const cpT = chat.openCodeSyncState(tSid)
  service.fetchMessagesSince = async () => ({ full: false, messages: [{ id: 'tidle', type: 'idle', time: { created: 121000 } }] })
  kernelUpdatedIso = new Date(121000).toISOString()
  const emptyDelta = await service.getSessionDelta(tSid, cpT)
  assert.equal(emptyDelta.session.activity_at, new Date(12000).toISOString(), '纯 idle 增量保持原对话时间')
  assert.equal(emptyDelta.syncMeta.activityAt, 12000)
  assert.equal(emptyDelta.syncMeta.kernelUpdatedAt, 121000)

  console.log('chat incremental sync check passed')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  try { db.db.close() } catch { /* ignore */ }
  fs.rmSync(tmp, { recursive: true, force: true })
})
