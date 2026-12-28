const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFile } = require('node:child_process')
const { fileURLToPath } = require('node:url')
const { parseFrontmatter } = require('./learning-service')

const SKILLS_CATALOG_URL = 'https://nousresearch.github.io/hermes-agent/docs/api/skills.json'
const CATALOG_TTL_MS = 30 * 60_000
const MARKET_TTL_MS = 10 * 60_000
const MAX_SKILL_FILES = 60
const MAX_FILE_BYTES = 8 * 1024 * 1024
const BUILTIN_MCP = new Set(['bongproject', 'magic-scraper'])
const PLUGIN_ICON_PRESETS = new Set(['pdf', 'excel', 'word', 'ppt', 'outlook', 'wps', 'generic'])
const SKILL_SLUG = /^[a-z0-9][a-z0-9._-]*$/

// OpenCode 2.6.7 内置工具真实 action：shell / edit / write / read / glob / grep / webfetch / websearch / subagent / question（其余走 skill 权限规则）。
const TOOLSET_GROUPS = [
  { id: 'shell', label: '终端命令', description: '在本机执行 shell 命令与脚本（shell 工具）。', actions: ['shell'], icon: 'terminal' },
  { id: 'edit', label: '文件修改', description: '创建、修改、替换文件内容（edit / write）。', actions: ['edit', 'write'], icon: 'edit' },
  { id: 'read', label: '文件读取', description: '读取本地文件内容（read）。', actions: ['read'], icon: 'file' },
  { id: 'search', label: '代码检索', description: '按文件名与正则搜索仓库（glob / grep）。', actions: ['glob', 'grep'], icon: 'search' },
  { id: 'webfetch', label: '网页抓取', description: '读取网页正文、接口 JSON 与在线文档。', actions: ['webfetch'], icon: 'globe' },
  { id: 'websearch', label: '联网搜索', description: '使用搜索引擎查找实时资料与来源。', actions: ['websearch'], icon: 'spark' },
  { id: 'task', label: '子任务委派', description: '把独立子任务交给子代理并行处理（subagent）。', actions: ['subagent'], icon: 'agent' },
  { id: 'question', label: '主动提问', description: '信息不足时向你弹出选项或追问确认。', actions: ['question'], icon: 'question' }
]

function slugifySkillName(value, fallback = 'skill') {
  const raw = String(value || '').trim().toLowerCase()
    .replace(/^[a-z]+:/, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
  const cleaned = raw || String(fallback || 'skill').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '')
  return SKILL_SLUG.test(cleaned) ? cleaned : `skill-${crypto.createHash('sha1').update(String(value || fallback)).digest('hex').slice(0, 8)}`
}

function readSkillFrontmatter(skillFile) {
  let text = ''
  try {
    const fd = fs.openSync(skillFile, 'r')
    try {
      const buffer = Buffer.alloc(16384)
      const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0)
      text = buffer.slice(0, bytes).toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch { return { name: '', description: '' } }
  const meta = parseFrontmatter(text)
  const unquote = value => {
    const s = String(value || '').trim()
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      try { return s.startsWith('"') ? JSON.parse(s) : s.slice(1, -1) } catch { return s.slice(1, -1) }
    }
    return s
  }
  return { name: unquote(meta.name), description: unquote(meta.description) }
}

function writeSkillFrontmatterFields(raw, { name, description }) {
  const text = String(raw || '')
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)
  const safeDesc = String(description || '通用技能').replace(/\s+/g, ' ').trim().slice(0, 900) || '通用技能'
  const descYaml = JSON.stringify(safeDesc)
  if (!match) {
    return `---\nname: ${name}\ndescription: ${descYaml}\n---\n\n${text.trimStart()}`
  }
  const lines = match[1].split(/\r?\n/)
  const out = []
  let sawName = false
  let sawDesc = false
  for (const line of lines) {
    if (/^name\s*:/.test(line)) {
      out.push(`name: ${name}`)
      sawName = true
    } else if (/^description\s*:/.test(line)) {
      out.push(`description: ${descYaml}`)
      sawDesc = true
    } else {
      out.push(line)
    }
  }
  if (!sawName) out.unshift(`name: ${name}`)
  if (!sawDesc) out.push(`description: ${descYaml}`)
  return `---\n${out.join('\n')}\n---\n\n${text.slice(match[0].length).replace(/^\r?\n+/, '')}`
}

function copySkillDirectory(srcDir, dstDir) {
  fs.cpSync(srcDir, dstDir, {
    recursive: true,
    dereference: true,
    force: true,
    filter: source => {
      const base = path.basename(source)
      if (base === '.git' || base === '.DS_Store' || base === '__pycache__' || base === 'node_modules') return false
      return true
    }
  })
}

async function mapLimit(items, limit, worker) {
  const list = Array.from(items)
  const results = new Array(list.length)
  let index = 0
  const runners = Array.from({ length: Math.min(limit, list.length || 1) }, async () => {
    while (index < list.length) {
      const current = index++
      results[current] = await worker(list[current], current)
    }
  })
  await Promise.all(runners)
  return results
}

function pluginEntryPackage(entry) {
  if (typeof entry === 'string') return entry
  if (entry && typeof entry === 'object') return String(entry.package || '')
  return ''
}

function pluginBaseName(spec) {
  let value = String(spec || '').trim()
  if (value.startsWith('-')) value = value.slice(1)
  if (value.startsWith('@')) {
    const at = value.indexOf('@', value.indexOf('/') + 1)
    return at > 0 ? value.slice(0, at) : value
  }
  const at = value.indexOf('@')
  return at > 0 ? value.slice(0, at) : value
}

function localPluginDirFromSpec(spec) {
  const raw = String(spec || '').trim().replace(/^-/, '')
  try {
    if (raw.startsWith('file://')) {
      const p = fileURLToPath(raw)
      return fs.existsSync(p) && fs.statSync(p).isFile() ? path.dirname(p) : p
    }
    if (path.isAbsolute(raw)) {
      return fs.existsSync(raw) && fs.statSync(raw).isFile() ? path.dirname(raw) : raw
    }
  } catch { /* ignore */ }
  return ''
}

function pluginBaseFor(spec, dir, pkg) {
  const raw = String(spec || '').trim().replace(/^-/, '')
  if (path.isAbsolute(raw) || raw.startsWith('file://')) {
    const name = String(pkg?.name || '').trim()
    if (name) return name
    const localDir = dir || localPluginDirFromSpec(raw)
    if (localDir) return path.basename(localDir)
    return path.basename(raw).replace(/\.(mjs|cjs|js|ts)$/, '')
  }
  return pluginBaseName(spec)
}

function matchesPluginEntry(entrySpec, base, rawSpec) {
  const clean = pluginEntryPackage(entrySpec).replace(/^-/, '')
  if (!clean) return false
  if (rawSpec && (clean === rawSpec || entrySpec === rawSpec)) return true
  if (pluginBaseName(entrySpec) === base) return true
  if (path.isAbsolute(clean) || clean.startsWith('file://')) return pluginBaseFor(entrySpec, '', {}) === base
  return false
}

function mcpConfigFromRow(cfg = {}) {
  const type = cfg.type === 'remote' || cfg.url ? 'remote' : 'local'
  if (type === 'remote') {
    return {
      type: 'remote',
      url: String(cfg.url || ''),
      enabled: cfg.enabled !== false && cfg.disabled !== true,
      ...(cfg.headers && typeof cfg.headers === 'object' && Object.keys(cfg.headers).length ? { headers: { ...cfg.headers } } : {})
    }
  }
  return {
    type: 'local',
    command: Array.isArray(cfg.command) ? cfg.command.map(String) : String(cfg.command || '').split(/\s+/).filter(Boolean),
    enabled: cfg.enabled !== false && cfg.disabled !== true,
    ...(cfg.environment && typeof cfg.environment === 'object' && Object.keys(cfg.environment).length ? { environment: { ...cfg.environment } } : {})
  }
}

function lobeHubToSkillMarkdown(agentData, fallbackName, fallbackDesc) {
  const meta = agentData?.meta || agentData || {}
  const identifier = fallbackName || agentData?.identifier || 'lobehub-agent'
  const title = String(meta.title || identifier).replace(/\s+/g, ' ').trim()
  const description = String(meta.description || fallbackDesc || `${title} 专用技能`).replace(/\s+/g, ' ').trim().slice(0, 600)
  const systemRole = String(agentData?.config?.systemRole || '').trim() || '(No system role defined)'
  return `---\nname: ${identifier}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${title}\n\n${description}\n\n## Instructions\n\n${systemRole}\n`
}

function parseGitHubIdentifier(identifier, entry = {}) {
  const id = String(identifier || '').trim()
  if (entry.repo && typeof entry.repo === 'string' && /^[^/\s]+\/[^/\s]+$/.test(entry.repo) && entry.subdir !== undefined) {
    return { owner: entry.repo.split('/')[0], repo: entry.repo.split('/')[1], subdir: String(entry.subdir || '').replace(/^\/+|\/+$/g, '') }
  }
  if (/^https?:\/\//i.test(id)) {
    try {
      const url = new URL(id)
      if (url.hostname === 'github.com' || url.hostname === 'raw.githubusercontent.com') {
        const parts = url.pathname.split('/').filter(Boolean)
        if (parts.length >= 2) {
          const owner = parts[0]
          let repo = parts[1]
          if (repo.endsWith('.git')) repo = repo.slice(0, -4)
          let rest = parts.slice(2)
          if (parts[2] === 'tree' || parts[2] === 'blob') rest = parts.slice(4)
          return { owner, repo, subdir: rest.join('/').replace(/\/SKILL\.md$/i, '') }
        }
      }
    } catch { /* fall through */ }
  }
  const parts = id.split('/').filter(Boolean)
  if (parts.length < 2) return null
  const owner = parts[0]
  const repo = parts[1]
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null
  if (['lobehub', 'browse-sh', 'clawhub', 'official'].includes(owner.toLowerCase())) return null
  return { owner, repo, subdir: parts.slice(2).join('/') }
}

class HubCapabilitiesService {
  constructor(options = {}) {
    this.kernel = options.kernel
    this.learningService = options.learningService || null
    this.tokenUsageProvider = typeof options.tokenUsage === 'function' ? options.tokenUsage : null
    this.userData = options.userData
    this.home = options.home || process.env.HOME || '/'
    this.rootDir = path.join(this.userData, 'hub-ai')
    this.skillsDir = path.join(this.rootDir, 'skills')
    this.workspaceDir = path.join(this.rootDir, 'workspace')
    this.statePath = path.join(this.rootDir, 'skills-state.json')
    this.catalogCachePath = path.join(this.rootDir, 'skills-catalog-cache.json')
    this.state = this.loadState()
    this.skillsCatalogCache = null
    this.skillsCatalogAt = 0
    this.pluginMarketCache = new Map()
    this.githubMetaCache = new Map()
    this.githubTreeCache = new Map()
    this.browseCatalogCache = null
    this.mcpConnectInflight = new Map()
    this.mountedMcpSpecCache = new Map()
    this.pluginReloadState = { timer: null, running: false, waiters: [], lastIssuedAt: 0 }
    this.officeEnvDidInstall = false
    this.ensureDirs()
  }

  ensureDirs() {
    fs.mkdirSync(this.skillsDir, { recursive: true })
    fs.mkdirSync(this.workspaceDir, { recursive: true })
  }

