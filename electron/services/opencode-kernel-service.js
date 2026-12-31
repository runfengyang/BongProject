const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { pathToFileURL, fileURLToPath } = require('node:url')
const Database = require('better-sqlite3')

const START_TIMEOUT = 30000
const REQUEST_TIMEOUT = 20000
const UPLOAD_LIMIT = 200 * 1024 * 1024
// 与 chat-service.js 的 OPENCODE_SYNC_VERSION 保持一致；v4 写入真实压缩后上下文 tokensAfterReal 并去重压缩卡片。
// v5 在 metadata 写入 itemId / stepId，文本 created_at 对齐文本 part 起点，供按 itemId 精确去重与按步骤穿插。
// v6 把对话活动时间 activityAt（最后一条 user/assistant 消息时间）与 kernel time.updated（存 sync_meta.kernelUpdatedAt）分开。
const OPENCODE_SYNC_VERSION = 6
// 全局技能清单瘦身（skill-listing.json 可关闭）：OpenCode 每个会话都会把已注册技能的
// name+description 注入 system prompt，用户 ~/.agents/skills 等目录里的几百个通用技能约 3 万 tokens。
// 把它们镜像到 profile/skill-index/，仅在 frontmatter 加 metadata.opencode/autoinvoke: false（不进自动清单，
// 但仍在 /api/skill 与 skill 工具里可加载），只保留常用白名单自动列出。
const SKILL_LISTING_VERSION = 1
// 注意：不要把 using-superpowers / brainstorming / test-driven-development 等强制流程技能放进默认自动列表——
// 它们要求模型每次回复前必须先调用技能，压缩失忆后会被反复全文重载（单次数万 token）导致上下文循环爆炸。
// 这些技能仍保留在 skill 工具可解析与按需加载范围内（autoinvoke: false 只是不进 core/skill-guidance 列表）。
const DEFAULT_SKILL_AUTO_LIST = [
  'bongproject', 'writing-style-english',
  'pdf', 'plot-style', 'data_coding_style', 'get-available-resources',
  'latex-document-skill', 'parallel-web', 'finance-library',
  'my-chinese-style', 'latex-table', 'blocked-page-recovery', 'paper-taste', 'docx',
  'improve-writing', 'bencho-ui', 'statistical-analysis', 'grounded-citations', 'writing-skills',
  'ponytail', 'matlab', 'citation-management', 'audit-paper'
]
const MEDIA_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown',
  '.csv': 'text/csv', '.json': 'application/json', '.zip': 'application/zip'
}

function normalizeRoot(value) {
  return String(value || '').replace(/\/+$/, '') || '/'
}

// 已落定的原始消息才能写进本地索引：流式中的 assistant 还没有 time.completed，内容会继续增长。
function isSettledMessage(message) {
  if (!message?.id) return false
  const type = String(message.type || '')
  if (type === 'assistant') return Boolean(message.time?.completed)
  return type === 'user' || type === 'idle' || type === 'compaction' || type === 'error'
}

// 去掉末尾仍在流式的 assistant：写了会留半截，留到下一轮从旧断点重发又会在本地追加出第二份整段重复。
// 等它完成（带 completed 时间戳）后再随下一次同步一次性写入。
function settledSyncMessages(messages) {
  const list = Array.isArray(messages) ? messages : []
  const last = list[list.length - 1]
  if (last && String(last.type || '') === 'assistant' && !last.time?.completed) return list.slice(0, -1)
  return list
}

// 目录下带 SKILL.md 的一级子目录（OpenCode 的 skill 扫描规则：遇到 SKILL.md 就不再往下钻）。
function skillDirsIn(root) {
  const found = new Map()
  if (!root) return found
  let entries = []
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return found }
  for (const entry of entries) {
    const id = String(entry.name || '')
    if (!id || id.startsWith('.')) continue
    const dir = path.join(root, id)
    try {
      if (fs.statSync(dir).isDirectory() && fs.statSync(path.join(dir, 'SKILL.md')).isFile()) found.set(id, dir)
    } catch { /* 不是技能目录 */ }
  }
  return found
}

// 给 SKILL.md frontmatter 加 metadata.opencode/autoinvoke: false（不进技能自动清单，仍可按 id 加载）。
function markSkillAutoinvoke(text) {
  const source = String(text || '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source)
  if (!match) return source
  const fm = match[1].replace(/\r\n?/g, '\n')
  if (/^[ \t]*opencode\/autoinvoke\s*:/m.test(fm)) return source
  if (/^disable-model-invocation\s*:/m.test(fm)) return source
  if (/^metadata:[ \t]*\S/m.test(fm)) return source
  const lines = fm.split('\n')
  const metaIndex = lines.findIndex(line => /^metadata:[ \t]*$/.test(line))
  let next = ''
  if (metaIndex >= 0) {
    let cursor = metaIndex + 1
    let last = metaIndex
    let indent = ''
    while (cursor < lines.length) {
      const line = lines[cursor]
      if (!line.trim()) { cursor += 1; continue }
      if (!/^[ \t]/.test(line)) break
      if (!indent) indent = /^[ \t]+/.exec(line)[0]
      last = cursor
      cursor += 1
    }
    if (!indent) indent = '  '
    lines.splice(last + 1, 0, `${indent}opencode/autoinvoke: false`)
    next = lines.join('\n')
  } else {
    next = `${fm}\nmetadata:\n  opencode/autoinvoke: false`
  }
  return source.replace(match[0], `---\n${next}\n---`)
}

function mediaTypeOf(name, fallback) {
  if (fallback) return fallback
  return MEDIA_TYPES[path.extname(String(name || '')).toLowerCase()] || 'application/octet-stream'
}

function parseModelRef(value) {
  const raw = String(value || '').trim()
  if (!raw) return null
  const slash = raw.indexOf('/')
  if (slash > 0) return { providerID: raw.slice(0, slash), id: raw.slice(slash + 1) }
  return { providerID: 'opencode', id: raw }
}

function modelKey(ref) {
  if (!ref) return ''
  if (typeof ref === 'string') {
    const raw = ref.trim()
    if (!raw) return ''
    return raw.includes('/') ? raw : `opencode/${raw}`
  }
  const provider = ref.providerID || ref.provider || 'opencode'
  const id = ref.modelID || ref.id || ref.model || ''
  return id ? `${provider}/${id}` : ''
}

// OpenCode 用 variant: 'default' 表示「不指定档位」，这里统一归一成空字符串，展示层再回退到模型默认档位。
function variantOf(model) {
  const value = String(model?.variant || '')
  return value === 'default' ? '' : value
}

function errorText(payload, status) {
  if (!payload) return `OpenCode 请求失败（HTTP ${status}）`
  if (typeof payload === 'string') return payload
  if (payload.message) return String(payload.message)
  if (payload.error?.message) return String(payload.error.message)
  if (payload._tag) return `${payload._tag}（HTTP ${status}）`
  return `OpenCode 请求失败（HTTP ${status}）`
}

class OpenCodeApiError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'OpenCodeApiError'
    this.code = options.code || 0
    this.status = options.status || 0
    this.details = options.details
  }
}

function resolveBundledBinary() {
  if (process.env.OPENCODE_BIN && fs.existsSync(process.env.OPENCODE_BIN)) return process.env.OPENCODE_BIN
  const packaged = process.resourcesPath ? path.join(process.resourcesPath, 'opencode-runtime', 'opencode') : ''
  const dev = path.join(__dirname, '..', '..', 'vendor', 'opencode-runtime', 'opencode')
  if (packaged && fs.existsSync(packaged)) return packaged
  return dev
}

const TOOL_NAME_MAP = {
  bash: 'Bash', shell: 'Bash', exec: 'Bash',
  read: 'Read', read_file: 'Read',
  write: 'Write', write_file: 'Write',
  edit: 'Edit', edit_file: 'Edit', multiedit: 'MultiEdit',
  apply_patch: 'apply_patch', patch: 'patch',
  glob: 'Glob', grep: 'Grep',
  websearch: 'web_search', webfetch: 'WebFetch', web_fetch: 'WebFetch',
  todowrite: 'TodoWrite', todoread: 'TodoRead',
  task: 'Agent', agent: 'Agent', skill: 'Skill',
  question: 'AskUserQuestion'
}

function normalizeToolName(name) {
  const raw = String(name || 'tool')
  return TOOL_NAME_MAP[raw.toLowerCase()] || raw
}

function normalizeTodos(items) {
  if (!Array.isArray(items)) return []
  return items.map((item, index) => ({
    id: String(item?.id ?? index),
    content: String(item?.content ?? item?.text ?? item?.title ?? ''),
    status: String(item?.status ?? 'pending')
  }))
}

function todoUiItems(input) {
  let value = input
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { value = null }
  }
  const source = Array.isArray(value)
    ? value
    : Array.isArray(value?.todos)
      ? value.todos
      : Array.isArray(value?.items)
        ? value.items
        : []
  return normalizeTodos(source)
    .filter(item => item.content)
    .map(item => ({
      id: item.id,
      title: item.content,
      content: item.content,
      status: item.status === 'completed' ? 'done' : item.status
    }))
}

function latestTodosFromTurns(turns = []) {
  let latest = []
  for (const turn of turns || []) {
    for (const item of turn?.items || []) {
      if (item?.type !== 'tool_call') continue
      const items = Array.isArray(item?.display?.items) ? item.display.items : []
      if (item.display?.kind !== 'todo_list' || !items.length) continue
      latest = todoUiItems(items)
    }
  }
  return latest
}

function taskFromShellJob(job = {}) {
  const id = String(job.shellID || job.id || '')
  if (!id) return null
  const status = String(job.status || '')
  const running = status === 'running' || status === 'pending' || status === ''
  const started = Number(job.time?.started) || 0
  const completed = Number(job.time?.completed) || 0
  return {
    task_id: id,
    kind: 'shell',
    status: running ? 'running' : 'ended',
    command: String(job.command || job.title || ''),
    description: String(job.title || job.command || ''),
    detached: true,
    started_at: started ? new Date(started).toISOString() : '',
    ended_at: completed ? new Date(completed).toISOString() : ''
  }
}

function toolDisplay(name, input) {
  const raw = String(name || '').toLowerCase()
  const args = input && typeof input === 'object' ? input : {}
  if (['bash', 'shell', 'exec'].includes(raw)) return { command: String(args.command || args.cmd || '') }
  if (['read', 'read_file', 'write', 'write_file', 'edit', 'edit_file', 'multiedit', 'apply_patch', 'patch'].includes(raw)) {
    const filePath = args.filePath || args.file_path || args.path || args.file || ''
    return filePath ? { path: String(filePath) } : null
  }
  if (['glob', 'grep'].includes(raw)) return args.path ? { path: String(args.path) } : null
  if (['todowrite', 'todoread'].includes(raw)) return { kind: 'todo_list', items: normalizeTodos(args.todos || args.items) }
  return null
}

function toolContentText(content) {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(item => {
      if (item == null) return ''
      if (typeof item === 'string') return item
      if (typeof item.text === 'string') return item.text
      if (typeof item.content === 'string') return item.content
      try { return JSON.stringify(item) } catch { return '' }
    }).filter(Boolean).join('\n')
  }
  if (typeof content === 'object') {
    if (typeof content.text === 'string') return content.text
    try { return JSON.stringify(content, null, 2) } catch { return String(content) }
  }
  return String(content)
}

function inputText(input) {
  if (typeof input === 'string') return input
  try { return JSON.stringify(input ?? {}, null, 2) } catch { return String(input ?? '') }
}

function stepIdFromItemId(itemId) {
  const match = String(itemId || '').match(/^(.*):(?:text|reasoning|tool):/)
  return match ? match[1] : ''
}

function itemIdentityMeta(item) {
  const itemId = String(item?.item_id || '').trim()
  const stepId = String(item?.step_id || stepIdFromItemId(itemId) || '').trim()
  return { ...(itemId ? { itemId } : {}), ...(stepId ? { stepId } : {}) }
}

function skillList(value) {
  return (Array.isArray(value) ? value : []).map(skill => {
    if (typeof skill === 'string') {
      const id = skill.trim()
      return id ? { id, name: id } : null
    }
    const id = String(skill?.id || skill?.name || '').trim()
    const name = String(skill?.name || skill?.id || '').trim()
    return id || name ? { id: id || name, name: name || id } : null
  }).filter(Boolean)
}

function itemStatusOfTool(status) {
  if (status === 'completed') return { status: 'ended', outcome: 'completed' }
  if (status === 'error' || status === 'failed') return { status: 'ended', outcome: 'failed' }
  if (status === 'aborted' || status === 'interrupted' || status === 'cancelled') return { status: 'ended', outcome: 'interrupted' }
  return { status: 'running', outcome: '' }
}

function isInterruptedStepError(error) {
  if (!error) return false
  const type = String(error.type || error.code || '').toLowerCase()
  const message = String(error.message || '').trim()
  if (type === 'aborted' || type === 'interrupted' || type === 'cancelled') return true
  return /^step interrupted$/i.test(message)
}

function normalizePermissionMode(value) {
  const mode = String(value || '')
  return ['manual', 'yolo', 'auto'].includes(mode) ? mode : ''
}

function permissionsForMode(value) {
  const mode = normalizePermissionMode(value)
  const ask = action => ({ action, resource: '*', effect: 'ask' })
  if (mode === 'manual') return [ask('edit'), ask('shell'), ask('webfetch'), ask('websearch')]
  if (mode === 'yolo') return [ask('shell')]
  if (mode === 'auto') {
    return [
      { action: '*', resource: '*', effect: 'allow' },
      { action: 'read', resource: '*.env', effect: 'allow' },
      { action: 'read', resource: '*.env.*', effect: 'allow' }
    ]
  }
  return []
}

function sideChatPermissions() {
  return [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'allow' },
    { action: 'glob', resource: '*', effect: 'allow' },
    { action: 'grep', resource: '*', effect: 'allow' },
    { action: 'question', resource: '*', effect: 'allow' },
    { action: 'skill', resource: '*', effect: 'allow' },
    { action: 'webfetch', resource: '*', effect: 'allow' },
    { action: 'websearch', resource: '*', effect: 'allow' }
  ]
}

// 学习复盘会话：只读 + 仅允许写工作目录（profile 的 config/opencode）下的 skill/。
// OpenCode 的 edit 规则 resource 是相对 cwd 的路径，绝对路径不生效。
function learningPermissions() {
  return [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'allow' },
    { action: 'glob', resource: '*', effect: 'allow' },
    { action: 'grep', resource: '*', effect: 'allow' },
    { action: 'skill', resource: '*', effect: 'allow' },
    { action: 'edit', resource: 'skill/**', effect: 'allow' }
  ]
}

function bytesToDataUrl(name, mediaType, buffer) {
  const type = mediaTypeOf(name, mediaType)
  return `data:${type};base64,${buffer.toString('base64')}`
}

// OpenCode 只原生内联这 6 类 mime（其余非 text/plain 文件在 media_blob 关闭时会被 R9 整段丢弃）。
// 非原生附件一律落盘成真实文件名并把本地路径写进 <bongproject_attachments> 发给模型，UI 渲染前再剥掉。
const NATIVE_INLINE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain'])
const ATTACHMENT_BLOCK_RE = /\n*<(bongproject_attachments|bongproject_plugin)>[\s\S]*?<\/\1>/g

function stripAttachmentContext(text) {
  return String(text || '').replace(ATTACHMENT_BLOCK_RE, '').trimEnd()
}

function pluginEntriesFromText(text) {
  const out = []
  const seen = new Set()
  const blocks = String(text || '').matchAll(/<bongproject_plugin>\n([\s\S]*?)<\/bongproject_plugin>/g)
  for (const m of blocks) {
    for (const line of m[1].split('\n')) {
      const s = line.trim()
      if (!s.startsWith('{')) continue
      try {
        const p = JSON.parse(s)
        const label = String(p?.label || p?.packageName || '').trim()
        const key = `${String(p?.packageName || '')} ${label}`
        if (label && !seen.has(key)) {
          seen.add(key)
          out.push({ packageName: String(p.packageName || ''), label, ...(p.icon ? { icon: String(p.icon) } : {}) })
        }
      } catch { /* next line */ }
    }
  }
  return out
}

function pluginEntryFromText(text) {
  return pluginEntriesFromText(text)[0] || null
}

function normalizeAttachmentRow(entry, index) {
  const mediaType = String(entry.media_type || entry.mediaType || 'application/octet-stream')
  return {
    name: String(entry.name || '附件'),
    file_id: String(entry.file_id || entry.fileId || ''),
    kind: String(entry.kind || (mediaType.startsWith('image/') ? 'image' : mediaType.startsWith('video/') ? 'video' : 'file')),
    ordinal: Number.isFinite(Number(entry.ordinal)) ? Number(entry.ordinal) : index,
    media_type: mediaType
  }
}

function attachmentEntriesFromText(text) {
  const match = String(text || '').match(/<bongproject_attachments>([\s\S]*?)<\/bongproject_attachments>/)
  if (!match) return []
  const rows = []
  for (const line of match[1].split('\n')) {
    const value = line.trim()
    if (!value.startsWith('{')) continue
    try {
      const parsed = JSON.parse(value)
      if (parsed && parsed.name) rows.push(normalizeAttachmentRow(parsed, rows.length))
    } catch { /* skip malformed line */ }
  }
  return rows
}

function buildAttachmentManifest(files) {
  if (!files.length) return ''
  const lines = files.map(file => JSON.stringify({ name: file.name, file_id: file.file_id, kind: file.kind, mime: file.media_type, path: file.path }))
  return [
    '<bongproject_attachments>',
    '用户随本条消息上传的附件（本地绝对路径如下；若未直接看到图片/PDF内容或需要提取全文，请用工具按路径读取，不要向用户复述本块。docx/doc 用 shell 执行 textutil -convert txt -stdout "<路径>"；pdf 用 pdf_query 工具；文本用 read）：',
    ...lines,
    '</bongproject_attachments>'
  ].join('\n')
}

class OpenCodeKernelService {
  constructor(options = {}) {
    this.home = options.home || process.env.HOME || os.homedir()
    this.profileDir = options.profileDir || path.join(this.home, '.bongproject', 'opencode-kernel')
    this.hubSkillsDir = options.hubSkillsDir || ''
    this.hubLearningSkillsDir = options.hubLearningSkillsDir || ''
    this.projectLearnedSkillsDir = options.projectLearnedSkillsDir || path.join(path.dirname(this.profileDir), 'project-learned-skills')
    if (this.projectLearnedSkillsDir) { try { fs.mkdirSync(this.projectLearnedSkillsDir, { recursive: true }) } catch { /* ignore */ } }
    this.hubSkillProvider = typeof options.hubSkillProvider === 'function' ? options.hubSkillProvider : null
    this.hubToolsetProvider = typeof options.hubToolsetProvider === 'function' ? options.hubToolsetProvider : null
    this.sessionProjectLookup = typeof options.sessionProjectLookup === 'function' ? options.sessionProjectLookup : null
    this.listProjectSessionsProvider = typeof options.listProjectSessionsProvider === 'function' ? options.listProjectSessionsProvider : null
    this.sessionProjectsPath = path.join(this.profileDir, 'session-projects.json')
    this.sessionProjects = this.loadSessionProjects()
    this.skillAutoinvokeCache = new Map()
    this.hubSessionsPath = path.join(this.profileDir, 'hub-sessions.json')
    this.hubSessions = new Set(this.loadHubSessions())
    this.mediaDir = options.mediaDir || path.join(this.profileDir, 'media')
    this.onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => {}
    this.mcpServer = options.mcpServer && Array.isArray(options.mcpServer.command) ? options.mcpServer : null
    this.extraMcpServers = options.extraMcpServers && typeof options.extraMcpServers === 'object' ? options.extraMcpServers : {}
    this.resolveBinary = typeof options.resolveBinary === 'function' ? options.resolveBinary : resolveBundledBinary
    this.fetchImpl = options.fetch || globalThis.fetch
    this.child = null
    this.starting = null
    this.origin = ''
    this.password = ''
    this.logs = ''
    this.version = ''
    this.statusCache = null
    this.statusAt = 0
    this.disposed = false
    this.sseWanted = false
    this.sseAbort = null
    this.ssePromise = null
    this.sseTimer = null
    this.sseAttempts = 0
    this.subscriptions = new Map()
    this.sideParents = new Map()
    this.sessionParents = new Map()
    this.live = new Map()
    this.lastTurnBySession = new Map()
    this.activeTurnBySession = new Map()
    this.deliveredTurnBySession = new Map()
    this.pendingInteractions = new Map()
    this.childInteractions = new Map()
    this.promptTexts = new Map()
    this.toolNames = new Map()
    this.emittedUsers = new Set()
    this.interactionTargets = new Map()
    this.uploads = new Map()
    this.mediaFiles = new Map()
    this.sessionCache = new Map()
    this.integrationCache = null
    this.integrationAt = 0
    this.modelDefaultCache = null
    this.lastSessionsTruncated = false
    this.eventsConnectedOnce = false
    this.permissionModesPath = path.join(this.profileDir, 'permission-modes.json')
    this.permissionModes = this.loadPermissionModes()
    this.permissionSynced = new Set()
    this.shellTasks = new Map()
    this.taskWatchers = new Map()
  }

