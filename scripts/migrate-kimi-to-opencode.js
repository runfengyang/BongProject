#!/usr/bin/env electron
// 一次性迁移：把 BongProject 中「已完成 / 探索中 / 进行中」项目关联的 Kimi 对话导入 OpenCode 2。
// 用法：ELECTRON_RUN_AS_NODE=1 electron scripts/migrate-kimi-to-opencode.js --apply [--only <sessionId>] [--profile <dir>] [--no-local-db] [--replace]
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const crypto = require('node:crypto')
const Database = require('better-sqlite3')
const { KimiLiveService } = require('../electron/services/kimi-live-service')
const { OpenCodeKernelService } = require('../electron/services/opencode-kernel-service')
const { OpenCodeUpdater } = require('../electron/services/opencode-updater')
const { DatabaseService } = require('../electron/services/database-service')
const { ChatService } = require('../electron/services/chat-service')

const TARGET_STATUSES = ['已完成', '探索中', '进行中']
const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const MAX_FILE_BYTES = 6 * 1024 * 1024
const MAX_TOOL_OUTPUT = 12000
const MAX_TOOL_INPUT = 8000
const MAX_TEXT = 60000
const MAX_REASONING = 12000
const MAX_SUMMARY = 20000

const args = process.argv.slice(2)
const flag = name => args.includes(name)
const option = name => {
  const index = args.indexOf(name)
  return index >= 0 ? String(args[index + 1] || '') : ''
}
const APPLY = flag('--apply')
const REPLACE = flag('--replace')
const NO_LOCAL_DB = flag('--no-local-db')
const ONLY = option('--only')
const PROFILE_OVERRIDE = option('--profile')
const CACHE_DIR = option('--cache') || path.join(os.tmpdir(), 'kimi-opencode-migration-cache')

const HOME = os.homedir()
const USER_DATA = path.join(HOME, 'Library', 'Application Support', 'BongProject')
const DB_PATH = path.join(USER_DATA, 'database.db')
const PROFILE_DIR = PROFILE_OVERRIDE || path.join(USER_DATA, 'opencode-kernel')
const OPENCODE_DB_PATH = path.join(PROFILE_DIR, 'data', 'opencode', 'opencode.db')
const REPORT_PATH = path.join(USER_DATA, 'kimi-opencode-migration.json')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function log(...parts) {
  console.log(`[migrate ${new Date().toISOString().slice(11, 19)}]`, ...parts)
}

