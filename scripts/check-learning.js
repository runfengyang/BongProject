const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { OpenCodeKernelService } = require('../electron/services/opencode-kernel-service')
const { LearningService, lintSkillContent, extractSkillNames } = require('../electron/services/learning-service')

const GOOD_SKILL = '---\nname: zh-short-style\ndescription: 用中文短句、先说结论地回答\n---\n\n## 何时使用\n\n- 用户要求中文短句或结论先行时。\n\n## 流程\n\n- 回答保持简洁，先说结论。\n'
const MESSY_SKILL = [
  '---',
  'name: messy-skill',
  'description: 用户问怎么核对表格、用户要求删列、用户追问显著性时分别怎么处理的记录，这条描述故意写得很长用来触发 lint 的长度提示并留出余量',
  '---',
  '',
  '## 用户问怎么核对表格时',
  '',
  '1. 先锁定表号。',
  '',
  '## 用户要求删列时',
  '',
  '2. 删列前保存快照。',
  '',
  '## 追问显著性时',
  '',
  '3. 分开报名义显著性和 Holm 校正。',
  ''
].join('\n')
const CURATED_SKILL = '---\nname: messy-skill\ndescription: 核对表格、删列与报告显著性\n---\n\n## 何时使用\n\n- 核对实证表格、删列或回答显著性追问时。\n\n## 流程\n\n1. 先锁定表号。\n2. 删列前保存快照。\n3. 分开报名义显著性和 Holm 校正。\n'

