const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const zlib = require('node:zlib')
const crypto = require('node:crypto')
const Database = require('better-sqlite3')

const MAX_TEXT = 200000
const MAX_REASONING = 50000
const MAX_TOOL_INPUT = 20000
const MAX_TOOL_OUTPUT = 40000
const MAX_SUMMARY = 4000
const PREVIEW_LIMIT = 400
const PREVIEW_CHARS = 8000
const SCAN_CACHE_MS = 8000
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

function truncate(text, limit) {
  const value = String(text ?? '')
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n… (truncated ${value.length - limit} chars)`
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback
  if (typeof value === 'object') return value
  try { return JSON.parse(String(value)) } catch { return fallback }
}

function msOf(value, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.trunc(value)
  if (!value) return fallback
  const parsed = Date.parse(String(value))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function epochMs(value, fallback = 0) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return fallback
  return num > 1e12 ? Math.trunc(num) : Math.trunc(num * 1000)
}

function codexOpenCodeId(threadId) {
  const hex = crypto.createHash('sha1').update(`codex:${threadId}`).digest('hex').slice(0, 24)
  return `ses_codex_${hex}`
}

function messageIdFactory(threadId) {
  let index = 0
  return () => {
    const digest = crypto.createHash('sha1').update(`${threadId}:${index}`).digest('hex').slice(0, 24)
    index += 1
    return `msg_${digest}`
  }
}

function cleanTitle(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  return text.length > 90 ? `${text.slice(0, 90)}…` : text
}

function isSubagentThread(row) {
  const source = String(row?.source || '').trim()
  return source.startsWith('{') && /subagent/i.test(source)
}

function sourceLabel(row) {
  const originator = String(row?.originator || '')
  const source = String(row?.source || '')
  if (/desktop/i.test(originator) || source === 'vscode') return 'Codex Desktop'
  if (source === 'cli') return 'Codex CLI'
  if (source === 'exec') return 'Codex Exec'
  return source ? 'Codex' : 'Codex'
}

function threadTitle(row) {
  const firstUser = String(row?.first_user_message || '').split('\n').map(line => line.trim()).find(Boolean) || ''
  const preview = String(row?.preview || '').split('\n').map(line => line.trim()).find(Boolean) || ''
  return cleanTitle(row?.name) || cleanTitle(row?.title) || cleanTitle(firstUser) || cleanTitle(preview) || '未命名对话'
}

function normalizeUserText(text) {
  return String(text || '').replace(/\r\n/g, '\n').trim()
}

// Codex 会把它自己注入的上下文（环境、技能正文、插件清单、hook 提示等）
// 也写成 role=user 的 message；这些不是用户输入，导入时要剔掉。
const INJECTED_USER_TAGS = [
  /^#\s*AGENTS\.md instructions/i,
  /^<environment_context>/i,
  /^<permissions instructions>/i,
  /^<permissions\b/i,
  /^<user_instructions>/i,
  /^<INSTRUCTIONS>/i,
  /^<turn_aborted>/i,
  /^<recommended_plugins>/i,
  /^<skill>/i,
  /^<subagent_notification>/i,
  /^<codex_internal_context\b/i,
  /^<hook_prompt\b/i,
  /^<send_user_message_question_reply>/i,
  /^<external_codex_apps_/i,
  /^<thread_goal\b/i
]

function isInjectedUserText(text) {
  const value = String(text || '').trim()
  if (!value) return true
  return INJECTED_USER_TAGS.some(pattern => pattern.test(value))
}

// 浏览器上下文块里真正由用户输入的内容在 "## My request for Codex:" 之后，其余直接丢弃。
function normalizeRolloutUserText(text) {
  const raw = String(text || '')
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^<in-app-browser-context\b/i.test(trimmed)) {
    const marker = trimmed.match(/^##\s*My request for Codex:\s*([\s\S]*)$/im)
    return marker ? marker[1] : ''
  }
  if (isInjectedUserText(trimmed)) return ''
  return raw
}

function cloneStringMap(source, depth = 0, limit = 80) {
  if (depth > 4) return null
  if (source == null) return source
  if (typeof source === 'string') return truncate(source, MAX_TOOL_INPUT)
  if (typeof source !== 'object') return source
  if (Array.isArray(source)) {
    const out = source.slice(0, limit).map(item => cloneStringMap(item, depth + 1, limit))
    if (source.length > limit) out.push(`… (${source.length - limit} more)`)
    return out
  }
  const out = {}
  for (const [key, value] of Object.entries(source)) out[key] = cloneStringMap(value, depth + 1, limit)
  return out
}

function sanitizeToolInput(input) {
  if (typeof input === 'string') {
    const parsed = parseJson(input, null)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return cloneStringMap(parsed)
    return { raw: truncate(input, MAX_TOOL_INPUT) }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input == null ? {} : { value: cloneStringMap(input) }
  return cloneStringMap(input)
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(part => {
    if (typeof part === 'string') return part
    if (!part || typeof part !== 'object') return ''
    if (typeof part.text === 'string') return part.text
    return ''
  }).filter(Boolean).join('\n')
}

function userMessageParts(item) {
  const content = Array.isArray(item?.content) ? item.content : []
  const texts = []
  let images = 0
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (part.type === 'text' && typeof part.text === 'string') texts.push(part.text)
    else if (part.type === 'localImage' || part.type === 'image' || part.type === 'input_image') images += 1
  }
  let text = texts.join('\n')
  if (!text.trim() && images) text = `[图片 × ${images}]`
  return text
}

function reasoningText(item) {
  const parts = []
  if (Array.isArray(item?.summary)) {
    for (const entry of item.summary) {
      if (typeof entry === 'string' && entry.trim()) parts.push(entry.trim())
      else if (entry && typeof entry.text === 'string' && entry.text.trim()) parts.push(entry.text.trim())
    }
  }
  if (Array.isArray(item?.content)) {
    for (const entry of item.content) {
      if (entry && typeof entry.text === 'string' && entry.text.trim()) parts.push(entry.text.trim())
    }
  }
  return parts.join('\n')
}

function toolResultText(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return contentText(value)
  if (typeof value === 'object') {
    if (Array.isArray(value.content)) return contentText(value.content)
    if (typeof value.text === 'string') return value.text
    try { return JSON.stringify(value, null, 2) } catch { return String(value) }
  }
  return String(value)
}

function changeSummaries(changes) {
  if (!Array.isArray(changes)) return ''
  return changes.map(change => {
    if (!change || typeof change !== 'object') return ''
    const kindRaw = change.kind
    const kind = typeof kindRaw === 'string' ? kindRaw : String(kindRaw?.type || 'update')
    const label = ({ add: '新建', update: '更新', delete: '删除', rename: '重命名' })[kind] || kind
    const diff = String(change.diff || '')
    let counts = ''
    if (diff) {
      const added = diff.split('\n').filter(line => line.startsWith('+')).length
      const removed = diff.split('\n').filter(line => line.startsWith('-')).length
      if (added || removed) counts = ` (+${added} -${removed})`
    }
    return `${label} ${change.path || ''}${counts}`.trim()
  }).filter(Boolean).join('\n')
}

function mapRolloutFunctionName(name, args) {
  const raw = String(name || 'tool')
  if (raw === 'exec_command') {
    return { name: 'Bash', input: { command: String(args?.cmd ?? args?.command ?? ''), ...(args?.workdir ? { path: String(args.workdir) } : {}) } }
  }
  if (raw === 'write_stdin') return { name: 'write_stdin', input: args && typeof args === 'object' ? args : { raw: args } }
  if (raw === 'view_image') return { name: 'view_image', input: args && typeof args === 'object' ? args : { raw: args } }
  if (raw === 'update_plan') return { name: 'update_plan', input: args && typeof args === 'object' ? args : { raw: args } }
  return { name: raw, input: args && typeof args === 'object' ? args : (args == null ? {} : { raw: String(args) }) }
}

function outcomeOfStatus(status) {
  if (status === 'failed') return 'failed'
  if (status === 'interrupted' || status === 'cancelled' || status === 'inProgress' || status === 'in_progress') return 'interrupted'
  return 'succeeded'
}

function turnErrorText(errorJson) {
  const parsed = parseJson(errorJson, null)
  if (!parsed) return typeof errorJson === 'string' ? errorJson : ''
  return String(parsed.message || parsed.error?.message || '').trim()
}

function buildTurnsFromHistoryRows(turnRows, itemRows) {
  const turnMeta = new Map((turnRows || []).map(row => [row.turn_id, row]))
  const turns = []
  const byId = new Map()
  const ensureTurn = turnId => {
    if (byId.has(turnId)) return byId.get(turnId)
    const meta = turnMeta.get(turnId)
    const turn = {
      id: String(turnId || `turn-${turns.length}`),
      status: String(meta?.status || 'completed'),
      error: turnErrorText(meta?.error_json),
      startedAt: epochMs(meta?.started_at, 0),
      completedAt: epochMs(meta?.completed_at, 0),
      entries: []
    }
    turns.push(turn)
    byId.set(turnId, turn)
    return turn
  }
  for (const row of itemRows || []) {
    const item = parseJson(row.item_json, null)
    if (!item) continue
    const turn = ensureTurn(row.turn_id)
    const created = Number(row.created_at_ms) || turn.startedAt || 0
    const started = Number(row.started_at_ms) || created
    const completed = Number(row.completed_at_ms) || started
    if (!turn.startedAt && (created || started)) turn.startedAt = created || started
    const kind = String(item.type || row.item_type || '')
    if (kind === 'userMessage') {
      const text = userMessageParts(item)
      if (text.trim()) turn.entries.push({ kind: 'user', id: String(item.id || row.item_id || ''), time: created, text })
      continue
    }
    if (kind === 'reasoning') {
      const text = reasoningText(item)
      if (text.trim()) turn.entries.push({ kind: 'reasoning', id: String(item.id || ''), time: started, endTime: completed, text })
      continue
    }
    if (kind === 'agentMessage') {
      const text = String(item.text || '')
      if (text.trim()) turn.entries.push({ kind: 'text', id: String(item.id || ''), time: created, text })
      continue
    }
    if (kind === 'commandExecution') {
      const failed = item.status === 'failed' || item.status === 'declined'
      const output = String(item.aggregatedOutput || '')
      const exitCode = item.exitCode
      const errorMessage = failed ? (exitCode != null ? `命令执行失败（exit ${exitCode}）` : '命令执行失败') : ''
      turn.entries.push({
        kind: 'tool',
        id: String(item.id || row.item_id || ''),
        time: started,
        endTime: completed,
        name: 'Bash',
        input: { command: String(item.command || '') },
        output,
        failed,
        errorMessage
      })
      continue
    }
    if (kind === 'fileChange') {
      const changes = Array.isArray(item.changes) ? item.changes : []
      if (!changes.length) continue
      const paths = changes.map(change => change?.path).filter(Boolean)
      const failed = item.status && item.status !== 'completed' && item.status !== 'success'
      turn.entries.push({
        kind: 'tool',
        id: String(item.id || row.item_id || ''),
        time: started,
        endTime: completed,
        name: 'apply_patch',
        input: { path: paths[0] || '', ...(paths.length > 1 ? { paths } : {}) },
        output: changeSummaries(changes),
        failed: Boolean(failed),
        errorMessage: failed ? '修改文件失败' : ''
      })
      continue
    }
    if (kind === 'mcpToolCall') {
      const failed = item.status === 'failed' || Boolean(item.error)
      const output = toolResultText(item.result) || toolResultText(item.error)
      const errorMessage = toolResultText(item.error) || (failed ? output : '') || '工具调用失败'
      turn.entries.push({
        kind: 'tool',
        id: String(item.id || row.item_id || ''),
        time: started,
        endTime: completed,
        name: `${item.server || 'mcp'}/${item.tool || 'tool'}`,
        input: sanitizeToolInput(item.arguments),
        output,
        failed,
        errorMessage
      })
      continue
    }
    if (kind === 'dynamicToolCall') {
      const failed = item.status === 'failed' || item.success === false
      const output = toolResultText(Array.isArray(item.contentItems) ? item.contentItems.map(entry => ({ text: entry?.text || '' })) : '')
      turn.entries.push({
        kind: 'tool',
        id: String(item.id || row.item_id || ''),
        time: started,
        endTime: completed,
        name: String(item.tool || 'tool'),
        input: sanitizeToolInput(item.arguments),
        output,
        failed,
        errorMessage: failed ? (output || '工具调用失败') : ''
      })
      continue
    }
    if (kind === 'webSearch') {
      const action = item.action && typeof item.action === 'object' ? item.action : {}
      const query = String(item.query || action.query || action.url || (Array.isArray(action.queries) ? action.queries.join('\n') : ''))
      const results = Array.isArray(item.results) ? item.results : []
      const output = results.map(result => [result?.title, result?.url].filter(Boolean).join('\n') + (result?.snippet ? `\n${result.snippet}` : '')).filter(Boolean).join('\n\n')
      turn.entries.push({
        kind: 'tool',
        id: String(item.id || row.item_id || ''),
        time: started,
        endTime: completed,
        name: 'web_search',
        input: { query },
        output,
        failed: false,
        errorMessage: ''
      })
      continue
    }
    if (kind === 'imageView') {
      turn.entries.push({
        kind: 'tool',
        id: String(item.id || row.item_id || ''),
        time: started,
        endTime: completed,
        name: 'view_image',
        input: { path: String(item.path || '') },
        output: '',
        failed: false,
        errorMessage: ''
      })
      continue
    }
  }
  return turns.filter(turn => turn.entries.length)
}

function buildTurnsFromRolloutLines(lines) {
  const turns = []
  let current = null
  let pending = new Map()
  let meta = {}
  let model = ''
  const ensureTurn = () => {
    if (current) return current
    current = { id: `turn-${turns.length}`, status: 'completed', error: '', startedAt: 0, completedAt: 0, entries: [] }
    turns.push(current)
    return current
  }
  const closeTurn = (status, completedAt, error = '') => {
    if (!current) return
    if (completedAt) current.completedAt = completedAt
    if (status) current.status = status
    if (error) current.error = error
    current = null
  }
  for (const raw of lines) {
    const line = parseJson(raw, null)
    if (!line) continue
    const type = String(line.type || '')
    const payload = line.payload && typeof line.payload === 'object' ? line.payload : {}
    const ts = msOf(line.timestamp, 0)
    if (type === 'session_meta') {
      if (!meta.id) meta = payload
      continue
    }
    if (type === 'turn_context') {
      if (payload.model) model = String(payload.model)
      continue
    }
    if (type === 'event_msg') {
      const eventType = String(payload.type || '')
      if (eventType === 'task_started') {
        if (current && !current.entries.length) { current.id = String(payload.turn_id || current.id); current.startedAt = epochMs(payload.started_at, ts || current.startedAt) }
        else {
          closeTurn('completed', ts)
          current = { id: String(payload.turn_id || `turn-${turns.length}`), status: 'completed', error: '', startedAt: epochMs(payload.started_at, ts), completedAt: 0, entries: [] }
          turns.push(current)
        }
        continue
      }
      if (eventType === 'task_complete') {
        closeTurn('completed', epochMs(payload.completed_at, ts))
        continue
      }
      if (eventType === 'task_aborted' || eventType === 'turn_aborted') {
        closeTurn('interrupted', ts)
        continue
      }
      continue
    }
    if (type !== 'response_item') continue
    const itemType = String(payload.type || '')
    if (itemType === 'message') {
      const role = String(payload.role || '')
      if (role !== 'user' && role !== 'assistant') continue
      const rawText = contentText(payload.content)
      const text = role === 'user' ? normalizeRolloutUserText(rawText) : rawText
      if (!text.trim()) continue
      const turn = ensureTurn()
      if (!turn.startedAt) turn.startedAt = ts
      const entries = turn.entries
      const last = entries[entries.length - 1]
      const normalized = normalizeUserText(text)
      if (last && last.kind === (role === 'user' ? 'user' : 'text') && normalizeUserText(last.text) === normalized) continue
      if (role === 'user') entries.push({ kind: 'user', id: String(payload.id || ''), time: ts, text })
      else entries.push({ kind: 'text', id: String(payload.id || ''), time: ts, text })
      continue
    }
    if (itemType === 'reasoning') {
      const text = reasoningText(payload)
      if (!text.trim()) continue
      const turn = ensureTurn()
      if (!turn.startedAt) turn.startedAt = ts
      const entries = turn.entries
      const last = entries[entries.length - 1]
      if (last && last.kind === 'reasoning' && last.text === text) continue
      entries.push({ kind: 'reasoning', id: String(payload.id || ''), time: ts, endTime: ts, text })
      continue
    }
    if (itemType === 'web_search_call') {
      const turn = ensureTurn()
      if (!turn.startedAt) turn.startedAt = ts
      const action = payload.action && typeof payload.action === 'object' ? payload.action : {}
      const query = String(action.query || (Array.isArray(action.queries) ? action.queries.join('\n') : '') || action.url || '')
      turn.entries.push({
        kind: 'tool',
        id: String(payload.id || payload.call_id || ''),
        time: ts,
        endTime: ts,
        name: 'web_search',
        input: { query },
        output: '',
        failed: false,
        errorMessage: ''
      })
      continue
    }
    if (itemType === 'function_call' || itemType === 'custom_tool_call') {
      const turn = ensureTurn()
      if (!turn.startedAt) turn.startedAt = ts
      const callId = String(payload.call_id || payload.id || `call-${turn.entries.length}`)
      let name
      let input
      if (itemType === 'custom_tool_call') {
        name = String(payload.name || 'exec')
        input = { command: truncate(String(payload.input || payload.arguments || ''), MAX_TOOL_INPUT) }
      } else {
        const args = parseJson(payload.arguments, null) || (payload.arguments && typeof payload.arguments === 'object' ? payload.arguments : {})
        const mapped = mapRolloutFunctionName(payload.name, args)
        name = mapped.name
        input = mapped.input
      }
      const entry = { kind: 'tool', id: callId, time: ts, endTime: ts, name, input: sanitizeToolInput(input), output: '', failed: false, errorMessage: '' }
      turn.entries.push(entry)
      pending.set(callId, entry)
      continue
    }
    if (itemType === 'function_call_output' || itemType === 'custom_tool_call_output') {
      const callId = String(payload.call_id || '')
      const entry = pending.get(callId)
      if (!entry) continue
      pending.delete(callId)
      let output = payload.output
      if (Array.isArray(output)) output = output.map(part => typeof part === 'string' ? part : String(part?.text || '')).join('\n')
      const text = typeof output === 'string' ? output : toolResultText(output)
      entry.output = text
      entry.endTime = Math.max(entry.time, ts)
      const exitMatch = text.match(/Process exited with code\s+(-?\d+)/)
      const scriptFailed = /^Script failed\b/i.test(text.trim())
      if ((exitMatch && exitMatch[1] !== '0') || scriptFailed) {
        entry.failed = true
        entry.errorMessage = exitMatch ? `命令执行失败（exit ${exitMatch[1]}）` : '工具执行失败'
      }
      continue
    }
  }
  return { turns: turns.filter(turn => turn.entries.length), meta, model }
}

function buildOpenCodeMessages(turns, options = {}) {
  const threadId = String(options.threadId || 'codex')
  const model = options.model || { providerID: 'openai', id: 'gpt-5' }
  const nextId = messageIdFactory(threadId)
  const messages = []
  let lastTime = 0
  const stamp = (value, fallback = 0) => {
    const num = Number(value) || 0
    const base = Number(fallback) || 0
    lastTime = Math.max(lastTime, num, base, 1)
    return lastTime
  }
  for (const turn of turns || []) {
    let assistant = null
    let partSeq = 0
    const flush = () => {
      if (!assistant) return
      const group = assistant
      assistant = null
      const content = group.content.filter(part => part.type !== 'text' || String(part.text || '').trim())
      if (!content.length) return
      const created = stamp(group.created, turn.startedAt)
      const completed = Math.max(created, group.completed || created)
      const message = {
        id: group.id,
        time: { created, completed },
        type: 'assistant',
        agent: 'build',
        model,
        content
      }
      if (content.some(part => part.type === 'tool')) message.finish = 'tool-calls'
      messages.push(message)
    }
    for (const entry of turn.entries || []) {
      if (entry.kind === 'user') {
        flush()
        messages.push({
          id: nextId(),
          time: { created: stamp(entry.time, turn.startedAt) },
          type: 'user',
          text: truncate(entry.text, MAX_TEXT)
        })
        continue
      }
      if (!assistant) assistant = { id: nextId(), created: stamp(entry.time, turn.startedAt), completed: 0, content: [] }
      if (entry.kind === 'text') {
        assistant.content.push({ type: 'text', text: truncate(entry.text, MAX_TEXT) })
        assistant.completed = Math.max(assistant.completed, stamp(entry.time, assistant.created))
        continue
      }
      if (entry.kind === 'reasoning') {
        const start = stamp(entry.time, assistant.created)
        const end = Math.max(start, Number(entry.endTime) || start)
        assistant.content.push({ type: 'reasoning', text: truncate(entry.text, MAX_REASONING), time: { created: start, completed: end } })
        assistant.completed = Math.max(assistant.completed, end)
        lastTime = Math.max(lastTime, end)
        continue
      }
      if (entry.kind === 'tool') {
        const start = Math.max(assistant.created, stamp(entry.time, assistant.created))
        const end = Math.max(start, Number(entry.endTime) || start)
        const output = truncate(entry.output || (entry.failed ? entry.errorMessage : ''), MAX_TOOL_OUTPUT)
        const state = {
          status: entry.failed ? 'error' : 'completed',
          input: sanitizeToolInput(entry.input),
          content: [{ type: 'text', text: output }]
        }
        if (entry.failed) state.error = { type: 'unknown', message: truncate(entry.errorMessage || entry.output || '工具执行失败', 2000) }
        assistant.content.push({
          type: 'tool',
          id: String(entry.id || `${assistant.id}:tool:${partSeq}`),
          name: String(entry.name || 'tool'),
          state,
          time: { created: start, ran: start, completed: end }
        })
        partSeq += 1
        assistant.completed = Math.max(assistant.completed, end)
        lastTime = Math.max(lastTime, end)
      }
    }
    flush()
    if ((turn.entries || []).length) {
      const end = stamp(turn.completedAt || lastTime, lastTime)
      const outcome = outcomeOfStatus(turn.status)
      const idle = { id: nextId(), time: { created: end }, type: 'idle', outcome }
      if (outcome === 'failed' && turn.error) idle.error = { type: 'unknown', message: truncate(turn.error, MAX_SUMMARY) }
      messages.push(idle)
    }
  }
  return messages
}

function firstEntryTime(turns) {
  for (const turn of turns || []) for (const entry of turn.entries || []) if (entry.time) return entry.time
  return 0
}

function lastEntryTime(turns) {
  let last = 0
  for (const turn of turns || []) {
    if (turn.completedAt) last = Math.max(last, turn.completedAt)
    for (const entry of turn.entries || []) last = Math.max(last, entry.endTime || entry.time || 0)
  }
  return last
}

class CodexImportService {
  constructor(options = {}) {
    this.home = options.home || process.env.HOME || os.homedir()
    this.codexHome = options.codexHome || process.env.CODEX_HOME || path.join(this.home, '.codex')
    this.chatService = options.chatService || null
    this.kernel = options.kernel || null
    this.opencodeDbPath = options.opencodeDbPath || ''
    this.resolveProjectRoots = typeof options.resolveProjectRoots === 'function' ? options.resolveProjectRoots : () => []
    this.emit = typeof options.emit === 'function' ? options.emit : () => {}
    this.cache = null
  }

  available() {
    try { return fs.statSync(this.codexHome).isDirectory() } catch { return false }
  }

  findCodexDb(prefix) {
    try {
      const names = fs.readdirSync(this.codexHome)
        .filter(name => name.startsWith(prefix) && name.endsWith('.sqlite'))
        .sort((a, b) => {
          const left = Number((a.match(/_(\d+)\.sqlite$/) || [])[1] || 0)
          const right = Number((b.match(/_(\d+)\.sqlite$/) || [])[1] || 0)
          return right - left
        })
      return names.length ? path.join(this.codexHome, names[0]) : ''
    } catch { return '' }
  }

  openReadonly(file) {
    if (!file) return null
    try { return new Database(file, { readonly: true, fileMustExist: true, timeout: 3000 }) } catch { return null }
  }

  buildRolloutIndex() {
    const index = new Map()
    const walk = dir => {
      let entries = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) { walk(full); continue }
        if (!/^rollout-.*\.jsonl(\.zst)?$/.test(entry.name)) continue
        const match = entry.name.match(UUID_PATTERN)
        if (!match) continue
        const id = match[0].toLowerCase()
        const list = index.get(id) || []
        list.push(full)
        index.set(id, list)
      }
    }
    walk(path.join(this.codexHome, 'sessions'))
    walk(path.join(this.codexHome, 'archived_sessions'))
    return index
  }

  pickRolloutFile(id, preferred = '', index = null) {
    const map = index || this.buildRolloutIndex()
    const list = map.get(String(id || '').toLowerCase()) || []
    if (!list.length) return ''
    if (preferred) {
      const exact = list.find(file => file === preferred)
      if (exact) return exact
      const base = path.basename(String(preferred)).replace(/\.zst$/, '')
      const byName = list.find(file => path.basename(file).replace(/\.zst$/, '') === base)
      if (byName) return byName
    }
    const jsonl = list.find(file => file.endsWith('.jsonl'))
    if (jsonl) return jsonl
    let best = list[0]
    let bestTime = 0
    for (const file of list) {
      try {
        const mtime = fs.statSync(file).mtimeMs
        if (mtime > bestTime) { best = file; bestTime = mtime }
      } catch { /* ignore */ }
    }
    return best
  }

  readHistoryStats(historyDb) {
    const stats = new Map()
    if (!historyDb) return stats
    try {
      const rows = historyDb.prepare(`
        SELECT thread_id, COUNT(*) AS items,
          SUM(CASE WHEN item_type = 'userMessage' THEN 1 ELSE 0 END) AS turns,
          MIN(created_at_ms) AS first_at, MAX(created_at_ms) AS last_at
        FROM thread_items GROUP BY thread_id
      `).all()
      for (const row of rows) {
        stats.set(row.thread_id, {
          items: Number(row.items) || 0,
          turns: Number(row.turns) || 0,
          firstAt: Number(row.first_at) || 0,
          lastAt: Number(row.last_at) || 0
        })
      }
    } catch { /* older or partially migrated history DB */ }
    return stats
  }

  historyOnlyTitle(historyDb, threadId) {
    if (!historyDb) return ''
    try {
      const row = historyDb.prepare(`
        SELECT item_json FROM thread_items
        WHERE thread_id = ? AND item_type = 'userMessage'
        ORDER BY rollout_ordinal LIMIT 1
      `).get(threadId)
      const item = parseJson(row?.item_json, null)
      const text = item ? userMessageParts(item) : ''
      return cleanTitle(normalizeUserText(text).split('\n').find(line => line.trim()) || '')
    } catch { return '' }
  }

  readImportedMap() {
    const map = new Map()
    if (!this.chatService?.db) return map
    try {
      const rows = this.chatService.db.prepare("SELECT id, project_id FROM chat_sessions WHERE id LIKE 'opencode:ses_codex_%'").all()
      for (const row of rows) map.set(row.id, row.project_id || null)
    } catch { /* ignore */ }
    const kernelDb = this.openReadonly(this.opencodeDbPath)
    if (kernelDb) {
      try {
        const rows = kernelDb.prepare("SELECT id FROM session_v2 WHERE id LIKE 'ses_codex_%'").all()
        for (const row of rows) {
          const id = `opencode:${row.id}`
          if (!map.has(id)) map.set(id, null)
        }
      } catch { /* ignore */ } finally {
        try { kernelDb.close() } catch { /* ignore */ }
      }
    }
    return map
  }

  // Codex 侧边栏的项目归类：桌面端存在 .codex-global-state.json（local-projects + thread-project-assignments），
  // 新版还可能在 state_5.sqlite 的 projects/project_roots 表里。两者都读，按项目 id 去重。
  readCodexCatalog(stateDb) {
    const catalog = { projects: [], order: [], assignments: new Map(), projectless: new Set() }
    const statePath = path.join(this.codexHome, '.codex-global-state.json')
    let state = null
    try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')) } catch { state = null }
    const byId = new Map()
    const addProject = (id, name, rootPaths) => {
      const key = String(id || '')
      if (!key || byId.has(key)) return byId.get(key) || null
      const roots = (Array.isArray(rootPaths) ? rootPaths : []).map(String).filter(Boolean)
      const project = { id: key, name: String(name || path.basename(roots[0] || '') || '未命名项目'), rootPaths: [...new Set(roots)] }
      byId.set(key, project)
      catalog.projects.push(project)
      return project
    }
    if (state) {
      const local = state['local-projects']
      if (local && typeof local === 'object') {
        for (const item of Object.values(local)) {
          if (item && typeof item === 'object') addProject(item.id, item.name, item.rootPaths)
        }
      }
      const assignments = state['thread-project-assignments']
      if (assignments && typeof assignments === 'object') {
        for (const [threadId, value] of Object.entries(assignments)) {
          const projectId = String(value?.projectId || '')
          if (threadId && projectId) catalog.assignments.set(String(threadId).toLowerCase(), projectId)
        }
      }
      for (const id of Array.isArray(state['projectless-thread-ids']) ? state['projectless-thread-ids'] : []) {
        catalog.projectless.add(String(id).toLowerCase())
      }
      for (const id of Array.isArray(state['project-order']) ? state['project-order'] : []) {
        if (byId.has(String(id))) catalog.order.push(String(id))
      }
    }
    if (stateDb) {
      try {
        const projectRows = stateDb.prepare('SELECT id, name FROM projects ORDER BY position, id').all()
        const rootRows = stateDb.prepare('SELECT project_id, path FROM project_roots ORDER BY position, id').all()
        const rootsByProject = new Map()
        for (const row of rootRows) {
          const list = rootsByProject.get(String(row.project_id)) || []
          list.push(String(row.path))
          rootsByProject.set(String(row.project_id), list)
        }
        for (const row of projectRows) {
          const id = String(row.id)
          const name = String(row.name || '')
          const roots = rootsByProject.get(id) || []
          if (byId.has(id)) continue
          const duplicate = catalog.projects.find(project => project.name === name
            && (!roots.length || !project.rootPaths.length || roots.some(root => project.rootPaths.includes(root))))
          if (duplicate) {
            duplicate.rootPaths = [...new Set([...duplicate.rootPaths, ...roots])]
            continue
          }
          addProject(id, name, roots)
        }
      } catch { /* older state db without projects/project_roots */ }
    }
    if (catalog.order.length) {
      const rank = new Map(catalog.order.map((id, index) => [id, index]))
      catalog.projects.sort((a, b) => {
        const left = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER
        const right = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER
        return left - right
      })
    }
    return catalog
  }

  codexProjectForThread(catalog, threadId, cwd) {
    if (!catalog || !catalog.projects.length) return null
    const assigned = catalog.assignments.get(String(threadId || '').toLowerCase())
    if (assigned) {
      const project = catalog.projects.find(item => item.id === assigned)
      if (project) return project
    }
    const target = String(cwd || '').replace(/\/+$/, '')
    if (!target) return null
    let best = null
    for (const project of catalog.projects) {
      for (const root of project.rootPaths || []) {
        const base = String(root).replace(/\/+$/, '')
        if (!base) continue
        if (target === base || target.startsWith(`${base}/`)) {
          if (!best || base.length > best.length) best = { project, length: base.length }
        }
      }
    }
    return best?.project || null
  }

  matchProject(cwd) {
    if (!this.chatService || !cwd) return null
    try {
      return this.chatService.findProjectId(cwd) || this.chatService.findProjectByName(cwd) || null
    } catch { return null }
  }

  scan({ force = false } = {}) {
    if (!this.available()) {
      return { available: false, codexHome: this.codexHome, codexProjects: [], threads: [], error: `没有找到 Codex 数据目录：${this.codexHome}` }
    }
    if (!force && this.cache && Date.now() - this.cache.at < SCAN_CACHE_MS) return this.cache.payload
    const stateDb = this.openReadonly(this.findCodexDb('state_'))
    const historyDb = this.openReadonly(this.findCodexDb('thread_history_'))
    let payload
    try {
      let stateRows = []
      if (stateDb) {
        try { stateRows = stateDb.prepare('SELECT * FROM threads ORDER BY updated_at DESC').all() } catch { stateRows = [] }
      }
      const stats = this.readHistoryStats(historyDb)
      const rollout = this.buildRolloutIndex()
      const imported = this.readImportedMap()
      const catalog = this.readCodexCatalog(stateDb)
      const threads = []
      const seen = new Set()
      const addThread = row => {
        if (seen.has(String(row.id))) return
        seen.add(String(row.id))
        const ocId = codexOpenCodeId(row.id)
        const rowId = `opencode:${ocId}`
        const codexProject = this.codexProjectForThread(catalog, row.id, row.cwd)
        threads.push({
          ...row,
          codexProjectId: codexProject?.id || '',
          codexProjectName: codexProject?.name || '',
          imported: imported.has(rowId),
          importedProjectId: imported.get(rowId) || null,
          projectId: row.cwd ? this.matchProject(row.cwd) : null
        })
      }
      for (const row of stateRows) {
        if (isSubagentThread(row)) { seen.add(String(row.id)); continue }
        const stat = stats.get(row.id)
        const rolloutFile = this.pickRolloutFile(row.id, row.rollout_path || '', rollout)
        const hasHistory = Boolean(stat && stat.items > 0)
        if (!hasHistory && !rolloutFile) continue
        addThread({
          id: String(row.id),
          title: threadTitle(row),
          cwd: String(row.cwd || ''),
          createdAt: epochMs(row.created_at_ms, epochMs(row.created_at, 0)) || stat?.firstAt || 0,
          updatedAt: epochMs(row.updated_at_ms, epochMs(row.updated_at, 0)) || stat?.lastAt || 0,
          archived: Boolean(row.archived),
          model: String(row.model || ''),
          source: sourceLabel(row),
          tokensUsed: Number(row.tokens_used || 0) || 0,
          turns: stat ? stat.turns : 0,
          items: stat ? stat.items : 0,
          hasHistory: true,
          rolloutPath: rolloutFile
        })
      }
      // thread_history 里有记录但 state_5 已找不到的旧对话（被删/迁移过），也列出以便导入。
      for (const [threadId, stat] of stats) {
        if (seen.has(threadId) || !stat.items) continue
        const title = this.historyOnlyTitle(historyDb, threadId) || '未命名对话'
        addThread({
          id: String(threadId),
          title,
          cwd: '',
          createdAt: stat.firstAt,
          updatedAt: stat.lastAt,
          archived: false,
          model: '',
          source: 'Codex',
          tokensUsed: 0,
          turns: stat.turns,
          items: stat.items,
          hasHistory: true,
          rolloutPath: ''
        })
      }
      threads.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      const codexProjects = catalog.projects.map(project => ({
        id: project.id,
        name: project.name,
        rootPaths: project.rootPaths || [],
        threadCount: threads.filter(thread => thread.codexProjectId === project.id).length
      }))
      payload = {
        available: true,
        codexHome: this.codexHome,
        scannedAt: Date.now(),
        total: threads.length,
        codexProjects,
        threads,
        ...(historyDb || rollout.size ? {} : { error: '没有找到可读取的 Codex 会话数据' })
      }
    } finally {
      try { stateDb?.close() } catch { /* ignore */ }
      try { historyDb?.close() } catch { /* ignore */ }
    }
    this.cache = { at: Date.now(), payload }
    return payload
  }

  findThread(threadId, options = {}) {
    const id = String(threadId || '').toLowerCase()
    if (!id) return null
    const list = this.scan({ force: Boolean(options.force) })
    return (list.threads || []).find(thread => thread.id.toLowerCase() === id) || null
  }

  previewHistory(thread) {
    const db = this.openReadonly(this.findCodexDb('thread_history_'))
    if (!db) return null
    try {
      const exists = db.prepare("SELECT 1 AS hit FROM thread_items WHERE thread_id = ? AND item_type IN ('userMessage', 'agentMessage') LIMIT 1").get(thread.id)
      if (!exists) return null
      const rows = db.prepare(`
        SELECT item_type, item_json, created_at_ms FROM thread_items
        WHERE thread_id = ? AND item_type IN ('userMessage', 'agentMessage')
        ORDER BY rollout_ordinal DESC LIMIT ?
      `).all(thread.id, PREVIEW_LIMIT)
      rows.reverse()
      const messages = []
      for (const row of rows) {
        const item = parseJson(row.item_json, null)
        if (!item) continue
        if (row.item_type === 'userMessage') {
          const text = userMessageParts(item).trim()
          if (text) messages.push({ role: 'user', text: truncate(text, PREVIEW_CHARS), time: Number(row.created_at_ms) || 0 })
        } else {
          const text = String(item.text || '').trim()
          if (text) messages.push({ role: 'assistant', text: truncate(text, PREVIEW_CHARS), time: Number(row.created_at_ms) || 0 })
        }
      }
      const total = Number(db.prepare("SELECT COUNT(*) AS count FROM thread_items WHERE thread_id = ? AND item_type IN ('userMessage', 'agentMessage')").get(thread.id)?.count) || messages.length
      return { messages, total }
    } catch { return null } finally {
      try { db.close() } catch { /* ignore */ }
    }
  }

  previewRollout(thread) {
    const file = this.resolveThreadRollout(thread)
    if (!file) return null
    const turns = this.loadRolloutTurns(file)
    if (!turns.length) return null
    const messages = []
    for (const turn of turns || []) {
      for (const entry of turn.entries || []) {
        if (entry.kind === 'user') messages.push({ role: 'user', text: truncate(entry.text, PREVIEW_CHARS), time: entry.time || 0 })
        else if (entry.kind === 'text') messages.push({ role: 'assistant', text: truncate(entry.text, PREVIEW_CHARS), time: entry.time || 0 })
      }
    }
    return { messages: messages.slice(-PREVIEW_LIMIT), total: messages.length }
  }

  preview(input) {
    const threadId = typeof input === 'string' ? input : input?.id
    const thread = this.findThread(threadId)
    if (!thread) return { ok: false, error: '没有找到这个 Codex 对话' }
    // Rollout JSONL 是全量记录；thread_history 只是 Codex 自己的分页投影，缺命令执行等条目。
    const result = this.previewRollout(thread) || this.previewHistory(thread) || { messages: [], total: 0 }
    return { ok: true, thread, messages: result.messages || [], total: result.total || 0, truncated: (result.total || 0) > (result.messages || []).length }
  }

  loadRolloutTurns(file) {
    let raw
    try {
      const buffer = fs.readFileSync(file)
      raw = file.endsWith('.zst') ? zlib.zstdDecompressSync(buffer) : buffer
    } catch { return [] }
    const lines = raw.toString('utf8').split('\n').filter(Boolean)
    const parsed = buildTurnsFromRolloutLines(lines)
    return parsed.turns || []
  }

  resolveThreadRollout(thread) {
    if (thread.rolloutPath) return thread.rolloutPath
    if (!this.rolloutIndex) this.rolloutIndex = this.buildRolloutIndex()
    return this.pickRolloutFile(thread.id, '', this.rolloutIndex)
  }

  // 优先读完整 rollout（含全部工具调用与思考）；只有 rollout 缺失/解析为空时才退回
  // thread_history，避免「导入后只剩部分消息」。
  loadTurns(thread) {
    const file = this.resolveThreadRollout(thread)
    if (file) {
      const turns = this.loadRolloutTurns(file)
      if (turns.length) return turns
    }
    const historyDb = this.openReadonly(this.findCodexDb('thread_history_'))
    if (historyDb) {
      try {
        const hasItems = historyDb.prepare('SELECT 1 AS hit FROM thread_items WHERE thread_id = ? LIMIT 1').get(thread.id)
        if (hasItems) {
          const turnRows = historyDb.prepare('SELECT turn_id, status, error_json, started_at, completed_at FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal').all(thread.id)
          const itemRows = historyDb.prepare('SELECT turn_id, rollout_ordinal, item_type, item_id, created_at_ms, started_at_ms, completed_at_ms, item_json FROM thread_items WHERE thread_id = ? ORDER BY rollout_ordinal').all(thread.id)
          return buildTurnsFromHistoryRows(turnRows, itemRows)
        }
      } catch { /* history unavailable */ } finally {
        try { historyDb.close() } catch { /* ignore */ }
      }
    }
    return []
  }

  resolveProject(thread, requestedProjectId) {
    let projectId = Number(requestedProjectId)
    if (!Number.isSafeInteger(projectId) || projectId <= 0) projectId = 0
    if (!projectId) projectId = Number(thread.projectId) || 0
    if (!projectId) return null
    try {
      const row = this.chatService?.db?.prepare('SELECT id, name FROM projects WHERE id = ?').get(projectId)
      return row ? { id: row.id, name: row.name } : null
    } catch { return null }
  }

  resolveDirectory(thread, project) {
    const cwd = String(thread.cwd || '').trim()
    let roots = []
    try { roots = (this.resolveProjectRoots(project.id) || []).filter(Boolean) } catch { roots = [] }
    const normalized = cwd.replace(/\/+$/, '')
    if (normalized && roots.some(root => normalized === String(root).replace(/\/+$/, '') || normalized.startsWith(`${String(root).replace(/\/+$/, '')}/`))) return cwd
    if (roots.length) return roots[0]
    try { if (cwd && fs.statSync(cwd).isDirectory()) return cwd } catch { /* keep looking */ }
    return this.home || '/'
  }

  buildPayload(thread, project) {
    const turns = this.loadTurns(thread)
    if (!turns.length) return { messages: [], payload: null, turns: 0 }
    const modelId = thread.model || 'gpt-5'
    const model = { providerID: 'openai', id: modelId }
    const messages = buildOpenCodeMessages(turns, { threadId: thread.id, model })
    if (!messages.length) return { messages: [], payload: null, turns: turns.length }
    const directory = this.resolveDirectory(thread, project)
    const ocId = codexOpenCodeId(thread.id)
    const created = thread.createdAt || firstEntryTime(turns) || Date.now()
    const updated = Math.max(created, thread.updatedAt || lastEntryTime(turns) || created)
    const tokensUsed = Math.max(0, Number(thread.tokensUsed) || 0)
    return {
      ocId,
      turns: turns.length,
      messages,
      payload: {
        info: {
          id: ocId,
          projectID: '0000000000000000000000000000000000000000',
          cost: 0,
          tokens: { input: tokensUsed, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created, updated },
          title: thread.title || '未命名对话',
          metadata: {
            bongproject: {
              migratedFrom: 'codex',
              codexThreadId: thread.id,
              codexCwd: thread.cwd || '',
              codexModel: modelId
            }
          },
          location: { directory }
        },
        messages,
        location: { directory }
      }
    }
  }

  patchOpenCodeTimes(ocId, created, updated, archived) {
    if (!this.opencodeDbPath || !fs.existsSync(this.opencodeDbPath)) return
    let db = null
    try {
      db = new Database(this.opencodeDbPath, { timeout: 4000 })
      if (archived) {
        db.prepare('UPDATE session_v2 SET time_created = ?, time_updated = ?, time_archived = COALESCE(time_archived, ?) WHERE id = ?')
          .run(created, updated, Date.now(), ocId)
      } else {
        db.prepare('UPDATE session_v2 SET time_created = ?, time_updated = ?, time_archived = NULL WHERE id = ?')
          .run(created, updated, ocId)
      }
    } catch { /* 时间戳修正失败不影响导入 */ } finally {
      try { db?.close() } catch { /* ignore */ }
    }
  }

  async importThreads(input = {}) {
    const ids = Array.from(new Set((Array.isArray(input.ids) ? input.ids : [input.ids]).map(value => String(value || '').toLowerCase()).filter(Boolean)))
    if (!ids.length) throw new Error('没有选择要导入的 Codex 对话')
    if (!this.kernel) throw new Error('OpenCode 内核不可用')
    const requestedProjectId = Number(input.projectId)
    const explicitProjectId = Number.isSafeInteger(requestedProjectId) && requestedProjectId > 0 ? requestedProjectId : 0
    const status = await this.kernel.status(true).catch(error => ({ connected: false, error: error?.message || String(error) }))
    if (!status?.connected) throw new Error(status?.error || 'OpenCode 本地服务未启动')
    const list = this.scan({ force: false })
    const byId = new Map((list.threads || []).map(thread => [thread.id.toLowerCase(), thread]))
    const results = []
    const total = ids.length
    let index = 0
    for (const id of ids) {
      index += 1
      const thread = byId.get(id)
      const record = {
        id,
        title: thread?.title || id,
        status: '',
        error: '',
        opencodeId: codexOpenCodeId(id),
        rowId: '',
        projectId: null,
        messages: 0
      }
      results.push(record)
      this.emit({ phase: 'start', index, total, id, title: record.title })
      try {
        if (!thread) throw new Error('没有找到这个 Codex 对话')
        const project = this.resolveProject(thread, explicitProjectId)
        if (!project) throw new Error('没有匹配到 BongProject 项目，请先选择导入项目')
        record.projectId = project.id
        const ocId = record.opencodeId
        const rowId = `opencode:${ocId}`
        record.rowId = rowId
        let exists = false
        try {
          await this.kernel.request('GET', `/api/session/${encodeURIComponent(ocId)}`, { timeout: 10000 })
          exists = true
        } catch (error) {
          if (Number(error?.status) !== 404) throw error
        }
        if (exists) {
          record.status = 'existing'
          this.emit({ phase: 'done', index, total, id, title: record.title, status: 'existing', projectId: project.id })
          continue
        }
        const built = this.buildPayload(thread, project)
        if (!built.payload) throw new Error('这个 Codex 对话里没有可导入的消息')
        record.messages = built.messages.length
        await this.kernel.request('POST', '/api/experimental/session/import', { body: built.payload, timeout: 600000 })
        const metadata = {
          bongproject: {
            migratedFrom: 'codex',
            codexThreadId: thread.id,
            codexCwd: thread.cwd || '',
            codexModel: thread.model || '',
            projectId: project.id
          }
        }
        await this.kernel.request('PATCH', `/api/session/${encodeURIComponent(ocId)}`, {
          body: { metadata, ...(thread.archived ? { archived: true } : {}) },
          timeout: 15000
        }).catch(() => {})
        const created = built.payload.info.time.created
        const updated = built.payload.info.time.updated
        this.patchOpenCodeTimes(ocId, created, updated, thread.archived)
        const data = await this.kernel.getSessionSync(ocId)
        this.chatService.upsertOpenCodeSession(data.session || {}, data.messages || [], data.usage || [])
        this.chatService.db.prepare("UPDATE chat_sessions SET project_id = ?, link_mode = 'manual', is_archived = ?, cwd = ? WHERE id = ?")
          .run(project.id, thread.archived ? 1 : 0, String(data.session?.cwd || built.payload.location.directory || thread.cwd || ''), rowId)
        record.status = 'imported'
        this.emit({ phase: 'done', index, total, id, title: record.title, status: 'imported', projectId: project.id, messages: record.messages })
      } catch (error) {
        record.status = 'failed'
        record.error = String(error?.message || error)
        this.emit({ phase: 'done', index, total, id, title: record.title, status: 'failed', error: record.error })
      }
    }
    const summary = {
      imported: results.filter(item => item.status === 'imported').length,
      existing: results.filter(item => item.status === 'existing').length,
      failed: results.filter(item => item.status === 'failed').length,
      results
    }
    if (summary.imported + summary.existing > 0) {
      try {
        this.chatService.refreshProjectLinks()
        this.chatService.emitIndex({ updated: true })
      } catch { /* index refresh is best effort */ }
      this.invalidate()
    }
    return summary
  }

  invalidate() {
    this.cache = null
    this.rolloutIndex = null
  }
}

module.exports = {
  CodexImportService,
  codexOpenCodeId,
  buildTurnsFromHistoryRows,
  buildTurnsFromRolloutLines,
  buildOpenCodeMessages
}
