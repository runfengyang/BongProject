// LaTeX AI 工作记录小行的数据：把 OpenCode 内核规范化后的事件（item.started/updated/delta/ended、turn.ended）
// 整理成「当前一步 activity + 图标 icon + 最近完成的步骤 steps + 已用秒数 elapsed」，推给 TeXCraft 内嵌 AI 框显示。
const path = require('node:path')

function clip(text, max = 32) {
  const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim())
  if (chars.length <= max) return chars.join('')
  return `${chars.slice(0, max).join('')}…`
}

function firstClause(markdown) {
  for (const raw of String(markdown || '').split(/\r?\n/)) {
    const line = raw.replace(/^[#>*\-\s`]+/, '').replace(/[*`]/g, '').trim()
    if (!line) continue
    const clause = line.split(/[。！？!?]|\. /)[0].trim()
    if (clause) return clip(clause, 24)
  }
  return ''
}

function parseArgs(input) {
  if (input && typeof input === 'object') return input
  if (typeof input === 'string' && input.trim()) {
    try { const value = JSON.parse(input); if (value && typeof value === 'object') return value } catch { /* partial json */ }
  }
  return {}
}

const READ_TOOLS = new Set(['read', 'read_file'])
const WRITE_TOOLS = new Set(['write', 'write_file'])
const EDIT_TOOLS = new Set(['edit', 'edit_file', 'multiedit', 'apply_patch', 'patch', 'str_replace'])
const SEARCH_TOOLS = new Set(['grep', 'glob', 'search', 'web_search'])
const BASH_TOOLS = new Set(['bash', 'exec', 'exec_command', 'shell', 'local_shell'])

function describeTool(name, args = {}, display = {}, root = '') {
  const key = String(name || 'tool').toLowerCase()
  const filePath = String(display?.path || args.filePath || args.file_path || args.path || args.file || '')
  let rel = filePath
  if (filePath) {
    try {
      const r = path.relative(root, filePath)
      if (r && !r.startsWith('..') && !path.isAbsolute(r)) rel = r
    } catch { /* keep original */ }
    rel = String(rel).replace(/\\/g, '/')
  }
  const shortFile = clip(rel, 34)
  if (READ_TOOLS.has(key)) return { label: shortFile ? `读取 ${shortFile}` : '读取文件…', icon: 'doc' }
  if (WRITE_TOOLS.has(key)) return { label: shortFile ? `正在写入 ${shortFile}` : '准备写入文件…', icon: 'write' }
  if (EDIT_TOOLS.has(key)) return { label: shortFile ? `正在修改 ${shortFile}` : '准备修改文件…', icon: 'edit' }
  if (SEARCH_TOOLS.has(key)) {
    const pattern = String(args.pattern || args.query || args.regex || (args.path ? filePath : '') || '').trim()
    return { label: pattern ? `搜索 ${clip(pattern, 28)}` : '搜索相关内容…', icon: 'find' }
  }
  if (BASH_TOOLS.has(key)) {
    const cmd = String(display?.command || args.command || args.cmd || '').trim()
    return { label: cmd ? `运行 ${clip(cmd, 28)}` : '运行命令…', icon: 'term' }
  }
  if (key === 'webfetch') return { label: `抓取网页 ${clip(args.url || '', 28)}`, icon: 'find' }
  if (key === 'todowrite' || key === 'todoread' || key === 'todo_write' || key === 'update_plan') return { label: '更新任务待办清单', icon: 'todo' }
  if (key === 'agent' || key === 'task' || key === 'spawn_agent') return { label: `子任务 ${clip(args.description || args.title || '', 24)}`, icon: 'agent' }
  if (key === 'skill') return { label: `使用 Skill ${clip(args.name || '', 24)}`, icon: 'doc' }
  return { label: `调用工具 ${clip(name, 20)}`, icon: 'tool' }
}

class LatexAiProgress {
  constructor(root = '') {
    this.root = String(root || '')
    this.startedAt = Date.now()
    this.label = '已提交，正在连接模型…'
    this.icon = 'spin'
    this.reasoning = ''
    this.steps = []
    this.tools = new Map()
    this.doneToolIds = new Set()
    this.ended = false
    this.elapsed = 0
  }

  thinkingLabel() {
    if (this.tools.size > 0) return null
    const snippet = firstClause(this.reasoning)
    this.icon = 'spin'
    return snippet ? `思考中 · ${snippet}` : (this.reasoning ? '思考中 · 继续分析修改方案…' : '思考中 · 分析选中段落的上下文…')
  }

  onFrame(frame, now = Date.now()) {
    if (!frame || this.ended) return false
    const before = this.label + this.steps.length
    if (frame.type === 'item.delta' && frame.item_type === 'reasoning' && typeof frame.delta === 'string') {
      this.reasoning = (this.reasoning + frame.delta).slice(-1600)
      const t = this.thinkingLabel()
      if (t) this.label = t
    } else if (frame.type === 'item.started') {
      const type = frame.item?.type || ''
      const itemId = String(frame.item_id || '')
      if (type === 'reasoning') {
        const t = this.thinkingLabel()
        if (t) this.label = t
      } else if (type === 'tool_call' && itemId && !this.doneToolIds.has(itemId)) {
        const input = String(frame.item.input || '')
        const args = parseArgs(input)
        const info = describeTool(frame.item.name, args, frame.item.display || {}, this.root)
        if (this.tools.has(itemId)) {
          // 同一次 tool_call 的 input 分两次到达（input.started / tool.called）：只更新文案。
          const prev = this.tools.get(itemId)
          prev.args = Object.keys(args).length ? args : prev.args
          if (input) prev.input = input
          const updated = describeTool(frame.item.name, prev.args, frame.item.display || prev.display || {}, this.root)
          prev.label = updated.label
          prev.icon = updated.icon
          this.label = prev.label
          this.icon = prev.icon
        } else {
          const entry = { id: itemId, name: frame.item.name, label: info.label, icon: info.icon, args, display: frame.item.display || {}, input, startedAt: Number(frame.item.started_at) || now }
          this.tools.set(itemId, entry)
          this.label = entry.label
          this.icon = entry.icon
        }
      } else if (type === 'assistant_message' && this.tools.size === 0) {
        this.label = '正在组织修改说明…'
        this.icon = 'spin'
      }
    } else if (frame.type === 'item.updated' && frame.set && frame.set.input !== undefined) {
      const itemId = String(frame.item_id || '')
      const entry = this.tools.get(itemId)
      if (entry) {
        entry.input = String(frame.set.input || '')
        const args = parseArgs(entry.input)
        if (Object.keys(args).length) entry.args = { ...entry.args, ...args }
        const info = describeTool(entry.name, entry.args, entry.display, this.root)
        entry.label = info.label
        entry.icon = info.icon
        this.label = entry.label
        this.icon = entry.icon
      }
    } else if (frame.type === 'item.ended') {
      const itemId = String(frame.item_id || '')
      const entry = this.tools.get(itemId)
      if (entry && !this.doneToolIds.has(itemId)) {
        this.doneToolIds.add(itemId)
        this.tools.delete(itemId)
        const outcome = String(frame.item?.outcome || 'completed')
        const secs = Math.max(0.1, Math.round((now - entry.startedAt) / 100) / 10)
        const timeText = `${Number.isInteger(secs) ? secs : secs.toFixed(1)}s`
        this.steps.push({ text: entry.label, secs: timeText, failed: outcome !== 'completed', icon: entry.icon || 'tool' })
        if (this.steps.length > 20) this.steps.shift()
        const t = this.thinkingLabel()
        this.label = t || '思考中 · 继续处理结果…'
        this.icon = 'spin'
      } else if (frame.item?.type === 'assistant_message' && !this.tools.size) {
        const t = this.thinkingLabel()
        this.label = t || '思考中 · 整理修改结果…'
      }
    }
    return this.label + this.steps.length !== before
  }

  snapshot(now = Date.now()) {
    return {
      activity: this.label,
      icon: this.icon,
      steps: this.steps.slice(-4).map(item => ({ text: item.text, secs: item.secs, failed: item.failed, icon: item.icon || 'tool' })),
      elapsed: this.ended ? this.elapsed : Math.max(0, Math.floor((now - this.startedAt) / 1000))
    }
  }

  finish(status, error = '', now = Date.now()) {
    this.ended = true
    this.elapsed = Math.max(0, Math.round((now - this.startedAt) / 1000))
    this.tools.clear()
    if (status === 'done') {
      this.label = '正在把修改写入编辑器（流式替换）…'
      this.icon = 'spin'
    } else if (status === 'error') {
      this.label = `修改失败：${clip(error || 'OpenCode 未完成', 32)}`
      this.icon = 'err'
    } else {
      this.label = '已停止'
      this.icon = 'stop'
    }
    return this.snapshot(now)
  }
}

module.exports = { LatexAiProgress, describeTool, clip }
