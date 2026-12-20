const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const REQUEST_TIMEOUT = 5 * 60 * 1000

class PdfEngineService {
  constructor(options = {}) {
    this.child = null
    this.starting = null
    this.sequence = 0
    this.pending = new Map()
    this.buffer = ''
    this.stderr = ''
    this.binary = options.binary || process.env.BONG_PDF_ENGINE_BINARY || this.findBinary()
  }

  findBinary() {
    const name = process.platform === 'win32' ? 'BongPdfEngine.exe' : 'BongPdfEngine'
    const candidates = [
      path.join(process.resourcesPath || '', 'pdf-engine', name),
      path.join(__dirname, '..', '..', 'pdf-engine', 'publish', name)
    ]
    for (const candidate of candidates) {
      try {
        fs.accessSync(candidate, fs.constants.X_OK)
        return candidate
      } catch { /* try the next location */ }
    }
    return ''
  }

  async ensure() {
    if (this.child) return this.child
    if (this.starting) return this.starting
    this.starting = new Promise((resolve, reject) => {
      if (!this.binary) {
        reject(new Error('PDF 引擎尚未安装：请先运行 npm run build:engine'))
        return
      }
      const child = spawn(this.binary, [], {
        cwd: path.dirname(this.binary),
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, DOTNET_NOLOGO: '1' }
      })
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => this.onData(chunk))
      child.stderr.on('data', chunk => {
        this.stderr = `${this.stderr}${chunk}`.slice(-4000)
        if (process.env.BONG_PDF_ENGINE_LOG) process.stderr.write(chunk)
      })
      child.on('error', error => {
        this.child = null
        this.starting = null
        reject(error)
      })
      child.on('exit', code => {
        this.child = null
        this.starting = null
        const message = this.stderr.trim() || `PDF 引擎已退出（${code ?? 'unknown'}）`
        for (const [, pending] of this.pending) pending.reject(new Error(message))
        this.pending.clear()
      })
      child.once('spawn', () => {
        this.child = child
        this.starting = null
        resolve(child)
      })
    })
    return this.starting
  }

  onData(chunk) {
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index !== -1) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (line) this.onLine(line)
      index = this.buffer.indexOf('\n')
    }
  }

  onLine(line) {
    let message
    try { message = JSON.parse(line) } catch { return }
    const pending = this.pending.get(Number(message.id))
    if (!pending) return
    this.pending.delete(Number(message.id))
    clearTimeout(pending.timer)
    if (message.error) pending.reject(new Error(message.error.message || 'PDF 引擎请求失败'))
    else pending.resolve(message.result)
  }

  async request(method, params = {}) {
    await this.ensure()
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`PDF 引擎请求超时：${method}`))
      }, REQUEST_TIMEOUT)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  stop() {
    if (this.child) {
      try { this.child.stdin.end() } catch { /* already closed */ }
      try { this.child.kill() } catch { /* already exited */ }
      this.child = null
    }
    this.starting = null
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('PDF 引擎已关闭'))
    }
    this.pending.clear()
  }
}

module.exports = { PdfEngineService }
