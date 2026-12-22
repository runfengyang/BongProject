const fs = require('node:fs')
const path = require('node:path')
const { app, safeStorage, systemPreferences, dialog } = require('electron')

const UNLOCK_TTL_MS = 5 * 60 * 1000

function normalizeOrigin(value) {
  try {
    const url = new URL(String(value || ''))
    if (!['http:', 'https:'].includes(url.protocol)) return ''
    return url.origin.toLowerCase()
  } catch {
    return ''
  }
}

function isSavableUrl(origin) {
  try {
    const url = new URL(origin)
    if (url.protocol === 'https:') return true
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname)
  } catch {
    return false
  }
}

function displayHost(origin) {
  try {
    const url = new URL(origin)
    return url.hostname.replace(/^www\./, '') + (url.port ? `:${url.port}` : '')
  } catch {
    return origin
  }
}

class PasswordService {
  constructor({ userData, getWindow = () => null }) {
    this.file = path.join(userData, 'passwords.json')
    this.getWindow = getWindow
    this.entries = this.load()
    this.unlockedUntil = 0
    this.dismissed = new Set()
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      return Array.isArray(raw?.entries) ? raw.entries.filter(entry => entry && entry.origin && typeof entry.password === 'string' && entry.password) : []
    } catch {
      return []
    }
  }

  persist() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, `${JSON.stringify({ entries: this.entries }, null, 2)}\n`, { mode: 0o600 })
    } catch { /* 写入失败不影响当前会话，下次不再提示保存 */ }
  }

  encryptionAvailable() {
    try { return safeStorage.isEncryptionAvailable() } catch { return false }
  }

  seal(password) {
    return safeStorage.encryptString(password).toString('base64')
  }

  open(sealed) {
    try { return safeStorage.decryptString(Buffer.from(sealed, 'base64')) } catch { return '' }
  }

  biometricAvailable() {
    try {
      return process.platform === 'darwin' && typeof systemPreferences.canPromptTouchID === 'function' && systemPreferences.canPromptTouchID()
    } catch { return false }
  }

  locked() {
    return Date.now() >= this.unlockedUntil
  }

  lock() {
    this.unlockedUntil = 0
  }

  async unlock() {
    if (!this.locked()) return true
    if (!this.encryptionAvailable()) return false
    if (!this.biometricAvailable()) {
      this.unlockedUntil = Date.now() + UNLOCK_TTL_MS
      return true
    }
    try {
      await systemPreferences.promptTouchID('解锁已保存的密码')
      this.unlockedUntil = Date.now() + UNLOCK_TTL_MS
      return true
    } catch {
      return false
    }
  }

  entriesFor(origin) {
    return this.entries.filter(entry => entry.origin === origin)
  }

  async lookup(rawOrigin) {
    const origin = normalizeOrigin(rawOrigin)
    if (!origin) return null
    const entries = this.entriesFor(origin)
    if (!entries.length) return null
    if (!(await this.unlock())) return null
    const entry = entries.slice().sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))[0]
    const password = this.open(entry.password)
    if (!password) return null
    return { username: entry.username || '', password, origin }
  }

  save(origin, username, password) {
    if (!this.encryptionAvailable()) return false
    const record = {
      origin,
      username: String(username || '').slice(0, 300),
      password: this.seal(String(password)),
      updatedAt: Date.now()
    }
    const index = this.entries.findIndex(entry => entry.origin === origin && (entry.username || '') === record.username)
    if (index >= 0) this.entries.splice(index, 1, record)
    else this.entries.push(record)
    this.persist()
    return true
  }

  async capture(payload = {}) {
    const origin = normalizeOrigin(payload.origin)
    if (!origin || !isSavableUrl(origin)) return false
    const username = String(payload.username || '').trim().slice(0, 300)
    const password = String(payload.password || '')
    if (!password || password.length > 4096) return false
    const existing = this.entries.find(entry => entry.origin === origin && (entry.username || '') === username)
    if (existing && this.open(existing.password) === password) return false
    const signature = `${origin}\n${username}\n${password.length}:${password.slice(0, 8)}`
    if (this.dismissed.has(signature)) return false
    const window = this.getWindow()
    const options = {
      type: 'question',
      title: '保存密码',
      message: `是否保存 ${username ? `「${username}」` : ''} 在 ${displayHost(origin)} 的密码？`,
      detail: '密码通过系统钥匙串加密保存在本机，自动填写时需要 Touch ID 解锁。',
      buttons: ['保存密码', '不保存'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    }
    const { response } = window && !window.isDestroyed() ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
    if (response !== 0) {
      this.dismissed.add(signature)
      return false
    }
    return this.save(origin, username, password)
  }
}

module.exports = { PasswordService, normalizeOrigin, isSavableUrl }
