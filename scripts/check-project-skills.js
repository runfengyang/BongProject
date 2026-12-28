const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { LearningService, applyScopeFrontmatter, readScopeMetadata } = require('../electron/services/learning-service')
const { OpenCodeKernelService } = require('../electron/services/opencode-kernel-service')

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-proj-skills-'))
  try {
    const profileDir = path.join(root, 'opencode-kernel')
    const skillsDir = path.join(profileDir, 'config', 'opencode', 'skill')
    const projectSkillsRoot = path.join(root, 'project-learned-skills')
    const hubSkillsDir = path.join(root, 'hub-learned', 'skill')
    fs.mkdirSync(skillsDir, { recursive: true })
    fs.mkdirSync(projectSkillsRoot, { recursive: true })

    // 1. Frontmatter scope metadata round-trip preserving unrelated metadata keys.
    const rawSkill = '---\nname: alpha\ndescription: 测试技能\nmetadata:\n  opencode/autoinvoke: false\n---\n## 何时使用\n测试。\n'
    const scoped = applyScopeFrontmatter(rawSkill, { name: 'proj7--alpha', scope: 'project', projectId: 7, title: 'alpha' })
    assert.equal(readScopeMetadata(scoped)['bongproject/scope'], 'project')
    assert.equal(readScopeMetadata(scoped)['bongproject/project-id'], '7')
    assert.match(scoped, /name: proj7--alpha/)
    assert.match(scoped, /opencode\/autoinvoke: false/)
    const globalized = applyScopeFrontmatter(scoped, { name: 'alpha', scope: 'global' })
    assert.equal(readScopeMetadata(globalized)['bongproject/scope'], undefined)
    assert.equal(readScopeMetadata(globalized)['bongproject/project-id'], undefined)
    assert.match(globalized, /opencode\/autoinvoke: false/)
    assert.match(globalized, /name: alpha/)

    // 2. Scope is decided by AI review metadata only; user-facing setSkillScope no longer exists.
    const svc = new LearningService({
      skillsDir,
      hubSkillsDir,
      projectSkillsRoot,
      dataDir: path.join(root, 'learning'),
      config: { enabled: true }
    })
    assert.equal(typeof svc.setSkillScope, 'undefined', '用户修改技能作用域的方法已移除')
    const ipcSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8')
    assert.ok(!ipcSrc.includes('learning:setSkillScope'), 'main.js 不再暴露修改学习技能作用域的 IPC')

    const writeGlobalSkill = (dir, desc, pidForScope = 0) => {
      const d = path.join(skillsDir, dir)
      fs.mkdirSync(d, { recursive: true })
      let raw = `---\nname: ${dir}\ndescription: ${desc}\n---\n## 何时使用\n用于${desc}。\n`
      if (pidForScope) raw = applyScopeFrontmatter(raw, { name: dir, scope: 'project', projectId: pidForScope, title: dir })
      fs.writeFileSync(path.join(d, 'SKILL.md'), raw)
    }
    writeGlobalSkill('shared-skill', '所有项目通用技能')
    writeGlobalSkill('only-p1', '项目一专属技能', 1)
    const rel1 = svc.relocateProjectScopedSkills(1)
    assert.equal(rel1.length, 1)
    assert.equal(rel1[0].dir, 'proj1--only-p1')
    assert.ok(!fs.existsSync(path.join(skillsDir, 'only-p1')))
    assert.ok(fs.existsSync(path.join(projectSkillsRoot, 'proj1--only-p1', 'SKILL.md')))

    const infoP1 = svc.info({ projectId: 1 })
    const infoP2 = svc.info({ projectId: 2 })
    assert.ok(infoP1.learned.some(r => r.dir === 'shared-skill' && r.scope === 'global'))
    assert.ok(infoP1.learned.some(r => r.dir === 'proj1--only-p1' && r.scope === 'project' && r.projectId === 1))
    assert.ok(!infoP2.learned.some(r => r.dir === 'proj1--only-p1'), '项目2的设置列表看不到项目1专属技能')

    assert.throws(() => svc.deleteSkill('proj1--only-p1', { projectId: 2 }), /不能删除其他项目/)
    writeGlobalSkill('proj2-only', '项目二专属技能', 2)
    svc.relocateProjectScopedSkills(2)
    assert.ok(svc.info({ projectId: 2 }).learned.some(r => r.dir === 'proj2--proj2-only'))
    assert.ok(!svc.info({ projectId: 1 }).learned.some(r => r.dir === 'proj2--proj2-only'))

    writeGlobalSkill('review-specific', '复盘自动判定的专属技能', 3)
    const relocated = svc.relocateProjectScopedSkills(3)
    assert.equal(relocated.length, 1)
    assert.equal(relocated[0].dir, 'proj3--review-specific')

    // 3. Kernel skill rules & "/" filter.
    const kernel = new OpenCodeKernelService({ profileDir, hubSkillsDir, projectLearnedSkillsDir: projectSkillsRoot, hubSkillsDir: path.join(root, 'hub-skills') })
    kernel.sessionProjectLookup = id => ({ ses_p1: 1, ses_p2: 2 })[id] || null
    kernel.sessionProjects.set('ses_p1', 1)
    kernel.sessionProjects.set('ses_p2', 2)
    kernel.hubSessions.add('ses_hub')

    const pluginSkillDir = path.join(root, 'plugin-skill')
    fs.mkdirSync(pluginSkillDir, { recursive: true })
    const visibleSkillFile = path.join(pluginSkillDir, 'SKILL.md')
    fs.writeFileSync(visibleSkillFile, '---\nname: plugin-x\ndescription: x\n---\nbody')
    const hiddenSkillDir = path.join(root, 'hidden-skill')
    fs.mkdirSync(hiddenSkillDir, { recursive: true })
    const hiddenSkillFile = path.join(hiddenSkillDir, 'SKILL.md')
    fs.writeFileSync(hiddenSkillFile, '---\nname: hidden-global\ndescription: x\nmetadata:\n  opencode/autoinvoke: false\n---\nbody')

    const projectSpecificIds = { 'proj1--alpha': 1, 'proj2--beta': 2 }
    kernel.hubSkillProvider = () => ({
      allHubIds: ['hub-market-skill'],
      allHubLearnIds: ['hub-learned-skill'],
      allowedIds: ['kimi-ppt', 'hub-market-skill', 'hub-learned-skill', 'pptx'],
      pluginIds: ['kimi-ppt'],
      projectSpecificIds
    })

    const rulesP1 = kernel.skillRulesForSession('ses_p1', false)
    const findRule = (rules, resource) => [...rules].reverse().find(r => r.action === 'skill' && (r.resource === resource || r.resource === '*'))
    assert.equal(findRule(rulesP1, 'proj1--alpha').effect, 'allow', '项目1可加载本项目专属技能')
    assert.equal(findRule(rulesP1, 'proj2--beta').effect, 'deny', '项目1不可加载项目2专属技能')
    assert.equal(findRule(rulesP1, 'hub-market-skill').effect, 'deny', '项目1不可加载主页市场技能')
    assert.equal(findRule(rulesP1, 'kimi-ppt').effect, 'deny', '项目1不可加载主页插件技能')
    assert.equal(findRule(rulesP1, 'shared-skill')?.effect || 'allow', 'allow', '项目全局学习技能在项目1默认可加载')

    const rulesHub = kernel.skillRulesForSession('ses_hub', true)
    assert.equal(findRule(rulesHub, 'kimi-ppt').effect, 'allow', '主页可加载插件技能')
    assert.equal(findRule(rulesHub, 'proj1--alpha').effect, 'deny', '主页不可加载项目专属技能')
    assert.equal(findRule(rulesHub, 'shared-skill').effect, 'deny', '主页不可加载项目全局学习技能')

    const rows = [
      { id: 'proj1--alpha', name: 'proj1--alpha', path: visibleSkillFile },
      { id: 'proj2--beta', name: 'proj2--beta', path: visibleSkillFile },
      { id: 'shared-skill', name: 'shared-skill', path: visibleSkillFile },
      { id: 'hub-market-skill', name: 'hub-market-skill', path: visibleSkillFile },
      { id: 'kimi-ppt', name: 'kimi-ppt', path: visibleSkillFile },
      { id: 'hidden-global', name: 'hidden-global', path: hiddenSkillFile },
      { id: 'pptx', name: 'pptx', path: visibleSkillFile }
    ]
    const slashP2 = kernel.filterSkillRowsForSession('ses_p2', rows).map(r => r.id)
    assert.ok(!slashP2.includes('proj1--alpha'), '项目2的 / 菜单看不到项目1专属技能')
    const slashP1 = kernel.filterSkillRowsForSession('ses_p1', rows).map(r => r.id)
    assert.ok(slashP1.includes('proj1--alpha') && slashP1.includes('shared-skill') && slashP1.includes('pptx'))
    assert.ok(!slashP1.includes('proj2--beta') && !slashP1.includes('hub-market-skill') && !slashP1.includes('kimi-ppt') && !slashP1.includes('hidden-global'), `/ 列表不含他项目专属/主页技能/隐藏技能: ${slashP1}`)
    const slashHub = kernel.filterSkillRowsForSession('ses_hub', rows).map(r => r.id)
    assert.deepEqual(slashHub.sort(), ['hub-market-skill', 'kimi-ppt', 'pptx'].sort())

    // 4. submitPrompt plugin block carries skillIds/MCP names and is stripped from user-visible message text.
    const sent = []
    kernel.origin = 'http://127.0.0.1:9'
    kernel.sessionCache.set('ses_p1', { id: 'ses_p1', cwd: root, metadata: {} })
    kernel.apiData = async (method, endpoint, opts = {}) => {
      if (method === 'POST' && endpoint.endsWith('/prompt')) { sent.push(opts.body); return { id: opts.body.id || 'msg_test_1', time: { created: Date.now() } } }
      if (endpoint.includes('/instructions')) return {}
      return {}
    }
    kernel.expandMentions = async () => {}
    kernel.switchModelForPrompt = async () => {}
    kernel.hubPluginPreparer = async () => ({ packageName: 'kimi-ppt', label: 'PPT', skillIds: ['kimi-ppt'], mcpServers: ['kimi-ppt'] })
    await kernel.submitPrompt('ses_p1', { text: '帮我做一份期权汇报 PPT', plugin: { packageName: 'kimi-ppt', label: 'PPT' }, promptId: 'msg_plugin_test_1' })
    assert.equal(sent.length, 1)
    assert.match(sent[0].text, /<bongproject_plugin>[\s\S]*kimi-ppt[\s\S]*<\/bongproject_plugin>/)
    assert.match(sent[0].text, /帮我做一份期权汇报 PPT/)
    const { stripAttachmentContext } = require('../electron/services/opencode-kernel-service')
    assert.equal(stripAttachmentContext(sent[0].text), '帮我做一份期权汇报 PPT')

    console.log('project-skills check passed')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

main().catch(err => { console.error(err); process.exit(1) })
