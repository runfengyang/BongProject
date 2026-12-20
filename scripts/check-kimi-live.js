const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { KimiLiveService } = require('../electron/services/kimi-live-service')

const TOKEN = 'check-token'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-kimi-live-'))
const home = path.join(tmp, 'home')
const instanceDir = path.join(home, '.kimi-code', 'server', 'instances')
fs.mkdirSync(instanceDir, { recursive: true })
fs.writeFileSync(path.join(home, '.kimi-code', 'server.token'), TOKEN)

const seen = { multipart: false, bodies: [] }

function envelope(data, code = 0, msg = 'success') {
  return { code, msg, data, request_id: 'check' }
}

function json(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
  response.end(body)
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  const route = url.pathname
  if (route === '/api/v1/healthz') return json(response, 200, envelope({ ok: true }))
  if (!String(request.headers.authorization || '').startsWith(`Bearer ${TOKEN}`)) {
    return json(response, 401, envelope(null, 40101, 'Unauthorized'))
  }
  let body = ''
  for await (const chunk of request) body += chunk
  let parsed = null
  try { parsed = body ? JSON.parse(body) : null } catch { parsed = null }
  if (route === '/api/v1/meta') {
    return json(response, 200, envelope({ server_version: '9.9.9', product: 'check', capabilities: { websocket: true }, experimental_flags: {} }))
  }
  if (route === '/api/v1/models') {
    return json(response, 200, envelope({ items: [{ provider: 'check', model: 'check-model', max_context_size: 100000 }] }))
  }
  if (route === '/api/v1/sessions' && request.method === 'GET') {
    return json(response, 200, envelope({ items: [{ id: 'session_test', title: 'Check', activity: 'idle', pending_interaction: 'none', last_turn_outcome: 'completed', archived: false }] }))
  }
  if (route === '/api/v1/sessions' && request.method === 'POST') {
    seen.bodies.push(parsed)
    return json(response, 200, envelope({ id: 'session_test', title: parsed?.title || '', workspace_root: parsed?.workspace_root || '' }))
  }
  if (route === '/api/v1/sessions/session_test/profile' && request.method === 'POST') {
    seen.bodies.push(parsed)
    return json(response, 200, envelope({ agent: { model: parsed?.agent_config?.model || 'check-model' } }))
  }
  if (route === '/api/v1/sessions/session_test/prompts' && request.method === 'POST') {
    seen.bodies.push(parsed)
    return json(response, 200, envelope({ prompt_id: 'msg_test', user_message_id: 'msg_user', status: 'queued' }))
  }
  if (route === '/api/v1/sessions/session_test/steer' && request.method === 'POST') {
    seen.bodies.push(parsed)
    return json(response, 200, envelope({ prompt_id: 'msg_steer', user_message_id: 'msg_user', status: 'running' }))
  }
  if (route === '/api/v1/sessions/busy/prompts' && request.method === 'POST') {
    return json(response, 200, envelope(null, 40901, 'session busy'))
  }
  if (route === '/api/v1/sessions/session_test:fork') {
    return json(response, 200, envelope({ id: 'session_fork', title: 'Fork' }))
  }
  if (route === '/api/v1/sessions/session_test:archive' || route === '/api/v1/sessions/session_test:restore') {
    return json(response, 200, envelope({}))
  }
  if (route === '/api/v1/sessions/session_test:delete') {
    return json(response, 200, envelope({ deleted: true }))
  }
  if (route === '/api/v1/sessions/session_test:btw') {
    return json(response, 200, envelope({ agent_id: 'agent_side' }))
  }
  if (route === '/api/v1/sessions/session_test/agents/agent_side:close') {
    return json(response, 200, envelope({}))
  }
  if (route === '/api/v1/sessions/session_test:cancel') {
    seen.bodies.push(parsed)
    return json(response, 200, envelope({ cancelled: true }))
  }
  if (route === '/api/v1/sessions/session_test/agents/main/turns' || route === '/api/v1/sessions/session_test/agents/agent_side/turns') {
    return json(response, 200, envelope({ turns: [{ turn_id: 't1', status: 'ended', items: [] }], has_more: false }))
  }
  if (route === '/api/v1/sessions/session_test/interactions') {
    return json(response, 200, envelope({ items: [{ kind: 'approval', interaction_id: 'i1', agent_id: 'main', request: { tool_name: 'Bash' } }] }))
  }
  if (route === '/api/v1/files' && request.method === 'POST') {
    seen.multipart = String(request.headers['content-type'] || '').startsWith('multipart/form-data')
    return json(response, 200, envelope({ id: 'file_check', name: 'check.txt', media_type: 'text/plain', size: 5 }))
  }
  return json(response, 404, envelope(null, 40401, 'Not found'))
})

