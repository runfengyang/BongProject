/* TeXCraft 网页版在 Electron 内的桥接脚本：预置项目到其 IndexedDB、用本机 MacTeX 编译替换浏览器 WASM 引擎，并同步文件与批注。 */
const bridge = window.bongTexcraft
const DB_NAME = 'texcraft'
const DB_VERSION = 4
const STORES = ['projects', 'reviews', 'app', 'thumbnails', 'versions', 'blobs', 'settings']
const POLL_MS = 1200

let projectName = ''
let sharedDb = null
let currentSeed = null
let lastSaved = 0
let lastNamesDigest = ''
let lastReviewsDigest = ''
let polling = false
let paused = false
// 审阅双向同步基线（IndexedDB reviews 文件名 `<ULID>.json` → 上次已同步的文本）：
// poll 只把相对基线的变化增量发给宿主写盘，宿主把外部/Overleaf/MCP 的新评论推回页面由 review.import 更新。
let reviewBaseline = new Map()
const hostReviewUpserts = new Map()
const hostReviewRemoves = new Set()
let reviewUi = { linked: false, busy: false, message: '', changes: [] }
let reviewUiDirty = false
let pendingLayout = ''
// diskBaseline：页面最后一次知道「磁盘上已经是什么内容」的基线（path → base64）。
// 页面回写磁盘时只写「与基线不同」的文件（changedPaths）和「相对基线被删」的文件（removedPaths），
// 因此外部 AI / git / Overleaf 在磁盘上的改动绝不会被 IndexedDB 里的旧快照盖回。
let diskBaseline = new Map()
// 待 TeXCraft 会话消费的磁盘外部改动（window.bongExternalPoll 每次取走并清空）。
const externalOps = new Map()

function toBytes(b64) {
  const binary = atob(String(b64 || ''))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function toBase64(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || [])
  let out = ''
  const chunk = 0x8000
  for (let index = 0; index < data.length; index += chunk) {
    out += String.fromCharCode.apply(null, data.subarray(index, index + chunk))
  }
  return btoa(out)
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
  })
}

function reqDone(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function writeSeed(db, seed) {
  const names = []
  const contents = []
  for (const file of seed.files || []) {
    names.push(String(file.path))
    contents.push(toBytes(file.b64))
  }
  const record = { main: seed.main || null, saved: Date.now(), names, contents, forge: null }
  const tx = db.transaction(['projects', 'reviews', 'app'], 'readwrite')
  const projects = tx.objectStore('projects')
  // 所有 BongProject 项目共用这一个 IndexedDB：只保留当前项目的文件快照（历史版本在 versions/blobs
  // 里按项目名保留），旧项目的快照记录删掉，免得 IndexedDB 越积越大。
  const keysReq = projects.getAllKeys()
  keysReq.onsuccess = () => {
    for (const key of keysReq.result || []) {
      if (String(key) !== String(seed.name)) projects.delete(key)
    }
    projects.put(record, seed.name)
  }
  const reviews = tx.objectStore('reviews')
  const range = IDBKeyRange.bound(`${seed.name}/`, `${seed.name}0`, false, true)
  const cursorReq = reviews.openKeyCursor ? reviews.openKeyCursor(range) : reviews.openCursor(range)
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result
    if (!cursor) return
    reviews.delete(cursor.primaryKey)
    cursor.continue()
  }
  reviewBaseline = new Map(Object.entries(seedReviewMap(seed.review)))
  const app = tx.objectStore('app')
  const prefsReq = app.get('prefs')
  prefsReq.onsuccess = () => {
    let prefs = {}
    try { prefs = JSON.parse(prefsReq.result || '{}') || {} } catch { prefs = {} }
    prefs.projects_view = 'list'
    prefs.language = 'zh'
    prefs.recent = []
    prefs.recent_times = {}
    prefs.side = 'files'
    prefs.layout = ['editor', 'split', 'preview'].includes(seed.layout) ? seed.layout : 'split'
    // 审阅统一在侧栏 Review 按钮下方列表展示，不从文本右侧弹 margin。
    prefs.review_margin = false
    if (prefs.autosave === undefined) prefs.autosave = true
    if (prefs.auto_compile === undefined) prefs.auto_compile = true
    app.put(JSON.stringify(prefs), 'prefs')
  }
  await txDone(tx)
  // TeXCraft 网页版把审阅存在 IndexedDB 的 reviews 库（键 `<项目名>/<文件名>`，值是审阅文件原文）：
  // 把磁盘 .texcraft/review/ 里的评论/建议写进去，页面里的 Review 面板才能看到。清空和写入分两个事务，免得刚写入的被游标删掉。
  const reviewItems = (Array.isArray(seed.review) ? seed.review : []).filter(item => String(item?.name || '').endsWith('.json'))
  if (reviewItems.length) {
    const rtx = db.transaction('reviews', 'readwrite')
    const store = rtx.objectStore('reviews')
    for (const item of reviewItems) store.put(String(item.text || ''), `${seed.name}/${String(item.name)}`)
    await txDone(rtx)
  }
  currentSeed = seed
  projectName = seed.name
  lastSaved = record.saved
  lastNamesDigest = digestNames(names, contents)
  diskBaseline = new Map()
  externalOps.clear()
  for (const file of seed.files || []) diskBaseline.set(String(file.path), String(file.b64 || ''))
}