function startMockProvider() {
  const requests = []
  const state = { repairFixed: false, curatorFixed: false }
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
      const toolCalls = calls => {
        send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: calls.map((call, index) => ({ index, id: `call_learn_${index}_${Math.random().toString(36).slice(2, 8)}`, type: 'function', function: { name: 'write', arguments: JSON.stringify(call) } })) }, finish_reason: null }] })
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      }
      const systemText = messages.filter(message => message.role === 'system').map(message => String(message.content || '')).join('\n')
      if (systemText.includes('You name conversations')) {
        textChunk('学习复盘')
      } else if (userText.includes('SKILL_CURATOR_REVIEW')) {
        if (!state.curatorFixed) {
          state.curatorFixed = true
          toolCalls([{ path: 'skill/messy-skill/SKILL.md', content: CURATED_SKILL }])
        } else {
          textChunk('已整理 messy-skill：按任务类别重新分节并把 description 压到一句话。')
        }
      } else if (userText.includes('LEARNING_REVIEW_LINT_REPAIR')) {
        if (!state.repairFixed) {
          state.repairFixed = true
          toolCalls([{ path: 'skill/zh-short-style/SKILL.md', content: GOOD_SKILL }])
        } else {
          textChunk('已按 lint 补充「何时使用」小节。')
        }
      } else if (userText.includes('LEARNING_REVIEW')) {
        if (!hasToolResult) {
          const calls = [
            { path: 'skill/zh-short-style/SKILL.md', content: '---\nname: zh-short-style\ndescription: 用中文短句回答的风格要求\n---\n\n# 中文短句\n\n- 回答保持简洁，先说结论。\n' },
            { path: 'skill/.learning/USER.md', content: '用户偏好：回答用中文短句，先说结论。\n' },
            { path: 'escape.txt', content: 'must be blocked' },
            { path: '../evil.txt', content: 'must be blocked' }
          ]
          toolCalls(calls)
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

async function checkSkillScopeIsolation() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-learning-scope-'))
  try {
    const projSkillDir = path.join(root, 'profile', 'config', 'opencode', 'skill')
    const hubSkillDir = path.join(root, 'hub-ai', 'learned', 'skill')
    let lastCwd = ''
    const mockKernel = {
      isHubSession: id => id === 'hub-sess',
      skillSources: () => ({ user: projSkillDir }),
      getTurns: async () => ({ turns: [{ ordinal: 1, turn_id: 't1', items: [{ type: 'user_message', text: 'TOPIC_SAMPLE' }] }] }),
      getSession: async () => ({ model: '' }),
      startLearningSession: async ({ directory }) => { lastCwd = directory; return { id: `review-${Math.random().toString(36).slice(2)}` } },
      subscribe: async () => {},
      unsubscribe: () => {},
      deleteSession: async () => {},
      submitPrompt: async (learnId, body) => {
        const text = body.content?.[0]?.text || ''
        const skillName = text.includes('HUB_MARKER') ? 'hub-skill' : 'proj-skill'
        const dir = path.join(lastCwd, 'skill', skillName)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'SKILL.md'), GOOD_SKILL.replace(/zh-short-style/g, skillName))
        const memDir = path.join(lastCwd, 'skill', '.learning')
        fs.mkdirSync(memDir, { recursive: true })
        fs.writeFileSync(path.join(memDir, 'USER.md'), `memory-for-${skillName}\n`)
        setImmediate(() => svc.handleEvent(learnId, { type: 'turn.ended', turn: { turn_id: 'rt', outcome: 'completed' } }))
      }
    }
    const svc = new LearningService({
      kernel: mockKernel,
      hubSkillsDir: hubSkillDir,
      dataDir: path.join(root, 'learning-state'),
      config: { turnsInterval: 1, toolIterInterval: 99, minIntervalMinutes: 0, maxPerDay: 50, consolidate: false }
    })
    mockKernel.getTurns = async id => ({ turns: [{ ordinal: 1, turn_id: 't1', items: [{ type: 'user_message', text: id === 'hub-sess' ? 'HUB_MARKER' : 'PROJ_MARKER' }] }] })

    await svc.runReview('hub-sess')
    assert.ok(fs.existsSync(path.join(hubSkillDir, 'hub-skill', 'SKILL.md')), 'hub review writes into hub learned skill dir')
    assert.ok(!fs.existsSync(path.join(projSkillDir, 'hub-skill')), 'hub review never writes into project learned skill dir')
    assert.ok(fs.existsSync(path.join(hubSkillDir, '.learning', 'USER.md')), 'hub review writes hub memory file')

    await svc.runReview('proj-sess')
    assert.ok(fs.existsSync(path.join(projSkillDir, 'proj-skill', 'SKILL.md')), 'project review writes into project learned skill dir')
    assert.ok(!fs.existsSync(path.join(hubSkillDir, 'proj-skill')), 'project review never writes into hub learned skill dir')

    assert.ok(svc.sessionContext({ hub: true }).includes('memory-for-hub-skill'), 'hub sessionContext returns hub memory only')
    assert.ok(!svc.sessionContext({ hub: true }).includes('memory-for-proj-skill'))
    assert.ok(svc.sessionContext().includes('memory-for-proj-skill'), 'default sessionContext returns project memory only')
    assert.deepEqual(svc.listLearned().map(r => r.dir), ['proj-skill'], 'project listLearned lists only project learned skills')
    assert.deepEqual(svc.listLearned(hubSkillDir).map(r => r.dir), ['hub-skill'], 'hub listLearned(root) lists only hub learned skills')
    const hubInfo = svc.info({ hub: true })
    assert.equal(hubInfo.skillsDir, hubSkillDir, 'info({ hub: true }) points at hub skillsDir')
    assert.deepEqual(hubInfo.learned.map(r => r.dir), ['hub-skill'], 'info({ hub: true }) lists hub learned skills')
    assert.ok(hubInfo.memory.user.includes('memory-for-hub-skill'), 'info({ hub: true }) returns hub memory')
    const projInfo = svc.info()
    assert.equal(projInfo.skillsDir, projSkillDir)
    assert.deepEqual(projInfo.learned.map(r => r.dir), ['proj-skill'], 'default info() stays project-scoped')
    assert.equal(svc.setEnabled(true, { hub: true }).skillsDir, hubSkillDir, 'setEnabled with hub option returns hub info')
    svc.clearMemory('user', { hub: true })
    assert.equal(svc.readMemory(hubSkillDir).user, '', 'clearMemory hub clears hub memory only')
    assert.ok(svc.readMemory(projSkillDir).user.includes('memory-for-proj-skill'), 'clearMemory hub leaves project memory intact')
    svc.deleteSkill('hub-skill', { hub: true })
    assert.ok(!fs.existsSync(path.join(hubSkillDir, 'hub-skill')))
    assert.ok(fs.existsSync(path.join(projSkillDir, 'proj-skill', 'SKILL.md')), 'deleting hub learned skill leaves project learned skills untouched')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

async function main() {
  await checkSkillScopeIsolation()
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
      config: { turnsInterval: 1, toolIterInterval: 99, minIntervalMinutes: 0, maxPerDay: 50, consolidate: false }
    })
    const skillsDir = path.join(profile, 'config', 'opencode', 'skill')
    assert.equal(learning.skillsDir, skillsDir)
    assert.equal(learning.reviewCwd, path.join(profile, 'config', 'opencode'))
    assert.equal(learning.info().enabled, true)

    await service.submitPrompt(session.id, { content: [{ type: 'text', text: 'NORMAL_PROMPT 请以后回答都用中文短句。' }], promptId: 'msg_main_1' })
    assert.ok(await waitFor(() => !learning.reviewing && learning.state.reviews.length >= 1, 40000, 150), 'learning review should finish')

    const review = learning.state.reviews[0]
    assert.equal(review.ok, true, 'review turn should complete')
    assert.equal(review.toolCalls, 5, 'review should run 4 write calls plus 1 lint-repair write')
    assert.equal(review.toolFailures, 2, 'out-of-sandbox writes should be denied')
    assert.equal(review.lint.repaired, true, 'missing 何时使用 should be repaired in a follow-up turn')
    assert.equal(review.lint.findings.length, 0, 'lint should be clean after repair')
    assert.equal(learning.todayCount(), 1)

    const skillFile = path.join(skillsDir, 'zh-short-style', 'SKILL.md')
    assert.ok(fs.existsSync(skillFile), 'learned SKILL.md should be written into the user skill dir')
    const skillRaw = fs.readFileSync(skillFile, 'utf8')
    assert.ok(skillRaw.includes('name: zh-short-style'))
    assert.ok(skillRaw.includes('## 何时使用'), 'lint repair should add the 何时使用 section')
    assert.equal(lintSkillContent(skillRaw, { dir: 'zh-short-style', skillDir: path.join(skillsDir, 'zh-short-style') }).length, 0)
    const reviewRequest = server.requests.find(request => String(request.body || '').includes('LEARNING_REVIEW') && !String(request.body || '').includes('LEARNING_REVIEW_LINT_REPAIR'))
    const reviewText = JSON.stringify(reviewRequest?.payload?.messages || '')
    assert.ok(reviewText.includes('现有用户技能'), 'review prompt should carry the skill library index')
    assert.ok(reviewText.includes('本次会话加载过的技能'), 'review prompt should list skills loaded in the session')
    assert.ok(reviewText.includes('用户问…时'), 'review prompt should forbid trigger-phrase section headings')
    assert.ok(server.requests.some(request => String(request.body || '').includes('LEARNING_REVIEW_LINT_REPAIR')), 'lint findings should trigger a repair turn')
    assert.ok(fs.existsSync(path.join(skillsDir, '.learning', 'USER.md')), 'memory file should be written')
    assert.ok(!fs.existsSync(path.join(learning.reviewCwd, 'escape.txt')), 'write outside skill/ should be blocked')
    assert.ok(!fs.existsSync(path.join(profile, 'config', 'evil.txt')), 'parent escape should be blocked')

    const learned = learning.listLearned()
    assert.equal(learned.length, 1)
    assert.equal(learned[0].dir, 'zh-short-style')
    assert.equal(learned[0].name, 'zh-short-style')
    assert.ok(learned[0].description.includes('中文短句'))
    assert.equal(learned[0].findings.length, 0)
    assert.equal(learning.info().lintTotal, 0)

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

    // lint 规则本身
    assert.ok(lintSkillContent('# no frontmatter').some(finding => finding.rule === 'frontmatter-missing' && finding.severity === 'error'))
    assert.ok(lintSkillContent('---\nname: Other\ndescription: 短\n---\n', { dir: 'big' }).some(finding => finding.rule === 'name-dir-mismatch'))
    assert.ok(lintSkillContent('---\nname: big\ndescription: 短\n---\n## 何时使用\n', { dir: 'big', bodySoftBudget: 5 }).some(finding => finding.rule === 'oversized-body'))
    assert.deepEqual(
      extractSkillNames([{ ordinal: 2, items: [{ type: 'tool_call', name: 'Skill', input: JSON.stringify({ name: 'alpha' }) }, { type: 'tool_call', name: 'Skill', input: JSON.stringify({ name: 'alpha' }) }, { type: 'tool_call', name: 'Skill', input: JSON.stringify({ name: 'beta' }) }] }]),
      ['alpha', 'beta']
    )

    // 技能库整理（curator）：备份 → 重写结构有问题的技能 → lint 清零
    const messyDir = path.join(skillsDir, 'messy-skill')
    fs.mkdirSync(messyDir, { recursive: true })
    fs.writeFileSync(path.join(messyDir, 'SKILL.md'), MESSY_SKILL)
    const messyRules = lintSkillContent(MESSY_SKILL, { dir: 'messy-skill', skillDir: messyDir }).map(finding => finding.rule)
    assert.ok(messyRules.includes('incident-headings'), 'incident-style headings should be flagged')
    assert.ok(messyRules.includes('description-length'), 'long description should be flagged')
    assert.ok(learning.info().lintTotal >= 2)

    const consolidated = await learning.consolidate()
    assert.equal(consolidated.ok, true, consolidated.error)
    assert.equal(consolidated.remaining, 0, JSON.stringify(learning.consolidationTargets(false)))
    assert.ok(consolidated.backup && fs.existsSync(path.join(consolidated.backup, 'skill', 'messy-skill', 'SKILL.md')), 'consolidate should back up the skill dir first')
    assert.equal(fs.readFileSync(path.join(consolidated.backup, 'skill', 'messy-skill', 'SKILL.md'), 'utf8'), MESSY_SKILL)
    const curatedRaw = fs.readFileSync(path.join(messyDir, 'SKILL.md'), 'utf8')
    assert.equal(curatedRaw, CURATED_SKILL)
    assert.equal(lintSkillContent(curatedRaw, { dir: 'messy-skill', skillDir: messyDir }).length, 0)
    assert.equal(learning.listLearned().find(row => row.dir === 'messy-skill').findings.length, 0)
    assert.equal(learning.state.consolidations.length, 1)
    assert.ok(server.requests.some(request => String(request.body || '').includes('SKILL_CURATOR_REVIEW')), 'curator prompt should reach the model')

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
