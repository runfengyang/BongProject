const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const readline = require('node:readline')
const zlib = require('node:zlib')
const { pathToFileURL } = require('node:url')
const Database = require('better-sqlite3')
const { importTokenMonitorArchive } = require('./token-monitor-archive')

const MAX_MESSAGES = 3000
const MAX_TOTAL_CHARS = 1600000
const MAX_MESSAGE_CHARS = 40000
const CHAT_PARSER_VERSION = 11
// OpenCode 增量同步断点格式版本：v2 修复了断点落在回合中间时丢消息的问题；
// v3 只把已落定消息写入本地，旧版（≤ v2）断点一律作废并回退全量同步，顺带重写已重复追加的历史会话。
// v4 写入真实压缩后上下文；v5 在 metadata 写入 itemId / stepId 供精确去重与按步骤穿插。
// v6 将 chat_sessions.updated_at 固定为最后一条对话消息时间，kernel time.updated 改存 sync_meta.kernelUpdatedAt 做变更检测。
const OPENCODE_SYNC_VERSION = 6
const CHAT_TITLE = "COALESCE(NULLIF(custom_title, ''), title)"
const MAX_TITLE_LENGTH = 200
const MAX_SELECTED_SESSIONS = 500

function normalizeText(value) {
  return String(value || '').replace(/\r\n/g, '\n').trim()
}

function projectKey(value) {
  return normalizeText(value).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
}

function titleFrom(text) {
  const value = normalizeText(text).replace(/\s+/g, ' ')
  return value ? (value.length > 90 ? `${value.slice(0, 90)}…` : value) : ''
}

