const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
// MCP 服务以 ELECTRON_RUN_AS_NODE 运行在打包后的 app.asar 里，那里没有 electron 模块；
// 只有对话框/打开链接这些 GUI 能力需要它，按需取。
function electronBinding() {
  try { return require('electron') || {} } catch { return {} }
}

function binaryPath() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'paper-watch', 'rrwatch-server') : '',
    path.join(__dirname, '..', '..', 'vendor', 'paper-watch', 'rrwatch-server'),
    path.join(__dirname, '..', '..', 'paper-watch', 'server', 'target', 'release', 'rrwatch-server')
  ]
  for (const candidate of candidates) {
    try {
      if (candidate && fs.statSync(candidate).isFile()) return candidate
    } catch { /* try the next location */ }
  }
  return ''
}

function normalizeArgs(args) {
  if (!args || typeof args !== 'object') return {}
  const out = {}
  for (const [key, value] of Object.entries(args)) {
    const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
    out[normalized] = value
  }
  return out
}

class PaperWatchService {
  constructor({ databasePath, legacyDbPath, windowGetter, onEvent, onNotify } = {}) {
    this.databasePath = databasePath || ''
    this.legacyDbPath = legacyDbPath || ''
    this.windowGetter = windowGetter || (() => null)
    this.onEvent = onEvent || null
    this.onNotify = onNotify || null
    this.child = null
    this.pending = new Map()
    this.disposed = false
  }

  start() {
    if (this.child && this.child.exitCode === null) return
    const binary = binaryPath()
    if (!binary) throw new Error('未能找到 Paper Watch 后端程序')
    const env = { ...process.env }
    if (!env.RRWATCH_DATA_DIR && !env.RRWATCH_DB_PATH && this.databasePath) {
      env.RRWATCH_DB_PATH = this.databasePath
      if (!env.RRWATCH_LEGACY_DB && this.legacyDbPath) env.RRWATCH_LEGACY_DB = this.legacyDbPath
    }
    const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'], env })
    this.child = child
    const lines = readline.createInterface({ input: child.stdout })
    lines.on('line', line => this.handleLine(line))
    child.stderr.on('data', chunk => {
      const text = String(chunk).trim()
      if (text) console.error('[paper-watch]', text)
    })
    child.on('error', error => {
      this.rejectAll(new Error(`Paper Watch 后端启动失败：${error.message}`))
      if (this.child === child) this.child = null
    })
    child.on('exit', (code, signal) => {
      if (this.child === child) this.child = null
      this.rejectAll(new Error(`Paper Watch 后端已退出（${signal || code}）`))
    })
  }

  handleLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.type === 'response') {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (Object.prototype.hasOwnProperty.call(message, 'error')) pending.reject(new Error(message.error))
      else pending.resolve(message.result)
      return
    }
    if (message.type === 'event') {
      this.onEvent?.({ event: message.event, payload: message.payload })
      return
    }
    if (message.type === 'notify') {
      this.onNotify?.({ title: message.title, body: message.body })
    }
  }

  rejectAll(error) {
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }

  invoke(command, args = {}) {
    if (this.disposed) return Promise.reject(new Error('Paper Watch 后端已关闭'))
    try {
      this.start()
    } catch (error) {
      return Promise.reject(error)
    }
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      const line = JSON.stringify({ id, cmd: command, args: normalizeArgs(args) }) + '\n'
      try {
        this.child.stdin.write(line)
      } catch (error) {
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  async openDialog(options = {}) {
    const { dialog } = electronBinding()
    if (!dialog) return null
    const properties = []
    if (options.directory) properties.push('openDirectory')
    if (options.multiple) properties.push('multiSelections')
    if (!properties.length) properties.push('openFile')
    const result = await dialog.showOpenDialog(this.windowGetter?.() || null, {
      title: options.title || undefined,
      defaultPath: options.defaultPath || undefined,
      filters: options.filters || undefined,
      properties
    })
    if (result.canceled || !result.filePaths.length) return null
    return options.multiple ? result.filePaths : result.filePaths[0]
  }

  async saveDialog(options = {}) {
    const { dialog } = electronBinding()
    if (!dialog) return null
    const result = await dialog.showSaveDialog(this.windowGetter?.() || null, {
      title: options.title || undefined,
      defaultPath: options.defaultPath || undefined,
      filters: options.filters || undefined
    })
    return result.canceled ? null : result.filePath
  }

  async openExternal(url) {
    const { shell } = electronBinding()
    if (!shell) throw new Error('当前环境不支持打开外部链接')
    const parsed = new URL(String(url || ''))
    if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) throw new Error('不支持的链接')
    await shell.openExternal(parsed.href)
    return true
  }

  async openPath(target) {
    const { shell } = electronBinding()
    if (!shell) throw new Error('当前环境不支持打开文件')
    const error = await shell.openPath(String(target || ''))
    if (error) throw new Error(error)
    return true
  }

  dispose() {
    this.disposed = true
    const child = this.child
    this.child = null
    this.rejectAll(new Error('Paper Watch 后端已关闭'))
    if (child && child.exitCode === null) {
      try { child.kill('SIGTERM') } catch { /* 已经退出 */ }
    }
  }
}

module.exports = { PaperWatchService }