function digestNames(names, contents) {
  let total = 0
  for (const bytes of contents) total += bytes?.length || 0
  return `${names.length}:${total}:${names.join('|')}`
}

function seedReviewMap(list) {
  const out = {}
  for (const item of Array.isArray(list) ? list : []) {
    const fileName = String(item?.name || '')
    if (fileName.endsWith('.json')) out[fileName] = String(item?.text || '')
  }
  return out
}

async function readReviewTexts(db, name) {
  const tx = db.transaction('reviews', 'readonly')
  const store = tx.objectStore('reviews')
  const keys = await reqDone(store.getAllKeys())
  const values = await reqDone(store.getAll())
  const out = {}
  const prefix = `${name}/`
  for (let index = 0; index < keys.length; index++) {
    const key = String(keys[index] || '')
    if (!key.startsWith(prefix)) continue
    const file = key.slice(prefix.length)
    if (!file.endsWith('.json')) continue
    out[file] = String(values[index] ?? '')
  }
  return out
}

async function readReviews(db, name) {
  const tx = db.transaction('reviews', 'readonly')
  const store = tx.objectStore('reviews')
  const keys = await reqDone(store.getAllKeys())
  const values = await reqDone(store.getAll())
  const prefix = `${name}/`
  const threads = []
  for (let index = 0; index < keys.length; index++) {
    const key = String(keys[index] || '')
    if (!key.startsWith(prefix)) continue
    let thread = null
    try { thread = JSON.parse(String(values[index] || 'null')) } catch { thread = null }
    if (!thread || typeof thread !== 'object') continue
    const anchor = thread.anchor || {}
    const quote = anchor.quote || {}
    threads.push({
      id: String(thread.id || key.slice(prefix.length)),
      kind: String(thread.kind || 'thread'),
      state: String(thread.state?.state || 'open'),
      file: String(anchor.path || ''),
      start: Number(anchor.start) || 0,
      end: Number(anchor.end) || 0,
      quote: String(quote.exact || ''),
      line: Number(quote.line) || null,
      replacement: typeof thread.replacement === 'string' ? thread.replacement : '',
      messages: Array.isArray(thread.messages) ? thread.messages.map(message => ({
        author: String(message?.author?.name || ''),
        text: String(message?.text || ''),
        time: String(message?.time || '')
      })) : []
    })
  }
  threads.sort((a, b) => (a.file === b.file ? a.start - b.start : a.file.localeCompare(b.file)))
  return threads
}

