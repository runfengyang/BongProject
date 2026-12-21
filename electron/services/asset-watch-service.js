const fs = require('node:fs')

// Watches the folder the user is looking at and batches its change notifications
// (adapted from Arke's watch_hub: debounce, max latency, oversized batches become a rescan).
class AssetWatchService {
  constructor(options = {}) {
    this.debounce = Math.max(20, Number(options.debounce) || 120)
    this.maxLatency = Math.max(this.debounce, Number(options.maxLatency) || 600)
    this.maxBatch = Math.max(2, Number(options.maxBatch) || 256)
    this.onBatch = typeof options.onBatch === 'function' ? options.onBatch : () => {}
    this.watches = new Map()
    this.seq = 0
  }

  subscribe(sender, input = {}) {
    if (!sender || typeof sender.send !== 'function') throw new Error('无效的窗口')
    const dirPath = String(input.dirPath || '')
    if (!dirPath || !path_isAbsolute(dirPath)) throw new Error('无效的监视路径')
    let info
    try { info = fs.statSync(dirPath) } catch { throw new Error('文件夹不存在') }
    if (!info.isDirectory()) throw new Error('只能监视文件夹')
    this.seq += 1
    const id = `aw-${this.seq}`
    let watcher
    try {
      watcher = fs.watch(dirPath, { persistent: false }, (_eventType, filename) => this.handleEvent(id, filename))
    } catch (error) {
      throw new Error(`无法监视文件夹：${error?.message || error}`)
    }
    const watch = {
      id,
      sender,
      projectId: input.projectId ?? null,
      sourceId: input.sourceId ?? null,
      relativePath: String(input.relativePath || ''),
      dirPath,
      watcher,
      pending: new Set(),
      timer: null,
      firstAt: 0
    }
    watcher.on?.('error', () => { this.fire(id, true) })
    this.watches.set(id, watch)
    return { id, dirPath, projectId: watch.projectId, sourceId: watch.sourceId, relativePath: watch.relativePath }
  }

  handleEvent(id, filename) {
    const watch = this.watches.get(id)
    if (!watch) return
    if (filename) watch.pending.add(String(filename))
    else watch.pending.add('')
    const now = Date.now()
    if (!watch.firstAt) watch.firstAt = now
    const delay = Math.max(0, Math.min(this.debounce, watch.firstAt + this.maxLatency - now))
    if (watch.timer) clearTimeout(watch.timer)
    watch.timer = setTimeout(() => this.fire(id, false), delay)
  }

  fire(id, rescan) {
    const watch = this.watches.get(id)
    if (!watch) return
    if (watch.timer) { clearTimeout(watch.timer); watch.timer = null }
    const batch = [...watch.pending]
    watch.pending.clear()
    watch.firstAt = 0
    const oversized = batch.length > this.maxBatch || batch.some(name => !name)
    const payload = {
      id,
      projectId: watch.projectId,
      sourceId: watch.sourceId,
      relativePath: watch.relativePath,
      sender: watch.sender,
      rescan: Boolean(rescan || oversized),
      names: oversized ? [] : batch.slice(0, this.maxBatch)
    }
    try { this.onBatch(payload) } catch { /* a listener failure must not stop watching */ }
  }

  unsubscribe(id) {
    const key = String(id || '')
    const watch = this.watches.get(key)
    if (!watch) return false
    this.watches.delete(key)
    if (watch.timer) clearTimeout(watch.timer)
    try { watch.watcher.close() } catch { /* already closed */ }
    return true
  }

  dispose() {
    for (const id of [...this.watches.keys()]) this.unsubscribe(id)
  }
}

function path_isAbsolute(value) {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)
}

module.exports = { AssetWatchService }
