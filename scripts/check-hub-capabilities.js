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
    const fakeKernel = {
      home,
      bundledSkillsDir: () => { const b = path.join(tmp, 'bundled'); fs.mkdirSync(path.join(b, 'bongproject'), { recursive: true }); fs.writeFileSync(path.join(b, 'bongproject', 'SKILL.md'), '---\nname: bongproject\ndescription: b\n---\n'); return b },
      skillSources: () => ({ user: learningDir }),
      readConfigFile: () => JSON.parse(JSON.stringify(config)),
      writeConfigFile: next => { config = JSON.parse(JSON.stringify(next)) },
      request: async () => ({}),
      apiData: async (method, route, opts = {}) => {
        const dir = opts.query?.['location[directory]']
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
