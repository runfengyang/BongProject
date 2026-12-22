const { Worker } = require('node:worker_threads')

const IDLE_TERMINATE_MS = 60000
const CANCELED = Object.freeze({ canceled: true })

// 只读 database.db 的查询放到 worker 线程执行，避免同步 better-sqlite3 查询卡住主进程。
// 同一 key（通常是 projectId）的新请求会取代旧请求：排队中的直接返回 canceled；正在执行的
// 通过结束并重启 worker 来中断。
class DbWorkerService {
  constructor(options = {}) {
    this.workerPath = options.workerPath || ''
    this.dbPath = options.dbPath || ''
    this.keyOf = typeof options.keyOf === 'function' ? options.keyOf : payload => String(payload?.projectId || '')
    this.worker = null
    this.inflight = null
    this.pending = []
    this.seq = 0
    this.idleTimer = null
    this.disposed = false
  }

  startWorker() {
    const worker = new Worker(this.workerPath, { workerData: { dbPath: this.dbPath } })
    worker.on('message', message => this.handleMessage(worker, message))
    worker.on('error', error => this.handleFailure(worker, error))
    worker.on('exit', () => this.handleExit(worker))
    this.worker = worker
    return worker
  }

  handleMessage(worker, message) {
    if (worker !== this.worker) return
    const id = Number(message?.id) || 0
    const current = this.inflight
    if (!current || current.id !== id) return
    this.inflight = null
    if (message.ok) current.resolve(message.result)
    else current.reject(new Error(message.error || '查询失败'))
    this.pump()
    this.scheduleIdle()
  }

  handleFailure(worker, error) {
    if (worker !== this.worker) return
    this.teardownWorker(worker)
    this.settleInflight(error || new Error('查询进程异常'))
  }

  handleExit(worker) {
    if (worker !== this.worker) return
    this.teardownWorker(worker)
    this.settleInflight(new Error('查询进程已退出'))
  }

  teardownWorker(worker) {
    if (worker !== this.worker) return
    this.worker = null
    clearTimeout(this.idleTimer)
    this.idleTimer = null
    try {
      worker.removeAllListeners()
      worker.terminate().catch(() => {})
    } catch { /* ignore */ }
  }

  settleInflight(error) {
    const current = this.inflight
    this.inflight = null
    if (current) current.reject(error)
    this.pump()
  }

  request(payload = {}) {
    if (this.disposed) return Promise.resolve(CANCELED)
    const key = this.keyOf(payload)
    return new Promise((resolve, reject) => {
      if (key) {
        const kept = []
        for (const entry of this.pending) {
          if (entry.key === key) entry.resolve(CANCELED)
          else kept.push(entry)
        }
        this.pending = kept
        if (this.inflight && this.inflight.key === key) {
          const current = this.inflight
          this.inflight = null
          current.resolve(CANCELED)
          if (this.worker) this.teardownWorker(this.worker)
        }
      }
      this.pending.push({ id: ++this.seq, key, payload, resolve, reject })
      this.pump()
    })
  }

  pump() {
    if (this.disposed) return
    if (this.inflight) return
    if (!this.pending.length) { this.scheduleIdle(); return }
    const entry = this.pending.shift()
    let worker = this.worker
    if (!worker) {
      try {
        worker = this.startWorker()
      } catch (error) {
        entry.reject(error)
        this.pump()
        return
      }
    }
    clearTimeout(this.idleTimer)
    this.idleTimer = null
    this.inflight = entry
    worker.postMessage({ ...entry.payload, id: entry.id })
  }

  scheduleIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.pending.length || this.inflight || !this.worker) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      const worker = this.worker
      if (worker && !this.inflight && !this.pending.length) this.teardownWorker(worker)
    }, IDLE_TERMINATE_MS)
    this.idleTimer.unref?.()
  }

  dispose() {
    this.disposed = true
    clearTimeout(this.idleTimer)
    this.idleTimer = null
    for (const entry of this.pending) entry.resolve(CANCELED)
    this.pending = []
    const current = this.inflight
    this.inflight = null
    if (current) current.resolve(CANCELED)
    const worker = this.worker
    if (worker) this.teardownWorker(worker)
  }
}

module.exports = { DbWorkerService, CANCELED, IDLE_TERMINATE_MS }
