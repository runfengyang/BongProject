const fs = require('node:fs')
const path = require('node:path')

// Frecency: how often and how recently a file or folder was opened, so search can put the copy
// the user actually uses first among same-name results (adapted from Arke's frecency.rs).
const HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000
const MAX_ITEMS = 500
const FORGET_BELOW = 0.05
const REPEAT_GAP_MS = 30 * 1000
const SAVE_DELAY_MS = 500

class FrecencyService {
  constructor(options = {}) {
    this.dataDir = options.dataDir || ''
    this.file = this.dataDir ? path.join(this.dataDir, 'asset-frecency.json') : ''
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.halfLifeMs = Number(options.halfLifeMs) > 0 ? Number(options.halfLifeMs) : HALF_LIFE_MS
    this.maxItems = Number(options.maxItems) > 0 ? Number(options.maxItems) : MAX_ITEMS
    this.items = new Map()
    this.saveTimer = null
    this.load()
  }

  decay(weight, elapsedMs) {
    return weight * 0.5 ** (Math.max(0, elapsedMs) / this.halfLifeMs)
  }

  load() {
    if (!this.file) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      for (const [key, entry] of Object.entries(parsed || {})) {
        const weight = Number(entry?.weight)
        const last = Number(entry?.last)
        if (!key || !Number.isFinite(weight) || weight <= 0 || !Number.isFinite(last)) continue
        this.items.set(key, { weight, last, isDir: Boolean(entry?.isDir) })
      }
    } catch { /* fresh store */ }
  }

  prune(now = this.now()) {
    for (const [key, entry] of this.items) {
      if (this.decay(entry.weight, now - entry.last) < FORGET_BELOW) this.items.delete(key)
    }
    if (this.items.size > this.maxItems) {
      const rows = [...this.items.entries()].sort((a, b) => this.decay(a[1].weight, now - a[1].last) - this.decay(b[1].weight, now - b[1].last))
      for (const [key] of rows.slice(0, rows.length - this.maxItems)) this.items.delete(key)
    }
  }

  record(key, isDir = false) {
    const id = String(key || '')
    if (!id) return false
    const now = this.now()
    const existing = this.items.get(id)
    if (existing && now - existing.last < REPEAT_GAP_MS) return false
    const decayed = existing ? this.decay(existing.weight, now - existing.last) : 0
    this.items.set(id, { weight: decayed + 1, last: now, isDir: Boolean(isDir) })
    this.prune(now)
    this.scheduleSave()
    return true
  }

  score(key, now = this.now()) {
    const entry = this.items.get(String(key || ''))
    return entry ? this.decay(entry.weight, now - entry.last) : 0
  }

  // Decayed weights keyed by path, for ranking search results.
  snapshot(now = this.now()) {
    const out = {}
    for (const [key, entry] of this.items) {
      const weight = this.decay(entry.weight, now - entry.last)
      if (weight >= FORGET_BELOW) out[key] = weight
    }
    return out
  }

  scheduleSave() {
    if (!this.file || this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.flush()
    }, SAVE_DELAY_MS)
    this.saveTimer.unref?.()
  }

  flush() {
    if (!this.file) return
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const rows = [...this.items.entries()].map(([key, entry]) => [key, entry])
      const temp = `${this.file}.tmp`
      fs.writeFileSync(temp, JSON.stringify(Object.fromEntries(rows)))
      fs.renameSync(temp, this.file)
    } catch { /* keep in-memory weights if writing fails */ }
  }

  dispose() {
    this.flush()
  }
}

module.exports = { FrecencyService, HALF_LIFE_MS, MAX_ITEMS, FORGET_BELOW, REPEAT_GAP_MS }
