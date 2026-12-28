const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { LocalTaskService } = require('../electron/services/local-task-service')
const { PlannerHubService } = require('../electron/services/planner-hub-service')
const { LearningService } = require('../electron/services/learning-service')
const { HubCapabilitiesService } = require('../electron/services/hub-capabilities-service')
const { listenForHubBridge } = require('../electron/services/hub-bridge-service')
const { createHubBridgeHandler } = require('../electron/services/hub-mcp-actions')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-hub-mcp-check-'))
  let database
  let bridge
  let client
  try {
    database = new DatabaseService(path.join(tmp, 'database.db'))
    const localTasks = new LocalTaskService(database.db, tmp)
    const learningService = new LearningService({ kernel: null, skillsDir: path.join(tmp, 'proj-skill'), hubSkillsDir: path.join(tmp, 'hub-ai', 'learned', 'skill'), dataDir: path.join(tmp, 'learning') })
    let globalCfg = { $schema: 'https://opencode.ai/config.json', mcp: { bongproject: { type: 'local', command: ['x'] } } }
    const fakeKernel = {
      profileDir: path.join(tmp, 'oc-profile'),
      readConfigFile: () => globalCfg,
      request: async () => ({}),
      apiData: async (method, route) => {
        if (route === '/api/plugin' || route === '/api/mcp' || route === '/api/skill') return []
        return []
      }
    }
    const hubCapabilities = new HubCapabilitiesService({ kernel: fakeKernel, learningService, userData: tmp, home: tmp, tokenUsage: () => ({ total: 12345, today: 100, activeDays: 3, peak: 5000, models: [{ model: 'm', tokens: 12345, share: 1 }], days: [{ day: '2026-12-28', tokens: 12345 }] }) })
    new PlannerHubService(database, { bongmaster: null, localTasks, userData: tmp })

    // Workspace root sample file -> 资料库产物
    fs.writeFileSync(path.join(hubCapabilities.workspaceDir, 'deck-output.pptx'), 'fake-pptx-content-for-library-check')

    let changedEvents = 0
    bridge = await listenForHubBridge(tmp, createHubBridgeHandler({
      getHubCapabilities: () => hubCapabilities,
      getLearning: () => learningService,
      emitChange: () => { changedEvents += 1 }
    }))
    assert.ok(bridge.available && fs.existsSync(bridge.path), 'hub bridge socket listening')

    const hubMcpPath = path.resolve(__dirname, '../mcp/hub-server.js')
    client = new Client({ name: 'check-hub-mcp', version: '0.0.1' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [hubMcpPath],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', BONGPROJECT_USER_DATA: tmp },
      stderr: 'pipe'
    })
    await client.connect(transport)
    const textOf = r => (r.content || []).find(c => c.type === 'text')?.text || ''
    const call = async (name, args = {}) => {
      const r = await client.callTool({ name, arguments: args })
      const text = textOf(r)
      if (r.isError) throw new Error(`${name} failed: ${text}`)
      try { return JSON.parse(text) } catch { return text }
    }

    const listed = await client.listTools()
    const names = new Set(listed.tools.map(t => t.name))
    for (const expected of ['hub_overview', 'hub_plugin_install', 'hub_plugin_repair', 'hub_plugin_set_icon', 'hub_skill_edit', 'hub_connector_save', 'hub_toolset_set_permission', 'hub_library_list', 'hub_library_set_hidden', 'hub_ai_profile', 'hub_memory_update']) {
      assert.ok(names.has(expected), `MCP server exposes ${expected}`)
    }

    const beforeWrites = changedEvents
    const overview = await call('hub_overview')
    assert.ok(Array.isArray(overview.plugins) && Array.isArray(overview.toolsets) && overview.libraryCounts, 'hub_overview returns structured sections')
    assert.equal(overview.tokenUsage, undefined) // overview embeds stats summary
    assert.equal(changedEvents, beforeWrites, 'read-only tools do not fire write change notifications')

    // Connector CRUD through MCP -> bridge -> hub workspace opencode.json (never global)
    await call('hub_connector_save', { name: 'demo-remote', type: 'remote', url: 'https://example.com/mcp', enabled: true })
    const cfgText = fs.readFileSync(path.join(hubCapabilities.workspaceDir, 'opencode.json'), 'utf8')
    assert.ok(cfgText.includes('demo-remote'), 'connector persisted to hub workspace config')
    assert.ok(!JSON.stringify(globalCfg).includes('demo-remote'), 'connector never written to global config')
    assert.ok(changedEvents > beforeWrites, 'write action emits hub change notification')
    let cl = await call('hub_connector_list')
    assert.ok(cl.servers.some(s => s.name === 'demo-remote'))
    await call('hub_connector_set_enabled', { name: 'demo-remote', enabled: false })
    await call('hub_connector_remove', { name: 'demo-remote' })

    // Toolset permission only hub-scoped
    await call('hub_toolset_set_permission', { id: 'shell', effect: 'ask' })
    const ts = await call('hub_toolset_list')
    assert.equal(ts.groups.find(g => g.id === 'shell').effect, 'ask')
    assert.ok(!globalCfg.permissions, 'toolset permission never writes global permissions')

    // Memory & learned-skill scope isolation via MCP
    await call('hub_memory_update', { target: 'user', mode: 'set', content: '喜欢简洁回复' })
    assert.ok(learningService.sessionContext({ hub: true }).includes('喜欢简洁回复'), 'hub memory contains new content')
    assert.ok(!learningService.sessionContext().includes('喜欢简洁回复'), 'project memory NOT polluted by hub memory edit')

    // Skill edit in learning dir
    const lRoot = hubCapabilities.hubLearningDir()
    fs.mkdirSync(path.join(lRoot, 'my-learned'), { recursive: true })
    fs.writeFileSync(path.join(lRoot, 'my-learned', 'SKILL.md'), '---\nname: my-learned\ndescription: old\n---\n\n# Old\n')
    await call('hub_skill_edit', { id: 'my-learned', kind: 'learning', description: '新描述' })
    assert.ok(fs.readFileSync(path.join(lRoot, 'my-learned', 'SKILL.md'), 'utf8').includes('新描述'))
    await assert.rejects(call('hub_skill_edit', { id: '../../outside', kind: 'learning', description: 'x' }), '路径穿越被拒绝')
    assert.ok(changedEvents > beforeWrites + 3)

    // Library list & hide via MCP
    const lib = await call('hub_library_list', { kind: 'artifact' })
    assert.ok(lib.items.some(i => i.name === 'deck-output.pptx'), '资料库列出工作目录产物文件')
    const item = lib.items.find(i => i.name === 'deck-output.pptx')
    await call('hub_library_set_hidden', { paths: [item.path], hidden: true })
    const libAfter = await call('hub_library_list', { kind: 'artifact' })
    assert.ok(!libAfter.items.some(i => i.name === 'deck-output.pptx'), '资料库隐藏生效')
    assert.ok(fs.existsSync(item.path), 'hub_library_set_hidden 默认不删磁盘文件')

    // Plugin icon customization via MCP (emoji / local image / preset / reset, persisted & survives service reload)
    {
      const iconDir = path.join(tmp, 'icon-fixture')
      fs.mkdirSync(iconDir, { recursive: true })
      fs.writeFileSync(path.join(iconDir, 'package.json'), JSON.stringify({ name: 'icon-fixture', displayName: '图标夹具', version: '1.0.0' }))
      fs.writeFileSync(path.join(iconDir, 'index.mjs'), 'export default { id: "icon-fixture", async setup() {} }\n')
      hubCapabilities.writeHubConfig({ ...hubCapabilities.readHubConfig(), plugins: [iconDir] })

      const rEmoji = await call('hub_plugin_set_icon', { packageName: 'icon-fixture', icon: '🚀' })
      assert.ok(rEmoji.ok && rEmoji.icon === '🚀', 'emoji icon set via MCP')
      let listed = await call('hub_plugin_list')
      assert.equal(listed.plugins.find(p => p.packageName === 'icon-fixture')?.icon, '🚀', 'hub_plugin_list returns custom icon')
      assert.equal(JSON.parse(fs.readFileSync(hubCapabilities.statePath, 'utf8')).pluginIcons['icon-fixture'], '🚀', 'icon persisted in skills-state.json')

      const pngPath = path.join(tmp, 'custom-icon.png')
      const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
      fs.writeFileSync(pngPath, pngBytes)
      const rImg = await call('hub_plugin_set_icon', { packageName: '图标夹具', icon: pngPath })
      assert.ok(rImg.ok && rImg.icon.startsWith('data:image/png;base64,'), 'local image file converted to data URL')
      const freshSvc = new HubCapabilitiesService({ kernel: fakeKernel, learningService, userData: tmp, home: tmp })
      assert.ok(String(freshSvc.state.pluginIcons['icon-fixture'] || '').startsWith('data:image/png;base64,'), 'custom icon survives service reload')
      assert.equal(freshSvc.pluginsOverview && (await freshSvc.pluginsOverview()).plugins.find(p => p.packageName === 'icon-fixture')?.icon, rImg.icon)

      const rPreset = await call('hub_plugin_set_icon', { packageName: 'icon-fixture', icon: 'ppt' })
      assert.equal(rPreset.icon, 'ppt', 'preset glyph key accepted')
      const rReset = await call('hub_plugin_set_icon', { packageName: 'icon-fixture', icon: '' })
      assert.equal(rReset.icon, '', 'empty icon restores default')
      await assert.rejects(call('hub_plugin_set_icon', { packageName: 'icon-fixture', icon: path.join(tmp, 'missing-icon.png') }), 'missing image path rejected')
      await assert.rejects(call('hub_plugin_set_icon', { packageName: 'no-such-plugin-xyz', icon: '🚀' }), 'unknown plugin rejected')

      const { pluginEntryFromText, stripAttachmentContext } = require('../electron/services/opencode-kernel-service')
      const blockText = `<bongproject_plugin>\n${JSON.stringify({ packageName: 'icon-fixture', label: '图标夹具', icon: '🚀' })}\n</bongproject_plugin>`
      assert.deepEqual(pluginEntryFromText(blockText), { packageName: 'icon-fixture', label: '图标夹具', icon: '🚀' }, 'pluginEntryFromText carries icon for message bubble')
      assert.equal(stripAttachmentContext(`你好\n${blockText}`), '你好', 'plugin block still stripped from visible text')
    }

    // aiProfile tokenUsage injected
    const prof = await call('hub_ai_profile')
    assert.ok(prof.tokenUsage && prof.tokenUsage.total === 12345, 'aiProfile 返回 hub tokenUsage')
    assert.ok(prof.heatmaps.length > 350 && Array.isArray(prof.timeline), 'aiProfile 返回热力图与成长时间线')

    // hub-tools MCP config only in hub workspace and preserves disabled flag
    const entry = { command: ['/usr/bin/true'], environment: { BONGPROJECT_USER_DATA: tmp, ELECTRON_RUN_AS_NODE: '1' } }
    hubCapabilities.ensureHubToolsMcpConfig(entry)
    const wsCfg = JSON.parse(fs.readFileSync(path.join(hubCapabilities.workspaceDir, 'opencode.json'), 'utf8'))
    assert.ok(wsCfg.mcp?.servers?.['hub-tools'], 'hub-tools MCP written into workspace mcp.servers')
    assert.ok(!JSON.stringify(globalCfg.mcp.servers || {}).includes('hub-tools'), 'hub-tools never written to global mcp')
    wsCfg.mcp.servers['hub-tools'].disabled = true
    fs.writeFileSync(path.join(hubCapabilities.workspaceDir, 'opencode.json'), JSON.stringify(wsCfg, null, 2))
    hubCapabilities.ensureHubToolsMcpConfig(entry)
    assert.equal(JSON.parse(fs.readFileSync(path.join(hubCapabilities.workspaceDir, 'opencode.json'), 'utf8')).mcp.servers['hub-tools'].disabled, true, 'user disabled flag preserved')

    await client.close()
    client = null
    console.log('hub-mcp check passed')
  } finally {
    try { await client?.close() } catch { /* ignore */ }
    try { await bridge?.close() } catch { /* ignore */ }
    try { database?.db?.close() } catch { /* ignore */ }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