  loadState() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'))
      return {
        disabled: Array.isArray(parsed.disabled) ? parsed.disabled.map(String) : [],
        sources: parsed.sources && typeof parsed.sources === 'object' ? parsed.sources : {},
        toolsets: parsed.toolsets && typeof parsed.toolsets === 'object' ? parsed.toolsets : {},
        hubBuiltinMcp: parsed.hubBuiltinMcp && typeof parsed.hubBuiltinMcp === 'object' ? parsed.hubBuiltinMcp : {},
        pluginSkillIds: Array.isArray(parsed.pluginSkillIds) ? parsed.pluginSkillIds.map(String) : [],
        pluginIcons: parsed.pluginIcons && typeof parsed.pluginIcons === 'object' && !Array.isArray(parsed.pluginIcons) ? { ...parsed.pluginIcons } : {}
      }
    } catch {
      return { disabled: [], sources: {}, toolsets: {}, hubBuiltinMcp: {}, pluginSkillIds: [], pluginIcons: {} }
    }
  }

  hubConfigPath() {
    return path.join(this.workspaceDir, 'opencode.json')
  }

  readHubConfig() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.hubConfigPath(), 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch { /* create default hub location config */ }
    return { $schema: 'https://opencode.ai/config.json' }
  }

  writeHubConfig(config) {
    fs.mkdirSync(this.workspaceDir, { recursive: true })
    const next = { $schema: 'https://opencode.ai/config.json', ...(config || {}) }
    const tmp = `${this.hubConfigPath()}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    fs.renameSync(tmp, this.hubConfigPath())
    return next
  }

  hubMcpEntries(config = this.readHubConfig()) {
    const mcp = config.mcp && typeof config.mcp === 'object' && !Array.isArray(config.mcp) ? config.mcp : {}
    const merged = new Map()
    for (const [name, cfg] of Object.entries(mcp)) {
      if (name === 'servers' || name === 'timeout') continue
      if (cfg && typeof cfg === 'object') merged.set(name, cfg)
    }
    if (mcp.servers && typeof mcp.servers === 'object' && !Array.isArray(mcp.servers)) {
      for (const [name, cfg] of Object.entries(mcp.servers)) if (cfg && typeof cfg === 'object') merged.set(name, cfg)
    }
    return merged
  }

  writeHubMcpEntries(entriesMap) {
    const config = this.readHubConfig()
    const servers = {}
    for (const [name, cfg] of entriesMap) servers[name] = cfg
    if (Object.keys(servers).length || config.mcp) {
      config.mcp = { ...(config.mcp?.timeout ? { timeout: config.mcp.timeout } : {}), servers }
      if (!Object.keys(servers).length) delete config.mcp
    }
    this.writeHubConfig(config)
  }

  // 只作用于大总管会话的权限规则（会话级 permissions，绝不写入全局 opencode.json）。
  toolsetRules() {
    const out = []
    for (const [action, effect] of Object.entries(this.state.toolsets || {})) {
      if (!action || !['allow', 'ask', 'deny'].includes(effect)) continue
      out.push({ action: String(action), resource: '*', effect })
    }
    for (const [name, enabled] of Object.entries(this.state.hubBuiltinMcp || {})) {
      if (enabled === false && BUILTIN_MCP.has(name)) {
        out.push({ action: `${String(name).replace(/[^a-zA-Z0-9_-]/g, '_')}_*`, resource: '*', effect: 'deny' })
      }
    }
    return out
  }

  saveState() {
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true })
      const tmp = `${this.statePath}.tmp`
      fs.writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8')
      fs.renameSync(tmp, this.statePath)
    } catch { /* state persistence best effort */ }
  }

  listHubSkillFolders() {
    const out = []
    let entries = []
    try { entries = fs.readdirSync(this.skillsDir, { withFileTypes: true }) } catch { return out }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const dir = path.join(this.skillsDir, entry.name)
      let isDir = entry.isDirectory()
      if (entry.isSymbolicLink()) {
        try { isDir = fs.statSync(dir).isDirectory() } catch { isDir = false }
      }
      if (!isDir) continue
      const skillFile = path.join(dir, 'SKILL.md')
      if (!fs.existsSync(skillFile)) continue
      const meta = readSkillFrontmatter(skillFile)
      let mtime = 0
      try { mtime = fs.statSync(skillFile).mtimeMs } catch { /* ignore */ }
      out.push({ id: entry.name, dir, skillFile, mtime, name: meta.name || entry.name, description: meta.description || '' })
    }
    return out.sort((a, b) => a.id.localeCompare(b.id))
  }

  // 技能与工具页展示与删除的是「主页大总管学到的技能」；项目学到的技能在 profile/config/opencode/skill，不在这里列出。
  hubLearningDir() {
    return this.learningService?.hubSkillsDir || ''
  }

  listLearnedSkillFolders() {
    const root = this.hubLearningDir()
    if (!root || !fs.existsSync(root)) return []
    const out = []
    let entries = []
    try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return out }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || !entry.isDirectory()) continue
      const dir = path.join(root, entry.name)
      const skillFile = path.join(dir, 'SKILL.md')
      if (!fs.existsSync(skillFile)) continue
      const meta = readSkillFrontmatter(skillFile)
      out.push({ id: entry.name, dir, skillFile, name: meta.name || entry.name, description: meta.description || '' })
    }
    return out.sort((a, b) => a.id.localeCompare(b.id))
  }

  scanSkillIdsFast(rootDir) {
    if (!rootDir || !fs.existsSync(rootDir)) return []
    try {
      return fs.readdirSync(rootDir, { withFileTypes: true })
        .filter(entry => {
          if (entry.name.startsWith('.')) return false
          const dir = path.join(rootDir, entry.name)
          if (!entry.isDirectory() && !entry.isSymbolicLink()) return false
          return fs.existsSync(path.join(dir, 'SKILL.md'))
        })
        .map(entry => entry.name)
    } catch { return [] }
  }

  skillRuleSets() {
    const allHubIds = this.scanSkillIdsFast(this.skillsDir)
    const allHubLearnIds = this.scanSkillIdsFast(this.hubLearningDir())
    const disabled = new Set(this.state.disabled)
    const enabledHubIds = allHubIds.filter(id => !disabled.has(id))
    const enabledLearnIds = allHubLearnIds.filter(id => !disabled.has(`learn:${id}`))
    const bundled = this.scanSkillIdsFast(this.kernel?.bundledSkillsDir?.())
    // 插件通过 ctx.skill 注册的技能不在本地 skill 文件夹里，必须放进 hub 白名单，否则会被 skill:* deny 拦死。
    const pluginIds = Array.isArray(this.state.pluginSkillIds) ? this.state.pluginSkillIds.map(String).filter(Boolean) : []
    const allowedIds = [...new Set([...enabledHubIds, ...enabledLearnIds, ...bundled, ...pluginIds, 'opencode', 'report'])]
    const projectSpecificIds = {}
    const specificRoot = this.learningService?.projectSkillsRoot || ''
    if (specificRoot) {
      try {
        for (const entry of fs.readdirSync(specificRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith('.')) continue
          const m = entry.name.match(/^proj(\d+)--.+$/)
          if (m) projectSpecificIds[entry.name] = Number(m[1])
        }
      } catch { /* root not created yet */ }
    }
    return { allHubIds, allHubLearnIds, allowedIds, pluginIds, projectSpecificIds }
  }

  listSkills() {
    const disabled = new Set(this.state.disabled)
    const sources = this.state.sources || {}
    const hub = this.listHubSkillFolders().map(row => {
      const src = sources[row.id] || {}
      const origin = src.origin || 'custom'
      return {
        id: row.id,
        kind: 'hub',
        name: row.id,
        title: row.name !== row.id ? row.name : '',
        description: row.description,
        enabled: !disabled.has(row.id),
        origin,
        originLabel: origin === 'hermes' ? 'Hermes' : origin === 'market' ? (src.source || '市场') : origin === 'hub-learn' ? '学习' : '自定义',
        sourceName: src.source || '',
        identifier: src.identifier || '',
        updatedAt: row.mtime || 0,
        dir: row.dir
      }
    })
    const learned = this.listLearnedSkillFolders().map(row => ({
      id: row.id,
      kind: 'learning',
      name: row.id,
      description: row.description,
      enabled: !disabled.has(`learn:${row.id}`),
      origin: 'learning',
      originLabel: '学习沉淀',
      sourceName: 'Learning',
      updatedAt: 0,
      dir: row.dir
    }))
    return [...learned, ...hub].sort((a, b) => (Number(b.enabled) - Number(a.enabled)) || a.name.localeCompare(b.name))
  }

  async refreshSkillRuntime() {
    // 技能文件由 OpenCode 文件监听自动重扫；开关/增删只需刷新大总管会话 skill 权限，绝不 location/reload（会重启全部 MCP）。
    if (this.kernel?.reapplyHubToolsetPermissions) await this.kernel.reapplyHubToolsetPermissions().catch(() => {})
  }

  async setSkillEnabled(id, enabled, kind = 'hub') {
    const key = kind === 'learning' ? `learn:${id}` : id
    const next = new Set(this.state.disabled)
    if (enabled) next.delete(key)
    else next.add(key)
    this.state.disabled = [...next]
    this.saveState()
    await this.refreshSkillRuntime()
    return { ok: true, id, enabled: Boolean(enabled) }
  }

  async deleteSkill(id, kind = 'hub') {
    const targetId = String(id || '')
    if (!targetId || targetId.startsWith('.') || !SKILL_SLUG.test(targetId)) throw new Error('无效的技能名称')
    if (kind === 'learning') {
      const root = this.hubLearningDir()
      const target = root ? path.join(root, targetId) : ''
      if (!root || path.dirname(target) !== root) throw new Error('无效的技能路径')
      if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true })
      this.state.disabled = this.state.disabled.filter(item => item !== `learn:${targetId}`)
      const srcKey = `learn:${targetId}`
      if (this.state.sources[srcKey]?.origin === 'hermes-learned') {
        this.state.sources[srcKey] = { ...this.state.sources[srcKey], deleted: true }
      }
      this.saveState()
      await this.refreshSkillRuntime()
      return { ok: true }
    }
    const dir = path.join(this.skillsDir, targetId)
    if (path.dirname(dir) !== this.skillsDir) throw new Error('无效的技能路径')
    fs.rmSync(dir, { recursive: true, force: true })
    delete this.state.sources[targetId]
    this.state.disabled = this.state.disabled.filter(item => item !== targetId)
    this.saveState()
    await this.refreshSkillRuntime()
    return { ok: true }
  }

  findHermesSkillDirs() {
    const root = path.join(this.home, '.hermes', 'skills')
    const found = []
    const visitedReal = new Set()
    const walk = (dir, depth) => {
      if (depth > 7) return
      let real = ''
      try { real = fs.realpathSync(dir) } catch { return }
      if (visitedReal.has(real)) return
      visitedReal.add(real)
      let entries = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      const hasSkillMd = entries.some(entry => entry.name === 'SKILL.md' && entry.isFile())
      if (hasSkillMd) {
        found.push(dir)
        return
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue
        const full = path.join(dir, entry.name)
        let isDir = entry.isDirectory()
        if (entry.isSymbolicLink()) {
          try { isDir = fs.statSync(full).isDirectory() } catch { isDir = false }
        }
        if (isDir) walk(full, depth + 1)
      }
    }
    if (fs.existsSync(root)) walk(root, 0)
    return found
  }

  importHermesSkills({ force = false } = {}) {
    const dirs = this.findHermesSkillDirs()
    const existingBySource = new Map()
    const learnedSourceDirs = new Set()
    for (const [id, info] of Object.entries(this.state.sources)) {
      if (info?.origin === 'hermes' && info.sourceDir) existingBySource.set(info.sourceDir, id)
      if (info?.origin === 'hermes-learned' && info.sourceDir) learnedSourceDirs.add(info.sourceDir)
    }
    const usedIds = new Set(this.listHubSkillFolders().map(row => row.id))
    let added = 0
    let updated = 0
    let skipped = 0
    let failed = 0

    for (const srcDir of dirs) {
      try {
        // 属于 Hermes 学习技能的源目录已在大总管学习库（或已被用户删除墓碑记录），不再搬回普通 Hermes 目录。
        if (learnedSourceDirs.has(srcDir) && !force) { skipped += 1; continue }
        const meta = readSkillFrontmatter(path.join(srcDir, 'SKILL.md'))
        const baseSlug = slugifySkillName(meta.name || path.basename(srcDir))
        const existingId = existingBySource.get(srcDir)
        if (existingId && fs.existsSync(path.join(this.skillsDir, existingId, 'SKILL.md')) && !force) {
          skipped += 1
          continue
        }
        let targetId = existingId || baseSlug
        if (!existingId) {
          let n = 2
          while (usedIds.has(targetId) || fs.existsSync(path.join(this.skillsDir, targetId))) {
            targetId = `${baseSlug}-${n++}`
          }
        }
        const staging = path.join(this.skillsDir, `.hermes-tmp-${crypto.randomUUID()}`)
        try {
          copySkillDirectory(srcDir, staging)
          const skillFile = path.join(staging, 'SKILL.md')
          const raw = fs.readFileSync(skillFile, 'utf8')
          const normalized = writeSkillFrontmatterFields(raw, {
            name: targetId,
            description: meta.description || `${targetId} 技能（导入自 Hermes）`
          })
          fs.writeFileSync(skillFile, normalized, 'utf8')
          const dest = path.join(this.skillsDir, targetId)
          if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true })
          fs.renameSync(staging, dest)
        } finally {
          if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true })
        }
        this.state.sources[targetId] = {
          origin: 'hermes',
          source: 'Hermes',
          sourceDir: srcDir,
          importedAt: Date.now()
        }
        usedIds.add(targetId)
        if (existingId) updated += 1
        else added += 1
      } catch {
        failed += 1
      }
    }
    this.saveState()
    if (added || updated) this.refreshSkillRuntime().catch(() => {})
    return { ok: true, added, updated, skipped, failed, totalFound: dirs.length }
  }

  // Hermes「学习到的 AI 技能」判定（对齐 Hermes agent/learning_graph.py 的 _has_learning_signal）：
  // profile/.archive 中 created_by 为 agent/learn 或 use_count>0，排除 base 内置同名技能与 external_dirs 挂载。
  findHermesLearnedSkillDirs() {
    const root = path.join(this.home, '.hermes', 'skills')
    let usage = {}
    try { usage = JSON.parse(fs.readFileSync(path.join(root, '.usage.json'), 'utf8')) || {} } catch { usage = {} }
    const baseNames = new Set()
    const collectNames = (dir, depth) => {
      if (depth > 8) return
      let entries = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      if (entries.some(entry => entry.name === 'SKILL.md' && entry.isFile())) {
        const meta = readSkillFrontmatter(path.join(dir, 'SKILL.md'))
        baseNames.add(meta.name || path.basename(dir))
        return
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue
        const full = path.join(dir, entry.name)
        let isDir = entry.isDirectory()
        if (entry.isSymbolicLink()) { try { isDir = fs.statSync(full).isDirectory() } catch { isDir = false } }
        if (isDir) collectNames(full, depth + 1)
      }
    }
    collectNames(path.join(this.home, '.hermes', 'hermes-agent', 'skills'), 0)

    const externalRoots = []
    try {
      const cfg = fs.readFileSync(path.join(this.home, '.hermes', 'config.yaml'), 'utf8')
      const match = cfg.match(/^[ \t]*external_dirs:[ \t]*\r?\n((?:[ \t]+-[ \t]*[^\r\n]+(?:\r?\n|$))+)/m)
      if (match) {
        for (const line of match[1].split(/\r?\n/)) {
          const value = line.replace(/^\s*-\s*/, '').trim().replace(/^["']|["']$/g, '')
          if (value) externalRoots.push(value.replace(/^~/, this.home))
        }
      }
    } catch { /* ignore */ }
    const isExternal = srcDir => {
      let real = ''
      try { real = fs.realpathSync(srcDir) } catch { return true }
      return externalRoots.some(item => {
        try { const r = fs.realpathSync(item); return real === r || real.startsWith(r + path.sep) } catch { return false }
      })
    }

    const found = []
    const seenNames = new Set()
    const scan = (baseDir, skipDotDirs, archived) => {
      let entries = []
      try { entries = fs.readdirSync(baseDir, { withFileTypes: true }) } catch { return }
      const hasMd = entries.some(entry => entry.name === 'SKILL.md' && entry.isFile())
      const visit = srcDir => {
        const meta = readSkillFrontmatter(path.join(srcDir, 'SKILL.md'))
        const name = meta.name || path.basename(srcDir)
        if (seenNames.has(name)) return
        const rec = usage[name] || {}
        const learned = rec.created_by === 'agent' || rec.created_by === 'learn' || Number(rec.use_count || 0) > 0
        if (!learned || baseNames.has(name) || isExternal(srcDir)) return
        seenNames.add(name)
        found.push({ id: name, sourceDir: srcDir, archived: Boolean(archived) })
      }
      if (hasMd) { visit(baseDir); return }
      for (const entry of entries) {
        if (skipDotDirs && entry.name.startsWith('.')) continue
        const full = path.join(baseDir, entry.name)
        let isDir = entry.isDirectory()
        if (entry.isSymbolicLink()) { try { isDir = fs.statSync(full).isDirectory() } catch { isDir = false } }
        if (isDir) scan(full, skipDotDirs, archived)
      }
    }
    scan(root, true, false)
    scan(path.join(root, '.archive'), true, true)
    return found
  }

  // 把 Hermes 学到的全部 AI 技能幂等迁入大总管的学习技能库（learned/skill，kind='learning'）。
  // 已搬进普通 hub skills/ 的同名 Hermes 技能直接移动过来（不复制两份）；已在学习库的跳过；
  // 用户点 × 删除的记墓碑（deleted: true）不再自动复活，也不被普通 Hermes 导入重新搬回 skills/。
  importHermesLearnedSkills({ force = false } = {}) {
    const learnRoot = this.hubLearningDir()
    if (!learnRoot) return { ok: false, added: 0, updated: 0, moved: 0, skipped: 0, failed: 0, totalFound: 0 }
    fs.mkdirSync(learnRoot, { recursive: true })
    const items = this.findHermesLearnedSkillDirs()
    const existingLearnBySource = new Map()
    for (const [key, info] of Object.entries(this.state.sources)) {
      if (info?.origin === 'hermes-learned' && info.sourceDir) existingLearnBySource.set(info.sourceDir, key)
    }
    let added = 0
    let updated = 0
    let moved = 0
    let skipped = 0
    let failed = 0
    const disabled = new Set(this.state.disabled)

    for (const item of items) {
      const srcDir = item.sourceDir
      try {
        const meta = readSkillFrontmatter(path.join(srcDir, 'SKILL.md'))
        const existingKey = existingLearnBySource.get(srcDir)
        const existingInfo = existingKey ? this.state.sources[existingKey] : null
        if (existingInfo?.deleted && !force) { skipped += 1; continue }
        const existingId = existingKey ? existingKey.replace(/^learn:/, '') : ''
        if (existingId && fs.existsSync(path.join(learnRoot, existingId, 'SKILL.md')) && !force) { skipped += 1; continue }

        let hubId = ''
        for (const [id, info] of Object.entries(this.state.sources)) {
          if (id.startsWith('learn:') || !info || info.origin !== 'hermes') continue
          if (info.sourceDir === srcDir && fs.existsSync(path.join(this.skillsDir, id, 'SKILL.md'))) { hubId = id; break }
        }
        const slug = slugifySkillName(meta.name || path.basename(srcDir))
        let targetId = existingId || slug
        let n = 2
        while (!existingId && fs.existsSync(path.join(learnRoot, targetId))) targetId = `${slug}-${n++}`

        const staging = path.join(learnRoot, `.learn-tmp-${crypto.randomUUID()}`)
        try {
          const fromDir = hubId ? path.join(this.skillsDir, hubId) : srcDir
          copySkillDirectory(fromDir, staging)
          const skillFile = path.join(staging, 'SKILL.md')
          const raw = fs.readFileSync(skillFile, 'utf8')
          fs.writeFileSync(skillFile, writeSkillFrontmatterFields(raw, { name: targetId, description: meta.description || `${targetId} 技能（来自 Hermes 学习）` }), 'utf8')
          const dest = path.join(learnRoot, targetId)
          if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true })
          fs.renameSync(staging, dest)
          if (hubId) {
            fs.rmSync(path.join(this.skillsDir, hubId), { recursive: true, force: true })
            delete this.state.sources[hubId]
            if (disabled.delete(hubId)) disabled.add(`learn:${targetId}`)
            moved += 1
          } else if (existingId) {
            updated += 1
          } else {
            added += 1
          }
          this.state.sources[`learn:${targetId}`] = { origin: 'hermes-learned', source: 'Hermes', sourceDir: srcDir, archived: Boolean(item.archived), importedAt: Date.now() }
        } finally {
          if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true })
        }
      } catch { failed += 1 }
    }
    this.state.disabled = [...disabled]
    this.saveState()
    if (added || updated || moved) this.refreshSkillRuntime().catch(() => {})
    return { ok: true, added, updated, moved, skipped, failed, totalFound: items.length }
  }

  /* ------------------------------ Catalog ------------------------------ */

  normalizeSkillRow(row) {
    const source = String(row.source || '')
    const name = String(row.name || '').trim()
    const identifier = String(row.identifier || row.installIdentifier || '').trim()
    const installIdentifier = String(row.installIdentifier || '').trim() || identifier
    const category = String(row.category || 'uncategorized')
    const id = `${source}:${identifier || installIdentifier || name}`
    return {
      id,
      name,
      description: String(row.description || '').trim(),
      overview: String(row.overview || '').trim(),
      category,
      categoryLabel: String(row.categoryLabel || category),
      source,
      author: String(row.author || '').trim(),
      identifier,
      installIdentifier,
      version: String(row.version || ''),
      tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
      featured: typeof row.featured === 'number' && row.featured > 0 ? row.featured : 0,
      imageUrl: typeof row.image === 'string' && /^https:\/\/([a-z0-9-]+\.)*githubusercontent\.com\//i.test(row.image) ? row.image : '',
      sourceUrl: typeof row.sourceUrl === 'string' ? row.sourceUrl : '',
      docsUrl: typeof row.docsPath === 'string' && row.docsPath ? `https://hermes-agent.nousresearch.com/docs/user-guide/skills/${row.docsPath}` : ''
    }
  }

  readDiskCatalog() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.catalogCachePath, 'utf8'))
      if (parsed && Array.isArray(parsed.rows) && parsed.rows.length) return parsed.rows
    } catch { /* no cache */ }
    return null
  }

  async skillsCatalog({ refresh = false } = {}) {
    if (!refresh && this.skillsCatalogCache && Date.now() - this.skillsCatalogAt < CATALOG_TTL_MS) {
      return { rows: this.skillsCatalogCache, updatedAt: this.skillsCatalogAt, stale: false, source: 'memory' }
    }
    try {
      const controller = new AbortController()
      let timer = null
      const arm = (ms = 45000) => {
        clearTimeout(timer)
        timer = setTimeout(() => controller.abort(), ms)
      }
      arm(20000)
      const response = await fetch(SKILLS_CATALOG_URL, { signal: controller.signal, headers: { 'Accept-Encoding': 'gzip, deflate, br' } })
      if (!response.ok) {
        clearTimeout(timer)
        throw new Error(`技能市场源返回 HTTP ${response.status}`)
      }
      let rawText = ''
      if (response.body) {
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        const chunks = []
        arm()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          arm()
          chunks.push(decoder.decode(value, { stream: true }))
        }
        chunks.push(decoder.decode())
        rawText = chunks.join('')
      } else {
        rawText = await response.text()
      }
      clearTimeout(timer)
      const parsed = JSON.parse(rawText)
      if (!Array.isArray(parsed)) throw new Error('技能市场数据格式不正确')
      const rows = []
      const seen = new Set()
      for (const row of parsed) {
        if (!row || typeof row !== 'object' || !row.name) continue
        const item = this.normalizeSkillRow(row)
        if (seen.has(item.id)) continue
        seen.add(item.id)
        rows.push(item)
      }
      this.skillsCatalogCache = rows
      this.skillsCatalogAt = Date.now()
      try {
        const tmp = `${this.catalogCachePath}.tmp`
        fs.writeFileSync(tmp, JSON.stringify({ at: this.skillsCatalogAt, rows }), 'utf8')
        fs.renameSync(tmp, this.catalogCachePath)
      } catch { /* disk cache best effort */ }
      return { rows, updatedAt: this.skillsCatalogAt, stale: false, source: 'remote' }
    } catch (error) {
      if (this.skillsCatalogCache) {
        return { rows: this.skillsCatalogCache, updatedAt: this.skillsCatalogAt, stale: true, source: 'memory', warning: error.message }
      }
      const disk = this.readDiskCatalog()
      if (disk) {
        this.skillsCatalogCache = disk
        this.skillsCatalogAt = Date.now()
        return { rows: disk, updatedAt: 0, stale: true, source: 'disk', warning: error.message }
      }
      throw new Error(`无法加载技能市场：${error?.message || error}（可稍后点击「刷新」重试）`)
    }
  }

  async fetchText(url, timeoutMs = 30000, maxBytes = MAX_FILE_BYTES) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(url, { signal: controller.signal, redirect: 'follow', headers: { 'User-Agent': 'BongProject-Hub-Skills' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}（${url.slice(0, 90)}）`)
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length > maxBytes) throw new Error('文件过大已跳过')
      return buffer.toString('utf8')
    } finally {
      clearTimeout(timer)
    }
  }

  async fetchBuffer(url, timeoutMs = 30000, maxBytes = MAX_FILE_BYTES) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(url, { signal: controller.signal, redirect: 'follow', headers: { 'User-Agent': 'BongProject-Hub-Skills' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length > maxBytes) throw new Error('文件过大已跳过')
      return buffer
    } finally {
      clearTimeout(timer)
    }
  }

  async githubBranch(owner, repo) {
    const key = `${owner}/${repo}`
    if (this.githubMetaCache.has(key)) return this.githubMetaCache.get(key)
    let branch = 'main'
    try {
      const text = await this.fetchText(`https://api.github.com/repos/${owner}/${repo}`, 15000, 2 * 1024 * 1024)
      const json = JSON.parse(text)
      if (json?.default_branch) branch = String(json.default_branch)
    } catch { /* fall back to main */ }
    this.githubMetaCache.set(key, branch)
    return branch
  }

  githubRawUrl(owner, repo, branch, filePath) {
    const encoded = filePath.split('/').map(part => encodeURIComponent(part)).join('/')
    return `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${encoded}`
  }

  async downloadGitHubDir(owner, repo, subdir, staging) {
    const cleanSubdir = String(subdir || '').replace(/^\/+|\/+$/g, '')
    const branch = await this.githubBranch(owner, repo)
    const cacheKey = `${owner}/${repo}@${branch}`
    let treePaths = this.githubTreeCache.get(cacheKey)
    let treeOk = false
    if (!treePaths) {
      try {
        const text = await this.fetchText(`https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, 25000, 30 * 1024 * 1024)
        const json = JSON.parse(text)
        if (Array.isArray(json?.tree)) {
          treePaths = json.tree.filter(node => node.type === 'blob').map(node => ({ path: String(node.path || ''), size: Number(node.size) || 0 }))
          treeOk = true
          this.githubTreeCache.set(cacheKey, treePaths)
        }
      } catch { /* fallback below */ }
    } else {
      treeOk = true
    }

    const prefix = cleanSubdir ? `${cleanSubdir}/` : ''
    const files = treeOk
      ? treePaths.filter(item => item.path.startsWith(prefix) && item.size <= MAX_FILE_BYTES && !item.path.includes('/.git/')).slice(0, MAX_SKILL_FILES)
      : []

    if (treeOk && files.some(item => item.path === `${prefix}SKILL.md` || (!prefix && item.path === 'SKILL.md'))) {
      await mapLimit(files, 6, async item => {
        const rel = prefix ? item.path.slice(prefix.length) : item.path
        if (!rel || rel.startsWith('..')) return
        const buffer = await this.fetchBuffer(this.githubRawUrl(owner, repo, branch, item.path), 30000)
        const dest = path.join(staging, rel)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, buffer)
      })
      if (fs.existsSync(path.join(staging, 'SKILL.md'))) return { mode: 'tree', files: files.length }
    }

    // 无 tree API（限流/仓库太大）时：直接拉 SKILL.md，并按正文引用拉取 references/scripts/templates/assets 文件
    const branches = [...new Set([branch, 'main', 'master'])]
    let skillText = null
    let usedBranch = branch
    for (const candidate of branches) {
      try {
        skillText = await this.fetchText(this.githubRawUrl(owner, repo, candidate, `${prefix}SKILL.md`), 20000, 4 * 1024 * 1024)
        usedBranch = candidate
        break
      } catch { /* try next branch */ }
    }
    if (!skillText) throw new Error(`无法从 GitHub 获取 SKILL.md（${owner}/${repo}/${cleanSubdir}）`)
    fs.writeFileSync(path.join(staging, 'SKILL.md'), skillText, 'utf8')
    const refs = new Set()
    for (const m of skillText.matchAll(/(?:references|templates|assets|scripts)\/[\w./-]+\.[A-Za-z0-9]+/g)) {
      const rel = m[0].replace(/[.,;)\]]+$/, '')
      if (!rel.includes('..')) refs.add(rel)
    }
    await mapLimit([...refs].slice(0, 24), 4, async rel => {
      try {
        const buffer = await this.fetchBuffer(this.githubRawUrl(owner, repo, usedBranch, `${prefix}${rel}`), 20000)
        const dest = path.join(staging, rel)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, buffer)
      } catch { /* optional referenced file missing upstream */ }
    })
    return { mode: 'raw', files: 1 }
  }

  async fetchBrowseSkill(identifier) {
    const slug = String(identifier || '').replace(/^browse-sh\//, '')
    if (!slug) throw new Error('browse.sh 技能缺少 slug')
    const detail = JSON.parse(await this.fetchText(`https://browse.sh/api/skills/${encodeURIComponent(slug).replace(/%2F/g, '/')}`, 20000, 2 * 1024 * 1024))
    let mdUrl = typeof detail?.skillMdUrl === 'string' && detail.skillMdUrl.startsWith('http') ? detail.skillMdUrl : ''
    if (!mdUrl) {
      if (!this.browseCatalogCache) {
        try {
          const cat = JSON.parse(await this.fetchText('https://browse.sh/api/skills', 20000, 20 * 1024 * 1024))
          this.browseCatalogCache = Array.isArray(cat?.skills) ? cat.skills : []
        } catch { this.browseCatalogCache = [] }
      }
      const found = this.browseCatalogCache.find(item => item.slug === slug)
      if (found?.skillMdUrl) mdUrl = found.skillMdUrl
    }
    if (!mdUrl) throw new Error('browse.sh 未提供该技能的 SKILL.md 地址')
    return this.fetchText(mdUrl, 25000, 4 * 1024 * 1024)
  }

  async installSkill(entry = {}) {
    const name = String(entry.name || '').trim()
    if (!name) throw new Error('缺少技能名称')
    const identifier = String(entry.installIdentifier || entry.identifier || '').trim()
    const source = String(entry.source || '')

    const baseSlug = slugifySkillName(name, path.basename(identifier) || 'skill')
    let targetId = baseSlug
    const sources = this.state.sources || {}
    if (fs.existsSync(path.join(this.skillsDir, targetId))) {
      const existingSrc = sources[targetId]
      const sameOrigin = (existingSrc?.identifier && identifier && existingSrc.identifier === identifier)
        || (existingSrc?.name === name && existingSrc?.origin === 'market')
      if (!sameOrigin) {
        let n = 2
        while (fs.existsSync(path.join(this.skillsDir, `${baseSlug}-${n}`))) n += 1
        targetId = `${baseSlug}-${n}`
      }
    }

    const staging = path.join(this.skillsDir, `.install-${crypto.randomUUID()}`)
    fs.mkdirSync(staging, { recursive: true })
    try {
      const repoInfo = parseGitHubIdentifier(identifier, entry)
      const isOfficial = identifier.startsWith('official/')
      let installedMode = ''

      if (isOfficial) {
        const rest = identifier.slice('official/'.length)
        const hermesRepo = path.join(this.home, '.hermes', 'hermes-agent')
        const candidates = [
          path.join(hermesRepo, 'optional-skills', rest),
          path.join(hermesRepo, 'skills', rest)
        ]
        const local = candidates.find(dir => fs.existsSync(path.join(dir, 'SKILL.md')))
        if (local) {
          copySkillDirectory(local, staging)
          installedMode = 'local-official'
        } else {
          await this.downloadGitHubDir('NousResearch', 'hermes-agent', `optional-skills/${rest}`, staging)
          installedMode = 'github-official'
        }
      } else if (identifier.startsWith('NousResearch/hermes-agent/skills/') || source === 'built-in') {
        const subdir = identifier.startsWith('NousResearch/hermes-agent/skills/')
          ? identifier.slice('NousResearch/hermes-agent/skills/'.length)
          : ''
        const local = subdir ? path.join(this.home, '.hermes', 'hermes-agent', 'skills', subdir) : ''
        if (local && fs.existsSync(path.join(local, 'SKILL.md'))) {
          copySkillDirectory(local, staging)
          installedMode = 'local-builtin'
        } else if (repoInfo) {
          await this.downloadGitHubDir(repoInfo.owner, repoInfo.repo, repoInfo.subdir, staging)
          installedMode = 'github'
        }
      } else if (identifier.startsWith('lobehub/')) {
        const agentId = identifier.slice('lobehub/'.length)
        const json = JSON.parse(await this.fetchText(`https://chat-agents.lobehub.com/${encodeURIComponent(agentId)}.json`, 20000, 4 * 1024 * 1024))
        fs.writeFileSync(path.join(staging, 'SKILL.md'), lobeHubToSkillMarkdown(json, targetId, entry.description), 'utf8')
        installedMode = 'lobehub'
      } else if (identifier.startsWith('browse-sh/')) {
        const md = await this.fetchBrowseSkill(identifier)
        fs.writeFileSync(path.join(staging, 'SKILL.md'), md, 'utf8')
        installedMode = 'browse-sh'
      } else if (/^https?:\/\//i.test(identifier) && !repoInfo) {
        const text = await this.fetchText(identifier, 25000, 4 * 1024 * 1024)
        fs.writeFileSync(path.join(staging, 'SKILL.md'), text, 'utf8')
        installedMode = 'url'
      } else if (repoInfo) {
        await this.downloadGitHubDir(repoInfo.owner, repoInfo.repo, repoInfo.subdir, staging)
        installedMode = 'github'
      } else {
        throw new Error(`暂不支持自动安装来源「${source}」（${identifier || '无标识'}）`)
      }

      const skillFile = path.join(staging, 'SKILL.md')
      if (!fs.existsSync(skillFile)) throw new Error('下载包中没有 SKILL.md')
      const raw = fs.readFileSync(skillFile, 'utf8')
      const meta = parseFrontmatter(raw)
      const normalized = writeSkillFrontmatterFields(raw, {
        name: targetId,
        description: meta.description || entry.description || `${name} 技能`
      })
      fs.writeFileSync(skillFile, normalized, 'utf8')

      const dest = path.join(this.skillsDir, targetId)
      if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true })
      fs.renameSync(staging, dest)

      this.state.sources[targetId] = {
        origin: 'market',
        name,
        source: source || 'market',
        identifier,
        mode: installedMode,
        importedAt: Date.now()
      }
      this.state.disabled = this.state.disabled.filter(item => item !== targetId)
      this.saveState()
      await this.refreshSkillRuntime()
      return { ok: true, skillId: targetId }
    } catch (error) {
      throw new Error(`安装「${name}」失败：${error?.message || error}`)
    } finally {
      if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true })
    }
  }

  /* ------------------------------ Plugins ------------------------------ */

  npmCacheRoot() {
    return path.join(this.kernel?.profileDir || path.join(this.userData, 'opencode-kernel'), 'cache', 'opencode', 'npm')
  }

  // OpenCode 用 Arborist ignoreScripts:true 装 npm 插件，包最终落在 cache/opencode/npm/<spec>@latest/<ts>/node_modules/<pkg>。
  locatePluginPackageDir(base) {
    const target = String(base || '').trim()
    if (!target) return ''
    const npmRoot = this.npmCacheRoot()
    const candidates = []
    const visitPkgDir = pkgDir => {
      try {
        const file = path.join(pkgDir, 'package.json')
        if (!fs.existsSync(file)) return
        const pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (pkg?.name === target) candidates.push({ dir: pkgDir, mtime: fs.statSync(file).mtimeMs })
      } catch { /* ignore */ }
    }
    const scan = (dir, depth) => {
      if (depth > 3) return
      let names = []
      try { names = fs.readdirSync(dir) } catch { return }
      for (const name of names) {
        if (name.startsWith('.')) continue
        const full = path.join(dir, name)
        let st = null
        try { st = fs.statSync(full) } catch { continue }
        if (!st.isDirectory()) continue
        if (name === 'node_modules') {
          let pkgs = []
          try { pkgs = fs.readdirSync(full) } catch { pkgs = [] }
          for (const pn of pkgs) {
            if (pn.startsWith('.')) continue
            if (pn.startsWith('@')) {
              try { for (const sn of fs.readdirSync(path.join(full, pn))) visitPkgDir(path.join(full, pn, sn)) } catch { /* ignore */ }
            } else visitPkgDir(path.join(full, pn))
          }
          continue
        }
        scan(full, depth + 1)
      }
    }
    scan(npmRoot, 0)
    candidates.sort((a, b) => b.mtime - a.mtime)
    return candidates[0]?.dir || ''
  }

  packageDirForSpec(spec) {
    const s = String(spec || '').trim()
    if (!s) return ''
    if (s.startsWith('file://')) {
      try {
        const p = fileURLToPath(s)
        if (!fs.existsSync(p)) return ''
        return fs.statSync(p).isDirectory() ? p : path.dirname(p)
      } catch { return '' }
    }
    if (path.isAbsolute(s)) {
      try { return fs.statSync(s).isDirectory() ? s : path.dirname(s) } catch { return '' }
    }
    return this.locatePluginPackageDir(pluginBaseName(s))
  }

  readPackageJson(dir) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
      return pkg && typeof pkg === 'object' ? pkg : {}
    } catch { return {} }
  }

  pluginCodeMeta(dir, pkg) {
    let entryRel = ''
    const opencodePlugin = typeof pkg?.opencode?.plugin === 'string' ? pkg.opencode.plugin : ''
    if (opencodePlugin) entryRel = opencodePlugin
    else if (typeof pkg?.exports === 'string') entryRel = pkg.exports
    else if (pkg?.exports && typeof pkg.exports['.'] === 'string') entryRel = pkg.exports['.']
    if (!entryRel) entryRel = fs.existsSync(path.join(dir, 'index.ts')) ? 'index.ts' : (fs.existsSync(path.join(dir, 'index.mjs')) ? 'index.mjs' : 'index.js')
    const entryPath = path.resolve(dir, entryRel)
    if (!entryPath.startsWith(`${path.resolve(dir)}${path.sep}`) || !fs.existsSync(entryPath)) return { entryPath: '', mcpNames: [] }
    let text = ''
    try { if (fs.statSync(entryPath).size < 512 * 1024) text = fs.readFileSync(entryPath, 'utf8') } catch { /* ignore */ }
    const mcpNames = []
    const re = /\.set\(\s*["']([^"']+)["']\s*,\s*\{\s*type:\s*["'](?:local|remote)["']/g
    let m = null
    while ((m = re.exec(text)) !== null) if (m[1] && !mcpNames.includes(m[1])) mcpNames.push(m[1])
    return { entryPath, mcpNames }
  }

  postinstallScriptInfo(pkg) {
    const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
    if (scripts.postinstall) return { scriptName: 'postinstall', script: String(scripts.postinstall) }
    if (scripts.install) return { scriptName: 'install', script: String(scripts.install) }
    return { scriptName: '', script: '' }
  }

  postinstallMarkerPath(dir) { return path.join(dir, '.bongproject-postinstall.json') }

  readPostinstallStatus(dir, pkg) {
    if (!dir) return { required: false, ran: false, ok: true, error: '' }
    const { scriptName, script } = this.postinstallScriptInfo(pkg)
    if (!script) return { required: false, ran: false, ok: true, error: '' }
    try {
      const marker = JSON.parse(fs.readFileSync(this.postinstallMarkerPath(dir), 'utf8'))
      if (marker && marker.version === String(pkg?.version || '') && marker.script === script) {
        return { required: true, ran: true, ok: Boolean(marker.ok), error: marker.error || '', cached: true }
      }
    } catch { /* not run yet */ }
    return { required: true, ran: false, ok: false, error: '', cached: false, scriptName }
  }

  augmentedPath() {
    return [process.env.PATH || '', '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', path.join(os.homedir(), '.cargo', 'bin')].filter(Boolean).join(path.delimiter)
  }

  findExecutable(name) {
    for (const dir of this.augmentedPath().split(path.delimiter).filter(Boolean)) {
      const candidate = path.join(dir, name)
      try { fs.accessSync(candidate, fs.constants.X_OK); return candidate } catch { /* next */ }
    }
    return ''
  }

  runProcess(file, args, options = {}) {
    return new Promise(resolve => {
      execFile(file, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
        const code = error ? (Number.isInteger(error.code) ? error.code : 1) : 0
        resolve({ code, message: error ? String(error.message || error) : '', stdout: String(stdout || ''), stderr: String(stderr || '') })
      })
    })
  }

  async runPostinstallForPackage(dir, pkg, { force = false } = {}) {
    const status = this.readPostinstallStatus(dir, pkg)
    if (!status.required) return status
    if (!force && status.ran && status.cached) return status
    const { scriptName, script } = this.postinstallScriptInfo(pkg)
    const env = { ...process.env, PATH: this.augmentedPath(), npm_config_ignore_scripts: 'false' }
    const trimmed = String(script || '').trim()
    let result
    if (/^node\s+/.test(trimmed)) {
      const tokens = (trimmed.slice(4).match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || []).map(t => t.replace(/^(["'])([\s\S]*)\1$/, '$2'))
      result = await this.runProcess(process.execPath, tokens, { cwd: dir, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 180000 })
    } else {
      const npmBin = this.findExecutable('npm')
      if (npmBin) result = await this.runProcess(npmBin, ['run', scriptName, '--ignore-scripts=false'], { cwd: dir, env, timeout: 180000 })
      else result = await this.runProcess('/bin/sh', ['-c', script], { cwd: dir, env, timeout: 180000 })
    }
    const out = `${result.stdout}\n${result.stderr}`.trim()
    const silentFailure = /download failed|extraction failed/i.test(out)
    const ok = result.code === 0 && !silentFailure
    let error = ''
    if (!ok) {
      if (/download failed.*\(404\)|download failed.*404/i.test(out)) error = '上游二进制下载返回 404（Release 不存在或已被作者删除）'
      else {
        const lines = out.split('\n').map(l => l.trim()).filter(l => l && !/^\$ /.test(l))
        const interesting = lines.filter(l => /error|failed|ERR!|not authorized|denied|404/i.test(l))
        error = (interesting.slice(-2).join(' · ') || lines.slice(-2).join(' · ') || result.message || `脚本退出码 ${result.code}`).slice(0, 260)
      }
    }
    try {
      fs.writeFileSync(this.postinstallMarkerPath(dir), `${JSON.stringify({ version: String(pkg?.version || ''), script, ok, error, output: out.slice(-800), at: new Date().toISOString() }, null, 2)}\n`, 'utf8')
    } catch { /* marker best effort */ }
    return { required: true, ran: true, ok, error, cached: false }
  }

  enabledPluginPackages() {
    const config = this.readHubConfig()
    const rawEntries = Array.isArray(config.plugins) ? config.plugins : []
    return rawEntries.map(entry => {
      const spec = pluginEntryPackage(entry)
      const disabled = spec.startsWith('-')
      const cleanSpec = disabled ? spec.slice(1) : spec
      const dir = this.packageDirForSpec(cleanSpec)
      const pkg = dir ? this.readPackageJson(dir) : {}
      const base = pluginBaseFor(spec, dir, pkg)
      return { entry, spec: cleanSpec, base, disabled, dir, pkg }
    }).filter(row => row.base)
  }

  async liveMcpStatusMap(locationDir = this.workspaceDir) {
    try {
      const rows = await this.kernel.apiData('GET', '/api/mcp', { query: { 'location[directory]': locationDir }, timeout: 12000 })
      const list = Array.isArray(rows) ? rows : (Array.isArray(rows?.servers) ? rows.servers : (Array.isArray(rows?.data) ? rows.data : []))
      const map = new Map()
      for (const item of list || []) {
        const name = String(item?.name || item?.server || item?.id || item?.key || '')
        if (!name) continue
        const st = item.status ?? item.state
        const status = typeof st === 'string' ? st : String(st?.status || st?.type || '')
        const error = st && typeof st === 'object' ? String(st.error || '') : String(item.error || '')
        map.set(name, { status, error })
      }
      return map
    } catch {
      const failed = new Map()
      failed.failed = true
      return failed
    }
  }

  declaredMcpNamesFor(row, runtimeId) {
    const codeNames = row?.dir ? this.pluginCodeMeta(row.dir, row.pkg).mcpNames : []
    const baseShort = String(row?.base || '').replace(/-opencode$/, '')
    const names = [...codeNames, runtimeId, row?.base, baseShort].map(s => String(s || '').trim()).filter(Boolean)
    return [...new Set(names)]
  }

  async refreshPluginSkillIds() {
    if (!this.kernel?.apiData) return []
    const rows = await this.kernel.apiData('GET', '/api/skill', { query: { 'location[directory]': this.workspaceDir }, timeout: 15000 }).catch(() => null)
    const list = Array.isArray(rows) ? rows : (Array.isArray(rows?.data) ? rows.data : null)
    if (!list) return Array.isArray(this.state.pluginSkillIds) ? this.state.pluginSkillIds : []
    const dirs = this.enabledPluginPackages().filter(r => !r.disabled && r.dir).map(r => path.resolve(r.dir))
    const ids = []
    for (const row of list) {
      let p = String(row?.path || '')
      if (p.startsWith('file://')) { try { p = fileURLToPath(p) } catch { /* ignore */ } }
      const isPluginSkill = dirs.some(d => p === d || p.startsWith(`${d}${path.sep}`)) || (!p.startsWith('skill://') && (p.includes(`${path.sep}cache${path.sep}opencode${path.sep}npm${path.sep}`) || p.includes(`${path.sep}.cache${path.sep}opencode${path.sep}`)))
      if (isPluginSkill && row?.id) {
        const id = String(row.id)
        if (!ids.includes(id)) ids.push(id)
      }
    }
    if (list.length) {
      const prev = JSON.stringify(this.state.pluginSkillIds || [])
      if (prev !== JSON.stringify(ids)) {
        this.state.pluginSkillIds = ids
        this.saveState()
      }
    }
    return ids
  }

  // 实测 OpenCode：对已 connected 或正在握手的 MCP 调 /connect 会杀掉进程重开；仅处理 failed/未注册，并做单飞去重。
  async connectPluginMcps(names = [], locationDir = this.workspaceDir) {
    const uniq = [...new Set(names.map(String).filter(Boolean))]
    if (!uniq.length) return
    const map = await this.liveMcpStatusMap(locationDir)
    if (map.failed) return
    await Promise.all(uniq.map(name => {
      const status = map.get(name)?.status || ''
      if (map.has(name) && !['failed', 'disabled'].includes(status)) return null
      const key = `${locationDir}::${name}`
      if (this.mcpConnectInflight.has(key)) return this.mcpConnectInflight.get(key)
      const task = this.kernel.request('POST', `/api/experimental/mcp/${encodeURIComponent(name)}/connect`, { query: { 'location[directory]': locationDir }, timeout: 30000 })
        .catch(() => {})
        .finally(() => { this.mcpConnectInflight.delete(key) })
      this.mcpConnectInflight.set(key, task)
      return task
    }))
  }

  async pluginsOverview() {
    // 插件只写在大总管专属工作目录的 opencode.json（location = workspaceDir），项目目录不会加载。
    const config = this.readHubConfig()
    const entries = Array.isArray(config.plugins) ? config.plugins : []
    let live = []
    try {
      const rows = await this.kernel.apiData('GET', '/api/plugin', { query: { 'location[directory]': this.workspaceDir }, timeout: 10000 })
      live = Array.isArray(rows) ? rows : []
    } catch { live = [] }
    const mcpMap = await this.liveMcpStatusMap()

    const findLive = (base, cleanSpec) => live.find(item => {
      const target = String(item?.source?.target || item?.source?.path || item?.id || '')
      if (cleanSpec && (target === cleanSpec || item?.source?.path === cleanSpec)) return true
      return target === base || pluginBaseName(target) === base
    })

    const buildRow = ({ entry, spec, base, disabled, dir, pkg, runtime }) => {
      const meta = dir ? this.pluginCodeMeta(dir, pkg) : { mcpNames: [] }
      const postinstall = disabled ? { required: false, ran: false, ok: true, error: '' } : this.readPostinstallStatus(dir, pkg)
      const runtimeId = runtime?.id || base
      const codeNames = meta.mcpNames
      const candidates = [...new Set([...codeNames, base.replace(/-opencode$/, ''), runtimeId, base])].filter(Boolean)
      const matchedNames = candidates.filter(name => mcpMap.has(name))
      const mcpServers = (matchedNames.length ? matchedNames : (codeNames.length ? codeNames : [])).map(name => ({
        name,
        status: mcpMap.get(name)?.status || (mcpMap.failed ? 'unknown' : 'pending'),
        error: mcpMap.get(name)?.error || ''
      }))
      const mcpFailed = mcpServers.some(s => s.status === 'failed')
      const mcpNotConnected = mcpServers.some(s => !['connected', 'disabled', 'unknown'].includes(s.status))
      const runtimeStatus = runtime ? (runtime.state?.status || 'active') : ''
      const postOk = !postinstall.required || postinstall.ok
      const ready = !disabled && postOk && runtimeStatus !== 'failed' && !mcpFailed && !mcpNotConnected && Boolean(runtime || !entries.length)
      const description = String(pkg.description || '').trim()
      const shortDescription = description.split(/\s+[—-]\s+|[:：]|\(/)[0].trim().slice(0, 36)
      const statusError = (runtime?.state?.status === 'failed' && runtime.state?.error)
        || (postinstall.required && !postinstall.ok ? (postinstall.error || '插件安装脚本尚未成功执行') : '')
        || mcpServers.find(s => s.status === 'failed')?.error
        || mcpServers.find(s => s.status && !['connected', 'disabled', 'unknown'].includes(s.status))?.status
        || ''
      return {
        id: runtimeId,
        label: String(pkg.displayName || (runtime?.id && !String(runtime.id).includes('/') ? runtime.id : base.replace(/-opencode$/, ''))),
        packageName: base,
        spec,
        description,
        shortDescription,
        builtinOffice: Boolean(pkg.builtinOffice),
        icon: String(this.state.pluginIcons?.[base] || ''),
        options: typeof entry === 'object' && entry?.options ? entry.options : undefined,
        disabled,
        ready,
        statusError,
        postinstall,
        mcpServers,
        runtime: runtime ? {
          type: runtime.source?.type || 'package',
          version: runtime.source?.version || String(pkg.version || ''),
          status: runtime.state?.status || 'active',
          error: runtime.state?.error || '',
          features: runtime.features || {}
        } : null
      }
    }

    const byBase = new Map()
    for (const entry of entries) {
      const spec = pluginEntryPackage(entry)
      if (!spec) continue
      const isDisabled = spec.startsWith('-')
      const cleanSpec = isDisabled ? spec.slice(1) : spec
      const dir = this.packageDirForSpec(cleanSpec)
      const pkg = dir ? this.readPackageJson(dir) : {}
      const base = pluginBaseFor(spec, dir, pkg)
      const runtime = isDisabled ? null : findLive(base, cleanSpec)
      byBase.set(base, buildRow({ entry, spec: cleanSpec, base, disabled: isDisabled, dir, pkg, runtime }))
    }
    const plugins = [...byBase.values()]
    for (const runtime of live) {
      if (runtime?.source?.type !== 'package') continue
      const base = pluginBaseName(String(runtime.source?.target || runtime.id || ''))
      if (plugins.some(p => p.packageName === base || p.id === runtime.id)) continue
      const dir = this.locatePluginPackageDir(base)
      plugins.push(buildRow({ entry: runtime.source?.target || base, spec: runtime.source?.target || base, base, disabled: false, dir, pkg: dir ? this.readPackageJson(dir) : {}, runtime }))
    }
    return { plugins, rawCount: entries.length }
  }

  async setPluginIcon(input = {}) {
    const query = String(input.packageName || input.package || input.spec || input.name || '').trim()
    if (!query) throw new Error('缺少插件名称或包名（可先用 hub_plugin_list 查询）')
    const ov = await this.pluginsOverview()
    const qBase = pluginBaseName(query)
    const item = ov.plugins.find(p => p.packageName === query || p.id === query || p.label === query)
      || (qBase ? ov.plugins.find(p => p.packageName === qBase) : null)
    if (!item) throw new Error(`没有找到插件「${query}」，请先用 hub_plugin_list 确认插件包名`)
    const raw = String(input.icon ?? '').trim()
    const base = item.packageName
    if (!this.state.pluginIcons || typeof this.state.pluginIcons !== 'object') this.state.pluginIcons = {}
    if (!raw) {
      delete this.state.pluginIcons[base]
      this.saveState()
      return { ok: true, packageName: base, label: item.label, icon: '', plugin: { ...item, icon: '' } }
    }
    const lower = raw.toLowerCase()
    let value = ''
    if (PLUGIN_ICON_PRESETS.has(lower)) {
      value = lower
    } else if (raw.startsWith('data:image/')) {
      if (!/^data:image\/(png|jpeg|jpg|svg\+xml|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(raw)) throw new Error('图标 data URL 格式无效（支持 png/jpg/svg/webp/gif base64）')
      if (raw.length > 700000) throw new Error('图标图片过大（请控制在 512KB 以内）')
      value = raw
    } else if (raw.startsWith('/') || raw.startsWith('file://')) {
      const p = raw.startsWith('file://') ? fileURLToPath(raw) : raw
      if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Error(`图标文件不存在：${p}`)
      const ext = path.extname(p).toLowerCase()
      const mimeMap = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif' }
      if (!mimeMap[ext]) throw new Error('图标图片只支持 png / jpg / svg / webp / gif')
      const buf = fs.readFileSync(p)
      if (buf.length > 512 * 1024) throw new Error('图标图片过大（请控制在 512KB 以内）')
      value = `data:${mimeMap[ext]};base64,${buf.toString('base64')}`
    } else if ([...raw].length <= 8 && !/\s{2,}/.test(raw)) {
      value = raw
    } else {
      throw new Error('图标格式不支持：可传预设 key（pdf/excel/word/ppt/outlook/wps/generic）、一个 emoji、本地图片绝对路径（png/jpg/svg/webp/gif）或空字符串恢复默认')
    }
    this.state.pluginIcons[base] = value
    this.saveState()
    return { ok: true, packageName: base, label: item.label, icon: value, plugin: { ...item, icon: value } }
  }

  async pluginsMarket({ query = '', refresh = false } = {}) {
    const needle = String(query || '').trim()
    const key = needle.toLowerCase()
    const cached = this.pluginMarketCache.get(key)
    if (!refresh && cached && Date.now() - cached.at < MARKET_TTL_MS) return { ...cached.payload, stale: false }

    const fetchNpm = async url => {
      const text = await this.fetchText(url, 20000, 12 * 1024 * 1024)
      const json = JSON.parse(text)
      return Array.isArray(json?.objects) ? json.objects : []
    }
    try {
      const searches = [
        fetchNpm(`https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(needle ? `${needle} keywords:opencode-plugin` : 'keywords:opencode-plugin')}&size=200`)
      ]
      if (!needle) searches.push(fetchNpm(`https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent('keywords:opencode-plugin&sort=popularity')}&size=200`).catch(() => []))
      const batches = await Promise.all(searches.map(p => p.catch(() => [])))
      const map = new Map()
      for (const batch of batches) {
        for (const obj of batch) {
          const pkg = obj?.package
          if (!pkg?.name) continue
          const keywords = Array.isArray(pkg.keywords) ? pkg.keywords.map(String) : []
          const hay = `${pkg.name} ${pkg.description || ''} ${keywords.join(' ')}`.toLowerCase()
          if (!keywords.includes('opencode-plugin') && !keywords.includes('opencode') && !pkg.name.toLowerCase().includes('opencode') && !hay.includes('opencode plugin')) continue
          if (map.has(pkg.name)) continue
          map.set(pkg.name, {
            id: pkg.name,
            name: pkg.name,
            description: String(pkg.description || '').trim(),
            version: String(pkg.version || ''),
            author: String(pkg.author?.name || pkg.publisher?.username || ''),
            keywords,
            score: Number(obj.score?.final) || 0,
            popularity: Number(obj.score?.detail?.popularity) || 0,
            date: String(pkg.date || ''),
            npmUrl: `https://www.npmjs.com/package/${pkg.name}`,
            repoUrl: String(pkg.links?.repository || '').replace(/^git\+/, '').replace(/\.git$/, '')
          })
        }
      }
      const rows = [...map.values()].sort((a, b) => b.popularity - a.popularity || b.score - a.score)
      const payload = { rows, total: rows.length, updatedAt: Date.now() }
      this.pluginMarketCache.set(key, { at: Date.now(), payload })
      return payload
    } catch (error) {
      if (cached) return { ...cached.payload, stale: true }
      throw new Error(`无法加载 OpenCode 插件市场：${error?.message || error}`)
    }
  }

  async mutatePluginConfig(mutator) {
    const config = this.readHubConfig()
    const list = Array.isArray(config.plugins) ? [...config.plugins] : []
    config.plugins = mutator(list)
    if (!config.plugins.length) delete config.plugins
    this.writeHubConfig(config)
    return this.refreshPluginsRuntime()
  }

  async refreshPluginsRuntime() {
    return new Promise(resolve => {
      const st = this.pluginReloadState
      st.waiters.push(resolve)
      if (st.timer || st.running) return
      this.schedulePluginReloadPump()
    })
  }

  schedulePluginReloadPump() {
    const st = this.pluginReloadState
    if (st.timer || st.running) return
    const delay = Math.max(300, 2500 - (Date.now() - st.lastIssuedAt))
    st.timer = setTimeout(() => {
      st.timer = null
      this.runPluginReloadPump().catch(() => {})
    }, delay)
  }

  // /api/location/reload 无目录参数（重载全部已启动目录），且异步返回后才后台拆建并清空运行时 PUT 的 MCP。
  // 合并并发与短时间重复请求、运行期间新到请求只补一次尾随重载，避免连环重载把 MCP 反复杀掉重开。
  async runPluginReloadPump() {
    const st = this.pluginReloadState
    if (st.running) return
    st.running = true
    try {
      while (st.waiters.length) {
        const batch = st.waiters.splice(0)
        st.lastIssuedAt = Date.now()
        this.mountedMcpSpecCache.clear()
        await this.kernel.request('POST', '/api/location/reload', { timeout: 120000 }).catch(() => {})
        await new Promise(r => setTimeout(r, 1200))
        for (const resolve of batch) {
          try { resolve() } catch { /* ignore */ }
        }
        if (st.waiters.length) {
          const wait = Math.max(0, 2500 - (Date.now() - st.lastIssuedAt))
          if (wait) await new Promise(r => setTimeout(r, wait))
        }
      }
    } finally {
      st.running = false
      if (st.waiters.length) this.schedulePluginReloadPump()
    }
  }

  async installPlugin(specInput) {
    const spec = String(typeof specInput === 'object' ? specInput?.package || specInput?.name || '' : specInput || '').trim()
    if (!spec || /\s/.test(spec)) throw new Error('无效的插件包名')
    const dir0 = this.packageDirForSpec(spec)
    const base = pluginBaseFor(spec, dir0, dir0 ? this.readPackageJson(dir0) : {})
    await this.mutatePluginConfig(list => {
      const filtered = list.filter(item => !matchesPluginEntry(pluginEntryPackage(item), base, spec))
      filtered.push(spec)
      return filtered
    })
    // OpenCode 下载 npm 包时不跑 postinstall；等包落盘到缓存后由我们补跑，再 reload 并重连插件 MCP。
    const deadline = Date.now() + 45000
    let postRan = false
    while (Date.now() < deadline) {
      const dir = this.packageDirForSpec(spec)
      if (dir && !postRan) {
        const pkg = this.readPackageJson(dir)
        await this.runPostinstallForPackage(dir, pkg, { force: true })
        postRan = true
        await this.refreshPluginsRuntime()
        await this.refreshPluginSkillIds().catch(() => [])
        const ovNow = await this.pluginsOverview().catch(() => ({ plugins: [] }))
        const cur = ovNow.plugins.find(p => p.packageName === base || p.spec === spec)
        if (cur) await this.connectPluginMcps(cur.mcpServers.filter(s => s.status !== 'connected').map(s => s.name))
      }
      await new Promise(resolve => setTimeout(resolve, postRan ? 1500 : 1200))
      const last = await this.pluginsOverview().catch(() => null)
      const hit = last?.plugins?.find(p => (p.packageName === base || p.spec === spec) && p.runtime)
      // dir 存在时必须确保 postinstall 已跑；无 dir（如本地路径插件/单测 mock）则 runtime 加载即完成。
      if (hit && (!dir || postRan)) {
        if (hit.runtime.status === 'failed' && hit.runtime.error) throw new Error(`插件加载失败：${hit.runtime.error}`)
        return { ok: true, plugin: hit, warning: !hit.ready && hit.statusError ? hit.statusError : '' }
      }
    }
    return { ok: true, pending: true, message: `「${base}」已写入插件配置，内核仍在下载 npm 包，完成后点「重试」即可。` }
  }

  async repairPlugin(input = {}) {
    const raw = String(input.packageName || input.package || input.spec || input.name || '').trim()
    const dirInit = this.packageDirForSpec(raw)
    const base = pluginBaseFor(raw, dirInit, dirInit ? this.readPackageJson(dirInit) : {})
    if (!base) throw new Error('缺少插件包名')
    let dir = this.packageDirForSpec(raw)
    if (!dir) {
      await this.refreshPluginsRuntime()
      const deadline = Date.now() + 25000
      while (!dir && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 1500))
        dir = this.packageDirForSpec(raw)
      }
    }
    let post = { required: false, ran: false, ok: true, error: '' }
    if (dir) {
      const pkg = this.readPackageJson(dir)
      const prevPost = this.readPostinstallStatus(dir, pkg)
      post = await this.runPostinstallForPackage(dir, pkg, { force: true })
      const ovBefore = await this.pluginsOverview().catch(() => ({ plugins: [] }))
      const beforeRow = ovBefore.plugins.find(p => p.packageName === base)
      const runtimeBad = !beforeRow?.runtime || beforeRow.runtime.status === 'failed'
      const postNewlyFixed = Boolean(post.required && post.ok && !prevPost.ok)
      if (runtimeBad || postNewlyFixed) await this.refreshPluginsRuntime()
      await this.refreshPluginSkillIds().catch(() => [])
      const ov = await this.pluginsOverview().catch(() => ({ plugins: [] }))
      const cur = ov.plugins.find(p => p.packageName === base)
      const names = cur ? cur.mcpServers.map(s => s.name) : this.declaredMcpNamesFor({ dir, base }, base)
      await this.connectPluginMcps(names)
      await new Promise(r => setTimeout(r, 1000))
    }
    const ov = await this.pluginsOverview().catch(() => ({ plugins: [] }))
    const plugin = ov.plugins.find(p => p.packageName === base || p.spec === raw) || null
    return { ok: Boolean(plugin?.ready ?? post.ok), plugin, postinstall: post }
  }

  pluginMcpSpecsForDir(dir, pkg) {
    const out = {}
    const manifest = pkg?.bongMcp && typeof pkg.bongMcp === 'object' ? pkg.bongMcp : null
    if (manifest) {
      const slides = [path.join(this.officePluginsRoot(), 'bin', 'kimi-slides'), '/Applications/Kimi.app/Contents/Resources/resources/kimi-slides'].find(p => p && fs.existsSync(p)) || ''
      const outlookNode = this.outlookNodeBinary()
      const outlookEntry = this.outlookServerEntry()
      const subVars = str => String(str)
        .replaceAll('{venvPython}', this.officePythonBin())
        .replaceAll('{pluginDir}', dir)
        .replaceAll('{slidesBin}', slides)
        .replaceAll('{outlookNode}', outlookNode)
        .replaceAll('{outlookEntry}', outlookEntry)
        .replaceAll('{userData}', this.userData)
      for (const [name, cfg] of Object.entries(manifest)) {
        if (!cfg || typeof cfg !== 'object') continue
        if (cfg.type === 'remote' && cfg.url) {
          out[name] = { type: 'remote', url: String(cfg.url), enabled: true, ...(cfg.headers ? { headers: cfg.headers } : {}) }
          continue
        }
        let rawArgs = Array.isArray(cfg.commandTemplate) ? cfg.commandTemplate.map(String) : (Array.isArray(cfg.command) ? cfg.command.map(String) : [])
        if (!slides) {
          const next = []
          for (let i = 0; i < rawArgs.length; i++) {
            if (rawArgs[i] === '--slides-bin') { i += 1; continue }
            next.push(rawArgs[i])
          }
          rawArgs = next
        }
        const command = rawArgs.map(subVars)
        if (!command.length) continue
        const environment = {}
        if (cfg.environment && typeof cfg.environment === 'object') {
          for (const [k, v] of Object.entries(cfg.environment)) environment[k] = subVars(v)
        }
        if (command[0] === process.execPath) environment.ELECTRON_RUN_AS_NODE = '1'
        out[name] = {
          type: 'local',
          command,
          enabled: true,
          ...(Object.keys(environment).length ? { environment } : {})
        }
      }
    }
    if (!Object.keys(out).length) {
      try {
        const entryPath = this.pluginCodeMeta(dir, pkg).entryPath
        const text = entryPath ? fs.readFileSync(entryPath, 'utf8') : ''
        const re = /\.set\(\s*["']([^"']+)["']\s*,\s*\{\s*type:\s*["']local["']\s*,\s*command:\s*(\[[^\]]*\])/g
        let m = null
        while ((m = re.exec(text)) !== null) {
          try {
            const arr = JSON.parse(m[2])
            if (Array.isArray(arr) && arr.every(x => typeof x === 'string') && arr.length) out[m[1]] = { type: 'local', command: arr, enabled: true }
          } catch { /* non-literal command skipped */ }
        }
      } catch { /* ignore */ }
    }
    return out
  }

  pluginSkillDocsForDir(dir) {
    const found = []
    const walk = (cur, depth) => {
      if (depth > 5 || found.length >= 4) return
      let entries = []
      try { entries = fs.readdirSync(cur, { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        if (found.length >= 4) break
        if (['node_modules', '.venv', '.git', '__pycache__'].includes(e.name) || e.name.startsWith('.')) continue
        const p = path.join(cur, e.name)
        if (e.isDirectory()) walk(p, depth + 1)
        else if (e.isFile() && e.name === 'SKILL.md') found.push(p)
      }
    }
    walk(dir, 0)
    return found.map(file => {
      try {
        const sdir = path.dirname(file)
        return { id: path.basename(sdir), dir: sdir, content: String(fs.readFileSync(file, 'utf8')).slice(0, 32000) }
      } catch { return null }
    }).filter(Boolean)
  }

  async mountPluginMcpsAt(targetDir, specs = {}) {
    const names = Object.keys(specs)
    if (!names.length) return []
    const map0 = await this.liveMcpStatusMap(targetDir)
    for (const name of names) {
      const specJson = JSON.stringify(specs[name])
      const cacheKey = `${targetDir}::${name}`
      // 已 connected 且配置未变（且期间没发生 location/reload 清掉运行时挂载）时直接复用，绝不重复 PUT/重连。
      if (!map0.failed && map0.get(name)?.status === 'connected' && this.mountedMcpSpecCache.get(cacheKey) === specJson) continue
      await this.kernel.request('PUT', `/api/experimental/mcp/${encodeURIComponent(name)}`, {
        query: { 'location[directory]': targetDir },
        body: { config: specs[name] },
        timeout: 20000
      })
      this.mountedMcpSpecCache.set(cacheKey, specJson)
    }
    // PUT 会自动发起连接；轮询等待 connected，只对明确 failed 的重试补 /connect（最多 3 次）。
    const deadline = Date.now() + 20000
    let failedRetries = 0
    while (true) {
      const map = await this.liveMcpStatusMap(targetDir)
      const pendingNames = names.filter(n => map.get(n)?.status !== 'connected')
      if (!pendingNames.length) return names
      const failedNames = pendingNames.filter(n => map.get(n)?.status === 'failed')
      if (failedNames.length && failedRetries < 3) {
        failedRetries += 1
        await this.connectPluginMcps(failedNames, targetDir)
      }
      if (Date.now() >= deadline || (failedRetries >= 3 && pendingNames.every(n => map.get(n)?.status === 'failed'))) {
        const lastErr = pendingNames.map(n => `${n}: ${map.get(n)?.error || map.get(n)?.status || '未连接'}`).join('；')
        throw new Error(`插件 MCP 在项目会话目录挂载失败（${lastErr}）`)
      }
      await new Promise(r => setTimeout(r, 700))
    }
  }

  // 发送带插件胶囊的消息前调用：确保 postinstall 已跑、插件模块加载正常、插件 MCP 已连接，并返回插件 skill id 与技能正文。
  async preparePluginForPrompt(input = {}) {
    const rawInput = String(input.packageName || input.package || input.name || '').trim()
    const dirInit = this.packageDirForSpec(rawInput)
    let base = pluginBaseFor(rawInput, dirInit, dirInit ? this.readPackageJson(dirInit) : {})
    if (!base) throw new Error('缺少要调用的插件名称')
    const ov0 = await this.pluginsOverview().catch(() => ({ plugins: [] }))
    let item = ov0.plugins.find(p => p.packageName === base || p.spec === rawInput)
    if (item) base = item.packageName
    if (item?.disabled) throw new Error(`插件「${item.label || base}」已停用，请先在「技能与工具」里开启`)

    const pkgRow = this.enabledPluginPackages().find(r => r.base === base)
    let dir = pkgRow?.dir || this.packageDirForSpec(item?.spec || base)
    if (!dir) {
      await this.refreshPluginsRuntime()
      const deadline = Date.now() + 20000
      while (!dir && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 1200))
        dir = this.packageDirForSpec(item?.spec || base)
      }
    }
    if (!dir) throw new Error(`插件「${base}」包尚未下载完成，请稍后再试`)
    const pkg = this.readPackageJson(dir)
    let post = this.readPostinstallStatus(dir, pkg)
    let postChanged = false
    if (post.required && (!post.ran || !post.ok)) {
      post = await this.runPostinstallForPackage(dir, pkg, { force: true })
      postChanged = true
    }
    const label = item?.label || base.replace(/-opencode$/, '')
    if (post.required && !post.ok) throw new Error(`插件「${label}」安装脚本未完成：${post.error || '未知错误'}`)
    if (postChanged) {
      await this.refreshPluginsRuntime()
      await this.refreshPluginSkillIds().catch(() => [])
      await new Promise(r => setTimeout(r, 1500))
    }

    const ov = await this.pluginsOverview().catch(() => ({ plugins: [] }))
    item = ov.plugins.find(p => p.packageName === base) || item
    if (item?.runtime?.status === 'failed') throw new Error(`插件「${label}」加载失败：${item.runtime.error || item.statusError || '未知错误'}`)

    const targetDir = input.directory ? path.resolve(String(input.directory)) : this.workspaceDir
    const isHubLoc = path.resolve(targetDir) === path.resolve(this.workspaceDir)

    const mcpMap0 = await this.liveMcpStatusMap()
    let targetMcpNames = item?.mcpServers?.length
      ? item.mcpServers.map(s => s.name)
      : this.declaredMcpNamesFor({ dir, base }, item?.id || base).filter(name => mcpMap0.has(name))

    let mcpOk = true
    let mcpErr = ''
    if (!isHubLoc) {
      // 项目会话：插件仍只在 hub location 作为模块加载，但把它声明的 MCP 通过运行时接口挂到会话所在目录，并把技能正文内联进 prompt。
      const specs = this.pluginMcpSpecsForDir(dir, pkg)
      targetMcpNames = await this.mountPluginMcpsAt(targetDir, specs)
    } else if (targetMcpNames.length) {
      const deadline = Date.now() + 15000
      let failedRetries = 0
      while (true) {
        const map = await this.liveMcpStatusMap()
        const pendingNames = targetMcpNames.filter(n => map.get(n)?.status !== 'connected')
        if (!pendingNames.length) { mcpOk = true; mcpErr = ''; break }
        const failedNames = pendingNames.filter(n => map.get(n)?.status === 'failed')
        if (failedNames.length && failedRetries < 3) {
          failedRetries += 1
          await this.connectPluginMcps(failedNames)
        }
        if (Date.now() >= deadline || (failedRetries >= 3 && pendingNames.every(n => map.get(n)?.status === 'failed'))) {
          mcpOk = false
          mcpErr = pendingNames.map(n => `${n}: ${map.get(n)?.error || map.get(n)?.status || '未连接'}`).join('；')
          break
        }
        await new Promise(r => setTimeout(r, 600))
      }
    }
    if (!mcpOk) throw new Error(`插件「${label}」的 MCP 连接器未就绪（${mcpErr}）`)

    await this.refreshPluginSkillIds().catch(() => [])
    let skillIds = []
    if (isHubLoc) {
      try {
        const rows = await this.kernel.apiData('GET', '/api/skill', { query: { 'location[directory]': this.workspaceDir }, timeout: 10000 })
        const list = Array.isArray(rows) ? rows : (rows?.data || [])
        const absDir = path.resolve(dir)
        skillIds = list.filter(s => {
          let p = String(s?.path || '')
          if (p.startsWith('file://')) { try { p = fileURLToPath(p) } catch { /* ignore */ } }
          const id = String(s?.id || '')
          return p === absDir || p.startsWith(`${absDir}${path.sep}`) || (id && id === base)
        }).map(s => String(s.id || '')).filter(Boolean)
      } catch { skillIds = [] }
    }

    const skillDocs = this.pluginSkillDocsForDir(dir)
    return { packageName: base, label, icon: item?.icon || '', skillIds, mcpServers: targetMcpNames, skillDocs }
  }

  async repairPluginsOnStartup() {
    const rows = this.enabledPluginPackages().filter(r => !r.disabled && r.dir)
    let ranAny = false
    for (const row of rows) {
      const st = this.readPostinstallStatus(row.dir, row.pkg)
      if (st.required && !st.ran) {
        await this.runPostinstallForPackage(row.dir, row.pkg, { force: false }).catch(() => null)
        ranAny = true
      }
    }
    if (ranAny) {
      await this.refreshPluginsRuntime()
      await new Promise(r => setTimeout(r, 2000))
      const map = await this.liveMcpStatusMap()
      const toConnect = []
      for (const row of rows) {
        for (const name of this.declaredMcpNamesFor(row, row.base)) {
          if (map.get(name) && map.get(name).status !== 'connected') toConnect.push(name)
        }
      }
      await this.connectPluginMcps(toConnect)
    }
    await this.refreshPluginSkillIds().catch(() => [])
    return { ranAny }
  }

  async removePlugin(specInput) {
    const rawSpec = String(typeof specInput === 'object' ? specInput?.packageName || specInput?.spec : specInput || '').trim()
    const base = pluginBaseFor(rawSpec, this.packageDirForSpec(rawSpec), {})
    if (!base) throw new Error('缺少插件包名')
    await this.mutatePluginConfig(list => list.filter(item => !matchesPluginEntry(pluginEntryPackage(item), base, rawSpec)))
    return { ok: true }
  }

  async setPluginEnabled(input) {
    const rawSpec = String(input?.packageName || input?.spec || input?.package || '').trim()
    const dirInit = this.packageDirForSpec(rawSpec)
    const base = pluginBaseFor(rawSpec, dirInit, dirInit ? this.readPackageJson(dirInit) : {})
    if (!base) throw new Error('缺少插件包名')
    const enabled = Boolean(input?.enabled)
    await this.mutatePluginConfig(list => {
      const existing = list.find(item => matchesPluginEntry(pluginEntryPackage(item), base, rawSpec))
      const cleanSpec = existing ? pluginEntryPackage(existing).replace(/^-/, '') : rawSpec
      const filtered = list.filter(item => !matchesPluginEntry(pluginEntryPackage(item), base, rawSpec))
      filtered.push(enabled ? cleanSpec : `-${cleanSpec}`)
      return filtered
    })
    return { ok: true }
  }

  /* ------------------------------ MCP / Connectors ------------------------------ */

  async mcpsOverview() {
    // 大总管自定义连接器存在 <workspaceDir>/opencode.json 的 mcp.servers（仅大总管 location 加载）；
    // 应用内置连接器（bongproject / magic-scraper）全局常驻，但在大总管里的开关只改大总管会话权限。
    const hubMap = this.hubMcpEntries()
    const globalConfig = this.kernel.readConfigFile()
    const globalMcp = globalConfig.mcp && typeof globalConfig.mcp === 'object' ? globalConfig.mcp : {}

    let live = []
    try {
      const rows = await this.kernel.apiData('GET', '/api/mcp', { query: { 'location[directory]': this.workspaceDir }, timeout: 12000 })
      live = Array.isArray(rows) ? rows : (Array.isArray(rows?.servers) ? rows.servers : [])
    } catch { live = [] }

    const buildServer = (name, raw, builtin, managedBy = '') => {
      const normalized = mcpConfigFromRow(raw)
      const match = live.find(item => String(item?.name || item?.server || item?.id || item?.key || '') === name)
      let status = ''
      let error = ''
      if (match) {
        const st = match.status ?? match.state
        status = typeof st === 'string' ? st : String(st?.status || st?.type || '')
        error = st && typeof st === 'object' ? String(st.error || '') : String(match.error || '')
      }
      const enabled = builtin ? this.state.hubBuiltinMcp[name] !== false : (managedBy === 'plugin' ? status !== 'disabled' : normalized.enabled)
      return {
        name,
        ...normalized,
        enabled,
        builtin,
        managedBy,
        runtime: match ? { status, error, tools: Number(match.tools?.length || match.toolCount || match.toolsCount || 0) } : null
      }
    }

    const servers = []
    for (const [name, raw] of hubMap.entries()) servers.push(buildServer(name, raw, BUILTIN_MCP.has(name)))
    for (const name of BUILTIN_MCP) {
      if (servers.some(s => s.name === name)) continue
      if (globalMcp[name] && typeof globalMcp[name] === 'object') servers.push(buildServer(name, globalMcp[name], true))
    }
    // 插件通过 ctx.mcp 动态注册的 MCP（如 officekit）不在 opencode.json 的 mcp 字段里，也要在连接器页可见并显示真实状态/错误。
    for (const item of live) {
      const name = String(item?.name || item?.server || item?.id || item?.key || '')
      if (!name || servers.some(s => s.name === name)) continue
      servers.push(buildServer(name, {}, false, 'plugin'))
    }
    return { servers }
  }

  async saveMcp(input = {}) {
    const name = String(input.name || '').trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,48}$/.test(name)) throw new Error('名称只能包含字母、数字、-、_，且以字母或数字开头')
    if (BUILTIN_MCP.has(name)) throw new Error(`${name} 是应用内置连接器，不能覆盖`)
    const type = input.type === 'remote' ? 'remote' : 'local'
    let cfg = null
    if (type === 'remote') {
      const url = String(input.url || '').trim()
      if (!/^https?:\/\//i.test(url)) throw new Error('远程 MCP 需要 http(s) URL')
      cfg = { type: 'remote', url, disabled: input.enabled === false }
      if (input.headers && typeof input.headers === 'object' && Object.keys(input.headers).length) cfg.headers = input.headers
    } else {
      const command = Array.isArray(input.command) ? input.command.map(s => String(s).trim()).filter(Boolean) : String(input.command || '').split(/\s+/).filter(Boolean)
      if (!command.length) throw new Error('本地 MCP 需要启动命令')
      cfg = { type: 'local', command, disabled: input.enabled === false }
      if (input.environment && typeof input.environment === 'object' && Object.keys(input.environment).length) cfg.environment = input.environment
    }

    const map = this.hubMcpEntries()
    map.set(name, cfg)
    this.writeHubMcpEntries(map)
    // 只在大总管 location 做运行时挂载/启停，不 location/reload（避免重启其他目录和插件的 MCP）。
    const { disabled, ...restCfg } = cfg
    const scope = { 'location[directory]': this.workspaceDir }
    await this.kernel.request('PUT', `/api/experimental/mcp/${encodeURIComponent(name)}`, {
      query: scope,
      body: { config: { ...restCfg, enabled: !disabled } },
      timeout: 30000
    }).catch(() => {})
    if (disabled) await this.kernel.request('POST', `/api/experimental/mcp/${encodeURIComponent(name)}/disconnect`, { query: scope, timeout: 30000 }).catch(() => {})
    return this.mcpsOverview()
  }

  async removeMcp(nameInput) {
    const name = String(nameInput || '').trim()
    if (BUILTIN_MCP.has(name)) throw new Error('该连接器由 BongProject 自动管理，不可删除（开关仅影响大总管）')
    const map = this.hubMcpEntries()
    if (!map.has(name)) throw new Error('该连接器由插件提供，请在「插件」页停用或卸载对应插件')
    map.delete(name)
    this.writeHubMcpEntries(map)
    const scope = { 'location[directory]': this.workspaceDir }
    await this.kernel.request('POST', `/api/experimental/mcp/${encodeURIComponent(name)}/disconnect`, { query: scope, timeout: 30000 }).catch(() => {})
    await this.kernel.request('DELETE', `/api/experimental/mcp/${encodeURIComponent(name)}`, { query: scope, timeout: 30000 }).catch(() => {})
    return this.mcpsOverview()
  }

  async toggleMcp(input = {}) {
    const name = String(input.name || '').trim()
    const enabled = Boolean(input.enabled)
    if (BUILTIN_MCP.has(name)) {
      if (enabled) delete this.state.hubBuiltinMcp[name]
      else this.state.hubBuiltinMcp[name] = false
      this.saveState()
      await this.kernel.reapplyHubToolsetPermissions?.()
      return this.mcpsOverview()
    }
    const map = this.hubMcpEntries()
    const current = map.get(name)
    if (!current) {
      if (enabled) await this.connectPluginMcps([name])
      else await this.kernel.request('POST', `/api/experimental/mcp/${encodeURIComponent(name)}/disconnect`, { query: { 'location[directory]': this.workspaceDir }, timeout: 60000 }).catch(() => {})
      return this.mcpsOverview()
    }
    map.set(name, { ...current, disabled: !enabled })
    this.writeHubMcpEntries(map)
    if (enabled) await this.connectPluginMcps([name])
    else await this.kernel.request('POST', `/api/experimental/mcp/${encodeURIComponent(name)}/disconnect`, { query: { 'location[directory]': this.workspaceDir }, timeout: 30000 }).catch(() => {})
    return this.mcpsOverview()
  }

  /* ------------------------------ Toolsets ------------------------------ */

  toolsetsOverview() {
    const states = this.state.toolsets || {}
    const groups = TOOLSET_GROUPS.map(group => {
      const actions = group.actions.map(action => ({ action, effect: states[action] || 'default' }))
      const primary = actions[0]?.effect || 'default'
      const mixed = actions.some(a => a.effect !== primary)
      return {
        id: group.id,
        label: group.label,
        description: group.description,
        icon: group.icon,
        actions: actions.map(a => a.action),
        actionStates: actions,
        effect: mixed ? 'mixed' : primary
      }
    })
    return { groups }
  }

  async setToolsetPermission(input = {}) {
    const group = TOOLSET_GROUPS.find(item => item.id === String(input.id || input.groupId || ''))
    if (!group) throw new Error('未知的工具集')
    const effect = String(input.effect || '')
    if (!['default', 'allow', 'ask', 'deny'].includes(effect)) throw new Error('无效的权限档位（可选 default / allow / ask / deny）')
    const next = { ...(this.state.toolsets || {}) }
    for (const action of group.actions) {
      if (effect === 'default') delete next[action]
      else next[action] = effect
    }
    this.state.toolsets = next
    this.saveState()
    await this.kernel.reapplyHubToolsetPermissions?.()
    return this.toolsetsOverview()
  }

  openOpenCodeDb() {
    const file = path.join(this.userData, 'opencode-kernel', 'data', 'opencode', 'opencode.db')
    if (!fs.existsSync(file)) return null
    try {
      const Database = require('better-sqlite3')
      return new Database(file, { readonly: true, fileMustExist: true })
    } catch { return null }
  }

  localDayKey(ms) {
    const d = new Date(Number(ms) || Date.now())
    const p = n => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  }

  hubSessionsInfo(ocDb) {
    const map = new Map()
    if (!ocDb) return map
    let rows = []
    try { rows = ocDb.prepare('SELECT id, title, directory, time_created, time_updated, metadata FROM session_v2 WHERE parent_id IS NULL').all() } catch { return map }
    let knownIds = new Set()
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.userData, 'opencode-kernel', 'hub-sessions.json'), 'utf8'))
      knownIds = new Set(Array.isArray(raw) ? raw.map(String) : Object.keys(raw || {}))
    } catch { /* optional file */ }
    const workspaceDir = path.resolve(this.workspaceDir)
    for (const row of rows) {
      let isHub = row.directory && path.resolve(String(row.directory)) === workspaceDir
      if (!isHub && knownIds.has(String(row.id))) isHub = true
      if (!isHub && row.metadata) {
        try { isHub = JSON.parse(row.metadata)?.bongproject?.hub === true } catch { /* ignore */ }
      }
      if (isHub) map.set(String(row.id), { id: String(row.id), title: String(row.title || '未命名对话'), directory: String(row.directory || this.workspaceDir), created: Number(row.time_created) || 0, updated: Number(row.time_updated) || 0 })
    }
    return map
  }

  querySessionChunks(rowsIds, fn) {
    const out = []
    for (let i = 0; i < rowsIds.length; i += 400) {
      const chunk = rowsIds.slice(i, i + 400)
      const q = chunk.map(() => '?').join(',')
      out.push(...fn(chunk, q))
    }
    return out
  }

  // 资料库：整理主页 AI 各会话里的「产物」（AI edit/write 产出的本地文件）和「上传的文件」（用户附件）。
  libraryHiddenFile() { return path.join(this.rootDir, 'library-hidden.json') }

  libraryHiddenSet() {
    try {
      const arr = JSON.parse(fs.readFileSync(this.libraryHiddenFile(), 'utf8'))
      return new Set(Array.isArray(arr) ? arr.map(String) : [])
    } catch { return new Set() }
  }

  librarySetHidden(input = {}) {
    const paths = Array.isArray(input.paths) ? input.paths.map(String).filter(p => p.startsWith('/')) : []
    const hidden = input.hidden !== false
    const set = this.libraryHiddenSet()
    for (const p of paths) {
      if (hidden) set.add(p)
      else set.delete(p)
    }
    const file = this.libraryHiddenFile()
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify([...set], null, 2)}\n`, 'utf8')
    fs.renameSync(tmp, file)
    return { ok: true, hiddenCount: set.size, updated: paths.length }
  }

  libraryDeleteFile(filePath) {
    const p = path.resolve(String(filePath || ''))
    if (!p || p === '/' || p.split(path.sep).length < 3) throw new Error('无效的文件路径')
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Error('文件不存在或不是普通文件')
    fs.rmSync(p, { force: false })
    this.librarySetHidden({ paths: [p], hidden: true })
    return { ok: true, deleted: p }
  }

  ensureHubToolsMcpConfig(entry) {
    if (!entry || !Array.isArray(entry.command) || !entry.command.length) return false
    const config = this.readHubConfig()
    const mcp = config.mcp && typeof config.mcp === 'object' && !Array.isArray(config.mcp) ? { ...config.mcp } : {}
    const servers = mcp.servers && typeof mcp.servers === 'object' ? { ...mcp.servers } : {}
    const prev = servers['hub-tools'] && typeof servers['hub-tools'] === 'object' ? servers['hub-tools'] : {}
    const next = {
      type: 'local',
      command: entry.command.map(String),
      enabled: true,
      ...(prev.disabled === true ? { disabled: true } : {}),
      environment: { ...(entry.environment || {}) }
    }
    if (JSON.stringify(prev) === JSON.stringify(next)) return false
    servers['hub-tools'] = next
    mcp.servers = servers
    config.mcp = mcp
    this.writeHubConfig(config)
    return true
  }

  officePluginsRoot() {
    return path.join(this.userData, 'hub-ai', 'office-plugins')
  }

  officeVenvDir() {
    return path.join(this.userData, 'office-plugins-venv')
  }

  officePythonBin() {
    return path.join(this.officeVenvDir(), 'bin', 'python')
  }

  ensureBuiltinOfficePlugins(options = {}) {
    const sourceDir = String(options.sourceDir || '').trim()
    const targetRoot = this.officePluginsRoot()
    if (!sourceDir || !fs.existsSync(sourceDir)) return { ok: false, skipped: true, plugins: [] }
    fs.mkdirSync(targetRoot, { recursive: true })
    fs.mkdirSync(path.join(targetRoot, 'bin'), { recursive: true })

    const pluginDirs = []
    for (const sub of fs.readdirSync(sourceDir)) {
      const src = path.join(sourceDir, sub)
      if (!fs.statSync(src).isDirectory()) continue
      let pkg = null
      try { pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')) } catch { continue }
      if (!pkg?.name) continue
      const dst = path.join(targetRoot, pkg.name)
      this.copyOfficePluginTree(src, dst)
      try {
        const specs = this.pluginMcpSpecsForDir(dst, pkg)
        fs.writeFileSync(path.join(dst, '.runtime-mcp.json'), JSON.stringify(specs, null, 2))
      } catch { /* optional */ }
      pluginDirs.push(dst)
    }

    // kimi-slides 本地预览二进制（不随公开仓库分发，若用户本机装有 Kimi.app 则复制一份到隔离插件目录）
    const slidesTarget = path.join(targetRoot, 'bin', 'kimi-slides')
    const slidesSource = '/Applications/Kimi.app/Contents/Resources/resources/kimi-slides'
    try {
      if (fs.existsSync(slidesSource)) {
        const needCopy = !fs.existsSync(slidesTarget) || fs.statSync(slidesTarget).size !== fs.statSync(slidesSource).size
        if (needCopy) {
          const tmp = `${slidesTarget}.tmp-${process.pid}`
          fs.copyFileSync(slidesSource, tmp)
          fs.chmodSync(tmp, 0o755)
          fs.renameSync(tmp, slidesTarget)
        } else {
          fs.chmodSync(slidesTarget, 0o755)
        }
      }
    } catch { /* preview optional */ }

    // 写进大总管专属 workspace/opencode.json 的 plugins（本地绝对路径插件），尊重用户已有的禁用（-路径）条目。
    const config = this.readHubConfig()
    const list = Array.isArray(config.plugins) ? config.plugins.map(String) : []
    const known = new Set(list.map(item => String(item || '').replace(/^-/, '')))
    const nextList = [...list]
    let changed = false
    for (const dir of pluginDirs.sort()) {
      if (!known.has(dir)) { nextList.push(dir); known.add(dir); changed = true }
    }
    if (changed || JSON.stringify(config.plugins || []) !== JSON.stringify(nextList)) {
      config.plugins = nextList
      this.writeHubConfig(config)
      changed = true
    }

    this.officeEnvPromise = Promise.all([this.ensureOfficePythonEnv(), this.ensureOutlookRuntime(), this.ensureKdocsCli()]).then(([venvOk, outlookOk, kdocsOk]) => {
      this.officeRuntimeStatus = { venvOk, outlookOk, kdocsOk }
      return Boolean(venvOk && outlookOk && kdocsOk)
    })
    this.officeEnvPromise.then(async ready => {
      try {
        const didInstall = Boolean(this.officeEnvDidInstall)
        this.officeEnvDidInstall = false
        if (this.kernel?.origin) {
          // 只有本次真的新装了运行时依赖才 reload；插件 ctx.mcp 在目录启动时会自动连接，不再手动 /connect 重杀一遍。
          if (didInstall) await this.refreshPluginsRuntime()
          await this.refreshPluginSkillIds().catch(() => [])
          await this.kernel.reapplyHubToolsetPermissions?.().catch(() => {})
        }
        options.onReady?.(ready)
      } catch { /* best effort */ }
    }).catch(() => {})

    return { ok: true, changed, dir: targetRoot, plugins: pluginDirs.sort(), slidesBin: fs.existsSync(slidesTarget) ? slidesTarget : '' }
  }

  copyOfficePluginTree(src, dst) {
    fs.mkdirSync(dst, { recursive: true })
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name === '__pycache__' || entry.name === '.venv' || entry.name.endsWith('.pyc') || entry.name.startsWith('.DS_Store')) continue
      const s = path.join(src, entry.name)
      const d = path.join(dst, entry.name)
      if (entry.isDirectory()) this.copyOfficePluginTree(s, d)
      else if (entry.isFile()) {
        const st = fs.statSync(s)
        let copy = true
        try { const dt = fs.statSync(d); if (dt.size === st.size && Math.abs(dt.mtimeMs - st.mtimeMs) < 1500) copy = false } catch { /* copy */ }
        if (copy) {
          fs.copyFileSync(s, d)
          try { fs.utimesSync(d, st.atime, st.mtime) } catch { /* ignore */ }
        }
      }
    }
  }

  async ensureOfficePythonEnv() {
    const py = this.officePythonBin()
    if (!fs.existsSync(py)) fs.mkdirSync(this.officeVenvDir(), { recursive: true })
    const checkCode = 'import pptx, docx, openpyxl, reportlab, pypdf, pdfplumber'
    if (fs.existsSync(py)) {
      const ok = await this.runProcess(py, ['-c', checkCode], { timeout: 20000 })
      if (ok.code === 0) return true
    }
    const uvHome = path.join(os.homedir(), '.local', 'bin', 'uv')
    const uv = (fs.existsSync(uvHome) ? uvHome : '') || this.findExecutable('uv')
    if (!uv) return false
    const env = { ...process.env, PATH: [path.dirname(uv), process.env.PATH || '', '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin'].join(path.delimiter) }
    const venv = await this.runProcess(uv, ['venv', this.officeVenvDir(), '--python', '3.12'], { timeout: 120000, env })
    if (venv.code !== 0) return false
    const pkgs = [
      'python-docx', 'lxml', 'openpyxl', 'pandas', 'xlsxwriter', 'reportlab', 'markdown2', 'pygments',
      'pypdf', 'pdfplumber', 'pikepdf', 'python-pptx', 'pillow', 'matplotlib'
    ]
    for (const indexUrl of ['https://pypi.tuna.tsinghua.edu.cn/simple', 'https://pypi.org/simple']) {
      const install = await this.runProcess(uv, ['pip', 'install', '--python', py, '--index-url', indexUrl, ...pkgs], { timeout: 300000, env })
      if (install.code === 0) {
        this.officeEnvDidInstall = true
        return true
      }
    }
    return false
  }

  outlookNodeBinary() {
    for (const p of [path.join(os.homedir(), '.local', 'bin', 'node'), '/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']) {
      if (p && fs.existsSync(p)) return p
    }
    const found = this.findExecutable('node')
    return found || process.execPath
  }

  outlookRuntimeDir() {
    return path.join(this.userData, 'outlook-mcp-runtime')
  }

  outlookServerEntry() {
    return path.join(this.outlookRuntimeDir(), 'node_modules', '@softeria', 'ms-365-mcp-server', 'dist', 'index.js')
  }

  async ensureOutlookRuntime() {
    const entry = this.outlookServerEntry()
    fs.mkdirSync(path.join(this.userData, 'outlook-mcp', 'logs'), { recursive: true })
    if (fs.existsSync(entry)) return true
    const homeNpm = path.join(os.homedir(), '.local', 'bin', 'npm')
    const npmBin = [homeNpm, '/opt/homebrew/bin/npm', '/usr/local/bin/npm'].find(p => fs.existsSync(p)) || this.findExecutable('npm')
    if (!npmBin) return false
    fs.mkdirSync(this.outlookRuntimeDir(), { recursive: true })
    const env = { ...process.env, PATH: [path.dirname(npmBin), path.join(os.homedir(), '.local', 'bin'), process.env.PATH || '', '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin'].join(path.delimiter) }
    const res = await this.runProcess(npmBin, ['install', '--prefix', this.outlookRuntimeDir(), '@softeria/ms-365-mcp-server@0.208.1', '--no-audit', '--no-fund', '--ignore-scripts'], { timeout: 240000, env })
    const ok = res.code === 0 && fs.existsSync(entry)
    if (ok) this.officeEnvDidInstall = true
    return ok
  }

  async ensureKdocsCli() {
    const target = path.join(this.userData, 'kdocs-cli', 'bin', 'kdocs-cli')
    if (fs.existsSync(target)) return true
    const setupScript = path.join(this.officePluginsRoot(), 'kdocs', 'skills', 'kdocs', 'scripts', 'setup.sh')
    if (!fs.existsSync(setupScript)) return false
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const env = { ...process.env, KDOCS_CLI_DIR: path.dirname(target), PATH: `${process.env.PATH || ''}:/usr/bin:/bin` }
    const res = await this.runProcess('bash', [setupScript], { timeout: 120000, env })
    const ok = res.code === 0 && fs.existsSync(target)
    if (ok) this.officeEnvDidInstall = true
    return ok
  }

  libraryItems(options = {}) {
    const kindFilter = ['artifact', 'upload'].includes(options.kind) ? options.kind : 'all'
    const needle = String(options.query || '').trim().toLowerCase()
    const offset = Math.max(0, Number(options.offset) || 0)
    const limit = Math.min(120, Math.max(1, Number(options.limit) || 60))
    const uploads = new Map()
    const artifacts = new Map()
    const internalDirs = [
      path.join(this.userData, 'opencode-kernel'),
      path.join(this.userData, 'hub-ai', 'learned'),
      path.join(this.userData, 'hub-ai', 'skills'),
      path.join(this.userData, 'opencode-media'),
      path.join(this.userData, 'learning')
    ].map(d => `${path.resolve(d)}${path.sep}`)
    const isExternalPath = p => {
      const abs = path.resolve(p)
      return !internalDirs.some(d => abs.startsWith(d)) && !path.basename(abs).startsWith('.')
    }
    const pushEntry = (map, item) => {
      if (!item?.path || !path.isAbsolute(item.path)) return
      const prev = map.get(item.path)
      if (!prev || item.ts >= prev.ts) map.set(item.path, { ...item, ts: Math.max(item.ts || 0, prev?.ts || 0) })
    }

    const ocDb = this.openOpenCodeDb()
    try {
      if (ocDb) {
        const sessionsMap = this.hubSessionsInfo(ocDb)
        const ids = [...sessionsMap.keys()]
        if (ids.length) {
          const userRows = this.querySessionChunks(ids, (chunk, q) => {
            try { return ocDb.prepare(`SELECT session_id, time_created, data FROM session_message WHERE type = 'user' AND session_id IN (${q}) ORDER BY time_created ASC`).all(...chunk) } catch { return [] }
          })
          for (const row of userRows) {
            let d = null
            try { d = JSON.parse(row.data) } catch { continue }
            if (!d) continue
            const sInfo = sessionsMap.get(String(row.session_id))
            const ts = Number(row.time_created) || Date.now()
            const blockNames = new Set()
            const text = String(d.text || '')
            const m = text.match(/<bongproject_attachments>([\s\S]*?)<\/bongproject_attachments>/)
            if (m) {
              for (const line of m[1].split('\n')) {
                const v = line.trim()
                if (!v.startsWith('{')) continue
                try {
                  const obj = JSON.parse(v)
                  const p = String(obj.path || '')
                  if (obj.name) blockNames.add(String(obj.name))
                  if (p && fs.existsSync(p)) pushEntry(uploads, { kind: 'upload', name: String(obj.name || path.basename(p)), path: p, ts, sessionId: row.session_id, sessionTitle: sInfo?.title || '' })
                } catch { /* skip malformed line */ }
              }
            }
            // 兼容修复前把 base64 直接存进 OpenCode message.files 的旧附件：落盘到 opencode-media/library 供打开预览。
            for (const f of Array.isArray(d.files) ? d.files : []) {
              const name = String(f?.name || f?.filename || '附件')
              if (blockNames.has(name)) continue
              let rawB64 = typeof f.data === 'string' ? f.data : ''
              if (!rawB64 && typeof f.uri === 'string' && f.uri.startsWith('data:')) rawB64 = f.uri.slice(f.uri.indexOf(',') + 1)
              if (!rawB64 || rawB64.length > 110 * 1024 * 1024) continue
              try {
                const buf = Buffer.from(rawB64, 'base64')
                if (!buf.length || buf.length > 80 * 1024 * 1024) continue
                const sha = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)
                const safeName = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 160) || 'attachment'
                const targetDir = path.join(this.userData, 'opencode-media', 'library', sha)
                const target = path.join(targetDir, safeName)
                if (!fs.existsSync(target)) {
                  fs.mkdirSync(targetDir, { recursive: true })
                  fs.writeFileSync(target, buf)
                }
                pushEntry(uploads, { kind: 'upload', name, path: target, ts, sessionId: row.session_id, sessionTitle: sInfo?.title || '' })
              } catch { /* skip unreadable file blob */ }
            }
          }

          const toolRows = this.querySessionChunks(ids, (chunk, q) => {
            try { return ocDb.prepare(`SELECT session_id, time_created, data FROM session_part WHERE type = 'tool' AND session_id IN (${q})`).all(...chunk) } catch { return [] }
          })
          const fileTools = new Set(['edit', 'write', 'multiedit', 'patch', 'apply_patch'])
          for (const row of toolRows) {
            let d = null
            try { d = JSON.parse(row.data) } catch { continue }
            if (!d || !fileTools.has(String(d.tool || d.name || '').toLowerCase())) continue
            const st = d.state || {}
            if (st.status && st.status !== 'completed') continue
            const rawP = st.input?.path || st.input?.file_path || st.input?.filePath || ''
            if (!rawP) continue
            const sessionDir = sessionsMap.get(String(row.session_id))?.directory || this.workspaceDir
            const p = path.resolve(sessionDir, String(rawP))
            if (!isExternalPath(p) || !fs.existsSync(p)) continue
            const sInfo = sessionsMap.get(String(row.session_id))
            pushEntry(artifacts, { kind: 'artifact', name: path.basename(p), path: p, ts: Number(row.time_created) || 0, sessionId: row.session_id, sessionTitle: sInfo?.title || '' })
          }
        }
      }
    } finally {
      try { ocDb?.close() } catch { /* ignore */ }
    }

    // 工作目录根下直接生成的常规文件也归入产物。
    try {
      for (const name of fs.readdirSync(this.workspaceDir)) {
        if (name.startsWith('.') || name === 'opencode.json') continue
        const p = path.join(this.workspaceDir, name)
        const st = fs.statSync(p)
        if (st.isFile() && isExternalPath(p)) pushEntry(artifacts, { kind: 'artifact', name, path: p, ts: st.mtimeMs, sessionId: '', sessionTitle: '' })
      }
    } catch { /* ignore */ }

    const finalize = map => {
      const out = []
      for (const item of map.values()) {
        try {
          const st = fs.statSync(item.path)
          if (!st.isFile() || st.size <= 0) continue
          const ext = path.extname(item.name).replace(/^\./, '').toUpperCase() || 'FILE'
          out.push({ ...item, size: st.size, mtimeMs: Math.max(Number(item.ts) || 0, st.mtimeMs || 0), ext })
        } catch { /* file deleted meanwhile */ }
      }
      out.sort((a, b) => b.mtimeMs - a.mtimeMs)
      return out
    }
    const artifactList = finalize(artifacts)
    const uploadList = finalize(uploads)
    const hiddenSet = this.libraryHiddenSet()
    const all = [...artifactList, ...uploadList].sort((a, b) => b.mtimeMs - a.mtimeMs).filter(item => !hiddenSet.has(item.path))
    const matches = item => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false
      if (!needle) return true
      return `${item.name} ${item.path} ${item.sessionTitle}`.toLowerCase().includes(needle)
    }
    const filtered = all.filter(matches)
    const slice = filtered.slice(offset, offset + limit).map(item => {
      const isImg = ['PNG', 'JPG', 'JPEG', 'GIF', 'WEBP'].includes(item.ext)
      let imageDataUrl = ''
      if (isImg && item.size <= 1.2 * 1024 * 1024) {
        try {
          const mime = item.ext === 'PNG' ? 'image/png' : item.ext === 'GIF' ? 'image/gif' : item.ext === 'WEBP' ? 'image/webp' : 'image/jpeg'
          imageDataUrl = `data:${mime};base64,${fs.readFileSync(item.path).toString('base64')}`
        } catch { imageDataUrl = '' }
      }
      return { ...item, imageDataUrl }
    })
    return {
      items: slice,
      total: filtered.length,
      counts: { all: all.length, artifact: artifactList.length, upload: uploadList.length }
    }
  }

  // 「我的 AI」：陪伴统计、亲密度/成长度日历热力图数据、成长日志（learned skills + 复盘）、hub Token 用量。
  aiProfile() {
    const ocDb = this.openOpenCodeDb()
    let userRows = []
    let sessionsMap = new Map()
    try {
      if (ocDb) {
        sessionsMap = this.hubSessionsInfo(ocDb)
        const ids = [...sessionsMap.keys()]
        if (ids.length) {
          userRows = this.querySessionChunks(ids, (chunk, q) => {
            try { return ocDb.prepare(`SELECT session_id, time_created FROM session_message WHERE type = 'user' AND session_id IN (${q})`).all(...chunk) } catch { return [] }
          })
        }
      }
    } finally {
      try { ocDb?.close() } catch { /* ignore */ }
    }

    const userByDay = new Map()
    let minUserTs = 0
    for (const row of userRows) {
      const ms = Number(row.time_created) || 0
      if (ms <= 0) continue
      const day = this.localDayKey(ms)
      userByDay.set(day, (userByDay.get(day) || 0) + 1)
      if (!minUserTs || ms < minUserTs) minUserTs = ms
    }
    const now = new Date()
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const firstDate = minUserTs ? new Date(minUserTs) : todayStart
    const firstStart = new Date(firstDate.getFullYear(), firstDate.getMonth(), firstDate.getDate())
    const daysTogether = Math.max(1, Math.round((todayStart.getTime() - firstStart.getTime()) / 86400000) + 1)

    let streak = 0
    const cursor = new Date(todayStart)
    if (!userByDay.get(this.localDayKey(cursor.getTime()))) cursor.setDate(cursor.getDate() - 1)
    while (userByDay.get(this.localDayKey(cursor.getTime()))) {
      streak += 1
      cursor.setDate(cursor.getDate() - 1)
    }

    // 53 周 × 7 天网格（从周日起始到今日）。
    const heatStart = new Date(todayStart)
    heatStart.setDate(heatStart.getDate() - (53 * 7 - 1))
    heatStart.setDate(heatStart.getDate() - heatStart.getDay())

    const root = this.learningService?.hubSkillsDir || path.join(this.userData, 'hub-ai', 'learned', 'skill')
    const learnedSkills = []
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const file = path.join(root, entry.name, 'SKILL.md')
        try {
          const raw = fs.readFileSync(file, 'utf8')
          const meta = parseFrontmatter(raw)
          const st = fs.statSync(file)
          const updatedAt = Number(st.mtimeMs) || 0
          const createdAt = (Number(st.birthtimeMs) > 0 && Number(st.birthtimeMs) <= updatedAt + 1000) ? Number(st.birthtimeMs) : updatedAt
          learnedSkills.push({ dir: entry.name, name: String(meta.name || entry.name), description: String(meta.description || ''), createdAt, updatedAt })
        } catch { /* unreadable skill */ }
      }
    } catch { /* no learned dir yet */ }

    const hubIds = new Set([...sessionsMap.keys()])
    const reviews = (this.learningService?.state?.reviews || [])
      .map(r => ({ ts: Date.parse(r.at || '') || 0, ok: r.ok !== false, summary: String(r.summary || ''), hub: r.hub === true || hubIds.has(String(r.sessionId || '')) }))
      .filter(r => r.ts > 0 && r.hub)

    const growthByDay = new Map()
    const addGrowth = ms => { const day = this.localDayKey(ms); growthByDay.set(day, (growthByDay.get(day) || 0) + 1) }
    for (const s of learnedSkills) {
      addGrowth(s.createdAt)
      if (s.updatedAt - s.createdAt > 60_000) addGrowth(s.updatedAt)
    }
    for (const r of reviews) addGrowth(r.ts)

    const heatmaps = []
    let maxI = 0
    let maxG = 0
    const rawHeat = []
    for (let t = heatStart.getTime(); t <= todayStart.getTime(); t += 86400_000) {
      const day = this.localDayKey(t)
      const i = userByDay.get(day) || 0
      const g = growthByDay.get(day) || 0
      maxI = Math.max(maxI, i)
      maxG = Math.max(maxG, g)
      rawHeat.push({ date: day, intimacy: i, growth: g })
    }
    const levelOf = (v, max) => {
      if (!v || !max) return 0
      const r = v / max
      return r >= 0.75 ? 4 : r >= 0.5 ? 3 : r >= 0.25 ? 2 : 1
    }
    for (const d of rawHeat) heatmaps.push({ ...d, intimacyLevel: levelOf(d.intimacy, maxI), growthLevel: levelOf(d.growth, maxG) })

    const events = []
    for (const s of learnedSkills) {
      events.push({ ts: s.createdAt, kind: 'skill-new', name: s.name, description: s.description, title: `学会新技能「${s.name}」` })
      if (s.updatedAt - s.createdAt > 60_000) events.push({ ts: s.updatedAt, kind: 'skill-update', name: s.name, description: s.description, title: `打磨技能「${s.name}」` })
    }
    for (const r of reviews) events.push({ ts: r.ts, kind: 'review', name: '', description: r.summary, title: r.ok ? '完成一次自我复盘' : '一次自我复盘未完成', summary: r.summary })
    events.sort((a, b) => b.ts - a.ts)

    const groupMap = new Map()
    const dayLabel = day => {
      const [y, m, d] = day.split('-').map(Number)
      return `${y}年${m}月${d}日`
    }
    for (const e of events) {
      const day = this.localDayKey(e.ts)
      if (!groupMap.has(day)) groupMap.set(day, { date: day, label: dayLabel(day), items: [] })
      groupMap.get(day).items.push(e)
    }
    const journal = [...groupMap.values()].sort((a, b) => b.date.localeCompare(a.date)).map(g => {
      const newSkills = g.items.filter(i => i.kind === 'skill-new')
      const updSkills = g.items.filter(i => i.kind === 'skill-update')
      const revs = g.items.filter(i => i.kind === 'review')
      const parts = []
      if (newSkills.length) {
        const names = newSkills.map(i => `「${i.name}」`).join('、')
        const desc = newSkills[0]?.description ? `，比如${newSkills[0].description.replace(/[。；;]+$/, '')}` : ''
        parts.push(`这一天我学会了 ${newSkills.length} 项新技能：${names}${desc}。`)
      }
      if (updSkills.length) parts.push(`还更新打磨了 ${updSkills.map(i => `「${i.name}」`).join('、')} 的使用经验。`)
      if (revs.length) {
        const snippet = String(revs[0].summary || '').replace(/\s+/g, ' ').slice(0, 140)
        parts.push(`另外完成了 ${revs.length} 次对话复盘${snippet ? `，记录：${snippet}${revs[0].summary.length > 140 ? '…' : ''}` : ''}。`)
      }
      return { date: g.date, label: g.label, summaryText: parts.join('') || '这一天记录了使用过程中的点滴经验。', skills: g.items.filter(i => i.kind !== 'review').map(i => ({ name: i.name, description: i.description, kind: i.kind, title: i.title })), reviews: revs.map(r => r.summary).filter(Boolean) }
    })

    const learningInfo = this.learningService?.info?.({ hub: true }) || { enabled: true }
    const originTs = learnedSkills.length ? Math.min(...learnedSkills.map(s => s.createdAt)) : (minUserTs || Date.now())
    const learningEnabled = Boolean(learningInfo.enabled)
    const timeline = [
      { id: 'ongoing', label: learningEnabled ? '持续自我学习…' : '自我学习已暂停', sub: '' },
      ...journal.map(g => ({ id: g.date, label: g.label, sub: '' })),
      { id: 'origin', label: '开启自我学习', sub: dayLabel(this.localDayKey(originTs)) }
    ]

    let tokenUsage = null
    try { tokenUsage = this.tokenUsageProvider ? this.tokenUsageProvider(0) : null } catch { tokenUsage = null }

    return {
      stats: {
        daysTogether,
        totalChats: userRows.length,
        sessionCount: sessionsMap.size,
        streak,
        learnedCount: learnedSkills.length,
        reviewCount: reviews.length
      },
      learningEnabled,
      heatmaps,
      journal,
      timeline,
      defaultSelectedId: journal[0]?.date || 'ongoing',
      recentSkills: learnedSkills.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8).map(s => ({ name: s.name, description: s.description })),
      tokenUsage
    }
  }

  overview() {
    const learningInfo = this.learningService?.info?.() || null
    return {
      skills: this.listSkills(),
      skillsDir: this.skillsDir,
      learningSkillsDir: this.hubLearningDir(),
      hermesDir: path.join(this.home, '.hermes', 'skills'),
      workspaceDir: this.workspaceDir,
      learning: learningInfo ? {
        enabled: Boolean(learningInfo.enabled),
        todayCount: learningInfo.todayCount,
        reviewing: Boolean(learningInfo.reviewing)
      } : null
    }
  }
}

module.exports = { HubCapabilitiesService, TOOLSET_GROUPS, slugifySkillName }
