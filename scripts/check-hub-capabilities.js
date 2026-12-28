const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { ChatService } = require('../electron/services/chat-service')
const { OpenCodeKernelService } = require('../electron/services/opencode-kernel-service')
const { HubCapabilitiesService, slugifySkillName } = require('../electron/services/hub-capabilities-service')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-hub-cap-'))
const home = path.join(tmp, 'home')
const userData = path.join(tmp, 'userData')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(userData, { recursive: true })

function writeSkill(dir, name, desc, extra = {}) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\n---\n\n# ${name}\n`, 'utf8')
  for (const [rel, content] of Object.entries(extra)) {
    const full = path.join(dir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, 'utf8')
  }
}

async function main() {
  try {
    // 1. Hermes fixture with hidden dirs, symlinks, nested categories and frontmatter name mismatch
    const hermesSkills = path.join(home, '.hermes', 'skills')
    writeSkill(path.join(hermesSkills, 'research', 'grounded-citations'), 'grounded-citations', 'Citations', { 'references/style.md': 'ref content' })
    writeSkill(path.join(hermesSkills, 'openclaw-imports', 'Latex2DocxSkill'), 'latex2docx', 'Convert')
    writeSkill(path.join(hermesSkills, '.archive', 'old-skill'), 'old-skill', 'Archived must skip')
    const hiddenHubSkill = path.join(hermesSkills, '.hub', 'packages', 'linked-skill')
    writeSkill(hiddenHubSkill, 'linked-skill', 'Symlinked hub skill')
    fs.mkdirSync(path.join(hermesSkills, 'creative'), { recursive: true })
    fs.symlinkSync(hiddenHubSkill, path.join(hermesSkills, 'creative', 'linked-skill'), 'dir')
    writeSkill(path.join(hermesSkills, 'mlops', 'models', 'audiocraft'), 'audiocraft-audio-generation', 'Audio')

    const learningDir = path.join(tmp, 'project-learning-skills')
    writeSkill(path.join(learningDir, 'learned-table-style'), 'learned-table-style', 'Project learned skill')
    const hubLearningDir = path.join(tmp, 'hub-learning-skills')
    writeSkill(path.join(hubLearningDir, 'hub-coord-skill'), 'hub-coord-skill', 'Hub learned skill')

    let config = { $schema: 'https://opencode.ai/config.json', mcp: {} }
    const fakeLearning = {
      skillsDir: learningDir,
      hubSkillsDir: hubLearningDir,
      info() { return { enabled: true, todayCount: 0, reviewing: false } }
    }
    let fakeMcpRows = []
    let fakeSkillRows = []
    const fakeKernel = {
      home,
      profileDir: path.join(tmp, 'oc-profile'),
      bundledSkillsDir: () => { const b = path.join(tmp, 'bundled'); fs.mkdirSync(path.join(b, 'bongproject'), { recursive: true }); fs.writeFileSync(path.join(b, 'bongproject', 'SKILL.md'), '---\nname: bongproject\ndescription: b\n---\n'); return b },
      skillSources: () => ({ user: learningDir }),
      readConfigFile: () => JSON.parse(JSON.stringify(config)),
      writeConfigFile: next => { config = JSON.parse(JSON.stringify(next)) },
      request: async () => ({}),
      apiData: async (method, route, opts = {}) => {
        const dir = opts.query?.['location[directory]']
        if (route === '/api/mcp') return fakeMcpRows
        if (route === '/api/skill') return fakeSkillRows
        if (route === '/api/plugin') {
          const hubCfgPath = path.join(userData, 'hub-ai', 'workspace', 'opencode.json')
          const hubCfg = fs.existsSync(hubCfgPath) ? JSON.parse(fs.readFileSync(hubCfgPath, 'utf8')) : {}
          const list = Array.isArray(hubCfg.plugins) ? hubCfg.plugins : []
          if (dir !== path.join(userData, 'hub-ai', 'workspace')) return []
          return list.filter(e => !(typeof e === 'string' && e.startsWith('-'))).map(e => {
            const pkg = typeof e === 'string' ? e : e.package
            return { id: pkg, source: { type: 'package', target: pkg, version: '1.0.0' }, state: { status: 'active' }, features: { server: true } }
          })
        }
        return []
      }
    }

    const svc = new HubCapabilitiesService({ kernel: fakeKernel, learningService: fakeLearning, userData, home })
    const imported = svc.importHermesSkills()
    assert.equal(imported.failed, 0, 'Hermes import must have 0 failures')
    assert.equal(imported.added, 4, `expected 4 active Hermes skills (skipping .archive), got ${imported.added}`)
    assert.ok(fs.existsSync(path.join(svc.skillsDir, 'grounded-citations', 'references', 'style.md')), 'sibling references/ copied')
    assert.ok(fs.existsSync(path.join(svc.skillsDir, 'latex2docx', 'SKILL.md')), 'dir name normalized to frontmatter name')
    assert.ok(fs.existsSync(path.join(svc.skillsDir, 'audiocraft-audio-generation', 'SKILL.md')), 'nested model skill imported')
    assert.ok(fs.existsSync(path.join(svc.skillsDir, 'linked-skill', 'SKILL.md')), 'symlinked skill imported (dereferenced)')
    assert.ok(!fs.existsSync(path.join(svc.skillsDir, 'old-skill')), '.archive skills skipped')
    const again = svc.importHermesSkills()
    assert.equal(again.added, 0)
    assert.equal(again.skipped, 4, 'second import is idempotent')

    // 2. Skill rule sets: hub uses its own learned skills only; project learned skills are never shared with hub and vice versa.
    const rules = svc.skillRuleSets()
    assert.ok(rules.allHubIds.includes('linked-skill'))
    assert.ok(rules.allHubLearnIds.includes('hub-coord-skill'))
    assert.ok(!rules.allHubLearnIds.includes('learned-table-style'))
    assert.ok(rules.allowedIds.includes('hub-coord-skill'), 'hub allows its own learned skills')
    assert.ok(!rules.allowedIds.includes('learned-table-style'), 'hub never inherits project learned skills')
    assert.ok(rules.allowedIds.includes('bongproject'), 'hub keeps bundled bongproject skill')
    assert.ok(!svc.listSkills().some(row => row.id === 'learned-table-style'), 'hub skills panel does not list project learned skills')
    await svc.setSkillEnabled('linked-skill', false, 'hub')
    assert.ok(!svc.skillRuleSets().allowedIds.includes('linked-skill'), 'disabled hub skill excluded from allow list')
    assert.ok(svc.skillRuleSets().allHubIds.includes('linked-skill'), 'disabled hub skill still hidden from projects')
    await svc.setSkillEnabled('hub-coord-skill', false, 'learning')
    assert.ok(!svc.skillRuleSets().allowedIds.includes('hub-coord-skill'), 'hub learned skill can be disabled')
    assert.ok(fs.existsSync(path.join(hubLearningDir, 'hub-coord-skill', 'SKILL.md')), 'disabling hub learned skill does not delete file')
    await svc.setSkillEnabled('hub-coord-skill', true, 'learning')

    // 3. Kernel permission rules & skill filtering (pure functions, no subprocess)
    const ocKernel = new OpenCodeKernelService({ home, profileDir: path.join(tmp, 'oc-profile'), hubSkillsDir: svc.skillsDir, hubSkillProvider: () => svc.skillRuleSets() })
    const hubPerms = ocKernel.skillRulesForSession('', true)
    assert.equal(hubPerms[0].effect, 'deny')
    assert.equal(hubPerms[0].resource, '*')
    assert.ok(hubPerms.some(r => r.resource === 'grounded-citations' && r.effect === 'allow'))
    assert.ok(hubPerms.some(r => r.resource === 'hub-coord-skill' && r.effect === 'allow'))
    assert.ok(!hubPerms.some(r => r.resource === 'learned-table-style'), 'hub permission rules never allow project learned skills')
    const projPerms = ocKernel.skillRulesForSession('', false)
    assert.ok(projPerms.every(r => r.effect === 'deny' && r.resource !== '*'))
    assert.ok(projPerms.some(r => r.resource === 'grounded-citations'))
    assert.ok(projPerms.some(r => r.resource === 'hub-coord-skill'), 'project sessions explicitly deny hub learned skills')
    assert.ok(!projPerms.some(r => r.resource === 'learned-table-style'), 'project sessions do not deny their own learned skills')
    const projSidePerms = ocKernel.sidePermissionsFor('ses_proj_1', '')
    assert.ok(projSidePerms.some(r => r.resource === 'hub-coord-skill' && r.effect === 'deny'), 'project side chats deny hub learned skills')
    ocKernel.hubSessions.add('ses_hub_1')
    ocKernel.sessionCache.set('ses_hub_1', { id: 'ses_hub_1', metadata: { bongproject: { hub: true } } })
    const hubSidePerms = ocKernel.sidePermissionsFor('ses_hub_1', '')
    assert.ok(hubSidePerms.some(r => r.resource === 'learned-table-style' && r.effect !== 'allow') || hubSidePerms.findIndex(r => r.resource === 'learned-table-style') === -1)
    assert.ok(hubSidePerms.findIndex(r => r.action === 'skill' && r.resource === '*' && r.effect === 'deny') > hubSidePerms.findIndex(r => r.action === 'skill' && r.resource === '*' && r.effect === 'allow'), 'hub side chat narrows skill wildcard to hub allow list')
    const allRows = [{ id: 'grounded-citations' }, { id: 'linked-skill' }, { id: 'hub-coord-skill' }, { id: 'learned-table-style' }, { id: 'local-proj-skill' }]
    const hubVisible = ocKernel.filterSkillRowsForSession('ses_hub_1', allRows).map(r => r.id)
    assert.deepEqual(hubVisible.sort(), ['grounded-citations', 'hub-coord-skill'].sort(), 'hub session sees only enabled hub skills and its own learned skills')
    const projVisible = ocKernel.filterSkillRowsForSession('ses_proj_1', allRows).map(r => r.id)
    assert.ok(!projVisible.includes('grounded-citations') && !projVisible.includes('linked-skill') && !projVisible.includes('hub-coord-skill'))
    assert.ok(projVisible.includes('local-proj-skill') && projVisible.includes('learned-table-style'))
    await svc.deleteSkill('hub-coord-skill', 'learning')
    assert.ok(!fs.existsSync(path.join(hubLearningDir, 'hub-coord-skill')), 'removing learned skill in hub panel deletes hub learned skill')
    assert.ok(fs.existsSync(path.join(learningDir, 'learned-table-style', 'SKILL.md')), 'removing hub learned skill never touches project learned skill')

    // 4. installSkill via mocked network methods: GitHub tree + LobeHub + official local
    const fakeFetchText = async url => {
      if (url === 'https://api.github.com/repos/octo/skills') return JSON.stringify({ default_branch: 'main' })
      if (url.startsWith('https://api.github.com/repos/octo/skills/git/trees/main')) {
        return JSON.stringify({ tree: [
          { type: 'blob', path: 'foo/SKILL.md', size: 100 },
          { type: 'blob', path: 'foo/references/ref.md', size: 50 },
          { type: 'blob', path: 'other/SKILL.md', size: 50 }
        ] })
      }
      if (url === 'https://chat-agents.lobehub.com/agent-1.json') return JSON.stringify({ identifier: 'agent-1', meta: { title: 'Test Agent', description: 'Prompt desc' }, config: { systemRole: 'You are concise.' } })
      throw new Error(`unexpected fetchText ${url}`)
    }
    svc.fetchText = fakeFetchText
    svc.fetchBuffer = async url => {
      if (url.endsWith('/foo/SKILL.md')) return Buffer.from('---\nname: foo\ndescription: Test foo\n---\n\nFoo body')
      if (url.endsWith('/foo/references/ref.md')) return Buffer.from('ref md content')
      throw new Error(`unexpected fetchBuffer ${url}`)
    }
    const ghInstall = await svc.installSkill({ name: 'foo', source: 'GitHub', identifier: 'octo/skills/foo', installIdentifier: 'octo/skills/foo' })
    assert.ok(ghInstall.ok)
    assert.equal(fs.readFileSync(path.join(svc.skillsDir, ghInstall.skillId, 'references', 'ref.md'), 'utf8'), 'ref md content')
    assert.ok(!fs.existsSync(path.join(svc.skillsDir, ghInstall.skillId, 'other')), 'only target subdir downloaded')

    const lhInstall = await svc.installSkill({ name: 'agent-1', source: 'LobeHub', identifier: 'lobehub/agent-1' })
    assert.ok(lhInstall.ok)
    assert.ok(fs.readFileSync(path.join(svc.skillsDir, lhInstall.skillId, 'SKILL.md'), 'utf8').includes('You are concise.'))

    const hermesOpt = path.join(home, '.hermes', 'hermes-agent', 'optional-skills', 'finance', 'excel-author')
    writeSkill(hermesOpt, 'excel-author', 'Excel models')
    const optInstall = await svc.installSkill({ name: 'excel-author', source: 'optional', identifier: '', installIdentifier: 'official/finance/excel-author' })
    assert.ok(optInstall.ok && fs.existsSync(path.join(svc.skillsDir, optInstall.skillId, 'SKILL.md')), 'official skill installed from local hermes repo')

    await assert.rejects(() => svc.deleteSkill('../escape', 'hub'), /无效的技能路径|无效的技能名称/)
    await svc.deleteSkill(ghInstall.skillId, 'hub')
    assert.ok(!fs.existsSync(path.join(svc.skillsDir, ghInstall.skillId)))

    // 5. Plugins config mutations → ONLY hub workspace opencode.json, global config untouched
    svc.refreshPluginsRuntime = async () => {}
    svc.refreshSkillRuntime = async () => {}
    config.mcp = { bongproject: { type: 'local', command: ['node', 'mcp.js'] } } // app-managed global builtin
    const readHubCfg = () => JSON.parse(fs.readFileSync(svc.hubConfigPath(), 'utf8'))
    await svc.installPlugin('opencode-demo-plugin')
    assert.ok(readHubCfg().plugins.includes('opencode-demo-plugin'))
    assert.equal(config.plugins, undefined, 'installPlugin never writes global opencode.json plugins')
    await svc.setPluginEnabled({ packageName: 'opencode-demo-plugin', enabled: false })
    assert.ok(readHubCfg().plugins.includes('-opencode-demo-plugin') && !readHubCfg().plugins.includes('opencode-demo-plugin'))
    const po = await svc.pluginsOverview()
    assert.equal(po.plugins.find(p => p.packageName === 'opencode-demo-plugin')?.disabled, true)
    await svc.setPluginEnabled({ packageName: 'opencode-demo-plugin', enabled: true })
    assert.ok(readHubCfg().plugins.includes('opencode-demo-plugin') && !readHubCfg().plugins.includes('-opencode-demo-plugin'))
    await svc.removePlugin('opencode-demo-plugin')
    assert.ok(!(readHubCfg().plugins || []).some(e => (typeof e === 'string' ? e : e.package).includes('opencode-demo-plugin')))
    assert.equal(config.plugins, undefined)

    // 5b. Plugin postinstall bridge (OpenCode ignores postinstall) + plugin skill allowlist + plugin MCP failure visibility
    const mkCachedPkg = (base, version, postScriptBody, pkgExtra = {}, files = {}) => {
      const dir = path.join(fakeKernel.profileDir, 'cache', 'opencode', 'npm', `${base}@latest`, '100001', 'node_modules', base)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: base, version, description: `${base} 描述`, scripts: postScriptBody ? { postinstall: postScriptBody } : {}, ...pkgExtra }, null, 2), 'utf8')
      for (const [rel, content] of Object.entries(files)) {
        const full = path.join(dir, rel)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, content, 'utf8')
      }
      return dir
    }

    const goodPkgDir = mkCachedPkg('post-fixture-opencode', '1.2.3', 'node postinstall.mjs', {}, {
      'index.ts': 'export default { async setup(ctx) { await ctx.mcp.transform(ed => { ed.set("fixture-mcp", { type: "local", command: ["bin"] }) }) } }',
      'postinstall.mjs': 'import fs from "node:fs"; fs.mkdirSync("bin", { recursive: true }); fs.writeFileSync("bin/built-flag.txt", "ready");',
      'skill/SKILL.md': '---\ndescription: fixture skill\n---\n'
    })
    // Pretend plugin module loaded but MCP failed before postinstall ran
    fakeMcpRows = [{ name: 'fixture-mcp', status: { status: 'failed', error: 'NotFound: ChildProcess.spawn (fixture-bin)' } }]
    fakeSkillRows = [
      { id: 'fixture-plugin-skill', name: 'Fixture Skill', path: path.join(goodPkgDir, 'skill', 'SKILL.md') },
      { id: 'project-only-skill', name: 'Project Skill', path: '/some/project/.opencode/skill/project-only-skill/SKILL.md' }
    ]
    const installGood = await svc.installPlugin('post-fixture-opencode')
    assert.ok(installGood.ok, 'installPlugin should complete for cached fixture')
    assert.ok(fs.existsSync(path.join(goodPkgDir, 'bin', 'built-flag.txt')), 'postinstall script actually executed and produced binary marker file')
    const skillIds = await svc.refreshPluginSkillIds()
    assert.ok(skillIds.includes('fixture-plugin-skill') && !skillIds.includes('project-only-skill'), 'plugin skill ids collected from plugin path only')
    assert.ok(svc.skillRuleSets().allowedIds.includes('fixture-plugin-skill'), 'plugin skill included in hub allowedIds')
    const ocPermKernel = new OpenCodeKernelService({ profileDir: path.join(tmp, 'perm-kernel'), hubSkillProvider: () => svc.skillRuleSets() })
    const hubSkillRules = ocPermKernel.skillRulesForSession('', true)
    assert.deepEqual(hubSkillRules[0], { action: 'skill', resource: '*', effect: 'deny' })
    assert.ok(hubSkillRules.some(r => r.action === 'skill' && r.resource === 'fixture-plugin-skill' && r.effect === 'allow'), 'hub session permission explicitly allows plugin skill after wildcard deny')
    assert.ok(ocPermKernel.filterSkillRowsForSession('', [{ id: 'fixture-plugin-skill' }, { id: 'proj-skill-x' }], { isHub: true }).some(r => r.id === 'fixture-plugin-skill'), 'hub skill list filter keeps plugin skill')

    let ovFixture = (await svc.pluginsOverview()).plugins.find(p => p.packageName === 'post-fixture-opencode')
    assert.ok(ovFixture.postinstall.ok === true, 'postinstall status reported ok')
    assert.equal(ovFixture.mcpServers.length, 1)
    assert.equal(ovFixture.mcpServers[0].status, 'failed')
    assert.equal(ovFixture.ready, false, 'plugin not ready while its MCP fails')
    assert.ok(ovFixture.statusError.includes('NotFound'), 'plugin statusError surfaces MCP failure reason')

    // Connected MCP -> plugin becomes ready and preparePluginForPrompt succeeds
    fakeMcpRows = [{ name: 'fixture-mcp', status: { status: 'connected' } }]
    fakeMcpRows = [{ name: 'fixture-mcp', status: { status: 'connected' } }]
    fakeMcpRows.length = 0
    // mcp.connect on fake kernel.request returns {} and live map controlled by fakeMcpRows; set connected:
    fakeMcpRows.push({ name: 'fixture-mcp', status: { status: 'connected' } })
    ovFixture = (await svc.pluginsOverview()).plugins.find(p => p.packageName === 'post-fixture-opencode')
    assert.equal(ovFixture.ready, true, `plugin ready once postinstall ok & MCP connected: ${JSON.stringify(ovFixture)}`)
    const prepared = await svc.preparePluginForPrompt({ packageName: 'post-fixture-opencode' })
    assert.deepEqual(prepared.skillIds, ['fixture-plugin-skill'], 'preparePluginForPrompt returns plugin skill ids for native injection')

    // Silent failure postinstall (exit 0 but prints download failed 404) must be marked failed & cached, and repair/ensure throws clear error
    const badPkgDir = mkCachedPkg('bad-fixture-opencode', '0.1.2', 'node bad.mjs', {}, {
      'bad.mjs': 'console.log("bad: download failed (404); falling back to PATH lookup")'
    })
    await svc.installPlugin('bad-fixture-opencode')
    const badOv = (await svc.pluginsOverview()).plugins.find(p => p.packageName === 'bad-fixture-opencode')
    assert.equal(badOv.postinstall.ok, false, 'exit-0 download-failed postinstall marked not ok')
    assert.ok(/404/.test(badOv.postinstall.error), 'postinstall error explains HTTP 404')
    assert.equal(badOv.ready, false)
    const cachedBad = await svc.runPostinstallForPackage(badPkgDir, svc.readPackageJson(badPkgDir), { force: false })
    assert.equal(cachedBad.cached, true, 'failed postinstall not re-run on every non-force check')
    await assert.rejects(svc.preparePluginForPrompt({ packageName: 'bad-fixture-opencode' }), /404|安装脚本未完成/, 'sending with broken plugin fails fast with real reason instead of letting model guess')
    const repairedBad = await svc.repairPlugin({ packageName: 'post-fixture-opencode' })
    assert.equal(repairedBad.ok, true, 'repairPlugin on healthy fixture returns ok')
    await svc.removePlugin('bad-fixture-opencode')
    await svc.removePlugin('post-fixture-opencode')

    // Plugin MCP servers also appear in connectors overview with failure reason
    fakeMcpRows = [{ name: 'plugin-only-mcp', status: { status: 'failed', error: 'boom-not-found' } }]
    const mcpsWithPlugin = await svc.mcpsOverview()
    const pluginMcpRow = mcpsWithPlugin.servers.find(s => s.name === 'plugin-only-mcp')
    assert.ok(pluginMcpRow && pluginMcpRow.managedBy === 'plugin', 'plugin-registered MCP appears in connectors list')
    assert.equal(pluginMcpRow.runtime.error, 'boom-not-found', 'MCP status error string surfaced in connectors overview')
    fakeMcpRows = []

    // 6. Toolset permission rules & MCP connectors → hub session rules / hub workspace config only, never global
    let reapplyCount = 0
    svc.kernel.reapplyHubToolsetPermissions = async () => { reapplyCount += 1; return { ok: true } }
    await svc.setToolsetPermission({ id: 'webfetch', effect: 'ask' })
    assert.ok(!config.permissions, 'toolset changes never write global config.permissions')
    assert.ok(svc.toolsetRules().some(r => r.action === 'webfetch' && r.resource === '*' && r.effect === 'ask'))
    assert.equal(reapplyCount, 1, 'toolset change immediately reapplies to existing hub sessions')
    await svc.setToolsetPermission({ id: 'webfetch', effect: 'default' })
    assert.ok(!svc.toolsetRules().some(r => r.action === 'webfetch'))

    await svc.saveMcp({ name: 'my-mcp', type: 'remote', url: 'https://example.com/mcp' })
    assert.equal(readHubCfg().mcp.servers['my-mcp'].url, 'https://example.com/mcp')
    assert.equal(config.mcp['my-mcp'], undefined, 'hub MCP connector never written into global config.mcp')
    await svc.saveMcp({ name: 'local-mcp', type: 'local', command: 'npx -y test-server --flag' })
    assert.deepEqual(readHubCfg().mcp.servers['local-mcp'].command, ['npx', '-y', 'test-server', '--flag'])
    assert.ok(!readHubCfg().mcp['local-mcp'], 'hub mcp stored canonically under mcp.servers only')
    await assert.rejects(() => svc.saveMcp({ name: 'bongproject', type: 'local', command: 'echo' }), /内置/)
    await assert.rejects(() => svc.removeMcp('magic-scraper'), /自动管理/)
    const beforeHubToggle = config.mcp.bongproject
    const toggledBuiltin = await svc.toggleMcp({ name: 'bongproject', enabled: false })
    assert.deepEqual(config.mcp.bongproject, beforeHubToggle, 'toggling builtin MCP in hub does not mutate global config')
    assert.equal(toggledBuiltin.servers.find(s => s.name === 'bongproject')?.enabled, false)
    assert.ok(svc.toolsetRules().some(r => r.action === 'bongproject_*' && r.effect === 'deny'), 'hub disabled builtin adds hub-only bongproject_* deny rule')
    await svc.toggleMcp({ name: 'bongproject', enabled: true })
    assert.ok(!svc.toolsetRules().some(r => r.action === 'bongproject_*'), 're-enabling builtin clears hub deny rule')
    await svc.toggleMcp({ name: 'local-mcp', enabled: false })
    assert.equal((await svc.mcpsOverview()).servers.find(s => s.name === 'local-mcp')?.enabled, false)
    await svc.removeMcp('local-mcp')
    await svc.removeMcp('my-mcp')
    assert.equal(readHubCfg().mcp, undefined)
    assert.deepEqual(Object.keys(config.mcp), ['bongproject'], 'global mcp config still only has builtin server')

    // Kernel-level rule application: hub sessions get hub toolset rules; project sessions never do.
    {
      const k = new OpenCodeKernelService({ home, profileDir: path.join(tmp, 'oc-toolset-profile'), hubSkillProvider: () => svc.skillRuleSets(), hubToolsetProvider: () => svc.toolsetRules() })
      await svc.setToolsetPermission({ id: 'shell', effect: 'deny' })
      const patched = new Map()
      k.request = async (method, url, opts) => { patched.set(url, opts?.body?.permissions || []); return {} }
      k.hubSessions.add('ses_hub_t')
      k.sessionCache.set('ses_hub_t', { id: 'ses_hub_t', metadata: { bongproject: { hub: true } } })
      await k.applySessionPermissions('ses_hub_t', 'auto')
      const hubRules = patched.get('/api/session/ses_hub_t')
      assert.ok(hubRules.some(r => r.action === 'shell' && r.effect === 'deny'), 'hub session receives shell deny toolset rule')
      const skillDenyIdx = hubRules.findIndex(r => r.action === 'skill' && r.resource === '*' && r.effect === 'deny')
      assert.ok(skillDenyIdx > 0, 'skill deny-all stays at end so toolset rules cannot override skill isolation')
      await k.applySessionPermissions('ses_proj_t', 'auto')
      const projRules = patched.get('/api/session/ses_proj_t')
      assert.ok(!projRules.some(r => r.action === 'shell' && r.effect === 'deny'), 'project session never receives hub shell deny rule')
      patched.clear()
      await k.reapplyHubToolsetPermissions()
      assert.ok(patched.has('/api/session/ses_hub_t') && !patched.has('/api/session/ses_proj_t'), 'reapply only touches hub sessions')
      await svc.setToolsetPermission({ id: 'shell', effect: 'default' })
    }

    // 7. Chat session global index & is_hub isolation
    const database = new DatabaseService(path.join(tmp, 'database.db'))
    try {
      const chat = new ChatService(database, { home })
      const projDirA = path.join(tmp, 'projA')
      const projDirB = path.join(tmp, 'projB')
      fs.mkdirSync(projDirA, { recursive: true }); fs.mkdirSync(projDirB, { recursive: true })
      const pA = database.saveProject({ name: 'ProjectA', status: '进行中' })
      const pB = database.saveProject({ name: 'ProjectB', status: '进行中' })
      database.db.prepare("INSERT INTO sources (project_id, name, path, kind, device) VALUES (?, 'A', ?, 'directory', 'local')").run(pA.id, projDirA)
      database.db.prepare("INSERT INTO sources (project_id, name, path, kind, device) VALUES (?, 'B', ?, 'directory', 'local')").run(pB.id, projDirB)
      const nowIso = new Date().toISOString()
      chat.upsertOpenCodeSession({ id: 'oc_a', title: 'A对话', cwd: projDirA, created_at: nowIso, updated_at: nowIso }, [{ role: 'user', content: 'alpha content', createdAt: Date.now() }])
      chat.upsertOpenCodeSession({ id: 'oc_b', title: 'B对话', cwd: projDirB, created_at: nowIso, updated_at: nowIso }, [{ role: 'user', content: 'beta content', createdAt: Date.now() }])
      chat.upsertOpenCodeSession({ id: 'oc_hub', title: '大总管对话', cwd: path.join(userData, 'hub-ai', 'workspace'), created_at: nowIso, updated_at: nowIso, metadata: { bongproject: { hub: true } } }, [{ role: 'user', content: 'hub content', createdAt: Date.now() }])
      chat.refreshProjectLinks()

      const listA = chat.listSessions(pA.id)
      assert.deepEqual(listA.map(r => r.id), ['opencode:oc_a'], 'project chat excludes hub sessions')
      const all = chat.listSessions(0)
      assert.deepEqual(all.map(r => r.id), ['opencode:oc_hub'], 'hub AI list returns ONLY hub sessions, never other projects sessions')
      const hubRow = all[0]
      assert.equal(Number(hubRow.is_hub), 1)
      assert.deepEqual(chat.listSessionsWithContentIds(0, 'beta', ['opencode:oc_b']), [], 'global search never returns other project sessions')
      const fetchedHub = chat.getSession(0, 'opencode:oc_hub')
      assert.equal(fetchedHub.title, '大总管对话')
      const updated = chat.updateSession(0, 'opencode:oc_hub', { title: '大总管改名' })
      assert.equal(updated.title, '大总管改名')
      const filteredGlobal = chat.listSessionsWithContentIds(0, 'beta', ['opencode:oc_b'])
      assert.equal(filteredGlobal.length, 0)
      assert.deepEqual(chat.listSessionsWithContentIds(0, 'hub', ['opencode:oc_hub']).map(r => r.id), ['opencode:oc_hub'])
      chat.tokenUsage(0)
    } finally {
      database.close?.()
      try { database.db.close() } catch { /* already closed */ }
    }

    // 10. Hermes learned skills import into hub learned library (move dedupe, base/external exclusion, archive, tombstone)
    {
      const lh = path.join(tmp, 'learned-home')
      const hermesHome = path.join(lh, '.hermes')
      const extPool = path.join(lh, 'external-pool', 'external-learned')
      writeSkill(path.join(hermesHome, 'hermes-agent', 'skills', 'base-cat', 'base-skill'), 'base-skill', 'Base builtin')
      writeSkill(path.join(hermesHome, 'skills', 'research', 'learned-agent-skill'), 'learned-agent-skill', 'Agent learned')
      writeSkill(path.join(hermesHome, 'skills', 'research', 'learned-use-skill'), 'learned-use-skill', 'Used learned')
      writeSkill(path.join(hermesHome, 'skills', 'research', 'base-skill'), 'base-skill', 'Profile override of base')
      writeSkill(path.join(hermesHome, 'skills', 'productivity', 'plain-skill'), 'plain-skill', 'Plain hermes skill')
      writeSkill(extPool, 'external-learned', 'External mount')
      fs.mkdirSync(path.join(hermesHome, 'skills', 'research'), { recursive: true })
      fs.symlinkSync(extPool, path.join(hermesHome, 'skills', 'research', 'external-learned'), 'dir')
      writeSkill(path.join(hermesHome, 'skills', '.archive', 'old-cat', 'old-learned-skill'), 'old-learned-skill', 'Archived learned')
      writeSkill(path.join(hermesHome, 'skills', '.archive', 'base-archived'), 'base-skill', 'Archived but base name')
      fs.writeFileSync(path.join(hermesHome, 'skills', '.archive', 'usage-extra.tmp'), '')
      fs.writeFileSync(path.join(hermesHome, 'config.yaml'), `skills:\n  external_dirs:\n    - ${extPool}\n`)
      fs.writeFileSync(path.join(hermesHome, 'skills', '.usage.json'), JSON.stringify({
        'learned-agent-skill': { created_by: 'agent' },
        'learned-use-skill': { created_by: null, use_count: 5 },
        'base-skill': { created_by: 'agent' },
        'plain-skill': {},
        'external-learned': { created_by: 'agent' },
        'old-learned-skill': { created_by: 'learn' },
        // base-skill archived override shares name with base-skill record -> excluded by baseNames
      }))
      const svcL = new HubCapabilitiesService({
        kernel: fakeKernel,
        learningService: { hubSkillsDir: path.join(lh, 'hub-learned', 'skill'), info: () => ({ enabled: true }) },
        userData: path.join(lh, 'userData'),
        home: lh
      })
      // 模拟之前已被普通 importHermesSkills 搬入 skills/ 的 Hermes 技能
      const preSrc = path.join(hermesHome, 'skills', 'research', 'learned-agent-skill')
      fs.cpSync(preSrc, path.join(svcL.skillsDir, 'learned-agent-skill'), { recursive: true })
      svcL.state.sources['learned-agent-skill'] = { origin: 'hermes', source: 'Hermes', sourceDir: preSrc, importedAt: Date.now() }
      svcL.saveState()

      const r1 = svcL.importHermesLearnedSkills()
      assert.equal(r1.failed, 0)
      assert.equal(r1.totalFound, 3, `expected 3 learned source dirs, got ${r1.totalFound}`)
      assert.equal(r1.added, 2)
      assert.equal(r1.moved, 1, 'already-imported hermes skill is moved rather than duplicated')
      const learnDir = svcL.hubLearningDir()
      for (const id of ['learned-agent-skill', 'learned-use-skill', 'old-learned-skill']) {
        assert.ok(fs.existsSync(path.join(learnDir, id, 'SKILL.md')), `learned skill ${id} present in hub learned dir`)
      }
      assert.ok(!fs.existsSync(path.join(svcL.skillsDir, 'learned-agent-skill')), 'moved skill removed from normal hub skills dir')
      for (const id of ['base-skill', 'plain-skill', 'external-learned']) {
        assert.ok(!fs.existsSync(path.join(learnDir, id)), `${id} must not be treated as Hermes learned skill`)
      }

      const normalImp = svcL.importHermesSkills()
      assert.ok(fs.existsSync(path.join(svcL.skillsDir, 'plain-skill', 'SKILL.md')), 'plain skill still imported to normal hub skills')
      assert.ok(!fs.existsSync(path.join(svcL.skillsDir, 'learned-agent-skill')), 'normal hermes importer never re-imports learned skill into skills/')
      assert.equal(svcL.importHermesLearnedSkills().skipped, 3, 'repeat learned import is idempotent')

      const ruleSets = svcL.skillRuleSets()
      for (const id of ['learned-agent-skill', 'learned-use-skill', 'old-learned-skill']) {
        assert.ok(ruleSets.allHubLearnIds.includes(id) && ruleSets.allowedIds.includes(id), `${id} allowed in hub learned set`)
      }
      assert.ok(!ruleSets.allHubIds.includes('learned-agent-skill'), 'moved learned skill not in normal hub market ids')
      assert.ok(svcL.listSkills().filter(r => r.kind === 'learning').length === 3)

      await svcL.deleteSkill('learned-use-skill', 'learning')
      assert.ok(!fs.existsSync(path.join(learnDir, 'learned-use-skill')), 'small-x delete removes learned skill folder')
      const afterDel = svcL.importHermesLearnedSkills()
      assert.equal(afterDel.added, 0, 'deleted Hermes learned skill is not resurrected on next startup import')
      assert.ok(!fs.existsSync(path.join(learnDir, 'learned-use-skill')), 'tombstone keeps deleted learned skill absent')
      svcL.importHermesSkills()
      assert.ok(!fs.existsSync(path.join(svcL.skillsDir, 'learned-use-skill')), 'deleted learned skill does not reappear in normal hub skills either')
    }

    // 11. MCP stability & no-reload invariants (regression: MCP kept restarting & plugin list stuck)
    {
      const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8')
      const startIdx = mainSrc.indexOf('mcpServer: {')
      const mcpBlock = mainSrc.slice(startIdx, mainSrc.indexOf('onEvent: (sessionId, frame)', startIdx))
      assert.ok(startIdx > 0 && mcpBlock.includes("path.join(app.getAppPath(), 'mcp', 'server.js')"), 'mcpServer always launches mcp/server.js directly')
      assert.ok(!mcpBlock.includes('--mcp-server'), 'mcpServer never uses --mcp-server re-spawn wrapper (parent exits 0 immediately -> crash loop)')
      assert.ok(!mcpBlock.includes('app.isPackaged ? { ELECTRON_RUN_AS_NODE'), 'ELECTRON_RUN_AS_NODE=1 set in dev too')

      let mcpRows11 = [
        { name: 'mcp-connected', status: 'connected' },
        { name: 'mcp-failed', status: 'failed' },
        { name: 'mcp-connecting', status: 'connecting' }
      ]
      let mcpApiFails = false
      const calls11 = []
      let hubPermReapplies = 0
      const kernel11 = {
        profileDir: path.join(tmp, 'k11-profile'),
        readConfigFile: () => ({}),
        request: async (method, url, opts = {}) => {
          calls11.push({ method, url, opts })
          if (method === 'POST' && url.endsWith('/connect')) await new Promise(r => setTimeout(r, 40))
          return {}
        },
        apiData: async (method, url) => {
          if (url === '/api/mcp') {
            if (mcpApiFails) throw new Error('mcp endpoint unavailable')
            return mcpRows11
          }
          return []
        },
        reapplyHubToolsetPermissions: async () => { hubPermReapplies += 1; return { ok: true } }
      }
      const svc11 = new HubCapabilitiesService({ kernel: kernel11, learningService: fakeLearning, userData: path.join(tmp, 'u11'), home })

      await Promise.all([
        svc11.connectPluginMcps(['mcp-connected', 'mcp-failed', 'mcp-connecting']),
        svc11.connectPluginMcps(['mcp-failed'])
      ])
      const connectUrls = calls11.filter(c => c.method === 'POST' && c.url.endsWith('/connect')).map(c => c.url)
      assert.equal(connectUrls.length, 1, `only failed MCP gets one deduped /connect; got ${JSON.stringify(connectUrls)}`)
      assert.ok(connectUrls[0].includes('mcp-failed'))

      calls11.length = 0
      mcpApiFails = true
      await svc11.connectPluginMcps(['mcp-failed'])
      assert.equal(calls11.filter(c => c.url.endsWith('/connect')).length, 0, 'never blind-connect when MCP status query failed')
      mcpApiFails = false

      calls11.length = 0
      await Promise.all([svc11.refreshPluginsRuntime(), svc11.refreshPluginsRuntime(), svc11.refreshPluginsRuntime()])
      assert.equal(calls11.filter(c => c.url === '/api/location/reload').length, 1, 'concurrent plugin reloads coalesce into one location/reload')

      calls11.length = 0
      hubPermReapplies = 0
      await svc11.setSkillEnabled('linked-skill', false, 'hub')
      await svc11.setSkillEnabled('linked-skill', true, 'hub')
      assert.equal(calls11.filter(c => c.url === '/api/location/reload').length, 0, 'skill enable toggle never triggers global location/reload')
      assert.ok(hubPermReapplies >= 1, 'skill enable toggle reapplies hub session skill permissions')

      calls11.length = 0
      await svc11.saveMcp({ name: 'scoped-mcp', type: 'local', command: 'echo hi' })
      await svc11.toggleMcp({ name: 'scoped-mcp', enabled: false })
      await svc11.toggleMcp({ name: 'scoped-mcp', enabled: true })
      await svc11.removeMcp('scoped-mcp')
      assert.equal(calls11.filter(c => c.url === '/api/location/reload').length, 0, 'MCP connector CRUD never triggers global location/reload')
      const mcpWrites11 = calls11.filter(c => c.url.startsWith('/api/experimental/mcp/'))
      assert.ok(mcpWrites11.length > 0, 'MCP connector CRUD applies live via runtime MCP API')
      for (const c of mcpWrites11) {
        assert.equal(c.opts?.query?.['location[directory]'], svc11.workspaceDir, `MCP runtime call scoped to hub workspace: ${c.url}`)
      }

      calls11.length = 0
      mcpRows11 = [{ name: 'p-mcp', status: 'connected' }]
      const spec11 = { 'p-mcp': { type: 'local', command: ['node', 'p.js'], enabled: true } }
      const projDir11 = path.join(tmp, 'proj-mnt')
      fs.mkdirSync(projDir11, { recursive: true })
      await svc11.mountPluginMcpsAt(projDir11, spec11)
      const putsAfterFirst = calls11.filter(c => c.method === 'PUT').length
      calls11.length = 0
      await svc11.mountPluginMcpsAt(projDir11, spec11)
      assert.equal(putsAfterFirst, 1, 'first mount PUTs spec once')
      assert.equal(calls11.length, 0, `repeat mount of connected identical MCP makes zero runtime writes (got ${JSON.stringify(calls11.map(c => c.method + ' ' + c.url))})`)
    }

    assert.equal(slugifySkillName('Hello World!'), 'hello-world')
    console.log('check-hub-capabilities passed: Hermes import, skill isolation rules, market installers, plugin config, MCP config, toolsets, global session index')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