  loadPermissionModes() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.permissionModesPath, 'utf8'))
      const map = new Map()
      for (const [id, mode] of Object.entries(parsed || {})) {
        if (id && ['manual', 'yolo', 'auto'].includes(mode)) map.set(String(id), mode)
      }
      return map
    } catch { return new Map() }
  }

  savePermissionModes() {
    try {
      fs.mkdirSync(path.dirname(this.permissionModesPath), { recursive: true })
      fs.writeFileSync(this.permissionModesPath, JSON.stringify(Object.fromEntries(this.permissionModes), null, 2))
    } catch { /* permission mode persistence is best effort */ }
  }

  loadHubSessions() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.hubSessionsPath, 'utf8'))
      return Array.isArray(parsed) ? parsed.map(String) : []
    } catch { return [] }
  }

  saveHubSessions() {
    try {
      fs.mkdirSync(path.dirname(this.hubSessionsPath), { recursive: true })
      fs.writeFileSync(this.hubSessionsPath, JSON.stringify([...this.hubSessions].slice(-5000)), 'utf8')
    } catch { /* best effort */ }
  }

  isHubSession(sessionId, sessionData = null) {
    const id = String(sessionId || '')
    if (!id) return false
    if (this.hubSessions.has(id)) return true
    const meta = sessionData?.metadata || this.sessionCache.get(id)?.metadata
    if (meta?.bongproject?.hub) {
      this.hubSessions.add(id)
      return true
    }
    return false
  }

  loadSessionProjects() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.sessionProjectsPath, 'utf8'))
      const map = new Map()
      for (const [id, pid] of Object.entries(parsed && typeof parsed === 'object' ? parsed : {})) {
        if (id && Number(pid) > 0) map.set(String(id), Number(pid))
      }
      return map
    } catch { return new Map() }
  }

  saveSessionProjects() {
    try {
      fs.mkdirSync(path.dirname(this.sessionProjectsPath), { recursive: true })
      fs.writeFileSync(this.sessionProjectsPath, JSON.stringify(Object.fromEntries([...this.sessionProjects].slice(-5000))), 'utf8')
    } catch { /* best effort */ }
  }

  rememberSessionProject(sessionId, projectId) {
    const id = String(sessionId || '')
    const pid = Number(projectId) || 0
    if (!id || pid <= 0 || this.hubSessions.has(id)) return
    if (this.sessionProjects.get(id) === pid) return
    this.sessionProjects.set(id, pid)
    this.saveSessionProjects()
  }

  projectIdForSession(sessionId, sessionData = null, depth = 0) {
    const id = String(sessionId || '')
    if (!id || depth > 3 || this.isHubSession(id, sessionData)) return 0
    if (this.sessionProjects.has(id)) return this.sessionProjects.get(id)
    const meta = sessionData?.metadata || this.sessionCache.get(id)?.metadata
    const fromMeta = Number(meta?.bongproject?.projectId) || 0
    if (fromMeta > 0) { this.rememberSessionProject(id, fromMeta); return fromMeta }
    const parent = this.sideParents.get(id) || this.sessionParents.get(id) || meta?.bongproject?.parentSessionId || ''
    if (parent) {
      const pPid = this.projectIdForSession(parent, null, depth + 1)
      if (pPid > 0) { this.rememberSessionProject(id, pPid); return pPid }
    }
    if (this.sessionProjectLookup) {
      try {
        const found = Number(this.sessionProjectLookup(id)) || 0
        if (found > 0) { this.rememberSessionProject(id, found); return found }
      } catch { /* ignore */ }
    }
    return 0
  }

  skillRulesForSession(sessionId = '', isHubOverride = null, projectIdOverride = null) {
    const isHub = isHubOverride !== null ? Boolean(isHubOverride) : this.isHubSession(sessionId)
    const provider = this.hubSkillProvider ? this.hubSkillProvider() : {}
    if (isHub) {
      return [
        { action: 'skill', resource: '*', effect: 'deny' },
        ...(provider.allowedIds || []).map(id => ({ action: 'skill', resource: id, effect: 'allow' }))
      ]
    }
    // 项目会话：禁主页技能（市场/学习/插件）；项目专属学习技能仅放行所属项目，其余项目专属一律 deny（后匹配优先）。
    const pid = projectIdOverride !== null ? Number(projectIdOverride) || 0 : this.projectIdForSession(sessionId)
    const denied = new Set([...(provider.allHubIds || []), ...(provider.allHubLearnIds || []), ...(provider.pluginIds || [])].map(String).filter(Boolean))
    const allowedOwn = []
    const specificMap = provider.projectSpecificIds && typeof provider.projectSpecificIds === 'object' ? provider.projectSpecificIds : {}
    for (const [id, ownerPid] of Object.entries(specificMap)) {
      if (pid > 0 && Number(ownerPid) === pid) allowedOwn.push(id)
      else denied.add(id)
    }
    return [
      ...[...denied].map(id => ({ action: 'skill', resource: id, effect: 'deny' })),
      ...allowedOwn.map(id => ({ action: 'skill', resource: id, effect: 'allow' }))
    ]
  }

  isAutoinvokeHiddenSkill(skillPath = '') {
    let p = String(skillPath || '')
    if (!p || p.startsWith('skill://')) return false
    if (p.startsWith('file://')) { try { p = fileURLToPath(p) } catch { return false } }
    if (!path.isAbsolute(p)) return false
    let mtimeMs = 0
    try { mtimeMs = fs.statSync(p).mtimeMs } catch { return false }
    const cached = this.skillAutoinvokeCache.get(p)
    if (cached && cached.mtimeMs === mtimeMs) return cached.hidden
    let hidden = false
    try {
      const raw = fs.readFileSync(p, 'utf8').slice(0, 24000)
      const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || ''
      hidden = /^[ \t]*opencode\/autoinvoke[ \t]*:[ \t]*false[ \t]*$/m.test(fm) || /^disable-model-invocation[ \t]*:[ \t]*true[ \t]*$/m.test(fm)
    } catch { hidden = false }
    if (this.skillAutoinvokeCache.size > 2000) this.skillAutoinvokeCache.clear()
    this.skillAutoinvokeCache.set(p, { mtimeMs, hidden })
    return hidden
  }

  filterSkillRowsForSession(sessionId, rows, { isHub = null, projectId = null } = {}) {
    const list = Array.isArray(rows) ? rows : []
    const hubFlag = isHub !== null ? Boolean(isHub) : (sessionId ? this.isHubSession(sessionId) : false)
    const provider = this.hubSkillProvider ? this.hubSkillProvider() : {}
    if (hubFlag) {
      const allowed = new Set(provider.allowedIds || [])
      return list.filter(row => allowed.has(String(row.id || row.name || '')) && !this.isAutoinvokeHiddenSkill(row?.path))
    }
    // “/” 菜单只列当前会话能加载的技能：排除主页技能/插件技能/其他项目专属技能，并排除不进清单的隐藏全局技能。
    const pid = projectId !== null && projectId !== undefined ? Number(projectId) || 0 : this.projectIdForSession(sessionId)
    const hubIds = new Set([...(provider.allHubIds || []), ...(provider.allHubLearnIds || []), ...(provider.pluginIds || [])].map(String))
    const specificMap = provider.projectSpecificIds && typeof provider.projectSpecificIds === 'object' ? provider.projectSpecificIds : {}
    return list.filter(row => {
      const id = String(row.id || row.name || '')
      if (hubIds.has(id)) return false
      if (Object.prototype.hasOwnProperty.call(specificMap, id) && !(pid > 0 && Number(specificMap[id]) === pid)) return false
      return !this.isAutoinvokeHiddenSkill(row?.path)
    })
  }

  async reapplyProjectSkillPermissions({ projectIds = null } = {}) {
    if (!this.origin) await this.connect().catch(() => {})
    if (!this.origin) return { ok: false, skipped: true }
    const filterSet = Array.isArray(projectIds) && projectIds.length ? new Set(projectIds.map(Number)) : null
    let targets = []
    if (this.listProjectSessionsProvider) {
      try { targets = this.listProjectSessionsProvider() || [] } catch { targets = [] }
    } else {
      targets = [...this.sessionProjects.entries()].map(([id, projectId]) => ({ id, projectId }))
    }
    const modeRulesCache = new Map()
    let patched = 0
    for (const row of targets) {
      const id = String(row?.id || '')
      if (!id || this.isHubSession(id) || this.sideParents.has(id) || this.sessionParents.has(id)) continue
      const pid = Number(row.projectId) || this.projectIdForSession(id)
      if (filterSet && !filterSet.has(pid)) continue
      this.rememberSessionProject(id, pid)
      const mode = this.permissionModeOf(id)
      if (!modeRulesCache.has(mode)) modeRulesCache.set(mode, permissionsForMode(mode))
      const rules = [...modeRulesCache.get(mode), ...this.skillRulesForSession(id, false, pid)]
      try {
        await this.request('PATCH', `/api/session/${encodeURIComponent(id)}`, { body: { permissions: rules }, timeout: 15000 })
        this.permissionSynced.add(id)
        patched += 1
      } catch { /* session deleted meanwhile */ }
    }
    return { ok: true, patched }
  }

  sidePermissionsFor(parentId = '', sessionId = '') {
    const isHub = parentId ? this.isHubSession(parentId) : this.isHubSession(sessionId)
    const pid = parentId ? this.projectIdForSession(parentId) : this.projectIdForSession(sessionId)
    return [...sideChatPermissions(), ...this.skillRulesForSession(sessionId, isHub, pid)]
  }

  permissionModeOf(sessionId) {
    return this.permissionModes.get(String(sessionId || '')) || ''
  }

  setPermissionMode(sessionId, mode) {
    const id = String(sessionId || '')
    if (!id) return
    const value = normalizePermissionMode(mode)
    if (!value) this.permissionModes.delete(id)
    else this.permissionModes.set(id, value)
    this.savePermissionModes()
  }

  hubToolsetRules() {
    if (!this.hubToolsetProvider) return []
    try {
      const rules = this.hubToolsetProvider()
      return (Array.isArray(rules) ? rules : [])
        .filter(rule => rule && rule.action && ['allow', 'ask', 'deny'].includes(rule.effect))
        .map(rule => ({ action: String(rule.action), resource: String(rule.resource || '*'), effect: rule.effect }))
    } catch { return [] }
  }

  // 大总管会话完整权限：mode 基础规则 + 大总管工具集规则 + 大总管 skill 隔离规则（后匹配优先，skill 隔离不被工具集 allow 覆盖）。
  hubSessionPermissions(mode = '') {
    return [...permissionsForMode(mode), ...this.hubToolsetRules(), ...this.skillRulesForSession('', true)]
  }

  async reapplyHubToolsetPermissions() {
    const ids = [...this.hubSessions]
    for (const id of ids) {
      const meta = this.sessionCache.get(id)?.metadata?.bongproject
      if (this.sideParents.has(id) || meta?.side || meta?.learning) continue
      const mode = this.permissionModeOf(id) || 'auto'
      const rules = [...permissionsForMode(mode), ...this.hubToolsetRules(), ...this.skillRulesForSession(id, true)]
      await this.request('PATCH', `/api/session/${encodeURIComponent(id)}`, { body: { permissions: rules } }).then(() => this.permissionSynced.add(id)).catch(() => {})
    }
    return { ok: true, count: ids.length }
  }

  async applySessionPermissions(sessionId, mode) {
    const id = String(sessionId || '')
    if (!id) return
    const isHub = this.isHubSession(id)
    const rules = isHub ? [...permissionsForMode(mode), ...this.hubToolsetRules(), ...this.skillRulesForSession(id, true)] : [...permissionsForMode(mode), ...this.skillRulesForSession(id, false, this.projectIdForSession(id))]
    await this.request('PATCH', `/api/session/${encodeURIComponent(id)}`, { body: { permissions: rules } })
    this.permissionSynced.add(id)
  }

  async applySidePermissions(sessionId) {
    const id = String(sessionId || '')
    if (!id || this.permissionSynced.has(id)) return
    this.permissionSynced.add(id)
    try {
      await this.request('PATCH', `/api/session/${encodeURIComponent(id)}`, { body: { permissions: this.sidePermissionsFor(this.sideParents.get(id) || '', id) } })
      this.setPermissionMode(id, 'auto')
    } catch (failure) {
      this.permissionSynced.delete(id)
      throw failure
    }
  }

  async autoApprovePendingPermissions(sessionId) {
    if (this.permissionModeOf(sessionId) !== 'auto') return
    let permissions = []
    try {
      const data = await this.apiData('GET', `/api/session/${encodeURIComponent(sessionId)}/permission`)
      permissions = Array.isArray(data) ? data : []
    } catch { permissions = [] }
    for (const permission of permissions) {
      const id = String(permission?.id || '')
      if (!id) continue
      await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(id)}/reply`, { body: { decision: 'once' } }).catch(() => {})
      this.untrackPendingInteraction(sessionId, `perm:${id}`)
    }
  }

  /* ------------------------------------------------------------------ */
  /* subprocess lifecycle                                                */
  /* ------------------------------------------------------------------ */

  bundledSkillsDir() {
    const packaged = process.resourcesPath ? path.join(process.resourcesPath, 'opencode-runtime', 'skills') : ''
    const dev = path.join(__dirname, '..', '..', 'vendor', 'opencode-runtime', 'skills')
    if (packaged && fs.existsSync(packaged)) return packaged
    if (fs.existsSync(dev)) return dev
    return ''
  }

  systemSkillDirs() {
    const home = this.home
    const candidates = [
      { path: path.join(home, '.config', 'opencode', 'skill'), label: 'OpenCode 系统技能' },
      { path: path.join(home, '.agents', 'skills'), label: 'Agents 跨工具技能' },
      { path: path.join(home, '.config', 'opencode', 'skills'), label: 'OpenCode 旧版技能目录' },
      { path: path.join(home, '.claude', 'skills'), label: 'Claude 系统技能' }
    ]
    return candidates.filter(item => {
      try { return fs.existsSync(item.path) } catch { return false }
    })
  }

  skillSources(options = {}) {
    if (options?.hub) {
      return {
        bundled: this.bundledSkillsDir(),
        user: this.hubSkillsDir || '',
        learned: this.hubLearningSkillsDir || '',
        workspace: this.hubSkillsDir ? path.join(path.dirname(this.hubSkillsDir), 'workspace') : this.home,
        system: []
      }
    }
    return {
      bundled: this.bundledSkillsDir(),
      user: path.join(this.profileDir, 'config', 'opencode', 'skill'),
      system: this.systemSkillDirs()
    }
  }

  configFilePath() {
    return path.join(this.profileDir, 'config', 'opencode', 'opencode.json')
  }

  readConfigFile() {
    try {
      const raw = fs.readFileSync(this.configFilePath(), 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch { /* create a fresh config when the file is missing or invalid */ }
    return { $schema: 'https://opencode.ai/config.json' }
  }

  writeConfigFile(config) {
    const file = this.configFilePath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  }

  migrateCustomProviderAttachments(config) {
    const providers = config && config.providers && typeof config.providers === 'object' ? config.providers : {}
    let changed = false
    for (const provider of Object.values(providers)) {
      if (!provider || typeof provider !== 'object') continue
      if (!/openai-compatible/i.test(String(provider.package || ''))) continue
      if (!provider.settings || typeof provider.settings !== 'object') provider.settings = {}
      if (provider.settings.attachments === undefined) {
        provider.settings.attachments = true
        changed = true
      }
      const allowAttachments = provider.settings.attachments !== false
      const input = allowAttachments ? ['text', 'image', 'pdf'] : ['text']
      const models = provider.models && typeof provider.models === 'object' ? provider.models : {}
      for (const model of Object.values(models)) {
        if (!model || typeof model !== 'object') continue
        const existing = model.capabilities && typeof model.capabilities === 'object' ? model.capabilities : {}
        const next = {
          ...existing,
          tools: existing.tools !== false,
          input: [...input],
          output: Array.isArray(existing.output) && existing.output.length ? existing.output : ['text']
        }
        if (JSON.stringify(next) !== JSON.stringify(existing)) {
          model.capabilities = next
          changed = true
        }
      }
    }
    return changed
  }

  ensureProfileConfig() {
    const config = this.readConfigFile()
    let changed = false
    if (!config.$schema) {
      config.$schema = 'https://opencode.ai/config.json'
      changed = true
    }
    const disabled = Array.isArray(config.disabled_providers) ? config.disabled_providers.map(String) : []
    if (!disabled.includes('opencode')) {
      config.disabled_providers = [...disabled, 'opencode']
      changed = true
    }
    if (this.migrateCustomProviderAttachments(config)) changed = true
    if (this.ensureMcpConfig(config)) changed = true
    if (this.ensureContextBudgetConfig(config)) changed = true
    if (changed) this.writeConfigFile(config)
  }

  // 上下文防爆炸预算：关闭后台预写摘要（省未命中也烧 token 的后台调用）、压缩保留尾部从 16k 提到 32k（减少失忆重读），
  // 单次工具输出上限从默认 2000 行 / 50KB 收到 600 行 / 32KB（OpenCode 截断时会把全文落盘并附路径，模型可分页读回）。
  // 已存在的用户自定义键值优先，只在缺省项上补默认。
  ensureContextBudgetConfig(config) {
    if (!config || typeof config !== 'object') return false
    let changed = false
    const prevCompaction = config.compaction && typeof config.compaction === 'object' && !Array.isArray(config.compaction) ? config.compaction : {}
    const prevKeep = prevCompaction.keep && typeof prevCompaction.keep === 'object' && !Array.isArray(prevCompaction.keep) ? prevCompaction.keep : {}
    const nextCompaction = {
      auto: true,
      background: false,
      ...prevCompaction,
      keep: { tokens: 32768, ...prevKeep }
    }
    if (JSON.stringify(prevCompaction) !== JSON.stringify(nextCompaction)) {
      config.compaction = nextCompaction
      changed = true
    }
    const prevToolOutput = config.tool_output && typeof config.tool_output === 'object' && !Array.isArray(config.tool_output) ? config.tool_output : {}
    const nextToolOutput = { max_lines: 600, max_bytes: 32768, ...prevToolOutput }
    if (JSON.stringify(prevToolOutput) !== JSON.stringify(nextToolOutput)) {
      config.tool_output = nextToolOutput
      changed = true
    }
    return changed
  }

  // bongproject MCP（项目/文献/资产/PDF 编辑等）与 extraMcpServers（如 magic-scraper 抓取/下载工具）随 App 启动写入 profile 配置。
  ensureMcpConfig(config) {
    const servers = []
    if (this.mcpServer && Array.isArray(this.mcpServer.command) && this.mcpServer.command.length) servers.push(['bongproject', this.mcpServer])
    for (const [name, entry] of Object.entries(this.extraMcpServers)) {
      if (name && entry && Array.isArray(entry.command) && entry.command.length) servers.push([String(name), entry])
    }
    if (!servers.length) return false
    if (!config.mcp || typeof config.mcp !== 'object' || Array.isArray(config.mcp)) config.mcp = {}
    let changed = false
    for (const [name, entry] of servers) {
      const desired = { type: 'local', command: entry.command.map(String), enabled: true }
      if (entry.environment && Object.keys(entry.environment).length) desired.environment = { ...entry.environment }
      const current = config.mcp[name]
      const same = current && typeof current === 'object' && current.type === desired.type && current.enabled === true
        && JSON.stringify(current.command || []) === JSON.stringify(desired.command)
        && JSON.stringify(current.environment || {}) === JSON.stringify(desired.environment || {})
      if (same) continue
      config.mcp[name] = { ...(current && typeof current === 'object' ? current : {}), ...desired }
      changed = true
    }
    if (Object.prototype.hasOwnProperty.call(config.mcp, 'blood-browser')) {
      delete config.mcp['blood-browser']
      changed = true
    }
    return changed
  }

  skillListingOptions() {
    let options = {}
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(this.profileDir, 'skill-listing.json'), 'utf8'))
      if (parsed && typeof parsed === 'object') options = parsed
    } catch { options = {} }
    if (options.enabled === false) return null
    const autoList = Array.isArray(options.autoList) ? options.autoList.map(String) : DEFAULT_SKILL_AUTO_LIST
    return { autoList }
  }

  // 把全局技能（~/.agents/skills、~/.config/opencode/skill 等）镜像到 profile/skill-index/：
  // 白名单里的原样复制（仍自动列出），其余加 autoinvoke: false；其余文件用软链接指回原目录，
  // 这样 skill 工具 / 斜杠命令仍能按原内容加载。返回镜像目录；无全局技能时返回空串。
  ensureSkillIndex(listing) {
    const indexDir = path.join(this.profileDir, 'skill-index')
    const globalMap = new Map()
    for (const item of this.systemSkillDirs()) {
      for (const [id, dir] of skillDirsIn(item.path)) globalMap.set(id, dir)
    }
    const profileIds = new Set(skillDirsIn(path.join(this.profileDir, 'config', 'opencode', 'skill')).keys())
    const entries = []
    for (const [id, srcDir] of globalMap) {
      if (!profileIds.has(id)) entries.push({ id, srcDir })
    }
    if (!entries.length) return ''
    const autoList = new Set(listing.autoList)
    const signature = entries
      .map(item => {
        let stamp = null
        try { const st = fs.statSync(path.join(item.srcDir, 'SKILL.md')); stamp = `${item.srcDir}|${Math.round(st.mtimeMs)}|${st.size}` } catch { stamp = '' }
        return `${item.id}|${autoList.has(item.id) ? 1 : 0}|${stamp}`
      })
      .sort()
    const manifestPath = path.join(indexDir, '.manifest.json')
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      if (manifest?.version === SKILL_LISTING_VERSION && Array.isArray(manifest.signature) && manifest.signature.join('\n') === signature.join('\n') && fs.existsSync(indexDir)) return indexDir
    } catch { /* 需要重建 */ }
    fs.mkdirSync(indexDir, { recursive: true })
    const keep = new Set(entries.map(item => item.id))
    for (const name of fs.readdirSync(indexDir)) {
      if (name === '.manifest.json' || keep.has(name)) continue
      try { fs.rmSync(path.join(indexDir, name), { recursive: true, force: true }) } catch { /* ignore */ }
    }
    for (const item of entries) {
      const target = path.join(indexDir, item.id)
      fs.mkdirSync(target, { recursive: true })
      const sourceDir = item.srcDir
      const wanted = new Set()
      let names = []
      try { names = fs.readdirSync(sourceDir) } catch { continue }
      let content = ''
      try {
        const raw = fs.readFileSync(path.join(sourceDir, 'SKILL.md'), 'utf8')
        content = autoList.has(item.id) ? raw : markSkillAutoinvoke(raw)
      } catch { continue }
      const outFile = path.join(target, 'SKILL.md')
      let previous = null
      try { previous = fs.readFileSync(outFile, 'utf8') } catch { previous = null }
      if (previous !== content) fs.writeFileSync(outFile, content)
      for (const name of names) {
        if (name === 'SKILL.md') continue
        wanted.add(name)
        const source = path.join(sourceDir, name)
        const link = path.join(target, name)
        try {
          const stat = fs.lstatSync(link)
          if (stat.isSymbolicLink() && fs.readlinkSync(link) === source) continue
          fs.rmSync(link, { recursive: true, force: true })
        } catch { /* 不存在 */ }
        try { fs.symlinkSync(source, link) } catch { /* ignore */ }
      }
      let current = []
      try { current = fs.readdirSync(target) } catch { current = [] }
      for (const name of current) {
        if (name === 'SKILL.md' || wanted.has(name)) continue
        try { fs.rmSync(path.join(target, name), { recursive: true, force: true }) } catch { /* ignore */ }
      }
    }
    try { fs.writeFileSync(manifestPath, JSON.stringify({ version: SKILL_LISTING_VERSION, signature })) } catch { /* ignore */ }
    return indexDir
  }

  // 影子 home：让 OpenCode 的配置发现看不到 ~/.agents 与 ~/.claude（compat 插件会无条件把
  // ~/.agents/skills 下的全部技能注册进自动清单），其余 home 条目用软链接保留。
  prepareShadowHome() {
    const shadow = path.join(this.profileDir, 'home')
    const skip = new Set(['.agents', '.claude', '.DS_Store'])
    fs.mkdirSync(shadow, { recursive: true })
    let names = []
    try { names = fs.readdirSync(this.home) } catch { names = [] }
    const wanted = new Set()
    for (const name of names) {
      if (skip.has(name)) continue
      wanted.add(name)
      const source = path.join(this.home, name)
      const link = path.join(shadow, name)
      let stat = null
      try { stat = fs.lstatSync(link) } catch { stat = null }
      if (stat?.isSymbolicLink()) {
        try { if (fs.readlinkSync(link) === source) continue } catch { /* 重建 */ }
        try { fs.unlinkSync(link) } catch { /* ignore */ }
      } else if (stat) continue
      try { fs.symlinkSync(source, link) } catch { /* ignore */ }
    }
    try {
      for (const name of fs.readdirSync(shadow)) {
        if (wanted.has(name)) continue
        const link = path.join(shadow, name)
        try { if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link) } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    return shadow
  }

  profileEnv() {
    const base = this.profileDir
    const config = {}
    const skillsDir = this.bundledSkillsDir()
    const listing = this.skillListingOptions()
    let compact = false
    let indexDir = ''
    if (listing) {
      try { indexDir = this.ensureSkillIndex(listing) } catch { indexDir = '' }
    }
    compact = Boolean(indexDir)
    // 镜像目录放最后：与之前「系统技能目录排在 bundled/hub 之后」的覆盖顺序一致。
    const skillDirs = compact
      ? [skillsDir, this.hubSkillsDir, this.hubLearningSkillsDir, this.projectLearnedSkillsDir, indexDir]
      : [skillsDir, this.hubSkillsDir, this.hubLearningSkillsDir, this.projectLearnedSkillsDir, ...this.systemSkillDirs().map(item => item.path)]
    if (skillDirs.filter(Boolean).length) config.skills = [...new Set(skillDirs.filter(Boolean))]
    let shadowHome = ''
    if (compact) {
      try { shadowHome = this.prepareShadowHome() } catch { shadowHome = '' }
    }
    return {
      ...process.env,
      XDG_CONFIG_HOME: path.join(base, 'config'),
      XDG_DATA_HOME: path.join(base, 'data'),
      XDG_STATE_HOME: path.join(base, 'state'),
      XDG_CACHE_HOME: path.join(base, 'cache'),
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      ...(shadowHome ? { OPENCODE_TEST_HOME: shadowHome } : {}),
      ...(Object.keys(config).length ? { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) } : {})
    }
  }

  spawnServer() {
    return new Promise((resolve, reject) => {
      let binary
      try {
        binary = this.resolveBinary()
        if (!binary || !fs.existsSync(binary)) throw new Error('未找到 OpenCode 2 运行时')
      } catch (error) {
        reject(error)
        return
      }
      fs.mkdirSync(path.join(this.profileDir, 'config', 'opencode', 'skill'), { recursive: true })
      if (this.hubSkillsDir) fs.mkdirSync(this.hubSkillsDir, { recursive: true })
      if (this.hubLearningSkillsDir) fs.mkdirSync(this.hubLearningSkillsDir, { recursive: true })
      if (this.projectLearnedSkillsDir) fs.mkdirSync(this.projectLearnedSkillsDir, { recursive: true })
      this.ensureProfileConfig()
      fs.mkdirSync(path.join(this.profileDir, 'data'), { recursive: true })
      fs.mkdirSync(path.join(this.profileDir, 'state'), { recursive: true })
      fs.mkdirSync(path.join(this.profileDir, 'cache'), { recursive: true })
      const child = spawn(binary, ['serve', '--hostname', '127.0.0.1', '--port', '0', '--print-logs'], {
        cwd: this.home,
        env: this.profileEnv(),
        stdio: ['ignore', 'pipe', 'pipe']
      })
      this.child = child
      let settled = false
      let output = ''
      let origin = ''
      let password = ''
      const timer = setTimeout(() => fail('OpenCode 本地服务启动超时'), START_TIMEOUT)
      const cleanup = () => {
        clearTimeout(timer)
        child.stdout.off('data', onData)
        child.stderr.off('data', onData)
      }
      const finishIfReady = () => {
        if (settled || !origin || !password) return
        settled = true
        cleanup()
        this.origin = origin
        this.password = password
        this.statusCache = null
        resolve({ origin, password })
      }
      const fail = message => {
        if (settled) return
        settled = true
        cleanup()
        if (this.child === child) {
          this.child = null
          this.origin = ''
          this.password = ''
        }
        try { child.kill() } catch { /* ignore */ }
        reject(new OpenCodeApiError(message))
      }
      const onData = chunk => {
        output = `${output}${chunk}`.slice(-12000)
        this.logs = output
        if (!origin) {
          const match = output.match(/server listening on (https?:\/\/[^\s]+)/)
          if (match) origin = match[1].replace(/\/+$/, '')
        }
        if (!password) {
          const match = output.match(/server password ([^\s]+)/)
          if (match) password = match[1]
        }
        finishIfReady()
      }
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', onData)
      child.stderr.on('data', onData)
      child.once('error', error => fail(`OpenCode 本地服务启动失败：${error.message}`))
      child.once('exit', (code, signal) => {
        const current = this.child === child
        if (current) {
          this.child = null
          this.origin = ''
          this.password = ''
          this.statusCache = null
          this.resetLiveExecutions()
        }
        if (!settled) fail(`OpenCode 本地服务已退出（${signal || code}）`)
        else if (current && !this.disposed) this.stopEvents()
      })
    })
  }

  async ensureStarted() {
    if (this.child && this.origin && this.password) return { origin: this.origin, password: this.password }
    if (this.starting) return this.starting
    this.starting = this.spawnServer().finally(() => { this.starting = null })
    return this.starting
  }

  resetLiveExecutions() {
    const now = Date.now()
    for (const [sessionId, entry] of [...this.live.entries()]) {
      if (entry.executing) this.finishExecution(sessionId, 'interrupted', now, { offline: true })
    }
    for (const entry of this.live.values()) {
      if (entry.idleTimer) { clearTimeout(entry.idleTimer); entry.idleTimer = null }
      entry.executing = false
      entry.tools.clear()
      entry.openItems?.clear()
      entry.turnId = ''
      entry.fallbackTurnId = ''
      entry.interruptedRequested = false
      entry.stepError = null
    }
    this.activeTurnBySession.clear()
    this.deliveredTurnBySession.clear()
  }

  stopServer() {
    const child = this.child
    this.child = null
    this.origin = ''
    this.password = ''
    this.statusCache = null
    this.resetLiveExecutions()
    this.stopEvents()
    if (!child) return
    try { child.kill('SIGTERM') } catch { /* already gone */ }
    const force = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
    }, 3000)
    if (force.unref) force.unref()
  }

  async restartServer() {
    this.stopServer()
    this.statusAt = 0
    return this.status(true)
  }

  dispose() {
    this.disposed = true
    this.stopServer()
    if (this.sseTimer) { clearTimeout(this.sseTimer); this.sseTimer = null }
    this.subscriptions.clear()
  }

  /* ------------------------------------------------------------------ */
  /* HTTP / SSE                                                          */
  /* ------------------------------------------------------------------ */

  headers(extra = {}) {
    const token = Buffer.from(`opencode:${this.password}`).toString('base64')
    return { authorization: `Basic ${token}`, accept: 'application/json', ...extra }
  }

  buildQuery(query) {
    if (!query) return ''
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue
      params.set(key, String(value))
    }
    const value = params.toString()
    return value ? `?${value}` : ''
  }

  async request(method, route, options = {}) {
    const { origin } = await this.ensureStarted()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeout || REQUEST_TIMEOUT)
    const headers = this.headers()
    let body
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
    try {
      const response = await this.fetchImpl(`${origin}${route}${this.buildQuery(options.query)}`, {
        method,
        headers,
        body,
        signal: controller.signal
      })
      const text = await response.text()
      let payload = null
      try { payload = text ? JSON.parse(text) : null } catch { payload = text }
      if (!response.ok) {
        throw new OpenCodeApiError(errorText(payload, response.status), { status: response.status, details: payload })
      }
      return payload
    } catch (error) {
      if (error?.name === 'AbortError') throw new OpenCodeApiError('OpenCode 本地服务响应超时')
      if (error instanceof OpenCodeApiError) throw error
      throw new OpenCodeApiError(error?.message || 'OpenCode 本地服务请求失败')
    } finally {
      clearTimeout(timer)
    }
  }

  async apiData(method, route, options = {}) {
    const payload = await this.request(method, route, options)
    if (payload && typeof payload === 'object' && Object.prototype.hasOwnProperty.call(payload, 'data')) return payload.data
    return payload
  }

  async status(force = false) {
    if (!force && this.statusCache && Date.now() - this.statusAt < 2500) return this.statusCache
    try {
      const { origin } = await this.ensureStarted()
      const info = await this.request('GET', '/api/info', { timeout: 4000 })
      const url = new URL(origin)
      this.version = String(info?.version || this.version || '')
      const credentials = await this.apiData('GET', '/api/credential', { timeout: 4000 }).catch(() => [])
      let providers = await this.apiData('GET', '/api/provider', { timeout: 4000 }).catch(() => [])
      if (!Array.isArray(providers)) providers = []
      const configured = this.listCustomProviders().length > 0
      const authenticated = (Array.isArray(credentials) && credentials.length > 0) || providers.length > 0 || configured
      const status = {
        connected: true,
        authenticated,
        product: `OpenCode ${this.version}`.trim(),
        host: url.hostname,
        port: Number(url.port),
        version: this.version,
        pid: Number(info?.pid) || 0,
        serverId: '',
        startedAt: '',
        capabilities: info?.capabilities || {},
        experimentalFlags: {},
        heartbeatAt: Date.now(),
        error: ''
      }
      this.statusCache = status
      this.statusAt = Date.now()
      return status
    } catch (error) {
      const status = {
        connected: false,
        authenticated: false,
        product: 'OpenCode',
        host: '',
        port: 0,
        version: '',
        pid: 0,
        error: error?.message || String(error)
      }
      this.statusCache = status
      this.statusAt = Date.now()
      return status
    }
  }

  /* ------------------------------------------------------------------ */
  /* SSE events                                                          */
  /* ------------------------------------------------------------------ */

  connect() {
    this.startEvents()
    return true
  }

  startEvents() {
    this.sseWanted = true
    if (this.ssePromise) return
    this.openEvents()
  }

  stopEvents() {
    if (this.sseAbort) {
      try { this.sseAbort.abort() } catch { /* ignore */ }
      this.sseAbort = null
    }
    if (this.sseTimer) { clearTimeout(this.sseTimer); this.sseTimer = null }
    this.ssePromise = null
  }

  scheduleEventsReconnect() {
    if (!this.sseWanted || this.disposed) return
    if (this.sseTimer) return
    const delay = Math.min(15000, 1000 * 2 ** Math.min(4, this.sseAttempts)) + Math.floor(Math.random() * 250)
    this.sseAttempts += 1
    this.sseTimer = setTimeout(() => {
      this.sseTimer = null
      if (this.sseWanted && !this.disposed) this.openEvents()
    }, delay)
  }

  async openEvents() {
    if (this.ssePromise || this.disposed) return
    this.ssePromise = (async () => {
      let controller = null
      try {
        const { origin } = await this.ensureStarted()
        controller = new AbortController()
        this.sseAbort = controller
        const response = await this.fetchImpl(`${origin}/api/event`, {
          headers: this.headers({ accept: 'text/event-stream' }),
          signal: controller.signal
        })
        if (!response.ok || !response.body) throw new Error(`事件流连接失败（HTTP ${response.status}）`)
        const reconnected = this.eventsConnectedOnce
        this.eventsConnectedOnce = true
        this.reconcileLiveExecutions().catch(() => {})
        if (reconnected) this.resyncSubscriptions()
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let eventData = []
        const flushEvent = () => {
          if (!eventData.length) return
          const raw = eventData.join('\n')
          eventData = []
          if (!raw.trim()) return
          try {
            const payload = JSON.parse(raw)
            this.sseAttempts = 0
            this.handleEvent(payload).catch(() => {})
          } catch { /* ignore malformed event */ }
        }
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          // 用游标扫描整块缓冲，最后只截掉已消费的前缀：逐行 slice 在大 chunk 下是 O(n²) 拷贝。
          let start = 0
          let index
          while ((index = buffer.indexOf('\n', start)) >= 0) {
            const line = buffer.slice(start, index).replace(/\r$/, '')
            start = index + 1
            if (!line) { flushEvent(); continue }
            if (line.startsWith(':')) continue
            if (line.startsWith('data:')) eventData.push(line.slice(5).trimStart())
          }
          if (start > 0) buffer = buffer.slice(start)
        }
        throw new Error('OpenCode 事件流已断开')
      } catch (error) {
        if (!this.disposed && this.sseWanted && error?.name !== 'AbortError') {
          this.sseAttempts += 1
        }
      } finally {
        if (this.sseAbort === controller) this.sseAbort = null
        this.ssePromise = null
        if (this.sseWanted && !this.disposed) this.scheduleEventsReconnect()
      }
    })()
  }

  async reconcileLiveExecutions() {
    let payload
    try {
      payload = await this.apiData('GET', '/api/session/active', { timeout: 5000 })
    } catch { return }
    const active = new Set()
    if (Array.isArray(payload)) {
      for (const item of payload) {
        const id = typeof item === 'string' ? item : (item?.sessionID || item?.sessionId || item?.id || '')
        if (id) active.add(String(id))
      }
    } else if (payload && typeof payload === 'object') {
      for (const [key, value] of Object.entries(payload)) {
        const id = value?.sessionID || value?.sessionId || value?.id || key
        if (id) active.add(String(id))
      }
    }
    const now = Date.now()
    for (const id of active) {
      const hidden = this.isHiddenSession(id)
      if (hidden && !this.subscriptions.has(id)) continue
      const entry = this.live.get(id)
      if (entry?.executing) continue
      const live = this.liveOf(id)
      live.executing = true
      live.startedAt = live.startedAt || now
      if (!live.turnId) {
        const turnId = this.deliveredTurnBySession.get(id) || this.lastTurnBySession.get(id) || this.currentTurnId(id)
        this.activeTurnBySession.set(id, turnId)
        live.turnId = turnId
        this.emitFor(id, { type: 'turn.started', turn: { turn_id: turnId, status: 'running', started_at: live.startedAt, items: [] } })
      }
      this.emitFor(id, { type: 'agent', status: 'running', compacting: false, session_id: id })
      if (!hidden) this.emitSessionFrame('updated', id).catch(() => {})
    }
    for (const [id, live] of [...this.live.entries()]) {
      if (!live.executing || active.has(id)) continue
      let outcome = 'interrupted'
      try {
        const session = await this.getSession(id)
        const raw = String(session?.outcome || '')
        if (raw === 'succeeded') outcome = 'completed'
        else if (raw === 'failed') outcome = 'failed'
        else if (raw === 'interrupted') outcome = 'interrupted'
      } catch { /* keep interrupted fallback */ }
      this.finishExecution(id, outcome, now)
    }
  }

  resyncSubscriptions() {
    for (const [parent, agents] of [...this.subscriptions.entries()]) {
      this.emitInitialState(parent, [...agents]).catch(() => {})
    }
  }

  routeOf(rawSessionId) {
    const id = String(rawSessionId || '')
    if (this.sideParents.has(id)) return { parent: this.sideParents.get(id), agentId: id }
    return { parent: id, agentId: 'main' }
  }

  emitFor(rawSessionId, frame) {
    const id = String(rawSessionId || '')
    if (!id) return
    const route = this.routeOf(id)
    if (!this.subscriptions.has(route.parent)) return
    this.onEvent(route.parent, { ...frame, session_id: route.parent, ...(frame.agent_id ? {} : { agent_id: route.agentId }) })
  }

  emitGlobal(frame) {
    this.onEvent('', frame)
  }

  liveOf(sessionId) {
    const key = String(sessionId || '')
    let entry = this.live.get(key)
    if (!entry) {
      entry = { executing: false, tools: new Map(), openItems: new Map(), startedAt: 0, turnId: '', fallbackTurnId: '', interruptedRequested: false, stepError: null, idleTimer: null }
      this.live.set(key, entry)
    }
    if (!entry.tools) entry.tools = new Map()
    if (!entry.openItems) entry.openItems = new Map()
    return entry
  }

  currentTurnId(sessionId, fallback = '') {
    const key = String(sessionId || '')
    const active = this.activeTurnBySession.get(key)
    if (active) return active
    const live = this.live.get(key)
    if (live?.turnId) return live.turnId
    const last = this.lastTurnBySession.get(key)
    if (last) return last
    if (fallback) return fallback
    const entry = this.liveOf(key)
    if (!entry.fallbackTurnId) entry.fallbackTurnId = `live_${key}_${Date.now()}`
    return entry.fallbackTurnId
  }

  isHiddenSession(sessionId, session = null) {
    const id = String(sessionId || '')
    if (!id) return false
    if (this.sideParents.has(id)) return true
    const info = session || this.sessionCache.get(id)
    if (info?.parent_id || info?.parentID) return true
    if (info?.metadata?.bongproject?.side) return true
    return false
  }

  trackPendingInteraction(sessionId, interactionId, kind) {
    const id = String(sessionId || '')
    if (!id || !interactionId) return
    let map = this.pendingInteractions.get(id)
    if (!map) {
      map = new Map()
      this.pendingInteractions.set(id, map)
    }
    map.set(String(interactionId), String(kind || 'approval'))
  }

  untrackPendingInteraction(sessionId, interactionId) {
    const id = String(sessionId || '')
    const map = this.pendingInteractions.get(id)
    if (!map) return
    map.delete(String(interactionId || ''))
    if (!map.size) this.pendingInteractions.delete(id)
  }

  pendingKindOf(sessionId) {
    const map = this.pendingInteractions.get(String(sessionId || ''))
    if (!map || !map.size) return 'none'
    for (const kind of map.values()) if (kind === 'question') return 'question'
    return 'approval'
  }

  async emitInteractionFor(sessionId, frame) {
    const id = String(sessionId || '')
    if (!id) return
    if (this.sideParents.has(id) || this.subscriptions.has(id)) {
      this.emitFor(id, frame)
      return
    }
    let info = this.sessionCache.get(id)
    if (!info) {
      try { info = await this.getSession(id) } catch { info = null }
    }
    const parent = String(info?.parent_id || this.sessionParents.get(id) || '')
    if (!parent || !this.subscriptions.has(parent)) return
    if (frame.type === 'interaction' && frame.interaction_id) {
      let map = this.childInteractions.get(parent)
      if (!map) {
        map = new Map()
        this.childInteractions.set(parent, map)
      }
      if (frame.status === 'pending') {
        map.set(frame.interaction_id, frame)
        this.trackPendingInteraction(parent, frame.interaction_id, frame.kind || 'approval')
      } else {
        map.delete(frame.interaction_id)
        this.untrackPendingInteraction(parent, frame.interaction_id)
      }
      if (!map.size) this.childInteractions.delete(parent)
    }
    this.onEvent(parent, { ...frame, session_id: parent, agent_id: 'main' })
  }

  cleanupSession(sessionId) {
    const id = String(sessionId || '')
    if (!id) return
    const remove = target => {
      const key = String(target || '')
      if (!key) return
      const liveEntry = this.live.get(key)
      if (liveEntry?.idleTimer) { clearTimeout(liveEntry.idleTimer); liveEntry.idleTimer = null }
      this.live.delete(key)
      this.lastTurnBySession.delete(key)
      this.activeTurnBySession.delete(key)
      this.deliveredTurnBySession.delete(key)
      this.pendingInteractions.delete(key)
      this.childInteractions.delete(key)
      this.sessionCache.delete(key)
      this.sessionParents.delete(key)
      this.permissionSynced.delete(key)
      for (const [taskId, owner] of [...this.taskWatchers]) if (String(owner) === key) this.taskWatchers.delete(taskId)
      for (const [taskId, info] of [...this.shellTasks]) if (String(info?.sessionId || '') === key) this.shellTasks.delete(taskId)
      this.subscriptions.delete(key)
      for (const [iid, owner] of [...this.interactionTargets]) {
        if (String(owner) === key) this.interactionTargets.delete(iid)
      }
    }
    for (const [child, parent] of [...this.sideParents]) {
      if (String(parent) === id || String(child) === id) {
        this.sideParents.delete(child)
        remove(child)
      }
    }
    remove(id)
  }

  finishExecution(sessionId, outcome, created = Date.now(), options = {}) {
    const key = String(sessionId || '')
    const live = this.live.get(key)
    if (!live?.executing && !options.force) return false
    const turnId = this.activeTurnBySession.get(key) || live?.turnId || this.currentTurnId(key)
    const stepError = live?.stepError || null
    if (live) {
      if (live.idleTimer) { clearTimeout(live.idleTimer); live.idleTimer = null }
      const toolOutcome = outcome === 'completed' ? 'failed' : outcome
      for (const [itemId, entry] of [...(live.tools || new Map()).entries()]) {
        this.emitFor(sessionId, {
          type: 'item.ended',
          turn_id: turnId,
          item_id: itemId,
          item: {
            item_id: itemId,
            type: 'tool_call',
            name: entry?.name || 'tool',
            status: 'ended',
            outcome: toolOutcome,
            error: toolOutcome === 'interrupted' ? '执行已中断' : '执行未完成',
            ended_at: created,
            ...(entry?.input ? { input: entry.input } : {})
          }
        })
      }
      for (const [itemId, type] of [...(live.openItems || new Map()).entries()]) {
        this.emitFor(sessionId, {
          type: 'item.ended',
          turn_id: turnId,
          item_id: itemId,
          item: { item_id: itemId, type: type || 'assistant_message', status: 'ended', ended_at: created }
        })
      }
      live.tools.clear()
      live.openItems.clear()
      live.executing = false
      live.turnId = ''
      live.fallbackTurnId = ''
      live.startedAt = 0
      live.interruptedRequested = false
      live.stepError = null
    }
    this.activeTurnBySession.delete(key)
    this.deliveredTurnBySession.delete(key)
    this.lastTurnBySession.delete(key)
    this.emitFor(sessionId, {
      type: 'turn.ended',
      turn: { turn_id: turnId, status: 'ended', outcome, ended_at: created }
    })
    this.emitFor(sessionId, { type: 'agent', status: 'idle', compacting: false, session_id: sessionId })
    if (outcome === 'failed') {
      const error = options.error || stepError || {}
      if (!isInterruptedStepError(error)) {
        this.emitFor(sessionId, {
          type: 'notice',
          level: 'error',
          title: 'OpenCode 运行出错',
          detail: String(error.message || '本轮对话失败'),
          code: String(error.type || '')
        })
      }
    }
    if (options.offline) {
      if (!this.isHiddenSession(sessionId)) {
        const cached = this.sessionCache.get(key)
        if (cached) {
          this.emitGlobal({
            type: 'session',
            change: 'updated',
            session: { ...cached, activity: 'idle', status: 'idle', last_turn_outcome: outcome, lastTurnOutcome: outcome, updated_at: new Date(created).toISOString() },
            turn_ended: true,
            turn_id: turnId,
            outcome,
            ended_at: created
          })
        }
      }
      return true
    }
    this.refreshContext(sessionId).catch(() => {})
    this.emitSessionFrame('updated', sessionId, { turn_ended: true, turn_id: turnId, outcome, ended_at: created }).catch(() => {})
    return true
  }

  handleIdle(sessionId, created = Date.now()) {
    const key = String(sessionId || '')
    const live = this.live.get(key)
    if (live?.executing) {
      if (!live.idleTimer) {
        live.idleTimer = setTimeout(() => {
          live.idleTimer = null
          const entry = this.live.get(key)
          if (!entry?.executing) {
            this.emitSessionFrame('updated', sessionId).catch(() => {})
            this.refreshContext(sessionId).catch(() => {})
            return
          }
          const outcome = entry.interruptedRequested ? 'interrupted' : (entry.stepError ? 'failed' : 'completed')
          this.finishExecution(sessionId, outcome, created, { error: outcome === 'failed' ? entry.stepError : null })
        }, 120)
      }
    } else {
      this.emitSessionFrame('updated', sessionId).catch(() => {})
      this.refreshContext(sessionId).catch(() => {})
    }
  }

  async handleEvent(event) {
    if (!event || !event.type) return
    const data = event.data || {}
    const sessionId = String(data.sessionID || data.session_id || data.form?.sessionID || '')
    const created = Number(event.created || Date.now())

    switch (event.type) {
      case 'permission.asked': {
        const id = String(data.id || '')
        if (!id) return
        if (this.permissionModeOf(sessionId) === 'auto') {
          this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(id)}/reply`, { body: { decision: 'once' } }).catch(() => {})
          return
        }
        this.interactionTargets.set(`perm:${id}`, sessionId)
        this.trackPendingInteraction(sessionId, `perm:${id}`, 'approval')
        const resources = Array.isArray(data.resources) ? data.resources : []
        const request = {
          tool_name: String(data.action || data.metadata?.tool || '工具调用'),
          action: resources.slice(0, 2).join(' · ').slice(0, 120),
          tool_input_display: data.message || { action: data.action, resources, metadata: data.metadata || {} }
        }
        await this.emitInteractionFor(sessionId, {
          type: 'interaction',
          interaction_id: `perm:${id}`,
          kind: 'approval',
          status: 'pending',
          request
        })
        return
      }
      case 'permission.replied': {
        const id = String(data.requestID || data.id || '')
        if (!id) return
        this.interactionTargets.delete(`perm:${id}`)
        this.untrackPendingInteraction(sessionId, `perm:${id}`)
        await this.emitInteractionFor(sessionId, { type: 'interaction', interaction_id: `perm:${id}`, status: 'resolved' })
        return
      }
      case 'form.created': {
        const form = data.form || {}
        if (!form.id) return
        const targetSession = String(form.sessionID || sessionId || '')
        const interaction = this.formToInteraction(form)
        this.interactionTargets.set(`form:${form.id}`, targetSession)
        this.trackPendingInteraction(targetSession, `form:${form.id}`, 'question')
        await this.emitInteractionFor(targetSession, interaction)
        return
      }
      case 'form.replied':
      case 'form.cancelled': {
        const id = String(data.id || '')
        if (!id) return
        this.interactionTargets.delete(`form:${id}`)
        this.untrackPendingInteraction(sessionId, `form:${id}`)
        await this.emitInteractionFor(sessionId || data.sessionID, { type: 'interaction', interaction_id: `form:${id}`, status: 'resolved' })
        return
      }
      case 'session.inbox.enqueued': {
        if (data.item?.type !== 'user') return
        const inboxId = String(data.inboxID || '')
        if (!inboxId) return
        const text = String(data.item?.payload?.text || '')
        this.lastTurnBySession.set(sessionId, inboxId)
        this.promptTexts.set(inboxId, inboxId)
        this.emitUserItem(sessionId, inboxId, text, created, data.item?.delivery === 'steer', true, data.item?.skills || data.item?.payload?.skills || [])
        return
      }
      case 'session.inbox.delivered': {
        const inboxId = String(data.inboxID || '')
        if (!inboxId) return
        this.deliveredTurnBySession.set(sessionId, inboxId)
        // 插入（steer）会在同一轮执行中直接投递，后续助手输出要挂到这条用户消息之后。
        this.activeTurnBySession.set(sessionId, inboxId)
        const live = this.liveOf(sessionId)
        if (live.turnId) live.turnId = inboxId
        return
      }
      case 'session.inbox.cancelled': {
        const inboxId = String(data.inboxID || '')
        if (!inboxId) return
        if (this.lastTurnBySession.get(sessionId) === inboxId) this.lastTurnBySession.delete(sessionId)
        if (this.deliveredTurnBySession.get(sessionId) === inboxId) this.deliveredTurnBySession.delete(sessionId)
        if (this.emittedUsers.has(inboxId)) {
          this.emitFor(sessionId, { type: 'item.removed', turn_id: inboxId, item_id: inboxId })
          this.emitFor(sessionId, {
            type: 'turn.ended',
            turn: { turn_id: inboxId, status: 'ended', outcome: 'interrupted', ended_at: created }
          })
        }
        return
      }
      case 'session.inbox.delivery.changed': {
        const inboxId = String(data.inboxID || '')
        if (!inboxId) return
        this.emitFor(sessionId, {
          type: 'item.updated',
          turn_id: inboxId,
          item_id: inboxId,
          set: { placement: data.delivery === 'steer' ? 'steer' : '' }
        })
        return
      }
      case 'session.execution.started': {
        const key = String(sessionId || '')
        const live = this.liveOf(sessionId)
        const delivered = this.deliveredTurnBySession.get(key)
        const last = this.lastTurnBySession.get(key)
        const turnId = delivered || last || this.currentTurnId(sessionId)
        if (delivered === turnId) this.deliveredTurnBySession.delete(key)
        this.activeTurnBySession.set(key, turnId)
        live.executing = true
        live.turnId = turnId
        live.fallbackTurnId = ''
        if (live.idleTimer) { clearTimeout(live.idleTimer); live.idleTimer = null }
        live.tools.clear()
        live.openItems.clear()
        live.stepError = null
        if (!live.startedAt) live.startedAt = created
        this.emitFor(sessionId, {
          type: 'turn.started',
          turn: { turn_id: turnId, status: 'running', started_at: created, items: [] }
        })
        this.emitFor(sessionId, { type: 'agent', status: 'running', compacting: false, session_id: sessionId })
        this.emitSessionFrame('updated', sessionId).catch(() => {})
        return
      }
      case 'session.status': {
        const statusType = String(data.status?.type || '')
        if (statusType === 'busy' || statusType === 'retry') {
          const live = this.liveOf(sessionId)
          if (!live.executing) {
            live.executing = true
            if (!live.turnId) {
              const turnId = this.deliveredTurnBySession.get(sessionId) || this.lastTurnBySession.get(sessionId) || this.currentTurnId(sessionId)
              this.activeTurnBySession.set(sessionId, turnId)
              live.turnId = turnId
              this.emitFor(sessionId, { type: 'turn.started', turn: { turn_id: turnId, status: 'running', started_at: created, items: [] } })
            }
            this.emitFor(sessionId, { type: 'agent', status: 'running', compacting: false, session_id: sessionId })
            this.emitSessionFrame('updated', sessionId).catch(() => {})
          }
        } else if (statusType === 'idle') {
          this.handleIdle(sessionId, created)
        }
        return
      }
      case 'session.step.started': {
        const live = this.liveOf(sessionId)
        if (!live.executing) {
          live.executing = true
          if (!live.turnId) {
            const turnId = this.deliveredTurnBySession.get(sessionId) || this.lastTurnBySession.get(sessionId) || this.currentTurnId(sessionId)
            this.activeTurnBySession.set(sessionId, turnId)
            live.turnId = turnId
            this.emitFor(sessionId, { type: 'turn.started', turn: { turn_id: turnId, status: 'running', started_at: created, items: [] } })
          }
          this.emitSessionFrame('updated', sessionId).catch(() => {})
        }
        this.emitFor(sessionId, {
          type: 'agent',
          status: 'running',
          agent: String(data.agent || ''),
          model: modelKey(data.model),
          thinking: variantOf(data.model),
          permission_mode: this.permissionModeOf(sessionId),
          plan_mode: String(data.agent || '') === 'plan',
          session_id: sessionId
        })
        return
      }
      case 'session.step.ended': {
        this.refreshContext(sessionId).catch(() => {})
        return
      }
      case 'session.step.failed': {
        const live = this.liveOf(sessionId)
        if (isInterruptedStepError(data.error)) {
          live.interruptedRequested = true
          live.stepError = null
        } else {
          live.stepError = data.error || { message: '步骤执行失败', type: 'step_failed' }
        }
        return
      }
      case 'session.text.started': {
        const itemId = `${data.assistantMessageID}:text:${data.ordinal}`
        this.liveOf(sessionId).openItems.set(itemId, 'assistant_message')
        this.emitFor(sessionId, {
          type: 'item.started',
          turn_id: this.currentTurnId(sessionId),
          item: { item_id: itemId, type: 'assistant_message', text: '', status: 'running', created_at: created }
        })
        return
      }
      case 'session.text.delta': {
        this.emitFor(sessionId, {
          type: 'item.delta',
          turn_id: this.currentTurnId(sessionId),
          item_id: `${data.assistantMessageID}:text:${data.ordinal}`,
          item_type: 'assistant_message',
          field: 'text',
          delta: String(data.delta || '')
        })
        return
      }
      case 'session.text.ended': {
        const itemId = `${data.assistantMessageID}:text:${data.ordinal}`
        this.live.get(String(sessionId || ''))?.openItems.delete(itemId)
        this.emitFor(sessionId, {
          type: 'item.ended',
          turn_id: this.currentTurnId(sessionId),
          item_id: itemId,
          item: { item_id: itemId, type: 'assistant_message', text: String(data.text || ''), status: 'ended', ended_at: created }
        })
        return
      }
      case 'session.reasoning.started': {
        const itemId = `${data.assistantMessageID}:reasoning:${data.ordinal}`
        this.liveOf(sessionId).openItems.set(itemId, 'reasoning')
        this.emitFor(sessionId, {
          type: 'item.started',
          turn_id: this.currentTurnId(sessionId),
          item: { item_id: itemId, type: 'reasoning', text: '', status: 'running', started_at: created, created_at: created }
        })
        return
      }
      case 'session.reasoning.delta': {
        this.emitFor(sessionId, {
          type: 'item.delta',
          turn_id: this.currentTurnId(sessionId),
          item_id: `${data.assistantMessageID}:reasoning:${data.ordinal}`,
          item_type: 'reasoning',
          field: 'text',
          delta: String(data.delta || '')
        })
        return
      }
      case 'session.reasoning.ended': {
        const itemId = `${data.assistantMessageID}:reasoning:${data.ordinal}`
        this.live.get(String(sessionId || ''))?.openItems.delete(itemId)
        this.emitFor(sessionId, {
          type: 'item.ended',
          turn_id: this.currentTurnId(sessionId),
          item_id: itemId,
          item: { item_id: itemId, type: 'reasoning', text: String(data.text || ''), status: 'ended', ended_at: created }
        })
        return
      }
      case 'session.tool.input.started': {
        const itemId = `${data.assistantMessageID}:tool:${data.id}`
        const name = normalizeToolName(data.name)
        this.toolNames.set(`${data.assistantMessageID}:${data.id}`, { name, raw: data.name, input: '' })
        this.liveOf(sessionId).tools.set(itemId, { name, input: '' })
        this.emitFor(sessionId, {
          type: 'item.started',
          turn_id: this.currentTurnId(sessionId),
          item: { item_id: itemId, type: 'tool_call', name, input: '', status: 'running', outcome: '', started_at: created, created_at: created }
        })
        return
      }
      case 'session.tool.input.delta': {
        const key = `${data.assistantMessageID}:${data.id}`
        const entry = this.toolNames.get(key) || { name: 'tool', raw: '', input: '' }
        entry.input = `${entry.input || ''}${String(data.delta || '')}`
        this.toolNames.set(key, entry)
        const itemId = `${data.assistantMessageID}:tool:${data.id}`
        const liveTool = this.live.get(String(sessionId || ''))?.tools.get(itemId)
        if (liveTool) liveTool.input = entry.input
        this.emitFor(sessionId, {
          type: 'item.updated',
          turn_id: this.currentTurnId(sessionId),
          item_id: itemId,
          set: { input: entry.input }
        })
        return
      }
      case 'session.tool.input.ended': {
        const key = `${data.assistantMessageID}:${data.id}`
        const entry = this.toolNames.get(key) || { name: 'tool', raw: '', input: '' }
        entry.input = String(data.text || '')
        this.toolNames.set(key, entry)
        const itemId = `${data.assistantMessageID}:tool:${data.id}`
        const liveTool = this.live.get(String(sessionId || ''))?.tools.get(itemId)
        if (liveTool) liveTool.input = entry.input
        this.emitFor(sessionId, {
          type: 'item.updated',
          turn_id: this.currentTurnId(sessionId),
          item_id: itemId,
          set: { input: entry.input }
        })
        return
      }
      case 'session.tool.called': {
        const key = `${data.assistantMessageID}:${data.id}`
        const entry = this.toolNames.get(key) || { name: 'tool', raw: '', input: '' }
        const text = inputText(data.input)
        entry.input = text
        this.toolNames.set(key, entry)
        const display = toolDisplay(entry.raw || entry.name, data.input)
        const itemId = `${data.assistantMessageID}:tool:${data.id}`
        this.liveOf(sessionId).tools.set(itemId, { name: entry.name || 'tool', input: text })
        if (String(entry.raw || data.name || '').toLowerCase() === 'todowrite') {
          const items = todoUiItems(data.input)
          if (items.length) this.emitFor(sessionId, { type: 'todo', items, session_id: sessionId })
        }
        this.emitFor(sessionId, {
          type: 'item.started',
          turn_id: this.currentTurnId(sessionId),
          item: {
            item_id: itemId,
            type: 'tool_call',
            name: entry.name || 'tool',
            input: text,
            status: 'running',
            outcome: '',
            started_at: created,
            created_at: created,
            ...(display ? { display } : {})
          }
        })
        return
      }
      case 'session.tool.success': {
        const key = `${data.assistantMessageID}:${data.id}`
        const entry = this.toolNames.get(key) || {}
        const itemId = `${data.assistantMessageID}:tool:${data.id}`
        this.live.get(String(sessionId || ''))?.tools.delete(itemId)
        this.emitFor(sessionId, {
          type: 'item.ended',
          turn_id: this.currentTurnId(sessionId),
          item_id: itemId,
          item: {
            item_id: itemId,
            type: 'tool_call',
            name: entry.name || 'tool',
            status: 'ended',
            outcome: 'completed',
            output: toolContentText(data.content),
            ended_at: created
          }
        })
        return
      }
      case 'session.tool.failed': {
        const key = `${data.assistantMessageID}:${data.id}`
        const entry = this.toolNames.get(key) || {}
        const itemId = `${data.assistantMessageID}:tool:${data.id}`
        this.live.get(String(sessionId || ''))?.tools.delete(itemId)
        this.emitFor(sessionId, {
          type: 'item.ended',
          turn_id: this.currentTurnId(sessionId),
          item_id: itemId,
          item: {
            item_id: itemId,
            type: 'tool_call',
            name: entry.name || 'tool',
            status: 'ended',
            outcome: 'failed',
            error: String(data.error?.message || '工具执行失败'),
            output: toolContentText(data.content),
            ended_at: created
          }
        })
        return
      }
      case 'session.compaction.started': {
        this.emitFor(sessionId, { type: 'agent', status: 'running', compacting: true, session_id: sessionId })
        return
      }
      case 'session.compaction.ended':
      case 'session.compaction.failed': {
        const live = this.live.get(String(sessionId || ''))
        this.emitFor(sessionId, { type: 'agent', status: live?.executing ? 'running' : 'idle', compacting: false, session_id: sessionId })
        this.emitTurnsRefresh(sessionId, { pageSize: 12 }).catch(() => {})
        return
      }
      case 'shell.created': {
        const info = data.info || {}
        const owner = String(info.metadata?.sessionID || '')
        const id = String(info.id || '')
        if (!owner || !id) return
        this.shellTasks.set(id, { sessionId: owner })
        if (info.metadata?.background === true) {
          const task = taskFromShellJob({
            shellID: id,
            status: info.status || 'running',
            command: info.command,
            title: info.command,
            time: { started: info.time?.started, completed: info.time?.completed }
          })
          if (task) this.emitFor(owner, { type: 'task', ...task, session_id: owner })
        }
        return
      }
      case 'shell.exited': {
        const id = String(data.id || '')
        const owner = String(this.shellTasks.get(id)?.sessionId || '')
        if (!id || !owner) return
        const task = taskFromShellJob({ shellID: id, status: 'exited', time: { completed: created } })
        if (task && this.shellTasks.has(id)) {
          this.emitFor(owner, { type: 'task', ...task, session_id: owner })
          if (this.taskWatchers.get(id) === owner) this.emitTaskOutput(owner, id).catch(() => {})
        }
        return
      }
      case 'experimental.job.updated': {
        const info = data.info || {}
        if (String(info.kind || '') !== 'shell') return
        const owner = String(info.sessionID || '')
        const id = String(info.shellID || info.id || '')
        if (!owner || !id) return
        this.shellTasks.set(id, { sessionId: owner })
        const task = taskFromShellJob(info)
        if (!task) return
        this.emitFor(owner, { type: 'task', ...task, session_id: owner })
        if (task.status === 'ended' && this.taskWatchers.get(id) === owner) this.emitTaskOutput(owner, id).catch(() => {})
        return
      }
      case 'session.execution.succeeded':
      case 'session.execution.failed':
      case 'session.execution.interrupted': {
        const failedByInterrupt = event.type === 'session.execution.failed' && isInterruptedStepError(data.error)
        const outcome = event.type === 'session.execution.succeeded' ? 'completed' : (event.type === 'session.execution.failed' && !failedByInterrupt) ? 'failed' : 'interrupted'
        const finished = this.finishExecution(sessionId, outcome, created, { error: failedByInterrupt ? null : (data.error || null) })
        if (!finished) this.emitSessionFrame('updated', sessionId).catch(() => {})
        return
      }
      case 'session.usage.updated': {
        this.refreshContext(sessionId).catch(() => {})
        this.emitSessionFrame('updated', sessionId).catch(() => {})
        return
      }
      case 'session.idle': {
        this.handleIdle(sessionId, created)
        return
      }
      case 'integration.updated':
      case 'provider.updated':
      case 'model.updated':
      case 'credential.updated':
      case 'credential.switched': {
        if (this.modelsDirtyTimer) clearTimeout(this.modelsDirtyTimer)
        this.modelsDirtyTimer = setTimeout(() => {
          this.modelsDirtyTimer = null
          this.emitGlobal({ type: 'models.changed' })
        }, 600)
        return
      }
      case 'session.created':
      case 'session.renamed':
      case 'session.metadata.updated':
      case 'session.archived':
      case 'session.unarchived':
      case 'session.moved':
      case 'session.model.selected':
      case 'session.agent.selected': {
        if (sessionId) {
          const info = this.sessionCache.get(sessionId)
          if (info?.metadata?.bongproject?.side && info.metadata.bongproject.parentSessionId) {
            this.sideParents.set(sessionId, String(info.metadata.bongproject.parentSessionId))
          }
          this.emitSessionFrame('updated', sessionId).catch(() => {})
          this.emitFor(sessionId, {
            type: 'agent',
            status: this.live.get(sessionId)?.executing ? 'running' : 'idle',
            permission_mode: this.permissionModeOf(sessionId),
            session_id: sessionId
          })
        }
        return
      }
      case 'session.deleted': {
        if (sessionId) {
          const hidden = this.isHiddenSession(sessionId, this.sessionCache.get(sessionId))
          this.cleanupSession(sessionId)
          if (!hidden) this.emitGlobal({ type: 'session', change: 'deleted', session: { id: sessionId } })
        }
        return
      }
      case 'session.forked': {
        const child = String(data.sessionID || data.sessionId || '')
        if (child) this.emitSessionFrame('updated', child).catch(() => {})
        return
      }
      default:
        return
    }
  }

  emitUserItem(sessionId, inboxId, text, createdAt, steer, fromEvent = false, skills = [], attachments = []) {
    if (!inboxId) return
    if (fromEvent && this.emittedUsers.has(inboxId)) return
    this.emittedUsers.add(inboxId)
    const promptId = this.promptTexts.get(inboxId) || inboxId
    const cleanText = stripAttachmentContext(text)
    const parsedAttachments = attachmentEntriesFromText(text)
    const itemSkills = skillList(skills)
    const pluginList = pluginEntriesFromText(text)
    const pluginBadge = pluginList[0] || null
    const itemAttachments = Array.isArray(attachments) && attachments.length
      ? attachments
      : (parsedAttachments.length ? parsedAttachments : (Array.isArray(attachments) ? attachments : []))
    this.emitFor(sessionId, {
      type: 'item.started',
      turn_id: inboxId,
      item: {
        item_id: inboxId,
        type: 'user_message',
        text: cleanText,
        created_at: createdAt || Date.now(),
        placement: steer ? 'steer' : '',
        prompt_ids: [promptId],
        ...(itemSkills.length ? { skills: itemSkills } : {}),
        ...(pluginBadge ? { plugin: pluginBadge } : {}),
        ...(pluginList.length > 1 ? { plugins: pluginList } : {}),
        ...(itemAttachments.length ? { attachments: itemAttachments } : {})
      }
    })
    this.emitFor(sessionId, {
      type: 'item.ended',
      turn_id: inboxId,
      item_id: inboxId,
      item: {
        item_id: inboxId,
        type: 'user_message',
        text: cleanText,
        created_at: createdAt || Date.now(),
        placement: steer ? 'steer' : '',
        prompt_ids: [promptId],
        ...(itemSkills.length ? { skills: itemSkills } : {}),
        ...(pluginBadge ? { plugin: pluginBadge } : {}),
        ...(pluginList.length > 1 ? { plugins: pluginList } : {}),
        ...(itemAttachments.length ? { attachments: itemAttachments } : {})
      }
    })
  }

  async emitTurnsRefresh(sessionId, options = {}) {
    try {
      const data = await this.getTurns(sessionId, { agentId: 'main', ...options })
      this.emitFor(sessionId, { type: 'turns', turn_id: '', turns: data.turns || [] })
    } catch { /* ignore */ }
  }

  async refreshContext(sessionId) {
    try {
      const usage = await this.apiData('GET', `/api/experimental/session/${encodeURIComponent(sessionId)}/context/usage`, {
        query: { topItems: 1, includeText: 'false' },
        timeout: 8000
      })
      if (!usage) return
      const used = Number(usage.estimatedTotal ?? usage.window?.measured) || 0
      const max = Number(usage.window?.limit) || 0
      if (!used && !max) return
      this.emitFor(sessionId, { type: 'context', context_tokens: used, max_context_tokens: max, session_id: sessionId })
    } catch { /* context usage is optional */ }
  }

  async emitSessionFrame(change, sessionId, extra = {}) {
    try {
      const session = await this.getSession(sessionId)
      if (!session) return
      this.sessionCache.set(sessionId, session)
      if (this.isHiddenSession(sessionId, session)) return
      this.emitGlobal({ type: 'session', change, session, ...extra })
    } catch { /* ignore */ }
  }

  formToInteraction(form) {
    const fields = Array.isArray(form.fields) ? form.fields : []
    const askQuestion = form.metadata?.kind === 'question'
    const questions = fields.map(field => {
      const key = String(field.key || field.id || '')
      const title = String(field.title || '')
      const description = String(field.description || '')
      const options = Array.isArray(field.options) ? field.options : []
      // OpenCode question 工具把 header 放在 title、问题正文放在 description；普通表单则是 title + 说明。
      const questionText = askQuestion ? (description || title || key) : (title || description || key)
      const body = askQuestion ? '' : (description && description !== questionText ? description : '')
      return {
        id: key,
        header: String(title || form.title || '请填写信息'),
        question: questionText,
        body,
        multi_select: field.type === 'multiselect',
        allow_other: field.custom === true || (field.type === 'string' && !options.length),
        other_label: askQuestion ? '其他（自定义回答）' : '其他答案',
        options: options.map(option => ({
          id: String(option.value ?? option.id ?? option.label ?? ''),
          label: String(option.label ?? option.value ?? ''),
          description: String(option.description || '')
        }))
      }
    })
    return {
      type: 'interaction',
      interaction_id: `form:${form.id}`,
      kind: 'question',
      status: 'pending',
      request: { questions, title: form.title || '' }
    }
  }

  /* ------------------------------------------------------------------ */
  /* models / providers / integrations                                   */
  /* ------------------------------------------------------------------ */

  async loadIntegrationNames(force = false) {
    if (!force && this.integrationCache && Date.now() - this.integrationAt < 60000) return this.integrationCache
    try {
      const data = await this.apiData('GET', '/api/integration', { timeout: 15000 })
      const rows = Array.isArray(data) ? data : []
      const map = new Map(rows.map(item => [String(item.id || ''), String(item.name || item.id || '')]))
      this.integrationCache = map
      this.integrationAt = Date.now()
      return map
    } catch {
      return this.integrationCache || new Map()
    }
  }

  mapModelRow(model, names = new Map(), providerNames = new Map()) {
    const providerID = String(model.providerID || 'opencode')
    const variants = Array.isArray(model.variants) ? model.variants.map(item => String(item.id || '')).filter(Boolean) : []
    const defaultVariant = String(model.experimental?.defaultVariant || '')
    return {
      model: `${providerID}/${model.modelID}`,
      display_name: String(model.name || model.modelID),
      provider: providerID,
      provider_name: providerNames.get(providerID) || names.get(providerID) || providerID,
      max_context_size: Number(model.limit?.context) || 0,
      support_efforts: variants,
      default_effort: defaultVariant && variants.includes(defaultVariant) ? defaultVariant : '',
      capabilities: model.capabilities || null
    }
  }

  async providerNameMap() {
    const map = new Map()
    try {
      const providers = await this.listProviders()
      for (const item of providers) map.set(String(item.id), String(item.display_name || item.name || item.id))
    } catch { /* ignore */ }
    return map
  }

  async listModels() {
    let rows = []
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        const data = await this.apiData('GET', '/api/model', { timeout: 15000 })
        rows = Array.isArray(data) ? data : []
      } catch { rows = [] }
      if (rows.length) break
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    const names = await this.loadIntegrationNames()
    const providerNames = await this.providerNameMap()
    const mapped = []
    const seen = new Set()
    for (const model of rows) {
      if (!model || !model.modelID) continue
      const row = this.mapModelRow(model, names, providerNames)
      if (seen.has(row.model)) continue
      seen.add(row.model)
      mapped.push(row)
    }
    return mapped
  }

  // 内核默认模型（/api/model/default）：新建对话未指定模型时 OpenCode 实际采用的模型及其默认档位。
  async defaultModel() {
    try {
      const row = await this.apiData('GET', '/api/model/default', { timeout: 12000 })
      if (!row?.modelID) return null
      const names = await this.loadIntegrationNames()
      const providerNames = await this.providerNameMap()
      return this.mapModelRow(row, names, providerNames)
    } catch { return null }
  }

  async listProviders() {
    const names = await this.loadIntegrationNames()
    let rows = []
    try {
      const data = await this.apiData('GET', '/api/provider', { timeout: 12000 })
      rows = Array.isArray(data) ? data : []
    } catch { rows = [] }
    const mapped = new Map()
    for (const item of rows) {
      if (!item?.id) continue
      mapped.set(String(item.id), {
        id: String(item.id),
        display_name: String(item.name || names.get(String(item.id)) || item.id),
        name: String(item.name || item.id),
        integration_id: String(item.integrationID || item.id || ''),
        activation: String(item.activation || '')
      })
    }
    for (const [id, name] of names) {
      if (!mapped.has(id)) mapped.set(id, { id, display_name: name, name, integration_id: id, activation: '' })
    }
    return [...mapped.values()]
  }

  async listIntegrations() {
    const data = await this.apiData('GET', '/api/integration', { timeout: 15000 })
    const rows = Array.isArray(data) ? data : []
    const preferred = new Set(['deepseek', 'kimi-code-plan-global', 'kimi-code-plan-cn', 'moonshotai', 'openai', 'anthropic', 'google', 'openrouter', 'zai', 'minimax', 'alibaba', 'stepfun', 'xai', 'opencode'])
    return rows
      .filter(item => item && item.id)
      .map(item => ({
        id: String(item.id),
        name: String(item.name || item.id),
        preferred: preferred.has(String(item.id)),
        connected: Array.isArray(item.connections) && item.connections.length > 0,
        methods: Array.isArray(item.methods) ? item.methods.map(method => ({ type: method.type, label: method.label || '', id: method.id || '' })) : []
      }))
  }

  async listCredentials() {
    const data = await this.apiData('GET', '/api/credential')
    return Array.isArray(data) ? data : []
  }

  async connectIntegrationKey(integrationID, key, options = {}) {
    if (!integrationID) throw new OpenCodeApiError('缺少 Provider 标识')
    const value = String(key || '').trim()
    if (!value) throw new OpenCodeApiError('请填写 API Key')
    await this.request('POST', `/api/integration/${encodeURIComponent(integrationID)}/connect/key`, {
      body: { key: value, label: options.label || undefined },
      timeout: 30000
    })
    this.integrationCache = null
    return { ok: true }
  }

  async connectIntegrationOAuth(integrationID, methodID, options = {}) {
    if (!integrationID) throw new OpenCodeApiError('缺少 Provider 标识')
    const method = String(methodID || '').trim()
    if (!method) throw new OpenCodeApiError('缺少 OAuth 登录方式')
    const attempt = await this.apiData('POST', `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth`, {
      body: { methodID: method, ...(options.label ? { label: options.label } : {}) },
      timeout: 30000
    })
    this.integrationCache = null
    if (!attempt || !attempt.attemptID) throw new OpenCodeApiError('OpenCode 没有返回授权信息')
    return attempt
  }

  async oauthAttemptStatus(integrationID, attemptID) {
    if (!integrationID || !attemptID) throw new OpenCodeApiError('缺少授权信息')
    return this.apiData('GET', `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth/${encodeURIComponent(attemptID)}`, { timeout: 10000 })
  }

  async completeIntegrationOAuth(integrationID, attemptID, code) {
    if (!integrationID || !attemptID) throw new OpenCodeApiError('缺少授权信息')
    const value = String(code || '').trim()
    if (!value) throw new OpenCodeApiError('请填写授权码或回调地址')
    await this.request('POST', `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth/${encodeURIComponent(attemptID)}/complete`, {
      body: { code: value },
      timeout: 30000
    })
    this.integrationCache = null
    return { ok: true }
  }

  async cancelIntegrationOAuth(integrationID, attemptID) {
    if (!integrationID || !attemptID) return { ok: true }
    try {
      await this.request('DELETE', `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth/${encodeURIComponent(attemptID)}`, { timeout: 10000 })
    } catch { /* 授权已结束或已过期时取消失败可忽略 */ }
    this.integrationCache = null
    return { ok: true }
  }

  async removeCredential(id) {
    if (!id) throw new OpenCodeApiError('缺少凭据 id')
    await this.request('DELETE', `/api/credential/${encodeURIComponent(id)}`)
    this.integrationCache = null
    return { ok: true }
  }

  async activateCredential(id) {
    if (!id) throw new OpenCodeApiError('缺少凭据 id')
    await this.request('POST', `/api/credential/${encodeURIComponent(id)}/activate`)
    return { ok: true }
  }

  normalizeBaseURL(value) {
    let url = String(value || '').trim()
    if (!url) return ''
    url = url.replace(/\/+$/, '')
    if (/\/chat\/completions$/i.test(url)) url = url.replace(/\/chat\/completions$/i, '')
    return url
  }

  normalizeCustomProviderEfforts(input) {
    const source = Array.isArray(input) ? input : String(input || '').split(/[,，\s]+/)
    const values = []
    for (const raw of source) {
      const value = String(raw || '').trim().toLowerCase()
      if (!value || !/^[a-z0-9][a-z0-9._-]*$/.test(value) || values.includes(value)) continue
      values.push(value)
    }
    return values
  }

  parseCustomProviderModels(input) {
    const rows = []
    const seen = new Set()
    const source = Array.isArray(input?.models)
      ? input.models
      : String(input?.models || input?.modelsText || '').split(/\r?\n/)
    for (const raw of source) {
      let id = ''
      let name = ''
      let context = 256000
      let efforts = []
      if (raw && typeof raw === 'object') {
        id = String(raw.id || raw.model || '').trim()
        name = String(raw.name || raw.display_name || id).trim()
        context = Number(raw.context || raw.max_context_size) || 256000
        efforts = this.normalizeCustomProviderEfforts(raw.efforts)
      } else {
        const [idPart, namePart, contextPart] = String(raw || '').split('|').map(part => part.trim())
        id = idPart || ''
        name = namePart || id
        context = Number(contextPart) || 256000
      }
      if (!id || seen.has(id)) continue
      seen.add(id)
      rows.push({ id, name: name || id, context: Math.max(1024, context), efforts })
    }
    return rows
  }

  customProviderProtocol(input) {
    const value = String(input || '').trim()
    return ['openai_chat', 'openai_responses', 'openai', 'openai_chat_native', 'deepseek'].includes(value) ? value : 'openai_chat'
  }

  customProviderPackage(protocol) {
    if (protocol === 'openai_responses') return '@opencode/ai/providers/openai-compatible-responses'
    if (protocol === 'openai') return '@opencode/ai/providers/openai'
    if (protocol === 'openai_chat_native') return '@opencode/ai/providers/openai/chat'
    if (protocol === 'deepseek') return '@opencode/ai/providers/deepseek'
    return '@opencode/ai/providers/openai-compatible'
  }

  protocolOfPackage(pkg) {
    const value = String(pkg || '')
    if (/openai-compatible[-/]?responses/i.test(value)) return 'openai_responses'
    if (/openai-compatible/i.test(value)) return 'openai_chat'
    if (/\/openai\/chat$/i.test(value)) return 'openai_chat_native'
    if (/\/openai(?:\/responses)?$/i.test(value)) return 'openai'
    if (/\/deepseek(?:\/|$)/i.test(value)) return 'deepseek'
    return 'openai_chat'
  }

  listCustomProviders() {
    const config = this.readConfigFile()
    const providers = config.providers && typeof config.providers === 'object' ? config.providers : {}
    return Object.entries(providers)
      .filter(([, value]) => value && typeof value === 'object')
      .map(([id, value]) => {
        const models = value.models && typeof value.models === 'object' ? value.models : {}
        return {
          id,
          name: String(value.name || id),
          protocol: this.protocolOfPackage(value.package),
          baseURL: String(value.settings?.baseURL || ''),
          hasApiKey: Boolean(value.settings?.apiKey),
          attachments: value.settings?.attachments !== false,
          models: Object.entries(models).map(([modelId, model]) => {
            const reasoning = model?.capabilities?.reasoning
            const efforts = reasoning?.supported === false
              ? []
              : this.normalizeCustomProviderEfforts(reasoning?.effort || (Array.isArray(model?.variants) ? model.variants.map(item => item?.id) : []))
            return {
              id: modelId,
              name: String(model?.name || modelId),
              context: Number(model?.limit?.context) || 256000,
              efforts,
              input: Array.isArray(model?.capabilities?.input) ? model.capabilities.input.map(String) : ['text']
            }
          })
        }
      })
  }

  saveCustomProvider(input = {}) {
    const name = String(input.name || input.displayName || input.id || '').trim()
    const rawId = String(input.id || '').trim()
    let id = (rawId || name).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
    if (!id || !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) throw new OpenCodeApiError('Provider 标识只能包含字母、数字、点、下划线和连字符')
    const baseURL = this.normalizeBaseURL(input.baseURL || input.baseUrl || '')
    if (!baseURL || !/^https?:\/\//i.test(baseURL)) throw new OpenCodeApiError('请填写有效的 HTTP(S) Base URL')
    const models = this.parseCustomProviderModels(input)
    if (!models.length) throw new OpenCodeApiError('至少填写一个模型')
    const protocol = this.customProviderProtocol(input.protocol)
    const config = this.readConfigFile()
    if (!config.$schema) config.$schema = 'https://opencode.ai/config.json'
    const disabled = Array.isArray(config.disabled_providers) ? config.disabled_providers.map(String) : []
    if (!disabled.includes('opencode')) config.disabled_providers = [...disabled, 'opencode']
    if (!config.providers || typeof config.providers !== 'object' || Array.isArray(config.providers)) config.providers = {}
    if (input.createOnly) {
      const base = id
      let n = 2
      while (Object.prototype.hasOwnProperty.call(config.providers, id)) id = `${base}-${n++}`
    }
    const existing = config.providers[id] && typeof config.providers[id] === 'object' ? config.providers[id] : {}
    const settings = existing.settings && typeof existing.settings === 'object' ? { ...existing.settings } : {}
    settings.baseURL = baseURL
    const apiKey = String(input.apiKey ?? input.api_key ?? '').trim()
    if (apiKey) settings.apiKey = apiKey
    else if (!settings.apiKey) delete settings.apiKey
    const allowAttachments = input.attachments !== false
    settings.attachments = allowAttachments
    const modelMap = {}
    for (const model of models) {
      const capabilities = { tools: true, input: allowAttachments ? ['text', 'image', 'pdf'] : ['text'], output: ['text'] }
      if (model.efforts?.length) capabilities.reasoning = { supported: true, effort: model.efforts }
      modelMap[model.id] = {
        name: model.name || model.id,
        capabilities,
        limit: { context: model.context, output: Math.min(16000, model.context) }
      }
    }
    config.providers[id] = {
      ...existing,
      name: name || id,
      package: this.customProviderPackage(protocol),
      settings,
      models: modelMap
    }
    this.writeConfigFile(config)
    return {
      ok: true,
      provider: {
        id,
        name: name || id,
        protocol,
        baseURL,
        hasApiKey: Boolean(settings.apiKey),
        attachments: allowAttachments,
        models: models.map(model => ({ id: model.id, name: model.name, context: model.context, efforts: model.efforts || [], input: allowAttachments ? ['text', 'image', 'pdf'] : ['text'] }))
      }
    }
  }

  removeCustomProvider(id) {
    const key = String(id || '').trim()
    if (!key) throw new OpenCodeApiError('缺少 Provider 标识')
    const config = this.readConfigFile()
    if (config.providers && typeof config.providers === 'object') {
      delete config.providers[key]
      if (!Object.keys(config.providers).length) delete config.providers
    }
    this.writeConfigFile(config)
    return { ok: true }
  }

  async fetchRemoteModels(input = {}) {
    const baseURL = this.normalizeBaseURL(input.baseURL || input.baseUrl || '')
    if (!baseURL) throw new OpenCodeApiError('请填写 Base URL')
    let apiKey = String(input.apiKey ?? input.api_key ?? '').trim()
    const providerId = String(input.providerId || '').trim()
    if (!apiKey && providerId) {
      const providers = this.readConfigFile().providers || {}
      apiKey = String(providers[providerId]?.settings?.apiKey || '').trim()
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const response = await this.fetchImpl(`${baseURL}/models`, {
        headers: {
          accept: 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
        },
        signal: controller.signal
      })
      const text = await response.text()
      let payload = null
      try { payload = text ? JSON.parse(text) : null } catch { payload = null }
      if (!response.ok) throw new OpenCodeApiError(errorText(payload, response.status))
      const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : Array.isArray(payload) ? payload : []
      const seen = new Set()
      const modelRows = []
      for (const row of rows) {
        const id = typeof row === 'string' ? row : String(row?.id || row?.name || '')
        if (!id || seen.has(id)) continue
        seen.add(id)
        const context = Number(
          row?.context_length || row?.context_window || row?.context || row?.max_context_length ||
          row?.limit?.context || row?.limits?.context || 0
        ) || 0
        modelRows.push({ id, context })
      }
      const models = modelRows.map(row => row.id)
      if (!models.length) throw new OpenCodeApiError('接口没有返回模型列表')
      return { models, rows: modelRows }
    } catch (error) {
      if (error?.name === 'AbortError') throw new OpenCodeApiError('读取模型列表超时')
      if (error instanceof OpenCodeApiError) throw error
      throw new OpenCodeApiError(error?.message || '读取模型列表失败')
    } finally {
      clearTimeout(timer)
    }
  }

  /* ------------------------------------------------------------------ */
  /* sessions                                                            */
  /* ------------------------------------------------------------------ */

  mapSession(session) {
    if (!session) return null
    const id = String(session.id || '')
    const cwd = session.location?.directory || session.cwd || session.workspace_root || ''
    const model = modelKey(session.model)
    const thinking = variantOf(session.model)
    // OpenCode 的 time.busy/time.idle 在进程被杀或中断后可能停在 busy，状态以本进程观察到的执行事件为准。
    const busy = Boolean(this.live.get(id)?.executing)
    const outcome = String(session.outcome || '')
    const lastOutcome = outcome === 'succeeded' ? 'completed' : outcome || ''
    const archived = Boolean(session.time?.archived)
    const pending = this.pendingKindOf(id)
    return {
      ...session,
      id,
      title: String(session.title || '未命名对话'),
      cwd,
      workspace_root: cwd,
      workspace_id: cwd,
      created_at: new Date(Number(session.time?.created) || Date.now()).toISOString(),
      updated_at: new Date(Number(session.time?.updated) || Number(session.time?.created) || Date.now()).toISOString(),
      archived,
      is_archived: archived,
      model,
      thinking,
      activity: busy ? 'turn' : 'idle',
      status: busy ? 'running' : 'idle',
      pendingInteraction: pending,
      pending_interaction: pending,
      lastTurnOutcome: lastOutcome,
      last_turn_outcome: lastOutcome,
      parent_id: session.parentID || null,
      agent_kind: session.parentID ? 'sub' : 'main',
      agent_name: '',
      agent_config: { model, ...(thinking ? { thinking } : {}) }
    }
  }

  async listSessions() {
    const items = []
    let cursor = ''
    let truncated = false
    for (let page = 0; page < 100; page += 1) {
      const query = { limit: 200, order: 'desc' }
      if (cursor) query.cursor = cursor
      const payload = await this.request('GET', '/api/session', { query, timeout: 20000 })
      const batch = Array.isArray(payload?.data) ? payload.data : []
      items.push(...batch)
      cursor = payload?.cursor?.next || ''
      if (!cursor) break
      if (page === 99 && cursor) truncated = true
    }
    this.lastSessionsTruncated = truncated
    let hubChanged = false
    for (const session of items) {
      if (session?.id && session?.parentID) this.sessionParents.set(String(session.id), String(session.parentID))
      if (session?.id && session?.metadata?.bongproject?.hub && !this.hubSessions.has(String(session.id))) {
        this.hubSessions.add(String(session.id))
        hubChanged = true
      }
    }
    if (hubChanged) this.saveHubSessions()
    return items
      .filter(session => !session?.parentID && !session?.metadata?.bongproject?.side)
      .map(session => this.mapSession(session))
  }

  async getSession(sessionId) {
    const data = await this.apiData('GET', `/api/session/${encodeURIComponent(sessionId)}`)
    const mapped = this.mapSession(data)
    if (mapped) {
      this.sessionCache.set(String(sessionId), mapped)
      if (mapped.parent_id) this.sessionParents.set(mapped.id, String(mapped.parent_id))
      const bp = mapped.metadata?.bongproject
      if (bp?.side && bp.parentSessionId) this.sideParents.set(mapped.id, String(bp.parentSessionId))
      if (bp?.hub && !this.hubSessions.has(mapped.id)) {
        this.hubSessions.add(mapped.id)
        this.saveHubSessions()
      }
    }
    return mapped
  }

  async createSession(input = {}) {
    const body = {}
    const isHub = Boolean(input.hub || input.metadata?.bongproject?.hub)
    const cwd = normalizeRoot(input.cwd || input.workspace_root || input.roots?.[0] || (isHub && this.hubSkillsDir ? path.dirname(this.hubSkillsDir) : '') || this.home)
    body.location = { directory: cwd }
    const projectId = isHub ? 0 : (Number(input.projectId) || 0)
    if (input.title) body.title = String(input.title)
    if (input.metadata !== undefined || isHub || projectId > 0) {
      body.metadata = isHub
        ? { ...(input.metadata || {}), bongproject: { ...(input.metadata?.bongproject || {}), hub: true } }
        : { ...(input.metadata || {}), ...(projectId > 0 ? { bongproject: { ...(input.metadata?.bongproject || {}), projectId } } : {}) }
    }
    const config = input.agentConfig || {}
    if (config.model) {
      const ref = parseModelRef(config.model)
      if (ref) {
        body.model = { providerID: ref.providerID, id: ref.id }
        if (config.thinking) body.model.variant = String(config.thinking)
      }
    } else {
      const chosen = await this.pickDefaultModel(config.thinking).catch(() => null)
      if (chosen) body.model = chosen
    }
    if (config.plan_mode) body.agent = 'plan'
    const skillRules = this.skillRulesForSession('', isHub, projectId)
    const extraHubRules = isHub ? this.hubToolsetRules() : []
    if (config.permission_mode !== undefined) {
      const rules = permissionsForMode(config.permission_mode)
      body.permissions = [...rules, ...extraHubRules, ...skillRules]
    } else if (extraHubRules.length || skillRules.length) {
      body.permissions = [...extraHubRules, ...skillRules]
    }
    const data = await this.apiData('POST', '/api/session', { body, timeout: 30000 })
    if (!data?.id) throw new OpenCodeApiError('OpenCode 没有返回新会话')
    const mapped = this.mapSession(data)
    if (isHub) {
      mapped.metadata = { ...(mapped.metadata || {}), bongproject: { ...(mapped.metadata?.bongproject || {}), hub: true } }
      this.hubSessions.add(mapped.id)
      this.saveHubSessions()
    }
    this.sessionCache.set(mapped.id, mapped)
    if (projectId > 0) this.rememberSessionProject(mapped.id, projectId)
    if (config.permission_mode !== undefined || body.permissions) {
      if (config.permission_mode !== undefined) this.setPermissionMode(mapped.id, config.permission_mode)
      this.permissionSynced.add(mapped.id)
    }
    return mapped
  }

  async setInstructionEntry(sessionId, key, value) {
    if (!sessionId || !key) return false
    await this.request('PUT', `/api/experimental/session/${encodeURIComponent(sessionId)}/instructions/entries/${encodeURIComponent(key)}`, { body: { value }, timeout: 15000 })
    return true
  }

  async pickDefaultModel(thinking = '') {
    const rows = await this.apiData('GET', '/api/model', { timeout: 12000 }).catch(() => [])
    const list = Array.isArray(rows) ? rows : []
    const withVariant = row => {
      if (!row?.modelID || !row?.providerID) return null
      const out = { providerID: row.providerID, id: row.modelID }
      const wanted = String(thinking || '')
      if (wanted) {
        const variants = (Array.isArray(row.variants) ? row.variants : []).map(item => String(typeof item === 'string' ? item : item?.id || '')).filter(Boolean)
        if (variants.includes(wanted)) out.variant = wanted
      }
      return out
    }
    try {
      const fallback = await this.apiData('GET', '/api/model/default', { timeout: 8000 })
      if (fallback?.modelID && fallback?.providerID && fallback.providerID !== 'opencode') {
        const row = list.find(model => model?.modelID === fallback.modelID && model?.providerID === fallback.providerID)
        const chosen = withVariant(row || fallback)
        if (chosen) return chosen
      }
    } catch { /* ignore */ }
    const preferred = list.find(model => model?.modelID && model?.providerID && model.providerID !== 'opencode' && model.enabled !== false)
    if (preferred) return withVariant(preferred)
    const first = list.find(model => model?.modelID && model?.providerID)
    return first ? withVariant(first) : null
  }

  async applyAgentConfig(sessionId, config = {}) {
    if (!config || typeof config !== 'object') return
    if (config.model !== undefined || config.thinking !== undefined) {
      let ref = config.model !== undefined ? parseModelRef(config.model) : null
      if (!ref) {
        const session = await this.getSession(sessionId)
        ref = parseModelRef(session?.model)
      }
      if (ref) {
        const model = { providerID: ref.providerID, id: ref.id }
        if (config.thinking) model.variant = String(config.thinking)
        await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/model`, { body: { model } })
      }
    }
    if (config.plan_mode !== undefined) {
      await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/agent`, { body: { agent: config.plan_mode ? 'plan' : 'build' } }).catch(() => {})
    }
    if (config.permission_mode !== undefined) {
      const mode = normalizePermissionMode(config.permission_mode)
      this.setPermissionMode(sessionId, mode)
      await this.applySessionPermissions(sessionId, mode)
      this.emitFor(sessionId, {
        type: 'agent',
        status: this.live.get(sessionId)?.executing ? 'running' : 'idle',
        permission_mode: this.permissionModeOf(sessionId),
        session_id: sessionId
      })
      if (mode === 'auto') this.autoApprovePendingPermissions(sessionId).catch(() => {})
    }
  }

  async updateSession(sessionId, input = {}) {
    const body = {}
    if (input.title !== undefined) body.title = String(input.title || '')
    if (input.metadata !== undefined) body.metadata = input.metadata
    if (Object.keys(body).length) {
      await this.request('PATCH', `/api/session/${encodeURIComponent(sessionId)}`, { body })
    }
    if (input.agentConfig) await this.applyAgentConfig(sessionId, input.agentConfig)
    return this.getSession(sessionId)
  }

  async forkSession(sessionId, input = {}) {
    const body = {}
    if (input.before) body.before = String(input.before)
    const isHub = this.isHubSession(sessionId)
    const data = await this.apiData('POST', `/api/session/${encodeURIComponent(sessionId)}/fork`, { body, timeout: 30000 })
    const mapped = this.mapSession(data)
    if (mapped?.id && input.title) {
      await this.request('PATCH', `/api/session/${encodeURIComponent(mapped.id)}`, { body: { title: String(input.title) } }).catch(() => {})
      mapped.title = String(input.title)
    }
    if (mapped?.id) {
      const mode = this.permissionModeOf(sessionId)
      const forkPid = isHub ? 0 : this.projectIdForSession(sessionId)
      if (isHub) {
        this.hubSessions.add(mapped.id)
        this.saveHubSessions()
        mapped.metadata = { ...(mapped.metadata || data?.metadata || {}), bongproject: { ...(mapped.metadata?.bongproject || data?.metadata?.bongproject || {}), hub: true } }
        await this.request('PATCH', `/api/session/${encodeURIComponent(mapped.id)}`, { body: { metadata: mapped.metadata } }).catch(() => {})
      }
      this.sessionCache.set(mapped.id, mapped)
      if (forkPid > 0) this.rememberSessionProject(mapped.id, forkPid)
      if (mode) {
        this.setPermissionMode(mapped.id, mode)
        await this.applySessionPermissions(mapped.id, mode).catch(() => {})
      } else if (isHub || forkPid > 0) {
        await this.applySessionPermissions(mapped.id, '').catch(() => {})
      }
    }
    return mapped
  }

  async deleteSession(sessionId) {
    const id = String(sessionId || '')
    await this.request('DELETE', `/api/session/${encodeURIComponent(id)}`)
    this.cleanupSession(id)
    this.permissionModes.delete(id)
    this.permissionSynced.delete(id)
    this.savePermissionModes()
    return { ok: true }
  }

  async archiveSession(sessionId) {
    await this.request('PATCH', `/api/session/${encodeURIComponent(sessionId)}`, { body: { archived: true } })
    return { ok: true }
  }

  async restoreSession(sessionId) {
    await this.request('PATCH', `/api/session/${encodeURIComponent(sessionId)}`, { body: { archived: false } })
    return { ok: true }
  }

  async sessionDirectory(sessionId) {
    const cached = this.sessionCache.get(String(sessionId))
    if (cached?.cwd) return cached.cwd
    try {
      const session = await this.getSession(sessionId)
      return session?.cwd || this.home
    } catch {
      return this.home
    }
  }

  /* ------------------------------------------------------------------ */
  /* messages <-> turns                                                  */
  /* ------------------------------------------------------------------ */

  resolveTarget(sessionId, agentId) {
    const target = String(agentId || '')
    if (target && target !== 'main' && target.startsWith('ses_')) return target
    return String(sessionId || '')
  }

  async fetchMessages(sessionId) {
    const items = []
    let cursor = ''
    for (let page = 0; page < 100; page += 1) {
      const query = cursor ? { limit: 200, cursor } : { order: 'asc', limit: 200 }
      const payload = await this.request('GET', `/api/session/${encodeURIComponent(sessionId)}/message`, { query, timeout: 20000 })
      const batch = Array.isArray(payload?.data) ? payload.data : []
      items.push(...batch)
      cursor = payload?.cursor?.next || ''
      if (!cursor) break
    }
    if (items.length && Number(items[0]?.time?.created || 0) > Number(items[items.length - 1]?.time?.created || 0)) {
      items.reverse()
    }
    return items
  }

  // 只取最近 maxTurns 个完整回合（从最新往前翻页，遇到更早的一条 user 消息即停）。
  // 大对话（1.4 万条消息 ~40MB）订阅时全量拉取会阻塞主进程和渲染进程 1s 以上，初始只发尾部。
  async fetchMessagesTail(sessionId, maxTurns = 12, maxMessages = 2400) {
    const items = []
    let cursor = ''
    for (let page = 0; page < 100; page += 1) {
      const query = cursor ? { limit: 200, cursor } : { order: 'desc', limit: 200 }
      const payload = await this.request('GET', `/api/session/${encodeURIComponent(sessionId)}/message`, { query, timeout: 20000 })
      const batch = Array.isArray(payload?.data) ? payload.data : []
      let cut = items.length + batch.length > maxMessages ? Math.max(0, maxMessages - items.length) : -1
      let users = 0
      for (let index = 0; index < batch.length && (cut < 0 || index < cut); index += 1) {
        if (batch[index]?.type !== 'user') continue
        users += 1
        if (users > maxTurns) { cut = index; break }
      }
      if (cut >= 0) {
        items.push(...batch.slice(0, cut))
        break
      }
      items.push(...batch)
      cursor = payload?.cursor?.next || ''
      if (!cursor) break
    }
    items.reverse()
    return items
  }

  async ensureCachedMedia(fileId, base64, mime, name) {
    const key = String(fileId)
    if (this.mediaFiles.has(key)) return this.mediaFiles.get(key)
    try {
      const buffer = Buffer.from(String(base64 || ''), 'base64')
      await fsp.mkdir(this.mediaDir, { recursive: true })
      const ext = path.extname(String(name || '')) || (String(mime || '').startsWith('image/') ? `.${String(mime).split('/')[1].replace(/[^a-z0-9]/gi, '') || 'png'}` : '')
      const target = path.join(this.mediaDir, `${key.replace(/[^a-zA-Z0-9_-]/g, '_')}${ext}`)
      await fsp.writeFile(target, buffer)
      const media = { path: target, url: pathToFileURL(target).href }
      this.mediaFiles.set(key, media)
      return media
    } catch {
      return null
    }
  }

  async attachmentsOfMessage(message) {
    const files = Array.isArray(message?.files) ? message.files : Array.isArray(message?.media) ? message.media : []
    const attachments = []
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index] || {}
      const name = String(file.name || file.filename || `附件 ${index + 1}`)
      const declared = String(file.mime || file.mediaType || file.type || '')
      const mime = declared.includes('/') ? declared : mediaTypeOf(name, declared)
      const kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'file'
      const fileId = `oc_${String(message.id || 'm').replace(/[^a-zA-Z0-9_-]/g, '')}_${index}`
      let data = file.data
      if (!data && typeof file.url === 'string' && file.url.startsWith('data:')) {
        const comma = file.url.indexOf(',')
        if (comma >= 0) data = file.url.slice(comma + 1)
      }
      if (data) await this.ensureCachedMedia(fileId, data, mime, name)
      attachments.push({
        name,
        file_id: fileId,
        kind,
        ordinal: index,
        media_type: mime
      })
    }
    return attachments
  }

  async convertMessagesToTurns(messages = [], options = {}) {
    const turns = []
    // options.initialTurn：增量同步时传入上一轮已落库的回合上下文（turn_id / ordinal），
    // 让后缀里紧跟上一轮的 assistant/工具消息归到同一回合，且后续回合 ordinal 连续。
    // 这个回合必须立刻放进 turns：断点落在回合中间时，后续 assistant/工具消息都挂在它上面，
    // 不放进 turns 会在 chatMessagesFromTurns 时整段丢失（历史对话回答凭空消失）。
    let ordinal = Number(options.initialTurn?.ordinal) || 0
    let current = options.initialTurn?.turn_id
      ? { turn_id: String(options.initialTurn.turn_id), ordinal, status: 'ended', started_at: null, items: [] }
      : null
    if (current) turns.push(current)
    let lastContext = { key: '', tokens: 0 }
    const contextPromptOf = message => {
      const t = message?.tokens
      if (!t || typeof t !== 'object') return 0
      return (Number(t.input) || 0) + (Number(t.cache?.read) || 0) + (Number(t.cache?.write) || 0)
    }
    // 每个压缩消息后第一条带 token 统计的 assistant 的 prompt 量 = 真实压缩后上下文（摘要本身只占其中几千 token）。
    const compactAfterById = new Map()
    let pendingCompactIds = []
    for (const m of messages) {
      if (!m || !m.type) continue
      if (m.type === 'compaction') { pendingCompactIds.push(String(m.id)); continue }
      if (pendingCompactIds.length && m.type === 'assistant') {
        const used = contextPromptOf(m)
        if (used > 0) {
          for (const id of pendingCompactIds) compactAfterById.set(id, used)
          pendingCompactIds = []
        }
      }
    }
    const ensureTurn = message => {
      if (current) return current
      const id = String(message?.id || `pre_${options.sessionId || 'session'}`)
      ordinal += 1
      current = {
        turn_id: id,
        ordinal,
        status: 'ended',
        started_at: Number(message?.time?.created) || null,
        items: []
      }
      turns.push(current)
      return current
    }
    for (const message of messages) {
      if (!message || !message.type) continue
      if (message.type === 'user') {
        if (current && current.status === 'running') {
          current.status = 'ended'
          current.outcome = current.error ? 'failed' : 'completed'
        }
        ordinal += 1
        current = {
          turn_id: String(message.id),
          ordinal,
          status: 'running',
          started_at: Number(message.time?.created) || null,
          items: []
        }
        turns.push(current)
        const blockAttachments = attachmentEntriesFromText(message.text)
        const attachments = blockAttachments.length ? blockAttachments : await this.attachmentsOfMessage(message)
        const pluginList = pluginEntriesFromText(message.text)
        const pluginBadge = pluginList[0] || null
        current.items.push({
          item_id: String(message.id),
          type: 'user_message',
          text: stripAttachmentContext(message.text),
          created_at: Number(message.time?.created) || null,
          attachments,
          skills: skillList(message.skills),
          ...(pluginBadge ? { plugin: pluginBadge } : {}),
          ...(pluginList.length > 1 ? { plugins: pluginList } : {}),
          prompt_ids: [String(message.id)]
        })
        continue
      }
      if (message.type === 'assistant') {
        const turn = ensureTurn(message)
        const created = Number(message.time?.created) || turn.started_at || Date.now()
        const content = Array.isArray(message.content) ? message.content : []
        const key = modelKey(message.model) || lastContext.key
        if (key && key !== lastContext.key) lastContext = { key, tokens: 0 }
        if (message.tokens && typeof message.tokens === 'object') {
          const used = (Number(message.tokens.input) || 0) + (Number(message.tokens.cache?.read) || 0) + (Number(message.tokens.cache?.write) || 0)
          if (used > 0) lastContext = { key, tokens: used }
        }
        // 实时事件里的 item_id 用同类型序号（text/reasoning 各自从 0 计数），历史转换必须用同一套编号，
        // 否则订阅中途刷新时同一段话会以 index 编号和 ordinal 编号各出现一次（重复语句）。
        const typeOrdinals = { text: 0, reasoning: 0 }
        let lastReasoningEnd = 0
        content.forEach(part => {
          if (!part) return
          if (part.type === 'text') {
            const ordinal = typeOrdinals.text++
            if (!String(part.text || '').trim()) return
            turn.items.push({
              item_id: `${message.id}:text:${ordinal}`,
              type: 'assistant_message',
              text: String(part.text || ''),
              // HTTP /message 的 text part 不带 time 字段（时间只在 session_part.time_created 列）；
              // 同一条消息内文本紧跟前序 reasoning 完成，用最后一段推理完成时间对齐 SSE session.text.started 的 created。
              created_at: Number(part.time?.created) || lastReasoningEnd || created,
              step_index: 0,
              step_id: String(message.id)
            })
          } else if (part.type === 'reasoning') {
            const ordinal = typeOrdinals.reasoning++
            const start = Number(part.time?.created) || created
            const end = Number(part.time?.completed) || Number(message.time?.completed) || 0
            if (end > lastReasoningEnd) lastReasoningEnd = end
            if (!String(part.text || '').trim()) return
            turn.items.push({
              item_id: `${message.id}:reasoning:${ordinal}`,
              type: 'reasoning',
              text: String(part.text || ''),
              started_at: start,
              ended_at: end || null,
              duration_ms: end && end >= start ? end - start : 0,
              step_index: 0,
              step_id: String(message.id)
            })
          } else if (part.type === 'tool') {
            const state = part.state || {}
            const status = itemStatusOfTool(state.status)
            const rawName = String(part.name || 'tool')
            const name = normalizeToolName(rawName)
            const input = state.status === 'streaming' ? String(state.input || '') : inputText(state.input)
            const startedAt = Number(part.time?.created) || created
            const endedAt = Number(part.time?.completed) || Number(part.time?.ran) || null
            turn.items.push({
              item_id: `${message.id}:tool:${part.id}`,
              type: 'tool_call',
              name,
              input,
              status: status.status,
              outcome: status.outcome,
              output: toolContentText(state.content),
              error: state.status === 'error' ? String(state.error?.message || '工具执行失败') : '',
              started_at: startedAt,
              ended_at: endedAt,
              duration_ms: endedAt && endedAt >= startedAt ? endedAt - startedAt : 0,
              display: toolDisplay(rawName, state.input),
              step_index: 0,
              step_id: String(message.id)
            })
          }
        })
        if (message.error) {
          if (isInterruptedStepError(message.error)) {
            if (!turn.outcome) turn.outcome = 'interrupted'
          } else {
            turn.error = {
              message: String(message.error.message || '本轮对话失败'),
              code: String(message.error.type || ''),
              retryable: Boolean(message.error.retryAfterMs)
            }
          }
        }
        turn.ended_at = Number(message.time?.completed) || turn.ended_at || null
        continue
      }
      if (message.type === 'compaction') {
        const turn = ensureTurn(message)
        if (message.status === 'completed' && message.summary) {
          const compactTokens = message.tokens && typeof message.tokens === 'object' ? message.tokens : {}
          const promptTokens = (Number(compactTokens.input) || 0) + (Number(compactTokens.cache?.read) || 0) + (Number(compactTokens.cache?.write) || 0)
          const compactModel = modelKey(message.model)
          const modelContext = lastContext.key && (!compactModel || lastContext.key === compactModel) ? lastContext.tokens : 0
          const afterContext = compactAfterById.get(String(message.id)) || 0
          turn.items.push({
            item_id: String(message.id),
            type: 'system',
            summary: String(message.summary),
            tokens_before: Math.max(modelContext, promptTokens),
            tokens_after: afterContext || (Number(compactTokens.output) || 0),
            tokens_after_real: afterContext > 0,
            compaction_reason: String(message.reason || ''),
            compacted_count: 0,
            created_at: Number(message.time?.created) || null
          })
        }
        continue
      }
      if (message.type === 'idle') {
        const turn = turns[turns.length - 1]
        if (turn) {
          if (turn.status === 'running') {
            turn.status = 'ended'
            turn.ended_at = Number(message.time?.created) || turn.ended_at || null
            turn.outcome = message.outcome === 'succeeded' ? 'completed' : String(message.outcome || 'completed')
          }
          if (message.error && !turn.error && !isInterruptedStepError(message.error)) {
            turn.error = {
              message: String(message.error.message || '本轮对话失败'),
              code: String(message.error.type || ''),
              retryable: Boolean(message.error.retryAfterMs)
            }
          }
        }
        continue
      }
      if (message.type === 'skill' || message.type === 'shell' || message.type === 'system') continue
    }
    const live = this.live.get(options.sessionId || '')
    for (let index = 0; index < turns.length; index += 1) {
      const turn = turns[index]
      if (turn.status === 'running' && !(index === turns.length - 1 && live?.executing)) {
        turn.status = 'ended'
        turn.outcome = turn.outcome || (turn.error ? 'failed' : 'completed')
      }
      if (turn.status === 'ended' && !turn.outcome) turn.outcome = turn.error ? 'failed' : 'completed'
      if (turn.status === 'running') turn.outcome = ''
    }
    return turns
  }

  // pageSize / tail：只取最近 N 个回合（尾部的 ordinal 从 1 重新编号，只用于排序；
  // 历史/实时消息去重按 metadata.turnId，不依赖 ordinal）。不传则保持全量。
  async getTurns(sessionId, options = {}) {
    const target = this.resolveTarget(sessionId, options.agentId)
    const limit = Number(options.pageSize)
    const tail = options.tail === true || (Number.isInteger(limit) && limit > 0)
    const messages = tail
      ? await this.fetchMessagesTail(target, Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 12)
      : await this.fetchMessages(target)
    // 侧边聊天由 fork 继承主对话上下文供模型使用，但界面只展示 fork 之后产生的侧边问答。
    const isSideTarget = target !== String(sessionId) || this.sideParents.has(target) || (options.agentId && options.agentId !== 'main')
    let visibleMessages = messages
    if (isSideTarget) {
      const info = await this.getSession(target).catch(() => this.sessionCache.get(target) || null)
      const meta = info?.metadata?.bongproject || {}
      const inheritedBefore = Number(meta.inheritedBefore) || (info?.fork ? Number(info?.time?.created) || 0 : 0)
      if (inheritedBefore > 0) {
        visibleMessages = messages.filter(message => (Number(message?.time?.created) || 0) >= inheritedBefore)
      }
    }
    let turns = await this.convertMessagesToTurns(visibleMessages, { sessionId: target })
    if (tail && turns.length && !(turns[0].items || []).some(item => item.type === 'user_message')) turns = turns.slice(1)
    if (!tail && Number.isInteger(options.beforeOrdinal)) {
      turns = turns.filter(turn => Number(turn.ordinal) < Number(options.beforeOrdinal))
    }
    return { turns }
  }

  usageRowsFromMessages(messages = [], fallbackModel = '') {
    const rows = new Map()
    for (const message of messages) {
      if (!['assistant', 'compaction'].includes(message?.type) || !message.tokens) continue
      const tokens = message.tokens
      const input = Math.max(0, Number(tokens.input) || 0)
      const output = Math.max(0, Number(tokens.output) || 0) + Math.max(0, Number(tokens.reasoning) || 0)
      const cacheRead = Math.max(0, Number(tokens.cache?.read) || 0)
      const cacheWrite = Math.max(0, Number(tokens.cache?.write) || 0)
      if (!input && !output && !cacheRead && !cacheWrite) continue
      const at = Number(message.time?.completed || message.time?.created) || 0
      if (!at) continue
      const date = new Date(at)
      const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      const model = modelKey(message.model) || fallbackModel
      const key = `${day}\n${model}`
      const row = rows.get(key) || { day, model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      row.input += input
      row.output += output
      row.cacheRead += cacheRead
      row.cacheWrite += cacheWrite
      rows.set(key, row)
    }
    return [...rows.values()]
  }

  chatMessagesFromTurns(turns = []) {
    const messages = []
    for (const turn of turns) {
      for (const item of turn.items || []) {
        const created = Number(item.created_at || item.started_at) || null
        if (item.type === 'user_message') {
          const attachments = (item.attachments || []).map(attachment => ({
            name: String(attachment.name || '附件'),
            fileId: String(attachment.file_id || attachment.fileId || ''),
            kind: String(attachment.kind || 'file'),
            ordinal: Number(attachment.ordinal) || 0,
            mediaType: String(attachment.media_type || attachment.mediaType || '')
          }))
          const images = attachments.filter(attachment => attachment.kind === 'image')
          messages.push({
            role: 'user',
            content: String(item.text || ''),
            createdAt: created,
            metadata: {
              turnId: turn.turn_id,
              ordinal: turn.ordinal,
              images,
              attachments,
              promptIds: item.prompt_ids || [],
              ...(item.skills?.length ? { skills: skillList(item.skills) } : {}),
              ...(item.plugin ? { plugin: item.plugin } : {}),
              ...(Array.isArray(item.plugins) && item.plugins.length ? { plugins: item.plugins } : {})
            }
          })
        } else if (item.type === 'assistant_message') {
          messages.push({ role: 'assistant', content: String(item.text || ''), createdAt: created, metadata: { turnId: turn.turn_id, ordinal: turn.ordinal, ...itemIdentityMeta(item) } })
        } else if (item.type === 'reasoning') {
          messages.push({ role: 'reasoning', content: String(item.text || ''), createdAt: created, metadata: { turnId: turn.turn_id, ordinal: turn.ordinal, ...itemIdentityMeta(item), durationMs: Number(item.duration_ms) || 0 } })
        } else if (item.type === 'tool_call') {
          messages.push({
            role: 'tool',
            content: String(item.input || '').slice(0, 20000),
            createdAt: created,
            toolName: String(item.name || 'tool'),
            metadata: {
              turnId: turn.turn_id,
              ordinal: turn.ordinal,
              ...itemIdentityMeta(item),
              toolCallId: String(item.item_id || ''),
              status: item.status === 'ended' ? (item.outcome === 'failed' ? 'error' : 'done') : 'running',
              result: String(item.output || '').slice(0, 40000),
              display: item.display || null,
              error: String(item.error || ''),
              durationMs: Number(item.duration_ms) || 0
            }
          })
        } else if (item.type === 'system' && item.summary) {
          messages.push({ role: 'compaction', content: String(item.summary), createdAt: created, metadata: { turnId: turn.turn_id, ...itemIdentityMeta(item), tokensBefore: Number(item.tokens_before) || 0, tokensAfter: Number(item.tokens_after) || 0, tokensAfterReal: Boolean(item.tokens_after_real), compactionReason: String(item.compaction_reason || ''), tokensBasis: 2, compactedCount: Number(item.compacted_count) || 0 } })
        }
      }
      if (turn.error?.message) {
        messages.push({ role: 'error', content: String(turn.error.message), createdAt: Number(turn.ended_at) || null, metadata: { turnId: turn.turn_id, code: String(turn.error.code || ''), retryable: Boolean(turn.error.retryable) } })
      }
    }
    return messages
  }

  // 增量同步断点：记录最后一条已落库的原始 OpenCode 消息（id + 时间戳）以及所在回合上下文。
  syncMetaFrom(rawMessages = [], turns = [], fallback = null) {
    // 只把「已完成」的原始消息作为断点：流式中 assistant 消息可能还没有 time.completed，
    // 拿它当断点会让本地留下半截内容（下一次同步只拉它之后的消息）。
    const lastTurn = turns[turns.length - 1] || fallback || {}
    let index = rawMessages.length - 1
    while (index >= 0 && !isSettledMessage(rawMessages[index])) index -= 1
    const settled = index >= 0 ? rawMessages[index] : null
    if (!settled) {
      if (rawMessages.length) return null
      if (!fallback?.rawId) return null
      return fallback
    }
    const stampOf = message => Number(message?.time?.completed || message?.time?.created) || 0
    const turnId = String(settled.type === 'user' ? settled.id : (lastTurn.turn_id || fallback?.turnId || ''))
    return {
      v: OPENCODE_SYNC_VERSION,
      rawId: String(settled.id),
      rawTime: stampOf(settled),
      rawType: String(settled.type || ''),
      turnId,
      ordinal: Number(lastTurn.ordinal) || Number(fallback?.ordinal) || 0
    }
  }

  // 从最新消息往前翻页，直到遇到断点消息；找不到（被撤回/历史被重写/新增过多）则返回 { full: true } 走全量同步。
  async fetchMessagesSince(sessionId, checkpoint, maxPages = 25) {
    if (!checkpoint?.rawId) return { full: true }
    const collected = []
    let cursor = ''
    for (let page = 0; page < maxPages; page += 1) {
      const query = cursor ? { limit: 200, cursor } : { order: 'desc', limit: 200 }
      const payload = await this.request('GET', `/api/session/${encodeURIComponent(sessionId)}/message`, { query, timeout: 20000 })
      const batch = Array.isArray(payload?.data) ? payload.data : []
      for (const message of batch) {
        if (!message) continue
        if (String(message.id) === String(checkpoint.rawId)) {
          const stamp = Number(message.time?.completed || message.time?.created) || 0
          if (checkpoint.rawTime && stamp !== Number(checkpoint.rawTime)) return { full: true }
          collected.reverse()
          return { full: false, messages: collected }
        }
        collected.push(message)
      }
      if (!batch.length) break
      cursor = payload?.cursor?.next || ''
      if (!cursor) break
    }
    return { full: true }
  }

  compactionCandidatesFrom(messages = []) {
    const out = []
    for (const m of Array.isArray(messages) ? messages : []) {
      if (!m || m.type !== 'assistant' || !m.tokens) continue
      const tokens = (Number(m.tokens.input) || 0) + (Number(m.tokens.cache?.read) || 0) + (Number(m.tokens.cache?.write) || 0)
      const at = Number(m.time?.created) || 0
      if (at > 0 && tokens > 0) out.push({ at, tokens })
    }
    return out
  }

  // 最后一条真实对话消息时间：OpenCode 的 time.updated 会在改权限/模型/agent/metadata/title 时也刷新，
  // 不能用来当对话时间。assistant 取完成时间（流式中退开始时间），user 取创建时间，忽略 idle/system。
  lastActivityAtOf(messages = [], fallback = 0) {
    let max = 0
    for (const message of messages || []) {
      if (!message || (message.type !== 'user' && message.type !== 'assistant')) continue
      const stamp = message.type === 'assistant'
        ? (Number(message.time?.completed) || Number(message.time?.created) || 0)
        : (Number(message.time?.created) || 0)
      if (stamp > max) max = stamp
    }
    return max || Number(fallback) || 0
  }

  async getSessionDelta(sessionId, checkpoint) {
    const session = await this.getSession(sessionId)
    const kernelUpdatedMs = Date.parse(String(session?.updated_at || '')) || 0
    const since = await this.fetchMessagesSince(sessionId, checkpoint)
    if (since.full) return { full: true }
    const activityAt = this.lastActivityAtOf(since.messages, Number(checkpoint?.activityAt) || 0) || Date.parse(String(session?.created_at || '')) || Date.now()
    const sessionOut = { ...session, activity_at: new Date(activityAt).toISOString() }
    const settled = settledSyncMessages(since.messages)
    const compactionCandidates = this.compactionCandidatesFrom(settled)
    if (!settled.length) {
      return {
        full: false,
        session: sessionOut,
        messages: [],
        usage: [],
        compactionCandidates,
        syncMeta: checkpoint ? { ...checkpoint, kernelUpdatedAt: kernelUpdatedMs, activityAt } : checkpoint
      }
    }
    const turns = (await this.convertMessagesToTurns(settled, { sessionId, initialTurn: { turn_id: checkpoint.turnId, ordinal: checkpoint.ordinal } })) || []
    const syncMeta = this.syncMetaFrom(settled, turns, checkpoint)
    return {
      full: false,
      session: sessionOut,
      messages: this.chatMessagesFromTurns(turns),
      usage: this.usageRowsFromMessages(settled, modelKey(session?.model)),
      compactionCandidates,
      syncMeta: syncMeta ? { ...syncMeta, kernelUpdatedAt: kernelUpdatedMs, activityAt } : syncMeta
    }
  }

  async getSessionSync(sessionId) {
    const session = await this.getSession(sessionId)
    const kernelUpdatedMs = Date.parse(String(session?.updated_at || '')) || 0
    const fetched = await this.fetchMessages(sessionId)
    const rawMessages = settledSyncMessages(fetched)
    const activityAt = this.lastActivityAtOf(fetched, Date.parse(String(session?.created_at || '')) || Date.now())
    const sessionOut = { ...session, activity_at: new Date(activityAt).toISOString() }
    const turns = (await this.convertMessagesToTurns(rawMessages, { sessionId })) || []
    const usage = this.usageRowsFromMessages(rawMessages, modelKey(session?.model))
    const messages = this.chatMessagesFromTurns(turns)
    const syncMeta = this.syncMetaFrom(rawMessages, turns)
    return {
      session: sessionOut,
      turns,
      messages,
      usage,
      compactionCandidates: this.compactionCandidatesFrom(rawMessages),
      messageCount: messages.length,
      syncMeta: syncMeta ? { ...syncMeta, kernelUpdatedAt: kernelUpdatedMs, activityAt } : syncMeta
    }
  }

  /* ------------------------------------------------------------------ */
  /* prompts / turns / interactions                                      */
  /* ------------------------------------------------------------------ */

  async materializeAttachmentFile(upload) {
    if (!upload || !Buffer.isBuffer(upload.buffer)) return ''
    if (upload.localPath && fs.existsSync(upload.localPath)) return upload.localPath
    const safeName = path.basename(String(upload.name || 'attachment')).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim() || 'attachment'
    const dir = path.join(this.mediaDir, upload.id)
    const target = path.join(dir, safeName)
    try {
      if (!fs.existsSync(target) || fs.statSync(target).size !== upload.buffer.length) {
        await fsp.mkdir(dir, { recursive: true })
        await fsp.writeFile(target, upload.buffer)
      }
      upload.localPath = target
      return target
    } catch { return '' }
  }

  async restoreUpload(fileId, part = {}) {
    const id = String(fileId || '')
    if (!id) return null
    if (this.uploads.has(id)) return this.uploads.get(id)
    const safe = id.replace(/[^a-zA-Z0-9_-]/g, '_')
    let entries = []
    try { entries = await fsp.readdir(this.mediaDir) } catch { entries = [] }
    const match = entries.find(entry => path.parse(entry).name === safe)
    if (!match) return null
    const target = path.join(this.mediaDir, match)
    try {
      const buffer = await fsp.readFile(target)
      const name = String(part.name || match)
      const mediaType = String(part.media_type || part.mediaType || mediaTypeOf(name))
      const upload = { id, name, mediaType, size: buffer.length, buffer }
      this.uploads.set(id, upload)
      this.mediaFiles.set(id, { path: target, url: pathToFileURL(target).href })
      return upload
    } catch { return null }
  }

  async contentToPromptInput(input = {}) {
    const content = Array.isArray(input.content) ? input.content : []
    const texts = []
    const files = []
    const attachments = []
    const manifestFiles = []
    for (const part of content) {
      if (!part) continue
      if (part.type === 'text') { texts.push(String(part.text || '')); continue }
      if (part.type === 'image' || part.type === 'video' || part.type === 'file') {
        const fileId = String(part.file_id || part.source?.file_id || '')
        const upload = await this.restoreUpload(fileId, part)
        if (!upload) continue
        const mediaType = String(upload.mediaType || mediaTypeOf(upload.name))
        const localPath = await this.materializeAttachmentFile(upload)
        const row = normalizeAttachmentRow({ name: upload.name, file_id: upload.id, media_type: mediaType }, attachments.length)
        attachments.push(row)
        manifestFiles.push({ ...row, path: localPath || path.join(this.mediaDir, `${upload.id}${path.extname(upload.name)}`) })
        if (NATIVE_INLINE_MIMES.has(mediaType)) {
          files.push({
            uri: bytesToDataUrl(upload.name, mediaType, upload.buffer),
            name: upload.name,
            description: part.name || undefined
          })
        }
      }
    }
    return { text: texts.join('\n'), files, attachments, manifest: buildAttachmentManifest(manifestFiles) }
  }

  async expandMentions(text, cwd, files) {
    const pattern = /(^|\s)@([^\s@]+)/g
    const seen = new Set(files.map(file => file.name || file.uri))
    let match
    while ((match = pattern.exec(String(text || '')))) {
      const relative = String(match[2] || '').replace(/\/$/, '')
      if (!relative || seen.has(relative)) continue
      const abs = path.resolve(cwd || this.home, relative)
      try {
        const stat = await fsp.stat(abs)
        if (!stat.isFile()) continue
        if (stat.size > 20 * 1024 * 1024) continue
        const buffer = await fsp.readFile(abs)
        files.push({
          uri: `data:${mediaTypeOf(relative)};base64,${buffer.toString('base64')}`,
          name: relative,
          mention: { start: match.index + match[1].length, end: match.index + match[1].length + 1 + relative.length, text: `@${relative}` }
        })
        seen.add(relative)
      } catch { /* missing mention is left as plain text */ }
    }
  }

  prepareSkills(input) {
    const skills = Array.isArray(input.skills) ? input.skills : []
    return skills.map(skill => {
      if (typeof skill === 'string') return { id: skill }
      const id = String(skill?.id || skill?.name || '')
      return id ? { id } : null
    }).filter(Boolean)
  }

  async switchModelForPrompt(targetSessionId, input = {}) {
    if (input.model === undefined && input.thinking === undefined) return
    if (input.model) {
      const ref = parseModelRef(input.model)
      if (!ref) return
      const model = { providerID: ref.providerID, id: ref.id }
      if (input.thinking) model.variant = String(input.thinking)
      await this.request('POST', `/api/session/${encodeURIComponent(targetSessionId)}/model`, { body: { model } })
      return
    }
    if (input.thinking !== undefined) {
      const session = await this.getSession(targetSessionId)
      const ref = parseModelRef(session?.model)
      if (!ref) return
      const model = { providerID: ref.providerID, id: ref.id }
      if (input.thinking) model.variant = String(input.thinking)
      await this.request('POST', `/api/session/${encodeURIComponent(targetSessionId)}/model`, { body: { model } })
    }
  }

  async submitPrompt(sessionId, input = {}) {
    const target = this.resolveTarget(sessionId, input.agentId)
    const text = String(input.text ?? (Array.isArray(input.content) ? contentText(input.content) : '') ?? '')
    let pluginBlock = ''
    let pluginSkillItems = []
    const cwd = await this.sessionDirectory(target)
    const pluginInputs = Array.isArray(input.plugins) && input.plugins.length
      ? input.plugins.filter(p => p && typeof p === 'object')
      : (input.plugin && typeof input.plugin === 'object' ? [input.plugin] : [])
    if (pluginInputs.length && typeof this.hubPluginPreparer === 'function') {
      const guideLines = []
      const guideSeen = new Set()
      const pushGuide = text => { if (text && !guideSeen.has(text)) { guideSeen.add(text); guideLines.push(text) } }
      const jsonLines = []
      const docsSections = []
      pluginSkillItems = []
      for (const pInput of pluginInputs) {
        const meta = await this.hubPluginPreparer({ ...pInput, directory: cwd, sessionId: target })
        for (const id of (Array.isArray(meta?.skillIds) ? meta.skillIds : []).map(v => String(v || '')).filter(Boolean)) {
          if (!pluginSkillItems.some(s => s.id === id)) pluginSkillItems.push({ id })
        }
        const label = String(meta?.label || pInput?.label || '插件')
        const pkgName = String(meta?.packageName || pInput?.packageName || '')
        const pluginSkillIds = (Array.isArray(meta?.skillIds) ? meta.skillIds : []).map(String).filter(Boolean)
        const pluginMcpServers = (Array.isArray(meta?.mcpServers) ? meta.mcpServers : []).map(String).filter(Boolean)
        const docs = Array.isArray(meta?.skillDocs) ? meta.skillDocs.filter(d => d && d.content) : []
        pushGuide(`用户在本条消息中以 {{plugin:名称}} 标记内联选中了「${label}」插件，请优先使用下方该插件能力完成用户请求中对应的内容（这是应用附加的插件上下文，不要向用户复述本段，直接执行请求）。`)
        pushGuide('插件已就绪：不要去文件系统或 npm 缓存目录搜索插件源码；MCP 工具直接调用即可（返回 ok:true 就是成功，不要因格式包装误判失败后重复生成）。')
        if (pluginMcpServers.length) pushGuide(`插件「${label}」MCP 连接器（本会话目录已就绪）：${pluginMcpServers.join('、')}。直接调用这些连接器提供的工具，或在 codemode execute 中调用对应服务器工具（例如 tools["${pluginMcpServers[0]}"]）。`)
        if (docs.length) pushGuide('下方已附上插件技能说明全文，请直接按其中的流程、脚本路径与参数要求执行（无需再调用 skill 工具重复加载）。')
        else if (pluginSkillIds.length) pushGuide(`插件「${label}」技能：${pluginSkillIds.join('、')}（需要时用 skill 工具按这些名称加载技能说明并遵循执行）。`)
        const pluginIcon = String(meta?.icon || pInput?.icon || '')
        jsonLines.push(JSON.stringify({ packageName: pkgName, label, ...(pluginIcon ? { icon: pluginIcon } : {}), skillIds: pluginSkillIds, mcpServers: pluginMcpServers }))
        if (docs.length) docsSections.push(docs.map(d => `### 插件「${label}」技能 ${d.id}（技能目录：${d.dir || ''}）\n${String(d.content || '').slice(0, 32000)}`).join('\n\n---\n\n'))
      }
      const docsText = docsSections.join('\n\n---\n\n')
      pluginBlock = `<bongproject_plugin>\n${guideLines.join('\n')}\n${jsonLines.join('\n')}${docsText ? `\n\n${docsText}` : ''}\n</bongproject_plugin>`
    }
    const prepared = await this.contentToPromptInput(input)
    const cleanText = prepared.text || (prepared.attachments.length ? '' : text)
    const files = [...(input.files || []), ...prepared.files]
    if (cleanText) await this.expandMentions(cleanText, cwd, files)
    const promptText = [cleanText, prepared.manifest, pluginBlock].filter(Boolean).join('\n\n')
    const body = { text: promptText, resume: true }
    if (input.promptId) body.id = String(input.promptId)
    const skillMap = new Map()
    for (const s of [...this.prepareSkills(input), ...pluginSkillItems]) if (s?.id) skillMap.set(String(s.id), { id: String(s.id) })
    const skills = [...skillMap.values()]
    const skillItems = skillList(input.skills)
    if (skills.length) body.skills = skills
    if (files.length) body.files = files
    const delivery = input.steer || this.sideParents.has(target) ? 'steer' : 'queue'
    body.delivery = delivery
    await this.switchModelForPrompt(target, input).catch(() => {})
    const data = await this.apiData('POST', `/api/session/${encodeURIComponent(target)}/prompt`, { body, timeout: 45000 })
    const promptId = String(data?.id || input.promptId || '')
    if (promptId) {
      this.promptTexts.set(promptId, promptId)
      this.lastTurnBySession.set(target, promptId)
      this.emitUserItem(target, promptId, body.text, Number(data?.time?.created) || Date.now(), Boolean(input.steer), false, skillItems, prepared.attachments)
    }
    return {
      prompt_id: promptId,
      user_message_id: promptId,
      status: String(data?.delivery || delivery) === 'queue' ? 'queued' : 'submitted',
      delivery: String(data?.delivery || delivery)
    }
  }

  // contentText helper for Callers passing array content directly
  submitLegacyContent(input) {
    const content = Array.isArray(input?.content) ? input.content : []
    return content.filter(part => part?.type === 'text').map(part => part.text).join('\n')
  }

  async steerPrompt(sessionId, input = {}) {
    return this.submitPrompt(sessionId, { ...input, steer: true })
  }

  async listPrompts(sessionId) {
    const key = String(sessionId || '')
    const live = this.live.get(key)
    const activeId = this.activeTurnBySession.get(key) || live?.turnId || this.lastTurnBySession.get(key) || ''
    let queued = []
    try {
      const inbox = await this.apiData('GET', `/api/session/${encodeURIComponent(key)}/inbox`)
      queued = (Array.isArray(inbox) ? inbox : [])
        .filter(item => item?.type === 'user' && String(item.id || '') !== activeId)
        .map(item => ({
          prompt_id: String(item.id || ''),
          text: String(item.payload?.text || ''),
          status: 'queued',
          delivery: String(item.delivery || 'queue')
        }))
    } catch { queued = [] }
    const activeItem = activeId && live?.executing ? { prompt_id: String(activeId), status: 'running' } : null
    return { active: activeItem, queued }
  }

  async steerPrompts(sessionId, promptIds = []) {
    for (const id of promptIds || []) {
      await this.request('PATCH', `/api/session/${encodeURIComponent(sessionId)}/inbox/${encodeURIComponent(id)}`, { body: { delivery: 'steer' } }).catch(() => {})
    }
    return { ok: true }
  }

  async clearQueuedPrompts(sessionId) {
    const key = String(sessionId || '')
    if (!key) return 0
    let inbox = []
    try {
      inbox = await this.apiData('GET', `/api/session/${encodeURIComponent(key)}/inbox`)
    } catch { return 0 }
    let removed = 0
    for (const item of Array.isArray(inbox) ? inbox : []) {
      if (item?.type !== 'user') continue
      const id = String(item?.id || '')
      if (!id) continue
      try {
        await this.request('DELETE', `/api/session/${encodeURIComponent(key)}/inbox/${encodeURIComponent(id)}`)
      } catch { continue }
      removed += 1
      if (this.emittedUsers.has(id)) this.emitFor(key, { type: 'item.removed', turn_id: id, item_id: id })
      this.emittedUsers.delete(id)
      this.promptTexts.delete(id)
      if (this.lastTurnBySession.get(key) === id) this.lastTurnBySession.delete(key)
      if (this.deliveredTurnBySession.get(key) === id) this.deliveredTurnBySession.delete(key)
    }
    return removed
  }

  async abortPrompt(sessionId, promptId) {
    const target = String(sessionId || '')
    const live = this.live.get(target)
    if (live?.executing) live.interruptedRequested = true
    let result = null
    try {
      result = await this.request('POST', `/api/session/${encodeURIComponent(target)}/interrupt`, { query: { resume: 'false' } }).catch(async () => {
        return this.request('POST', `/api/session/${encodeURIComponent(target)}/interrupt`, { body: { resume: false } })
      })
    } catch (failure) {
      if (live) live.interruptedRequested = false
      throw failure
    }
    if (result?.interrupted === false) {
      if (live) live.interruptedRequested = false
    }
    // 手动中断后清掉还排在 inbox 里的待发送消息，避免下一次输入被旧队列挡在后面
    await this.clearQueuedPrompts(target).catch(() => {})
    return { ok: true, interrupted: result?.interrupted !== false }
  }

  async cancelSession(sessionId, agentId) {
    const target = this.resolveTarget(sessionId, agentId)
    const live = this.live.get(target)
    if (live?.executing) live.interruptedRequested = true
    let result = null
    try {
      result = await this.request('POST', `/api/session/${encodeURIComponent(target)}/interrupt`, { query: { resume: 'false' } }).catch(async () => {
        return this.request('POST', `/api/session/${encodeURIComponent(target)}/interrupt`, { body: { resume: false } })
      })
    } catch (failure) {
      if (live) live.interruptedRequested = false
      throw failure
    }
    if (result?.interrupted === false) {
      if (live) live.interruptedRequested = false
    }
    await this.clearQueuedPrompts(target).catch(() => {})
    if (result?.interrupted === false) {
      if (live?.executing) this.finishExecution(target, 'interrupted', Date.now())
      else this.emitFor(target, { type: 'agent', status: 'idle', compacting: false, session_id: target })
    }
    return { ok: true, interrupted: result?.interrupted !== false }
  }

  async continueSession(sessionId) {
    return this.submitPrompt(sessionId, {
      content: [{ type: 'text', text: '继续' }],
      steer: true
    })
  }

  async startSideChat(sessionId) {
    const parent = await this.getSession(sessionId).catch(() => null)
    const cwd = parent?.cwd || await this.sessionDirectory(sessionId)
    const parentId = String(sessionId)
    // 侧边聊天是主会话的旁支：优先 fork 主会话，继承它已有的历史消息和指令条目。
    // 主会话还没有消息时 OpenCode 会拒绝 fork，回退成空白侧边会话。
    let data = null
    try {
      data = await this.apiData('POST', `/api/session/${encodeURIComponent(parentId)}/fork`, { body: {}, timeout: 30000 })
    } catch { data = null }
    if (data?.id) {
      const id = String(data.id)
      const parentMeta = data.metadata && typeof data.metadata === 'object' ? data.metadata : {}
      const metadata = {
        ...parentMeta,
        bongproject: {
          ...(parentMeta.bongproject && typeof parentMeta.bongproject === 'object' ? parentMeta.bongproject : {}),
          side: true,
          hub: this.isHubSession(parentId),
          parentSessionId: parentId,
          inheritedBefore: Number(data.time?.created) || Date.now()
        }
      }
      try {
        // fork 会复制主会话的 metadata 和权限；改回只读规则并打上 side 标记（列表隐藏），不能设 parentID。
        await this.request('PATCH', `/api/session/${encodeURIComponent(id)}`, { body: { metadata } })
        await this.request('PATCH', `/api/session/${encodeURIComponent(id)}`, { body: { permissions: this.sidePermissionsFor(parentId, id) } })
        // OpenCode fork 会投递一个 steer 的 fork-notice 到 inbox 并自动恢复主会话未完成的旧任务；
        // 若不清掉，第一条侧边提问只会排在 queue 里不投递（界面重开丢失、模型也收不到）。先中断并清空 inbox。
        await this.request('POST', `/api/session/${encodeURIComponent(id)}/interrupt`, { query: { resume: 'false' } }).catch(() => null)
        const inbox = await this.apiData('GET', `/api/session/${encodeURIComponent(id)}/inbox`).catch(() => [])
        for (const item of Array.isArray(inbox) ? inbox : []) {
          if (!item?.id) continue
          await this.request('DELETE', `/api/session/${encodeURIComponent(id)}/inbox/${encodeURIComponent(String(item.id))}`).catch(() => {})
        }
        await this.request('POST', `/api/session/${encodeURIComponent(id)}/interrupt`, { query: { resume: 'false' } }).catch(() => null)
      } catch {
        await this.request('DELETE', `/api/session/${encodeURIComponent(id)}`).catch(() => {})
        data = null
      }
      if (data) {
        this.sideParents.set(id, parentId)
        this.setPermissionMode(id, 'auto')
        this.permissionSynced.add(id)
        this.sessionCache.set(id, this.mapSession({ ...data, metadata }))
        return { agent_id: id, session_id: id }
      }
    }
    // 侧边聊天用独立会话，不能设 parentID，否则 OpenCode 会把它当子代理并把结果注入主对话。
    const body = {
      location: { directory: cwd },
      metadata: { bongproject: { side: true, hub: this.isHubSession(parentId), parentSessionId: parentId } }
    }
    if (parent?.model) {
      const ref = parseModelRef(parent.model)
      if (ref) {
        body.model = { providerID: ref.providerID, id: ref.id }
        if (parent.thinking) body.model.variant = String(parent.thinking)
      }
    }
    // 侧边聊天只读：不继承主会话的权限模式，避免在旁支提问里修改项目文件。
    body.permissions = this.sidePermissionsFor(parentId, '')
    const created = await this.apiData('POST', '/api/session', { body, timeout: 30000 })
    if (!created?.id) throw new OpenCodeApiError('OpenCode 没有返回侧边会话')
    this.sideParents.set(String(created.id), parentId)
    this.setPermissionMode(String(created.id), 'auto')
    this.permissionSynced.add(String(created.id))
    return { agent_id: String(created.id), session_id: String(created.id) }
  }

  async startLearningSession(input = {}) {
    const cwd = normalizeRoot(input.directory || this.home)
    const body = {
      location: { directory: cwd },
      metadata: { bongproject: { side: true, learning: true, ...(input.hub ? { hub: true } : {}) } }
    }
    if (input.model) {
      const ref = parseModelRef(input.model)
      if (ref) {
        body.model = { providerID: ref.providerID, id: ref.id }
        if (input.thinking) body.model.variant = String(input.thinking)
      }
    } else {
      const chosen = await this.pickDefaultModel().catch(() => null)
      if (chosen) body.model = chosen
    }
    body.permissions = learningPermissions()
    const data = await this.apiData('POST', '/api/session', { body, timeout: 30000 })
    if (!data?.id) throw new OpenCodeApiError('OpenCode 没有返回学习会话')
    const mapped = this.mapSession(data)
    this.sessionCache.set(mapped.id, mapped)
    return mapped
  }

  closeAgent(sessionId, agentId) {
    this.sideParents.delete(String(agentId || ''))
    return { ok: true }
  }

  async listInteractions(sessionId) {
    const targets = [{ raw: String(sessionId), agentId: 'main' }]
    for (const [child, parent] of this.sideParents) {
      if (parent === String(sessionId)) targets.push({ raw: child, agentId: child })
    }
    const items = []
    for (const target of targets) {
      let permissions = []
      let forms = []
      let permissionsOk = false
      let formsOk = false
      try {
        const data = await this.apiData('GET', `/api/session/${encodeURIComponent(target.raw)}/permission`)
        permissions = Array.isArray(data) ? data : []
        permissionsOk = true
      } catch { permissions = [] }
      try {
        const data = await this.apiData('GET', `/api/session/${encodeURIComponent(target.raw)}/form`)
        forms = Array.isArray(data) ? data : []
        formsOk = true
      } catch { forms = [] }
      const pending = new Map()
      for (const permission of permissions) {
        const id = String(permission.id || '')
        if (!id) continue
        this.interactionTargets.set(`perm:${id}`, target.raw)
        pending.set(`perm:${id}`, 'approval')
        const resources = Array.isArray(permission.resources) ? permission.resources : []
        items.push({
          type: 'interaction',
          interaction_id: `perm:${id}`,
          kind: 'approval',
          status: 'pending',
          agent_id: target.agentId,
          request: {
            tool_name: String(permission.action || '工具调用'),
            action: resources.slice(0, 2).join(' · ').slice(0, 120),
            tool_input_display: permission.message || { action: permission.action, resources, metadata: permission.metadata || {} }
          }
        })
      }
      for (const form of forms) {
        if (!form?.id) continue
        this.interactionTargets.set(`form:${form.id}`, target.raw)
        pending.set(`form:${form.id}`, 'question')
        const mapped = this.formToInteraction(form)
        mapped.agent_id = target.agentId
        items.push(mapped)
      }
      if (permissionsOk || formsOk) {
        if (pending.size) this.pendingInteractions.set(target.raw, pending)
        else this.pendingInteractions.delete(target.raw)
      }
    }
    const childFrames = this.childInteractions.get(String(sessionId))
    if (childFrames) {
      for (const frame of childFrames.values()) {
        if (!items.some(item => item.interaction_id === frame.interaction_id)) items.push(frame)
      }
    }
    return items
  }

  async resolveInteraction(sessionId, interactionId, body = {}) {
    const id = String(interactionId || '')
    const raw = this.interactionTargets.get(id) || String(sessionId || '')
    if (id.startsWith('perm:')) {
      const requestId = id.slice(5)
      const decision = body.decision === 'approved' ? (body.always ? 'always' : 'once') : 'reject'
      const payload = { decision }
      if (body.feedback) payload.message = String(body.feedback)
      await this.request('POST', `/api/session/${encodeURIComponent(raw)}/permission/${encodeURIComponent(requestId)}/reply`, { body: payload })
      this.interactionTargets.delete(id)
      this.untrackPendingInteraction(raw, id)
      for (const map of this.childInteractions.values()) map.delete(id)
      return { ok: true }
    }
    if (id.startsWith('form:')) {
      const formId = id.slice(5)
      const details = await this.apiData('GET', `/api/session/${encodeURIComponent(raw)}/form/${encodeURIComponent(formId)}`).catch(() => null)
      const fields = details?.fields || []
      const answers = body.answers && typeof body.answers === 'object' ? body.answers : {}
      const answer = {}
      for (const field of fields) {
        if (!field?.key) continue
        const value = answers[field.key]
        if (!value || value.kind === 'skipped') continue
        if (value.kind === 'single') answer[field.key] = value.option_id
        else if (value.kind === 'multi') answer[field.key] = value.option_ids || []
        else if (value.kind === 'multi_with_other') answer[field.key] = [...(value.option_ids || []), value.other_text].filter(Boolean)
        else if (value.kind === 'other') answer[field.key] = value.text
      }
      await this.request('POST', `/api/session/${encodeURIComponent(raw)}/form/${encodeURIComponent(formId)}/reply`, { body: { answer } })
      this.interactionTargets.delete(id)
      this.untrackPendingInteraction(raw, id)
      for (const map of this.childInteractions.values()) map.delete(id)
      return { ok: true }
    }
    throw new OpenCodeApiError('不支持的交互类型')
  }

  /* ------------------------------------------------------------------ */
  /* skills / workspace / files / context / undo                         */
  /* ------------------------------------------------------------------ */

  mapSkills(rows = []) {
    return rows.map(skill => ({
      name: String(skill.id || skill.name || ''),
      description: String(skill.description || ''),
      source: 'opencode',
      id: String(skill.id || skill.name || ''),
      path: String(skill.path || '')
    }))
  }

  async skillsForDirectory(directory) {
    let latest = []
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const data = await this.apiData('GET', '/api/skill', { query: { 'location[directory]': directory } }).catch(() => [])
      const rows = Array.isArray(data) ? data : []
      if (rows.length) latest = rows
      const extraLoaded = rows.some(skill => {
        const id = String(skill?.id || '')
        const skillPath = String(skill?.path || '')
        return !['opencode', 'report'].includes(id) && !skillPath.startsWith('skill://opencode/')
      })
      if (extraLoaded || attempt === 7) return this.mapSkills(rows.length ? rows : latest)
      await new Promise(resolve => setTimeout(resolve, 350))
    }
    return this.mapSkills(latest)
  }

  async listSkills(sessionId, options = {}) {
    const directory = sessionId ? await this.sessionDirectory(sessionId) : String(options?.cwd || this.home)
    return this.filterSkillRowsForSession(sessionId, await this.skillsForDirectory(directory), {
      isHub: options?.hub !== undefined ? Boolean(options.hub) : null,
      projectId: options?.projectId !== undefined && options?.projectId !== null ? Number(options.projectId) : null
    })
  }

  async listWorkspaceSkills(workspaceId, options = {}) {
    const rows = await this.skillsForDirectory(String(workspaceId || this.home))
    return this.filterSkillRowsForSession('', rows, { isHub: Boolean(options?.hub), projectId: Number(options?.projectId) || 0 })
  }

  async ensureWorkspace(root) {
    const target = normalizeRoot(root)
    return { id: target, root: target, kind: 'managed' }
  }

  async activateSkill(sessionId, input = {}) {
    const name = String(input.name || '')
    if (!name) throw new OpenCodeApiError('缺少技能名称')
    const extra = Array.isArray(input.attachments) ? input.attachments : []
    const args = String(input.args || '').trim()
    const content = [...(args ? [{ type: 'text', text: args }] : []), ...extra]
    const result = await this.submitPrompt(sessionId, {
      content,
      text: args,
      skills: [{ id: name }],
      steer: false
    })
    return result
  }

  async suggestFiles(input = {}) {
    const workspace = normalizeRoot(input.workspace || this.home)
    const query = String(input.query || '')
    if (!query) return { items: [] }
    const data = await this.apiData('GET', '/api/fs/find', {
      query: { 'location[directory]': workspace, query, limit: Math.min(100, Math.max(1, Number(input.limit) || 30)) }
    }).catch(() => [])
    const entries = Array.isArray(data) ? data : []
    return {
      items: entries.map(entry => ({
        path: String(entry.path || ''),
        name: path.basename(String(entry.path || '')),
        kind: entry.type === 'directory' ? 'dir' : 'file'
      })).filter(item => item.path)
    }
  }

  async compactSession(sessionId) {
    await this.apiData('POST', `/api/session/${encodeURIComponent(sessionId)}/compact`, { body: { delivery: 'steer' }, timeout: 30000 }).catch(async () => {
      await this.apiData('POST', `/api/session/${encodeURIComponent(sessionId)}/compact`, { body: {} })
    })
    return { ok: true }
  }

  async getContextSummary(sessionId, agentId = 'main') {
    const target = this.resolveTarget(sessionId, agentId)
    let usage = null
    try {
      usage = await this.apiData('GET', `/api/experimental/session/${encodeURIComponent(target)}/context/usage`, { query: { topItems: 20, includeText: 'true' }, timeout: 15000 })
    } catch { usage = null }
    if (!usage) {
      const session = await this.getSession(target).catch(() => null)
      const used = Number(session?.tokens?.input || 0) + Number(session?.tokens?.output || 0)
      const max = 0
      return { tokens: { used, max }, groups: [] }
    }
    const limit = Number(usage.window?.limit) || 0
    const trigger = Number(usage.window?.compactionTrigger) || 0
    const reserve = Number(usage.window?.reserve) || 0
    const used = Number(usage.estimatedTotal ?? usage.window?.measured) || 0
    const buckets = Array.isArray(usage.buckets) ? usage.buckets : []
    const roleMap = { system: 'system', tools: 'definition', definition: 'definition', baseline: 'system', skills: 'skill', cm_catalog: 'definition', chat: 'user', user: 'user', assistant: 'assistant', messages: 'user', prompt: 'system', other: 'unknown' }
    const groups = buckets.map(bucket => ({
      role: roleMap[String(bucket.id || '').toLowerCase()] || String(bucket.id || 'unknown'),
      count: Number(bucket.count) || 0,
      tokens: Number(bucket.tokens) || 0
    }))
    return {
      tokens: { used, max: limit, trigger, reserve },
      compaction: { count: Number(usage.compactionCount) || 0, compacted: Boolean(usage.compacted) },
      groups
    }
  }

  async getContextItems(sessionId, options = {}) {
    const target = this.resolveTarget(sessionId, options.agentId)
    const messages = await this.apiData('GET', `/api/session/${encodeURIComponent(target)}/context`, { timeout: 15000 }).catch(() => [])
    const rows = Array.isArray(messages) ? messages : []
    const mapped = []
    for (const message of rows) {
      if (!message) continue
      let role = String(message.type || '')
      if (role === 'user') role = 'user'
      else if (role === 'assistant') role = 'assistant'
      else if (role === 'compaction') role = 'compaction'
      else if (role === 'system') role = 'system'
      else if (role === 'skill') role = 'skill'
      else if (role === 'tool') role = 'tool'
      else role = role || 'unknown'
      let text = ''
      if (typeof message.text === 'string') text = message.text
      else if (message.type === 'assistant') {
        text = (message.content || []).filter(part => part?.type === 'text').map(part => part.text).join('\n')
      } else if (message.type === 'compaction') text = String(message.summary || '')
      if (!text && !message.content) continue
      mapped.push({
        id: String(message.id || ''),
        role,
        text: String(text || '').slice(0, 4000),
        preview: String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200),
        chars: String(text || '').length,
        created_at: Number(message.time?.created) || null
      })
    }
    const role = options.role ? String(options.role) : ''
    const filtered = role ? mapped.filter(item => item.role === role) : mapped
    const offset = Math.max(0, Number(options.offset) || 0)
    const limit = Math.max(1, Number(options.limit) || 40)
    return { items: filtered.slice(offset, offset + limit), total: filtered.length }
  }

  async undoSession(sessionId, input = {}) {
    const turnId = String(input.turnId || '')
    if (!turnId) throw new OpenCodeApiError('缺少要撤回的回合')
    await this.apiData('POST', `/api/session/${encodeURIComponent(sessionId)}/revert/stage`, { body: { messageID: turnId, files: true }, timeout: 30000 })
    await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/revert/commit`, { timeout: 30000 }).catch(() => {})
    return { removed_turn_ids: [turnId] }
  }

  async generateTitle(sessionId) {
    const data = await this.apiData('POST', `/api/session/${encodeURIComponent(sessionId)}/generate`, {
      body: { prompt: 'Generate a concise title for this conversation in the same language as the user. Reply with the title text only, no quotes, at most 24 characters.' },
      timeout: 30000
    }).catch(() => null)
    const title = String(data?.text || '').replace(/^["'“”\s]+|["'“”\s]+$/g, '').split('\n')[0].slice(0, 60)
    if (title) await this.request('PATCH', `/api/session/${encodeURIComponent(sessionId)}`, { body: { title } }).catch(() => {})
    return { title }
  }

  /* ------------------------------------------------------------------ */
  /* attachments / media / events subscription                           */
  /* ------------------------------------------------------------------ */

  async uploadFile(input = {}) {
    let buffer
    let name = String(input.name || '')
    if (input.filePath) {
      const stat = await fsp.stat(input.filePath)
      if (!stat.isFile()) throw new OpenCodeApiError('只能上传文件')
      if (stat.size > UPLOAD_LIMIT) throw new OpenCodeApiError('附件不能超过 200 MB')
      buffer = await fsp.readFile(input.filePath)
      name = name || path.basename(input.filePath)
    } else if (input.buffer) {
      buffer = Buffer.from(input.buffer)
      if (buffer.length > UPLOAD_LIMIT) throw new OpenCodeApiError('附件不能超过 200 MB')
      name = name || 'attachment'
    } else {
      throw new OpenCodeApiError('没有可上传的文件')
    }
    const mediaType = input.mediaType || mediaTypeOf(name)
    const id = `f_${crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 24)}`
    this.uploads.set(id, { id, name, mediaType, size: buffer.length, buffer })
    await fsp.mkdir(this.mediaDir, { recursive: true }).catch(() => {})
    const target = path.join(this.mediaDir, `${id}${path.extname(name) || ''}`)
    await fsp.writeFile(target, buffer).catch(() => {})
    this.mediaFiles.set(id, { path: target, url: pathToFileURL(target).href })
    return { id, name, media_type: mediaType, size: buffer.length }
  }

  async cacheMedia(input = {}) {
    const fileId = String(input.fileId || '')
    if (!fileId) throw new OpenCodeApiError('缺少附件 id')
    const known = this.mediaFiles.get(fileId)
    if (known && fs.existsSync(known.path)) return known
    const upload = this.uploads.get(fileId)
    if (upload) {
      await fsp.mkdir(this.mediaDir, { recursive: true })
      const target = path.join(this.mediaDir, `${fileId}${path.extname(upload.name) || ''}`)
      await fsp.writeFile(target, upload.buffer)
      const media = { path: target, url: pathToFileURL(target).href }
      this.mediaFiles.set(fileId, media)
      return media
    }
    const safe = fileId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const extension = path.extname(String(input.name || ''))
    const candidates = []
    if (extension) candidates.push(path.join(this.mediaDir, `${safe}${extension}`))
    for (const entry of await fsp.readdir(this.mediaDir).catch(() => [])) {
      if (path.parse(entry).name === safe) candidates.push(path.join(this.mediaDir, entry))
    }
    const existing = candidates.find(candidate => candidate && fs.existsSync(candidate))
    if (existing) {
      const media = { path: existing, url: pathToFileURL(existing).href }
      this.mediaFiles.set(fileId, media)
      return media
    }
    throw new OpenCodeApiError('附件不存在或已过期')
  }

  async subscribe(sessionId, agentIds = ['main']) {
    const parent = String(sessionId || '')
    if (!parent) throw new OpenCodeApiError('缺少会话 id')
    const existing = this.subscriptions.get(parent) || new Set(['main'])
    for (const id of agentIds || []) {
      const value = String(id || '')
      if (!value) continue
      existing.add(value)
      if (value !== 'main' && value.startsWith('ses_')) this.sideParents.set(value, parent)
    }
    this.subscriptions.set(parent, existing)
    this.startEvents()
    for (const id of existing) {
      if (id !== 'main' && id.startsWith('ses_')) this.applySidePermissions(id).catch(() => {})
    }
    const mode = this.permissionModeOf(parent)
    if (mode && !this.permissionSynced.has(parent)) {
      this.permissionSynced.add(parent)
      this.applySessionPermissions(parent, mode).catch(() => { this.permissionSynced.delete(parent) })
    }
    this.emitInitialState(parent, [...existing]).catch(() => {})
    return true
  }

  async emitInitialState(sessionId, agentIds) {
    for (const agentId of agentIds) {
      try {
        const data = await this.getTurns(sessionId, { agentId: agentId === 'main' ? 'main' : agentId, pageSize: 12 })
        this.emitFor(sessionId, { type: 'turns', turn_id: '', turns: data.turns || [], ...(agentId !== 'main' ? { agent_id: agentId } : {}) })
        if (agentId !== 'main') {
          const side = await this.getSession(agentId).catch(() => null)
          const running = Boolean(this.live.get(agentId)?.executing) || data.turns?.at(-1)?.status === 'running'
          this.emitFor(sessionId, {
            type: 'agent',
            agent_id: agentId,
            status: running ? 'running' : 'idle',
            model: side?.model || '',
            thinking: side?.thinking || '',
            permission_mode: this.permissionModeOf(agentId),
            plan_mode: false,
            compacting: false,
            session_id: agentId
          })
        }
        if (agentId === 'main') {
          this.emitFor(sessionId, { type: 'todo', items: latestTodosFromTurns(data.turns || []), session_id: sessionId })
          try {
            const tasks = await this.listRunningShellJobs(sessionId)
            this.emitFor(sessionId, { type: 'task.list', tasks, session_id: sessionId })
          } catch { /* jobs are optional */ }
          try {
            const session = await this.getSession(sessionId)
            if (session) {
              this.emitFor(sessionId, {
                type: 'agent',
                status: session.activity === 'turn' ? 'running' : 'idle',
                model: session.model || '',
                thinking: session.thinking || '',
                permission_mode: this.permissionModeOf(sessionId),
                plan_mode: false,
                compacting: false,
                session_id: sessionId
              })
              this.emitFor(sessionId, {
                type: 'context',
                context_tokens: (Number(session.tokens?.input) || 0) + (Number(session.tokens?.output) || 0),
                max_context_tokens: 0,
                session_id: sessionId
              })
            }
          } catch { /* ignore */ }
          this.refreshContext(sessionId).catch(() => {})
        }
      } catch { /* ignore */ }
    }
  }

  unsubscribe(sessionId) {
    const id = String(sessionId || '')
    if (!id) return
    this.subscriptions.delete(id)
    for (const [child, parent] of [...this.sideParents]) {
      if (parent === id) this.sideParents.delete(child)
    }
  }

  // Compatibility no-ops for the shared Kimi IPC surface
  async authStatus() {
    return { authenticated: true, providers: await this.listProviders().catch(() => []) }
  }

  async fetchShellOutput(sessionId, taskId, limit = 65536) {
    const session = await this.getSession(sessionId).catch(() => null)
    const cwd = String(session?.cwd || '')
    const query = { cursor: 0, limit: Math.min(1048576, Math.max(1, Number(limit) || 65536)) }
    if (cwd) query['location[directory]'] = cwd
    const data = await this.apiData('GET', `/api/shell/${encodeURIComponent(taskId)}/output`, { query, timeout: 8000 })
    return String(data?.output ?? data?.text ?? '')
  }

  async emitTaskOutput(sessionId, taskId, limit = 65536) {
    const text = await this.fetchShellOutput(sessionId, taskId, limit).catch(() => '')
    this.emitFor(sessionId, { type: 'task.output', task_id: String(taskId || ''), offset: 0, text })
  }

  opencodeDbPath() {
    return path.join(this.profileDir, 'data', 'opencode', 'opencode.db')
  }

  // OpenCode 重启后内存里的 shell 注册表是空的，但 job 表里上一进程留下的行仍是
  // 'running'；POST /api/experimental/job/:id/cancel 对这类孤儿任务直接返回 204 而不改库，
  // 于是「后台任务」会一直显示且停止按钮无效。这里直接把孤儿行标成 cancelled。
  markShellJobCancelled(taskId) {
    const id = String(taskId || '')
    if (!id) return false
    const file = this.opencodeDbPath()
    if (!fs.existsSync(file)) return false
    let db = null
    try {
      db = new Database(file, { timeout: 2000 })
      const result = db.prepare("UPDATE job SET status = 'cancelled', time_updated = ? WHERE id = ? AND kind = 'shell' AND status = 'running'")
        .run(Date.now(), id)
      return result.changes > 0
    } catch {
      return false
    } finally {
      try { db?.close() } catch { /* ignore */ }
    }
  }

  async shellExists(taskId) {
    try {
      await this.request('GET', `/api/shell/${encodeURIComponent(taskId)}`, { timeout: 5000 })
      return true
    } catch (error) {
      if (Number(error?.status) === 404) return false
      return true
    }
  }

  runningShellJobRows(sessionId) {
    const file = this.opencodeDbPath()
    if (!fs.existsSync(file)) return []
    let db = null
    try {
      db = new Database(file, { readonly: true, timeout: 2000 })
      return db.prepare("SELECT id, title FROM job WHERE session_id = ? AND kind = 'shell' AND status = 'running'").all(String(sessionId))
    } catch {
      return []
    } finally {
      try { db?.close() } catch { /* ignore */ }
    }
  }

  async listRunningShellJobs(sessionId) {
    const jobs = await this.apiData('GET', '/api/experimental/job', {
      query: { sessionID: sessionId, kind: 'shell', status: 'running' },
      timeout: 5000
    })
    const tasks = []
    const listed = new Set()
    for (const job of Array.isArray(jobs) ? jobs : []) {
      const task = taskFromShellJob(job)
      if (!task) continue
      listed.add(task.task_id)
      if (!(await this.shellExists(task.task_id))) {
        this.markShellJobCancelled(task.task_id)
        continue
      }
      tasks.push(task)
    }
    // 服务端 job.list 有时不返回上一个进程留在 job 表里的孤儿行；它们在本进程里
    // 没有对应的 shell（GET /api/shell/:id 404），顺手标记为已取消，避免旧记录一直
    // 以 running 留在库里。
    for (const row of this.runningShellJobRows(sessionId)) {
      if (listed.has(row.id)) continue
      if (!(await this.shellExists(row.id))) this.markShellJobCancelled(row.id)
    }
    return tasks
  }

  async taskCommand(type, input = {}) {
    const sessionId = String(input.sessionId || '')
    const taskId = String(input.taskId || '')
    if (type === 'task.unwatch') {
      if (taskId) this.taskWatchers.delete(taskId)
      return { ok: true }
    }
    if (!sessionId || !taskId) throw new OpenCodeApiError('缺少任务 id')
    if (type === 'task.watch') {
      this.taskWatchers.set(taskId, sessionId)
      await this.emitTaskOutput(sessionId, taskId, Number(input.tailBytes) || 65536)
      return { ok: true }
    }
    if (type === 'task.stop') {
      const session = await this.getSession(sessionId).catch(() => null)
      const cwd = String(session?.cwd || '')
      const query = cwd ? { 'location[directory]': cwd } : undefined
      const cancel = () => this.request('POST', `/api/experimental/job/${encodeURIComponent(taskId)}/cancel`, { timeout: 10000 })
        .catch(() => this.request('DELETE', `/api/shell/${encodeURIComponent(taskId)}`, { query }))
      await cancel().catch(() => {})
      // 服务端不认识这条任务（孤儿行）时 cancel 是空操作：确认 shell 是否还在，
      // 不在就关掉，仍在就再走 DELETE /api/shell/:id 终止进程。
      if (!(await this.shellExists(taskId))) {
        this.markShellJobCancelled(taskId)
      } else {
        await this.request('DELETE', `/api/shell/${encodeURIComponent(taskId)}`, { query }).catch(() => {})
        this.markShellJobCancelled(taskId)
      }
      this.taskWatchers.delete(taskId)
      const task = taskFromShellJob({ shellID: taskId, status: 'cancelled', time: { completed: Date.now() } })
      if (task) this.emitFor(sessionId, { type: 'task', ...task, session_id: sessionId })
      return { ok: true }
    }
    if (type === 'task.background') return { ok: true }
    throw new OpenCodeApiError('不支持的任务操作')
  }

  async providerDetail(id) {
    const integrations = await this.listIntegrations()
    return integrations.find(item => item.id === String(id || '')) || null
  }

  async createProvider(input = {}) {
    if (!input?.id) throw new OpenCodeApiError('缺少 Provider 标识')
    await this.connectIntegrationKey(input.id, input.api_key || input.apiKey || '', { label: input.name })
    return { ok: true }
  }

  async updateProvider(id, input = {}) {
    if (input.api_key || input.apiKey) await this.connectIntegrationKey(id, input.api_key || input.apiKey, { label: input.name })
    return { ok: true }
  }

  async deleteProvider(id) {
    const credentials = await this.listCredentials().catch(() => [])
    for (const entry of credentials) {
      if (String(entry.integrationID || entry.integration_id || '') === String(id || '') && entry.id) {
        await this.removeCredential(entry.id).catch(() => {})
      }
    }
    return { ok: true }
  }
}

function contentText(content) {
  if (!Array.isArray(content)) return ''
  return content.filter(part => part?.type === 'text').map(part => String(part.text || '')).filter(Boolean).join('\n')
}

module.exports = { OpenCodeKernelService, OpenCodeApiError, resolveBundledBinary, parseModelRef, normalizeToolName, stripAttachmentContext, pluginEntryFromText, pluginEntriesFromText, DEFAULT_SKILL_AUTO_LIST }