async function poll(db) {
  if (paused || polling || !projectName) return
  polling = true
  try {
    await syncSnapshotToDisk([])
    const threads = await readReviews(db, projectName)
    const reviewsDigest = JSON.stringify(threads)
    if (reviewsDigest !== lastReviewsDigest) {
      lastReviewsDigest = reviewsDigest
      await bridge.setComments(threads)
    }
    // 页面里新增/改动/删除的审阅（评论、建议）增量写回 .texcraft/review/；外部/Overleaf 写入不在这份增量里，绝不互删。
    const rawReviews = await readReviewTexts(db, projectName)
    const changed = {}
    const removed = []
    for (const [name, text] of Object.entries(rawReviews)) {
      if (reviewBaseline.get(name) !== text) changed[name] = text
    }
    for (const name of reviewBaseline.keys()) {
      if (!Object.prototype.hasOwnProperty.call(rawReviews, name)) removed.push(name)
    }
    if (Object.keys(changed).length || removed.length) {
      try {
        await bridge.setReviews({ changed, removed })
        for (const [name, text] of Object.entries(changed)) reviewBaseline.set(name, text)
        for (const name of removed) reviewBaseline.delete(name)
      } catch { /* ignore */ }
    }
  } catch { /* 数据库暂不可读时跳过本轮 */ } finally {
    polling = false
  }
}

function overrideWorker() {
  const NativeWorker = window.Worker
  const engineMeta = document.querySelector('meta[name="texcraft-engine"]')?.content || ''
  // 本机装有完整 MacTeX/TeX Live（latexmk + pdflatex + xelatex）时走本机 latexmk；否则从第一条消息起透明代理给
  // TeXCraft 自带的 retex WASM 原生引擎 Worker：没装 MacTeX 也能编译，同样不建 .git、不写 Papilot 缓存。
  function hostLatexAvailable() {
    try {
      const raw = typeof window.bongTexInfo === 'function' ? window.bongTexInfo() : ''
      const info = JSON.parse(raw || '{}') || {}
      return Boolean(info.latexmk && info.pdflatex && info.xelatex)
    } catch { return true }
  }
  class EngineWorker {
    constructor(url, options) {
      this.url = String(url)
      this.options = options
      this.onmessage = null
      this.onerror = null
      this.dead = false
      this._listeners = []
      this.native = null
      if (!hostLatexAvailable()) {
        this.enableNative()
      } else {
        setTimeout(() => { if (!this.native) this.emit({ type: 'engine', state: 'ready' }) }, 10)
        setTimeout(() => { if (!this.native) this.emit({ type: 'ready' }) }, 20)
      }
    }
    emitRaw(ev) {
      if (this.dead) return
      try { if (typeof this.onmessage === 'function') this.onmessage(ev) } catch { /* 上游回调异常不影响桥接 */ }
      if (Array.isArray(this._listeners)) for (const fn of this._listeners) { try { fn(ev) } catch { /* ignore */ } }
    }
    emit(data) {
      if (this.dead) return
      this.emitRaw({ data })
    }
    enableNative() {
      if (this.native || this.dead) return
      try {
        const w = new NativeWorker(this.url, this.options)
        this.native = w
        w.onmessage = ev => this.emitRaw(ev)
        w.onerror = ev => { try { if (typeof this.onerror === 'function') this.onerror(ev) } catch { /* ignore */ } }
      } catch { /* 原生 Worker 创建失败时保留宿主路径 */ }
    }
    addEventListener(type, fn) {
      if (type !== 'message' || typeof fn !== 'function') return
      if (!this._listeners) this._listeners = []
      this._listeners.push(fn)
    }
    removeEventListener(type, fn) {
      if (type !== 'message' || !this._listeners) return
      this._listeners = this._listeners.filter(item => item !== fn)
    }
    terminate() {
      this.dead = true
      try { this.native?.terminate() } catch { /* ignore */ }
    }
    postMessage(message) {
      if (this.dead) return
      if (this.native) { this.native.postMessage(message); return }
      void this.handle(message)
    }
    async handle(message) {
      if (!message || this.dead) return
      if (message.type === 'prepare') {
        this.emit({ type: 'prepared' })
        return
      }
      if (message.type === 'clean') return
      if (message.type === 'export') {
        this.emit({ type: 'exported', id: message.id, error: '当前编译后端仅支持生成 PDF' })
        return
      }
      if (message.type === 'build') {
        const id = Number(message.id) || 0
        try {
          const names = Array.from(message.names || []).map(String)
          const contents = Array.from(message.contents || []).map(bytes => toBase64(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)))
          const result = await bridge.compile({
            id,
            main: String(message.main || ''),
            dir: String(message.dir || ''),
            names,
            contents,
            args: Array.from(message.args || []).map(String)
          })
          if (!result || !result.ok) throw new Error((result && result.error) || '编译失败')
          const done = { type: 'done', id, code: result.status === 'ready' ? 0 : 1, output: result.output || '', log: result.log || '', seconds: Number(result.seconds) || 0 }
          if (result.pdf) done.pdf = toBytes(result.pdf)
          if (result.synctex) done.synctex = toBytes(result.synctex)
          if (result.aux) done.aux = String(result.aux)
          this.emit(done)
        } catch (failure) {
          this.emit({ type: 'done', id, error: String((failure && failure.message) || failure || '编译失败') })
        }
      }
    }
  }
  window.Worker = function Worker(url, options) {
    const value = String(url || '')
    if (value.includes('engine-worker') || (engineMeta && value.includes(engineMeta.replace(/_loader\.js$/, '')))) {
      return new EngineWorker(value, options)
    }
    return new NativeWorker(url, options)
  }
  window.Worker.prototype = NativeWorker.prototype
  window.__bongEngineWorker = EngineWorker
}

