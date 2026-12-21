const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { OpenCodeKernelService } = require('../electron/services/opencode-kernel-service')
const { LearningService } = require('../electron/services/learning-service')

function startMockProvider() {
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      let payload = {}
      try { payload = JSON.parse(body) } catch { payload = {} }
      requests.push({ url: req.url, body, payload })
      const messages = Array.isArray(payload.messages) ? payload.messages : []
      const lastUser = [...messages].reverse().find(message => message.role === 'user')
      const userText = JSON.stringify(lastUser?.content || '')
      const hasToolResult = messages.some(message => message.role === 'tool')
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      const send = value => res.write(`data: ${JSON.stringify(value)}\n\n`)
      const base = { id: 'chatcmpl-learn', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-model' }
      const textChunk = text => {
        send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] })
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })
      }
      if (userText.includes('LEARNING_REVIEW')) {
        if (!hasToolResult) {
          const calls = [
            { path: 'skill/zh-short-style/SKILL.md', content: '---\nname: zh-short-style\ndescription: 用中文短句回答的风格要求\n---\n\n# 中文短句\n\n- 回答保持简洁，先说结论。\n' },
            { path: 'skill/.learning/USER.md', content: '用户偏好：回答用中文短句，先说结论。\n' },
            { path: 'escape.txt', content: 'must be blocked' },
            { path: '../evil.txt', content: 'must be blocked' }
          ]
          send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: calls.map((call, index) => ({ index, id: `call_learn_${index}`, type: 'function', function: { name: 'write', arguments: JSON.stringify(call) } })) }, finish_reason: null }] })
          send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
        } else {
          textChunk('已更新技能 zh-short-style 与用户偏好。')
        }
      } else {
        textChunk('好的，收到。')
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  return new Promise(resolve => {
    server.requests = requests
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

async function waitFor(fn, timeout = 10000, interval = 100) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    if (await fn()) return true
    await new Promise(resolve => setTimeout(resolve, interval))
  }
  return false
}

async function main() {
  const server = await startMockProvider()
  const port = server.address().port
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-learning-check-'))
  const profile = path.join(tmp, 'profile')
  fs.mkdirSync(path.join(profile, 'config', 'opencode'), { recursive: true })
  fs.writeFileSync(path.join(profile, 'config', 'opencode', 'opencode.json'), JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    model: 'mock/mock-model',
    providers: {
      mock: {
        name: 'Mock',
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'test' },
        models: { 'mock-model': { name: 'Mock Model', capabilities: { tools: true, input: ['text'], output: ['text'] }, limit: { context: 128000, output: 8000 } } }
      }
    }
  }, null, 2))
  const events = []
  let learning = null
  const service = new OpenCodeKernelService({
    profileDir: profile,
    resolveBinary: () => path.resolve(__dirname, '..', 'vendor', 'opencode-runtime', 'opencode'),
    onEvent: (sessionId, frame) => {
      events.push({ sessionId, frame })
      learning?.handleEvent(sessionId, frame)
    }
  })
  try {
    const status = await service.status(true)
    assert.equal(status.connected, true, status.error)

    const workdir = path.join(tmp, 'project')
    fs.mkdirSync(workdir, { recursive: true })
    const session = await service.createSession({ cwd: workdir, title: 'learning check', agentConfig: { model: 'mock/mock-model' } })
    assert.ok(session.id)
    await service.subscribe(session.id, ['main'])

    const dataDir = path.join(tmp, 'learning')
    learning = new LearningService({
      kernel: service,
      dataDir,
      config: { turnsInterval: 1, toolIterInterval: 99, minIntervalMinutes: 0, maxPerDay: 50 }
    })
    const skillsDir = path.join(profile, 'config', 'opencode', 'skill')
    assert.equal(learning.skillsDir, skillsDir)
    assert.equal(learning.reviewCwd, path.join(profile, 'config', 'opencode'))
    assert.equal(learning.info().enabled, true)

    await service.submitPrompt(session.id, { content: [{ type: 'text', text: 'NORMAL_PROMPT 请以后回答都用中文短句。' }], promptId: 'msg_main_1' })
    assert.ok(await waitFor(() => !learning.reviewing && learning.state.reviews.length >= 1, 40000, 150), 'learning review should finish')

    const review = learning.state.reviews[0]
    assert.equal(review.ok, true, 'review turn should complete')
    assert.equal(review.toolCalls, 4, 'review should run 4 write tool calls')
    assert.equal(review.toolFailures, 2, 'out-of-sandbox writes should be denied')
    assert.equal(learning.todayCount(), 1)

    const skillFile = path.join(skillsDir, 'zh-short-style', 'SKILL.md')
    assert.ok(fs.existsSync(skillFile), 'learned SKILL.md should be written into the user skill dir')
    assert.ok(fs.readFileSync(skillFile, 'utf8').includes('name: zh-short-style'))
    assert.ok(fs.existsSync(path.join(skillsDir, '.learning', 'USER.md')), 'memory file should be written')
    assert.ok(!fs.existsSync(path.join(learning.reviewCwd, 'escape.txt')), 'write outside skill/ should be blocked')
    assert.ok(!fs.existsSync(path.join(profile, 'config', 'evil.txt')), 'parent escape should be blocked')

    const learned = learning.listLearned()
    assert.equal(learned.length, 1)
    assert.equal(learned[0].dir, 'zh-short-style')
    assert.equal(learned[0].name, 'zh-short-style')
    assert.ok(learned[0].description.includes('中文短句'))

    const context = learning.sessionContext()
    assert.ok(context.includes('回答用中文短句'))
    assert.equal(learning.info().todayCount, 1)
    assert.ok(learning.info().recent.length === 1)

    const reviewSessionId = events.map(event => event.sessionId).find(id => id && id !== session.id)
    assert.ok(reviewSessionId, 'a hidden learning session should have been created')
    const listed = await service.listSessions()
    assert.ok(!listed.some(item => item.id === reviewSessionId), 'learning session must stay hidden from session list')
    await waitFor(async () => !(await service.listSessions()).some(item => item.id === reviewSessionId), 4000, 100)

    assert.equal(learning.setEnabled(false).enabled, false)
    const beforeDisabled = learning.state.reviews.length
    await service.submitPrompt(session.id, { content: [{ type: 'text', text: 'NORMAL_PROMPT 第二轮' }], promptId: 'msg_main_2' })
    assert.ok(await waitFor(() => events.some(event => event.frame.type === 'turn.ended' && event.sessionId === session.id && event.frame.turn?.turn_id === 'msg_main_2'), 12000), 'second turn should end')
    await new Promise(resolve => setTimeout(resolve, 800))
    assert.equal(learning.state.reviews.length, beforeDisabled, 'disabled learning should not review')

    assert.equal(learning.setEnabled(true).enabled, true)
    await service.submitPrompt(session.id, { content: [{ type: 'text', text: 'NORMAL_PROMPT 第三轮' }], promptId: 'msg_main_3' })
    assert.ok(await waitFor(() => !learning.reviewing && learning.state.reviews.length > beforeDisabled, 40000, 150), 're-enabled learning should review again')

    const deleted = learning.deleteSkill('zh-short-style')
    assert.equal(deleted.ok, true)
    assert.ok(!fs.existsSync(path.join(skillsDir, 'zh-short-style')))
    assert.throws(() => learning.deleteSkill('../outside'), /无效/)

    learning.clearMemory('all')
    assert.equal(learning.sessionContext(), '')

    const expectedRequests = server.requests.filter(request => String(request.body || '').includes('LEARNING_REVIEW'))
    assert.ok(expectedRequests.length >= 2, 'review prompts should reach the model')
    assert.ok(String(expectedRequests[0].payload.messages?.[0]?.content || expectedRequests[0].body).length > 0)

    console.log('learning check passed')
  } finally {
    learning?.dispose()
    service.dispose()
    server.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
