const fs = require('node:fs')
const path = require('node:path')
const electron = require('electron')
const {
  normalizeOrigin,
  isSavableUrl,
  displayHost,
  entryIdFor,
  matchEntriesForUrl
} = require('../shared/password-rules.cjs')

const UNLOCK_TTL_MS = 5 * 60 * 1000

function signatureOf(origin, username, password) {
  return `${origin}\n${username}\n${password.length}:${password.slice(0, 8)}`
}

class PasswordService {
  constructor({ userData, getWindow = () => null, safeStorageImpl = null, systemPreferencesImpl = null }) {
    this.file = path.join(userData, 'passwords.json')
    this.getWindow = getWindow
    this.safeStorage = safeStorageImpl || electron.safeStorage
    this.systemPreferences = systemPreferencesImpl || electron.systemPreferences
    this.entries = []
    this.neverSave = new Set()
    this.load()
    this.unlockedUntil = 0
    this.dismissed = new Set()
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      this.entries = Array.isArray(raw?.entries)
        ? raw.entries.filter(entry => entry && entry.origin && typeof entry.password === 'string' && entry.password)
        : []
      this.neverSave = new Set(Array.isArray(raw?.neverSave) ? raw.neverSave.map(origin => normalizeOrigin(origin)).filter(Boolean) : [])
    } catch {
      this.entries = []
      this.neverSave = new Set()
    }
  }

  persist() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, `${JSON.stringify({ entries: this.entries, neverSave: [...this.neverSave] }, null, 2)}\n`, { mode: 0o600 })
    } catch { /* 写入失败不影响当前会话 */ }
  }

  encryptionAvailable() {
    try { return Boolean(this.safeStorage?.isEncryptionAvailable?.()) } catch { return false }
  }

  seal(password) {
    return this.safeStorage.encryptString(password).toString('base64')
  }

  open(sealed) {
    try { return this.safeStorage.decryptString(Buffer.from(sealed, 'base64')) } catch { return '' }
  }

  biometricAvailable() {
    try {
      return process.platform === 'darwin' && typeof this.systemPreferences?.canPromptTouchID === 'function' && this.systemPreferences.canPromptTouchID()
    } catch { return false }
  }

  locked() {
    return Date.now() >= this.unlockedUntil
  }

  lock() {
    this.unlockedUntil = 0
  }

  async unlock(reason = '解锁已保存的密码') {
    if (!this.locked()) return true
    if (!this.encryptionAvailable()) return false
    if (!this.biometricAvailable()) {
      this.unlockedUntil = Date.now() + UNLOCK_TTL_MS
      return true
    }
    try {
      await this.systemPreferences.promptTouchID(reason)
      this.unlockedUntil = Date.now() + UNLOCK_TTL_MS
      return true
    } catch {
      return false
    }
  }

  idOf(entry) {
    return String(entry.id || entryIdFor(entry.origin, entry.username || ''))
  }

  metadataOf(entry, exact = true) {
    return {
      id: this.idOf(entry),
      origin: entry.origin,
      host: displayHost(entry.origin),
      username: entry.username || '',
      updatedAt: entry.updatedAt || 0,
      exact
    }
  }

  byId(id) {
    const key = String(id || '')
    return this.entries.find(entry => this.idOf(entry) === key) || null
  }

  accountsForUrl(rawUrl) {
    const { origin, host, items } = matchEntriesForUrl(this.entries, rawUrl)
    return {
      origin,
      host,
      items: items.map(({ entry, exact }) => this.metadataOf(entry, exact)),
      neverSave: origin ? this.neverSave.has(origin) : false
    }
  }

  listAll() {
    const items = this.entries
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map(entry => this.metadataOf(entry, true))
    return { items, neverSave: [...this.neverSave].sort(), unlocked: !this.locked() }
  }

  save(originInput, username, password) {
    if (!this.encryptionAvailable()) return false
    const origin = normalizeOrigin(originInput)
    if (!origin || !isSavableUrl(origin) || !password || String(password).length > 4096) return false
    const cleanUser = String(username || '').trim().slice(0, 300)
    const previous = this.entries.find(entry => entry.origin === origin && (entry.username || '') === cleanUser)
    const record = {
      id: previous ? this.idOf(previous) : entryIdFor(origin, cleanUser),
      origin,
      username: cleanUser,
      password: this.seal(String(password)),
      updatedAt: Date.now()
    }
    const index = this.entries.findIndex(entry => entry.origin === origin && (entry.username || '') === cleanUser)
    if (index >= 0) this.entries.splice(index, 1, record)
    else this.entries.push(record)
    this.persist()
    return true
  }

  addManual(payload = {}) {
    const origin = normalizeOrigin(payload.origin)
    const password = String(payload.password || '')
    if (!origin || !isSavableUrl(origin)) return { ok: false, error: '请输入有效的 http/https 网站地址（明文 http 仅限本机 localhost）' }
    if (!password || password.length > 4096) return { ok: false, error: '密码不能为空' }
    if (!this.save(origin, payload.username, password)) return { ok: false, error: '系统钥匙串加密不可用，未能保存' }
    if (this.neverSave.delete(origin)) this.persist()
    const entry = this.byId(entryIdFor(origin, String(payload.username || '').trim().slice(0, 300)))
    return { ok: true, item: entry ? this.metadataOf(entry, true) : null }
  }

  remove(id) {
    const target = this.byId(id)
    if (!target) return false
    this.entries = this.entries.filter(entry => entry !== target)
    this.persist()
    return true
  }

  setNeverSave(originInput, value) {
    const origin = normalizeOrigin(originInput)
    if (!origin) return this.listAll()
    if (value) this.neverSave.add(origin)
    else this.neverSave.delete(origin)
    this.persist()
    return this.listAll()
  }

  candidateKind(payload = {}) {
    const origin = normalizeOrigin(payload.origin)
    const username = String(payload.username || '').trim()
    const password = String(payload.password || '')
    if (!origin || !isSavableUrl(origin) || !password || password.length > 4096) return 'skip'
    if (this.neverSave.has(origin)) return 'skip'
    const existing = this.entries.find(entry => entry.origin === origin && (entry.username || '') === username)
    if (existing && this.open(existing.password) === password) return 'skip'
    if (this.dismissed.has(signatureOf(origin, username, password))) return 'skip'
    return existing ? 'update' : 'new'
  }

  dismissCandidate(payload = {}) {
    const origin = normalizeOrigin(payload.origin)
    const username = String(payload.username || '').trim()
    const password = String(payload.password || '')
    if (origin && password) this.dismissed.add(signatureOf(origin, username, password))
  }

  async credentialById(id, reason = '验证 Touch ID 以填充密码') {
    const entry = this.byId(id)
    if (!entry) return null
    if (!(await this.unlock(reason))) return null
    const password = this.open(entry.password)
    if (!password) return null
    return { origin: entry.origin, username: entry.username || '', password }
  }
}

module.exports = { PasswordService, normalizeOrigin, isSavableUrl }