function usageDay(value) {
  const date = new Date(Number(value) || Date.now())
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function addUsage(rows, day, model, tokens = {}) {
  const name = String(model || '')
  const key = `${day}\n${name}`
  const row = rows.get(key) || { day, model: name, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  row.input += Math.max(0, Number(tokens.input) || 0)
  row.output += Math.max(0, Number(tokens.output) || 0)
  row.cacheRead += Math.max(0, Number(tokens.cacheRead) || 0)
  row.cacheWrite += Math.max(0, Number(tokens.cacheWrite) || 0)
  rows.set(key, row)
}

function textOf(content, types = ['text']) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(item => {
    if (typeof item === 'string') return item
    if (item?.type && !types.includes(item.type)) return ''
    const value = item?.text ?? item?.content
    return typeof value === 'string' ? value : ''
  }).filter(Boolean).join('\n')
}

function eventMetadata(event, recordTime) {
  return {
    eventId: String(event.uuid || ''),
    turnId: event.turnId == null ? '' : String(event.turnId),
    step: Number(event.step) || 0,
    block: Number(event.block) || 0,
    startedAt: Number(event.startedAt) || null,
    durationMs: Number(event.durationMs) || 0,
    createdAt: Number(recordTime || event.startedAt) || null
  }
}

function imageParts(content, mediaDir, mediaFiles) {
  if (!Array.isArray(content)) return []
  const images = []
  for (const part of content) {
    if (part?.type !== 'image_url') continue
    const url = String(part.imageUrl?.url || part.image_url?.url || '')
    const match = /^kimi-file:\/\/(f_[A-Za-z0-9_-]+)$/.exec(url)
    if (!match) continue
    const id = match[1]
    const filename = mediaFiles.find(name => name.startsWith(`${id}.`) && !name.slice(id.length + 1).includes(path.sep))
    if (!filename) {
      images.push({ name: String(part.imageUrl?.name || part.image_url?.name || id), src: '' })
      continue
    }
    images.push({
      name: String(part.imageUrl?.name || part.image_url?.name || filename),
      src: pathToFileURL(path.join(mediaDir, filename)).href
    })
  }
  return images
}

function wireAttachments(sourceMessage, images = []) {
  const origin = sourceMessage?.origin && typeof sourceMessage.origin === 'object' ? sourceMessage.origin : {}
  const composer = Array.isArray(origin.clientMetadata)
    ? origin.clientMetadata.map(item => item?.kimi_code_composer).find(Boolean)
    : null
  const rows = []
  const find = item => item.fileId
    ? rows.find(row => row.fileId === item.fileId || (!row.fileId && item.name && row.name === item.name))
    : rows.find(row => !row.fileId && item.name && row.name === item.name)
  const add = item => {
    if (!item || typeof item !== 'object') return
    const name = String(item.name || item.filename || '附件')
    const mediaType = String(item.mediaType || item.media_type || item.mime || '')
    const kind = String(item.kind || (mediaType.startsWith('image/') ? 'image' : 'file'))
    const fileId = String(item.fileId || item.file_id || '')
    const existing = find({ fileId, name })
    if (existing) {
      if (fileId && !existing.fileId) existing.fileId = fileId
      if (mediaType && !existing.mediaType) existing.mediaType = mediaType
      if (kind && existing.kind === 'file') existing.kind = kind
      return
    }
    rows.push({
      name,
      fileId,
      kind,
      ordinal: Number(item.mediaOrdinal ?? item.ordinal) || rows.length + 1,
      mediaType
    })
  }
  for (const item of Array.isArray(origin.attachments) ? origin.attachments : []) add(item)
  for (const item of Array.isArray(composer?.attachments) ? composer.attachments : []) add(item)
  for (const image of Array.isArray(images) ? images : []) add({ name: image.name, kind: 'image' })
  return rows
}

function wireUserText(sourceMessage, attachments = []) {
  const parts = Array.isArray(sourceMessage?.content) ? sourceMessage.content : null
  let content
  if (parts) {
    const texts = []
    for (const part of parts) {
      if (typeof part === 'string') { texts.push(part); continue }
      if (!part || part.type !== 'text') continue
      const value = String(part.text || '')
      if (/^Attached file "[^"]+"/.test(value.trim())) continue
      texts.push(value)
    }
    content = normalizeText(texts.join('\n'))
  } else {
    content = normalizeText(textOf(sourceMessage?.content))
  }
  content = String(content || '').replace(/\n*<(bongproject_attachments|bongproject_plugin)>[\s\S]*?<\/\1>/g, '').trimEnd()
  const names = new Set(attachments.filter(item => item.kind !== 'image').map(item => String(item.name || '').trim()).filter(Boolean))
  if (content && names.size) {
    const tokens = content.split(/\s+/).filter(Boolean)
    if (tokens.length && tokens.every(token => names.has(token))) content = ''
  }
  return content
}

function parseMetadata(value) {
  try {
    const parsed = JSON.parse(value || '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function normalizeSessionChanges(changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('无效的对话修改')
  const keys = Object.keys(changes)
  if (!keys.length || keys.some(key => !['title', 'emoji', 'is_pinned', 'is_archived'].includes(key))) throw new Error('无效的对话修改')
  let title = null
  if (keys.includes('title')) {
    title = typeof changes.title === 'string' ? changes.title.trim() : ''
    if (!title || title.length > MAX_TITLE_LENGTH || /[\x00-\x1F\x7F]/.test(title)) throw new Error(`请输入不超过 ${MAX_TITLE_LENGTH} 字的单行标题`)
  }
  let emoji = null
  if (keys.includes('emoji')) {
    emoji = typeof changes.emoji === 'string' ? changes.emoji.trim() : ''
    if (emoji.length > 32 || (emoji && !/^[a-z0-9:_-]+$/i.test(emoji))) throw new Error('无效的 Emoji')
  }
  if (keys.includes('is_pinned') && typeof changes.is_pinned !== 'boolean') throw new Error('无效的置顶状态')
  if (keys.includes('is_archived') && typeof changes.is_archived !== 'boolean') throw new Error('无效的归档状态')
  return {
    title,
    emoji,
    pinned: keys.includes('is_pinned') ? Number(changes.is_pinned) : null,
    archived: keys.includes('is_archived') ? Number(changes.is_archived) : null
  }
}

async function readLines(file, onRecord) {
  const compressed = file.endsWith('.zst')
  const stream = compressed
    ? fs.createReadStream(file).pipe(zlib.createZstdDecompress())
    : fs.createReadStream(file, { encoding: 'utf8' })
  if (compressed) stream.setEncoding('utf8')
  const reader = readline.createInterface({ input: stream, crlfDelay: Infinity })
  for await (const line of reader) {
    if (!line.trim()) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    onRecord(record)
  }
}

async function walk(root, accept, depth = 0) {
  if (depth > 8) return []
  let entries = []
  try { entries = await fsp.readdir(root, { withFileTypes: true }) } catch { return [] }
  const files = []
  for (const entry of entries) {
    const target = path.join(root, entry.name)
    if (entry.isDirectory()) files.push(...await walk(target, accept, depth + 1))
    else if (entry.isFile() && accept(target)) files.push(target)
  }
  return files
}

class ChatService {
  constructor(database, options = {}) {
    this.db = database.db
    this.home = options.home || process.env.HOME
    this.kimiRoot = path.join(this.home, '.kimi-code', 'sessions')
    this.workspacesPath = path.join(this.home, '.kimi-code', 'workspaces.json')
    this.workspaces = this.loadWorkspaces()
    this.scanPromise = null
    this.scannedOnce = false
    this.lastScanned = 0
    this.dirtyKimi = new Set()
    this.dirtyTitles = new Set()
    this.indexListeners = new Set()
    this.watchHandle = null
    this.watchTimer = null
    this.scanTimer = null
    this.tokenMonitorKey = ''
    this.tokenMonitorArchiveKey = ''
    this.userDataDir = options.dataDir || ''
    this.excludeKimiUsage = Boolean(options.excludeKimiUsage)
    this.skipKimiScan = Boolean(options.skipKimiScan)
    this.legacyCompactionCache = new Map()
    this.legacyCompactionClean = null
    try {
      this.db.exec('CREATE TABLE IF NOT EXISTS chat_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    } catch { /* 只影响一次性迁移标记的持久化 */ }
  }

  onIndexChange(callback) {
    this.indexListeners.add(callback)
    return () => this.indexListeners.delete(callback)
  }

  emitIndex(result) {
    for (const callback of this.indexListeners) {
      try { callback(result) } catch { /* listener is optional */ }
    }
  }

  startWatching() {
    if (this.watchHandle || this.skipKimiScan) return
    try {
      this.watchHandle = fs.watch(this.kimiRoot, { recursive: true }, (_event, filename) => this.onWatchEvent(filename))
      this.watchHandle.on?.('error', () => { /* fall back to periodic scans */ })
    } catch { this.watchHandle = null }
    this.watchTimer = setInterval(() => { this.scan({ force: true }).catch(() => {}) }, 5 * 60 * 1000)
    this.watchTimer.unref?.()
    setTimeout(() => { this.scan({ force: true }).catch(() => {}) }, 200)
  }

  stopWatching() {
    clearInterval(this.watchTimer)
    this.watchTimer = null
    clearTimeout(this.scanTimer)
    this.scanTimer = null
    try { this.watchHandle?.close() } catch { /* already gone */ }
    this.watchHandle = null
  }

  onWatchEvent(filename) {
    const relative = String(filename || '').replace(/\\/g, '/')
    if (!relative) return
    if (relative.endsWith('wire.jsonl')) {
      this.dirtyKimi.add(path.join(this.kimiRoot, relative))
      this.scheduleScan()
    } else if (relative.endsWith('state.json')) {
      this.dirtyTitles.add(path.join(this.kimiRoot, relative))
      this.scheduleScan()
    }
  }

  scheduleScan() {
    clearTimeout(this.scanTimer)
    this.scanTimer = setTimeout(() => {
      this.scan({ incremental: true }).then(result => {
        if (result?.updated) this.emitIndex(result)
      }).catch(() => {})
    }, 2000)
  }

  removeByFilePath(file) {
    const rows = this.db.prepare('SELECT id FROM chat_sessions WHERE file_path = ?').all(file)
    const remove = this.db.prepare('DELETE FROM chat_sessions WHERE id = ?')
    for (const row of rows) remove.run(row.id)
    return rows.length
  }

  updateKimiTitle(stateFile) {
    const sessionFolder = path.basename(path.dirname(stateFile))
    const mainId = `kimi:${sessionFolder}`
    let state = {}
    try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch { return 0 }
    const title = String(state.title || '')
    if (!title) return 0
    const row = this.db.prepare('SELECT title, custom_title FROM chat_sessions WHERE id = ?').get(mainId)
    if (!row || row.title === title) return 0
    if (row.custom_title && row.custom_title === row.title) {
      this.db.prepare("UPDATE chat_sessions SET custom_title = NULL WHERE id = ? AND custom_title = ?").run(mainId, row.title)
    }
    this.db.prepare('UPDATE chat_sessions SET title = ? WHERE id = ?').run(title, mainId)
    return 1
  }

  loadWorkspaces() {
    try {
      const data = JSON.parse(fs.readFileSync(this.workspacesPath, 'utf8'))
      return data.workspaces || {}
    } catch {
      return {}
    }
  }

  findProjectId(cwd) {
    const target = normalizeText(cwd).replace(/\/+$/, '')
    if (!target) return null
    const sources = this.db.prepare("SELECT project_id, path FROM sources WHERE kind = 'directory'").all()
    let match = null
    for (const source of sources) {
      const base = normalizeText(source.path).replace(/\/+$/, '')
      if (!base) continue
      if (target === base || target.startsWith(`${base}/`)) {
        if (!match || base.length > match.length) match = { projectId: source.project_id, length: base.length }
      }
    }
    return match?.projectId ?? null
  }

  findProjectByName(cwd) {
    const base = projectKey(path.basename(normalizeText(cwd).replace(/\/+$/, '')))
    if (!base) return null
    const projects = this.db.prepare('SELECT id, name FROM projects').all()
    const matches = projects.filter(project => projectKey(project.name) === base)
    if (matches.length === 1) return matches[0].id
    if (!matches.length) return null
    for (const project of matches) {
      const sources = this.db.prepare("SELECT path FROM sources WHERE project_id = ? AND kind = 'directory'").all(project.id)
      if (sources.some(source => projectKey(path.basename(source.path)) === base)) return project.id
    }
    return null
  }

  refreshProjectLinks() {
    const sessions = this.db.prepare("SELECT id, cwd, source FROM chat_sessions WHERE link_mode NOT IN ('manual', 'imported')").all()
    if (!sessions.length) return
    // 一次性读取来源/项目，避免在每个会话上重复查询（上千会话时会卡主进程数百毫秒）。
    const directorySources = this.db.prepare("SELECT project_id, path FROM sources WHERE kind = 'directory'").all()
      .map(source => ({ projectId: source.project_id, base: normalizeText(source.path).replace(/\/+$/, '') }))
      .filter(source => source.base)
    const projects = this.db.prepare('SELECT id, name FROM projects').all()
    const projectsByKey = new Map()
    for (const project of projects) {
      const key = projectKey(project.name)
      if (!key) continue
      const list = projectsByKey.get(key) || []
      list.push(project.id)
      projectsByKey.set(key, list)
    }
    const projectSources = new Map()
    const projectSourceBasenames = projectId => {
      if (!projectSources.has(projectId)) {
        projectSources.set(projectId, this.db.prepare("SELECT path FROM sources WHERE project_id = ? AND kind = 'directory'").all(projectId)
          .map(source => projectKey(path.basename(normalizeText(source.path).replace(/\/+$/, '')))))
      }
      return projectSources.get(projectId)
    }
    const update = this.db.prepare('UPDATE chat_sessions SET project_id = ?, link_mode = ? WHERE id = ?')
    const run = this.db.transaction(() => {
      for (const session of sessions) {
        const target = normalizeText(session.cwd).replace(/\/+$/, '')
        let projectId = null
        if (target) {
          let match = null
          for (const source of directorySources) {
            if (target === source.base || target.startsWith(`${source.base}/`)) {
              if (!match || source.base.length > match.base.length) match = source
            }
          }
          if (match) projectId = match.projectId
        }
        let mode = projectId ? 'cwd' : ''
        if (!projectId) {
          const base = projectKey(path.basename(target))
          const matched = base ? projectsByKey.get(base) : null
          if (matched?.length === 1) {
            projectId = matched[0]
            mode = 'name'
          } else if (matched?.length > 1) {
            const byName = matched.find(id => projectSourceBasenames(id).includes(base))
            if (byName) {
              projectId = byName
              mode = 'name'
            }
          }
        }
        update.run(projectId, mode, session.id)
      }
    })
    run()
  }

  saveSession(session, messages, usageRows = [], options = {}) {
    const now = Date.now()
    const syncMeta = typeof options.syncMeta === 'string'
      ? options.syncMeta
      : (options.syncMeta ? JSON.stringify({ ...options.syncMeta, messageCount: messages.length }) : '')
    const insertSession = this.db.prepare(`
      INSERT INTO chat_sessions (id, source, source_session_id, title, cwd, model, project_id, link_mode,
        parent_id, agent_kind, agent_name, started_at, updated_at, message_count, file_path, file_size, file_mtime, indexed_at, parser_version, is_hub, sync_meta)
      VALUES (@id, @source, @sourceSessionId, @title, @cwd, @model, NULL, '', @parentId, @agentKind, @agentName,
        @startedAt, @updatedAt, @messageCount, @filePath, @fileSize, @fileMtime, @indexedAt, @parserVersion, @isHub, @syncMeta)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, cwd = excluded.cwd, model = excluded.model,
        parent_id = excluded.parent_id, agent_kind = excluded.agent_kind, agent_name = excluded.agent_name,
        started_at = excluded.started_at, updated_at = excluded.updated_at,
        message_count = excluded.message_count, file_path = excluded.file_path,
        file_size = excluded.file_size, file_mtime = excluded.file_mtime, indexed_at = excluded.indexed_at,
        parser_version = excluded.parser_version, is_hub = MAX(chat_sessions.is_hub, excluded.is_hub), sync_meta = excluded.sync_meta
    `)
    const insertMessage = this.db.prepare('INSERT INTO chat_messages (session_id, seq, role, content, created_at, tool_name, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const insertUsage = this.db.prepare('INSERT INTO token_usage (session_id, day, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const run = this.db.transaction(() => {
      insertSession.run({
        id: session.id,
        source: session.source,
        sourceSessionId: session.sourceSessionId,
        title: session.title,
        cwd: session.cwd,
        model: session.model,
        parentId: session.parentId || null,
        agentKind: session.agentKind || 'main',
        agentName: session.agentName || '',
        startedAt: session.startedAt,
        updatedAt: session.updatedAt,
        messageCount: messages.length,
        filePath: session.filePath,
        fileSize: session.fileSize,
        fileMtime: session.fileMtime,
        indexedAt: now,
        parserVersion: CHAT_PARSER_VERSION,
        isHub: session.isHub ? 1 : 0,
        syncMeta
      })
      this.db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(session.id)
      this.db.prepare('DELETE FROM token_usage WHERE session_id = ?').run(session.id)
      for (const row of usageRows) {
        insertUsage.run(session.id, row.day, row.model || '', row.input || 0, row.output || 0, row.cacheRead || 0, row.cacheWrite || 0)
      }
      messages.forEach((message, index) => {
        insertMessage.run(session.id, index, message.role, message.content.slice(0, MAX_MESSAGE_CHARS), message.createdAt || null, message.toolName || '', JSON.stringify(message.metadata || {}))
      })
    })
    run()
  }

  async indexKimi(file) {
    const stat = await fsp.stat(file)
    const relative = path.relative(this.kimiRoot, file).split(path.sep)
    const sessionFolder = relative[1] || path.basename(path.resolve(path.dirname(file), '../..'))
    const agentId = relative[3] || 'main'
    const sessionDir = path.resolve(path.dirname(file), '../..')
    const mainId = `kimi:${sessionFolder}`
    const guessedSub = agentId !== 'main'
    const guessedId = guessedSub ? `${mainId}:${agentId}` : mainId
    const existing = this.db.prepare('SELECT file_size, file_mtime, parser_version FROM chat_sessions WHERE id = ?').get(guessedId)
    const unchanged = existing && existing.file_size === stat.size && existing.file_mtime === Math.round(stat.mtimeMs) && existing.parser_version === CHAT_PARSER_VERSION
    if (unchanged) return false
    let state = {}
    try { state = JSON.parse(await fsp.readFile(path.join(sessionDir, 'state.json'), 'utf8')) } catch { state = {} }
    const workspace = this.workspaces[relative[0]]
    const cwd = state.cwd || workspace?.root || ''
    const isSub = agentId !== 'main' || state.agents?.[agentId]?.type === 'sub'
    const id = isSub ? `${mainId}:${agentId}` : mainId
    if (id !== guessedId) {
      const actual = this.db.prepare('SELECT file_size, file_mtime, parser_version FROM chat_sessions WHERE id = ?').get(id)
      if (actual && actual.file_size === stat.size && actual.file_mtime === Math.round(stat.mtimeMs) && actual.parser_version === CHAT_PARSER_VERSION) return false
    }
    const parentId = isSub ? mainId : null
    const agentInfo = state.agents?.[agentId] || {}
    const agentName = isSub ? String(agentInfo.labels?.profileName || agentId) : ''
    const mediaDir = path.join(sessionDir, 'media')
    const mediaEntries = await fsp.readdir(mediaDir, { withFileTypes: true }).catch(() => [])
    const mediaFiles = mediaEntries.filter(entry => entry.isFile()).map(entry => entry.name)

    const messages = []
    const usage = new Map()
    const toolCalls = new Map()
    let total = 0
    let startedAt = null
    let model = ''
    let currentTurnId = ''
    let maxTurnId = 0
    const removedTurns = new Set()
    const push = message => {
      if (message.metadata?.turnId && removedTurns.has(String(message.metadata.turnId))) return null
      if (!message.content && !message.metadata?.images?.length && !message.metadata?.attachments?.length && !message.metadata?.skills?.length) return null
      messages.push(message)
      total += message.content.length
      while (messages.length > MAX_MESSAGES || total > MAX_TOTAL_CHARS) {
        const removed = messages.shift()
        total -= removed.content.length
        if (removed.metadata?.toolCallId) toolCalls.delete(removed.metadata.toolCallId)
      }
      return message
    }
    await readLines(file, record => {
      if (record.type === 'metadata') startedAt = Number(record.created_at) || startedAt
      if (record.type === 'profile.bind' && !model) model = String(record.modelAlias || '')
      if (record.type === 'usage.record') {
        const at = Number(record.time) || 0
        if (at) {
          const tokens = record.usage || {}
          addUsage(usage, usageDay(at), String(record.model || model || ''), {
            input: tokens.inputOther,
            output: tokens.output,
            cacheRead: tokens.inputCacheRead,
            cacheWrite: tokens.inputCacheCreation
          })
        }
        return
      }
      if (record.type === 'turn.prompt') {
        currentTurnId = String(record.turnId || '')
        const numeric = Number(record.turnId) || 0
        if (numeric > maxTurnId) maxTurnId = numeric
      }
      if (record.type === 'context.undone') {
        const from = Number(record.fromTurnId) || 0
        if (from > 0 && maxTurnId >= from) {
          for (let turn = from; turn <= maxTurnId; turn += 1) removedTurns.add(String(turn))
          const kept = messages.filter(message => !removedTurns.has(String(message.metadata?.turnId || '')))
          messages.splice(0, messages.length, ...kept)
        }
        return
      }
      if (record.type === 'context.undo') return
      if (record.type === 'context.append_message') {
        const sourceMessage = record.message || {}
        const originKind = String(sourceMessage.origin?.kind || '')
        const skillTrigger = String(sourceMessage.origin?.trigger || '')
        const userSkill = (originKind === 'skill' || originKind === 'skill_activation') && (skillTrigger ? skillTrigger === 'user-slash' : originKind === 'skill')
        const skillName = userSkill
          ? String(sourceMessage.origin?.name || sourceMessage.origin?.skillName || '').trim()
          : ''
        const visibleUser = sourceMessage.role === 'user' && (originKind === 'user' || Boolean(skillName) || isSub && originKind === 'task')
        if (!visibleUser) return
        const images = imageParts(sourceMessage.content, mediaDir, mediaFiles)
        const attachments = wireAttachments(sourceMessage, images)
        const skills = skillName ? [{ id: skillName, name: skillName }] : []
        const content = skillName ? normalizeText(sourceMessage.origin?.args ?? sourceMessage.origin?.skillArgs ?? '') : wireUserText(sourceMessage, attachments)
        if (!content && !images.length && !attachments.length && !skills.length) return
        push({
          role: 'user',
          content,
          createdAt: Number(record.time || sourceMessage.time) || null,
          metadata: {
            turnId: currentTurnId,
            images,
            ...(attachments.length ? { attachments } : {}),
            ...(skills.length ? { skills } : {})
          }
        })
        return
      }
      if (record.type === 'context.apply_compaction') {
        const summary = normalizeText(record.summary || record.contextSummary || '')
        if (summary) {
          push({
            role: 'compaction',
            content: summary.slice(0, 12000),
            createdAt: Number(record.time) || null,
            metadata: {
              tokensBefore: Number(record.tokensBefore) || 0,
              tokensAfter: Number(record.tokensAfter) || 0,
              compactedCount: Number(record.compactedCount) || 0
            }
          })
        }
        return
      }
      if (record.type === 'turn.ended') {
        const error = record.error
        if (error || record.reason === 'failed') {
          const content = String(error?.message || '本轮对话失败')
          if (content) {
            push({
              role: 'error',
              content,
              createdAt: Number(record.time) || null,
              metadata: {
                turnId: String(record.turnId == null ? '' : record.turnId),
                code: String(error?.code || ''),
                providerCode: String(error?.provider_error_code || ''),
                retryable: Boolean(error?.retryable)
              }
            })
          }
        }
        return
      }
      if (record.type !== 'context.append_loop_event') return
      const event = record.event || {}
      if (event.type === 'content.part') {
        const part = event.part || {}
        const metadata = eventMetadata(event, record.time)
        if (part.type === 'text' && normalizeText(part.text)) {
          push({ role: 'assistant', content: normalizeText(part.text), createdAt: metadata.createdAt, metadata })
        } else if (part.type === 'think' && normalizeText(part.think)) {
          push({ role: 'reasoning', content: normalizeText(part.think), createdAt: metadata.createdAt, metadata })
        }
      } else if (event.type === 'tool.call') {
        const metadata = {
          ...eventMetadata(event, record.time),
          toolCallId: String(event.toolCallId || ''),
          display: event.display || null,
          status: 'running',
          result: ''
        }
        const message = push({
          role: 'tool',
          content: JSON.stringify(event.args ?? {}, null, 2).slice(0, 4000),
          toolName: String(event.name || 'tool'),
          createdAt: metadata.createdAt,
          metadata
        })
        if (message && metadata.toolCallId) toolCalls.set(metadata.toolCallId, message)
      } else if (event.type === 'tool.result') {
        const output = normalizeText(event.result?.output).slice(0, 8000)
        const toolCallId = String(event.toolCallId || '')
        const tool = toolCalls.get(toolCallId)
        if (tool) {
          tool.metadata = {
            ...tool.metadata,
            status: event.result?.isError ? 'error' : 'done',
            result: output,
            durationMs: Number(event.result?.durationMs) || tool.metadata.durationMs || 0
          }
        } else if (output) {
          push({ role: 'tool_result', content: output, createdAt: Number(record.time) || null, metadata: { toolCallId, status: event.result?.isError ? 'error' : 'done' } })
        }
      }
    })
    const title = isSub
      ? `${agentName} · ${agentId}`
      : String(state.title || '')
    this.saveSession({
      id,
      source: 'kimi',
      sourceSessionId: isSub ? `${sessionFolder}:${agentId}` : sessionFolder,
      title,
      cwd,
      model,
      parentId,
      agentKind: isSub ? 'sub' : 'main',
      agentName,
      startedAt: Number(state.createdAt) || startedAt || Math.round(stat.birthtimeMs) || null,
      updatedAt: Number(state.updatedAt) || Math.round(stat.mtimeMs),
      filePath: file,
      fileSize: stat.size,
      fileMtime: Math.round(stat.mtimeMs)
    }, messages, [...usage.values()])
    return true
  }

  async scan(options = {}) {
    while (this.scanPromise) {
      try { await this.scanPromise } catch { /* the next scan retries */ }
    }
    const promise = this.runScan(options)
    this.scanPromise = promise
    try {
      return await promise
    } finally {
      this.scanPromise = null
    }
  }

  async runScan(options = {}) {
    if (this.skipKimiScan) {
      this.refreshProjectLinks()
      const sessions = this.db.prepare('SELECT count(*) AS value FROM chat_sessions').get().value
      return { scanned: 0, updated: 0, sessions }
    }
    const force = Boolean(options.force)
    const full = force || !this.scannedOnce
    this.scannedOnce = true
    this.workspaces = this.loadWorkspaces()
    const kimiFiles = full
      ? await walk(this.kimiRoot, file => file.includes(`${path.sep}agents${path.sep}`) && file.endsWith('wire.jsonl'))
      : [...this.dirtyKimi]
    const titleFiles = full
      ? await walk(this.kimiRoot, file => file.endsWith(`${path.sep}state.json`))
      : [...this.dirtyTitles]
    if (full) {
      this.dirtyKimi.clear()
      this.dirtyTitles.clear()
    } else {
      for (const file of kimiFiles) this.dirtyKimi.delete(file)
      for (const file of titleFiles) this.dirtyTitles.delete(file)
    }
    let updated = 0
    for (const file of kimiFiles) {
      if (!fs.existsSync(file)) { updated += this.removeByFilePath(file); continue }
      try { if (await this.indexKimi(file)) updated += 1 } catch { /* skip unreadable session */ }
    }
    for (const file of titleFiles) {
      try { updated += this.updateKimiTitle(file) } catch { /* title is optional */ }
    }
    if (full) {
      const stale = this.db.prepare("SELECT id, file_path FROM chat_sessions WHERE parser_version = ? AND file_path != ''").all(CHAT_PARSER_VERSION)
      const remove = this.db.prepare('DELETE FROM chat_sessions WHERE id = ?')
      for (const row of stale) {
        if (!fs.existsSync(row.file_path)) { remove.run(row.id); updated += 1 }
      }
    }
    if (updated || full) this.refreshProjectLinks()
    try { this.importTokenMonitor() } catch { /* Token Monitor 数据可选 */ }
    try { this.importTokenMonitorArchive() } catch { /* Token Monitor 历史归档可选 */ }
    const sessions = this.db.prepare('SELECT count(*) AS value FROM chat_sessions').get().value
    const scanned = full ? kimiFiles.length : (this.lastScanned || sessions)
    if (full) this.lastScanned = scanned
    return { scanned, updated, sessions }
  }

  importTokenMonitor() {
    const file = path.join(os.homedir(), 'Library', 'Application Support', 'Token Monitor', 'session-usage-archive.sqlite')
    let monitorStat
    try { monitorStat = fs.statSync(file) } catch { return 0 }
    const monitorKey = `${monitorStat.mtimeMs}:${monitorStat.size}`
    if (this.tokenMonitorKey === monitorKey) return 0
    let source
    try { source = new Database(file, { readonly: true, fileMustExist: true }) } catch { return 0 }
    let entries = []
    try {
      entries = source.prepare('SELECT entry_json FROM sessions').all()
    } catch {
      return 0
    } finally {
      try { source.close() } catch { /* ignore */ }
    }
    const findSession = this.db.prepare("SELECT id, project_id FROM chat_sessions WHERE source = ? AND source_session_id = ? AND agent_kind = 'main' LIMIT 1")
    const upsert = this.db.prepare(`
      INSERT INTO token_usage_import (source, source_session_id, project_id, day, model, tokens)
      VALUES (@source, @sourceSessionId, @projectId, @day, @model, @tokens)
      ON CONFLICT(source, source_session_id, model) DO UPDATE SET
        project_id = excluded.project_id, day = excluded.day, tokens = excluded.tokens
    `)
    let count = 0
    const run = this.db.transaction(() => {
      this.db.prepare('DELETE FROM token_usage_import').run()
      for (const row of entries) {
        let entry
        try { entry = JSON.parse(row.entry_json) } catch { continue }
        const client = String(entry.client || '')
        if (client !== 'kimi' && client !== 'codex') continue
        const period = entry.periods?.allTime || {}
        const total = Number(period.totalTokens) || 0
        if (!total) continue
        let sourceSessionId = String(entry.nativeSessionId || period.sessionId || entry.sessionId || '')
        if (sourceSessionId.startsWith('rollout-')) sourceSessionId = sourceSessionId.split('-').slice(-5).join('-')
        if (!sourceSessionId) continue
        const matched = findSession.get(client, sourceSessionId)
        const projectId = matched?.project_id || this.findProjectByName(String(period.projectLabel || entry.projectLabel || ''))
        if (!projectId) continue
        const lastUsed = Date.parse(period.lastUsedAt || period.startedAt || entry.capturedAt || '') || 0
        if (!lastUsed) continue
        const day = usageDay(lastUsed)
        const models = period.models && typeof period.models === 'object' ? period.models : null
        const modelRows = models && Object.keys(models).length ? Object.entries(models) : [['', total]]
        for (const [model, value] of modelRows) {
          const tokens = Math.max(0, Math.round(Number(value) || 0))
          if (!tokens) continue
          upsert.run({ source: client, sourceSessionId, projectId, day, model: String(model || ''), tokens })
        }
        count += 1
      }
    })
    run()
    this.tokenMonitorKey = monitorKey
    return count
  }

  importTokenMonitorArchive() {
    const result = importTokenMonitorArchive(this.db, {
      home: this.home,
      dataDir: this.userDataDir,
      previousSignature: this.tokenMonitorArchiveKey
    })
    if (result?.signature) this.tokenMonitorArchiveKey = result.signature
    return result
  }

  todayTokenTotal() {
    const day = usageDay(Date.now())
    const excludeKimi = this.excludeKimiUsage ? " AND s.source != 'kimi'" : ''
    const excludeKimiImported = this.excludeKimiUsage ? " AND i.source != 'kimi'" : ''
    const native = this.db.prepare(`
      SELECT COALESCE(SUM(u.input_tokens + u.output_tokens + u.cache_read_tokens + u.cache_write_tokens), 0) AS total
      FROM token_usage u JOIN chat_sessions s ON s.id = u.session_id
      WHERE s.parser_version = ? AND s.project_id IS NOT NULL AND u.day = ?${excludeKimi}`).get(CHAT_PARSER_VERSION, day).total
    const imported = this.db.prepare(`
      SELECT COALESCE(SUM(i.tokens), 0) AS total
      FROM token_usage_import i
      LEFT JOIN chat_sessions s ON s.source = i.source AND s.source_session_id = i.source_session_id AND s.agent_kind = 'main'
      WHERE i.project_id IS NOT NULL AND i.day = ?
        AND (s.id IS NULL OR NOT EXISTS (SELECT 1 FROM token_usage u WHERE u.session_id = s.id))${excludeKimiImported}`).get(day).total
    return Math.max(0, Number(native) || 0) + Math.max(0, Number(imported) || 0)
  }

  tokenUsage(projectId) {
    const pid = Number(projectId) || 0
    const globalScope = pid <= 0
    const excludeKimi = this.excludeKimiUsage ? " AND s.source != 'kimi'" : ''
    const excludeKimiImported = this.excludeKimiUsage ? " AND i.source != 'kimi'" : ''
    const native = globalScope
      ? this.db.prepare(`
        SELECT u.day AS day, u.model AS model,
          SUM(u.input_tokens) AS input, SUM(u.output_tokens) AS output,
          SUM(u.cache_read_tokens) AS cacheRead, SUM(u.cache_write_tokens) AS cacheWrite
        FROM token_usage u JOIN chat_sessions s ON s.id = u.session_id
        WHERE s.is_hub = 1 AND s.parser_version = ?${excludeKimi}
        GROUP BY u.day, u.model`).all(CHAT_PARSER_VERSION)
      : this.db.prepare(`
        SELECT u.day AS day, u.model AS model,
          SUM(u.input_tokens) AS input, SUM(u.output_tokens) AS output,
          SUM(u.cache_read_tokens) AS cacheRead, SUM(u.cache_write_tokens) AS cacheWrite
        FROM token_usage u JOIN chat_sessions s ON s.id = u.session_id
        WHERE s.project_id = ? AND s.parser_version = ?${excludeKimi}
        GROUP BY u.day, u.model`).all(pid, CHAT_PARSER_VERSION)
    const imported = globalScope
      ? this.db.prepare(`
        SELECT i.day AS day, i.model AS model, SUM(i.tokens) AS tokens
        FROM token_usage_import i
        LEFT JOIN chat_sessions s ON s.source = i.source AND s.source_session_id = i.source_session_id AND s.agent_kind = 'main'
        WHERE s.is_hub = 1 AND (s.id IS NULL OR NOT EXISTS (SELECT 1 FROM token_usage u WHERE u.session_id = s.id))${excludeKimiImported}
        GROUP BY i.day, i.model`).all()
      : this.db.prepare(`
        SELECT i.day AS day, i.model AS model, SUM(i.tokens) AS tokens
        FROM token_usage_import i
        LEFT JOIN chat_sessions s ON s.source = i.source AND s.source_session_id = i.source_session_id AND s.agent_kind = 'main'
        WHERE i.project_id = ? AND (s.id IS NULL OR NOT EXISTS (SELECT 1 FROM token_usage u WHERE u.session_id = s.id))${excludeKimiImported}
        GROUP BY i.day, i.model`).all(pid)
    const models = new Map()
    const days = new Map()
    const add = (model, day, tokens) => {
      const value = Math.max(0, Number(tokens) || 0)
      if (!value || !day) return
      models.set(model, (models.get(model) || 0) + value)
      days.set(day, (days.get(day) || 0) + value)
    }
    for (const row of native) add(row.model, row.day, (Number(row.input) || 0) + (Number(row.output) || 0) + (Number(row.cacheRead) || 0) + (Number(row.cacheWrite) || 0))
    let importedTotal = 0
    for (const row of imported) { importedTotal += Math.max(0, Number(row.tokens) || 0); add(row.model, row.day, row.tokens) }
    const total = [...models.values()].reduce((sum, value) => sum + value, 0)
    const dayRows = [...days.entries()].map(([day, tokens]) => ({ day, tokens })).sort((a, b) => a.day.localeCompare(b.day))
    return {
      total,
      importedTotal,
      today: days.get(usageDay(Date.now())) || 0,
      activeDays: dayRows.length,
      peak: dayRows.reduce((max, row) => Math.max(max, row.tokens), 0),
      models: [...models.entries()].map(([model, tokens]) => ({ model, tokens, share: total ? tokens / total : 0 })).sort((a, b) => b.tokens - a.tokens),
      days: dayRows
    }
  }

  listSessions(projectId, query = '') {
    if (Number(projectId) <= 0) return this.listAllSessions(query)
    const needle = normalizeText(query)
    const search = needle ? `AND (instr(lower(${CHAT_TITLE}), lower(@needle)) > 0 OR EXISTS (
      SELECT 1 FROM chat_messages m WHERE m.session_id = chat_sessions.id AND m.role IN ('user', 'assistant')
        AND instr(lower(m.content), lower(@needle)) > 0
    ))` : ''
    return this.db.prepare(`SELECT id, source, source_session_id, ${CHAT_TITLE} AS title, emoji, cwd, model, parent_id, agent_kind, agent_name,
        started_at, updated_at, message_count, is_pinned, is_archived
      FROM chat_sessions WHERE project_id = @projectId AND parser_version = @parserVersion
        AND COALESCE(is_hub, 0) = 0
        AND (source != 'kimi' OR agent_kind != 'main' OR COALESCE(NULLIF(custom_title, ''), title) != '') ${search}
      ORDER BY is_pinned DESC, COALESCE(updated_at, 0) DESC, id ASC`).all({ projectId, parserVersion: CHAT_PARSER_VERSION, needle })
  }

  // 主页 AI 对话（大总管）只列大总管自己的会话（is_hub = 1），不列也不读取其他项目会话。
  listAllSessions(query = '') {
    const needle = normalizeText(query)
    const search = needle ? `AND (instr(lower(${CHAT_TITLE}), lower(@needle)) > 0 OR EXISTS (
      SELECT 1 FROM chat_messages m WHERE m.session_id = chat_sessions.id AND m.role IN ('user', 'assistant')
        AND instr(lower(m.content), lower(@needle)) > 0
    ))` : ''
    return this.db.prepare(`SELECT id, project_id, source, source_session_id, ${CHAT_TITLE} AS title, emoji, cwd, model, parent_id, agent_kind, agent_name,
        started_at, updated_at, message_count, is_pinned, is_archived, COALESCE(is_hub, 0) AS is_hub,
        (SELECT name FROM projects p WHERE p.id = chat_sessions.project_id) AS project_name
      FROM chat_sessions WHERE parser_version = @parserVersion AND COALESCE(is_hub, 0) = 1
        AND (source != 'kimi' OR agent_kind != 'main' OR COALESCE(NULLIF(custom_title, ''), title) != '') ${search}
      ORDER BY is_pinned DESC, COALESCE(updated_at, 0) DESC, id ASC`).all({ parserVersion: CHAT_PARSER_VERSION, needle })
  }

  // 消息正文搜索交给 worker 线程预扫描（返回匹配的 session id），主进程只做标题匹配和合并排序；
  // contentIds 为空数组时退化为仅标题匹配（内容搜索还在进行/被取消）。
  listSessionsWithContentIds(projectId, query = '', contentIds = []) {
    const needle = normalizeText(query)
    if (!needle) return this.listSessions(projectId, '')
    const ids = (Array.isArray(contentIds) ? contentIds : []).filter(id => typeof id === 'string' && id).slice(0, 500)
    const contentClause = ids.length ? ` OR id IN (${ids.map(() => '?').join(', ')})` : ''
    const globalScope = Number(projectId) <= 0
    const scopeWhere = globalScope ? 'parser_version = ? AND COALESCE(is_hub, 0) = 1' : 'project_id = ? AND parser_version = ?'
    const hubFilter = globalScope ? '' : 'AND COALESCE(is_hub, 0) = 0'
    const extraSelect = globalScope
      ? ', COALESCE(is_hub, 0) AS is_hub, (SELECT name FROM projects p WHERE p.id = chat_sessions.project_id) AS project_name'
      : ', COALESCE(is_hub, 0) AS is_hub'
    const params = globalScope ? [CHAT_PARSER_VERSION, needle, ...ids] : [projectId, CHAT_PARSER_VERSION, needle, ...ids]
    return this.db.prepare(`SELECT id, project_id, source, source_session_id, ${CHAT_TITLE} AS title, emoji, cwd, model, parent_id, agent_kind, agent_name,
        started_at, updated_at, message_count, is_pinned, is_archived${extraSelect}
      FROM chat_sessions WHERE ${scopeWhere}
        ${hubFilter}
        AND (source != 'kimi' OR agent_kind != 'main' OR COALESCE(NULLIF(custom_title, ''), title) != '')
        AND (instr(lower(${CHAT_TITLE}), lower(?)) > 0${contentClause})
      ORDER BY is_pinned DESC, COALESCE(updated_at, 0) DESC, id ASC`).all(...params)
  }

  recentSessions(limit = 6) {
    const count = Math.max(1, Math.min(12, Number(limit) || 6))
    return this.db.prepare(`SELECT s.id, s.project_id, s.source, s.source_session_id, COALESCE(NULLIF(s.custom_title, ''), s.title) AS title, s.emoji,
        COALESCE(s.updated_at, s.started_at, 0) AS updated_at, p.name AS project_name
      FROM chat_sessions s JOIN projects p ON p.id = s.project_id
      WHERE s.parser_version = @parserVersion AND COALESCE(s.is_archived, 0) = 0
        AND (s.source != 'kimi' OR s.agent_kind != 'main' OR COALESCE(NULLIF(s.custom_title, ''), s.title) != '')
        AND (s.parent_id IS NULL OR s.parent_id = '')
      ORDER BY updated_at DESC, s.id DESC LIMIT @count`).all({ parserVersion: CHAT_PARSER_VERSION, count })
  }

  isHubSession(sourceSessionId) {
    const value = String(sourceSessionId || '')
    if (!value) return false
    const escaped = value.replace(/[\\%_]/g, '\\$&')
    const row = this.db.prepare("SELECT COALESCE(is_hub, 0) AS is_hub FROM chat_sessions WHERE source IN ('kimi', 'opencode') AND (source_session_id = ? OR source_session_id LIKE ? ESCAPE '\\') ORDER BY is_hub DESC LIMIT 1")
      .get(value, `${escaped}:%`)
    return Boolean(row?.is_hub)
  }

  projectForSource(sourceSessionId) {
    const value = String(sourceSessionId || '')
    const escaped = value.replace(/[\\%_]/g, '\\$&')
    const row = this.db.prepare("SELECT project_id FROM chat_sessions WHERE source IN ('kimi', 'opencode') AND (source_session_id = ? OR source_session_id LIKE ? ESCAPE '\\') AND project_id IS NOT NULL LIMIT 1")
      .get(value, `${escaped}:%`)
    return row?.project_id || null
  }

  // 旧版 compaction 元数据修复（commit 8fde7e4）：只应作为一次性迁移执行。
  // 逐会话扫描大对话的 chat_messages 在冷缓存下可达数秒，曾导致进入 AI 对话时主进程卡死。
  legacyCompactionChecked() {
    if (this.legacyCompactionClean !== null) return this.legacyCompactionClean
    try {
      this.legacyCompactionClean = Boolean(this.db.prepare("SELECT 1 FROM chat_meta WHERE key = 'chat_compaction_metadata_v2'").get())
    } catch {
      this.legacyCompactionClean = false
    }
    return this.legacyCompactionClean
  }

  hasLegacyCompaction(sessionId) {
    if (this.legacyCompactionChecked()) return false
    if (this.legacyCompactionCache.has(sessionId)) return this.legacyCompactionCache.get(sessionId)
    let hit = false
    try {
      hit = Boolean(this.db.prepare("SELECT 1 AS hit FROM chat_messages WHERE session_id = ? AND role = 'compaction' AND (metadata_json NOT LIKE ? OR metadata_json NOT LIKE ?) LIMIT 1").get(sessionId, '%"compactionReason"%', '%"tokensBasis":2%'))
    } catch {
      hit = false
    }
    this.legacyCompactionCache.set(sessionId, hit)
    return hit
  }

  forgetLegacyCompaction(sessionId) {
    this.legacyCompactionCache.delete(sessionId)
  }

  markLegacyCompactionClean() {
    this.legacyCompactionCache.clear()
    this.legacyCompactionClean = true
    try {
      this.db.prepare("INSERT INTO chat_meta (key, value) VALUES ('chat_compaction_metadata_v2', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(new Date().toISOString())
    } catch { /* chat_meta 不可用时只保留内存标记 */ }
  }

  needsOpenCodeSync(sourceId, updatedAt) {
    const id = `opencode:${String(sourceId || '')}`
    const row = this.db.prepare('SELECT updated_at, parser_version, sync_meta FROM chat_sessions WHERE id = ?').get(id)
    if (!row) return true
    if (Number(row.parser_version || 0) !== CHAT_PARSER_VERSION) return true
    let meta = null
    try { meta = row.sync_meta ? JSON.parse(row.sync_meta) : null } catch { meta = null }
    // 新版断点（kernelUpdatedAt）单独记录 OpenCode time.updated 做远端变更检测；
    // row.updated_at 是最后一条对话消息时间（activity_at），不与会被权限/模型/metadata 变更刷新的 time.updated 混比。
    const storedKernelMs = Number(meta?.kernelUpdatedAt || 0)
    if (storedKernelMs) {
      if (storedKernelMs !== Number(updatedAt || 0)) return true
    } else if (Number(row.updated_at || 0) !== Number(updatedAt || 0)) {
      return true
    }
    if (this.hasLegacyCompaction(id)) return true
    return Boolean(meta?.rawId && (Number(meta.v || 0) !== OPENCODE_SYNC_VERSION || !storedKernelMs))
  }

  // 旧同步路径（没有断点 / sync_meta 为空）写入的本地会话可能留着重复追加的消息：
  // 这些会话 updated_at 与内核一致，needsOpenCodeSync 不会触发，额外要求全量重写一次。
  // 只针对自动归属（link_mode 为空或 cwd）的会话；manual / imported 是迁移/导入数据，不动。
  needsOpenCodeHeal(sourceId) {
    const id = `opencode:${String(sourceId || '')}`
    const row = this.db.prepare('SELECT link_mode, sync_meta, message_count FROM chat_sessions WHERE id = ?').get(id)
    if (!row) return false
    if (row.link_mode === 'manual' || row.link_mode === 'imported') return false
    if (row.sync_meta) return false
    return Number(row.message_count || 0) > 0
  }

  upsertOpenCodeSession(session, messages = [], usageRows = [], options = {}) {
    const sourceId = String(session?.id || '')
    if (!sourceId) return 0
    const id = `opencode:${sourceId}`
    const startedAt = Date.parse(String(session.created_at || '')) || Date.now()
    const updatedAt = Date.parse(String(session.activity_at || '')) || Date.parse(String(session.updated_at || '')) || startedAt
    const list = Array.isArray(messages) ? messages : []
    const usage = Array.isArray(usageRows) ? usageRows : []
    const isHub = session?.metadata?.bongproject?.hub || session?.isHub ? 1 : 0
    if (options.append) {
      this.appendOpenCodeMessages({
        id,
        sourceId,
        title: String(session.title || '未命名对话'),
        cwd: String(session.cwd || ''),
        model: String(session.model || ''),
        startedAt,
        updatedAt,
        archived: session.archived ? 1 : 0,
        isHub
      }, list, usage, options.syncMeta || null, options.compactionCandidates || [])
      return 1
    }
    this.saveSession({
      id,
      source: 'opencode',
      sourceSessionId: sourceId,
      title: String(session.title || '未命名对话'),
      cwd: String(session.cwd || ''),
      model: String(session.model || ''),
      parentId: null,
      agentKind: 'main',
      agentName: '',
      startedAt,
      updatedAt,
      filePath: '',
      fileSize: 0,
      fileMtime: 0,
      isHub
    }, list, usage, { syncMeta: options.syncMeta || null })
    this.db.prepare('UPDATE chat_sessions SET is_archived = ? WHERE id = ?').run(session.archived ? 1 : 0, id)
    if (Array.isArray(options.compactionCandidates) && options.compactionCandidates.length) {
      this.resolvePendingCompactionTokens(id, options.compactionCandidates)
    }
    return 1
  }

  // 增量同步断点（仅 opencode 会话使用）。返回 null 表示没有可用断点/索引过期，应走全量同步。
  openCodeSyncState(sourceId) {
    const id = `opencode:${String(sourceId || '')}`
    const row = this.db.prepare('SELECT id, parser_version, sync_meta FROM chat_sessions WHERE id = ?').get(id)
    if (!row) return null
    if (Number(row.parser_version || 0) !== CHAT_PARSER_VERSION) return null
    if (!row.sync_meta) return null
    try {
      const meta = JSON.parse(row.sync_meta)
      if (!meta?.rawId) return null
      if (Number(meta.v || 0) !== OPENCODE_SYNC_VERSION) return null
      const count = Number(this.db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ?').get(id)?.n) || 0
      if (Number(meta.messageCount) !== count) return null
      return meta
    } catch { return null }
  }

  appendOpenCodeMessages(session, messages = [], usageRows = [], syncMeta = null, compactionCandidates = []) {
    const now = Date.now()
    const run = this.db.transaction(() => {
      const current = this.db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ?').get(session.id)?.n || 0
      const meta = syncMeta ? JSON.stringify({ ...syncMeta, messageCount: Number(current) + messages.length }) : ''
      const existing = this.db.prepare('SELECT COALESCE(MAX(seq), -1) AS seq FROM chat_messages WHERE session_id = ?').get(session.id)?.seq ?? -1
      const insertMessage = this.db.prepare('INSERT INTO chat_messages (session_id, seq, role, content, created_at, tool_name, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      messages.forEach((message, index) => {
        insertMessage.run(session.id, existing + 1 + index, message.role, String(message.content ?? '').slice(0, MAX_MESSAGE_CHARS), message.createdAt || null, message.toolName || '', JSON.stringify(message.metadata || {}))
      })
      this.resolvePendingCompactionTokens(session.id, compactionCandidates)
      if (messages.length) {
        const upsertUsage = this.db.prepare(`INSERT INTO token_usage (session_id, day, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (session_id, day, model) DO UPDATE SET
            input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens,
            cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens, cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens`)
        for (const row of usageRows || []) {
          upsertUsage.run(session.id, row.day, row.model || '', row.input || 0, row.output || 0, row.cacheRead || 0, row.cacheWrite || 0)
        }
      }
      this.db.prepare(`UPDATE chat_sessions SET title = ?, cwd = ?, model = ?, started_at = ?, updated_at = ?, message_count = ?,
          is_archived = ?, indexed_at = ?, parser_version = ?, is_hub = MAX(is_hub, ?), sync_meta = ? WHERE id = ?`)
        .run(session.title, session.cwd, session.model, session.startedAt, session.updatedAt, Number(current) + messages.length,
          session.archived ? 1 : 0, now, CHAT_PARSER_VERSION, Number(session.isHub) || 0, meta, session.id)
    })
    run()
  }

  // 压缩刚同步落库时下一步 assistant 可能还没完成（只有摘要 token，没有真实压缩后上下文）。
  // 后续增量同步拿到该压缩之后的 assistant prompt tokens 时原地补写 tokensAfter / tokensAfterReal，不增删行。
  resolvePendingCompactionTokens(sessionId, candidates = []) {
    const sorted = (Array.isArray(candidates) ? candidates : [])
      .map(c => ({ at: Number(c?.at) || 0, tokens: Number(c?.tokens) || 0 }))
      .filter(c => c.at > 0 && c.tokens > 0)
      .sort((a, b) => a.at - b.at)
    if (!sorted.length) return 0
    const rows = this.db.prepare("SELECT seq, created_at, metadata_json FROM chat_messages WHERE session_id = ? AND role = 'compaction'").all(sessionId)
    if (!rows.length) return 0
    const update = this.db.prepare('UPDATE chat_messages SET metadata_json = ? WHERE session_id = ? AND seq = ?')
    let updated = 0
    for (const row of rows) {
      let meta = null
      try { meta = JSON.parse(row.metadata_json || '{}') } catch { meta = {} }
      if (meta.tokensAfterReal) continue
      const at = Number(row.created_at) || 0
      const hit = sorted.find(c => c.at > at)
      if (!hit) continue
      meta.tokensAfter = hit.tokens
      meta.tokensAfterReal = true
      update.run(JSON.stringify(meta), sessionId, row.seq)
      updated += 1
    }
    return updated
  }

  pruneOpenCodeSessions(validSourceIds) {
    const valid = validSourceIds instanceof Set ? validSourceIds : new Set(validSourceIds || [])
    const rows = this.db.prepare("SELECT id, source_session_id FROM chat_sessions WHERE source = 'opencode' AND link_mode NOT IN ('manual', 'imported')").all()
    let removed = 0
    for (const row of rows) {
      if (valid.has(String(row.source_session_id || ''))) continue
      this.db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(row.id)
      removed += 1
    }
    return removed
  }

  getSourceSession(projectId, sessionId) {
    return this.db.prepare('SELECT id, project_id, source, source_session_id, agent_kind FROM chat_sessions WHERE id = ? AND (? = 0 OR project_id = ?)')
      .get(String(sessionId || ''), Number(projectId) || 0, Number(projectId) || 0) || null
  }

  getSession(projectId, sessionId, options = {}) {
    const session = this.db.prepare('SELECT * FROM chat_sessions WHERE id = ? AND (? = 0 OR project_id = ?) AND parser_version = ?')
      .get(String(sessionId), Number(projectId) || 0, Number(projectId) || 0, CHAT_PARSER_VERSION)
    if (!session) throw new Error('没有找到这条对话，请刷新会话索引')
    const requested = Number(options.limit) || 0
    const limit = requested > 0 ? Math.min(5000, requested) : 0
    if (!limit) {
      const messages = this.db.prepare('SELECT seq, role, content, created_at, tool_name, metadata_json FROM chat_messages WHERE session_id = ? ORDER BY seq').all(session.id)
        .map(({ metadata_json, ...message }) => ({ ...message, metadata: parseMetadata(metadata_json) }))
      return { ...session, title: session.custom_title || session.title, messages }
    }
    // 大对话只取尾部 N 条（1.4 万条消息 ~35MB IPC，切换会话会卡 1s 以上）；更早的由 chat:sessionBefore 按需加载。
    const total = Number(this.db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE session_id = ?').get(session.id)?.count) || 0
    const messages = this.db.prepare('SELECT seq, role, content, created_at, tool_name, metadata_json FROM chat_messages WHERE session_id = ? ORDER BY seq DESC LIMIT ?').all(session.id, limit)
      .reverse()
      .map(({ metadata_json, ...message }) => ({ ...message, metadata: parseMetadata(metadata_json) }))
    return { ...session, title: session.custom_title || session.title, messages, total_messages: total, hidden_earlier: Math.max(0, total - messages.length) }
  }

  getSessionBefore(projectId, sessionId, beforeSeq, limit = 600) {
    const session = this.db.prepare('SELECT id FROM chat_sessions WHERE id = ? AND (? = 0 OR project_id = ?) AND parser_version = ?')
      .get(String(sessionId), Number(projectId) || 0, Number(projectId) || 0, CHAT_PARSER_VERSION)
    if (!session) throw new Error('没有找到这条对话，请刷新会话索引')
    const before = Number(beforeSeq)
    if (!Number.isFinite(before)) return { messages: [], hidden_earlier: 0 }
    const count = Math.max(1, Math.min(2000, Number(limit) || 600))
    const rows = this.db.prepare('SELECT seq, role, content, created_at, tool_name, metadata_json FROM chat_messages WHERE session_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?').all(session.id, before, count)
      .reverse()
      .map(({ metadata_json, ...message }) => ({ ...message, metadata: parseMetadata(metadata_json) }))
    const remaining = Number(this.db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE session_id = ? AND seq < ?').get(session.id, rows.length ? rows[0].seq : before)?.count) || 0
    return { messages: rows, hidden_earlier: remaining }
  }

  cascadeArchive(projectId, ids, archived) {
    if (!ids.length) return
    const pid = Number(projectId) || 0
    const placeholders = ids.map((_, index) => `@id${index}`).join(', ')
    const params = { projectId: pid, parserVersion: CHAT_PARSER_VERSION, archived }
    ids.forEach((id, index) => { params[`id${index}`] = id })
    this.db.prepare(`WITH RECURSIVE subtree(id) AS (
        SELECT id FROM chat_sessions
        WHERE (@projectId = 0 OR project_id = @projectId) AND parser_version = @parserVersion AND id IN (${placeholders})
        UNION ALL
        SELECT child.id FROM chat_sessions child
        JOIN subtree parent ON child.parent_id = parent.id
        WHERE (@projectId = 0 OR child.project_id = @projectId) AND child.parser_version = @parserVersion
      )
      UPDATE chat_sessions SET is_archived = @archived
      WHERE id IN (SELECT id FROM subtree)`).run(params)
  }

  updateSession(projectId, sessionId, changes) {
    const values = normalizeSessionChanges(changes)
    const pid = Number(projectId) || 0
    return this.db.transaction(() => {
      const updated = this.db.prepare(`UPDATE chat_sessions SET
          custom_title = COALESCE(@title, custom_title),
          emoji = COALESCE(@emoji, emoji),
          is_pinned = COALESCE(@pinned, is_pinned),
          is_archived = COALESCE(@archived, is_archived)
        WHERE id = @id AND (@projectId = 0 OR project_id = @projectId) AND parser_version = @parserVersion
        RETURNING id, ${CHAT_TITLE} AS title, emoji, is_pinned, is_archived`).get({
        id: String(sessionId), projectId: pid, parserVersion: CHAT_PARSER_VERSION, ...values
      })
      if (!updated) throw new Error('没有找到这条对话')
      if (values.archived != null) this.cascadeArchive(projectId, [String(sessionId)], values.archived)
      return updated
    })()
  }

  applyRemoteSession(projectId, remote) {
    const sourceId = String(remote?.id || '')
    if (!sourceId) return null
    const pid = Number(projectId) || 0
    const row = this.db.prepare("SELECT id, source FROM chat_sessions WHERE (? = 0 OR project_id = ?) AND source IN ('kimi', 'opencode') AND source_session_id = ?")
      .get(pid, pid, sourceId)
    if (!row) return null
    const title = String(remote.title || '').trim()
    const updatedAt = Date.parse(String(remote.updated_at || '')) || Date.now()
    const archived = remote.archived ? 1 : 0
    // OpenCode 会话的 updated_at 用作文本同步标记，这里不能提前覆盖，否则后续 sync 会跳过新消息。
    if (row.source === 'opencode') {
      this.db.prepare(`UPDATE chat_sessions SET
          title = COALESCE(NULLIF(@title, ''), title),
          is_archived = @archived
        WHERE id = @id`).run({ id: row.id, title, archived })
    } else {
      this.db.prepare('UPDATE chat_sessions SET custom_title = NULL WHERE id = ? AND custom_title IS NOT NULL AND custom_title = title').run(row.id)
      this.db.prepare(`UPDATE chat_sessions SET
          title = COALESCE(NULLIF(@title, ''), title),
          updated_at = @updatedAt,
          is_archived = @archived
        WHERE id = @id`).run({ id: row.id, title, updatedAt, archived })
    }
    return row.id
  }

  applyRemoteSessionBySource(remote) {
    const sourceId = String(remote?.id || '')
    if (!sourceId) return 0
    const title = String(remote.title || '').trim()
    const updatedAt = Date.parse(String(remote.updated_at || '')) || Date.now()
    const archived = remote.archived ? 1 : 0
    this.db.prepare(`UPDATE chat_sessions SET custom_title = NULL
      WHERE source = 'kimi' AND source_session_id = @sourceId AND custom_title IS NOT NULL AND custom_title = title`).run({ sourceId })
    return this.db.prepare(`UPDATE chat_sessions SET
        title = COALESCE(NULLIF(@title, ''), title),
        updated_at = @updatedAt,
        is_archived = @archived
      WHERE source = 'kimi' AND source_session_id = @sourceId`).run({ sourceId, title, updatedAt, archived }).changes
  }

  validateChanges(changes) {
    return normalizeSessionChanges(changes)
  }

  removeBySourceSessionId(projectId, sourceId) {
    const value = String(sourceId || '')
    if (!value) return 0
    const pid = Number(projectId) || 0
    const escaped = value.replace(/[\\%_]/g, '\\$&')
    return this.db.prepare(`DELETE FROM chat_sessions
      WHERE (? = 0 OR project_id = ?) AND source IN ('kimi', 'opencode') AND (source_session_id = ? OR source_session_id LIKE ? ESCAPE '\\')`)
      .run(pid, pid, value, `${escaped}:%`).changes
  }

  removeSession(projectId, sessionId) {
    const pid = Number(projectId) || 0
    return this.db.prepare("DELETE FROM chat_sessions WHERE (? = 0 OR project_id = ?) AND id = ?").run(pid, pid, String(sessionId || '')).changes
  }

  updateSessions(projectId, sessionIds, changes) {
    if (!Array.isArray(sessionIds)) throw new Error('请选择要更新的对话')
    const ids = [...new Set(sessionIds.map(id => String(id).trim()).filter(Boolean))]
    if (!ids.length) throw new Error('请选择要更新的对话')
    if (ids.length > MAX_SELECTED_SESSIONS) throw new Error(`一次最多更新 ${MAX_SELECTED_SESSIONS} 条对话`)
    const values = normalizeSessionChanges(changes)
    const pid = Number(projectId) || 0
    const placeholders = ids.map((_, index) => `@id${index}`).join(', ')
    const params = { projectId: pid, parserVersion: CHAT_PARSER_VERSION, ...values }
    ids.forEach((id, index) => { params[`id${index}`] = id })
    return this.db.transaction(() => {
      const found = this.db.prepare(`SELECT count(*) AS total FROM chat_sessions
        WHERE (@projectId = 0 OR project_id = @projectId) AND parser_version = @parserVersion AND id IN (${placeholders})`).get(params).total
      if (found !== ids.length) throw new Error('没有找到这些对话')
      const rows = this.db.prepare(`UPDATE chat_sessions SET
          custom_title = COALESCE(@title, custom_title),
          emoji = COALESCE(@emoji, emoji),
          is_pinned = COALESCE(@pinned, is_pinned),
          is_archived = COALESCE(@archived, is_archived)
        WHERE (@projectId = 0 OR project_id = @projectId) AND parser_version = @parserVersion AND id IN (${placeholders})
        RETURNING id, ${CHAT_TITLE} AS title, emoji, is_pinned, is_archived`).all(params)
      if (values.archived != null) this.cascadeArchive(projectId, ids, values.archived)
      return rows
    })()
  }
}

module.exports = { ChatService, CHAT_PARSER_VERSION }
