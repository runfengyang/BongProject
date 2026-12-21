const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

function statSignature(target) {
  try {
    const stat = fs.statSync(target)
    return `${stat.ino || 0}:${stat.size || 0}:${stat.mtimeMs || 0}`
  } catch {
    return 'missing'
  }
}

class WorkbenchWatchService {
  constructor(options = {}) {
    this.debounce = Math.max(20, Number(options.debounce) || 120)
    this.subscriptions = new Map()
    this.groups = new Map()
    this.boundSenders = new WeakSet()
    this.seq = 0
  }

  subscribe(sender, target, kind = 'file') {
    if (!sender || typeof sender.send !== 'function') throw new Error('无效的窗口')
    const resolved = path.resolve(String(target || ''))
    if (!target || !path.isAbsolute(String(target))) throw new Error('无效的监视路径')
    const watchKind = kind === 'dir' ? 'dir' : 'file'
    this.seq += 1
    const id = `wbw-${this.seq}-${crypto.randomBytes(4).toString('hex')}`
    const key = `${watchKind}:${resolved}`
    this.subscriptions.set(id, { sender, key })
    let group = this.groups.get(key)
    if (!group) {
      group = {
        key,
        kind: watchKind,
        path: resolved,
        ids: new Set(),
        watcher: null,
        timer: null,
        signature: watchKind === 'file' ? statSignature(resolved) : ''
      }
      this.groups.set(key, group)
      this.start(group)
    }
    group.ids.add(id)
    if (!this.boundSenders.has(sender)) {
      this.boundSenders.add(sender)
      try {
        sender.once?.('destroyed', () => this.clearSender(sender))
      } catch { /* ignore listener setup failures */ }
    }
    return { id, signature: group.signature }
  }

  unsubscribe(id) {
    const subscription = this.subscriptions.get(String(id || ''))
    if (!subscription) return false
    this.subscriptions.delete(String(id))
    const group = this.groups.get(subscription.key)
    if (group) {
      group.ids.delete(String(id))
      if (!group.ids.size) this.disposeGroup(group)
    }
    return true
  }

  clearSender(sender) {
    for (const [id, subscription] of [...this.subscriptions]) {
      if (subscription.sender === sender) this.unsubscribe(id)
    }
  }

  dispose() {
    for (const group of [...this.groups.values()]) this.disposeGroup(group)
    this.subscriptions.clear()
  }

  start(group) {
    try {
      if (group.kind === 'file') {
        const directory = path.dirname(group.path)
        const name = path.basename(group.path)
        group.watcher = fs.watch(directory, { persistent: false }, (_eventType, filename) => {
          if (filename && filename.toString() !== name) return
          this.schedule(group)
        })
      } else {
        group.watcher = fs.watch(group.path, { persistent: false }, () => this.schedule(group))
      }
      group.watcher.on('error', () => {
        try { group.watcher?.close() } catch { /* already closed */ }
        group.watcher = null
      })
      group.watcher.unref?.()
    } catch {
      group.watcher = null
    }
  }

  schedule(group) {
    if (group.timer) clearTimeout(group.timer)
    group.timer = setTimeout(() => {
      group.timer = null
      if (!this.groups.has(group.key)) return
      let signature = ''
      if (group.kind === 'file') {
        signature = statSignature(group.path)
        if (signature === group.signature) return
        group.signature = signature
      } else {
        signature = statSignature(group.path)
      }
      for (const id of [...group.ids]) {
        const subscription = this.subscriptions.get(id)
        if (!subscription) continue
        const sender = subscription.sender
        if (!sender || sender.isDestroyed?.()) {
          this.unsubscribe(id)
          continue
        }
        try {
          sender.send('workbench:path-changed', { id, path: group.path, kind: group.kind, signature })
        } catch { /* 窗口关闭时忽略 */ }
      }
    }, this.debounce)
    group.timer.unref?.()
  }

  disposeGroup(group) {
    if (group.timer) clearTimeout(group.timer)
    group.timer = null
    try { group.watcher?.close() } catch { /* already closed */ }
    group.watcher = null
    group.ids.clear()
    if (this.groups.get(group.key) === group) this.groups.delete(group.key)
  }
}

module.exports = { WorkbenchWatchService, statSignature }