let aiState = null
const fontFiles = (() => {
  try { return bridge.fontFilesSync ? bridge.fontFilesSync() : null } catch { return null }
})()

bridge.onAi(payload => {
  aiState = payload || null
})

window.bongAiSubmit = json => {
  try {
    const payload = JSON.parse(String(json || '{}'))
    if (!payload || typeof payload !== 'object') return
    if (payload.action === 'stop') {
      bridge.aiAbort().catch(() => {})
      return
    }
    aiState = { id: String(payload.id || ''), status: 'running', text: '', error: '', activity: '已提交，正在连接模型…', icon: 'spin', steps: [], elapsed: 0 }
    bridge.aiEdit(payload).then(result => {
      if (result && result.ok === false && aiState && aiState.id === payload.id && aiState.status !== 'error') {
        const msg = String(result.error || 'AI 修改失败')
        aiState = { ...aiState, status: 'error', error: msg, activity: `修改失败：${msg}`, icon: 'err' }
      }
    }).catch(error => {
      if (aiState && aiState.id === payload.id && aiState.status !== 'error') {
        const msg = String(error && error.message || error || 'AI 修改失败')
        aiState = { ...aiState, status: 'error', error: msg, activity: `修改失败：${msg}`, icon: 'err' }
      }
    })
  } catch { /* ignore */ }
}

window.bongAiPoll = () => {
  try { return JSON.stringify(aiState || null) } catch { return 'null' }
}

window.bongTheme = () => {
  try { return JSON.stringify((bridge.themeSync && bridge.themeSync()) || null) } catch { return 'null' }
}

window.bongFontUrls = () => {
  try {
    const files = fontFiles || {}
    const out = {}
    if (files.ui) out.ui = '/__bong/fonts/ui'
    if (files.italic) out.italic = '/__bong/fonts/italic'
    if (files.mono) out.mono = '/__bong/fonts/mono'
    if (files.han) {
      out.han = '/__bong/fonts/han'
      out.hanIndex = Number(files.han.index) || 0
      out.hanBoldIndex = Number(files.han.boldIndex) || 0
    }
    return JSON.stringify(out)
  } catch { return '{}' }
}

window.bongAiSettings = () => {
  try { return JSON.stringify((bridge.aiSettingsSync && bridge.aiSettingsSync()) || null) } catch { return 'null' }
}

window.bongAiModels = () => {
  try { return JSON.stringify((bridge.aiModelsSync && bridge.aiModelsSync()) || []) } catch { return '[]' }
}

window.bongFolders = () => {
  try { return JSON.stringify((bridge.foldersSync && bridge.foldersSync()) || []) } catch { return '[]' }
}

window.bongFolderOpen = root => {
  try { bridge.folderOpen(String(root || '')).catch(() => {}); return 'ok' } catch { return 'error' }
}

window.bongFolderPin = json => {
  try {
    const input = typeof json === 'string' ? JSON.parse(json) : (json || {})
    return JSON.stringify((bridge.folderPinSync && bridge.folderPinSync(input)) || [])
  } catch { return '[]' }
}

window.bongFolderUnpin = root => {
  try { return JSON.stringify((bridge.folderUnpinSync && bridge.folderUnpinSync(String(root || ''))) || []) } catch { return '[]' }
}

window.bongFolderHide = root => {
  try { return JSON.stringify((bridge.folderHideSync && bridge.folderHideSync(String(root || ''))) || []) } catch { return '[]' }
}

