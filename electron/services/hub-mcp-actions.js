const fs = require('node:fs')
const path = require('node:path')

const SAFE_ID = /^[a-z0-9][a-z0-9._-]*$/i

function safeSkillTarget(root, id) {
  const dir = String(id || '').trim()
  if (!dir || !SAFE_ID.test(dir)) throw new Error('无效的技能 id')
  const full = path.join(root, dir)
  if (path.dirname(full) !== root) throw new Error('无效的技能路径')
  if (!fs.existsSync(path.join(full, 'SKILL.md'))) throw new Error(`找不到技能「${dir}」`)
  return full
}

function updateSkillMarkdown(raw, { description, content }) {
  const match = String(raw || '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  let fm = match ? match[1] : ''
  let body = match ? match[2] : String(raw || '')
  if (typeof description === 'string') {
    const esc = JSON.stringify(description)
    if (/^description:\s*.*$/m.test(fm)) fm = fm.replace(/^description:\s*.*$/m, `description: ${esc}`)
    else fm = `${fm ? fm.trimEnd() + '\n' : ''}description: ${esc}`
  }
  if (typeof content === 'string') {
    const c = content.trim()
    body = c.startsWith('---') ? c : `${c}\n`
    if (body.startsWith('---')) return `${body.endsWith('\n') ? body : `${body}\n`}`
  }
  return `---\n${fm.trim()}\n---\n\n${body.replace(/^\n+/, '')}`
}

// 供主进程桥接调用：主页 AI 专属 MCP 的全部动作都映射到主进程里的实时服务。
// 绝不读写 BongMaster 库；技能/插件/连接器/工具集改动都只作用于大总管 workspace / hub 目录。
function createHubBridgeHandler({ getHubCapabilities, getLearning, emitChange = () => {} }) {
  const svc = () => {
    const s = getHubCapabilities()
    if (!s) throw new Error('主页 AI 工具服务尚未就绪')
    return s
  }
  const learning = () => {
    const l = getLearning()
    if (!l) throw new Error('学习服务尚未就绪')
    return l
  }

  const actions = {
    hub_overview: {
      run: async () => {
        const h = svc()
        const [plugins, mcps, toolsets] = await Promise.all([h.pluginsOverview(), h.mcpsOverview(), Promise.resolve(h.toolsetsOverview())])
        const info = learning().info({ hub: true })
        const counts = h.libraryItems({ limit: 1 }).counts
        const profile = h.aiProfile()
        return {
          plugins: plugins.plugins,
          connectors: mcps.servers,
          toolsets: toolsets.groups,
          skills: { learnedCount: info.learned?.length || 0, learned: (info.learned || []).map(s => ({ dir: s.dir, name: s.name, description: s.description })) },
          learningEnabled: info.enabled,
          libraryCounts: counts,
          aiProfile: profile.stats
        }
      }
    },

    hub_plugin_list: { run: async ({ marketQuery = '' } = {}) => {
      const h = svc()
      const out = await h.pluginsOverview()
      if (marketQuery) out.market = (await h.pluginsMarket({ query: String(marketQuery).slice(0, 100) })).rows.slice(0, 20)
      return out
    } },
    hub_plugin_install: { write: true, domain: 'plugins', timeoutMs: 100000, run: async ({ spec } = {}) => {
      const r = await svc().installPlugin(String(spec || ''))
      await svc().refreshPluginSkillIds().catch(() => [])
      return r
    } },
    hub_plugin_uninstall: { write: true, domain: 'plugins', timeoutMs: 80000, run: async ({ packageName } = {}) => {
      const r = await svc().removePlugin(String(packageName || ''))
      await svc().refreshPluginSkillIds().catch(() => [])
      return r
    } },
    hub_plugin_set_enabled: { write: true, domain: 'plugins', timeoutMs: 80000, run: async ({ packageName, enabled } = {}) => {
      const r = await svc().setPluginEnabled({ packageName: String(packageName || ''), enabled: Boolean(enabled) })
      await svc().refreshPluginSkillIds().catch(() => [])
      return r
    } },
    hub_plugin_repair: { write: true, domain: 'plugins', timeoutMs: 120000, run: async ({ packageName } = {}) => svc().repairPlugin({ packageName: String(packageName || '') }) },
    hub_plugin_set_icon: { write: true, domain: 'plugins', run: async ({ packageName, icon } = {}) => svc().setPluginIcon({ packageName, icon }) },

    hub_skill_list: { run: async () => ({ skills: svc().listSkills() }) },
    hub_skill_market: { run: async ({ query = '', limit = 30 } = {}) => {
      const cat = await svc().skillsCatalog({ refresh: false })
      const needle = String(query || '').trim().toLowerCase()
      const rows = (Array.isArray(cat.rows) ? cat.rows : []).filter(row => {
        if (!needle) return true
        const hay = `${row.id || ''} ${row.name || ''} ${row.description || ''} ${row.title || ''} ${(row.category || '')} ${(Array.isArray(row.tags) ? row.tags.join(' ') : '')}`.toLowerCase()
        return needle.split(/\s+/).every(part => hay.includes(part))
      })
      return { total: rows.length, items: rows.slice(0, Math.min(80, Math.max(1, Number(limit) || 30))).map(r => ({ id: r.id, name: r.name, title: r.title || '', description: r.description || '', category: r.category || '', source: r.source || '' })) }
    } },
    hub_skill_install: { write: true, domain: 'skills', timeoutMs: 120000, run: async ({ skillId } = {}) => {
      const needle = String(skillId || '').trim()
      const cat = await svc().skillsCatalog({ refresh: false })
      const row = (cat.rows || []).find(r => r.id === needle || r.name === needle)
      if (!row) throw new Error(`技能市场里没有找到「${needle}」，请先用 hub_skill_market 搜索确认 id`)
      return svc().installSkill(row)
    } },
    hub_skill_set_enabled: { write: true, domain: 'skills', run: async ({ id, kind = 'hub', enabled } = {}) => {
      const r = await svc().setSkillEnabled(String(id || ''), Boolean(enabled), kind === 'learning' ? 'learning' : 'hub')
      await svc().refreshPluginSkillIds().catch(() => [])
      return r
    } },
    hub_skill_delete: { write: true, domain: 'skills', timeoutMs: 90000, run: async ({ id, kind = 'hub' } = {}) => svc().deleteSkill(String(id || ''), kind === 'learning' ? 'learning' : 'hub') },
    hub_skill_edit: { write: true, domain: 'skills', run: async ({ id, kind = 'hub', description, content } = {}) => {
      const h = svc()
      const root = kind === 'learning' ? h.hubLearningDir() : h.skillsDir
      if (!root) throw new Error('技能目录不可用')
      const dir = safeSkillTarget(root, id)
      if (description === undefined && content === undefined) throw new Error('至少提供 description 或 content 一项')
      const file = path.join(dir, 'SKILL.md')
      fs.writeFileSync(file, updateSkillMarkdown(fs.readFileSync(file, 'utf8'), { description, content }), 'utf8')
      await h.refreshSkillRuntime().catch(() => {})
      return { ok: true, id: String(id), kind }
    } },

    hub_connector_list: { run: async () => svc().mcpsOverview() },
    hub_connector_save: { write: true, domain: 'connectors', run: async args => {
      const input = { ...args }
      if (input.headers && typeof input.headers !== 'object') delete input.headers
      if (input.environment && typeof input.environment !== 'object') delete input.environment
      return svc().saveMcp(input)
    } },
    hub_connector_remove: { write: true, domain: 'connectors', run: async ({ name } = {}) => svc().removeMcp(String(name || '')) },
    hub_connector_set_enabled: { write: true, domain: 'connectors', run: async ({ name, enabled } = {}) => svc().toggleMcp({ name: String(name || ''), enabled: Boolean(enabled) }) },

    hub_toolset_list: { run: async () => svc().toolsetsOverview() },
    hub_toolset_set_permission: { write: true, domain: 'toolsets', run: async ({ id, effect } = {}) => svc().setToolsetPermission({ id: String(id || ''), effect: String(effect || '') }) },

    hub_learning_set_enabled: { write: true, domain: 'learning', run: async ({ enabled } = {}) => {
      const info = learning().setEnabled(Boolean(enabled), { hub: true })
      return { enabled: info.enabled }
    } },
    hub_skill_consolidate: { write: true, domain: 'learning', timeoutMs: 200000, run: async ({ full = false } = {}) => learning().consolidate({ full: Boolean(full), hub: true }) },
    hub_memory_update: { write: true, domain: 'learning', run: async ({ target = 'user', mode = 'set', content = '' } = {}) => {
      const l = learning()
      const root = l.hubSkillsDir
      if (!root) throw new Error('主页记忆目录不可用')
      const t = ['user', 'memory', 'all'].includes(target) ? target : 'user'
      const m = ['set', 'append', 'clear'].includes(mode) ? mode : 'set'
      if (m === 'clear' || t === 'all') {
        if (m === 'clear') return { memory: l.clearMemory(t, { hub: true }) }
      }
      const dir = path.join(root, '.learning')
      fs.mkdirSync(dir, { recursive: true })
      const targets = t === 'all' ? ['user', 'memory'] : [t]
      for (const key of targets) {
        const file = path.join(dir, key === 'user' ? 'USER.md' : 'MEMORY.md')
        const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
        const next = m === 'append' ? `${prev.replace(/\s*$/, '')}\n${String(content || '').trim()}\n` : `${String(content || '').trim()}\n`
        fs.writeFileSync(file, next, 'utf8')
      }
      return { ok: true, memory: l.readMemory(root) }
    } },

    hub_library_list: { run: async args => svc().libraryItems(args || {}) },
    hub_library_set_hidden: { write: true, domain: 'library', run: async ({ paths, hidden = true } = {}) => svc().librarySetHidden({ paths, hidden }) },
    hub_library_delete_file: { write: true, domain: 'library', run: async ({ path: filePath } = {}) => svc().libraryDeleteFile(filePath) },

    hub_ai_profile: { run: async () => svc().aiProfile() }
  }

  return async function handleHubBridgeRequest({ action, args } = {}) {
    const spec = actions[String(action || '')]
    if (!spec) throw new Error(`不支持的主页工具动作：${action}`)
    const result = await spec.run(args || {})
    if (spec.write) emitChange(spec.domain || 'hub-tools')
    return result
  }
}

module.exports = { createHubBridgeHandler }
