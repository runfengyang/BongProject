const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const Database = require('better-sqlite3')
const { CodexImportService, codexOpenCodeId } = require('../electron/services/codex-import-service')

function makeCodexHome(tmp) {
  const codexHome = path.join(tmp, 'codex')
  fs.mkdirSync(path.join(codexHome, 'sessions', '2026', '12', '14'), { recursive: true })
  fs.mkdirSync(path.join(codexHome, 'archived_sessions'), { recursive: true })

  const state = new Database(path.join(codexHome, 'state_5.sqlite'))
  state.exec(`CREATE TABLE threads (
    id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, model_provider TEXT,
    cwd TEXT, title TEXT, sandbox_policy TEXT, approval_mode TEXT, tokens_used INTEGER DEFAULT 0, has_user_event INTEGER DEFAULT 0,
    archived INTEGER DEFAULT 0, archived_at INTEGER, cli_version TEXT DEFAULT '', first_user_message TEXT DEFAULT '',
    agent_nickname TEXT, agent_role TEXT, memory_mode TEXT DEFAULT 'enabled', model TEXT, reasoning_effort TEXT,
    created_at_ms INTEGER, updated_at_ms INTEGER, thread_source TEXT, preview TEXT DEFAULT '', recency_at INTEGER DEFAULT 0,
    recency_at_ms INTEGER DEFAULT 0, history_mode TEXT DEFAULT 'legacy', name TEXT
  )`)
  const insertThread = state.prepare(`INSERT INTO threads (id, rollout_path, created_at, updated_at, source, model_provider, cwd, title, sandbox_policy, approval_mode, archived, first_user_message, model, name, preview)
    VALUES (?, ?, ?, ?, ?, 'openai', ?, ?, '{}', 'never', ?, ?, ?, ?, ?)`)
  insertThread.run('11111111-1111-4111-8111-111111111111', '', 1797237550, 1797238390, 'vscode', '/tmp/project', 'Fix the parser', 0, '帮我把 parser 修好', 'gpt-6', 'Fix the parser', '帮我把 parser 修好')
  insertThread.run('22222222-2222-4222-8222-222222222222', '', 1797237000, 1797237100, 'vscode', '/tmp/other', 'Archived chat', 1, 'old thread', 'gpt-6', 'Archived chat', 'old thread')
  insertThread.run('33333333-3333-4333-8333-333333333333', '', 1797237600, 1797237700, '{"subagent":{"thread_spawn":{"parent_thread_id":"11111111-1111-4111-8111-111111111111"}}}', '/tmp/project', 'Subagent work', 0, 'sub', 'gpt-6', '', '')
  insertThread.run('44444444-4444-4444-8444-444444444444', '', 1797236000, 1797236100, 'cli', '/tmp/legacy', 'Legacy rollout', 0, 'hello from rollout', 'gpt-5', '', 'hello from rollout')
  insertThread.run('66666666-6666-4666-8666-666666666666', '', 1797237700, 1797237800, 'vscode', '/tmp/project', 'Full rollout with partial history', 0, '检查 rollout', 'gpt-6', 'Full rollout with partial history', '检查 rollout')
  state.close()

  const history = new Database(path.join(codexHome, 'thread_history_1.sqlite'))
  history.exec(`CREATE TABLE thread_turns (thread_id TEXT, turn_id TEXT, rollout_ordinal INTEGER, status TEXT, error_json TEXT, started_at INTEGER, completed_at INTEGER)`)
  history.exec(`CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INTEGER, created_at_ms INTEGER, item_json TEXT, item_type TEXT, updated_at_ordinal INTEGER DEFAULT 0, started_at_ms INTEGER, completed_at_ms INTEGER)`)
  const insertTurn = history.prepare('INSERT INTO thread_turns VALUES (?, ?, ?, ?, ?, ?, ?)')
  const insertItem = history.prepare('INSERT INTO thread_items (thread_id, turn_id, item_id, rollout_ordinal, created_at_ms, item_json, item_type, started_at_ms, completed_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const T1 = 'aa000000-0000-4000-8000-000000000001'
  insertTurn.run('11111111-1111-4111-8111-111111111111', T1, 1, 'completed', null, 1797237550, 1797237600)
  insertItem.run('11111111-1111-4111-8111-111111111111', T1, 'item-1', 1, 1797237550000, JSON.stringify({ type: 'userMessage', id: 'item-1', content: [{ type: 'text', text: '帮我把 parser 修好' }] }), 'userMessage', null, null)
  insertItem.run('11111111-1111-4111-8111-111111111111', T1, 'item-2', 2, 1797237551000, JSON.stringify({ type: 'reasoning', id: 'rs_1', summary: ['**Inspecting parser**'] }), 'reasoning', 1797237551000, 1797237552000)
  insertItem.run('11111111-1111-4111-8111-111111111111', T1, 'item-3', 3, 1797237553000, JSON.stringify({ type: 'commandExecution', id: 'exec-1', command: 'ls -la', status: 'completed', exitCode: 0, aggregatedOutput: 'a.txt' }), 'commandExecution', 1797237553000, 1797237554000)
  insertItem.run('11111111-1111-4111-8111-111111111111', T1, 'item-4', 4, 1797237555000, JSON.stringify({ type: 'agentMessage', id: 'msg_1', text: '已经修好了。' }), 'agentMessage', 1797237555000, 1797237555000)
  insertTurn.run('11111111-1111-4111-8111-111111111111', 'aa000000-0000-4000-8000-000000000002', 5, 'failed', JSON.stringify({ message: 'upstream failed' }), 1797237600, 1797237610)
  insertItem.run('11111111-1111-4111-8111-111111111111', 'aa000000-0000-4000-8000-000000000002', 'item-5', 5, 1797237600000, JSON.stringify({ type: 'userMessage', id: 'item-5', content: [{ type: 'text', text: '再检查一遍' }] }), 'userMessage', null, null)
  // 只在 thread_history 里存在的旧对话（state_5 里没有）
  insertTurn.run('55555555-5555-4555-8555-555555555555', 'bb000000-0000-4000-8000-000000000001', 1, 'completed', null, 1797235000, 1797235100)
  insertItem.run('55555555-5555-4555-8555-555555555555', 'bb000000-0000-4000-8000-000000000001', 'item-1', 1, 1797235000000, JSON.stringify({ type: 'userMessage', id: 'item-1', content: [{ type: 'text', text: '很久以前的问题' }] }), 'userMessage', null, null)
  insertItem.run('55555555-5555-4555-8555-555555555555', 'bb000000-0000-4000-8000-000000000001', 'item-2', 2, 1797235001000, JSON.stringify({ type: 'agentMessage', id: 'msg-1', text: '很久以前的回答' }), 'agentMessage', 1797235001000, 1797235001000)
  // history 只是 Codex 的分页投影（缺 commandExecution 等条目）；同一对话有 rollout 时必须用完整 rollout
  insertTurn.run('66666666-6666-4666-8666-666666666666', 'cc000000-0000-4000-8000-000000000001', 1, 'completed', null, 1797237700, 1797237800)
  insertItem.run('66666666-6666-4666-8666-666666666666', 'cc000000-0000-4000-8000-000000000001', 'item-1', 1, 1797237700000, JSON.stringify({ type: 'userMessage', id: 'item-1', content: [{ type: 'text', text: '检查 rollout' }] }), 'userMessage', null, null)
  insertItem.run('66666666-6666-4666-8666-666666666666', 'cc000000-0000-4000-8000-000000000001', 'item-2', 2, 1797237701000, JSON.stringify({ type: 'agentMessage', id: 'msg-1', text: 'history 里只有这条' }), 'agentMessage', 1797237701000, 1797237701000)
  history.close()

  // Both history and rollout exist for 6666: rollout wins (full tool calls + web search).
  const fullRolloutLines = [
    { timestamp: '2026-12-14T08:10:00.000Z', type: 'session_meta', payload: { id: '66666666-6666-4666-8666-666666666666', cwd: '/tmp/project' } },
    { timestamp: '2026-12-14T08:10:01.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-9', started_at: 1797237701 } },
    { timestamp: '2026-12-14T08:10:02.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<recommended_plugins>noise</recommended_plugins>' }] } },
    { timestamp: '2026-12-14T08:10:02.100Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '检查 rollout' }] } },
    { timestamp: '2026-12-14T08:10:03.000Z', type: 'response_item', payload: { type: 'reasoning', summary: ['**Checking**'], content: [] } },
    { timestamp: '2026-12-14T08:10:04.000Z', type: 'response_item', payload: { type: 'function_call', call_id: 'call_9', name: 'exec_command', arguments: JSON.stringify({ cmd: 'ls' }) } },
    { timestamp: '2026-12-14T08:10:05.000Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_9', output: 'Process exited with code 0\nOutput:\na.txt' } },
    { timestamp: '2026-12-14T08:10:06.000Z', type: 'response_item', payload: { type: 'web_search_call', id: 'ws_9', status: 'completed', action: { type: 'search', query: 'vix options' } } },
    { timestamp: '2026-12-14T08:10:07.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'rollout 的完整回答' }] } },
    { timestamp: '2026-12-14T08:10:08.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-9', completed_at: 1797237800 } }
  ].map(line => JSON.stringify(line)).join('\n')
  fs.writeFileSync(path.join(codexHome, 'sessions', '2026', '12', '14', 'rollout-2026-12-14T08-10-00-66666666-6666-4666-8666-666666666666.jsonl'), fullRolloutLines)

  // Rollout-only thread（只有 rollout 文件，不在 thread_history 里）
  const rolloutLines = [
    { timestamp: '2026-12-14T08:00:00.000Z', type: 'session_meta', payload: { id: '44444444-4444-4444-8444-444444444444', cwd: '/tmp/legacy' } },
    { timestamp: '2026-12-14T08:00:01.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1', started_at: 1797235201 } },
    { timestamp: '2026-12-14T08:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] } },
    { timestamp: '2026-12-14T08:00:02.100Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello from rollout' }] } },
    { timestamp: '2026-12-14T08:00:03.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Checking files.' }] } },
    { timestamp: '2026-12-14T08:00:04.000Z', type: 'response_item', payload: { type: 'function_call', call_id: 'call_1', name: 'exec_command', arguments: JSON.stringify({ cmd: 'pwd' }) } },
    { timestamp: '2026-12-14T08:00:05.000Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_1', output: 'Process exited with code 0\nOutput:\n/tmp/legacy' } },
    { timestamp: '2026-12-14T08:00:06.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } },
    { timestamp: '2026-12-14T08:00:07.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1', completed_at: 1797235207 } }
  ].map(line => JSON.stringify(line)).join('\n')
  fs.writeFileSync(path.join(codexHome, 'archived_sessions', 'rollout-2026-12-14T08-00-00-44444444-4444-4444-8444-444444444444.jsonl.zst'), zlib.zstdCompressSync(Buffer.from(rolloutLines)))
  const archivedLines = [
    { timestamp: '2026-12-14T07:00:00.000Z', type: 'session_meta', payload: { id: '22222222-2222-4222-8222-222222222222', cwd: '/tmp/other' } },
    { timestamp: '2026-12-14T07:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'old thread' }] } },
    { timestamp: '2026-12-14T07:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'old answer' }] } }
  ].map(line => JSON.stringify(line)).join('\n')
  fs.writeFileSync(path.join(codexHome, 'archived_sessions', 'rollout-2026-12-14T07-00-00-22222222-2222-4222-8222-222222222222.jsonl'), archivedLines)
  // Codex 桌面端的项目归类（侧边栏）：local-projects + thread-project-assignments + project-order
  fs.writeFileSync(path.join(codexHome, '.codex-global-state.json'), JSON.stringify({
    'local-projects': {
      'proj-a': { id: 'proj-a', name: 'Project A', rootPaths: ['/tmp/project'] },
      'proj-b': { id: 'proj-b', name: 'Project B', rootPaths: ['/tmp/b'] }
    },
    'project-order': ['proj-b', 'proj-a'],
    'thread-project-assignments': {
      '44444444-4444-4444-8444-444444444444': { projectKind: 'local', projectId: 'proj-b' }
    },
    'projectless-thread-ids': ['22222222-2222-4222-8222-222222222222']
  }))
  return codexHome
}

async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-codex-import-'))
  try {
    const codexHome = makeCodexHome(tmp)
    const chatRows = new Map()
    const chatService = {
      db: {
        prepare: sql => ({
          all: () => [...chatRows.entries()].map(([id, projectId]) => ({ id, project_id: projectId })),
          get: arg => (/FROM projects/.test(sql) ? { id: Number(arg), name: 'P' } : null),
          run: (...args) => {
            if (/^UPDATE chat_sessions SET project_id/.test(sql)) chatRows.get(args[3]).projectId = args[0]
            return { changes: 1 }
          }
        })
      },
      findProjectId: () => 7,
      findProjectByName: () => null,
      upsertOpenCodeSession: (_session, _messages, _usage, ) => 1,
      refreshProjectLinks: () => {},
      emitIndex: () => {}
    }
    const calls = []
    const kernel = {
      status: async () => ({ connected: true, version: 'check' }),
      request: async (method, route, options = {}) => {
        calls.push({ method, route, body: options.body })
        if (method === 'GET') { const error = new Error('not found'); error.status = 404; throw error }
        if (route === '/api/experimental/session/import') return { id: options.body.info.id }
        return {}
      },
      getSessionSync: async id => {
        chatRows.set(`opencode:${id}`, { projectId: null })
        return { session: { id, title: 'synced', cwd: '/tmp/project', created_at: '2026-12-14T08:00:00.000Z', updated_at: '2026-12-14T08:10:00.000Z' }, messages: [{ role: 'user', content: 'x' }], usage: [] }
      }
    }
    const service = new CodexImportService({
      codexHome,
      chatService,
      kernel,
      resolveProjectRoots: () => ['/tmp/project'],
      emit: () => {}
    })

    const scan = service.scan({ force: true })
    assert.equal(scan.available, true)
    const ids = scan.threads.map(thread => thread.id)
    assert.ok(ids.includes('11111111-1111-4111-8111-111111111111'), 'history thread listed')
    assert.ok(ids.includes('22222222-2222-4222-8222-222222222222'), 'archived thread listed')
    assert.ok(ids.includes('44444444-4444-4444-8444-444444444444'), 'rollout-only thread listed')
    assert.ok(ids.includes('55555555-5555-4555-8555-555555555555'), 'history-only thread listed')
    assert.ok(!ids.includes('33333333-3333-4333-8333-333333333333'), 'subagent threads are hidden')
    const legacy = scan.threads.find(thread => thread.id === '55555555-5555-4555-8555-555555555555')
    assert.equal(legacy.title, '很久以前的问题')
    assert.equal(legacy.cwd, '')
    const main = scan.threads.find(thread => thread.id === '11111111-1111-4111-8111-111111111111')
    assert.equal(main.title, 'Fix the parser')
    assert.equal(main.projectId, 7)
    assert.equal(main.imported, false)
    assert.equal(main.turns, 2)
    assert.equal(scan.threads.find(thread => thread.id === '22222222-2222-4222-8222-222222222222').archived, true)
    // 按 Codex 项目归类：项目顺序沿用 project-order；显式分配优先，其次按工作目录匹配 rootPaths
    assert.deepEqual(scan.codexProjects.map(project => `${project.name}:${project.threadCount}`), ['Project B:1', 'Project A:2'])
    assert.equal(main.codexProjectId, 'proj-a', 'cwd 落在 Project A 的 rootPaths 下')
    assert.equal(main.codexProjectName, 'Project A')
    const rolloutThread = scan.threads.find(thread => thread.id === '44444444-4444-4444-8444-444444444444')
    assert.equal(rolloutThread.codexProjectId, 'proj-b', 'thread-project-assignments 优先于 cwd')
    assert.equal(rolloutThread.codexProjectName, 'Project B')
    assert.equal(scan.threads.find(thread => thread.id === '22222222-2222-4222-8222-222222222222').codexProjectId, '', '未分配且不匹配目录的对话归入未归类')
    assert.equal(scan.threads.find(thread => thread.id === '55555555-5555-4555-8555-555555555555').codexProjectId, '')

    const preview = service.preview(main.id)
    assert.equal(preview.ok, true)
    assert.deepEqual(preview.messages.map(message => message.role), ['user', 'assistant', 'user'])
    assert.match(preview.messages[1].text, /已经修好了/)

    const built = service.buildPayload(main, { id: 7, name: 'P' })
    assert.equal(built.messages.filter(message => message.type === 'user').length, 2)
    const assistant = built.messages.find(message => message.type === 'assistant')
    assert.deepEqual(assistant.content.map(part => part.type), ['reasoning', 'tool', 'text'])
    assert.equal(assistant.content[1].name, 'Bash')
    assert.equal(assistant.content[1].state.status, 'completed')
    const idle = built.messages.filter(message => message.type === 'idle')
    assert.equal(idle[0].outcome, 'succeeded')
    assert.equal(idle[1].outcome, 'failed')
    assert.equal(built.payload.info.metadata.bongproject.migratedFrom, 'codex')
    assert.equal(built.payload.location.directory, '/tmp/project')

    const rolloutBuilt = service.buildPayload(scan.threads.find(thread => thread.id === '44444444-4444-4444-8444-444444444444'), { id: 7, name: 'P' })
    assert.equal(rolloutBuilt.messages.length, 3)
    const rolloutUserTexts = rolloutBuilt.messages.filter(message => message.type === 'user').map(message => message.text)
    assert.deepEqual(rolloutUserTexts, ['hello from rollout'], 'injected environment_context is dropped')
    const rolloutTool = rolloutBuilt.messages.flatMap(message => message.content || []).find(part => part.type === 'tool')
    assert.equal(rolloutTool.name, 'Bash')
    assert.match(rolloutTool.state.input.command, /pwd/)

    // 同一对话既有分页 history 又有完整 rollout：导入必须用 rollout（含工具调用与 web search），
    // 并剔掉 Codex 注入的 <recommended_plugins> 伪用户消息。
    const fullThread = scan.threads.find(thread => thread.id === '66666666-6666-4666-8666-666666666666')
    assert.ok(fullThread, 'dual-source thread listed')
    const fullBuilt = service.buildPayload(fullThread, { id: 7, name: 'P' })
    assert.deepEqual(fullBuilt.messages.filter(message => message.type === 'user').map(message => message.text), ['检查 rollout'])
    const fullParts = fullBuilt.messages.flatMap(message => message.content || [])
    assert.ok(fullParts.some(part => part.type === 'tool' && part.name === 'Bash' && /ls/.test(part.state.input.command)), 'rollout tool call imported')
    assert.ok(fullParts.some(part => part.type === 'tool' && part.name === 'web_search' && part.state.input.query === 'vix options'), 'rollout web search imported')
    assert.ok(fullParts.some(part => part.type === 'text' && part.text === 'rollout 的完整回答'), 'rollout assistant text imported, not partial history')
    const fullPreview = service.preview(fullThread.id)
    assert.equal(fullPreview.ok, true)
    assert.ok(fullPreview.messages.some(message => /rollout 的完整回答/.test(message.text)), 'preview also reads the full rollout')

    const result = await service.importThreads({ ids: [main.id], projectId: 7 })
    assert.equal(result.imported, 1)
    const importCall = calls.find(call => call.method === 'POST' && call.route === '/api/experimental/session/import')
    assert.ok(importCall, 'import endpoint called')
    assert.equal(importCall.body.info.id, codexOpenCodeId(main.id))
    assert.ok(calls.some(call => call.method === 'PATCH' && /\/api\/session\/./.test(call.route)), 'session patched with metadata')
    const linked = chatRows.get(`opencode:${codexOpenCodeId(main.id)}`)
    assert.equal(linked?.projectId, 7, 'imported session linked to the target project')

    // 已导入标记
    service.readImportedMap = () => new Map([[`opencode:${codexOpenCodeId(main.id)}`, 7]])
    service.invalidate()
    const again = service.scan({ force: true })
    const marked = again.threads.find(thread => thread.id === main.id)
    assert.equal(marked.imported, true)
    assert.equal(marked.importedProjectId, 7)
    console.log('codex import check passed')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
