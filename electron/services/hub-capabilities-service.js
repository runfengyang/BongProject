const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { parseFrontmatter } = require('./learning-service')

const SKILLS_CATALOG_URL = 'https://nousresearch.github.io/hermes-agent/docs/api/skills.json'
const CATALOG_TTL_MS = 30 * 60_000
const MARKET_TTL_MS = 10 * 60_000
const MAX_SKILL_FILES = 60
const MAX_FILE_BYTES = 8 * 1024 * 1024
const BUILTIN_MCP = new Set(['bongproject', 'magic-scraper'])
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
        hubBuiltinMcp: parsed.hubBuiltinMcp && typeof parsed.hubBuiltinMcp === 'object' ? parsed.hubBuiltinMcp : {}
      }
    } catch {
      return { disabled: [], sources: {}, toolsets: {}, hubBuiltinMcp: {} }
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
    const allowedIds = [...new Set([...enabledHubIds, ...enabledLearnIds, ...bundled, 'opencode', 'report'])]
    return { allHubIds, allHubLearnIds, allowedIds }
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
    if (!this.kernel) return
    await this.kernel.request('POST', '/api/location/reload', { timeout: 120000 }).catch(() => {})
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

  async pluginsOverview() {
    // 插件只写在大总管专属工作目录的 opencode.json（location = workspaceDir），项目目录不会加载。
    const config = this.readHubConfig()
    const entries = Array.isArray(config.plugins) ? config.plugins : []
    let live = []
    try {
      const rows = await this.kernel.apiData('GET', '/api/plugin', { query: { 'location[directory]': this.workspaceDir }, timeout: 10000 })
      live = Array.isArray(rows) ? rows : []
    } catch { live = [] }

    const findLive = base => live.find(item => {
      const target = String(item?.source?.target || item?.id || '')
      return target === base || pluginBaseName(target) === base
    })

    const byBase = new Map()
    for (const entry of entries) {
      const spec = pluginEntryPackage(entry)
      if (!spec) continue
      const isDisabled = spec.startsWith('-')
      const base = pluginBaseName(spec)
      const runtime = isDisabled ? null : findLive(base)
      byBase.set(base, {
        id: runtime?.id || base,
        packageName: base,
        spec,
        options: typeof entry === 'object' && entry?.options ? entry.options : undefined,
        disabled: isDisabled,
        runtime: runtime ? {
          type: runtime.source?.type || 'package',
          version: runtime.source?.version || '',
          status: runtime.state?.status || 'active',
          error: runtime.state?.error || '',
          features: runtime.features || {}
        } : null
      })
    }
    const plugins = [...byBase.values()]
    for (const runtime of live) {
      if (runtime?.source?.type !== 'package') continue
      const base = pluginBaseName(String(runtime.source?.target || runtime.id || ''))
      if (plugins.some(p => p.packageName === base || p.id === runtime.id)) continue
      plugins.push({
        id: runtime.id || base,
        packageName: base,
        spec: runtime.source?.target || base,
        disabled: false,
        runtime: {
          type: 'package',
          version: runtime.source?.version || '',
          status: runtime.state?.status || 'active',
          error: runtime.state?.error || '',
          features: runtime.features || {}
        }
      })
    }
    return { plugins, rawCount: entries.length }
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
    await this.kernel.request('POST', '/api/location/reload', { timeout: 120000 }).catch(() => {})
  }

  async installPlugin(specInput) {
    const spec = String(typeof specInput === 'object' ? specInput?.package || specInput?.name || '' : specInput || '').trim()
    if (!spec || /\s/.test(spec)) throw new Error('无效的插件包名')
    const base = pluginBaseName(spec)
    await this.mutatePluginConfig(list => {
      const filtered = list.filter(item => pluginBaseName(pluginEntryPackage(item)) !== base)
      filtered.push(spec)
      return filtered
    })
    const deadline = Date.now() + 35000
    let last = null
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 1800))
      last = await this.pluginsOverview().catch(() => null)
      const hit = last?.plugins?.find(p => p.packageName === base && p.runtime)
      if (hit) {
        if (hit.runtime.status === 'failed' && hit.runtime.error) throw new Error(`插件加载失败：${hit.runtime.error}`)
        return { ok: true, plugin: hit }
      }
    }
    return { ok: true, pending: true, message: `「${base}」已写入 OpenCode 插件配置，内核正在后台安装（首次下载 npm 包可能需要约 1 分钟，稍后点「刷新」查看状态）。` }
  }

  async removePlugin(specInput) {
    const base = pluginBaseName(typeof specInput === 'object' ? specInput?.packageName || specInput?.spec : specInput)
    if (!base) throw new Error('缺少插件包名')
    await this.mutatePluginConfig(list => list.filter(item => pluginBaseName(pluginEntryPackage(item)) !== base))
    return { ok: true }
  }

  async setPluginEnabled(input) {
    const base = pluginBaseName(input?.packageName || input?.spec || input?.package)
    if (!base) throw new Error('缺少插件包名')
    const enabled = Boolean(input?.enabled)
    await this.mutatePluginConfig(list => {
      const filtered = list.filter(item => pluginBaseName(pluginEntryPackage(item)) !== base)
      filtered.push(enabled ? base : `-${base}`)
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

    const buildServer = (name, raw, builtin) => {
      const normalized = mcpConfigFromRow(raw)
      const enabled = builtin ? this.state.hubBuiltinMcp[name] !== false : normalized.enabled
      const match = live.find(item => String(item?.name || item?.server || item?.id || item?.key || '') === name)
      let status = ''
      if (match) {
        const st = match.status ?? match.state
        status = typeof st === 'string' ? st : String(st?.type || st?.status || '')
      }
      return {
        name,
        ...normalized,
        enabled,
        builtin,
        runtime: match ? { status, tools: Number(match.tools?.length || match.toolCount || match.toolsCount || 0) } : null
      }
    }

    const servers = []
    for (const [name, raw] of hubMap.entries()) servers.push(buildServer(name, raw, BUILTIN_MCP.has(name)))
    for (const name of BUILTIN_MCP) {
      if (servers.some(s => s.name === name)) continue
      if (globalMcp[name] && typeof globalMcp[name] === 'object') servers.push(buildServer(name, globalMcp[name], true))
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
    await this.refreshSkillRuntime()
    return this.mcpsOverview()
  }

  async removeMcp(nameInput) {
    const name = String(nameInput || '').trim()
    if (BUILTIN_MCP.has(name)) throw new Error('该连接器由 BongProject 自动管理，不可删除（开关仅影响大总管）')
    const map = this.hubMcpEntries()
    if (!map.has(name)) return this.mcpsOverview()
    map.delete(name)
    this.writeHubMcpEntries(map)
    await this.refreshSkillRuntime()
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
    if (!current) throw new Error(`未找到连接器 ${name}`)
    map.set(name, { ...current, disabled: !enabled })
    this.writeHubMcpEntries(map)
    await this.refreshSkillRuntime()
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