window.bongFormulaStart = json => {
  try {
    const payload = typeof json === 'string' ? JSON.parse(json) : (json || {})
    return String((bridge.formulaStartSync && bridge.formulaStartSync(payload)) || '')
  } catch (error) { return String((error && error.message) || error || '公式排版失败') }
}

window.bongFormulaPoll = id => {
  try { return JSON.stringify((bridge.formulaPollSync && bridge.formulaPollSync(String(id || ''))) || { state: 'running' }) } catch { return '{"state":"running"}' }
}

window.bongOverleafSettings = () => {
  try { return JSON.stringify((bridge.overleafSettingsSync && bridge.overleafSettingsSync()) || null) } catch { return 'null' }
}

window.bongOverleafAction = json => {
  try {
    const input = JSON.parse(String(json || '{}'))
    return JSON.stringify((bridge.overleafActionSync && bridge.overleafActionSync(input)) || null)
  } catch { return 'null' }
}

window.bongAiSet = json => {
  try {
    const input = JSON.parse(String(json || '{}'))
    bridge.aiSettingsSetSync(input)
    return 'ok'
  } catch { return 'error' }
}

window.bongTexInfo = () => {
  try { return JSON.stringify((bridge.texInfoSync && bridge.texInfoSync()) || null) } catch { return 'null' }
}

window.bongMissingPkgs = () => {
  try { return JSON.stringify((bridge.missingPkgsSync && bridge.missingPkgsSync()) || []) } catch { return '[]' }
}

window.bongPkgStatus = () => {
  try { return JSON.stringify((bridge.pkgStatusSync && bridge.pkgStatusSync()) || null) } catch { return 'null' }
}

window.bongPkgInstall = name => {
  try {
    bridge.installPkg(name).then(result => {
      if (result && result.ok === false) pkgError = String(result.error || '安装失败')
    }).catch(error => { pkgError = String(error && error.message || error || '安装失败') })
    return 'ok'
  } catch (error) {
    return String(error && error.message || error || '安装失败')
  }
}

let pkgError = ''
const pkgStatusNative = window.bongPkgStatus
window.bongPkgStatus = () => {
  try {
    const status = JSON.parse(pkgStatusNative() || 'null')
    if (pkgError && status && status.state !== 'running' && status.state !== 'done') return JSON.stringify({ state: 'error', name: status.name || '', message: pkgError })
    return JSON.stringify(status)
  } catch { return 'null' }
}

window.bongOpenOverleaf = () => {
  try { bridge.openOverleaf().catch(() => {}) } catch { /* ignore */ }
}

async function readVersions(db, name) {
  const tx = db.transaction('versions', 'readonly')
  const store = tx.objectStore('versions')
  const keys = await reqDone(store.getAllKeys())
  const values = await reqDone(store.getAll())
  const prefix = `${name}/`
  const list = []
  for (let index = 0; index < keys.length; index++) {
    const key = String(keys[index] || '')
    if (!key.startsWith(prefix)) continue
    const value = values[index] || {}
    list.push({
      id: key.slice(prefix.length),
      time: Number(value.time) || 0,
      author: String(value.author || ''),
      message: String(value.message || ''),
      files: Array.isArray(value.paths) ? value.paths.map(String) : []
    })
  }
  list.sort((a, b) => b.time - a.time)
  return list
}

// 把编辑器相对 diskBaseline 真正改过的内容（以及相对基线删掉的文件）推回宿主写盘。
async function syncSnapshotToDisk(skipList = []) {
  if (!sharedDb || !projectName) return
  const skippedSet = new Set(skipList)
  const tx = sharedDb.transaction('projects', 'readonly')
  const record = await reqDone(tx.objectStore('projects').get(projectName))
  if (!record || !Array.isArray(record.names) || !Array.isArray(record.contents)) return
  lastSaved = record.saved
  lastNamesDigest = digestNames(record.names, record.contents)
  const names = record.names.map(String)
  const b64s = record.contents.map(bytes => toBase64(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)))
  const present = new Set(names)
  const changedPaths = []
  for (let i = 0; i < names.length; i++) {
    if (skippedSet.has(names[i])) continue
    if (diskBaseline.get(names[i]) !== b64s[i]) changedPaths.push(names[i])
  }
  const removedPaths = [...diskBaseline.keys()].filter(key => !present.has(key))
  if (!changedPaths.length && !removedPaths.length) return
  await bridge.saveSnapshot({
    names,
    contents: b64s,
    changedPaths,
    removedPaths,
    prune: true,
    ...(skipList.length ? { skip: skipList } : {})
  })
  for (let i = 0; i < names.length; i++) {
    if (skippedSet.has(names[i]) || changedPaths.includes(names[i])) diskBaseline.set(names[i], b64s[i])
  }
  for (const key of removedPaths) diskBaseline.delete(key)
}

