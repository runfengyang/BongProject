const fs = require('node:fs')
const path = require('node:path')

const ENGINES = [
  { id: 'google', name: 'Google', url: 'https://www.google.com/search?q=%s' },
  { id: 'bing', name: 'Bing', url: 'https://www.bing.com/search?q=%s' }
]

const DEFAULTS = { searchEngine: 'google', homepage: '', downloadDir: '' }

function normalizeHomepage(value) {
  const raw = String(value || '').trim()
  if (!raw || raw.length > 2000) return ''
  try {
    const url = new URL(raw)
    return ['http:', 'https:'].includes(url.protocol) ? url.href : ''
  } catch { return '' }
}

function normalizeDirectory(value) {
  let directory = String(value || '').trim()
  if (!directory) return ''
  if (directory.startsWith('~/')) directory = path.join(process.env.HOME || '', directory.slice(2))
  if (!path.isAbsolute(directory)) return ''
  try { return fs.statSync(directory).isDirectory() ? directory : '' } catch { return '' }
}

class BrowserSettingsService {
  constructor(userData, defaults = {}) {
    this.file = path.join(String(userData), 'browser-settings.json')
    this.defaults = {
      ...DEFAULTS,
      downloadDir: normalizeDirectory(defaults.downloadDir || '')
    }
    this.data = null
  }

  normalize(input = {}) {
    const engine = ENGINES.some(item => item.id === input.searchEngine) ? input.searchEngine : this.defaults.searchEngine
    return {
      searchEngine: engine,
      homepage: normalizeHomepage(input.homepage),
      downloadDir: normalizeDirectory(input.downloadDir)
    }
  }

  load() {
    if (this.data) return this.data
    let saved = {}
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { saved = {} }
    this.data = this.normalize({ ...this.defaults, ...saved })
    return this.data
  }

  get() {
    return { ...this.load(), engines: ENGINES.map(item => ({ ...item })) }
  }

  engine(id = '') {
    return ENGINES.find(item => item.id === (id || this.load().searchEngine)) || ENGINES[0]
  }

  save(patch = {}) {
    const next = this.normalize({ ...this.load(), ...patch })
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, `${JSON.stringify(next, null, 2)}\n`)
    this.data = next
    return this.get()
  }

  downloadDirectory(fallback = '') {
    return this.load().downloadDir || fallback
  }
}

module.exports = { BrowserSettingsService, BROWSER_ENGINES: ENGINES }
