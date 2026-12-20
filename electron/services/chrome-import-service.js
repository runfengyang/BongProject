const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')

const CHROME_ROOT = path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome')
const EDGE_ROOT = path.join(os.homedir(), 'Library', 'Application Support', 'Microsoft Edge')
const BOOKMARK_ROOTS = [
  ['bookmark_bar', '书签栏'],
  ['other', '其他书签'],
  ['synced', '移动设备书签']
]
const EDGE_BOOKMARK_ROOTS = [
  ['bookmark_bar', '收藏夹栏'],
  ['other', '其他收藏夹'],
  ['synced', '移动设备收藏夹']
]
const BROWSERS = {
  chrome: { key: 'chrome', name: 'Chrome', root: CHROME_ROOT, roots: BOOKMARK_ROOTS, stateFile: 'chrome-import.json', exportName: 'Chrome 书签导出' },
  edge: { key: 'edge', name: 'Edge', root: EDGE_ROOT, roots: EDGE_BOOKMARK_ROOTS, stateFile: 'edge-import.json', exportName: 'Edge 收藏夹导出' }
}
const MAX_BOOKMARKS = 5000

function browserConfig(browser) {
  const key = String(browser || 'chrome').toLowerCase()
  return BROWSERS[key] || BROWSERS.chrome
}

const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

function permissionMessage(target, appPath = '', browserName = 'Chrome') {
  const app = appPath ? `当前运行的 App（${appPath}）` : 'BongProject'
  return `无法读取 ${browserName} 配置（${target}）。可以在「收藏夹与导入」里手动选择 Bookmarks 文件或 ${browserName} 导出的收藏夹 HTML；或把${app}加入「系统设置 → 隐私与安全性 → 完全磁盘访问权限」并重启 App（重新构建过的 App 需要重新授权）。`
}

function readJson(file, options = {}) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if (options.strict && ['EPERM', 'EACCES'].includes(error?.code)) {
      throw new Error(options.permissionMessage || permissionMessage(file, options.appPath))
    }
    return null
  }
}

function convertBookmarkNode(node, rootLabel, folderParts, flat, state) {
  if (!node || state.count >= MAX_BOOKMARKS) return null
  if (node.type === 'url') {
    try {
      const url = new URL(String(node.url || ''))
      if (!['http:', 'https:'].includes(url.protocol)) return null
      const name = clean(node.name, 300) || url.hostname
      const folder = [rootLabel, ...folderParts].filter(Boolean).join(' / ')
      flat.push({ name, url: url.href, folder })
      state.count += 1
      return { type: 'url', name, url: url.href, folder }
    } catch {
      return null
    }
  }
  if (!Array.isArray(node.children)) return null
  const ownName = node.type === 'folder' || node.name ? clean(node.name, 120) : ''
  const nextParts = ownName ? [...folderParts, ownName] : folderParts
  const children = []
  for (const child of node.children) {
    const converted = convertBookmarkNode(child, rootLabel, nextParts, flat, state)
    if (converted) children.push(converted)
  }
  if (!children.length && !ownName) return null
  return {
    type: 'folder',
    name: ownName || rootLabel,
    folder: [rootLabel, ...folderParts].filter(Boolean).join(' / '),
    children
  }
}

function buildBookmarkTree(profileDir, appPath = '', roots = BOOKMARK_ROOTS, browserName = 'Chrome') {
  const bookmarksPath = path.join(profileDir, 'Bookmarks')
  const data = readJson(bookmarksPath, {
    strict: true,
    appPath,
    permissionMessage: permissionMessage(bookmarksPath, appPath, browserName)
  })
  const flat = []
  const tree = []
  const state = { count: 0 }
  for (const [key, label] of roots) {
    const root = data?.roots?.[key]
    if (!root) continue
    const children = []
    for (const child of root.children || []) {
      const converted = convertBookmarkNode(child, label, [], flat, state)
      if (converted) children.push(converted)
    }
    tree.push({ type: 'folder', name: label, key, folder: label, children })
  }
  return { flat, tree }
}

