import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { OpenCodeKernelService } = require('../electron/services/opencode-kernel-service.js')
const { HubCapabilitiesService } = require('../electron/services/hub-capabilities-service.js')

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const sourceDir = path.join(repoRoot, 'bundled-plugins', 'office')
const sharedVenv = '/tmp/bp-ai-dev/office-plugins-venv'

async function waitFor(fn, timeout = 30000, interval = 200) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    if (await fn()) return true
    await new Promise(r => setTimeout(r, interval))
  }
  return false
}

function startMockProvider() {
  const payloads = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      let payload = {}
      try { payload = JSON.parse(body) } catch { payload = {} }
      payloads.push(payload)
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      const send = v => res.write(`data: ${JSON.stringify(v)}\n\n`)
      const base = { id: 'cmpl-plugin', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-model' }
      send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'plugin-ok' }, finish_reason: null }] })
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } })
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  return new Promise(resolve => {
    server.payloads = payloads
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

async function main() {
  const llm = await startMockProvider()
  const port = llm.address().port
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-plugin-mount-'))
  const profile = path.join(userData, 'opencode-kernel')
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

  let kernel = null
  try {
    if (fs.existsSync(sharedVenv)) fs.symlinkSync(sharedVenv, path.join(userData, 'office-plugins-venv'))
    kernel = new OpenCodeKernelService({
      profileDir: profile,
      mediaDir: path.join(userData, 'opencode-media'),
      resolveBinary: () => path.join(repoRoot, 'vendor', 'opencode-runtime', 'opencode')
    })
    const st = await kernel.status(true)
    assert.equal(st.connected, true)

    const caps = new HubCapabilitiesService({ userData, kernel, home: os.homedir() })
    kernel.hubPluginPreparer = input => caps.preparePluginForPrompt(input)
    const initRes = caps.ensureBuiltinOfficePlugins({ sourceDir })
    assert.equal(initRes.ok, true)
    await caps.officeEnvPromise
    await caps.refreshPluginsRuntime()

    // 等 hub location 插件加载与 kimi-ppt MCP 可用
    assert.ok(await waitFor(async () => {
      await caps.refreshPluginSkillIds().catch(() => [])
      const ov = await caps.pluginsOverview()
      return ov.plugins.filter(p => p.builtinOffice).every(p => p.ready || p.packageName !== 'kimi-ppt') && ov.plugins.some(p => p.packageName === 'kimi-ppt' && p.runtime)
    }, 30000, 500), 'hub 内置插件运行时已加载')

    const projDir = path.join(userData, 'project-workdir')
    fs.mkdirSync(projDir, { recursive: true })
    const session = await kernel.createSession({
      cwd: projDir,
      title: 'project plugin mount check',
      agentConfig: { model: 'mock/mock-model', permission_mode: 'auto' }
    })
    assert.ok(session?.id)

    const beforePayloads = llm.payloads.length
    await kernel.submitPrompt(session.id, {
      text: '用你手上的 PPT 能力简单说明能做什么',
      promptId: 'msg_proj_plugin_mount_1',
      plugin: { packageName: 'kimi-ppt', label: 'PPT' }
    })
    const gotReq = await waitFor(() => llm.payloads.length > beforePayloads, 45000)
    if (!gotReq) {
      const dbg = await kernel.getSessionSync(session.id).catch(e => ({ err: e.message }))
      console.error('DEBUG no model request:', JSON.stringify(dbg).slice(0, 1500))
      console.error('DEBUG kernel logs tail:', (kernel.logs || '').slice(-1500))
    }
    assert.ok(gotReq, 'mock 收到模型请求')
    let completedSync = null
    assert.ok(await waitFor(async () => {
      const s = await kernel.getSessionSync(session.id)
      if ((s.turns || []).some(t => (t.items || []).some(i => i.type === 'assistant_message' && String(i.text || '').includes('plugin-ok')))) { completedSync = s; return true }
      return false
    }, 30000), '助手回合正常完成')
    const userMsg = (completedSync.messages || []).find(m => m.role === 'user')
    assert.equal(userMsg?.content, '用你手上的 PPT 能力简单说明能做什么', '用户正文不含隐藏插件块')
    assert.equal(userMsg?.metadata?.plugin?.label, 'PPT', 'chat 消息 metadata 携带插件徽标供气泡内联显示')
    assert.equal(userMsg?.metadata?.plugin?.packageName, 'kimi-ppt')

    const reqPayload = llm.payloads[llm.payloads.length - 1]
    const full = JSON.stringify(reqPayload)
    assert.match(full, /bongproject_plugin/)
    assert.match(full, /ppt_create/, '模型请求里带上了插件 MCP 工具 ppt_create（工具声明或目录）')
    assert.match(full, /用你手上的 PPT 能力简单说明能做什么/)

    const mcpAtProj = await kernel.apiData('GET', '/api/mcp', { query: { 'location[directory]': projDir } })
    const pptMcp = (Array.isArray(mcpAtProj) ? mcpAtProj : []).find(r => r.name === 'kimi-ppt')
    assert.equal(pptMcp?.status?.status, 'connected', 'kimi-ppt MCP 在项目会话目录 connected')
    assert.ok(!fs.existsSync(path.join(projDir, 'opencode.json')), '项目目录未被写入 opencode.json 配置文件')

    // 纯技能插件（Excel 无 MCP）在项目会话也能挂载（skillIds 留空防未注册 id 报错，正文通过 skillDocs 内联）
    const excelPrep = await caps.preparePluginForPrompt({ packageName: 'kimi-excel', directory: projDir })
    assert.deepEqual(excelPrep.skillIds, [])
    assert.equal(excelPrep.mcpServers.length, 0)
    assert.ok(excelPrep.skillDocs.length >= 1 && excelPrep.skillDocs[0].content.includes('xlsx_tools.py'), 'Excel 技能正文已就绪可内联')

    // 主页 location 行为保持不变（返回 hub skillIds，不走 runtime PUT 改配置）
    const hubPrep = await caps.preparePluginForPrompt({ packageName: 'kimi-ppt', directory: caps.workspaceDir })
    assert.ok(hubPrep.skillIds.includes('kimi-ppt'), '主页 location 仍返回插件 skillIds 供 body.skills')

    console.log('plugin-mount check passed:', { mcpStatus: pptMcp.status.status, projectFiles: fs.readdirSync(projDir), hasSkillDocs: excelPrep.skillDocs.length })
  } finally {
    try { await kernel?.dispose?.() } catch {}
    llm.close()
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().catch(e => { console.error(e); process.exit(1) })