// skip：宿主刚在外面改过的文件（AI 修改、版本恢复、写入文件），它们的旧快照不能写回磁盘。
window.bongFlushNow = async skip => {
  try {
    await syncSnapshotToDisk(Array.isArray(skip) ? skip.map(String).filter(Boolean) : [])
  } catch { /* 刷盘失败时用现有磁盘快照 */ }
}

// TeXCraft 每 ~250ms 取一次外部改动（磁盘文本、外部写入的审阅、布局切换和审阅面板状态），取走即清。
window.bongExternalPoll = () => {
  try {
    const hasReview = hostReviewUpserts.size > 0 || hostReviewRemoves.size > 0 || reviewUiDirty
    if (!externalOps.size && !hasReview && !pendingLayout) return 'null'
    const changed = []
    const removed = []
    for (const op of externalOps.values()) {
      if (op.type === 'change') changed.push({ path: op.path, text: new TextDecoder().decode(toBytes(op.b64)) })
      else removed.push(op.path)
    }
    externalOps.clear()
    const out = { changed, removed, rebuild: changed.length > 0 }
    if (pendingLayout) { out.layout = pendingLayout; pendingLayout = '' }
    if (hasReview) {
      const upserts = []
      for (const [name, text] of hostReviewUpserts) upserts.push({ name, text })
      hostReviewUpserts.clear()
      const revRemoves = [...hostReviewRemoves]
      hostReviewRemoves.clear()
      out.review = { upserts, removes: revRemoves, ui: reviewUi }
      reviewUiDirty = false
    }
    return JSON.stringify(out)
  } catch { return 'null' }
}

// Rust 审阅面板按钮点击调用（同步返回，异步走 IPC 执行；忙碌状态立刻在下一轮轮询里反馈到面板）。
window.bongReviewAction = json => {
  try {
    const input = JSON.parse(String(json || '{}')) || {}
    reviewUi = {
      ...reviewUi,
      busy: true,
      message: input.type === 'change'
        ? (input.action === 'reject' ? '正在拒绝修订…' : '正在接受修订…')
        : (input.type === 'pull' ? '正在从 Overleaf 拉取评论…' : '正在同步评论与建议到 Overleaf…')
    }
    reviewUiDirty = true
    bridge.reviewAction(input).catch(() => {})
    return 'ok'
  } catch { return 'error' }
}

bridge.onReviewState?.(payload => {
  if (!payload) return
  for (const item of Array.isArray(payload.upserts) ? payload.upserts : []) {
    const name = String(item?.name || '')
    const text = String(item?.text || '')
    if (!name || !text) continue
    hostReviewUpserts.set(name, text)
    hostReviewRemoves.delete(name)
  }
  for (const item of Array.isArray(payload.removes) ? payload.removes : []) {
    const name = String(item || '')
    if (!name) continue
    hostReviewRemoves.add(name)
    hostReviewUpserts.delete(name)
  }
  if (payload.ui && typeof payload.ui === 'object') {
    reviewUi = {
      linked: Boolean(payload.ui.linked),
      busy: Boolean(payload.ui.busy),
      message: String(payload.ui.message || ''),
      changes: Array.isArray(payload.ui.changes) ? payload.ui.changes : []
    }
    reviewUiDirty = true
  } else if (hostReviewUpserts.size || hostReviewRemoves.size) {
    reviewUiDirty = true
  }
})

bridge.onLayout?.(layout => {
  const value = String(layout || '')
  if (['editor', 'split', 'preview'].includes(value)) pendingLayout = value
})