function listen() {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

async function main() {
  const { collectUserMessageKeys, findDeliveredPrompt, applyKimiFrame } = await import('../src/utils/kimi-live-transcript.mjs')
  const revisioned = {}
  applyKimiFrame(revisioned, { type: 'agent', status: 'idle', model: 'm1', permission_mode: 'manual', profile_revision: 10 })
  applyKimiFrame(revisioned, { type: 'agent', status: 'running', model: 'm2', permission_mode: 'auto', profile_revision: 11 })
  applyKimiFrame(revisioned, { type: 'agent', status: 'idle', model: 'm1', permission_mode: 'manual', profile_revision: 10 })
  assert.equal(revisioned.agent.permission_mode, 'auto', 'stale profile revision must not overwrite newer permission mode')
  assert.equal(revisioned.agent.model, 'm2', 'stale profile revision must not overwrite newer model')
  assert.equal(revisioned.agent.status, 'idle', 'latest status should still be applied')
  applyKimiFrame(revisioned, { type: 'agent', status: 'running', permission_mode: 'yolo', profile_revision: 12 })
  assert.equal(revisioned.agent.permission_mode, 'yolo')
  const before = collectUserMessageKeys([{ turn_id: 't1', items: [{ type: 'user_message', item_id: 'u1', text: '旧消息' }] }])
  const delivered = [{ turn_id: 't1', items: [{ type: 'user_message', item_id: 'u1', text: '旧消息' }] }, { turn_id: 't2', items: [{ type: 'user_message', item_id: 'u2', text: '新  消息', prompt_ids: ['msg_1'] }] }]
  assert.equal(findDeliveredPrompt([{ turn_id: 't1', items: delivered[0].items }], before, { text: '新 消息', promptId: 'msg_1' }), false)
  assert.equal(findDeliveredPrompt(delivered, before, { text: '新 消息', promptId: 'msg_x' }), true)
  assert.equal(findDeliveredPrompt(delivered, before, { text: '不同内容', promptId: 'msg_1' }), true, 'prompt_id 匹配时应视为已送达')
  assert.equal(findDeliveredPrompt(delivered, before, { text: '', promptId: '', allowAny: false }), false)
  assert.equal(findDeliveredPrompt(delivered, before, { text: '', promptId: '', allowAny: true }), true)
  const port = await listen()
  fs.writeFileSync(path.join(instanceDir, 'check.json'), JSON.stringify({
    server_id: 'check-server',
    pid: process.pid,
    host: '127.0.0.1',
    port,
    started_at: Date.now(),
    heartbeat_at: Date.now(),
    host_version: '9.9.9',
    product: 'kimi-code-cli'
  }))

  const service = new KimiLiveService({ home, mediaDir: path.join(tmp, 'media'), spawnServer: false })
  try {
    const status = await service.status()
    assert.equal(status.connected, true)
    assert.equal(status.authenticated, true)
    assert.equal(status.version, '9.9.9')
    assert.equal((await service.listModels())[0].model, 'check-model')
    assert.equal((await service.listSessions())[0].id, 'session_test')

    const created = await service.createSession({ cwd: '/tmp/check', title: 'Check', agentConfig: { model: 'check-model', permission_mode: 'manual' } })
    assert.equal(created.id, 'session_test')
    assert.equal(seen.bodies[0].workspace_root, '/tmp/check')
    assert.equal(seen.bodies[0].agent_config.permission_mode, 'manual')

    await service.updateSession('session_test', { agentConfig: { model: 'check-model', thinking: '' } })
    assert.equal(seen.bodies.at(-1).agent_config.model, 'check-model')
    assert.equal(Object.hasOwn(seen.bodies.at(-1).agent_config, 'thinking'), false, 'empty thinking must not be sent to Kimi profile API')

    const prompt = await service.submitPrompt('session_test', { content: [{ type: 'text', text: 'hi' }] })
    assert.equal(prompt.prompt_id, 'msg_test')
    assert.equal(seen.bodies.at(-1).content[0].text, 'hi')

    await service.submitPrompt('session_test', { content: [{ type: 'text', text: 'override' }], model: 'main-model', thinking: 'high' })
    assert.equal(seen.bodies.at(-1).model, 'main-model')
    assert.equal(seen.bodies.at(-1).thinking, 'high')
    await service.steerPrompt('session_test', { content: [{ type: 'text', text: 'steer' }], model: 'main-model', thinking: 'high' })
    assert.equal(seen.bodies.at(-1).model, 'main-model')
    assert.equal(seen.bodies.at(-1).thinking, 'high')

    await assert.rejects(
      () => service.submitPrompt('busy', { content: [{ type: 'text', text: 'hi' }] }),
      error => error.code === 40901 && /正在运行/.test(error.message)
    )

    assert.equal((await service.forkSession('session_test', { title: 'Fork' })).id, 'session_fork')
    await service.archiveSession('session_test')
    await service.restoreSession('session_test')
    assert.equal((await service.getTurns('session_test', { pageSize: 1 })).turns.length, 1)
    assert.equal((await service.listInteractions('session_test'))[0].kind, 'approval')
    assert.equal((await service.startSideChat('session_test')).agent_id, 'agent_side')
    await service.closeAgent('session_test', 'agent_side')
    await service.cancelSession('session_test', 'agent_side')
    assert.equal(seen.bodies.at(-1).agent_id, 'agent_side')
    assert.equal((await service.deleteSession('session_test')).deleted, true)

    const upload = await service.uploadFile({ name: 'check.txt', buffer: Buffer.from('hello'), mediaType: 'text/plain' })
    assert.equal(upload.id, 'file_check')
    assert.equal(seen.multipart, true)

    fs.writeFileSync(path.join(home, '.kimi-code', 'server.token'), 'wrong-token')
    service.statusCache = null
    const bad = await service.status()
    assert.equal(bad.connected, true)
    assert.equal(bad.authenticated, false)
    assert.match(bad.error, /token/)
    console.log('kimi live check passed')
  } finally {
    service.dispose()
    server.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  try { server.close() } catch { /* ignore */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
  process.exitCode = 1
})