function ms(value, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.trunc(value)
  if (!value) return fallback
  const parsed = Date.parse(String(value))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function truncate(text, limit) {
  const value = String(text ?? '')
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n… (truncated ${value.length - limit} chars)`
}

function openCodeSessionId(kimiSessionId) {
  const hex = crypto.createHash('sha1').update(`kimi:${kimiSessionId}`).digest('hex').slice(0, 24)
  return `ses_kimi_${hex}`
}

function messageIdFactory(kimiSessionId) {
  let index = 0
  return () => {
    const digest = crypto.createHash('sha1').update(`${kimiSessionId}:${index}`).digest('hex').slice(0, 24)
    index += 1
    return `msg_${digest}`
  }
}

function mimeFromName(name, fallback = '') {
  const ext = path.extname(String(name || '')).toLowerCase()
  const map = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json', '.zip': 'application/zip',
    '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm'
  }
  return map[ext] || fallback || 'application/octet-stream'
}

function sanitizeInput(input, name) {
  const raw = input
  let value = raw
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed
      else if (/^(bash|shell|exec)$/i.test(String(name || ''))) value = { command: raw }
      else value = { raw }
    } catch {
      if (/^(bash|shell|exec)$/i.test(String(name || ''))) value = { command: raw }
      else value = { raw }
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) value = { value: value ?? null }
  const walk = (node, depth) => {
    if (typeof node === 'string') return truncate(node, MAX_TOOL_INPUT)
    if (!node || typeof node !== 'object' || depth > 4) return node
    if (Array.isArray(node)) return node.map(item => walk(item, depth + 1))
    const out = {}
    for (const [key, item] of Object.entries(node)) out[key] = walk(item, depth + 1)
    return out
  }
  try {
    return JSON.parse(JSON.stringify(walk(value, 0)))
  } catch {
    return { raw: truncate(String(raw ?? ''), MAX_TOOL_INPUT) }
  }
}

function toolOutputText(output) {
  if (output == null) return ''
  if (typeof output === 'string') return output
  if (typeof output?.text === 'string') return output.text
  try { return JSON.stringify(output) } catch { return String(output) }
}

function tokensOfUsage(usage) {
  const u = usage || {}
  return {
    input: Math.max(0, Number(u.input_other ?? u.input) || 0),
    output: Math.max(0, Number(u.output) || 0),
    reasoning: Math.max(0, Number(u.reasoning) || 0),
    cache: {
      read: Math.max(0, Number(u.input_cache_read ?? u.cache_read) || 0),
      write: Math.max(0, Number(u.input_cache_creation ?? u.cache_write) || 0)
    }
  }
}

function parseModelRef(model) {
  const value = String(model || '').trim()
  if (!value) return { providerID: 'kimi', id: 'default' }
  const slash = value.indexOf('/')
  if (slash > 0 && slash < value.length - 1) return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
  return { providerID: 'kimi', id: value }
}

function mapTurnOutcome(turn) {
  const outcome = String(turn?.outcome || '')
  if (outcome === 'completed') return { outcome: 'succeeded' }
  if (outcome === 'failed') {
    const error = turn?.error || {}
    return {
      outcome: 'failed',
      error: {
        type: String(error.code || error.type || 'unknown'),
        message: truncate(error.message || '本轮对话失败', 4000),
        ...(Number(error.retry_after_ms) > 0 ? { retryAfterMs: Math.trunc(Number(error.retry_after_ms)) } : {})
      }
    }
  }
  if (outcome === 'interrupted' || outcome === 'cancelled') return { outcome: 'interrupted' }
  if (turn?.status === 'ended') return { outcome: 'succeeded' }
  return { outcome: 'succeeded' }
}

async function main() {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  const turnsCacheDir = path.join(CACHE_DIR, 'turns')
  const mediaCacheDir = path.join(CACHE_DIR, 'media')
  fs.mkdirSync(turnsCacheDir, { recursive: true })
  fs.mkdirSync(mediaCacheDir, { recursive: true })

  const report = {
    startedAt: new Date().toISOString(),
    applied: APPLY,
    targets: 0,
    imported: 0,
    skippedExisting: 0,
    failed: 0,
    localSynced: 0,
    media: { fetched: 0, skippedSize: 0, skippedMissing: 0, failed: 0 },
    sessions: []
  }
  const saveReport = () => {
    try {
      fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true })
      fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2))
    } catch { /* report is best-effort */ }
  }

  // 1. 读取项目与目标 Kimi 会话
  const localDb = new Database(DB_PATH, { readonly: true })
  const directorySources = localDb.prepare("SELECT project_id, path FROM sources WHERE kind = 'directory'").all()
  const projects = new Map(localDb.prepare('SELECT id, name, status FROM projects').all().map(row => [row.id, row]))
  const findProjectByCwd = cwd => {
    const target = String(cwd || '').trim().replace(/\/+$/, '')
    if (!target) return null
    let best = null
    for (const source of directorySources) {
      const base = String(source.path || '').trim().replace(/\/+$/, '')
      if (!base) continue
      if (target === base || target.startsWith(`${base}/`)) {
        if (!best || base.length > best.length) best = { projectId: source.project_id, length: base.length }
      }
    }
    return best?.projectId ?? null
  }

  const targetRows = localDb.prepare(`
    SELECT cs.id, cs.source_session_id, cs.title, cs.cwd, cs.model, cs.project_id, cs.started_at, cs.updated_at,
      cs.custom_title, cs.is_pinned, cs.is_archived, p.name AS project_name, p.status AS project_status
    FROM chat_sessions cs JOIN projects p ON p.id = cs.project_id
    WHERE cs.source = 'kimi' AND cs.agent_kind = 'main' AND p.status IN (${TARGET_STATUSES.map(() => '?').join(',')})
    ORDER BY cs.updated_at ASC
  `).all(...TARGET_STATUSES)
  const targets = targetRows.map(row => ({
    sourceSessionId: row.source_session_id,
    chatRowId: row.id,
    title: row.custom_title || row.title || '',
    cwd: row.cwd || '',
    model: row.model || '',
    projectId: row.project_id,
    projectName: row.project_name,
    startedAt: Number(row.started_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    customTitle: row.custom_title || '',
    isPinned: Number(row.is_pinned) || 0,
    isArchived: Boolean(row.is_archived),
    origin: 'linked'
  }))
  const targetIds = new Set(targets.map(item => item.sourceSessionId))

  // 2. Kimi 服务（只读；必要时自动拉起本地 kimi web）
  const kimi = new KimiLiveService({
    home: HOME,
    mediaDir: path.join(CACHE_DIR, 'kimi-media'),
    spawnServer: true
  })
  const kimiStatus = await kimi.status(true)
  if (!kimiStatus?.authenticated) throw new Error(`Kimi 本地服务不可用：${kimiStatus?.error || '未连接'}`)
  log('Kimi 服务已连接', { host: kimiStatus.host, port: kimiStatus.port, product: kimiStatus.product, version: kimiStatus.version })

  async function kimiRequest(route, options = {}) {
    let lastError = null
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        return await kimi.request(route, { timeout: 120000, ...options })
      } catch (error) {
        lastError = error
        if (Number(error?.code) === 40401) throw error
        log('Kimi 请求失败，重试', route, error?.message || String(error))
        await sleep(500 * (attempt + 1))
        await kimi.discover(true).catch(() => {})
      }
    }
    throw lastError
  }

  const apiSessions = await kimi.listSessions()
  const apiById = new Map(apiSessions.map(item => [String(item.id || ''), item]))

  // 2b. 补上「目录属于这三个状态项目、但本地 chat_sessions 没关联」的 Kimi 会话
  for (const item of apiSessions) {
    const id = String(item?.id || '')
    if (!id || targetIds.has(id)) continue
    const projectId = findProjectByCwd(item.cwd || item.workspace_root)
    const project = projectId ? projects.get(projectId) : null
    if (!project || !TARGET_STATUSES.includes(project.status)) continue
    targets.push({
      sourceSessionId: id,
      chatRowId: '',
      title: item.title || '',
      cwd: item.cwd || item.workspace_root || '',
      model: '',
      projectId: project.id,
      projectName: project.name,
      startedAt: ms(item.created_at),
      updatedAt: ms(item.updated_at),
      customTitle: '',
      isPinned: 0,
      isArchived: Boolean(item.archived),
      origin: 'cwd-extra'
    })
    targetIds.add(id)
  }
  localDb.close()

  let selectedTargets = targets
  if (ONLY) selectedTargets = selectedTargets.filter(item => item.sourceSessionId === ONLY)
  report.targets = selectedTargets.length
  log('目标会话', { linked: targets.filter(t => t.origin === 'linked').length, extra: targets.filter(t => t.origin === 'cwd-extra').length, selected: selectedTargets.length })

  // 3. 读取 Kimi turns（带磁盘缓存）
  async function fetchTurns(sessionId) {
    const cacheFile = path.join(turnsCacheDir, `${sessionId}.json.gz`)
    if (!REPLACE && !ONLY && fs.existsSync(cacheFile)) {
      try {
        const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(cacheFile)).toString('utf8'))
        if (Array.isArray(data)) return data
      } catch { /* 缓存损坏，重新拉取 */ }
    }
    const byOrdinal = new Map()
    let before = null
    let pages = 0
    while (true) {
      const query = `page_size=100${before != null ? `&before_ordinal=${before}` : ''}`
      const data = await kimiRequest(`/sessions/${encodeURIComponent(sessionId)}/agents/main/turns?${query}`)
      const batch = Array.isArray(data?.turns) ? data.turns : []
      pages += 1
      if (!batch.length) break
      for (const turn of batch) {
        const key = Number.isInteger(turn?.ordinal) ? `o:${turn.ordinal}` : `t:${turn.turn_id}`
        byOrdinal.set(key, turn)
      }
      const hasMore = Boolean(data?.has_more)
      const firstOrdinal = batch[0]?.ordinal
      if (!hasMore || firstOrdinal == null) break
      if (before != null && Number(firstOrdinal) >= Number(before)) break
      before = firstOrdinal
      if (pages > 200) throw new Error(`会话 ${sessionId} 分页超过上限`)
    }
    const turns = [...byOrdinal.values()].sort((a, b) => (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0))
    try {
      fs.writeFileSync(cacheFile, zlib.gzipSync(Buffer.from(JSON.stringify(turns), 'utf8')))
    } catch { /* cache 写入失败不影响主流程 */ }
    return turns
  }

  // 4. 附件拉取（缓存到磁盘）
  async function fetchMedia(sessionId, attachment) {
    const fileId = String(attachment?.file_id || '').trim()
    if (!fileId) return null
    const kind = String(attachment?.kind || 'file')
    const limit = kind === 'image' ? MAX_IMAGE_BYTES : MAX_FILE_BYTES
    const safeKey = fileId.replace(/[^A-Za-z0-9_-]/g, '_')
    const dir = path.join(mediaCacheDir, sessionId)
    const dataFile = path.join(dir, safeKey)
    const metaFile = `${dataFile}.json`
    if (fs.existsSync(dataFile)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
        const buffer = fs.readFileSync(dataFile)
        return { buffer, mime: meta.mime || mimeFromName(attachment.name, attachment.media_type) }
      } catch { /* 重新下载 */ }
    }
    let lastError = null
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const status = await kimi.discover()
        if (!status?.connected) throw new Error(status?.error || 'Kimi 本地服务未连接')
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 60000)
        try {
          const response = await kimi.fetchImpl(`http://${status.host}:${status.port}/api/v1/sessions/${encodeURIComponent(sessionId)}/media/${encodeURIComponent(fileId)}`, {
            headers: { authorization: `Bearer ${kimi.readToken()}` },
            signal: controller.signal
          })
          if (response.status === 404 || response.status === 410) {
            report.media.skippedMissing += 1
            return null
          }
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const length = Number(response.headers.get('content-length') || 0)
          if (length > limit) {
            report.media.skippedSize += 1
            return null
          }
          const buffer = Buffer.from(await response.arrayBuffer())
          if (buffer.length > limit) {
            report.media.skippedSize += 1
            return null
          }
          const mime = String(response.headers.get('content-type') || '').split(';')[0].trim() || mimeFromName(attachment.name, attachment.media_type)
          await fsp.mkdir(dir, { recursive: true })
          await fsp.writeFile(dataFile, buffer)
          await fsp.writeFile(metaFile, JSON.stringify({ mime, name: attachment.name || '', size: buffer.length }))
          report.media.fetched += 1
          return { buffer, mime }
        } finally {
          clearTimeout(timer)
        }
      } catch (error) {
        lastError = error
        if (String(error?.name) === 'AbortError') lastError = new Error('media timeout')
        await sleep(300 * (attempt + 1))
        await kimi.discover(true).catch(() => {})
      }
    }
    report.media.failed += 1
    log('附件拉取失败', sessionId, fileId, lastError?.message || String(lastError))
    return null
  }

  async function attachmentFiles(sessionId, attachments) {
    const files = []
    for (const attachment of Array.isArray(attachments) ? attachments : []) {
      const kind = String(attachment?.kind || 'file')
      if (kind === 'folder') continue
      const media = await fetchMedia(sessionId, attachment)
      if (!media) continue
      files.push({
        data: media.buffer.toString('base64'),
        mime: media.mime || mimeFromName(attachment.name, attachment.media_type),
        source: { type: 'inline' },
        name: String(attachment?.name || `${kind}-${attachment?.ordinal || 1}`)
      })
    }
    return files
  }

  // 5. Kimi turns -> OpenCode import payload
  async function buildPayload(target, meta, turns) {
    const sessionId = target.sourceSessionId
    const ocId = openCodeSessionId(sessionId)
    const nextMessageId = messageIdFactory(sessionId)
    const model = parseModelRef(target.model)
    const messages = []
    let lastTime = 0
    const allocateTime = (value, fallback) => {
      const raw = value || fallback || target.startedAt || Date.now()
      const next = Math.max(raw, lastTime)
      lastTime = next
      return next
    }
    const pushMessage = message => {
      messages.push(message)
      return message
    }

    for (const turn of turns) {
      const stepsByIndex = new Map((turn.steps || []).map(step => [Number(step.index), step]))
      const usedSteps = new Set()
      let assistant = null
      const flushAssistant = () => {
        if (!assistant) return
        const group = assistant
        assistant = null
        if (!group.content.length) return
        const created = group.created || allocateTime(0, turn.started_at)
        const completed = Math.max(created, group.completed || created)
        const message = {
          id: group.id,
          time: { created, completed },
          type: 'assistant',
          agent: 'build',
          model: { providerID: model.providerID, id: model.id },
          content: group.content
        }
        const step = stepsByIndex.get(group.stepIndex)
        if (step?.usage) message.tokens = tokensOfUsage(step.usage)
        if (group.content.some(part => part.type === 'tool')) message.finish = 'tool-calls'
        pushMessage(message)
      }
      const openAssistant = (item, stepIndex) => {
        if (assistant && assistant.stepIndex === stepIndex) return assistant
        flushAssistant()
        const created = ms(item.started_at || item.created_at, turn.started_at)
        assistant = {
          id: nextMessageId(),
          stepIndex,
          created: allocateTime(created),
          completed: created,
          content: []
        }
        usedSteps.add(stepIndex)
        return assistant
      }

      for (const item of Array.isArray(turn.items) ? turn.items : []) {
        const type = String(item?.type || '')
        if (type === 'user_message') {
          flushAssistant()
          const origin = item.origin && typeof item.origin === 'object' ? item.origin : {}
          const originKind = String(origin.kind || '')
          const skills = []
          for (const skill of Array.isArray(item.skills) ? item.skills : []) {
            const id = String(skill?.id || skill?.name || '').trim()
            const name = String(skill?.name || skill?.id || '').trim()
            if (id || name) skills.push({ id: id || name, name: name || id })
          }
          let text = String(item.text || '')
          if (originKind === 'skill' || originKind === 'skill_activation') {
            const skillName = String(origin.name || origin.skillName || '').trim()
            text = String(origin.args ?? origin.skillArgs ?? '').trim()
            if (skillName && !skills.some(skill => skill.name === skillName)) skills.push({ id: skillName, name: skillName })
          }
          const files = await attachmentFiles(sessionId, item.attachments)
          const created = allocateTime(ms(item.created_at), turn.started_at)
          const message = {
            id: nextMessageId(),
            time: { created },
            type: 'user',
            text: truncate(text, MAX_TEXT)
          }
          if (files.length) message.files = files
          if (skills.length) message.skills = skills
          pushMessage(message)
          continue
        }
        if (type === 'assistant_message') {
          const stepIndex = Number.isInteger(item.step_index) ? item.step_index : 0
          const text = String(item.text || '')
          if (!text.trim()) continue
          const group = openAssistant(item, stepIndex)
          group.content.push({ type: 'text', text: truncate(text, MAX_TEXT) })
          const ended = ms(item.ended_at || item.created_at, ms(item.created_at, group.created))
          group.completed = Math.max(group.completed, ended)
          continue
        }
        if (type === 'reasoning') {
          const stepIndex = Number.isInteger(item.step_index) ? item.step_index : 0
          const text = String(item.text || '')
          if (!text.trim()) continue
          const group = openAssistant(item, stepIndex)
          const start = ms(item.started_at || item.created_at, group.created)
          const rawEnd = ms(item.ended_at, ms(item.created_at, start))
          const part = { type: 'reasoning', text: truncate(text, MAX_REASONING) }
          if (rawEnd && rawEnd >= start) part.time = { created: start, completed: rawEnd }
          group.content.push(part)
          group.completed = Math.max(group.completed, rawEnd || start)
          continue
        }
        if (type === 'tool_call') {
          const stepIndex = Number.isInteger(item.step_index) ? item.step_index : 0
          const group = openAssistant(item, stepIndex)
          const name = String(item.name || 'tool')
          const input = sanitizeInput(item.input, name)
          const startedAt = Math.max(group.created, ms(item.started_at || item.created_at, group.created))
          const endedAt = Math.max(startedAt, ms(item.ended_at || item.created_at, startedAt))
          const output = truncate(toolOutputText(item.output), MAX_TOOL_OUTPUT)
          const status = String(item.status || 'ended')
          const outcome = String(item.outcome || 'completed')
          const errorMessage = String(item.error?.message || item.error || '工具执行失败')
          let state
          if (status === 'ended' && outcome === 'interrupted') {
            state = {
              status: 'error',
              input,
              error: { type: 'aborted', message: 'Step interrupted' },
              content: [{ type: 'text', text: output || 'Step interrupted' }]
            }
          } else if (status === 'ended' && (outcome === 'failed' || outcome === 'error' || item.error)) {
            state = {
              status: 'error',
              input,
              error: { type: String(item.error?.code || item.error?.type || 'unknown'), message: truncate(errorMessage, 2000) },
              content: [{ type: 'text', text: output || errorMessage }]
            }
          } else {
            state = { status: 'completed', input, content: [{ type: 'text', text: output }] }
          }
          const part = {
            type: 'tool',
            id: String(item.item_id || `${group.id}:tool:${group.content.length}`),
            name,
            state,
            time: { created: startedAt, ran: startedAt, completed: endedAt }
          }
          group.content.push(part)
          group.completed = Math.max(group.completed, endedAt)
          continue
        }
        if (type === 'system' && item.summary) {
          flushAssistant()
          const created = allocateTime(ms(item.created_at), turn.started_at)
          pushMessage({
            id: nextMessageId(),
            time: { created },
            type: 'compaction',
            status: 'completed',
            reason: String(item.trigger || item.kind || 'auto') === 'manual' ? 'manual' : 'auto',
            model: { providerID: model.providerID, id: model.id },
            summary: truncate(String(item.summary), MAX_SUMMARY),
            tokens: {
              input: Math.max(0, Number(item.tokens_before) || 0),
              output: Math.max(0, Number(item.tokens_after) || 0),
              reasoning: 0,
              cache: { read: 0, write: 0 }
            }
          })
          continue
        }
      }
      flushAssistant()
      const idle = mapTurnOutcome(turn)
      const idleTime = allocateTime(ms(turn.ended_at, ms(turn.started_at, lastTime)), lastTime)
      const idleMessage = {
        id: nextMessageId(),
        time: { created: idleTime },
        type: 'idle',
        outcome: idle.outcome
      }
      if (idle.error) idleMessage.error = idle.error
      pushMessage(idleMessage)
    }

    const aggregate = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    for (const turn of turns) {
      for (const step of turn.steps || []) {
        const usage = step.usage
        if (!usage) continue
        const tokens = tokensOfUsage(usage)
        aggregate.input += tokens.input
        aggregate.output += tokens.output
        aggregate.reasoning += tokens.reasoning
        aggregate.cache.read += tokens.cache.read
        aggregate.cache.write += tokens.cache.write
      }
    }
    const title = (meta.title || target.title || '').trim() || '未命名对话'
    const directory = String(meta.cwd || meta.workspace_root || target.cwd || HOME || '/').trim() || '/'
    return {
      ocId,
      messages,
      payload: {
        info: {
          id: ocId,
          projectID: '0000000000000000000000000000000000000000',
          cost: 0,
          tokens: aggregate,
          time: { created: target.startedAt || ms(meta.created_at), updated: target.updatedAt || ms(meta.updated_at) },
          title,
          metadata: { bongproject: { migratedFrom: 'kimi', kimiSessionId: sessionId } },
          location: { directory }
        },
        messages,
        location: { directory }
      }
    }
  }

  // 6. 本地 chat_messages 兜底（Kimi 服务已删除的会话）
  function buildPayloadFromLocalMessages(target) {
    const db = new Database(DB_PATH, { readonly: true })
    const rows = db.prepare('SELECT seq, role, content, created_at, tool_name, metadata_json FROM chat_messages WHERE session_id = ? ORDER BY seq ASC').all(target.chatRowId)
    db.close()
    const nextMessageId = messageIdFactory(target.sourceSessionId)
    const model = parseModelRef(target.model)
    const messages = []
    let lastTime = target.startedAt || Date.now()
    const stamp = value => {
      const raw = ms(value, lastTime + 1)
      lastTime = raw
      return raw
    }
    let assistant = null
    let assistantKey = ''
    const flush = () => {
      if (!assistant) return
      const group = assistant
      assistant = null
      if (!group.content.length) return
      messages.push({
        id: group.id,
        time: { created: group.created, completed: Math.max(group.created, group.completed) },
        type: 'assistant',
        agent: 'build',
        model: { providerID: model.providerID, id: model.id },
        content: group.content,
        ...(group.content.some(part => part.type === 'tool') ? { finish: 'tool-calls' } : {})
      })
    }
    const ensureAssistant = (created, stepKey) => {
      const key = String(stepKey || '')
      if (assistant && assistantKey === key) return assistant
      flush()
      assistantKey = key
      assistant = { id: nextMessageId(), created: created, completed: created, content: [] }
      return assistant
    }
    for (const row of rows) {
      let metadata = {}
      try { metadata = JSON.parse(row.metadata_json || '{}') } catch { metadata = {} }
      const role = String(row.role || '')
      const created = stamp(row.created_at)
      if (role === 'user') {
        flush()
        const skills = []
        for (const skill of Array.isArray(metadata.skills) ? metadata.skills : []) {
          const id = String(skill?.id || skill?.name || '').trim()
          if (id) skills.push({ id, name: String(skill?.name || id) })
        }
        const message = { id: nextMessageId(), time: { created }, type: 'user', text: truncate(row.content || '', MAX_TEXT) }
        if (skills.length) message.skills = skills
        messages.push(message)
        continue
      }
      if (role === 'compaction') {
        flush()
        messages.push({
          id: nextMessageId(),
          time: { created },
          type: 'compaction',
          status: 'completed',
          reason: 'auto',
          model: { providerID: model.providerID, id: model.id },
          summary: truncate(row.content || '', MAX_SUMMARY),
          tokens: {
            input: Math.max(0, Number(metadata.tokensBefore) || 0),
            output: Math.max(0, Number(metadata.tokensAfter) || 0),
            reasoning: 0,
            cache: { read: 0, write: 0 }
          }
        })
        continue
      }
      const stepKey = `${metadata.turnId || ''}:${metadata.step || 0}`
      if (role === 'reasoning') {
        const text = String(row.content || '')
        if (!text.trim()) continue
        const group = ensureAssistant(created, stepKey)
        group.content.push({ type: 'reasoning', text: truncate(text, MAX_REASONING) })
        continue
      }
      if (role === 'assistant') {
        if (!String(row.content || '').trim()) continue
        const group = ensureAssistant(created, stepKey)
        group.content.push({ type: 'text', text: truncate(row.content || '', MAX_TEXT) })
        group.completed = Math.max(group.completed, created)
        continue
      }
      if (role === 'tool') {
        const name = String(row.tool_name || 'tool')
        const group = ensureAssistant(created, stepKey)
        const input = sanitizeInput(row.content || '', name)
        const output = truncate(String(metadata.result || ''), MAX_TOOL_OUTPUT)
        const failed = metadata.status === 'error' || Boolean(metadata.error)
        const state = failed
          ? { status: 'error', input, error: { type: 'unknown', message: truncate(String(metadata.error || '工具执行失败'), 2000) }, content: [{ type: 'text', text: output || String(metadata.error || '工具执行失败') }] }
          : { status: 'completed', input, content: [{ type: 'text', text: output }] }
        group.content.push({
          type: 'tool',
          id: String(metadata.toolCallId || `${group.id}:tool:${group.content.length}`),
          name,
          state,
          time: { created, ran: created, completed: created + Math.max(0, Number(metadata.durationMs) || 0) }
        })
        group.completed = Math.max(group.completed, created + Math.max(0, Number(metadata.durationMs) || 0))
        continue
      }
      if (role === 'error') {
        flush()
        messages.push({
          id: nextMessageId(),
          time: { created },
          type: 'idle',
          outcome: 'failed',
          error: { type: String(metadata.code || 'unknown'), message: truncate(row.content || '本轮对话失败', 4000) }
        })
      }
    }
    flush()
    if (messages.length && messages[messages.length - 1].type !== 'idle') {
      messages.push({ id: nextMessageId(), time: { created: stamp(0) }, type: 'idle', outcome: 'succeeded' })
    }
    const title = (target.customTitle || target.title || '').trim() || '未命名对话'
    const directory = String(target.cwd || HOME || '/').trim() || '/'
    return {
      ocId: openCodeSessionId(target.sourceSessionId),
      messages,
      payload: {
        info: {
          id: openCodeSessionId(target.sourceSessionId),
          projectID: '0000000000000000000000000000000000000000',
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: target.startedAt || Date.now(), updated: target.updatedAt || target.startedAt || Date.now() },
          title,
          metadata: { bongproject: { migratedFrom: 'kimi', kimiSessionId: target.sourceSessionId } },
          location: { directory }
        },
        messages,
        location: { directory }
      }
    }
  }

  // 7. 启动 OpenCode 服务
  const updater = new OpenCodeUpdater({ root: path.join(USER_DATA, 'opencode-runtime') })
  const kernel = new OpenCodeKernelService({
    profileDir: PROFILE_DIR,
    mediaDir: path.join(PROFILE_DIR, 'migration-media'),
    resolveBinary: () => updater.binaryPath(),
    onEvent: () => {}
  })
  let opencodeDb = null
  const results = []
  try {
    const status = await kernel.status(true)
    if (!status?.connected) throw new Error(status?.error || 'OpenCode 本地服务不可用')
    log('OpenCode 服务已连接', { version: status.version, binary: updater.binaryPath(), profile: PROFILE_DIR })
    try {
      opencodeDb = new Database(OPENCODE_DB_PATH)
    } catch (error) {
      log('无法打开 OpenCode SQLite，将跳过时间戳修正', error.message)
    }
    const patchOpenCodeTimes = (ocId, created, updated, archived) => {
      if (!opencodeDb) return
      try {
        const archivedAt = archived ? Date.now() : null
        opencodeDb.prepare('UPDATE session_v2 SET time_created = ?, time_updated = ?' + (archived ? ', time_archived = COALESCE(time_archived, ?)' : '') + ' WHERE id = ?')
          .run(...(archived ? [created, updated, archivedAt, ocId] : [created, updated, ocId]))
      } catch (error) {
        log('修正时间戳失败', ocId, error.message)
      }
    }

    let index = 0
    for (const target of selectedTargets) {
      index += 1
      const sessionId = target.sourceSessionId
      const record = {
        kimiSessionId: sessionId,
        opencodeId: openCodeSessionId(sessionId),
        title: target.title,
        projectId: target.projectId,
        projectName: target.projectName,
        origin: target.origin,
        status: '',
        messages: 0,
        error: ''
      }
      results.push(record)
      try {
        const meta = apiById.get(sessionId) || await kimiRequest(`/sessions/${encodeURIComponent(sessionId)}`).catch(() => null)
        let built
        let turns = null
        if (meta) {
          turns = await fetchTurns(sessionId).catch(error => {
            if (Number(error?.code) === 40401 && target.chatRowId) return null
            throw error
          })
        }
        if (meta && turns) {
          record.turns = turns.length
          record.createdAt = ms(meta.created_at) || target.startedAt
          record.updatedAt = ms(meta.updated_at) || target.updatedAt
          record.archived = Boolean(meta.archived ?? target.isArchived)
          if (!record.title) record.title = meta.title || ''
          built = await buildPayload(target, meta, turns)
        } else {
          log('Kimi 服务找不到会话，使用本地 chat_messages 兜底', sessionId)
          record.fallback = 'local-messages'
          record.createdAt = target.startedAt
          record.updatedAt = target.updatedAt
          record.archived = target.isArchived
          built = buildPayloadFromLocalMessages(target)
        }
        record.messages = built.messages.length
        const payloadBytes = Buffer.byteLength(JSON.stringify(built.payload))
        record.bytes = payloadBytes
        if (!APPLY) {
          record.status = 'prepared'
          log(`${index}/${selectedTargets.length} prepared`, sessionId.slice(0, 24), `turns=${record.turns ?? 'fallback'}`, `messages=${record.messages}`, `${(payloadBytes / 1024 / 1024).toFixed(1)}MB`)
          continue
        }
        let exists = false
        try {
          await kernel.request('GET', `/api/session/${encodeURIComponent(built.ocId)}`, { timeout: 10000 })
          exists = true
        } catch (error) {
          if (Number(error?.status) !== 404) throw error
        }
        if (exists && REPLACE) {
          await kernel.request('DELETE', `/api/session/${encodeURIComponent(built.ocId)}`, { timeout: 30000 }).catch(() => {})
          exists = false
        }
        if (exists) {
          record.status = 'existing'
          report.skippedExisting += 1
          // 已导入过：仍确保归档状态与元数据/时间戳一致
          if (record.archived) await kernel.request('PATCH', `/api/session/${encodeURIComponent(built.ocId)}`, { body: { archived: true }, timeout: 15000 }).catch(() => {})
          patchOpenCodeTimes(built.ocId, record.createdAt, record.updatedAt, record.archived)
          log(`${index}/${selectedTargets.length} existing`, sessionId.slice(0, 24), built.ocId)
          continue
        }
        await kernel.request('POST', '/api/experimental/session/import', { body: built.payload, timeout: 600000 })
        await kernel.request('PATCH', `/api/session/${encodeURIComponent(built.ocId)}`, {
          body: {
            metadata: { bongproject: { migratedFrom: 'kimi', kimiSessionId: sessionId } },
            ...(record.archived ? { archived: true } : {})
          },
          timeout: 15000
        }).catch(error => log('PATCH 元数据失败', built.ocId, error.message))
        patchOpenCodeTimes(built.ocId, record.createdAt, record.updatedAt, record.archived)
        record.status = 'imported'
        report.imported += 1
        log(`${index}/${selectedTargets.length} imported`, sessionId.slice(0, 24), `messages=${record.messages}`, `${(payloadBytes / 1024 / 1024).toFixed(1)}MB`, record.archived ? '(archived)' : '')
      } catch (error) {
        record.status = 'failed'
        record.error = String(error?.message || error)
        report.failed += 1
        log(`${index}/${selectedTargets.length} FAILED`, sessionId.slice(0, 24), record.error)
      }
      report.sessions = results
      if (index % 5 === 0) saveReport()
    }

    if (!APPLY) {
      report.sessions = results
      saveReport()
      log('dry-run 完成（未导入）。加 --apply 执行导入。')
      return
    }

    // 8. 同步到 BongProject 本地 chat_sessions，清理被迁移的 Kimi 索引
    if (!NO_LOCAL_DB) {
      log('同步导入的会话到本地 chat_sessions…')
      const dbService = new DatabaseService(DB_PATH)
      const chatService = new ChatService(dbService, { dataDir: USER_DATA, excludeKimiUsage: true })
      const targetBySource = new Map(selectedTargets.map(item => [item.sourceSessionId, item]))
      const done = results.filter(item => item.status === 'imported' || item.status === 'existing')
      for (const record of done) {
        try {
          const data = await kernel.getSessionSync(record.opencodeId)
          chatService.upsertOpenCodeSession(data.session || {}, data.messages || [], data.usage || [])
          report.localSynced += 1
        } catch (error) {
          record.syncError = String(error?.message || error)
          log('本地同步失败', record.opencodeId, record.syncError)
        }
      }
      chatService.refreshProjectLinks()
      const updateLink = dbService.db.prepare(`UPDATE chat_sessions SET project_id = ?, link_mode = 'manual', custom_title = ?, is_pinned = ? WHERE id = ?`)
      const updateArchived = dbService.db.prepare('UPDATE chat_sessions SET is_archived = ? WHERE id = ?')
      for (const record of done) {
        const target = targetBySource.get(record.kimiSessionId)
        if (!target) continue
        updateLink.run(target.projectId, target.customTitle || '', target.isPinned ? 1 : 0, `opencode:${record.opencodeId}`)
        updateArchived.run(record.archived ? 1 : 0, `opencode:${record.opencodeId}`)
      }
      // 清理被迁移会话的 Kimi 本地索引（原 Kimi 文件保持不动）
      const migratedIds = results.filter(item => item.status === 'imported' || item.status === 'existing' || item.status === 'existing-skip').map(item => `kimi:${item.kimiSessionId}`)
      const migratedSources = results.filter(item => item.status === 'imported' || item.status === 'existing').map(item => item.kimiSessionId)
      if (migratedIds.length) {
        const placeholders = migratedIds.map(() => '?').join(',')
        const sub = `SELECT id FROM chat_sessions WHERE source = 'kimi' AND (id IN (${placeholders}) OR parent_id IN (${placeholders}))`
        const sessionIds = dbService.db.prepare(sub).all(...migratedIds, ...migratedIds).map(row => row.id)
        const cleanup = dbService.db.transaction(() => {
          for (let offset = 0; offset < sessionIds.length; offset += 500) {
            const chunk = sessionIds.slice(offset, offset + 500)
            const marks = chunk.map(() => '?').join(',')
            dbService.db.prepare(`DELETE FROM token_usage WHERE session_id IN (${marks})`).run(...chunk)
            dbService.db.prepare(`DELETE FROM chat_messages WHERE session_id IN (${marks})`).run(...chunk)
          }
          if (migratedIds.length) {
            dbService.db.prepare(`DELETE FROM chat_sessions WHERE source = 'kimi' AND (id IN (${placeholders}) OR parent_id IN (${placeholders}))`).run(...migratedIds, ...migratedIds)
          }
          for (let offset = 0; offset < migratedSources.length; offset += 500) {
            const chunk = migratedSources.slice(offset, offset + 500)
            const marks = chunk.map(() => '?').join(',')
            dbService.db.prepare(`DELETE FROM token_usage_import WHERE source = 'kimi' AND source_session_id IN (${marks})`).run(...chunk)
          }
        })
        cleanup()
        log('已清理 Kimi 本地索引', { sessions: sessionIds.length, sources: migratedSources.length })
      }
      dbService.db.close?.()
    }
  } finally {
    try { opencodeDb?.close() } catch { /* ignore */ }
    kernel.dispose()
    try { kimi.stopLocalServer?.() } catch { /* ignore */ }
    report.finishedAt = new Date().toISOString()
    report.sessions = results
    saveReport()
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