function treeFromFlat(bookmarks) {
  const roots = new Map()
  for (const item of bookmarks || []) {
    if (!item?.url) continue
    const parts = String(item.folder || '').split(' / ').filter(Boolean)
    if (!parts.length) parts.push('其他书签')
    const rootName = parts[0]
    let root = roots.get(rootName)
    if (!root) {
      root = { type: 'folder', name: rootName, folder: rootName, children: [] }
      roots.set(rootName, root)
    }
    let node = root
    for (const part of parts.slice(1)) {
      let child = node.children.find(entry => entry.type === 'folder' && entry.name === part)
      if (!child) {
        child = { type: 'folder', name: part, folder: [node.folder, part].join(' / '), children: [] }
        node.children.push(child)
      }
      node = child
    }
    node.children.push({
      type: 'url',
      name: item.name || item.url,
      url: item.url,
      folder: parts.join(' / ')
    })
  }
  return [...roots.values()]
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x0*27;/gi, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

function parseBookmarkHtml(text) {
  const container = { children: [] }
  const stack = [container]
  const flat = []
  const state = { count: 0 }
  let pendingFolder = null
  const pattern = /<H3\b[^>]*>([\s\S]*?)<\/H3>|<A\b([^>]*)>([\s\S]*?)<\/A>|<DL\b[^>]*>|<\/DL>/gi
  let match
  while ((match = pattern.exec(String(text || '')))) {
    const token = match[0]
    if (/^<\/DL>/i.test(token)) {
      if (stack.length > 1) stack.pop()
      continue
    }
    if (/^<DL\b/i.test(token)) {
      if (pendingFolder) {
        const parent = stack[stack.length - 1]
        const name = pendingFolder
        const folder = [parent.folder, name].filter(Boolean).join(' / ')
        const node = { type: 'folder', name, folder, children: [] }
        parent.children.push(node)
        stack.push(node)
        pendingFolder = null
      }
      continue
    }
    if (match[1] !== undefined) {
      pendingFolder = clean(decodeHtml(match[1].replace(/<[^>]+>/g, '')), 120) || '未命名文件夹'
      continue
    }
    if (state.count >= MAX_BOOKMARKS) break
    const attrs = match[2] || ''
    const href = /href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
    const rawUrl = href ? decodeHtml(href[2] ?? href[3] ?? href[4] ?? '') : ''
    let url
    try {
      url = new URL(rawUrl)
      if (!['http:', 'https:'].includes(url.protocol)) continue
    } catch { continue }
    let parent = stack[stack.length - 1]
    if (parent === container) {
      let root = container.children.find(node => node.type === 'folder' && node.name === '其他书签')
      if (!root) {
        root = { type: 'folder', name: '其他书签', folder: '其他书签', children: [] }
        container.children.push(root)
      }
      parent = root
    }
    const name = clean(decodeHtml((match[3] || '').replace(/<[^>]+>/g, '')), 300) || url.hostname
    const folder = parent.folder || parent.name || '其他书签'
    parent.children.push({ type: 'url', name, url: url.href, folder })
    flat.push({ name, url: url.href, folder })
    state.count += 1
  }
  const tree = container.children.map(node => ({ type: 'folder', name: node.name || '其他书签', folder: node.folder || node.name || '其他书签', children: node.children }))
  return { flat, tree }
}

function parseBookmarkExport(filePath, browserName = 'Chrome') {
  const raw = fs.readFileSync(filePath, 'utf8')
  const parsed = parseBookmarkHtml(raw)
  if (!parsed.flat.length) throw new Error(`这个文件里没有可导入的书签，请确认是 ${browserName} 导出的书签 HTML 文件`)
  return parsed
}

function readBookmarks(profileDir, appPath = '', roots = BOOKMARK_ROOTS, browserName = 'Chrome') {
  return buildBookmarkTree(profileDir, appPath, roots, browserName).flat
}

// Merge the per-browser mirrors for the workbench bookmark panel. With a single
// imported browser the tree keeps its original root labels; with both Chrome and
// Edge imported each root is prefixed with the browser name.
function mergeImportStates(states = []) {
  const list = (states || []).filter(state => state && (state.profileDir || (state.bookmarks || []).length))
  if (!list.length) {
    return { profile: '', profileDir: '', browsers: [], bookmarks: [], tree: [], settingsManaged: false, importedAt: 0, syncedAt: 0 }
  }
  if (list.length === 1) return { ...list[0], browsers: list[0].browser ? [list[0].browser] : [] }
  const bookmarks = []
  const tree = []
  for (const state of list) {
    const prefix = `${state.browser || '浏览器'} · `
    for (const node of state.tree || []) {
      tree.push({ ...node, name: `${prefix}${node.name}`, folder: `${prefix}${node.folder || node.name}`, children: node.children || [] })
    }
    for (const item of state.bookmarks || []) {
      const parts = String(item.folder || '').split(' / ')
      if (parts.length) parts[0] = `${prefix}${parts[0]}`
      bookmarks.push({ ...item, folder: parts.join(' / ') })
    }
  }
  return {
    profile: list.map(item => `${item.browser || ''} ${item.profile}`.trim()).join('、'),
    profileDir: '',
    browsers: list.map(item => item.browser).filter(Boolean),
    bookmarks,
    tree,
    settingsManaged: list.some(item => item.settingsManaged),
    importedAt: Math.max(...list.map(item => Number(item.importedAt) || 0)),
    syncedAt: Math.max(...list.map(item => Number(item.syncedAt) || 0))
  }
}

function readChromeSettings(profileDir) {
  const prefs = readJson(path.join(profileDir, 'Preferences'))
  if (!prefs) return { searchEngine: '', homepage: '', downloadDir: '' }
  let provider = prefs.default_search_provider_data?.template_url_data || prefs.default_search_provider_data || null
  if (typeof provider === 'string') {
    try { provider = JSON.parse(provider) } catch { provider = null }
  }
  const template = String(provider?.url || provider?.search_url || provider?.suggestions_url || '')
  const searchEngine = /google\./i.test(template) ? 'google' : /bing\.com/i.test(template) ? 'bing' : ''
  const homepage = ['http:', 'https:'].includes((() => { try { return new URL(String(prefs.homepage || '')).protocol } catch { return '' } })()) ? String(prefs.homepage) : ''
  const downloadDir = String(prefs.download?.default_directory || prefs.savefile?.default_directory || '')
  return { searchEngine, homepage, downloadDir }
}

function hash(value) {
  return crypto.createHash('sha1').update(JSON.stringify(value)).digest('hex')
}

function readableBookmarks(profileDir, appPath = '', browserName = 'Chrome') {
  const bookmarksPath = path.join(profileDir, 'Bookmarks')
  try {
    fs.accessSync(bookmarksPath, fs.constants.R_OK)
    return true
  } catch (error) {
    if (['EPERM', 'EACCES'].includes(error?.code)) {
      throw new Error(permissionMessage(bookmarksPath, appPath, browserName))
    }
    return false
  }
}

class ChromeImportService {
  constructor({ userData, settings, onState = () => {}, root, appPath = '', browser = 'chrome' }) {
    this.config = browserConfig(browser)
    this.browser = this.config.key
    this.browserName = this.config.name
    this.roots = this.config.roots
    this.file = path.join(String(userData), this.config.stateFile)
    this.root = path.resolve(String(root || this.config.root))
    this.settings = settings
    this.onState = onState
    this.appPath = String(appPath || '')
    this.watcher = null
    this.timer = null
    this.syncing = null
    this.data = this.load()
    this.watch()
    if (this.data.profileDir) this.sync().catch(() => {})
  }

  load() {
    let saved = {}
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { saved = {} }
    const bookmarks = Array.isArray(saved.bookmarks) ? saved.bookmarks.filter(item => item && typeof item.url === 'string').slice(0, MAX_BOOKMARKS) : []
    const tree = Array.isArray(saved.bookmarksTree) && saved.bookmarksTree.length
      ? saved.bookmarksTree
      : treeFromFlat(bookmarks)
    return {
      profileDir: typeof saved.profileDir === 'string' ? saved.profileDir : '',
      profileName: typeof saved.profileName === 'string' ? saved.profileName : '',
      bookmarks,
      bookmarksTree: tree,
      bookmarksHash: typeof saved.bookmarksHash === 'string' ? saved.bookmarksHash : '',
      settingsManaged: Boolean(saved.settingsManaged),
      importedAt: Number(saved.importedAt) || 0,
      syncedAt: Number(saved.syncedAt) || 0
    }
  }

  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, `${JSON.stringify(this.data, null, 2)}\n`)
  }

  state() {
    return {
      browser: this.browserName,
      profile: this.data.profileName,
      profileDir: this.data.profileDir,
      bookmarks: this.data.bookmarks,
      tree: this.data.bookmarksTree,
      settingsManaged: this.data.settingsManaged,
      importedAt: this.data.importedAt,
      syncedAt: this.data.syncedAt
    }
  }

  emit() {
    try { this.onState(this.state()) } catch { /* 渲染进程可能尚未就绪 */ }
  }

  profiles() {
    let entries = []
    try {
      entries = fs.readdirSync(this.root)
    } catch (error) {
      if (['EPERM', 'EACCES'].includes(error?.code)) return { profiles: [], restricted: true }
      return { profiles: [], restricted: false }
    }
    const localState = readJson(path.join(this.root, 'Local State'))
    const info = localState?.profile?.info_cache || {}
    const names = Object.keys(info)
    const dirs = names.length ? names : entries.filter(name => fs.existsSync(path.join(this.root, name, 'Bookmarks')))
    let restricted = false
    const list = dirs.flatMap(dir => {
      const profileDir = path.join(this.root, dir)
      let bookmarks = null
      try {
        if (!readableBookmarks(profileDir, this.appPath, this.browserName)) return []
        bookmarks = readBookmarks(profileDir, this.appPath, this.roots, this.browserName)
      } catch (error) {
        if (['EPERM', 'EACCES'].includes(error?.code) || /完全磁盘访问权限/.test(String(error?.message || ''))) restricted = true
        return []
      }
      return [{
        dir: profileDir,
        key: dir,
        name: clean(info[dir]?.name, 120) || dir,
        bookmarks: bookmarks.length
      }]
    }).sort((left, right) => (left.key === 'Default' ? -1 : 0) - (right.key === 'Default' ? -1 : 0) || left.name.localeCompare(right.name))
    return { profiles: list, restricted }
  }

  ensureDir(profileDir) {
    const target = path.resolve(String(profileDir || ''))
    if (!target.startsWith(`${this.root}${path.sep}`)) throw new Error(`只能从 ${this.browserName} 配置目录导入`)
    if (!readableBookmarks(target, this.appPath, this.browserName)) throw new Error(`这个 ${this.browserName} 配置没有收藏夹文件`)
    return target
  }

  applySettings(imported) {
    const current = this.settings.get()
    const patch = {}
    if (imported.searchEngine && imported.searchEngine !== current.searchEngine) patch.searchEngine = imported.searchEngine
    if (imported.homepage && imported.homepage !== current.homepage) patch.homepage = imported.homepage
    if (imported.downloadDir && imported.downloadDir !== current.downloadDir) patch.downloadDir = imported.downloadDir
    if (!Object.keys(patch).length) return false
    this.settings.save(patch)
    return true
  }

  profileNameFor(profileDir) {
    const key = path.basename(profileDir)
    const localState = readJson(path.join(path.dirname(profileDir), 'Local State'))
    return clean(localState?.profile?.info_cache?.[key]?.name, 120) || key
  }

  importProfile(profileDir, options = {}) {
    const target = this.ensureDir(profileDir)
    const profile = this.profiles().profiles.find(item => item.dir === target)
    const withBookmarks = options.bookmarks !== false
    const withSettings = options.settings !== false
    const parsed = withBookmarks ? buildBookmarkTree(target, this.appPath, this.roots, this.browserName) : null
    const imported = withSettings ? readChromeSettings(target) : null
    if (withSettings) this.applySettings(imported)
    this.data = {
      ...this.data,
      profileDir: target,
      profileName: profile?.name || path.basename(target),
      bookmarks: withBookmarks ? parsed.flat : this.data.bookmarks,
      bookmarksTree: withBookmarks ? parsed.tree : this.data.bookmarksTree,
      bookmarksHash: withBookmarks ? hash(parsed.tree) : this.data.bookmarksHash,
      settingsManaged: withSettings || this.data.settingsManaged,
      importedAt: Date.now(),
      syncedAt: Date.now()
    }
    this.persist()
    this.watch()
    this.emit()
    return {
      ...this.state(),
      importedBookmarks: withBookmarks ? parsed.flat.length : 0,
      importedSettings: imported || {}
    }
  }

  importFromFile(filePath) {
    const target = path.resolve(String(filePath || ''))
    const base = path.basename(target)
    const isHtml = /\.html?$/i.test(base)
    if (!isHtml && base !== 'Bookmarks') throw new Error(`请选择 ${this.browserName} 配置中的 Bookmarks 文件，或 ${this.browserName} 导出的书签 HTML 文件`)
    let parsed
    let profileDir = ''
    let profileName = ''
    if (isHtml) {
      parsed = parseBookmarkExport(target, this.browserName)
      profileName = this.config.exportName
    } else {
      profileDir = path.dirname(target)
      parsed = buildBookmarkTree(profileDir, this.appPath, this.roots, this.browserName)
      profileName = this.profileNameFor(profileDir)
    }
    this.data = {
      ...this.data,
      profileDir,
      profileName,
      bookmarks: parsed.flat,
      bookmarksTree: parsed.tree,
      bookmarksHash: hash(parsed.tree),
      settingsManaged: isHtml ? false : this.data.settingsManaged,
      importedAt: Date.now(),
      syncedAt: Date.now()
    }
    this.persist()
    this.watch()
    this.emit()
    return { ...this.state(), importedBookmarks: parsed.flat.length }
  }

  async sync() {
    if (this.syncing) return this.syncing
    this.syncing = (async () => {
      const target = this.data.profileDir
      let readable = false
      try { readable = Boolean(target && readableBookmarks(target, this.appPath, this.browserName)) } catch { readable = false }
      if (!readable) return this.state()
      let parsed
      try { parsed = buildBookmarkTree(target, this.appPath, this.roots, this.browserName) } catch { return this.state() }
      const nextHash = hash(parsed.tree)
      let changed = false
      if (nextHash !== this.data.bookmarksHash) {
        this.data.bookmarks = parsed.flat
        this.data.bookmarksTree = parsed.tree
        this.data.bookmarksHash = nextHash
        this.data.syncedAt = Date.now()
        changed = true
      }
      if (this.data.settingsManaged) {
        const imported = readChromeSettings(target)
        if (this.applySettings(imported)) changed = true
      }
      if (changed) {
        this.persist()
        this.emit()
      }
      return this.state()
    })().finally(() => { this.syncing = null })
    return this.syncing
  }

  clear() {
    this.data = {
      profileDir: '',
      profileName: '',
      bookmarks: [],
      bookmarksTree: [],
      bookmarksHash: '',
      settingsManaged: false,
      importedAt: 0,
      syncedAt: 0
    }
    this.persist()
    this.watch()
    this.emit()
    return this.state()
  }

  watch() {
    if (this.watcher) { this.watcher.close(); this.watcher = null }
    const target = this.data.profileDir
    if (!target || !fs.existsSync(target)) return
    try {
      this.watcher = fs.watch(target, { persistent: false }, (_event, filename) => {
        const name = String(filename || '')
        if (name && !/^(Bookmarks|Preferences)$/.test(name)) return
        clearTimeout(this.timer)
        this.timer = setTimeout(() => { this.sync().catch(() => {}) }, 1200)
      })
    } catch { this.watcher = null }
  }

  dispose() {
    if (this.watcher) this.watcher.close()
    this.watcher = null
    clearTimeout(this.timer)
  }
}

module.exports = {
  ChromeImportService,
  CHROME_ROOT,
  EDGE_ROOT,
  BOOKMARK_ROOTS,
  EDGE_BOOKMARK_ROOTS,
  BROWSERS,
  browserConfig,
  buildBookmarkTree,
  treeFromFlat,
  parseBookmarkHtml,
  permissionMessage,
  mergeImportStates
}