bridge.onExternal?.(payload => {
  if (!payload || !sharedDb || !projectName || !currentSeed?.root || payload.root !== currentSeed.root) return
  const changed = Array.isArray(payload.changed) ? payload.changed : []
  const removed = Array.isArray(payload.removed) ? payload.removed : []
  for (const item of changed) {
    const p = String(item?.path || '')
    const b64 = String(item?.b64 || '')
    if (!p) continue
    externalOps.set(p, { type: 'change', path: p, b64 })
    diskBaseline.set(p, b64)
  }
  for (const r of removed.map(String).filter(Boolean)) {
    externalOps.set(r, { type: 'remove', path: r })
    diskBaseline.delete(r)
  }
  // 立刻把 IndexedDB 项目快照更新到外部内容：页面轮询不会因为「快照与基线不同」把旧文本写回磁盘。
  void (async () => {
    try {
      const tx = sharedDb.transaction('projects', 'readwrite')
      const store = tx.objectStore('projects')
      const record = await reqDone(store.get(projectName))
      if (record && Array.isArray(record.names) && Array.isArray(record.contents)) {
        const nextNames = record.names.map(String)
        const nextContents = record.contents.slice()
        for (const item of changed) {
          const p = String(item?.path || '')
          const b64 = String(item?.b64 || '')
          if (!p) continue
          const idx = nextNames.indexOf(p)
          if (idx >= 0) nextContents[idx] = toBytes(b64)
          else { nextNames.push(p); nextContents.push(toBytes(b64)) }
        }
        const removedSet = new Set(removed.map(String))
        for (let i = nextNames.length - 1; i >= 0; i--) {
          if (removedSet.has(nextNames[i])) { nextNames.splice(i, 1); nextContents.splice(i, 1) }
        }
        lastNamesDigest = digestNames(nextNames, nextContents)
        store.put({ ...record, names: nextNames, contents: nextContents }, projectName)
      }
      await txDone(tx)
    } catch { /* 下一轮外部推送仍会再带上 */ }
  })()
})

// 宿主把共用编辑器切到别的项目前调用：停掉自动保存，免得旧项目的快照写进新项目目录。
window.bongPauseSync = () => { paused = true }

window.__bongVersions = async name => {
  try {
    const target = String(name || projectName || '')
    if (!sharedDb || !target) return '[]'
    return JSON.stringify(await readVersions(sharedDb, target))
  } catch { return '[]' }
}

window.__bongVersionData = async (id, name) => {
  try {
    const target = String(name || projectName || '')
    if (!sharedDb || !target || !id) return 'null'
    const key = `${target}/${id}`
    const vtx = sharedDb.transaction('versions', 'readonly')
    const version = await reqDone(vtx.objectStore('versions').get(key))
    if (!version) return 'null'
    const paths = Array.from(version.paths || []).map(String)
    const blobs = Array.from(version.blobs || []).map(String)
    const files = []
    for (let index = 0; index < paths.length; index++) {
      const btx = sharedDb.transaction('blobs', 'readonly')
      const bytes = await reqDone(btx.objectStore('blobs').get(`${target}/${blobs[index]}`))
      if (!bytes) continue
      files.push({ path: paths[index], b64: toBase64(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)) })
    }
    return JSON.stringify({ id: String(id), time: Number(version.time) || 0, files })
  } catch { return 'null' }
}

window.__bongProjectOpened = async name => {
  try {
    const db = await openDb()
    const prefs = await reqDone(db.transaction('app', 'readonly').objectStore('app').get('prefs'))
    const parsed = JSON.parse(prefs || '{}') || {}
    return Array.isArray(parsed.recent) && parsed.recent.includes(name)
  } catch { return false }
}

async function boot() {
  overrideWorker()
  const db = await openDb()
  sharedDb = db
  const seed = await bridge.getProject()
  if (seed && seed.name) await writeSeed(db, seed)
  reviewBaseline = new Map(Object.entries(await readReviewTexts(db, projectName)))
  setInterval(() => { void poll(db) }, POLL_MS)
  bridge.onSyncRequest(async () => {
    try {
      const fresh = await bridge.getProject()
      if (fresh && fresh.name) await writeSeed(db, fresh)
    } catch { /* 同步失败时保留现有项目 */ }
    location.reload()
  })
}

await boot()
