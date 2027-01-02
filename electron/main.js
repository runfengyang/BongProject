const os = require('node:os')
const path = require('node:path')
const { pathToFileURL, fileURLToPath } = require('node:url')
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const { app, BrowserWindow, Menu, Tray, Notification, ipcMain, dialog, shell, clipboard, nativeImage, systemPreferences, screen, globalShortcut } = require('electron')
const { DatabaseService, assetTypeLabel } = require('./services/database-service')
const { BackupService } = require('./services/backup-service')
const { AssetService } = require('./services/asset-service')
const { listShareServices, shareWithService } = require('./services/share-service')
const { LiteratureService } = require('./services/literature-service')
const { defaultProjectParent, makeProjectFolderAt, allocateHubSessionDir } = require('./shared/project-folder.cjs')
const { PdfMarkService } = require('./services/pdf-mark-service')
const { BongMasterService } = require('./services/bongmaster-service')
const { LocalNotesService } = require('./services/local-notes-service')
const { AppleNotesService, syncNoteToAppleNotes } = require('./services/apple-notes-service')
const { NoteImageService } = require('./services/note-image-service')
const { buildNotePrintHtml, sanitizePdfFilename } = require('./services/note-pdf-service')
const { ChatService } = require('./services/chat-service')
const { KimiLiveService } = require('./services/kimi-live-service')
const { OpenCodeUpdater } = require('./services/opencode-updater')
const { NavFloatWindow } = require('./services/nav-float-window')
const { WorkbenchWatchService } = require('./services/workbench-watch-service')
const { OpenCodeKernelService } = require('./services/opencode-kernel-service')
const { LearningService } = require('./services/learning-service')
const { CodexImportService } = require('./services/codex-import-service')
const { FrecencyService } = require('./services/frecency-service')
const { AssetWatchService } = require('./services/asset-watch-service')
const { DbWorkerService } = require('./services/db-worker-service')
const assetQuery = require('./shared/asset-query.mjs')
const { LocalTaskService } = require('./services/local-task-service')
const { PlannerHubService } = require('./services/planner-hub-service')
const { HubCapabilitiesService } = require('./services/hub-capabilities-service')
const { ActivityService } = require('./services/activity-service')
const { QuotaService } = require('./services/quota-service')
const { QuotaSettingsStore } = require('./services/quota-settings')
const { PdfEngineService } = require('./services/pdf-engine-service')
const { editPdf: editPdfWithDarkline, resolveBinary: resolveDarklineBinary, darklineRoot: resolveDarklineRoot } = require('./services/darkline-service')
const { magicScraperMcpServer } = require('./services/magic-scraper-service')
const { DarklineWebService } = require('./services/darkline-web-service')
const { PapilotService, cleanError: papilotError } = require('./services/papilot-service')
const { TexcraftService } = require('./services/texcraft-service')
const { BrowserService } = require('./services/browser-service')
const { BrowserSettingsService } = require('./services/browser-settings-service')
const { ChromeImportService, browserConfig, mergeImportStates } = require('./services/chrome-import-service')
const { PaperWatchService } = require('./services/paper-watch-service')
const { ScreenshotService } = require('./services/screenshot-service')
const { PasswordService } = require('./services/password-service')
const { editableContextMenuTemplate } = require('./services/edit-context-menu')
const { listenForBrowserOpens, normalizeExternalUrl } = require('./services/browser-bridge-service')
const { listenForPdfEditRequests } = require('./services/pdf-edit-bridge-service')
const { listenForTexcraftRequests } = require('./services/texcraft-bridge-service')
const { ocrPdf, ocrText } = require('./services/pdf-ocr-service')
const voice = require('./services/voice-service')
const updateService = require('./services/update-service')

const isMcpServerMode = process.argv.includes('--mcp-server')
if (isMcpServerMode && process.env.ELECTRON_RUN_AS_NODE !== '1') {
  // MCP 以纯 Node 方式（ELECTRON_RUN_AS_NODE）重新启动自己，不创建 NSApplication、不碰 Dock：
  // 同 bundle 的 accessory 辅助进程会让 macOS 把 BongProject 的 Dock 图标当成未运行。
  const { spawn } = require('node:child_process')
  const script = path.join(app.getAppPath(), 'mcp', 'server.js')
  const forwarded = process.argv.slice(2).filter(arg => arg !== '--mcp-server')
  const child = spawn(process.execPath, [script, ...forwarded], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  child.on('error', () => process.exit(1))
  child.unref()
  app.exit(0)
  return
}
app.setName('BongProject')
app.setAboutPanelOptions({ applicationName: 'BongProject', applicationVersion: app.getVersion(), copyright: "Copyright © 2026 Ason's BongBong", credits: 'Ason\'s BongBong' })
app.on('second-instance', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
})
const dataDir = app.commandLine.getSwitchValue('user-data-dir')
if (dataDir) {
  const directory = path.resolve(dataDir)
  fs.mkdirSync(directory, { recursive: true })
  app.setPath('userData', directory)
}
// 对话地址 bongproject://project/<id>/chat?session=<id>：点击后在应用里打开对应项目与对话。
// 隔离测试 profile（--user-data-dir）与 --mcp-server 不注册系统协议，避免污染本机默认处理器。
const DEEP_LINK_SCHEME = 'bongproject'
if (!dataDir && !isMcpServerMode) {
  try {
    if (process.defaultApp) {
      if (process.argv.length >= 2) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [path.resolve(process.argv[1])])
    } else {
      app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME)
    }
  } catch { /* 注册失败时仍可复制地址 */ }
}
const DEEP_LINK_SECTIONS = new Set(['workbench', 'assets', 'detail', 'literature', 'notes', 'chat', 'tasks', 'latex'])
function parseDeepLink(raw) {
  const value = String(raw || '').trim()
  if (!value.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}:`)) return null
  try {
    const url = new URL(value)
    const parts = url.pathname.split('/').filter(Boolean).map(part => decodeURIComponent(part))
    const host = url.hostname.toLowerCase()
    if (host === 'hub') {
      const session = String(url.searchParams.get('session') || '')
      const side = String(url.searchParams.get('side') || '')
      return { projectId: 0, section: 'chat', hub: true, ...(session ? { session } : {}), ...(side ? { side } : {}) }
    }
    const projectRaw = host === 'project' || host === 'projects' ? parts[0] : host
    const sectionRaw = host === 'project' || host === 'projects' ? parts[1] : parts[0]
    const projectId = Number(projectRaw)
    if (!Number.isSafeInteger(projectId) || projectId <= 0) return null
    const section = DEEP_LINK_SECTIONS.has(sectionRaw) ? sectionRaw : 'assets'
    const session = String(url.searchParams.get('session') || '')
    const side = String(url.searchParams.get('side') || '')
    return { projectId, section, ...(session ? { session } : {}), ...(side ? { side } : {}) }
  } catch { return null }
}
const pendingDeepLinks = []
function openDeepLink(raw) {
  const target = parseDeepLink(raw)
  if (!target) return false
  const send = () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:open-deep-link', target)
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingDeepLinks.push(target)
    if (app.isReady()) createWindow()
    return true
  }
  focusMainWindow()
  if (mainWindow.webContents.isLoadingMainFrame()) mainWindow.webContents.once('did-finish-load', send)
  else send()
  return true
}
function handleDeepLinkArgs(argv = []) {
  for (const arg of argv) {
    if (typeof arg === 'string' && arg.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}:`)) openDeepLink(arg)
  }
}
function flushPendingDeepLinks() {
  if (!pendingDeepLinks.length || !mainWindow || mainWindow.isDestroyed()) return
  const targets = pendingDeepLinks.splice(0, pendingDeepLinks.length)
  const send = () => {
    for (const target of targets) mainWindow?.webContents.send('app:open-deep-link', target)
  }
  if (mainWindow.webContents.isLoadingMainFrame()) mainWindow.webContents.once('did-finish-load', send)
  else send()
}
app.on('open-url', (event, url) => {
  event.preventDefault()
  openDeepLink(url)
})
let mainWindow
let database
let backupService
let assetService
let literatureService
let pdfMarkService
let pdfEngine
let bongmaster
let localNotes
let hubNotes
let appleNotes
let noteImages
let chatService
let kimiLive
let opencodeUpdater
let opencodeKernel
let learningService
let codexImportService
let assetFrecency
let assetWatch
let assetSearch = null
let chatSearch = null
let navFloat = null
const workbenchWatch = new WorkbenchWatchService()
let chatKernelMode = 'opencode'
let localTasks
let plannerHub = null
let hubCapabilities = null
let submissionService
let activityService
let quotaService
let quotaSettings
let browserService
let passwordService = null
let passwordIpcRegistered = false
let darklineWebService
let papilotService
let texcraftService
let browserBridge
let pdfEditBridge
let hubBridge
let texcraftBridge
let browserSettings
let browserImports = {}
let paperWatch
let screenshotService = null
let activeBrowserProjectId = null
let tray = null
let trayState = { running: [], errors: [], done: [], recent: [] }
let openCodeSyncChain = Promise.resolve()
let openCodeSyncTimer = null
const openCodeSyncPending = new Set()
const undoJournal = new Map()

function trayImage(active) {
  const image = nativeImage.createFromPath(path.join(__dirname, 'assets', active ? 'trayActiveTemplate.png' : 'trayTemplate.png'))
  if (!image.isEmpty()) image.setTemplateImage(true)
  return image
}

function normalizeTrayItem(item) {
  const projectId = Number(item?.projectId)
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return null
  const sessionId = String(item?.sessionId || '')
  const section = String(item?.section || '')
  return {
    projectId,
    sessionId,
    projectName: String(item?.projectName || `项目 ${projectId}`).slice(0, 60),
    title: String(item?.title || '对话').slice(0, 120),
    section,
    at: Number(item?.at) || 0
  }
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    mainWindow?.once('ready-to-show', () => { mainWindow?.show(); mainWindow?.focus() })
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  try { app.focus({ steal: true }) } catch { /* 旧系统不支持 steal 时忽略 */ }
}

function openChatInApp(item) {
  const target = normalizeTrayItem(item)
  if (!target) return
  const send = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:open-chat', { projectId: target.projectId, sessionId: target.sessionId })
    }
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    mainWindow?.webContents.once('did-finish-load', send)
    return
  }
  focusMainWindow()
  if (mainWindow.webContents.isLoadingMainFrame()) mainWindow.webContents.once('did-finish-load', send)
  else send()
}

function openNewChatInApp() {
  const send = () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:new-chat')
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    mainWindow?.webContents.once('did-finish-load', send)
    return
  }
  focusMainWindow()
  if (mainWindow.webContents.isLoadingMainFrame()) mainWindow.webContents.once('did-finish-load', send)
  else send()
}

function recentChatSessions(limit = 6) {
  if (!chatService) return []
  try {
    return chatService.recentSessions(limit)
      .map(row => ({
        projectId: Number(row.project_id),
        projectName: String(row.project_name || `项目 ${row.project_id}`),
        title: String(row.title || '对话'),
        sessionId: String(row.source_session_id || row.id || ''),
        updatedAt: Number(row.updated_at) || 0
      }))
      .filter(item => Number.isSafeInteger(item.projectId) && item.projectId > 0 && item.title.trim())
  } catch { return [] }
}

function recentSessionLabel(item) {
  const title = item.title.length > 34 ? `${item.title.slice(0, 33)}…` : item.title
  const project = item.projectName.length > 22 ? `${item.projectName.slice(0, 21)}…` : item.projectName
  return `${title} · ${project}`
}

function recentSessionMenuItems(limit = 6) {
  return recentChatSessions(limit).map(item => ({
    label: recentSessionLabel(item),
    click: () => openChatInApp({ projectId: item.projectId, sessionId: item.sessionId, projectName: item.projectName, title: item.title })
  }))
}

let dockMenuSignature = ''
function buildDockMenu() {
  const recentItems = recentSessionMenuItems(6)
  const items = []
  if (recentItems.length) items.push({ label: '最近会话', enabled: false }, ...recentItems)
  else items.push({ label: '最近会话', enabled: false }, { label: '暂无会话', enabled: false })
  items.push(
    { type: 'separator' },
    { label: '新建会话', click: () => openNewChatInApp() },
    { type: 'separator' },
    { label: '打开 BongProject', click: () => focusMainWindow() }
  )
  return Menu.buildFromTemplate(items)
}

function updateDockMenu() {
  if (process.platform !== 'darwin' || typeof app.dock?.setMenu !== 'function') return
  const recent = recentChatSessions(6)
  const signature = recent.map(item => `${item.projectId}:${item.sessionId}:${item.title}:${item.projectName}:${item.updatedAt}`).join('|')
  if (signature === dockMenuSignature) return
  dockMenuSignature = signature
  try { app.dock.setMenu(buildDockMenu()) } catch { /* Dock 菜单不可用时忽略 */ }
}

function openProjectInApp(item) {
  const target = item?.overview ? { overview: true } : normalizeTrayItem(item)
  if (!target) return
  const send = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:open-project', target.overview ? { overview: true } : { projectId: target.projectId, section: target.section || 'assets' })
    }
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    mainWindow?.webContents.once('did-finish-load', send)
    return
  }
  focusMainWindow()
  if (mainWindow.webContents.isLoadingMainFrame()) mainWindow.webContents.once('did-finish-load', send)
  else send()
}

function startScreenshotFromMenu() {
  if (!screenshotService) return
  // 托盘菜单点击后 macOS 还要一点时间收起菜单，稍等再抓屏，避免把菜单拍进截图
  setTimeout(() => runBackgroundScreenshot(), 180)
}
function runBackgroundScreenshot() {
  if (!screenshotService) return
  screenshotService.start({ fromApp: false }).then(result => {
    if (result && result.ok === false && result.error && !result.permission) {
      if (Notification.isSupported()) new Notification({ title: 'BongProject', body: result.error }).show()
    }
  }).catch(() => {})
}
const SCREENSHOT_SHORTCUT = 'CommandOrControl+Shift+X'
function registerScreenshotShortcut() {
  try {
    globalShortcut.unregister(SCREENSHOT_SHORTCUT)
    if (!globalShortcut.register(SCREENSHOT_SHORTCUT, () => runBackgroundScreenshot())) {
      console.warn('[screenshot] 全局快捷键注册失败:', SCREENSHOT_SHORTCUT)
    }
  } catch (error) {
    console.warn('[screenshot] 全局快捷键注册异常:', error?.message || error)
  }
}

function buildTrayMenu() {
  const running = trayState.running
  const errors = trayState.errors
  const done = trayState.done
  const recent = trayState.recent
  const menu = [
    { label: '截图', click: () => startScreenshotFromMenu() },
    { type: 'separator' },
    { label: '打开 BongProject', click: () => focusMainWindow() },
    { label: '项目概况', click: () => openProjectInApp({ overview: true }) }
  ]
  const recentSessions = recentSessionMenuItems(6)
  if (recentSessions.length) {
    menu.push({ type: 'separator' }, { label: '最近会话', enabled: false }, ...recentSessions)
  }
  menu.push({ type: 'separator' }, { label: '新建会话', click: () => openNewChatInApp() })
  if (recent.length) {
    menu.push({ type: 'separator' }, { label: '最近项目', enabled: false })
    for (const item of recent.slice(0, 4)) {
      menu.push({ label: item.projectName, click: () => openProjectInApp(item) })
    }
  }
  if (running.length) {
    menu.push({ type: 'separator' }, { label: `进行中（${running.length}）`, enabled: false })
    for (const item of running.slice(0, 6)) {
      menu.push({ label: `${item.projectName} · ${item.title}`, click: () => openChatInApp(item) })
    }
  }
  if (errors.length) {
    menu.push({ type: 'separator' }, { label: `报错（${errors.length}）`, enabled: false })
    for (const item of errors.slice(0, 6)) {
      menu.push({ label: `${item.projectName} · ${item.title}`, click: () => openChatInApp(item) })
    }
  }
  if (done.length) {
    menu.push({ type: 'separator' }, { label: `已完成（${done.length}）`, enabled: false })
    for (const item of done.slice(0, 8)) {
      menu.push({ label: `${item.projectName} · ${item.title}`, click: () => openChatInApp(item) })
    }
  }
  if (!running.length && !errors.length && !done.length) menu.push({ type: 'separator' }, { label: '暂无 AI 对话', enabled: false })
  menu.push({ type: 'separator' }, { label: '退出 BongProject', click: () => app.quit() })
  return Menu.buildFromTemplate(menu)
}

function updateTray() {
  if (!tray || tray.isDestroyed?.()) return
  const done = trayState.done.length
  const errors = trayState.errors.length
  const running = trayState.running.length
  tray.setImage(trayImage(done > 0))
  if (process.platform === 'darwin' && typeof tray.setTitle === 'function') tray.setTitle(done > 0 ? ` ${done}` : '')
  const parts = ['BongProject']
  if (running) parts.push(`${running} 进行中`)
  if (errors) parts.push(`${errors} 报错`)
  if (done) parts.push(`${done} 已完成`)
  tray.setToolTip(parts.join(' · '))
  tray.setContextMenu(buildTrayMenu())
  try { app.setBadgeCount(done) } catch { /* 部分环境不支持角标 */ }
}

function createTray() {
  if (tray) return
  tray = new Tray(trayImage(trayState.done.length > 0))
  tray.setToolTip('BongProject')
  tray.setContextMenu(buildTrayMenu())
  tray.on('double-click', () => focusMainWindow())
}

function notifyChatDone(payload) {
  const item = normalizeTrayItem(payload)
  if (!item || !Notification.isSupported()) return
  const note = new Notification({
    title: `${item.projectName} · 对话完成`,
    body: item.title,
    silent: false
  })
  note.on('click', () => openChatInApp(item))
  note.show()
}

function registerUndo(projectId, descriptor, label) {
  const token = randomUUID()
  undoJournal.set(token, { projectId, descriptor, label })
  if (undoJournal.size > 100) undoJournal.delete(undoJournal.keys().next().value)
  return { token, label }
}

async function undoOperation(projectId, token) {
  const record = undoJournal.get(token)
  if (!record || record.projectId !== projectId) throw new Error('撤销记录已失效')
  const descriptor = record.descriptor
  let result
  let changes = null
  const affectedProjectIds = []
  if (descriptor.type === 'discard') {
    const entries = Array.isArray(descriptor.entries) ? descriptor.entries : [{ sourceId: descriptor.sourceId, path: descriptor.path }]
    const removed = []
    for (const entry of entries) {
      await assetService.trashEntry(projectId, { sourceId: entry.sourceId, path: entry.path })
      removed.push({ sourceId: entry.sourceId, path: entry.path })
    }
    result = { trashed: removed.length }
    changes = { remove: removed }
  } else if (descriptor.type === 'move') {
    result = await assetService.moveEntryExact(projectId, descriptor)
    changes = {
      remove: [{ sourceId: descriptor.sourceId, path: descriptor.path }],
      fetch: [{ sourceId: result.sourceId, path: result.relativePath }]
    }
    if (descriptor.targetProjectId && descriptor.targetProjectId !== projectId) affectedProjectIds.push(descriptor.targetProjectId)
  } else if (descriptor.type === 'rename') {
    result = await assetService.renameEntry(projectId, { sourceId: descriptor.sourceId, path: descriptor.path, newName: descriptor.name })
    changes = {
      remove: [{ sourceId: descriptor.sourceId, path: descriptor.path }],
      fetch: [{ sourceId: result.sourceId, path: result.relativePath }]
    }
  } else if (descriptor.type === 'restore') {
    result = await assetService.restoreTrashedEntry(projectId, descriptor)
    changes = { fetch: [{ sourceId: result.sourceId, path: result.relativePath }] }
  } else {
    throw new Error('未知的撤销操作')
  }
  undoJournal.delete(token)
  return { ...result, changes, ...(affectedProjectIds.length ? { affectedProjectIds } : {}) }
}

function receive(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error('请求来源无效')
    }
    return handler(...args)
  })
}

// 工作台浏览器密码管理：密码明文只留在主进程内存 token 与 safeStorage 加密文件里，渲染层只拿元数据与一次性 prompt token。
function registerPasswordIpc() {
  const { normalizeOrigin, isSavableUrl, displayHost, siteKeyFor } = require('./shared/password-rules.cjs')
  const promptTokens = new Map()
  const activeCandidates = new Map()

  const sendPasswordEvent = payload => {
    const win = mainWindow
    if (!win || win.isDestroyed()) return
    try { win.webContents.send('browser:password-event', payload) } catch { /* window closing */ }
  }

  const readPasswordFieldState = async contents => {
    if (!contents || contents.isDestroyed() || contents.isLoading()) return null
    try {
      const value = await contents.executeJavaScript(`(() => {
        const vis = e => {
          if (!e || e.disabled) return false
          const r = e.getBoundingClientRect()
          const s = window.getComputedStyle(e)
          return (r.width > 0 || r.height > 0) && s.visibility !== 'hidden' && s.display !== 'none'
        }
        return Array.from(document.querySelectorAll('input[type="password"], input[autocomplete="current-password"]')).filter(vis).map(e => Boolean(e.value))
      })()`, true)
      return Array.isArray(value) ? value : null
    } catch { return null }
  }

  const handleCandidate = (record, payload = {}) => {
    if (!record || record.closed || record.contents.isDestroyed()) return
    const origin = normalizeOrigin(payload.origin)
    if (!origin || !isSavableUrl(origin)) return
    let username = String(payload.username || '').trim().slice(0, 300)
    if (username) record.lastLoginUsername = { site: siteKeyFor(origin), username }
    else if (record.lastLoginUsername && record.lastLoginUsername.site === siteKeyFor(origin)) username = record.lastLoginUsername.username
    const password = String(payload.password || '')
    // 空密码视为「第一步仅提交了用户名」信号，只记用户名供第二步合并，不弹保存提示。
    if (!password || password.length > 4096) return

    const prev = activeCandidates.get(record.id)
    if (prev && prev.origin === origin && prev.username === username && prev.password === password) return
    if (passwordService.candidateKind({ origin, username, password }) === 'skip') return
    if (prev?.timer) clearTimeout(prev.timer)

    if (promptTokens.size > 40) {
      const now = Date.now()
      for (const [key, item] of promptTokens) if (item.expiresAt < now) promptTokens.delete(key)
    }
    const candidate = { token: randomUUID(), origin, username, password, timer: null }
    activeCandidates.set(record.id, candidate)
    const startedAt = Date.now()

    const tick = async () => {
      const current = activeCandidates.get(record.id)
      if (!current || current.token !== candidate.token || record.closed || record.contents.isDestroyed()) return
      if (Date.now() - startedAt > 6500) {
        activeCandidates.delete(record.id)
        return
      }
      const state = await readPasswordFieldState(record.contents)
      if (activeCandidates.get(record.id)?.token !== candidate.token) return
      const age = Date.now() - startedAt
      // 登录成功判定：跳转后新页面没有密码框，或本页密码框被站点清空；仍填着原密码（大概率登录失败）则继续观察，超时不提示。
      if (Array.isArray(state) && (state.length === 0 || state.every(value => value === false)) && age >= 350) {
        activeCandidates.delete(record.id)
        const kind = passwordService.candidateKind({ origin, username, password })
        if (kind === 'skip') return
        const token = randomUUID()
        promptTokens.set(token, { origin, username, password, recordId: record.id, expiresAt: Date.now() + 120000 })
        sendPasswordEvent({
          type: 'prompt',
          projectId: record.projectId,
          key: record.key,
          prompt: { token, origin, host: displayHost(origin), username, kind }
        })
        return
      }
      candidate.timer = setTimeout(tick, 450)
    }
    candidate.timer = setTimeout(tick, 400)
  }

  ipcMain.on('browser-password:candidate', (event, payload) => {
    const record = browserService?.recordForSender(event.sender)
    if (record) handleCandidate(record, payload || {})
  })

  ipcMain.on('browser-password:field-focus', event => {
    const record = browserService?.recordForSender(event.sender)
    if (!record || record.closed || record.contents.isDestroyed()) return
    const list = passwordService.accountsForUrl(record.contents.getURL() || record.url)
    if (list.items.length) sendPasswordEvent({ type: 'suggest', projectId: record.projectId, key: record.key, origin: list.origin })
  })

  receive('browser-password:accounts', input => {
    const record = input?.projectId != null && input?.key ? browserService?.recordForKey(Number(input.projectId), String(input.key)) : null
    const url = record ? (record.contents.getURL() || record.url) : String(input?.url || '')
    return passwordService.accountsForUrl(url)
  })

  receive('browser-password:fill', async input => {
    const record = browserService?.recordForKey(Number(input?.projectId), String(input?.key || ''))
    if (!record || record.closed || record.contents.isDestroyed()) return { ok: false, reason: 'tab-closed' }
    const cred = await passwordService.credentialById(input?.id, '验证 Touch ID 以填充密码')
    if (!cred) return { ok: false, reason: 'unlock-cancelled' }
    const currentUrl = record.contents.getURL() || record.url
    // 防止用户点开下拉后切了标签或跳了页面把密码填进别的站点：仅允许同主域页面接收该账号。
    const targetSite = siteKeyFor(currentUrl)
    if (!targetSite || targetSite !== siteKeyFor(cred.origin)) return { ok: false, reason: 'origin-mismatch' }
    record.contents.send('browser-password:fill', { username: cred.username, password: cred.password })
    return { ok: true }
  })

  receive('browser-password:resolve-prompt', input => {
    const token = String(input?.token || '')
    const entry = promptTokens.get(token)
    promptTokens.delete(token)
    if (!entry || Date.now() > entry.expiresAt) return { ok: false, reason: 'expired' }
    const action = String(input?.action || 'dismiss')
    if (action === 'save') return { ok: passwordService.save(entry.origin, entry.username, entry.password) }
    if (action === 'never') {
      passwordService.setNeverSave(entry.origin, true)
      return { ok: true }
    }
    passwordService.dismissCandidate(entry)
    return { ok: true }
  })

  receive('browser-password:list', () => passwordService.listAll())
  receive('browser-password:add', input => passwordService.addManual(input || {}))
  receive('browser-password:remove', input => ({ ok: passwordService.remove(input?.id) }))
  receive('browser-password:reveal', async input => {
    const cred = await passwordService.credentialById(input?.id, '验证 Touch ID 以查看密码')
    return cred ? { ok: true, password: cred.password } : { ok: false, reason: 'unlock-cancelled' }
  })
  receive('browser-password:lock', () => {
    passwordService.lock()
    return { ok: true }
  })
  receive('browser-password:set-never', input => ({
    ok: true,
    list: passwordService.setNeverSave(input?.origin, Boolean(input?.value))
  }))
}

function activeKernel() {
  return chatKernelMode === 'opencode' ? opencodeKernel : kimiLive
}

// 会话 id 本身带内核前缀：即使快速切换项目时全局模式还没切回来，也把请求送到正确的内核。
function kernelForSession(sessionId) {
  const id = String(sessionId || '')
  if (id.startsWith('ses_') && opencodeKernel) return opencodeKernel
  if (id.startsWith('session_') && kimiLive && !chatOpenCodeOnly()) return kimiLive
  return activeKernel()
}

function requireKimi() {
  if (chatKernelMode !== 'kimi' || chatOpenCodeOnly()) throw new Error('OpenCode 模式下不支持该 Kimi 操作')
  return kimiLive
}

function chatKernelStatePath() {
  return path.join(app.getPath('userData'), 'chat-kernel.json')
}

const appPackage = require('../package.json')

function opencodeOnlyMode() {
  return process.env.BONGPROJECT_OPENCODE_ONLY === '1' || appPackage.releaseMode === 'opencode'
}

// Kimi 内核已停用（代码保留在 electron/services/kimi-live-service.js）；
// 需要恢复时把 package.json 的 kimiKernel 改为 true 并重新打包。
function chatOpenCodeOnly() {
  return appPackage.kimiKernel !== true
}

// 投稿进展（SubmissionService / 投稿抓取 IPC）默认不进构建；
// 需要时把 package.json 的 submissionTracking 改为 true 并重新打包。
function submissionTrackingEnabled() {
  return appPackage.submissionTracking === true
}

function localFormalTaskRow(task = {}) {
  const done = Boolean(task.is_completed)
  return {
    id: task.id,
    source: 'bm-task',
    title: task.title || '',
    status: done ? '已完成' : '待办',
    priority: task.priority || '中',
    assignee: '',
    date: task.date || '',
    notes: task.notes || '',
    tags: task.tags || '',
    is_completed: done,
    is_archived: false,
    completed_at: done ? task.updated_at || '' : '',
    updated_at: task.updated_at || ''
  }
}

function formalInputToLocal(input = {}) {
  const out = {
    title: input.title !== undefined ? input.title : input.name,
    date: input.date !== undefined ? input.date : input.due_date,
    notes: input.notes !== undefined ? input.notes : input.description,
    tags: input.tags,
    priority: input.priority
  }
  if (input.is_completed !== undefined) out.is_completed = Boolean(input.is_completed)
  else if (input.status !== undefined) out.is_completed = input.status === '已完成'
  return out
}

function readChatKernelMode() {
  if (chatOpenCodeOnly()) return 'opencode'
  try {
    const state = JSON.parse(fs.readFileSync(chatKernelStatePath(), 'utf8'))
    return state?.mode === 'opencode' ? 'opencode' : 'kimi'
  } catch { return 'kimi' }
}

function saveChatKernelMode(mode) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true })
    fs.writeFileSync(chatKernelStatePath(), JSON.stringify({ mode }, null, 2))
  } catch { /* ignore */ }
}

async function syncArchiveToKernel(projectId, sessionIds, archived) {
  if (archived === undefined) return
  for (const sessionId of sessionIds) {
    const row = chatService.getSourceSession(projectId, sessionId)
    if (!row || row.agent_kind !== 'main') continue
    const apiId = row.source_session_id
    if (!apiId || apiId.includes(':')) continue
    const action = archived ? 'archiveSession' : 'restoreSession'
    // 本地导入/测试的会话可能不在内核里：先同步本地归档状态，内核不存在时静默忽略。
    try {
      if (row.source === 'kimi' && kimiLive && !chatOpenCodeOnly()) await kimiLive[action](apiId)
      else if (row.source === 'opencode' && opencodeKernel) await opencodeKernel[action](apiId)
    } catch (failure) {
      const message = String(failure?.message || failure)
      if (!/Session not found|not found|404/i.test(message)) throw failure
    }
  }
}

// 增量同步一个 OpenCode 会话到本地 chat_messages：有同步断点且断点仍在远端时只追加新消息，
// 否则（首次同步 / 历史被重写 / 撤回 / 消息变少）回退到全量重写。
// 同一会话的同步串行执行：并发两次会读到同一个断点、把同一批新消息各追加一遍。
const openCodeSyncLocks = new Map()
function syncOpenCodeSession(id) {
  const key = String(id || '')
  const previous = openCodeSyncLocks.get(key) || Promise.resolve()
  const run = previous.catch(() => {}).then(() => syncOpenCodeSessionNow(key))
  const tail = run.catch(() => {})
  openCodeSyncLocks.set(key, tail)
  tail.finally(() => { if (openCodeSyncLocks.get(key) === tail) openCodeSyncLocks.delete(key) })
  return run
}
async function syncOpenCodeSessionNow(id) {
  const checkpoint = chatService.openCodeSyncState(id)
  if (checkpoint) {
    try {
      const delta = await opencodeKernel.getSessionDelta(id, checkpoint)
      if (delta && !delta.full && delta.session) {
        chatService.upsertOpenCodeSession(delta.session, delta.messages || [], delta.usage || [], { append: true, syncMeta: delta.syncMeta, compactionCandidates: delta.compactionCandidates || [] })
        return { incremental: true, messages: (delta.messages || []).length }
      }
    } catch { /* 断点不可用时回退全量同步 */ }
  }
  const data = await opencodeKernel.getSessionSync(id)
  chatService.upsertOpenCodeSession(data.session, data.messages || [], data.usage || [], { syncMeta: data.syncMeta || null, compactionCandidates: data.compactionCandidates || [] })
  return { incremental: false, messages: (data.messages || []).length }
}

function scheduleOpenCodeSync(sessionId = '', delay = 450) {
  if (sessionId) openCodeSyncPending.add(String(sessionId))
  if (openCodeSyncTimer) return
  openCodeSyncTimer = setTimeout(() => {
    openCodeSyncTimer = null
    const ids = [...openCodeSyncPending]
    openCodeSyncPending.clear()
    if (!ids.length) return
    openCodeSyncChain = openCodeSyncChain.catch(() => {}).then(async () => {
      for (const id of ids) {
        try {
          await syncOpenCodeSession(id)
        } catch { /* session may have been deleted */ }
      }
      chatService.refreshProjectLinks()
      chatService.emitIndex({ updated: true })
    })
  }, delay)
}

async function runSyncOpenCodeSessions() {
  const sessions = await opencodeKernel.listSessions()
  const valid = new Set()
  const syncedIds = []
  let legacyCheckedOk = true
  for (const session of sessions) {
    const id = String(session?.id || '')
    if (!id) continue
    valid.add(id)
    const updatedAt = Date.parse(session.updated_at) || Date.now()
    if (chatService.hasLegacyCompaction(`opencode:${id}`)) legacyCheckedOk = false
    if (!chatService.needsOpenCodeSync(id, updatedAt) && !chatService.needsOpenCodeHeal(id)) continue
    try {
      const result = await syncOpenCodeSession(id)
      chatService.forgetLegacyCompaction(`opencode:${id}`)
      if (result && Number(result.messages) > 0) syncedIds.push(`opencode:${id}`)
    } catch { /* skip session on transient failure */ }
  }
  if (!opencodeKernel.lastSessionsTruncated) chatService.pruneOpenCodeSessions(valid)
  chatService.refreshProjectLinks()
  if (!opencodeKernel.lastSessionsTruncated && legacyCheckedOk) chatService.markLegacyCompactionClean()
  // 全量同步（例如旧版断点自动修复）不会改变 updated_at，通知渲染进程强制重载当前打开的会话。
  if (syncedIds.length) chatService.emitIndex({ updated: true, syncedIds })
  return sessions.length
}

let openCodeFullSync = null
function syncOpenCodeSessions() {
  if (openCodeFullSync) return openCodeFullSync
  openCodeFullSync = openCodeSyncChain.catch(() => {}).then(runSyncOpenCodeSessions)
  openCodeSyncChain = openCodeFullSync.catch(() => {})
  openCodeFullSync.finally(() => { openCodeFullSync = null }).catch(() => {})
  return openCodeFullSync
}

function stripHtml(value) {
  return String(value || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 20000)
}

async function enrichLiteratureMeta(meta) {
  if (!meta?.doi || (meta.title && meta.authors && meta.journal)) return meta
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4000)
    const response = await fetch(`https://api.crossref.org/works/${encodeURIComponent(meta.doi)}`, {
      signal: controller.signal,
      headers: { 'User-Agent': 'BongProject/0.1 (mailto:bongproject@localhost)' }
    })
    clearTimeout(timer)
    if (!response.ok) return meta
    const item = (await response.json())?.message || {}
    const authors = Array.isArray(item.author)
      ? item.author.map(author => [author.given, author.family].filter(Boolean).join(' ') || author.name || '').filter(Boolean).join('; ')
      : ''
    return {
      ...meta,
      title: meta.title || item.title?.[0] || '',
      authors: meta.authors || authors,
      year: meta.year || item.issued?.['date-parts']?.[0]?.[0] || null,
      journal: meta.journal || item['container-title']?.[0] || '',
      abstract: meta.abstract || stripHtml(item.abstract),
      tags: meta.tags || (Array.isArray(item.subject) ? item.subject.join(', ') : '')
    }
  } catch { return meta }
}

async function saveWebToLiterature(projectId, key, options = {}) {
  if (!browserService) throw new Error('工作台浏览器不可用')
  const meta = await enrichLiteratureMeta(await browserService.captureLiterature(projectId, key))
  const collectionIds = options.collectionId ? [Number(options.collectionId)].filter(Number.isSafeInteger) : []
  const saved = literatureService.saveFromBrowser(projectId, { ...meta, collection_ids: collectionIds })
  let item = saved.item
  let attached = false
  try {
    if (options.attachPdf !== false && !item.attachment_path) {
      const fallback = /\.pdf(?:[?#]|$)/i.test(meta.url || '') ? meta.url : ''
      const pdf = await browserService.fetchPdf(projectId, key, meta.pdfUrl || fallback)
      if (pdf) {
        item = await literatureService.attachPath(projectId, item.id, pdf.path, meta.pdfName || pdf.name)
        attached = true
      }
    }
  } catch { /* 文献已保存，附件失败不影响结果 */ }
  return { item, duplicate: saved.duplicate, attached }
}

async function resolveLiteraturePdfSource(projectId, ref) {
  if (!ref || !['asset', 'local'].includes(ref.type)) throw new Error('无效的 PDF 引用')
  if (ref.type === 'asset') return assetService.resolveAsset(projectId, ref.assetId)
  const target = String(ref.path || '')
  if (!target || !path.isAbsolute(target)) throw new Error('无效的文件路径')
  return { path: path.resolve(target), name: path.basename(target) }
}

function projectDirectoryRoots(projectId) {
  database.getProject(projectId)
  const workspace = database.getWorkspace(projectId)
  return (workspace.sources || [])
    .filter(source => source.kind === 'directory' && fs.existsSync(source.path))
    .map(source => source.path)
    .sort((left, right) => right.length - left.length)
}

function projectSessionContext(projectId, cwd) {
  const id = Number(projectId)
  if (!Number.isInteger(id) || id <= 0) return ''
  let project = null
  let sources = []
  try {
    project = database.getProject(id)
    sources = database.getWorkspace(id).sources || []
  } catch { return '' }
  const current = String(cwd || '').replace(/\/+$/, '')
  const seen = new Set()
  const rows = []
  for (const source of sources) {
    if (source.kind !== 'directory' || !source.path || !fs.existsSync(source.path)) continue
    const dir = path.resolve(String(source.path)).replace(/\/+$/, '') || '/'
    if (seen.has(dir)) continue
    seen.add(dir)
    const name = String(source.name || '').trim()
    const suffix = name && name !== path.basename(dir) ? `（来源「${name}」）` : ''
    rows.push(`- ${dir === current ? '当前工作目录' : '项目挂载目录'}：${dir}${suffix}`)
  }
  if (seen.size < 2) return ''
  if (current && !seen.has(current)) rows.unshift(`- 当前工作目录：${current}`)
  return [
    `这是 BongProject 项目「${project?.name || id}」中的对话。该项目共挂载了 ${seen.size} 个本地目录：`,
    ...rows,
    '这些目录都属于同一个项目；如需读取或操作当前工作目录以外的目录，请直接使用上面对应的绝对路径。'
  ].join('\n')
}

function hubContextInstructionText() {
  const projects = database.db.prepare('SELECT id, name, status, focus FROM projects ORDER BY focus DESC, updated_at DESC LIMIT 60').all()
  const sources = database.db.prepare("SELECT project_id, path FROM sources WHERE kind = 'directory'").all()
  const projectRows = projects.map(p => {
    const dirs = sources.filter(s => s.project_id === p.id).map(s => s.path).slice(0, 4)
    return `- #${p.id} ${p.name}（${p.status}${p.focus === 1 ? '，焦点' : ''}）${dirs.length ? `：${dirs.join('、')}` : ''}`
  })
  return [
    '你是 BongProject 主页的「AI 大总管」，负责跨项目协调、任务与日程统筹、文献与资料整理以及通用研究与自动化工作。',
    '你的技能集独立于各个项目内部的 skill，并与「学习」功能打通（长期记忆与已沉淀的学习技能对你生效）。',
    '主页「提醒」页（提醒事项）、「日历」页（日程）和「任务看板」页的数据与增删改，必须使用 hub-tools MCP 的 hub_reminder_*、hub_calendar_*、hub_task_* 工具（工具不直接可见时，在 Code Mode 里 search 命名空间 "hub-tools" 或关键词 reminder / calendar / task，再用 execute 调用）。bongproject MCP 没有提醒、日历或任务工具，不要去 bongproject 里搜这些功能。',
    '主页「便签」页（左侧全局导航「便签」，记录杂项事项，与项目便签完全分开）用 hub-tools MCP 的 hub_note_list / hub_note_get / hub_note_save / hub_note_delete / hub_note_restore / hub_note_categories（Code Mode 里 search 命名空间 "hub-tools" 或关键词 note / 便签）。用户说「写便签 / 记个便签 / 把…记到便签里」且没有明确指定某个项目时，一律写进主页便签（hub_note_save，不需要 projectId），不要写进项目便签，也不要写进提醒或任务看板。',
    'bongproject MCP 用于项目、文献、资产/文件、项目便签（note_*，仅当用户明确要操作某个项目的便签时使用，需该项目 projectId；其 note_* 传 projectId=0 也会落到主页便签，但优先直接用 hub-tools 的 hub_note_*）、投稿、PDF、LaTeX 和会话检索；涉及具体项目文件时，使用下方对应的项目目录绝对路径。Paper Watch「文献管理（关注文献）」存放不属于具体项目的感兴趣文献，操作它时用 bongproject 的 literature_* 或 paper_save_to_project 并传 projectId=0（存到具体项目才传该项目正整数 projectId）。',
    `主页工作目录 ${path.join(app.getPath('userData'), 'hub-ai', 'workspace')} 只放配置与公共子目录；未绑定外部文件夹的新对话各自有独立子目录（chats/<会话目录>/，即你当前的 cwd）。任务产物、脚本、下载文件默认写在你自己当前的 cwd 里，不要写到 workspace 根目录或其他会话目录；跨会话共享的长期参考资料可放 workspace/shared/（按需读取，不会自动注入上下文）。`,
    '严禁在 workspace 根目录、chats/ 目录或任何上级公共目录创建或修改 AGENTS.md / CLAUDE.md（OpenCode 会自动把这类文件全文注入所有子目录会话的系统提示，污染新对话上下文）；需要长期记住的规则用「学习」沉淀技能/记忆即可。',
    '当前 BongProject 项目一览：',
    ...projectRows
  ].join('\n')
}


function importService(browser) {
  const config = browserConfig(browser)
  const service = browserImports[config.key]
  if (!service) throw new Error(`暂不支持从 ${config.name} 导入`)
  return service
}

function mergedImportState() {
  return mergeImportStates(Object.values(browserImports).map(service => service.state()))
}

function setupHandlers() {
  receive('project:getAll', () => database.listProjects())
  receive('project:get', projectId => database.getProject(projectId))
  receive('project:activity', (projectId, days) => activityService.projectActivity(projectId, days))
  receive('quota:read', () => quotaService.read())
  receive('quota:settings:get', () => quotaSettings.getForRenderer())
  receive('quota:settings:save', payload => quotaSettings.save(payload))
  receive('project:save', input => database.saveProject(input))
  receive('project:explore', (projectId, action, reason) => database.exploreProject(projectId, action, reason))
  receive('project:focus', (projectId, focused) => database.setProjectFocus(projectId, focused))
  receive('asset:getWorkspace', projectId => Number(projectId) === 0 ? { project: null, sources: [] } : database.getWorkspace(projectId))
  receive('asset:getTree', projectId => database.getTree(projectId))
  receive('asset:getDirectory', async (projectId, sourceId, path, options) => {
    const opts = options || {}
    if (opts.refresh) await assetService.refreshDirectory(projectId, sourceId, path || '').catch(() => {})
    const multiSort = Array.isArray(opts.sortKeys) && opts.sortKeys.length > 0
    if (!opts.query && !multiSort && !opts.foldersFirst) return database.getDirectory(projectId, sourceId, path, opts)
    const full = database.getDirectory(projectId, sourceId, path, {})
    let rows = full.rows || []
    if (opts.query) rows = assetQuery.filterAssetRows(rows, assetQuery.parseAssetQuery(opts.query), { includePath: false })
    rows = assetQuery.sortRows(rows, {
      sortKeys: opts.sortKeys,
      sortKey: opts.sortKey,
      sortDirection: opts.sortDirection,
      foldersFirst: opts.foldersFirst === true,
      labelOf: assetTypeLabel
    })
    const total = rows.length
    const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? Math.min(total, Math.floor(opts.limit)) : total
    return { sourceId: full.sourceId, path: full.path, exists: full.exists, rows: rows.slice(0, limit), total }
  })
  receive('asset:search', (projectId, query, options) => {
    const opts = options || {}
    const term = String(query || '')
    if (Number(projectId) === 0) return { rows: [], total: 0 }
    const parsed = assetQuery.parseAssetQuery(term)
    if (parsed.empty) return { rows: [], total: 0 }
    const payload = { ...opts, frecency: assetFrecency?.snapshot() }
    if (assetSearch) {
      // 百万级资产的全库搜索放到 worker 线程执行，避免同步 SQLite 查询卡住主进程；worker 异常时回退主线程。
      return assetSearch.request({ projectId, query: term, options: payload })
        .then(result => (result && !result.canceled ? result : { rows: [], total: 0, truncated: false, canceled: true }))
        .catch(() => database.searchAssetsAdvanced(projectId, parsed, payload))
    }
    return database.searchAssetsAdvanced(projectId, parsed, payload)
  })
  receive('asset:recordVisit', (target, isDir) => assetFrecency?.record(String(target || ''), Boolean(isDir)) || false)
  receive('asset:folderSize', (projectId, sourceId, path) => assetService.folderSize(projectId, sourceId, path || ''))
  receive('asset:localFolderSize', target => assetService.localFolderSize(target))
  receive('asset:cancelFolderSize', (projectId, sourceId, path) => assetService.cancelFolderSizes(projectId, sourceId, path || ''))
  receive('asset:watchStart', (projectId, sourceId, relativePath) => {
    if (!mainWindow || mainWindow.isDestroyed()) return null
    const source = assetService.source(projectId, sourceId)
    if (source.kind !== 'directory') return null
    const relative = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const dirPath = relative ? path.resolve(source.path, relative) : source.path
    if (dirPath !== source.path && !dirPath.startsWith(source.path + path.sep)) throw new Error('文件夹不在来源内')
    return assetWatch.subscribe(mainWindow.webContents, { projectId, sourceId, relativePath: relative, dirPath })
  })
  receive('asset:watchStop', id => assetWatch.unsubscribe(String(id || '')))
  receive('asset:getAsset', (projectId, assetId) => database.getAsset(projectId, assetId))
  receive('asset:folderSummary', (projectId, sourceId, path) => database.getFolderSummary(projectId, sourceId, path || ''))
  receive('asset:hasOnlineFiles', (projectId, sourceId, path) => database.hasOnlineFiles(projectId, sourceId, path || ''))
  receive('asset:getSubtree', (projectId, sourceId, path) => database.getSubtree(projectId, sourceId, path))
  receive('asset:list', (projectId, filter) => database.listAssets(projectId, filter))
  receive('asset:checkSources', async projectId => {
    await assetService.check(projectId, { waitForScan: false })
    return database.getWorkspace(projectId)
  })
  receive('asset:refresh', async (projectId, sourceId) => {
    await assetService.refresh(projectId, sourceId)
    return database.getWorkspace(projectId)
  })
  receive('asset:link', async (projectId, kind) => {
    database.getProject(projectId)
    if (!['file', 'directory'].includes(kind)) throw new Error('未知的位置类型')
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: kind === 'directory' ? '选择项目文件夹' : '选择项目文件',
      properties: kind === 'directory' ? ['openDirectory'] : ['openFile']
    })
    if (canceled || !filePaths.length) return null
    const selectedId = await assetService.link(projectId, filePaths[0], kind, { background: kind === 'directory' })
    return { ...database.getWorkspace(projectId), selectedId }
  })
  receive('asset:reconnect', async (projectId, sourceId) => {
    const source = assetService.source(projectId, sourceId)
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: source.kind === 'directory' ? '重新选择此来源的项目文件夹' : '重新选择此来源的文件',
      defaultPath: fs.existsSync(source.path) ? source.path : undefined,
      properties: source.kind === 'directory' ? ['openDirectory'] : ['openFile']
    })
    if (canceled || !filePaths.length) return null
    await assetService.reconnect(projectId, sourceId, filePaths[0])
    return database.getWorkspace(projectId)
  })
  receive('asset:unlink', (projectId, sourceId) => {
    assetService.unlink(projectId, sourceId)
    return database.getWorkspace(projectId)
  })
  receive('asset:open', async (projectId, assetId, mode) => {
    if (!['preview', 'reveal', 'open'].includes(mode)) throw new Error('不支持此操作')
    const asset = await assetService.resolveAsset(projectId, assetId)
    if (mode === 'reveal') return shell.showItemInFolder(asset.path)
    if (mode === 'preview') {
      if (process.platform !== 'darwin') throw new Error('快速预览仅在 macOS 可用')
      return mainWindow.previewFile(asset.path, asset.name)
    }
    const error = await shell.openPath(asset.path)
    if (error) throw new Error(`无法打开原件：${error}`)
  })
  receive('asset:icons', async (projectId, assetIds) => {
    const assetsById = new Map(database.getAssetsByIds(projectId, assetIds.slice(0, 120)).map(asset => [asset.id, asset]))
    const icons = {}
    for (const assetId of assetIds.slice(0, 120)) {
      const asset = assetsById.get(assetId)
      if (!asset) { icons[assetId] = null; continue }
      const filePath = asset.source_kind === 'file' ? asset.source_path : path.join(asset.source_path, asset.path)
      try {
        const image = await app.getFileIcon(filePath, { size: 'normal' })
        icons[assetId] = image.isEmpty() ? null : image.toDataURL()
      } catch {
        icons[assetId] = null
      }
    }
    return icons
  })
  receive('asset:pull', async (projectId, input) => assetService.pullToLocal(projectId, input))
  receive('asset:copyEntry', async (projectId, input) => {
    const result = await assetService.copyEntry(projectId, input)
    return {
      ...result,
      undo: registerUndo(projectId, { type: 'discard', sourceId: result.sourceId, path: result.relativePath }, `复制「${result.name}」`),
      changes: { fetch: [{ sourceId: result.sourceId, path: result.relativePath }] }
    }
  })
  receive('asset:importExternal', async (projectId, input) => {
    const result = await assetService.importExternal(projectId, input || {})
    const undo = result.copied.length
      ? registerUndo(projectId, {
          type: 'discard',
          entries: result.copied.map(item => ({ sourceId: item.sourceId, path: item.relativePath }))
        }, result.copied.length === 1 ? `导入「${result.copied[0].name}」` : `导入 ${result.copied.length} 项`)
      : null
    return {
      ...result,
      undo,
      changes: result.copied.length ? { fetch: result.copied.map(item => ({ sourceId: item.sourceId, path: item.relativePath })) } : null
    }
  })
  receive('asset:linkExternal', async (projectId, paths) => {
    const result = await assetService.linkExternal(projectId, paths, { background: true })
    return { ...result, workspace: database.getWorkspace(projectId) }
  })
  receive('local:inspectPaths', paths => assetService.localInspect(paths))
  receive('local:readDirectory', path => assetService.localDirectory(path))
  receive('local:pickDirectory', async defaultPath => {
    const start = String(defaultPath || '').trim()
    const opts = { title: '选择文件夹', properties: ['openDirectory', 'createDirectory'] }
    if (start && fs.existsSync(start)) opts.defaultPath = start
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, opts)
    if (canceled || !filePaths.length) return { canceled: true, path: '' }
    return { canceled: false, path: filePaths[0] }
  })
  receive('local:createFolder', async defaultPath => {
    const start = String(defaultPath || '').trim()
    const base = start && fs.existsSync(start) ? start : app.getPath('documents')
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '新建项目文件夹',
      buttonLabel: '创建并绑定',
      defaultPath: path.join(base, '新建项目')
    })
    if (canceled || !filePath) return { canceled: true, path: '' }
    fs.mkdirSync(filePath, { recursive: true })
    return { canceled: false, path: filePath }
  })
  receive('local:projectDefaultParent', () => defaultProjectParent(app.getPath('documents')))
  receive('local:makeProjectFolder', (_event, parentPath, rawName) => ({
    canceled: false,
    path: makeProjectFolderAt(parentPath, rawName, defaultProjectParent(app.getPath('documents')))
  }))
  receive('local:openPath', async target => {
    const [info] = await assetService.localInspect([target])
    if (!info) throw new Error('找不到这个文件或文件夹')
    const failure = await shell.openPath(info.path)
    if (failure) throw new Error(failure)
    return true
  })
  receive('local:revealPath', async target => {
    const [info] = await assetService.localInspect([target])
    if (!info) throw new Error('找不到这个文件或文件夹')
    shell.showItemInFolder(info.path)
    return true
  })
  receive('local:copyInto', (targetPath, paths) => assetService.localCopyInto(targetPath, paths))
  receive('asset:createFolder', async (projectId, input) => {
    const result = await assetService.createFolder(projectId, input)
    return {
      ...result,
      undo: registerUndo(projectId, { type: 'discard', sourceId: result.sourceId, path: result.relativePath }, `新建「${result.name}」`),
      changes: { fetch: [{ sourceId: result.sourceId, path: result.relativePath }] }
    }
  })
  receive('asset:moveEntry', async (projectId, input) => {
    const result = await assetService.moveEntry(projectId, input)
    const unchanged = input.sourceId === result.sourceId && input.path === result.relativePath
    const sourceProjectId = input.sourceProjectId ? Number(input.sourceProjectId) : projectId
    return {
      ...result,
      undo: unchanged ? null : registerUndo(projectId, {
        type: 'move',
        sourceId: result.sourceId,
        path: result.relativePath,
        targetSourceId: input.sourceId,
        targetPath: path.dirname(input.path) === '.' ? '' : path.dirname(input.path),
        name: path.basename(input.path),
        targetProjectId: sourceProjectId !== projectId ? sourceProjectId : undefined
      }, `移动「${result.name}」`),
      changes: unchanged ? null : {
        remove: [{ sourceId: input.sourceId, path: input.path }],
        fetch: [{ sourceId: result.sourceId, path: result.relativePath }]
      }
    }
  })
  receive('asset:renameEntry', async (projectId, input) => {
    const result = await assetService.renameEntry(projectId, input)
    const unchanged = input.path === result.relativePath
    return {
      ...result,
      undo: unchanged ? null : registerUndo(projectId, { type: 'rename', sourceId: result.sourceId, path: result.relativePath, name: path.basename(input.path) }, `重命名「${result.name}」`),
      changes: unchanged ? null : {
        remove: [{ sourceId: result.sourceId, path: input.path }],
        fetch: [{ sourceId: result.sourceId, path: result.relativePath }]
      }
    }
  })
  receive('asset:compressEntry', async (projectId, input) => {
    const result = await assetService.compressEntry(projectId, input)
    return {
      ...result,
      undo: registerUndo(projectId, { type: 'discard', sourceId: result.sourceId, path: result.relativePath }, `压缩「${result.name}」`),
      changes: { fetch: [{ sourceId: result.sourceId, path: result.relativePath }] }
    }
  })
  receive('asset:shareServices', paths => listShareServices(paths))
  receive('asset:shareService', input => shareWithService(input))
  receive('asset:revealEntry', async (projectId, input) => {
    const source = assetService.source(projectId, input?.sourceId)
    const entry = input?.path && input.path !== '.' ? await assetService.resolveMutableEntry(projectId, input.sourceId, input.path) : null
    shell.showItemInFolder(entry?.absolute || source.path)
  })
  receive('asset:resolvePath', (projectId, href, baseDir = '') => assetService.resolveFilePath(projectId, href, baseDir))
  receive('asset:trashEntry', async (projectId, input) => {
    const entry = await assetService.resolveMutableEntry(projectId, input.sourceId, input.path)
    const result = await assetService.trashEntry(projectId, input)
    return {
      ...result,
      undo: registerUndo(projectId, { type: 'restore', sourceId: result.sourceId, path: result.relativePath, trashedPath: result.trashedPath }, `移到废纸篓「${result.name}」`),
      changes: { remove: [{ sourceId: entry.source.id, path: entry.relativePath }] }
    }
  })
  receive('asset:undoOperation', async (projectId, token) => undoOperation(projectId, token))
  const emitHubLiteratureChanged = projectId => {
    if (Number(projectId) !== 0) return
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('hub:changed', { scope: 'hub-tools', domain: 'literature' })
    }
  }
  receive('literature:listCollections', projectId => literatureService.listCollections(projectId))
  receive('literature:createCollection', (projectId, name) => { const r = literatureService.createCollection(projectId, name); emitHubLiteratureChanged(projectId); return r })
  receive('literature:deleteCollection', (projectId, collectionId) => { const r = literatureService.deleteCollection(projectId, collectionId); emitHubLiteratureChanged(projectId); return r })
  receive('literature:list', projectId => literatureService.listItems(projectId))
  receive('literature:save', (projectId, input) => { const r = literatureService.saveItem(projectId, input); emitHubLiteratureChanged(projectId); return r })
  receive('literature:setCollections', (projectId, itemIds, collectionIds, mode) => { const r = literatureService.setCollections(projectId, itemIds, collectionIds, mode); emitHubLiteratureChanged(projectId); return r })
  receive('literature:delete', (projectId, itemId) => { const r = literatureService.deleteItem(projectId, itemId); emitHubLiteratureChanged(projectId); return r })
  receive('literature:attach', async (projectId, itemId) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, { title: '选择文献附件', properties: ['openFile'] })
    if (canceled || !filePaths.length) return null
    const r = await literatureService.attach(projectId, itemId, filePaths[0])
    emitHubLiteratureChanged(projectId)
    return r
  })
  receive('literature:importBib', async (projectId, collectionId) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, { title: '导入 BibTeX 文献', properties: ['openFile'], filters: [{ name: 'BibTeX', extensions: ['bib'] }] })
    if (canceled || !filePaths.length) return null
    const r = await literatureService.importBib(projectId, filePaths[0], collectionId)
    emitHubLiteratureChanged(projectId)
    return r
  })
  receive('literature:importBibPath', (projectId, filePath, collectionId) => Promise.resolve(literatureService.importBibPath(projectId, filePath, collectionId)).then(r => { emitHubLiteratureChanged(projectId); return r }))
  receive('literature:importPdf', (projectId, filePath, collectionId) => Promise.resolve(literatureService.importPdf(projectId, filePath, collectionId)).then(r => { emitHubLiteratureChanged(projectId); return r }))
  receive('literature:attachPath', (projectId, itemId, filePath, name) => Promise.resolve(literatureService.attachPath(projectId, itemId, filePath, name)).then(r => { emitHubLiteratureChanged(projectId); return r }))
  receive('literature:detach', (projectId, itemId, attachmentId) => { const r = literatureService.detach(projectId, itemId, attachmentId); emitHubLiteratureChanged(projectId); return r })
  receive('literature:renameAttachment', (projectId, itemId, attachmentId, name) => { const r = literatureService.renameAttachment(projectId, itemId, attachmentId, name); emitHubLiteratureChanged(projectId); return r })
  receive('literature:previewPdfFile', async (projectId, ref) => {
    database.getProject(projectId)
    const file = await resolveLiteraturePdfSource(projectId, ref)
    const info = await literatureService.pdfFileMeta(file.path, file.name)
    return { meta: info.meta, hasPdf: true }
  })
  receive('literature:savePdfFile', async (projectId, ref, options = {}) => {
    const file = await resolveLiteraturePdfSource(projectId, ref)
    const r = await literatureService.savePdfFile(projectId, file.path, { ...options, name: file.name })
    emitHubLiteratureChanged(projectId)
    return r
  })
  receive('pdfMarks:list', (projectId, filePath) => pdfMarkService.list(projectId, filePath))
  receive('pdfMarks:save', (projectId, input) => pdfMarkService.save(projectId, input))
  receive('pdfMarks:update', (projectId, markId, input) => pdfMarkService.update(projectId, markId, input))
  receive('pdfMarks:delete', (projectId, markId) => pdfMarkService.remove(projectId, markId))
  receive('literature:restore', (projectId, itemId) => { const r = literatureService.restoreItem(projectId, itemId); emitHubLiteratureChanged(projectId); return r })
  receive('literature:restoreCollection', (projectId, collectionId) => { const r = literatureService.restoreCollection(projectId, collectionId); emitHubLiteratureChanged(projectId); return r })
  receive('literature:exportBib', async (projectId, itemIds) => {
    const ids = Array.isArray(itemIds) ? itemIds.map(Number).filter(Number.isSafeInteger) : []
    if (!ids.length) throw new Error('请先选择要导出的文献')
    const entries = ids.map(id => {
      try { return literatureService.getItem(projectId, id) } catch { return null }
    }).filter(Boolean)
    if (!entries.length) throw new Error('没有可导出的文献')
    const content = literatureService.exportBibText(entries)
    const title = entries.length === 1 ? entries[0].title.replace(/[\\/:*?"<>|]/g, '').slice(0, 80) : `BongProject-${entries.length}篇文献`
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '导出 BibTeX',
      defaultPath: path.join(app.getPath('documents'), `${title || 'literature'}.bib`),
      filters: [{ name: 'BibTeX', extensions: ['bib'] }]
    })
    if (canceled || !filePath) return null
    const target = /\.bib$/i.test(filePath) ? filePath : `${filePath}.bib`
    await fs.promises.writeFile(target, content, 'utf8')
    return { path: target, count: entries.length }
  })
  receive('literature:openAttachment', async (projectId, itemId, mode, attachmentId) => {
    if (!['preview', 'reveal', 'open'].includes(mode)) throw new Error('不支持此操作')
    const file = await literatureService.resolveAttachment(projectId, itemId, attachmentId)
    if (mode === 'reveal') return shell.showItemInFolder(file.path)
    if (mode === 'preview') {
      if (process.platform !== 'darwin') throw new Error('快速预览仅在 macOS 可用')
      return mainWindow.previewFile(file.path, file.name)
    }
    const error = await shell.openPath(file.path)
    if (error) throw new Error(`无法打开附件：${error}`)
  })
  const resolvePdfFile = async (projectId, ref) => {
    if (!ref || !['asset', 'literature'].includes(ref.type)) throw new Error('无效的 PDF 引用')
    return ref.type === 'asset'
      ? assetService.resolveAsset(projectId, ref.assetId)
      : literatureService.resolveAttachment(projectId, ref.itemId, ref.attachmentId)
  }
  const ocrConfigPath = path.join(app.getPath('userData'), 'pdf-ocr.json')
  const readOcrConfig = () => {
    try { return JSON.parse(fs.readFileSync(ocrConfigPath, 'utf8')) } catch { return {} }
  }
  const hasOcrModels = directory => {
    try { return fs.statSync(directory).isDirectory() && fs.readdirSync(directory).some(name => name.endsWith('.kpocr')) } catch { return false }
  }
  const ocrModelDirectory = () => {
    const configured = readOcrConfig().modelDir
    const candidates = [
      process.env.BONG_PDF_OCR_MODELS,
      configured,
      path.join(process.resourcesPath || '', 'pdf-engine', 'models'),
      path.join(app.getPath('userData'), 'pdf-ocr-models')
    ].filter(Boolean)
    return candidates.find(hasOcrModels) || ''
  }
  const ocrModelsFor = (directory, languages) => {
    if (!directory) return []
    return languages.filter(language => fs.existsSync(path.join(directory, `${language}.kpocr`)))
  }
  const ocrToolAvailable = name => [
    path.join(process.resourcesPath || '', 'ocr', 'bin', name),
    path.join(__dirname, '..', '..', 'ocr-runtime', 'bin', name),
    path.join('/opt/homebrew/bin', name),
    path.join('/usr/local/bin', name)
  ].some(candidate => fs.existsSync(candidate))
  const ocrFontFor = languages => {
    const candidates = [
      languages.includes('chi_sim') ? '/System/Library/Fonts/Supplemental/Arial Unicode.ttf' : '',
      path.join(process.resourcesPath || '', 'pdf-engine', 'fonts', 'LiberationSans-Regular.ttf'),
      path.join(__dirname, '..', '..', 'pdf-engine', 'publish', 'fonts', 'LiberationSans-Regular.ttf')
    ].filter(Boolean)
    return candidates.find(candidate => fs.existsSync(candidate)) || ''
  }
  receive('voice:status', async modelId => voice.status(modelId))
  receive('voice:models', async () => voice.models())
  receive('voice:ensurePermission', async () => {
    if (process.platform !== 'darwin') return true
    if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') return true
    return systemPreferences.askForMediaAccess('microphone')
  })
  receive('voice:download', async modelId => {
    const push = payload => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('voice:progress', payload)
    }
    await voice.ensureModel(modelId, push)
    return voice.status(modelId)
  })
  receive('voice:cancelDownload', async modelId => voice.cancelDownload(modelId))
  receive('voice:transcribe', async (audio, options = {}) => {
    const buffer = Buffer.isBuffer(audio) ? audio : Buffer.from(audio)
    return voice.transcribe(buffer, options)
  })
  receive('pdf:ocrStatus', async () => {
    const directory = ocrModelDirectory()
    const languages = directory ? fs.readdirSync(directory).filter(name => name.endsWith('.kpocr')).map(name => name.replace(/\.kpocr$/, '')) : []
    return {
      engine: { directory, languages, configured: Boolean(readOcrConfig().modelDir) },
      tesseract: { available: ocrToolAvailable('tesseract') && ocrToolAvailable('pdftoppm') }
    }
  })
  receive('pdf:ocrModelsPick', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: '选择包含 .kpocr 文件的引擎 OCR 模型目录',
      properties: ['openDirectory']
    })
    if (canceled || !filePaths.length) return null
    if (!hasOcrModels(filePaths[0])) throw new Error('这个目录里没有 .kpocr 模型文件')
    fs.writeFileSync(ocrConfigPath, JSON.stringify({ modelDir: filePaths[0] }, null, 2))
    const languages = fs.readdirSync(filePaths[0]).filter(name => name.endsWith('.kpocr')).map(name => name.replace(/\.kpocr$/, ''))
    return { directory: filePaths[0], languages }
  })
  const pdfSuffix = method => ({
    annotate: '-annotated',
    pages: '-edited',
    reorder: '-edited',
    pageplan: '-edited',
    extract: '-extracted',
    'text.edit': '-text-edited',
    'forms.fill': '-filled',
    'forms.flatten': '-flattened',
    'redact.apply': '-redacted'
  }[method] || '-edited')
  receive('pdf:query', async (projectId, ref, method, params) => {
    if (!['info', 'forms.read', 'redact.plan'].includes(method)) throw new Error('不支持的 PDF 查询')
    const file = await resolvePdfFile(projectId, ref)
    return pdfEngine.request(method, { ...(params || {}), input: file.path })
  })
  receive('pdf:edit', async (projectId, ref, method, params) => {
    if (!['annotate', 'pages', 'pageplan', 'reorder', 'extract', 'text.edit', 'forms.fill', 'forms.flatten', 'redact.apply'].includes(method)) {
      throw new Error('不支持的 PDF 编辑操作')
    }
    const file = await resolvePdfFile(projectId, ref)
    const base = path.basename(file.path, path.extname(file.path))
    const defaultPath = path.join(path.dirname(file.path), `${base}${pdfSuffix(method)}.pdf`)
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '保存编辑后的 PDF',
      defaultPath,
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (canceled || !filePath) return null
    if (path.resolve(filePath) === path.resolve(file.path)) throw new Error('不能覆盖原文件，请保存为副本')
    const result = await pdfEngine.request(method, { ...(params || {}), input: file.path, output: filePath })
    return { ...result, output: filePath }
  })
  receive('pdf:convert', async (projectId, ref, format, pages) => {
    const file = await resolvePdfFile(projectId, ref)
    const formats = {
      text: { extension: 'txt', label: '纯文本' },
      markdown: { extension: 'md', label: 'Markdown' },
      html: { extension: 'html', label: 'HTML' },
      json: { extension: 'json', label: 'JSON' },
      docx: { extension: 'docx', label: 'Word 文档' },
      xlsx: { extension: 'xlsx', label: 'Excel 工作簿' },
      pptx: { extension: 'pptx', label: 'PowerPoint 演示文稿' },
      epub: { extension: 'epub', label: 'EPUB 电子书' }
    }
    const target = formats[format]
    if (!target) throw new Error('不支持的导出格式')
    const base = path.basename(file.path, path.extname(file.path))
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: `导出为 ${target.label}`,
      defaultPath: path.join(path.dirname(file.path), `${base}.${target.extension}`),
      filters: [{ name: target.label, extensions: [target.extension] }]
    })
    if (canceled || !filePath) return null
    if (path.resolve(filePath) === path.resolve(file.path)) throw new Error('不能覆盖原文件，请选择其他输出路径')
    const result = await pdfEngine.request('convert', { input: file.path, output: filePath, format, pages })
    return { ...result, output: filePath }
  })
  receive('pdf:merge', async (projectId, ref) => {
    const file = await resolvePdfFile(projectId, ref)
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: '选择要合并的 PDF（当前文件会排在最前）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (canceled || !filePaths.length) return null
    const inputs = [file.path, ...filePaths.filter(item => path.resolve(item) !== path.resolve(file.path))]
    const base = path.basename(file.path, path.extname(file.path))
    const { canceled: saveCanceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '保存合并后的 PDF',
      defaultPath: path.join(path.dirname(file.path), `${base}-merged.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (saveCanceled || !filePath) return null
    if (inputs.some(item => path.resolve(item) === path.resolve(filePath))) throw new Error('不能覆盖参与合并的原文件，请选择其他输出路径')
    const result = await pdfEngine.request('merge', { inputs, output: filePath })
    return { ...result, output: filePath }
  })
  receive('pdf:ocr', async (projectId, ref, languages = 'eng+chi_sim') => {
    const file = await resolvePdfFile(projectId, ref)
    const requested = String(languages).split('+').filter(Boolean)
    const modelDirectory = ocrModelDirectory()
    const models = ocrModelsFor(modelDirectory, requested)
    const base = path.basename(file.path, path.extname(file.path))
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '保存 OCR 后的可搜索 PDF',
      defaultPath: path.join(path.dirname(file.path), `${base}-ocr.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (canceled || !filePath) return null
    if (path.resolve(filePath) === path.resolve(file.path)) throw new Error('不能覆盖原文件，请选择其他输出路径')
    if (modelDirectory && models.length === requested.length) {
      const result = await pdfEngine.request('ocr.recognize', {
        input: file.path,
        output: filePath,
        modelDir: modelDirectory,
        languages: requested,
        fontPath: ocrFontFor(requested)
      })
      return { ...result, output: filePath, provider: 'engine' }
    }
    const result = await ocrPdf({ input: file.path, output: filePath, languages, engine: pdfEngine })
    return { ...result, output: filePath, provider: 'tesseract' }
  })
  receive('pdf:ocrText', async (projectId, ref, languages = 'eng+chi_sim') => {
    const file = await resolvePdfFile(projectId, ref)
    const requested = String(languages).split('+').filter(Boolean)
    const modelDirectory = ocrModelDirectory()
    const models = ocrModelsFor(modelDirectory, requested)
    if (modelDirectory && models.length === requested.length) {
      const result = await pdfEngine.request('ocr.recognize', {
        input: file.path,
        modelDir: modelDirectory,
        languages: requested
      })
      return { text: result.text, provider: 'engine' }
    }
    return { text: await ocrText({ input: file.path, languages }), provider: 'tesseract' }
  })
  receive('pdf:reveal', filePath => {
    if (typeof filePath !== 'string' || !fs.existsSync(filePath)) throw new Error('输出文件不存在')
    shell.showItemInFolder(filePath)
    return true
  })
  let darklineEditActive = false
  receive('darkline:editPdf', async (projectId, ref) => {
    if (darklineEditActive) throw new Error('已有 PDF 正在 Darkline 中编辑，请先保存或关闭当前窗口')
    const file = await resolvePdfFile(projectId, ref)
    if (path.extname(file.path).toLowerCase() !== '.pdf') throw new Error('该文件不是 PDF')
    darklineEditActive = true
    try {
      return await editPdfWithDarkline({
        original: file.path,
        userData: app.getPath('userData'),
        resourcesPath: process.resourcesPath,
        appRoot: path.join(__dirname, '..'),
        dialog
      })
    } finally {
      darklineEditActive = false
    }
  })
  receive('darkline-web:open', async (projectId, ref, bounds) => {
    if (!darklineWebService) throw new Error('工作台窗口不可用')
    const file = await resolvePdfFile(projectId, ref)
    if (path.extname(file.path).toLowerCase() !== '.pdf') throw new Error('该文件不是 PDF')
    return darklineWebService.open({ projectId, ref, filePath: file.path, bounds })
  })
  receive('darkline-web:setBounds', bounds => Boolean(darklineWebService?.setBounds(bounds)))
  receive('darkline-web:close', () => (darklineWebService ? darklineWebService.requestClose() : { closed: true }))
  const requirePapilot = () => {
    if (!papilotService) throw new Error('LaTeX 服务尚未就绪')
    return papilotService
  }
  const papilotCall = async work => {
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return { ok: false, error: papilotError(error), status: Number(error?.status) || 0, signIn: String(error?.signIn || '') }
    }
  }
  receive('latex:overleafState', () => papilotCall(() => requirePapilot().overleafState()))
  receive('latex:overleafProjects', origin => papilotCall(() => requirePapilot().overleafProjects(origin)))
  receive('latex:overleafBrowsers', origin => papilotCall(() => requirePapilot().overleafBrowsers(origin)))
  receive('latex:overleafSignIn', input => papilotCall(() => requirePapilot().overleafSignIn(input || {})))
  receive('latex:overleafCompare', (papilotId, url) => papilotCall(() => requirePapilot().overleafCompare(papilotId, url)))
  receive('latex:overleafLink', (papilotId, input) => papilotCall(async () => {
    // 一个 Overleaf 项目只能关联一个 BongProject 项目：被别的项目关联过就拒绝。
    const guard = texcraftService?.checkOverleafLinkAllowed?.(papilotId, input?.url)
    if (guard) { const error = new Error(guard.error); error.status = 409; throw error }
    const result = await requirePapilot().overleafLink(papilotId, input || {})
    texcraftService?.recordOverleafLink?.(papilotId, input?.url)
    texcraftService?.markOverleafRootsStale?.()
    return result
  }))
  receive('latex:overleafUnlink', papilotId => papilotCall(async () => {
    const result = await requirePapilot().overleafUnlink(papilotId)
    texcraftService?.forgetOverleafLink?.(papilotId)
    texcraftService?.markOverleafRootsStale?.()
    return result
  }))
  receive('latex:overleafRetry', papilotId => papilotCall(() => requirePapilot().overleafRetry(papilotId)))
  receive('latex:overleafConflict', (papilotId, conflict, action) => papilotCall(() => requirePapilot().overleafConflict(papilotId, conflict, action)))
  // Overleaf 账号（登录窗口、Cookie 读取）统一由 TexcraftService 管理，设置页与 Overleaf 视图共用。
  receive('latex:overleafCookies', () => (texcraftService ? texcraftService.overleafCookies() : { cookies: '', source: '' }))
  receive('latex:overleafLoginStart', () => {
    if (!texcraftService) throw new Error('LaTeX 服务尚未就绪')
    return texcraftService.startOverleafLogin()
  })
  receive('latex:overleafLoginStop', () => (texcraftService ? texcraftService.stopOverleafLogin() : { ok: true }))
  receive('latex:overleafSignOut', () => (texcraftService ? texcraftService.overleafSignOut() : { signedIn: false }))
  receive('latex:overleafSettings', () => (texcraftService ? texcraftService.overleafSettings() : { signedIn: false, email: '', origin: '', busy: '', error: '', loginOpen: false }))
  receive('latex:overleafImport', async (projectId, url) => {
    if (!texcraftService) throw new Error('LaTeX 服务尚未就绪')
    return { ok: true, value: await texcraftService.overleafImport({ projectId, url }) }
  })
  receive('texcraft:status', () => ({
    installed: Boolean(texcraftService && !texcraftService.runtimeError()),
    error: texcraftService?.runtimeError() || ''
  }))
  receive('texcraft:open', input => {
    const payload = { ...(input || {}) }
    // 程序化调用未指定目录时的兜底；LaTeX 视图无目标时走开始界面，不会调用这里。
    if (!payload.file && !payload.sourceRoot) {
      try {
        const roots = projectDirectoryRoots(payload.projectId)
        const hasTex = dir => { try { return fs.readdirSync(dir).some(name => /\.tex$/i.test(name)) } catch { return false } }
        payload.sourceRoot = roots.find(hasTex) || roots[0] || ''
      } catch { /* ignore */ }
    }
    return requireTexcraft().open(payload)
  })
  receive('texcraft:setBounds', (bounds, input) => Boolean(texcraftService?.setBounds(bounds || {}, input || {})))
  receive('texcraft:show', input => Boolean(texcraftService?.show(input || null)))
  receive('texcraft:hide', input => Boolean(texcraftService?.hide(input || null)))
  receive('texcraft:syncFromDisk', () => Boolean(texcraftService?.syncFromDisk()))
  const requireTexcraft = () => {
    if (!texcraftService) throw new Error('TeXCraft 服务尚未就绪')
    return texcraftService
  }
  const texcraftBridge = (channel, handler) => {
    ipcMain.handle(channel, (event, ...args) => {
      const service = texcraftService
      if (!service || !service.entryForSender(event.sender)) throw new Error('请求来源无效')
      return handler(service, event.sender, ...args)
    })
  }
  texcraftBridge('texcraft:bridge:project', (service, sender) => service.currentSeedFor(sender))
  texcraftBridge('texcraft:bridge:compile', (service, sender, job) => service.compileFor(sender, job || {}))
  texcraftBridge('texcraft:bridge:saveSnapshot', (service, sender, snapshot) => Promise.resolve(service.writeFilesFor(sender, snapshot || {})).then(result => ({ ok: true, ...result })))
  texcraftBridge('texcraft:bridge:comments', (service, sender, comments) => { service.setCommentsFor(sender, comments); return { ok: true } })
  texcraftBridge('texcraft:bridge:reviews', (service, sender, record) => service.setReviewsFor(sender, record || {}))
  texcraftBridge('texcraft:reviewAction', (service, sender, input) => { void service.reviewActionFor(sender, input || {}).catch(() => {}); return { ok: true, started: true } })
  texcraftBridge('texcraft:bridge:aiEdit', (service, sender, job) => service.aiEditFor(sender, job || {}))
  texcraftBridge('texcraft:bridge:aiAbort', (service, sender) => service.aiAbortFor(sender))
  texcraftBridge('texcraft:bridge:openOverleaf', service => service.openOverleaf())
  const texcraftSync = (channel, handler) => {
    ipcMain.on(channel, (event, ...args) => {
      const service = texcraftService
      if (!service || !service.entryForSender(event.sender)) { event.returnValue = null; return }
      try { event.returnValue = handler(service, event.sender, ...args) } catch { event.returnValue = null }
    })
  }
  texcraftSync('texcraft:bridge:fontFilesSync', service => service.fontFiles())
  texcraftSync('texcraft:bridge:themeSync', service => service.hostTheme())
  texcraftSync('texcraft:bridge:texInfoSync', service => service.texInfo())
  texcraftSync('texcraft:bridge:missingPkgsSync', service => service.missingPackages())
  texcraftSync('texcraft:bridge:pkgStatusSync', service => service.packageStatus())
  texcraftSync('texcraft:bridge:aiSettingsSync', service => service.aiSettings())
  texcraftSync('texcraft:bridge:aiModelsSync', service => service.aiModels || [])
  texcraftSync('texcraft:bridge:overleafSettingsSync', service => service.overleafSettings())
  texcraftSync('texcraft:bridge:foldersSync', (service, sender) => service.foldersFor(service.entryForSender(sender)))
  texcraftSync('texcraft:bridge:folderPinSync', (service, sender, ...rest) => service.toggleFolderPinFor(sender, rest[0] || {}))
  texcraftSync('texcraft:bridge:folderUnpinSync', (service, sender, ...rest) => service.unpinFolderFor(sender, rest[0] || ''))
  texcraftSync('texcraft:bridge:folderHideSync', (service, sender, ...rest) => service.hideFolderFor(sender, rest[0] || ''))
  texcraftSync('texcraft:bridge:formulaStartSync', (service, sender, ...rest) => service.formulaStart(rest[0] || {}))
  texcraftSync('texcraft:bridge:formulaPollSync', (service, sender, ...rest) => service.formulaPoll(rest[0] || ''))
  ipcMain.on('texcraft:bridge:overleafActionSync', (event, input) => {
    const service = texcraftService
    if (!service || !service.entryForSender(event.sender)) { event.returnValue = null; return }
    try { event.returnValue = service.overleafAction(input || {}) } catch { event.returnValue = null }
  })
  ipcMain.on('texcraft:bridge:aiSettingsSetSync', (event, input) => {
    const service = texcraftService
    if (!service || !service.entryForSender(event.sender)) { event.returnValue = null; return }
    try { event.returnValue = service.setAiSettings(input || {}) } catch { event.returnValue = null }
  })
  texcraftBridge('texcraft:bridge:installPkg', (service, sender, name) => service.installPackage(name))
  texcraftBridge('texcraft:bridge:folderOpen', (service, sender, root) => service.openFolderFor(sender, root))
  receive('texcraft:aiSettingsGet', () => texcraftService ? texcraftService.aiSettings() : { keepSessions: false })
  receive('texcraft:aiSettingsSet', input => texcraftService ? texcraftService.setAiSettings(input || {}) : { keepSessions: false })
  receive('texcraft:setTheme', input => { texcraftService?.setHostTheme(input || {}); return true })
  receive('texcraft:setLayout', layout => Boolean(texcraftService?.setLayoutMode(layout)))
  receive('latex:overleafReviewAction', (projectId, input) => texcraftService ? texcraftService.overleafReviewFromRenderer(projectId, input || {}) : { ok: false, error: 'LaTeX 服务尚未就绪' })
  receive('latex:overleafTrackedChanges', (projectId, fresh) => texcraftService ? texcraftService.overleafTrackedChangesForRenderer(projectId, fresh) : { ok: false, error: 'LaTeX 服务尚未就绪' })
  receive('workbench:get', projectId => database.getWorkbench(projectId))
  receive('workbench:save', (projectId, input) => database.saveWorkbench(projectId, input))
  receive('workbench:watch', (target, kind) => workbenchWatch.subscribe(mainWindow.webContents, target, kind))
  receive('workbench:unwatch', id => workbenchWatch.unsubscribe(id))
  receive('workbench:write', async (projectId, ref, data) => {
    if (!ref || !['asset', 'literature', 'local'].includes(ref.type)) throw new Error('无效的文件引用')
    let file
    if (ref.type === 'local') {
      const target = String(ref.path || '')
      if (!target || !path.isAbsolute(target)) throw new Error('无效的文件路径')
      file = { path: path.resolve(target) }
    } else {
      file = ref.type === 'asset'
        ? await assetService.resolveAsset(projectId, ref.assetId)
        : await literatureService.resolveAttachment(projectId, ref.itemId, ref.attachmentId)
    }
    if (path.extname(file.path).toLowerCase() !== '.docx' && path.extname(file.path).toLowerCase() !== '.xlsx' && path.extname(file.path).toLowerCase() !== '.pptx') throw new Error('只支持保存 .docx、.xlsx 或 .pptx 文件')
    const buffer = Buffer.from(String(data || ''), 'base64')
    if (!buffer.length) throw new Error('文档内容为空')
    await fs.promises.writeFile(file.path, buffer)
    return { path: file.path, size: buffer.length }
  })
  receive('workbench:resolve', async (projectId, ref) => {
    if (!ref || !['asset', 'literature', 'local', 'dir'].includes(ref.type)) throw new Error('无效的文件引用')
    let file
    if (ref.type === 'asset') file = await assetService.resolveAsset(projectId, ref.assetId)
    else if (ref.type === 'literature') file = await literatureService.resolveAttachment(projectId, ref.itemId, ref.attachmentId)
    else {
      const target = String(ref.path || '')
      if (!target || !path.isAbsolute(target)) throw new Error('无效的文件路径')
      file = { path: path.resolve(target), name: path.basename(target) }
    }
    let exists = true
    try { await fs.promises.access(file.path) } catch { exists = false }
    return { path: file.path, name: file.name || path.basename(file.path), exists }
  })
  receive('shell:openExternal', async url => {
    const target = new URL(url)
    if (!['http:', 'https:', 'mailto:'].includes(target.protocol)) throw new Error('不支持此外部链接')
    await shell.openExternal(target.href)
  })
  ipcMain.on('app:nav-float:update', (event, state) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return
    navFloat?.update(state || {})
  })
  ipcMain.on('app:nav-float:closemenu', (event, state) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return
    navFloat?.closeMenu()
  })
  // 公开版从 GitHub Releases 在线更新；个人完整版只在本地构建后直接替换安装（保留本地 zip 更新入口）。
  receive('update:check', force => {
    if (!opencodeOnlyMode()) {
      return {
        available: false, disabled: true, reason: 'personal-build',
        currentVersion: app.getVersion(), latestVersion: '', releaseUrl: '', notes: '', asset: null, parts: [],
        packaged: app.isPackaged, platform: process.platform
      }
    }
    return updateService.checkForUpdates({ force: Boolean(force) })
  })
  receive('update:version', () => app.getVersion())
  ipcMain.handle('update:download', event => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error('请求来源无效')
    }
    if (!opencodeOnlyMode()) throw new Error('个人完整版通过本地直接替换更新，请使用「从本地安装包更新…」')
    return updateService.downloadAndInstall(event.sender)
  })
  receive('update:installLocal', () => installLocalZipFlow())
  receive('paper-watch:invoke', (command, args) => paperWatch.invoke(String(command || ''), args || {}))
  receive('paper-watch:ai-sync', async payload => {
    try {
      const raw = typeof payload?.defaultModels === 'string' ? payload.defaultModels : ''
      let defaults = {}
      try { defaults = raw ? JSON.parse(raw) : {} } catch { defaults = {} }
      const mode = chatKernelMode === 'opencode' ? 'opencode' : 'kimi'
      let alias = String(defaults?.[mode] || '')
      let displayName = ''
      let providerId = ''
      let baseUrl = ''
      let apiKey = ''
      let apiType = 'openai'
      let model = ''
      if (mode === 'kimi') {
        const status = await kimiLive.status().catch(() => null)
        if (!status?.connected) throw new Error(status?.error || 'AI 对话服务未连接，无法继承默认模型')
        const models = await kimiLive.listModels()
        if (!Array.isArray(models) || !models.length) throw new Error('AI 对话没有可用模型')
        const chosen = models.find(item => String(item.model || '') === alias)
          || models.find(item => String(item.provider || '') === 'DeepSeek')
          || models[0]
        alias = String(chosen.model || '')
        displayName = String(chosen.display_name || alias)
        providerId = String(chosen.provider || alias.split('/')[0] || '')
        const detail = await kimiLive.providerDetail(providerId)
        baseUrl = String(detail?.base_url || '')
        apiKey = String(detail?.api_key || '')
        apiType = String(detail?.type || '') === 'openai_responses' ? 'openai_responses' : 'openai'
        if (!baseUrl) throw new Error(`模型 ${displayName} 缺少 Base URL`)
        if (!apiKey) throw new Error(`模型 ${displayName} 没有可用的 API Key，请换用已配置的默认模型`)
        const slash = alias.indexOf('/')
        model = slash >= 0 ? alias.slice(slash + 1) : alias
      } else {
        const models = await opencodeKernel.listModels()
        if (!Array.isArray(models) || !models.length) throw new Error('AI 对话没有可用模型')
        const chosen = models.find(item => String(item.model || '') === alias) || models[0]
        alias = String(chosen.model || '')
        displayName = String(chosen.display_name || alias)
        providerId = String(chosen.provider || alias.split('/')[0] || '')
        let configFile = {}
        try {
          const configPath = path.join(app.getPath('userData'), 'opencode-kernel', 'config', 'opencode', 'opencode.json')
          configFile = JSON.parse(fs.readFileSync(configPath, 'utf8'))
        } catch { configFile = {} }
        const entry = configFile?.providers?.[providerId] || {}
        baseUrl = String(entry?.settings?.baseURL || entry?.options?.baseURL || entry?.baseURL || '')
        apiKey = String(entry?.settings?.apiKey || entry?.options?.apiKey || entry?.apiKey || '')
        apiType = /responses/i.test(String(entry?.package || entry?.npm || '')) ? 'openai_responses' : 'openai'
        if (!baseUrl) throw new Error(`模型 ${displayName} 缺少 Base URL`)
        if (!apiKey) throw new Error(`模型 ${displayName} 没有可用的 API Key，请换用已配置的默认模型`)
        const slash = alias.indexOf('/')
        model = slash >= 0 ? alias.slice(slash + 1) : alias
      }
      const result = await paperWatch.invoke('apply_ai_config', {
        config: { base_url: baseUrl, api_key: apiKey, model, api_type: apiType }
      })
      return {
        ok: true,
        mode,
        alias,
        model,
        provider: providerId,
        displayName,
        baseUrl,
        apiType,
        message: result?.message || ''
      }
    } catch (error) {
      return { ok: false, error: String(error?.message || error) }
    }
  })
  receive('paper-watch:dialog:open', options => paperWatch.openDialog(options || {}))
  receive('paper-watch:dialog:save', options => paperWatch.saveDialog(options || {}))
  receive('paper-watch:openExternal', url => paperWatch.openExternal(url))
  receive('paper-watch:openPath', target => paperWatch.openPath(target))
  receive('browser:show', input => browserService.show(input || {}))
  receive('browser:navigate', input => browserService.navigate(input || {}))
  receive('browser:action', input => browserService.action(input || {}))
  receive('browser:hide', input => browserService.hide(input || {}))
  receive('browser:close', input => browserService.close(input || {}))
  receive('browser:closeProject', projectId => browserService.closeProject(projectId))
  receive('browser:openExternal', url => browserService.openExternal(url))
  receive('browser:settings:get', () => browserSettings.get())
  receive('browser:settings:save', patch => browserSettings.save(patch || {}))
  receive('browser:settings:pickDownloadDir', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, { title: '选择下载文件夹', properties: ['openDirectory', 'createDirectory'] })
    return canceled || !filePaths?.length ? '' : filePaths[0]
  })
  receive('browser:import:state', () => mergedImportState())
  receive('browser:import:browserState', browser => importService(browser).state())
  receive('browser:import:profiles', browser => importService(browser).profiles())
  receive('browser:import:import', (browser, profileDir, options) => importService(browser).importProfile(profileDir, options || {}))
  receive('browser:import:pick', async browser => {
    const config = browserConfig(browser)
    const service = importService(browser)
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: `选择 ${config.name} 的 Bookmarks 文件或导出的书签 HTML`,
      defaultPath: path.join(config.root, 'Default'),
      properties: ['openFile']
    })
    if (canceled || !filePaths?.length) return null
    return service.importFromFile(filePaths[0])
  })
  receive('browser:import:revealApp', () => {
    try { shell.showItemInFolder(app.getPath('exe')); return true } catch { return false }
  })
  receive('browser:import:sync', browser => importService(browser).sync())
  receive('browser:import:clear', browser => importService(browser).clear())
  receive('browser:import:permission', () => {
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles').catch(() => {})
    return true
  })
  receive('browser:literature:preview', async (projectId, key) => {
    const meta = await enrichLiteratureMeta(await browserService.captureLiterature(projectId, key))
    return { meta, hasPdf: Boolean(meta.pdfUrl || meta.isPdf || /\.pdf(?:[?#]|$)/i.test(meta.url || '')) }
  })
  receive('browser:literature:save', (projectId, key, options) => saveWebToLiterature(projectId, key, options || {}))
  receive('browser:project', projectId => {
    if (projectId === null) { activeBrowserProjectId = null; return null }
    const id = Number(projectId)
    try {
      database.getProject(id)
      activeBrowserProjectId = id
      return id
    } catch (error) {
      activeBrowserProjectId = null
      throw error
    }
  })
  receive('workbench:read', async (projectId, ref) => {
    if (!ref || !['asset', 'literature', 'local', 'dir'].includes(ref.type)) throw new Error('无效的文件引用')
    if (ref.type === 'dir') {
      const target = String(ref.path || '')
      if (!target || !path.isAbsolute(target)) throw new Error('无效的文件夹路径')
      const listing = await assetService.localDirectory(target)
      return { type: 'dir', ...listing }
    }
    let file
    if (ref.type === 'asset') file = await assetService.resolveAsset(projectId, ref.assetId)
    else if (ref.type === 'literature') file = await literatureService.resolveAttachment(projectId, ref.itemId, ref.attachmentId)
    else {
      const target = String(ref.path || '')
      if (!target || !path.isAbsolute(target)) throw new Error('无效的文件路径')
      file = { path: path.resolve(target), name: path.basename(target) }
    }
    const stat = await fs.promises.stat(file.path)
    if (stat.size > 100 * 1024 * 1024) throw new Error('文件超过 100MB，请在系统应用中打开')
    const ext = path.extname(file.path).toLowerCase()
    const name = file.name || path.basename(file.path)
    const mime = {
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
      '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff'
    }
    if (ext === '.pdf') return { type: 'pdf', name, ext, path: file.path, data: (await fs.promises.readFile(file.path)).toString('base64') }
    if (ext === '.docx' || ext === '.doc') {
      if (stat.size > 60 * 1024 * 1024) throw new Error('文档超过 60MB，请在 Word 中打开')
      return { type: 'docx', name, ext, legacy: ext === '.doc', data: (await fs.promises.readFile(file.path)).toString('base64') }
    }
    if (ext === '.xlsx') {
      if (stat.size > 60 * 1024 * 1024) throw new Error('工作簿超过 60MB，请在 Excel 中打开')
      return { type: 'xlsx', name, ext, data: (await fs.promises.readFile(file.path)).toString('base64') }
    }
    if (ext === '.pptx') {
      if (stat.size > 120 * 1024 * 1024) throw new Error('演示文稿超过 120MB，请在 PowerPoint 中打开')
      return { type: 'pptx', name, ext, data: (await fs.promises.readFile(file.path)).toString('base64') }
    }
    if (['.xlsx', '.xls', '.csv', '.tsv', '.ods'].includes(ext)) {
      if (stat.size > 50 * 1024 * 1024) throw new Error('表格文件超过 50MB，请在 Excel 中打开')
      return { type: 'sheet', name, ext, data: (await fs.promises.readFile(file.path)).toString('base64') }
    }
    if (mime[ext]) {
      if (stat.size > 30 * 1024 * 1024) throw new Error('图片超过 30MB，请在系统应用中打开')
      return { type: 'image', name, ext, mime: mime[ext], data: (await fs.promises.readFile(file.path)).toString('base64') }
    }
    if (ext === '.html' || ext === '.htm') {
      if (stat.size > 5 * 1024 * 1024) throw new Error('网页文件超过 5MB，请在浏览器中打开')
      return { type: 'html', name, ext, path: file.path, url: pathToFileURL(file.path).href, text: await fs.promises.readFile(file.path, 'utf8') }
    }
    const textExt = new Set(['.md', '.markdown', '.tex', '.bib', '.txt', '.py', '.r', '.do', '.m', '.jl', '.c', '.cpp', '.h', '.rs', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.sql', '.sas', '.sh', '.zsh', '.toml', '.yaml', '.yml', '.json', '.log', '.html', '.css', '.scss', '.xml', '.ini', '.cfg', '.conf', '.rmd', '.qmd', '.ipynb'])
    if (textExt.has(ext)) {
      if (stat.size > 5 * 1024 * 1024) throw new Error('文本文件超过 5MB，请在系统应用中打开')
      return { type: 'text', name, ext, text: await fs.promises.readFile(file.path, 'utf8') }
    }
    return { type: 'unsupported', name, ext }
  })
  // 便签、任务、提醒、日程统一读写 BongProject 本地库（个人版与公开版一致，不再与 BongMaster 同步）。
  // 保留 bongmaster:* 通道名以兼容现有渲染层 preload 与 MCP 调用，内部全部走 localNotes / localTasks。
  receive('bongmaster:status', () => ({ available: false, disabled: true, error: '', path: '' }))
  // projectId = 0 保留给主页便签（杂项便签，存 hub_notes 表，与项目 local_notes 完全隔离）；正整数仍是项目便签。
  const notesServiceFor = projectId => {
    if (Number(projectId) === 0) return hubNotes
    database.getProject(projectId)
    return localNotes
  }
  const emitHubNotesChanged = projectId => {
    if (Number(projectId) !== 0) return
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('hub:changed', { scope: 'hub-tools', domain: 'notes' })
    }
  }
  receive('bongmaster:notes', projectId => {
    const svc = notesServiceFor(projectId)
    return { linked: false, local: true, available: true, notes: svc.listNotes(projectId), error: '', path: '' }
  })
  receive('bongmaster:note:create', (projectId, input) => { const r = notesServiceFor(projectId).createNote(projectId, input); emitHubNotesChanged(projectId); return r })
  receive('bongmaster:note:update', (projectId, noteId, input, expectedHash) => { const r = notesServiceFor(projectId).updateNote(projectId, noteId, input, expectedHash); emitHubNotesChanged(projectId); return r })
  receive('bongmaster:note:delete', (projectId, noteId) => { const r = notesServiceFor(projectId).deleteNote(projectId, noteId); emitHubNotesChanged(projectId); return r })
  receive('bongmaster:note:restore', (projectId, noteId) => { const r = notesServiceFor(projectId).restoreNote(projectId, noteId); emitHubNotesChanged(projectId); return r })
  receive('bongmaster:categories', projectId => notesServiceFor(projectId).listCategories(projectId))
  receive('bongmaster:category:create', (projectId, name) => { const r = notesServiceFor(projectId).createCategory(projectId, name); emitHubNotesChanged(projectId); return r })
  receive('bongmaster:category:delete', (projectId, name) => { const r = notesServiceFor(projectId).deleteCategory(projectId, name); emitHubNotesChanged(projectId); return r })
  receive('notes:imageBaseDir', projectId => {
    if (Number(projectId) !== 0) database.getProject(projectId)
    return noteImages.baseDirFor(false)
  })
  receive('notes:saveImage', (projectId, noteId, imageData, ext) => {
    const isHub = Number(projectId) === 0
    if (!isHub) database.getProject(projectId)
    return noteImages.saveImage(false, isHub ? `hub-${noteId}` : noteId, imageData, ext)
  })
  // 主页便签推送到 macOS「备忘录」（Apple Notes）：流程对齐 BongMaster（冲突哈希 / 外部删除重建确认）。
  receive('hubNotes:syncToAppleNotes', async (noteId, options = {}) => {
    const id = Number(noteId)
    if (!Number.isInteger(id) || id <= 0) return { success: false, status: 'error', error: '无效的便签 id' }
    const note = hubNotes.getNote(0, id)
    if (!note) return { success: false, status: 'error', error: '主页便签不存在或已删除' }
    const opts = options && typeof options === 'object' ? options : {}
    const { result, linkData } = await syncNoteToAppleNotes({
      service: appleNotes,
      note,
      link: hubNotes.getAppleNoteLink(id),
      options: opts
    })
    if (linkData) hubNotes.upsertAppleNoteLink(id, linkData)
    if (result.success) {
      result.note = hubNotes.getNote(0, id)
      emitHubNotesChanged(0)
    }
    return result
  })
  receive('notes:exportPdf', async (projectId, input) => {
    if (Number(projectId) !== 0) database.getProject(projectId)
    const title = String(input?.title || '').trim() || '无标题便签'
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '导出便签为 PDF',
      defaultPath: `${sanitizePdfFilename(title)}.pdf`,
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (canceled || !filePath) return { success: false, cancelled: true }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bongproject-note-pdf-'))
    const tempFile = path.join(tempDir, 'note.html')
    const printWindow = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false }
    })
    try {
      fs.writeFileSync(tempFile, buildNotePrintHtml({ title, html: String(input?.html || '') }), 'utf8')
      await printWindow.loadFile(tempFile)
      await printWindow.webContents.executeJavaScript(`Promise.race([Promise.all(Array.from(document.images).map(img => img.complete ? 0 : new Promise(resolve => { img.onload = resolve; img.onerror = resolve; }))), new Promise(resolve => setTimeout(resolve, 4000))])`).catch(() => {})
      const pdf = await printWindow.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { top: 0.65, bottom: 0.75, left: 0.7, right: 0.7 },
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: '<div style="width:100%;padding:0 0.7in;font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:8px;color:#9aa0a6;display:flex;justify-content:center;"><span class="pageNumber"></span>&nbsp;/&nbsp;<span class="totalPages"></span></div>'
      })
      fs.writeFileSync(filePath, pdf)
      return { success: true, filePath }
    } catch (error) {
      return { success: false, error: String(error?.message || error || '导出 PDF 失败') }
    } finally {
      if (!printWindow.isDestroyed()) printWindow.close()
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
  receive('bongmaster:tasks', projectId => {
    const project = database.getProject(projectId)
    return {
      linked: false,
      local: true,
      localMode: true,
      available: true,
      projectName: project.name,
      lists: localTasks.reminderLists(),
      tasks: localTasks.listReminders(projectId),
      error: '',
      path: ''
    }
  })
  receive('bongmaster:task:create', (projectId, input = {}) => {
    database.getProject(projectId)
    const isReminder = input.kind === 'reminder'
    return localTasks.create(projectId, { ...input, list_id: isReminder ? (Number(input.list_id) || 1) : null })
  })
  receive('bongmaster:task:delete', (projectId, taskId) => {
    database.getProject(projectId)
    return localTasks.remove(projectId, Number(taskId))
  })
  receive('bongmaster:task:complete', (projectId, taskId, completed) => {
    database.getProject(projectId)
    return localTasks.setCompleted(projectId, Number(taskId), completed)
  })
  receive('bongmaster:task:get', (projectId, taskId) => {
    database.getProject(projectId)
    return localTasks.get(projectId, Number(taskId))
  })
  receive('bongmaster:task:update', (projectId, taskId, patch) => {
    database.getProject(projectId)
    return localTasks.update(projectId, Number(taskId), patch)
  })
  receive('bongmaster:task:subtask:create', (projectId, taskId, title) => {
    database.getProject(projectId)
    return localTasks.createSubtask(projectId, Number(taskId), title)
  })
  receive('bongmaster:task:subtask:update', (projectId, subtaskId, patch) => {
    database.getProject(projectId)
    return localTasks.updateSubtask(projectId, Number(subtaskId), patch)
  })
  receive('bongmaster:task:subtask:delete', (projectId, subtaskId) => {
    database.getProject(projectId)
    return localTasks.deleteSubtask(projectId, Number(subtaskId))
  })
  const addTaskAttachmentViaDialog = async (projectId, taskId) => {
    const picked = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'] })
    if (picked.canceled || !picked.filePaths.length) return null
    const file = picked.filePaths[0]
    const stat = await fs.promises.stat(file)
    if (stat.size > 50 * 1024 * 1024) throw new Error('附件不能超过 50MB')
    const buffer = await fs.promises.readFile(file)
    const ext = path.extname(file).toLowerCase()
    const mime = ({ '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.csv': 'text/csv', '.txt': 'text/plain', '.md': 'text/markdown', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })[ext] || 'application/octet-stream'
    return localTasks.addAttachment(projectId, Number(taskId), { name: path.basename(file), buffer, mime })
  }
  receive('bongmaster:task:attachment:add', async (projectId, taskId) => {
    database.getProject(projectId)
    return addTaskAttachmentViaDialog(projectId, taskId)
  })
  receive('bongmaster:task:attachment:open', (projectId, attachmentId) => {
    database.getProject(projectId)
    const file = localTasks.attachmentPath(projectId, Number(attachmentId))
    if (!file) throw new Error('附件不存在')
    return shell.openPath(file)
  })
  receive('bongmaster:task:attachment:delete', (projectId, attachmentId) => {
    database.getProject(projectId)
    return localTasks.deleteAttachment(projectId, Number(attachmentId))
  })
  receive('bongmaster:formal-tasks', projectId => {
    const project = database.getProject(projectId)
    return { linked: false, local: true, localMode: true, available: true, projectName: project.name, tasks: localTasks.list(projectId).map(localFormalTaskRow), error: '', path: '' }
  })
  receive('bongmaster:formal-task:get', (projectId, taskId) => {
    database.getProject(projectId)
    return localFormalTaskRow(localTasks.get(projectId, Number(taskId)).task)
  })
  receive('bongmaster:formal-task:create', (projectId, input) => {
    database.getProject(projectId)
    return localFormalTaskRow(localTasks.create(projectId, formalInputToLocal(input)))
  })
  receive('bongmaster:formal-task:update', (projectId, taskId, patch) => {
    database.getProject(projectId)
    return localFormalTaskRow(localTasks.update(projectId, Number(taskId), formalInputToLocal(patch)))
  })
  receive('bongmaster:formal-task:delete', (projectId, taskId) => {
    database.getProject(projectId)
    return localTasks.remove(projectId, Number(taskId))
  })
  receive('bongmaster:calendars', () => localTasks.calendarList())
  receive('bongmaster:events', projectId => {
    database.getProject(projectId)
    return localTasks.listEvents(projectId)
  })
  receive('bongmaster:event:create', (projectId, input) => {
    database.getProject(projectId)
    return localTasks.createEvent(projectId, input)
  })
  receive('bongmaster:event:update', (projectId, eventId, patch) => {
    database.getProject(projectId)
    return localTasks.updateEvent(projectId, Number(eventId), patch)
  })
  receive('bongmaster:event:delete', (projectId, eventId) => {
    database.getProject(projectId)
    return localTasks.deleteEvent(projectId, Number(eventId))
  })
  receive('localtask:list', projectId => { database.getProject(projectId); return localTasks.list(projectId) })
  receive('localtask:get', (projectId, taskId) => { database.getProject(projectId); return localTasks.get(projectId, taskId) })
  receive('localtask:create', (projectId, input) => { database.getProject(projectId); return localTasks.create(projectId, input) })
  receive('localtask:update', (projectId, taskId, patch) => { database.getProject(projectId); return localTasks.update(projectId, taskId, patch) })
  receive('localtask:delete', (projectId, taskId) => { database.getProject(projectId); return localTasks.remove(projectId, taskId) })
  receive('localtask:complete', (projectId, taskId, completed) => { database.getProject(projectId); return localTasks.setCompleted(projectId, taskId, completed) })
  receive('localtask:subtask:create', (projectId, taskId, title) => localTasks.createSubtask(projectId, taskId, title))
  receive('localtask:subtask:update', (projectId, subtaskId, patch) => localTasks.updateSubtask(projectId, subtaskId, patch))
  receive('localtask:subtask:delete', (projectId, subtaskId) => localTasks.deleteSubtask(projectId, subtaskId))
  receive('localtask:attachment:add', async (projectId, taskId) => {
    localTasks.task(projectId, taskId)
    return addTaskAttachmentViaDialog(projectId, taskId, true)
  })
  receive('localtask:attachment:open', (projectId, attachmentId) => {
    const file = localTasks.attachmentPath(projectId, attachmentId)
    if (!file) throw new Error('附件不存在')
    return shell.openPath(file)
  })
  receive('localtask:attachment:delete', (projectId, attachmentId) => localTasks.deleteAttachment(projectId, attachmentId))
  if (submissionTrackingEnabled()) {
    receive('submission:list', async () => {
      const result = submissionService.list()
      submissionService.maybeAutoSync()
      return result
    })
    receive('submission:save', patch => submissionService.save(patch))
    receive('submission:remove', id => submissionService.remove(id))
    receive('submission:addLink', (url, projectId) => submissionService.addLink(url, projectId))
    receive('submission:openUrl', url => submissionService.openUrl(url))
    receive('submission:accountLogin', (platform, site) => submissionService.login(platform, site))
    receive('submission:accountLogout', platform => submissionService.logout(platform))
    receive('submission:refresh', platform => submissionService.refresh(platform || null))
  }
  receive('chat:scan', force => {
    if (chatOpenCodeOnly()) return { scanned: 0, updated: 0, sessions: 0 }
    return chatService.scan({ force: Boolean(force) })
  })
  const ensureChatProjectScope = projectId => {
    const pid = Number(projectId) || 0
    if (pid > 0) database.getProject(pid)
    return pid
  }
  receive('chat:sessions', async (projectId, query) => {
    const pid = ensureChatProjectScope(projectId)
    const needle = String(query || '').trim()
    if (!needle || !chatSearch) return chatService.listSessions(pid, query)
    try {
      // 消息正文的 LIKE 扫描在 worker 线程里跑（大项目可达数百毫秒），避免同步查询卡住主进程。
      const result = await chatSearch.request({ projectId: pid, query: needle })
      const ids = result && !result.canceled ? (result.sessionIds || []) : []
      return chatService.listSessionsWithContentIds(pid, needle, ids)
    } catch {
      return chatService.listSessions(pid, query)
    }
  })
  receive('chat:search', async (projectId, query, options = {}) => {
    const pid = ensureChatProjectScope(projectId)
    const needle = String(query || '').trim()
    if (!needle) return []
    const limit = Math.max(1, Math.min(200, Number(options?.limit) || 80))
    if (chatSearch) {
      try {
        const result = await chatSearch.request({ projectId: pid, query: needle, withSnippets: true, limit })
        if (result && !result.canceled) {
          const snippets = result.snippets || {}
          return chatService.listSessionsWithContentIds(pid, needle, result.sessionIds || [])
            .filter(row => row.agent_kind !== 'sub')
            .slice(0, limit)
            .map(row => ({ ...row, snippetSegments: snippets[row.id] || [] }))
        }
      } catch { /* fall back to synchronous title search */ }
    }
    return chatService.listSessions(pid, needle)
      .filter(row => row.agent_kind !== 'sub')
      .slice(0, limit)
      .map(row => ({ ...row, snippetSegments: [] }))
  })
  receive('chat:session', (projectId, sessionId, options) => {
    const pid = ensureChatProjectScope(projectId)
    return chatService.getSession(pid, sessionId, options || {})
  })
  receive('chat:sessionBefore', (projectId, sessionId, beforeSeq, limit) => {
    const pid = ensureChatProjectScope(projectId)
    return chatService.getSessionBefore(pid, sessionId, beforeSeq, limit)
  })
  receive('chat:copyAddress', (projectId, sessionId) => {
    const pid = ensureChatProjectScope(projectId)
    const row = chatService.getSourceSession(pid, sessionId)
    if (!row) throw new Error('没有找到这条对话')
    const key = String(row.source_session_id || row.id || '')
    const queryPart = key ? `?session=${encodeURIComponent(key)}` : ''
    const address = row.project_id
      ? `${DEEP_LINK_SCHEME}://project/${Number(row.project_id)}/chat${queryPart}`
      : `${DEEP_LINK_SCHEME}://hub/ai${queryPart}`
    clipboard.writeText(address)
    return { address }
  })
  receive('chat:tokenTodayTotal', () => chatService.todayTokenTotal())
  receive('chat:tokenUsage', projectId => {
    const pid = Number(projectId) || 0
    if (pid > 0) database.getProject(pid)
    return chatService.tokenUsage(pid)
  })
  receive('chat:update', async (projectId, sessionId, changes) => {
    const pid = ensureChatProjectScope(projectId)
    chatService.validateChanges(changes)
    if (changes?.title) {
      const row = chatService.getSourceSession(pid, sessionId)
      const apiId = row?.source_session_id
      if (row?.source === 'kimi' && row.agent_kind === 'main' && apiId && !apiId.includes(':') && !chatOpenCodeOnly()) {
        const status = await kimiLive.status()
        if (status.authenticated) await kimiLive.updateSession(apiId, { title: changes.title })
      } else if (row?.source === 'opencode' && row.agent_kind === 'main' && apiId) {
        await opencodeKernel.updateSession(apiId, { title: changes.title }).catch(() => {})
      }
    }
    if (changes?.is_archived !== undefined) await syncArchiveToKernel(pid, [sessionId], Boolean(changes.is_archived))
    const updated = chatService.updateSession(pid, sessionId, changes)
    updateDockMenu()
    return updated
  })
  receive('chat:updateMany', async (projectId, sessionIds, changes) => {
    const pid = ensureChatProjectScope(projectId)
    if (changes?.is_archived !== undefined) await syncArchiveToKernel(pid, sessionIds, Boolean(changes.is_archived))
    const result = chatService.updateSessions(pid, sessionIds, changes)
    updateDockMenu()
    return result
  })
  receive('chat:applyRemote', (projectId, session) => {
    const pid = ensureChatProjectScope(projectId)
    return chatService.applyRemoteSession(pid, session)
  })
  receive('chat:forgetSource', (projectId, sourceId) => {
    const pid = ensureChatProjectScope(projectId)
    return chatService.removeBySourceSessionId(pid, sourceId)
  })
  receive('chat:delete', (projectId, sessionId) => {
    const pid = ensureChatProjectScope(projectId)
    const result = chatService.removeSession(pid, sessionId)
    updateDockMenu()
    return result
  })
  receive('chat:file', async (projectId, sessionId, href) => {
    const pid = ensureChatProjectScope(projectId)
    const session = chatService.getSession(pid, sessionId)
    const targetPid = Number(session.project_id) > 0 ? Number(session.project_id) : pid
    if (targetPid > 0) {
      try { return await assetService.resolveFilePath(targetPid, href, session.cwd) } catch { /* fall back to direct path */ }
    }
    const clean = decodeURIComponent(String(href || '').replace(/^file:\/\//, '').split('#')[0].split('?')[0])
    const abs = path.resolve(path.isAbsolute(clean) ? clean : path.join(session.cwd || app.getPath('home'), clean))
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error('找不到该文件')
    return { type: 'local', path: abs, absolute: abs, name: path.basename(abs), kind: path.extname(abs).slice(1) || 'other' }
  })
  receive('file:openPath', filePath => {
    const target = path.resolve(String(filePath || ''))
    if (!fs.existsSync(target)) throw new Error('文件不存在')
    return shell.openPath(target).then(error => {
      if (error) throw new Error(error)
      return { path: target }
    })
  })
  receive('file:revealPath', filePath => {
    const target = path.resolve(String(filePath || ''))
    if (!fs.existsSync(target)) throw new Error('文件不存在')
    shell.showItemInFolder(target)
    return { path: target }
  })
  receive('chat:copyPath', (projectId, sessionId) => {
    const pid = ensureChatProjectScope(projectId)
    const session = chatService.getSession(pid, sessionId)
    if (!session.file_path) throw new Error('这条对话没有原始文件地址')
    clipboard.writeText(session.file_path)
    return { path: session.file_path }
  })
  receive('chat:reveal', (projectId, sessionId) => {
    const pid = ensureChatProjectScope(projectId)
    const session = chatService.getSession(pid, sessionId)
    if (!session.file_path || !fs.existsSync(session.file_path)) throw new Error('找不到原始对话文件')
    shell.showItemInFolder(session.file_path)
    return { path: session.file_path }
  })
  receive('chat:export', async (projectId, sessionId) => {
    const pid = ensureChatProjectScope(projectId)
    const session = chatService.getSession(pid, sessionId)
    const safeTitle = String(session.title || '对话').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '对话'
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '导出 AI 对话',
      defaultPath: `${safeTitle}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    })
    if (canceled || !filePath) return null
    const meta = [
      session.source ? `来源：${session.source}` : '',
      session.model ? `模型：${session.model}` : '',
      session.cwd ? `工作目录：${session.cwd}` : '',
      session.updated_at ? `更新时间：${new Date(session.updated_at).toLocaleString('zh-CN')}` : ''
    ].filter(Boolean)
    const lines = [`# ${session.title || '未命名对话'}`, '', ...meta.map(line => `- ${line}`), '', '---', '']
    for (const message of session.messages || []) {
      if (message.role !== 'user' && message.role !== 'assistant') continue
      lines.push(`## ${message.role === 'user' ? '用户' : '助手'}`, '', String(message.content || '').trim() || '（空）', '')
    }
    fs.writeFileSync(filePath, lines.join('\n'), 'utf8')
    return { path: filePath }
  })
  receive('kimi:setMode', mode => {
    if (chatOpenCodeOnly()) {
      chatKernelMode = 'opencode'
      return chatKernelMode
    }
    chatKernelMode = mode === 'opencode' ? 'opencode' : 'kimi'
    saveChatKernelMode(chatKernelMode)
    return chatKernelMode
  })
  receive('kimi:status', force => activeKernel().status(Boolean(force)))
  receive('kimi:restartServer', () => activeKernel().restartServer())
  receive('kimi:authStatus', () => activeKernel().authStatus())
  receive('kimi:oauthStart', region => requireKimi().startOauthLogin(region))
  receive('kimi:oauthPoll', () => requireKimi().pollOauthLogin())
  receive('kimi:oauthCancel', () => requireKimi().cancelOauthLogin())
  receive('kimi:logout', () => requireKimi().logout())
  receive('kimi:usage', () => requireKimi().oauthUsage())
  receive('kimi:userinfo', () => requireKimi().oauthUserinfo())
  receive('kimi:providerDetail', id => activeKernel().providerDetail(id))
  receive('kimi:providerSave', input => {
    const id = String(input?.id || '').trim()
    const editing = Boolean(input?.editing)
    const body = { ...input }
    delete body.id
    delete body.editing
    return editing && id ? activeKernel().updateProvider(id, body) : activeKernel().createProvider({ ...body, id })
  })
  receive('kimi:providerDelete', id => activeKernel().deleteProvider(id))
  const kimiKernelUrl = async () => {
    if (chatKernelMode !== 'kimi') throw new Error('OpenCode 模式下无法打开 Kimi 设置')
    const status = await kimiLive.discover(true)
    if (!status.authenticated) throw new Error(status.error || 'Kimi 本地服务尚未就绪')
    return `http://${status.host}:${status.port}/#token=${encodeURIComponent(kimiLive.readToken())}`
  }
  receive('kimi:kernelUrl', () => kimiKernelUrl())
  receive('kimi:openSettings', async () => {
    const url = await kimiKernelUrl()
    await shell.openExternal(url)
    return url
  })
  receive('kimi:projectForSource', async sourceSessionId => {
    const id = String(sourceSessionId || '')
    if (!id) return null
    // 0 保留给主页 AI（hub）会话作用域，供左侧 AI 对话 tab 的运行/完成/失败状态使用
    if (chatService.isHubSession?.(id) || opencodeKernel?.isHubSession?.(id)) return 0
    const indexed = chatService.projectForSource(id)
    if (indexed) return indexed
    if (id.startsWith('ses_')) {
      const session = await opencodeKernel?.getSession(id).catch(() => null)
      if (opencodeKernel?.isHubSession?.(id, session) || session?.metadata?.bongproject?.hub) return 0
      const cwd = String(session?.cwd || '')
      if (cwd) return chatService.findProjectId(cwd)
      return null
    }
    if (kimiLive && !chatOpenCodeOnly()) {
      const session = await kimiLive.getSession(id).catch(() => null)
      const cwd = String(session?.workspace_root || session?.workspaceRoot || session?.cwd || '')
      if (cwd) return chatService.findProjectId(cwd)
    }
    return null
  })
  receive('kimi:projectRoots', projectId => projectDirectoryRoots(projectId))
  receive('opencode:info', async () => ({ ...opencodeUpdater.info(), kernel: await opencodeKernel.status().catch(() => null) }))
  receive('opencode:checkUpdate', async () => {
    await opencodeUpdater.checkLatest({ force: true })
    return opencodeUpdater.info()
  })
  receive('opencode:update', async version => {
    await opencodeUpdater.update(version || undefined)
    await opencodeKernel.restartServer().catch(() => {})
    return opencodeUpdater.info()
  })
  receive('opencode:rollback', async () => {
    opencodeUpdater.rollback()
    await opencodeKernel.restartServer().catch(() => {})
    return opencodeUpdater.info()
  })
  receive('opencode:integrations', () => opencodeKernel.listIntegrations())
  receive('opencode:credentials', () => opencodeKernel.listCredentials())
  receive('opencode:connectKey', (id, key, options) => opencodeKernel.connectIntegrationKey(String(id || ''), String(key || ''), options || {}))
  receive('opencode:connectOAuth', async (id, methodID, options) => {
    const attempt = await opencodeKernel.connectIntegrationOAuth(String(id || ''), String(methodID || ''), options || {})
    if (attempt?.url && /^https?:\/\//i.test(attempt.url)) {
      try {
        await shell.openExternal(attempt.url)
      } catch (error) {
        attempt.openError = error?.message || '无法打开浏览器'
      }
    }
    return attempt
  })
  receive('opencode:oauthStatus', (id, attemptID) => opencodeKernel.oauthAttemptStatus(String(id || ''), String(attemptID || '')))
  receive('opencode:oauthComplete', (id, attemptID, code) => opencodeKernel.completeIntegrationOAuth(String(id || ''), String(attemptID || ''), code))
  receive('opencode:oauthCancel', (id, attemptID) => opencodeKernel.cancelIntegrationOAuth(String(id || ''), String(attemptID || '')))
  receive('opencode:removeCredential', id => opencodeKernel.removeCredential(String(id || '')))
  receive('opencode:activateCredential', id => opencodeKernel.activateCredential(String(id || '')))
  receive('opencode:openSkillsFolder', async options => {
    const dir = options?.hub && opencodeKernel?.hubSkillsDir
      ? opencodeKernel.hubSkillsDir
      : path.join(app.getPath('userData'), 'opencode-kernel', 'config', 'opencode', 'skill')
    fs.mkdirSync(dir, { recursive: true })
    const error = await shell.openPath(dir)
    if (error) throw new Error(error)
    return dir
  })
  receive('opencode:skillSources', options => opencodeKernel.skillSources(options || {}))
  receive('codex:import:scan', force => {
    if (!codexImportService) throw new Error('Codex 导入服务未初始化')
    return codexImportService.scan({ force: Boolean(force) })
  })
  receive('codex:import:preview', input => {
    if (!codexImportService) throw new Error('Codex 导入服务未初始化')
    return codexImportService.preview(input)
  })
  receive('codex:import:run', async input => {
    if (!codexImportService) throw new Error('Codex 导入服务未初始化')
    return codexImportService.importThreads(input || {})
  })
  receive('learning:info', options => learningService?.info?.(options || {}) || null)
  receive('learning:setEnabled', (enabled, options) => learningService?.setEnabled(Boolean(enabled), options || {}) || null)
  receive('learning:deleteSkill', (name, options) => options?.hub && hubCapabilities
    ? hubCapabilities.deleteSkill(String(name || ''), 'learning')
    : learningService.deleteSkill(String(name || ''), options || {}))
  receive('learning:clearMemory', (kind, options) => learningService?.clearMemory(String(kind || 'all'), options || {}))
  receive('learning:consolidate', (full, options) => learningService?.consolidate({ full: Boolean(full), hub: Boolean(options?.hub) }) || { ok: false, error: '学习服务未初始化' })
  receive('opencode:customProviders', () => opencodeKernel.listCustomProviders())
  receive('opencode:saveCustomProvider', async input => {
    const result = opencodeKernel.saveCustomProvider(input || {})
    await opencodeKernel.restartServer().catch(() => {})
    return result
  })
  receive('opencode:removeCustomProvider', async id => {
    const result = opencodeKernel.removeCustomProvider(String(id || ''))
    await opencodeKernel.restartServer().catch(() => {})
    return result
  })
  receive('opencode:fetchModels', input => opencodeKernel.fetchRemoteModels(input || {}))
  receive('kimi:connect', () => activeKernel().connect())
  receive('kimi:sessions', () => activeKernel().listSessions())
  receive('kimi:syncSessions', async () => {
    if (chatKernelMode === 'opencode' || chatOpenCodeOnly()) return syncOpenCodeSessions()
    const sessions = await kimiLive.listSessions()
    const apply = database.db.transaction(() => {
      for (const session of sessions) chatService.applyRemoteSessionBySource(session)
    })
    apply()
    return sessions.length
  })
  receive('kimi:models', () => activeKernel().listModels())
  receive('kimi:defaultModel', () => (typeof activeKernel().defaultModel === 'function' ? activeKernel().defaultModel() : null))
  receive('kimi:providers', () => activeKernel().listProviders())
  receive('kimi:workspace:ensure', root => activeKernel().ensureWorkspace(root))
  receive('kimi:workspace:skills', (workspaceId, options) => activeKernel().listWorkspaceSkills(workspaceId, options || {}))
  receive('kimi:session:get', sessionId => kernelForSession(sessionId).getSession(sessionId))
  receive('kimi:session:create', async input => {
    const kernel = activeKernel()
    let sessionInput = input
    if (kernel === opencodeKernel && input?.hub) {
      const hubRoot = hubCapabilities?.workspaceDir || path.join(app.getPath('userData'), 'hub-ai', 'workspace')
      try {
        const alloc = allocateHubSessionDir(hubRoot, { boundFolder: input?.boundFolder || '', cwd: input?.cwd || '' })
        if (alloc.isolated) sessionInput = { ...input, cwd: alloc.dir, roots: [alloc.dir] }
      } catch (error) {
        console.error('[hub-workspace] 分配独立会话目录失败，回退默认目录：', error?.message || error)
      }
    }
    const session = await kernel.createSession(sessionInput)
    if (kernel === opencodeKernel && session?.id) {
      if (input?.hub) {
        await opencodeKernel.setInstructionEntry(session.id, 'bongproject-hub-context', hubContextInstructionText()).catch(() => {})
      } else {
        const context = projectSessionContext(sessionInput?.projectId, session.cwd || sessionInput?.cwd)
        if (context) await opencodeKernel.setInstructionEntry(session.id, 'bongproject-project-context', context).catch(() => {})
      }
      const memory = learningService?.sessionContext?.({ hub: Boolean(input?.hub) }) || ''
      if (memory) await opencodeKernel.setInstructionEntry(session.id, 'bongproject-learning-memory', memory).catch(() => {})
    }
    return session
  })
  receive('kimi:session:profile', (sessionId, input) => kernelForSession(sessionId).updateSession(sessionId, input))
  receive('kimi:session:fork', async (sessionId, input) => {
    if (kernelForSession(sessionId) !== opencodeKernel) return kimiLive.forkSession(sessionId, input)
    const created = await opencodeKernel.forkSession(sessionId, input)
    if (!created?.id) return created
    let rowId = ''
    try {
      const data = await opencodeKernel.getSessionSync(created.id)
      chatService.upsertOpenCodeSession(data.session || created, data.messages || [], data.usage || [], { syncMeta: data.syncMeta || null, compactionCandidates: data.compactionCandidates || [] })
      chatService.refreshProjectLinks()
      rowId = `opencode:${created.id}`
    } catch { /* 索引同步失败时前端仍会重试刷新 */ }
    return { ...created, chat_row_id: rowId }
  })
  receive('kimi:session:skills', (sessionId, options) => kernelForSession(sessionId).listSkills(sessionId, options || {}))
  receive('kimi:skill:activate', (sessionId, input) => kernelForSession(sessionId).activateSkill(sessionId, input))
  receive('kimi:session:turns', (sessionId, options) => kernelForSession(sessionId).getTurns(sessionId, options))
  receive('kimi:session:compact', sessionId => kernelForSession(sessionId).compactSession(sessionId))
  receive('kimi:session:contextSummary', (sessionId, agentId) => kernelForSession(sessionId).getContextSummary(sessionId, agentId))
  receive('kimi:session:contextItems', (sessionId, options) => kernelForSession(sessionId).getContextItems(sessionId, options))
  receive('kimi:session:undo', (sessionId, input) => kernelForSession(sessionId).undoSession(sessionId, input))
  receive('kimi:session:title', sessionId => kernelForSession(sessionId).generateTitle(sessionId))
  receive('kimi:session:cancel', (sessionId, agentId) => kernelForSession(sessionId).cancelSession(sessionId, agentId))
  receive('kimi:session:continue', sessionId => kernelForSession(sessionId).continueSession(sessionId))
  receive('kimi:side:start', sessionId => kernelForSession(sessionId).startSideChat(sessionId))
  receive('kimi:side:close', (sessionId, agentId) => kernelForSession(sessionId).closeAgent(sessionId, agentId))
  receive('kimi:session:delete', sessionId => kernelForSession(sessionId).deleteSession(sessionId))
  receive('kimi:prompt:submit', (sessionId, input) => kernelForSession(sessionId).submitPrompt(sessionId, input))
  receive('kimi:prompt:steer', (sessionId, input) => kernelForSession(sessionId).steerPrompt(sessionId, input))
  receive('kimi:prompt:abort', (sessionId, promptId) => kernelForSession(sessionId).abortPrompt(sessionId, promptId))
  receive('kimi:prompts:list', sessionId => kernelForSession(sessionId).listPrompts(sessionId))
  receive('kimi:prompts:steer', (sessionId, promptIds) => kernelForSession(sessionId).steerPrompts(sessionId, promptIds))
  receive('kimi:interactions', sessionId => kernelForSession(sessionId).listInteractions(sessionId))
  receive('kimi:interaction:resolve', (sessionId, interactionId, body) => kernelForSession(sessionId).resolveInteraction(sessionId, interactionId, body))
  receive('kimi:task:command', (type, input) => (input?.sessionId ? kernelForSession(input.sessionId) : activeKernel()).taskCommand(type, input))
  receive('screenshot:start', options => (screenshotService ? screenshotService.start({ fromApp: true, hideMainWindow: options?.hideMainWindow === true, projectId: Number(options?.projectId) > 0 ? Number(options.projectId) : 0 }) : { ok: false, error: '截图服务尚未就绪' }))
  receive('app:clipboard:readText', () => clipboard.readText())
  receive('app:clipboard:writeText', text => {
    clipboard.writeText(String(text ?? ''))
    return true
  })
  receive('app:clipboard:readFilePaths', () => {
    const paths = []
    const add = value => {
      const filePath = String(value || '')
      if (!filePath || !path.isAbsolute(filePath)) return
      try { if (fs.existsSync(filePath)) paths.push(filePath) } catch { /* skip unreadable */ }
    }
    const decode = value => String(value || '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    try {
      const buffer = clipboard.readBuffer('NSFilenamesPboardType')
      if (buffer?.length) {
        const xml = buffer.toString('utf8')
        for (const match of xml.matchAll(/<string>([\s\S]*?)<\/string>/g)) add(decode(match[1]))
      }
    } catch { /* format unavailable */ }
    try {
      const uris = clipboard.read('text/uri-list') || ''
      for (const line of uris.split(/\r?\n/)) {
        const value = line.trim()
        if (!value.startsWith('file://')) continue
        try { add(fileURLToPath(value)) } catch { /* skip malformed URL */ }
      }
    } catch { /* format unavailable */ }
    return [...new Set(paths)]
  })
  ipcMain.on('app:tray:sync', (event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return
    const running = (Array.isArray(payload?.running) ? payload.running : []).map(normalizeTrayItem).filter(Boolean)
    const errors = (Array.isArray(payload?.errors) ? payload.errors : []).map(normalizeTrayItem).filter(Boolean)
    const done = (Array.isArray(payload?.done) ? payload.done : []).map(normalizeTrayItem).filter(Boolean)
    const recent = (Array.isArray(payload?.recent) ? payload.recent : []).map(normalizeTrayItem).filter(Boolean)
    done.sort((a, b) => b.at - a.at)
    errors.sort((a, b) => b.at - a.at)
    trayState = { running, errors, done, recent }
    updateTray()
    updateDockMenu()
  })
  ipcMain.on('app:tray:notify', (event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return
    notifyChatDone(payload)
  })
  receive('kimi:files:upload', input => activeKernel().uploadFile(input))
  receive('kimi:files:cache', input => activeKernel().cacheMedia(input))
  receive('kimi:media:copy', filePath => {
    const image = nativeImage.createFromPath(String(filePath || ''))
    if (image.isEmpty()) throw new Error('无法读取这张图片')
    clipboard.writeImage(image)
    return { ok: true }
  })
  receive('kimi:saveText', async (name, content) => {
    const safeName = String(name || '对话').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '对话'
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '导出侧边对话',
      defaultPath: `${safeName}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    })
    if (canceled || !filePath) return { canceled: true }
    await fs.promises.writeFile(filePath, String(content ?? ''), 'utf8')
    return { canceled: false, path: filePath }
  })
  receive('kimi:media:save', async (filePath, name) => {
    const source = String(filePath || '')
    if (!fs.existsSync(source)) throw new Error('图片缓存已失效')
    const { canceled, filePath: target } = await dialog.showSaveDialog(mainWindow, { title: '保存图片', defaultPath: String(name || path.basename(source)) })
    if (canceled || !target) return { canceled: true }
    await fs.promises.copyFile(source, target)
    return { canceled: false, path: target }
  })
  receive('kimi:fs:suggest', input => activeKernel().suggestFiles(input))
  receive('kimi:subscribe', (sessionId, agentIds) => kernelForSession(sessionId).subscribe(sessionId, agentIds))
  receive('kimi:unsubscribe', sessionId => kernelForSession(sessionId).unsubscribe(sessionId))

  const HUB_PLANNER_METHODS = [
    'getAllProjects', 'getProjectById', 'getProjectCwds',
    'getAllTasks', 'getTasksByProjectId', 'createTask', 'updateTask', 'deleteTask', 'recordTaskCompletion', 'restoreEntities',
    'getReminderLists', 'createReminderList', 'updateReminderList', 'deleteReminderList', 'reorderReminderLists',
    'getReminderSections', 'createReminderSection', 'updateReminderSection', 'deleteReminderSection', 'restoreReminderSection',
    'getReminders', 'createReminder', 'updateReminder', 'toggleReminderComplete', 'deleteReminder', 'restoreReminders', 'purgeReminder',
    'duplicateReminder', 'reorderReminders', 'moveRemindersToList', 'clearCompletedReminders', 'getRecentlyDeletedReminders',
    'getDailySubtasks', 'getDailySubtasksByTaskIds', 'createDailySubtask', 'updateDailySubtask', 'deleteDailySubtask', 'reorderDailySubtasks',
    'getReminderAttachments', 'addReminderAttachment', 'pickReminderAttachment', 'addReminderAttachmentFile', 'openReminderAttachment', 'deleteReminderAttachment',
    'getDailyTaskHistoryStats',
    'getCalendarData', 'createCalendarEvent', 'updateCalendarEvent', 'deleteCalendarEvent', 'restoreCalendarEvents',
    'createCalendar', 'updateCalendar', 'deleteCalendar', 'saveIcsFile',
    'getMacSyncRecords', 'saveMacSyncRecords', 'deleteMacSyncRecords', 'pullCalendarFromMac', 'applyMacCalendarChanges', 'syncRemindersWithMac',
    'getAllHabits', 'createHabit', 'updateHabit', 'deleteHabit', 'archiveHabit',
    'getAllCheckins', 'getHabitCheckins', 'getCheckinByDate', 'createHabitCheckin', 'updateHabitCheckin', 'deleteHabitCheckin', 'getWorkAttendanceRange', 'getWorkAttendanceSettings', 'saveWorkAttendanceSettings', 'checkInWork', 'checkOutWork', 'pauseWork', 'resumeWork', 'saveWorkAttendance', 'deleteWorkAttendance'
  ]
  for (const method of HUB_PLANNER_METHODS) {
    receive(`hub:${method}`, (...args) => {
      if (!plannerHub || typeof plannerHub[method] !== 'function') throw new Error(`hub 方法不可用：${method}`)
      return plannerHub[method](...args)
    })
  }
  const requireHubCapabilities = () => {
    if (!hubCapabilities) throw new Error('AI 大总管技能与工具服务尚未就绪')
    return hubCapabilities
  }
  const receiveHubToolWrite = (channel, domain, handler) => receive(channel, async (...args) => {
    const result = await handler(...args)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('hub:changed', { scope: 'hub-tools', domain })
    }
    return result
  })
  receive('hubTools:overview', () => requireHubCapabilities().overview())
  receive('hubTools:skillsCatalog', options => requireHubCapabilities().skillsCatalog(options || {}))
  receiveHubToolWrite('hubTools:installSkill', 'skills', entry => requireHubCapabilities().installSkill(entry || {}))
  receiveHubToolWrite('hubTools:deleteSkill', 'skills', (id, kind) => requireHubCapabilities().deleteSkill(id, kind))
  receiveHubToolWrite('hubTools:setSkillEnabled', 'skills', (id, enabled, kind) => requireHubCapabilities().setSkillEnabled(id, enabled, kind))
  receiveHubToolWrite('hubTools:importHermes', 'skills', options => requireHubCapabilities().importHermesSkills(options || {}))
  receive('hubTools:pluginsMarket', options => requireHubCapabilities().pluginsMarket(options || {}))
  receive('hubTools:pluginsOverview', () => requireHubCapabilities().pluginsOverview())
  receiveHubToolWrite('hubTools:installPlugin', 'plugins', spec => requireHubCapabilities().installPlugin(spec))
  receiveHubToolWrite('hubTools:removePlugin', 'plugins', spec => requireHubCapabilities().removePlugin(spec))
  receiveHubToolWrite('hubTools:setPluginEnabled', 'plugins', input => requireHubCapabilities().setPluginEnabled(input || {}))
  receive('hubTools:mcpsOverview', () => requireHubCapabilities().mcpsOverview())
  receiveHubToolWrite('hubTools:saveMcp', 'connectors', input => requireHubCapabilities().saveMcp(input || {}))
  receiveHubToolWrite('hubTools:removeMcp', 'connectors', name => requireHubCapabilities().removeMcp(name))
  receiveHubToolWrite('hubTools:toggleMcp', 'connectors', input => requireHubCapabilities().toggleMcp(input || {}))
  receive('hubTools:toolsetsOverview', () => requireHubCapabilities().toolsetsOverview())
  receiveHubToolWrite('hubTools:setToolsetPermission', 'toolsets', input => requireHubCapabilities().setToolsetPermission(input || {}))
  receiveHubToolWrite('hubTools:repairPlugin', 'plugins', input => requireHubCapabilities().repairPlugin(input || {}))
  receive('hubTools:libraryItems', options => requireHubCapabilities().libraryItems(options || {}))
  receive('hubTools:librarySetHidden', input => requireHubCapabilities().librarySetHidden(input || {}))
  receive('hubTools:aiProfile', () => requireHubCapabilities().aiProfile())
  receive('hubTools:openSkillsDir', async kind => {
    const svc = requireHubCapabilities()
    const dir = kind === 'learning' ? svc.learningService?.hubSkillsDir : svc.skillsDir
    if (!dir) return ''
    fs.mkdirSync(dir, { recursive: true })
    await shell.openPath(dir)
    return dir
  })
  receive('hub:openExternal', async url => {
    const target = String(url || '')
    if (!/^(https?|mailto):/i.test(target)) throw new Error('仅支持 http(s) 或邮件链接')
    await shell.openExternal(target)
    return true
  })
  receive('hub:openPath', async filePath => {
    const target = String(filePath || '')
    if (!target || !path.isAbsolute(target)) throw new Error('路径无效')
    return shell.openPath(target)
  })
  receive('hub:readClipboardText', () => clipboard.readText())
  receive('hub:writeClipboardText', text => {
    clipboard.writeText(String(text ?? ''))
    return true
  })
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1380, height: 900, minWidth: 760, minHeight: 560, show: false,
    backgroundColor: '#f7f6f3', title: 'BongProject',
    acceptFirstMouse: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, scrollBounce: false, backgroundThrottling: false }
  })
  mainWindow = window
  navFloat?.destroy()
  navFloat = new NavFloatWindow({
    mainWindow: window,
    userDataDir: app.getPath('userData'),
    htmlPath: path.join(__dirname, 'nav-float.html'),
    preloadPath: path.join(__dirname, 'nav-float-preload.js')
  })
  browserService = new BrowserService({
    window,
    onState: (projectId, key, state) => {
      if (!window.isDestroyed()) window.webContents.send('browser:state', { projectId, key, ...state })
    },
    onOpenTab: (projectId, url, scope) => {
      if (!window.isDestroyed()) window.webContents.send('browser:open', { projectId, url, scope: scope === 'clone' ? 'clone' : 'main' })
    },
    onNotice: message => {
      if (!window.isDestroyed()) window.webContents.send('browser:notice', message)
    },
    onAction: (projectId, key, action) => {
      if (!window.isDestroyed()) window.webContents.send('browser:action', { projectId, key, action })
    },
    onQuote: (projectId, key, payload) => {
      if (!window.isDestroyed()) window.webContents.send('browser:quote', { projectId, key, ...payload })
    },
    onToggleNavbar: () => {
      if (!window.isDestroyed()) window.webContents.send('app:toggle-navbar')
    },
    getDownloadDirectory: () => browserSettings?.downloadDirectory(app.getPath('downloads')) || app.getPath('downloads')
  })
  if (!passwordService) passwordService = new PasswordService({ userData: app.getPath('userData'), getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null) })
  if (!passwordIpcRegistered) {
    passwordIpcRegistered = true
    registerPasswordIpc()
  }
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable) return
    const contents = window.webContents
    Menu.buildFromTemplate(editableContextMenuTemplate(params.editFlags, {
      misspelledWord: params.misspelledWord,
      dictionarySuggestions: params.dictionarySuggestions,
      replaceMisspelling: suggestion => contents.replaceMisspelling(suggestion),
      addToDictionary: word => contents.session.addWordToSpellCheckerDictionary(word)
    })).popup({ window })
  })
  window.once('ready-to-show', () => window.show())
  let titlebarHoverSince = 0
  let titlebarHoverArmed = true
  const titlebarHoverTimer = setInterval(() => {
    if (window.isDestroyed()) return
    if (!window.isVisible() || window.isMinimized() || !window.isFocused() || window.isFullScreen()) {
      titlebarHoverSince = 0
      titlebarHoverArmed = true
      return
    }
    const bounds = window.getBounds()
    const content = window.getContentBounds()
    if (content.y <= bounds.y) {
      titlebarHoverSince = 0
      titlebarHoverArmed = true
      return
    }
    const point = screen.getCursorScreenPoint()
    const inTitlebar = point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < content.y
    if (!inTitlebar) {
      titlebarHoverSince = 0
      titlebarHoverArmed = true
      return
    }
    const now = Date.now()
    if (!titlebarHoverSince) titlebarHoverSince = now
    if (titlebarHoverArmed && now - titlebarHoverSince >= 300) {
      titlebarHoverArmed = false
      window.webContents.send('app:titlebar-hover', { x: Math.round(point.x - content.x), y: Math.round(point.y - content.y) })
    }
  }, 60)
  darklineWebService = new DarklineWebService({
    getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
    resourcesPath: process.resourcesPath,
    appRoot: path.join(__dirname, '..')
  })
  papilotService = new PapilotService({
    resourcesPath: process.resourcesPath,
    appRoot: path.join(__dirname, '..')
  })
  texcraftService = new TexcraftService({
    getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
    getMainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
    getPapilot: () => papilotService,
    listProjectFolders: projectId => {
      try {
        const workspace = database.getWorkspace(projectId)
        return (workspace.sources || [])
          .filter(source => source.kind === 'directory' && fs.existsSync(source.path))
          .map(source => ({ root: source.path, name: source.name || path.basename(source.path) }))
      } catch { return [] }
    },
    projectNameOf: projectId => {
      try { return String(database.getProject(projectId)?.name || '') } catch { return '' }
    },
    findProjectByPath: absPath => {
      try {
        const target = (() => { try { return fs.realpathSync(String(absPath || '')) } catch { return path.resolve(String(absPath || '')) } })()
        let best = null
        for (const project of database.listProjects() || []) {
          const sources = database.getWorkspace(project.id).sources || []
          for (const source of sources) {
            if (source.kind !== 'directory' || !source.path) continue
            const root = (() => { try { return fs.realpathSync(source.path) } catch { return path.resolve(String(source.path)) } })()
            if (target === root || target.startsWith(root + path.sep)) {
              if (!best || root.length > best.root.length) best = { projectId: Number(project.id), root }
            }
          }
        }
        return best
      } catch { return null }
    },
    linkProjectSource: async (projectId, root, name) => {
      const sourceId = await assetService.link(projectId, root, 'directory', { background: true })
      if (name && Number.isSafeInteger(Number(sourceId))) {
        try { database.db.prepare('UPDATE sources SET name = ? WHERE id = ?').run(String(name), Number(sourceId)) } catch { /* 名称只是显示用 */ }
      }
      return sourceId
    },
    getKernel: () => opencodeKernel,
    resourcesPath: process.resourcesPath,
    appRoot: path.join(__dirname, '..')
  })
  window.on('closed', () => { clearInterval(titlebarHoverTimer); activeBrowserProjectId = null; darklineWebService?.dispose(); darklineWebService = null; papilotService?.dispose(); papilotService = null; texcraftService?.dispose(); texcraftService = null; browserService?.dispose(); browserService = null; mainWindow = null })
  window.webContents.once('did-finish-load', flushPendingDeepLinks)
  window.loadFile(path.join(__dirname, '../dist/renderer/index.html')).then(() => {
    if (!window.isDestroyed() && !window.isVisible()) window.show()
  }).catch(error => {
    dialog.showErrorBox('BongProject 无法加载', error.message)
    app.quit()
  })
}


function sendDataTransfer(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('data:transfer-progress', payload)
}

async function exportDataFlow() {
  const stamp = new Date().toISOString().slice(0, 10)
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: '导出 BongProject 完整备份',
    defaultPath: `BongProject_backup_${stamp}.zip`,
    filters: [{ name: 'BongProject 备份包', extensions: ['zip'] }]
  })
  if (canceled || !filePath) return
  try {
    const result = await backupService.exportArchive(filePath, {
      onProgress: payload => sendDataTransfer({ action: 'export', ...payload })
    })
    sendDataTransfer({ action: 'export', stage: 'done', done: true, message: '' })
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '导出成功',
      message: '完整备份已导出',
      detail: [
        `项目：${result.counts.projects}　文献：${result.counts.literature}（PDF ${result.counts.literatureFiles} 个）`,
        `对话：${result.counts.chatSessions} 条（${result.counts.chatMessages} 条消息，已移除图片）`,
        `Token 监控记录：${result.counts.tokenMonitorSessions} 个会话`,
        `设置文件：${result.counts.settingsFiles} 个（含 Token 额度配置）`,
        `大小：${(result.size / 1024 / 1024).toFixed(1)} MB`,
        `保存位置：${result.path}`
      ].join('\n')
    })
  } catch (error) {
    sendDataTransfer({ action: 'export', stage: 'done', done: true, message: '' })
    dialog.showErrorBox('导出失败', String(error?.message || error))
  }
}

async function importDataFlow() {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: '导入 BongProject 备份',
    properties: ['openFile'],
    filters: [{ name: 'BongProject 备份包', extensions: ['zip'] }, { name: '旧版数据库备份', extensions: ['db'] }, { name: '所有文件', extensions: ['*'] }]
  })
  if (canceled || !filePaths?.length) return
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: '导入数据',
    message: '选择导入方式',
    detail: '完全覆盖：用备份替换当前数据库、文献 PDF 与设置（导入前会自动备份当前数据），导入后应用重启。\n增量导入：把备份里的项目、来源、文献、笔记、任务、对话、Token 记录与工作台合并到当前数据，按名称/标题/DOI 去重，已有内容保留，缺失的设置补齐，导入后应用重启。',
    buttons: ['完全覆盖', '增量导入', '取消'],
    defaultId: 1,
    cancelId: 2
  })
  if (response === 2) return
  const mode = response === 1 ? 'merge' : 'replace'
  try {
    const result = await backupService.importArchive(filePaths[0], {
      mode,
      onProgress: payload => sendDataTransfer({ action: 'import', ...payload })
    })
    sendDataTransfer({ action: 'import', stage: 'done', done: true, message: '' })
    if (mode === 'replace') {
      await dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: '导入成功',
        message: '备份已完全覆盖当前数据，应用将重启。',
        detail: `项目数量：${result.projectCount}\n原数据库已备份到：${result.backup}`
      })
    } else {
      const s = result.stats || {}
      await dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: '增量导入成功',
        message: '备份内容已合并到当前数据，应用将重启。',
        detail: [
          `新增项目：${s.projectsAdded || 0}（更新 ${s.projectsUpdated || 0}，已存在 ${s.projectsMatched || 0}）`,
          `来源：${s.sourcesAdded || 0}　文献：新增 ${s.literatureAdded || 0}（已存在 ${s.literatureMatched || 0}），PDF ${s.literatureAttachmentsAdded || 0} 个`,
          `笔记：${s.notesAdded || 0}　任务：${s.tasksAdded || 0}`,
          `对话：${s.chatSessionsAdded || 0} 条（${s.chatMessagesAdded || 0} 条消息）`,
          `Token 记录：${s.tokenRowsAdded || 0} 行　工作台：${s.workspacesAdded || 0} 个　设置项：${s.settingsAdded || 0}`
        ].join('\n')
      })
    }
    app.relaunch()
    app.exit(0)
  } catch (error) {
    sendDataTransfer({ action: 'import', stage: 'done', done: true, message: '' })
    dialog.showErrorBox('导入失败', String(error?.message || error))
    if (error?.afterClose) {
      app.relaunch()
      app.exit(0)
    }
  }
}

function showMcpConfig() {
  const servers = {
    bongproject: {
      command: app.getPath('exe'),
      args: [path.join(app.getAppPath(), 'mcp', 'server.js')],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      toolTimeoutMs: 1800000
    }
  }
  const darklineBinary = resolveDarklineBinary({ resourcesPath: process.resourcesPath, appRoot: path.join(__dirname, '..') })
  if (darklineBinary) {
    let root = ''
    try { root = resolveDarklineRoot(app.getPath('userData')) } catch { /* 路径过长时仍展示其余配置 */ }
    servers.darkline = {
      command: darklineBinary,
      args: ['--mcp'],
      env: {
        ...(root ? { RUNE_DIRS_ROOT: root } : {}),
        READER_DISABLE_UPDATES: '1'
      }
    }
  }
  const config = { mcpServers: servers }
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'MCP 配置说明',
    message: 'BongProject MCP 配置',
    detail: `BongProject 提供标准 MCP Server，可接入支持 MCP 的 AI 应用、桌面客户端、命令行工具或其他 MCP 客户端。

请在所使用客户端的 MCP 配置文件中加入以下配置。不同客户端的配置文件位置和重载方式可能不同，请以该客户端的说明为准。

配置内容:
${JSON.stringify(config, null, 2)}

保存后按客户端说明重新加载 MCP 配置，即可使用 BongProject 工具（项目、来源、资产、工作台、文献、顶刊检索、便签、AI 对话和 PDF/OCR）。

darkline 服务连接在内置 Darkline 窗口里打开的 PDF（需先在应用里点「编辑 PDF」打开 Darkline）。
magic-scraper 服务提供网页结构化抓取、断点续传下载和采集会话复用（内置 OpenCode 自动挂载，下载目录通过工具参数指定）。

如果使用源码目录，也可以在项目根目录通过 scripts/bongproject-mcp 启动（stdio）。`,
    buttons: ['复制配置', '关闭'],
    defaultId: 1
  }).then(({ response }) => {
    if (response !== 0) return
    clipboard.writeText(JSON.stringify(config, null, 2))
    dialog.showMessageBox(mainWindow, { type: 'info', title: '已复制', message: 'MCP 配置已复制到剪贴板' })
  })
}

function triggerUpdateCheck() {
  const open = () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:open')
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    mainWindow?.webContents.once('did-finish-load', open)
    return
  }
  focusMainWindow()
  if (mainWindow.webContents.isLoadingMainFrame()) mainWindow.webContents.once('did-finish-load', open)
  else open()
}

let updateInitialTimer = null
let updateWatchTimer = null
let lastNotifiedUpdateVersion = ''

function updateNotifyStatePath() {
  return path.join(app.getPath('userData'), 'update-notify.json')
}

function readLastNotifiedUpdateVersion() {
  try { return String(JSON.parse(fs.readFileSync(updateNotifyStatePath(), 'utf8'))?.version || '') } catch { return '' }
}

function writeLastNotifiedUpdateVersion(version) {
  try { fs.writeFileSync(updateNotifyStatePath(), JSON.stringify({ version })) } catch {}
}

async function runBackgroundUpdateCheck() {
  if (!app.isPackaged || process.platform !== 'darwin') return
  const result = await updateService.checkForUpdates({ force: false })
  if (!result?.available) return
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:available', result)
  const seen = lastNotifiedUpdateVersion || readLastNotifiedUpdateVersion()
  if (seen === result.latestVersion) return
  lastNotifiedUpdateVersion = result.latestVersion
  writeLastNotifiedUpdateVersion(result.latestVersion)
  if (Notification.isSupported()) {
    const notification = new Notification({
      title: 'BongProject 有新版本可用',
      body: `v${result.latestVersion} 已发布（当前 v${result.currentVersion}），点击下载并自动更新`
    })
    notification.on('click', () => triggerUpdateCheck())
    notification.show()
  }
}

function startUpdateWatcher() {
  if (!app.isPackaged || process.platform !== 'darwin' || !opencodeOnlyMode()) return
  updateInitialTimer = setTimeout(() => { runBackgroundUpdateCheck().catch(() => {}) }, 8000)
  updateWatchTimer = setInterval(() => { runBackgroundUpdateCheck().catch(() => {}) }, 30 * 60 * 1000)
  updateInitialTimer.unref?.()
  updateWatchTimer.unref?.()
}

let localZipInstallBusy = false
async function installLocalZipFlow() {
  if (process.platform !== 'darwin' || !app.isPackaged) throw new Error('请在打包安装的 macOS 应用内使用本地安装包更新')
  if (localZipInstallBusy) return { ok: false, canceled: true }
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  const opts = {
    title: '选择 BongProject 安装包（zip）',
    defaultPath: app.getPath('downloads'),
    properties: ['openFile'],
    filters: [{ name: 'macOS 安装包', extensions: ['zip'] }]
  }
  const { canceled, filePaths } = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts)
  if (canceled || !filePaths?.[0]) return { ok: false, canceled: true }
  const zipPath = filePaths[0]
  const confirmOpts = {
    type: 'question',
    buttons: ['安装并重启', '取消'],
    defaultId: 0,
    cancelId: 1,
    title: '从本地安装包更新',
    message: '将用所选安装包覆盖当前 BongProject 并自动重启？',
    detail: `安装包：${zipPath}\n\n更新在原应用路径完成并自动去除隔离属性（quarantine），不会再触发“恶意软件”拦截，系统权限也不会因换路径/换证书而重置。请确认版本类型一致（个人完整版安装包用于个人完整版）。`
  }
  const confirm = parent ? await dialog.showMessageBox(parent, confirmOpts) : await dialog.showMessageBox(confirmOpts)
  if (confirm.response !== 0) return { ok: false, canceled: true }
  localZipInstallBusy = true
  try {
    return await updateService.installFromZip(zipPath, { sender: parent?.webContents || null })
  } catch (failure) {
    const errOpts = { type: 'error', title: '更新失败', message: '安装包更新失败', detail: String(failure?.message || failure) }
    if (parent) await dialog.showMessageBox(parent, errOpts)
    else await dialog.showMessageBox(errOpts)
    throw failure
  } finally {
    localZipInstallBusy = false
  }
}

function showAbout() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: '关于 BongProject',
    message: 'BongProject',
    detail: `版本 ${app.getVersion()}

本地项目管理工作台：项目、资产索引、工作台、文献库、便签、任务、AI 对话与 PDF/OCR。

Copyright © 2026 Ason's BongBong

数据目录: ${app.getPath('userData')}`
  })
}

function buildAppMenu() {
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: '视图', submenu: [{ role: 'togglefullscreen' }] },
    {
      label: '数据管理',
      submenu: [
        { label: '导出数据…', click: exportDataFlow },
        { label: '导入数据…', click: importDataFlow },
        { type: 'separator' },
        { label: '打开数据目录', click: () => { shell.openPath(app.getPath('userData')) } }
      ]
    },
    {
      label: '帮助',
      submenu: [
        { label: '检查更新…', click: triggerUpdateCheck },
        { label: '从本地安装包更新…', click: () => { installLocalZipFlow().catch(() => {}) } },
        { type: 'separator' },
        { label: 'MCP 配置说明', click: showMcpConfig },
        { type: 'separator' },
        { label: '关于 BongProject', click: showAbout }
      ]
    },
    { role: 'windowMenu' }
  ])
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    handleDeepLinkArgs(argv)
    if (!mainWindow) return createWindow()
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
  app.whenReady().then(async () => {
    database = new DatabaseService(path.join(app.getPath('userData'), 'database.db'))
    backupService = new BackupService({
      userData: app.getPath('userData'),
      dbPath: path.join(app.getPath('userData'), 'database.db'),
      database,
      appVersion: app.getVersion()
    })
    database.watch(() => mainWindow?.webContents.send('project:db-changed'))
    localTasks = new LocalTaskService(database.db, app.getPath('userData'))
    if (submissionTrackingEnabled()) {
      const { SubmissionService } = require('./services/submission-service')
      submissionService = new SubmissionService(database, {
        userData: app.getPath('userData'),
        getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
        onChanged: () => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('submission:changed')
        }
      })
    }
    assetService = new AssetService(database, {
      onSourceScan: payload => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('asset:sourceScan', payload)
      }
    })
    literatureService = new LiteratureService(database, app.getPath('userData'))
    pdfMarkService = new PdfMarkService(database)
    pdfEngine = new PdfEngineService()
    bongmaster = new BongMasterService(process.env.BONGMASTER_DB_PATH || path.join(app.getPath('appData'), 'bongmaster-vue', 'database.db'))
    localNotes = new LocalNotesService(database.db)
    hubNotes = new LocalNotesService(database.db, { hub: true })
    noteImages = new NoteImageService({
      localBaseDir: path.join(app.getPath('userData'), 'note-images'),
      linkedBaseDir: path.join(path.dirname(process.env.BONGMASTER_DB_PATH || path.join(app.getPath('appData'), 'bongmaster-vue', 'database.db')), 'images')
    })
    appleNotes = new AppleNotesService({ imageBaseDir: noteImages.baseDirFor(false) })
    chatService = new ChatService(database, { dataDir: app.getPath('userData'), excludeKimiUsage: chatOpenCodeOnly() })
    browserSettings = new BrowserSettingsService(app.getPath('userData'), { downloadDir: app.getPath('downloads') })
    const importOptions = {
      userData: app.getPath('userData'),
      settings: browserSettings,
      appPath: app.getPath('exe'),
      onState: () => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('browser:import:state', mergedImportState())
      }
    }
    browserImports = {
      chrome: new ChromeImportService({ ...importOptions, browser: 'chrome' }),
      edge: new ChromeImportService({ ...importOptions, browser: 'edge' })
    }
    kimiLive = new KimiLiveService({
      mediaDir: path.join(app.getPath('userData'), 'kimi-media'),
      onEvent: (sessionId, frame) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('kimi:event', { sessionId, frame, source: 'kimi' })
      }
    })
    chatKernelMode = readChatKernelMode()
    opencodeUpdater = new OpenCodeUpdater({ root: path.join(app.getPath('userData'), 'opencode-runtime') })
    const hubLearningSkillsDir = path.join(app.getPath('userData'), 'hub-ai', 'learned', 'skill')
    opencodeKernel = new OpenCodeKernelService({
      profileDir: path.join(app.getPath('userData'), 'opencode-kernel'),
      mediaDir: path.join(app.getPath('userData'), 'opencode-media'),
      projectLearnedSkillsDir: path.join(app.getPath('userData'), 'project-learned-skills'),
      hubSkillsDir: path.join(app.getPath('userData'), 'hub-ai', 'skills'),
      hubLearningSkillsDir,
      resolveBinary: () => opencodeUpdater.binaryPath(),
      mcpServer: {
        command: [app.getPath('exe'), path.join(app.getAppPath(), 'mcp', 'server.js')],
        environment: {
          BONGPROJECT_USER_DATA: app.getPath('userData'),
          ELECTRON_RUN_AS_NODE: '1'
        }
      },
      extraMcpServers: (() => {
        const entry = magicScraperMcpServer(app.getPath('userData'))
        return entry ? { 'magic-scraper': entry } : {}
      })(),
      onEvent: (sessionId, frame) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('kimi:event', { sessionId, frame, source: 'opencode' })
        if (!sessionId && frame?.type === 'session' && frame.turn_ended && frame.session?.id) scheduleOpenCodeSync(frame.session.id)
        texcraftService?.handleKernelEvent?.(sessionId, frame)
        learningService?.handleEvent(sessionId, frame)
      }
    })
    learningService = new LearningService({
      kernel: opencodeKernel,
      hubSkillsDir: hubLearningSkillsDir,
      projectSkillsRoot: path.join(app.getPath('userData'), 'project-learned-skills'),
      projectIdResolver: sessionId => {
        try { return chatService?.projectForSource?.(sessionId) || null } catch { return null }
      },
      onSkillsChanged: () => {
        if (!opencodeKernel?.origin) return
        // 技能文件由 OpenCode watcher 自动重扫；这里只同步会话 skill 权限，避免 location/reload 重启所有 MCP。
        Promise.all([
          opencodeKernel.reapplyProjectSkillPermissions(),
          opencodeKernel.reapplyHubToolsetPermissions?.()
        ]).catch(() => {})
      },
      dataDir: path.join(app.getPath('userData'), 'learning'),
      onEvent: payload => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('learning:event', payload)
      }
    })
    opencodeKernel.sessionProjectLookup = sessionId => {
      try { return chatService?.projectForSource?.(sessionId) || null } catch { return null }
    }
    opencodeKernel.listProjectSessionsProvider = () => {
      try {
        return database.db.prepare("SELECT source_session_id AS id, project_id AS projectId FROM chat_sessions WHERE source = 'opencode' AND COALESCE(is_hub,0) = 0 AND COALESCE(agent_kind, 'main') = 'main' AND source_session_id IS NOT NULL AND source_session_id != '' AND project_id IS NOT NULL AND project_id > 0 LIMIT 1500").all()
      } catch { return [] }
    }
    hubCapabilities = new HubCapabilitiesService({
      kernel: opencodeKernel,
      learningService,
      tokenUsage: projectId => chatService?.tokenUsage?.(projectId) || null,
      userData: app.getPath('userData'),
      home: app.getPath('home')
    })
    opencodeKernel.hubSkillProvider = () => hubCapabilities.skillRuleSets()
    opencodeKernel.hubToolsetProvider = () => hubCapabilities.toolsetRules()
    opencodeKernel.hubPluginPreparer = input => hubCapabilities.preparePluginForPrompt(input)
    // 主页 AI 专属 MCP（hub-tools）：只挂在大总管 workspace 的 mcp.servers，项目会话不会连接、也看不到这些工具。
    const hubMcpChanged = hubCapabilities.ensureHubToolsMcpConfig({
      command: [app.getPath('exe'), path.join(app.getAppPath(), 'mcp', 'hub-server.js')],
      environment: {
        BONGPROJECT_USER_DATA: app.getPath('userData'),
        ELECTRON_RUN_AS_NODE: '1'
      }
    })
    if (hubMcpChanged && opencodeKernel.origin) hubCapabilities.refreshPluginsRuntime().catch(() => {})
    // 内置办公插件（PPT/Word/Excel/PDF）：随安装包携带在 bundled-plugins/office，首次启动落到用户隔离目录并写入大总管插件配置。
    try {
      const officeRes = hubCapabilities.ensureBuiltinOfficePlugins({
        sourceDir: path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'bundled-plugins', 'office'),
        onReady: () => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('hub:changed', { scope: 'hub-tools', domain: 'plugins' })
        }
      })
      if (officeRes.changed && opencodeKernel.origin) hubCapabilities.refreshPluginsRuntime().catch(() => {})
    } catch (error) {
      console.warn('[office-plugins] 内置办公插件初始化跳过：', error?.message || error)
    }
    setTimeout(() => {
      try {
        const learnedResult = hubCapabilities.importHermesLearnedSkills({ force: false })
        if (learnedResult.added || learnedResult.moved || learnedResult.updated) console.log(`[hub-ai] 已导入 Hermes 学习技能到大总管：新增 ${learnedResult.added}、移动 ${learnedResult.moved}、更新 ${learnedResult.updated}（库内共 ${learnedResult.totalFound} 个）`)
        const result = hubCapabilities.importHermesSkills({ force: false })
        if (result.added || result.updated) console.log(`[hub-ai] 已从 Hermes 导入大总管技能：新增 ${result.added}、更新 ${result.updated}（库内共 ${result.totalFound} 个）`)
      } catch (error) {
        console.warn('[hub-ai] Hermes 技能自动导入跳过：', error?.message || error)
      }
    }, 5000).unref()
    // OpenCode 的 npm 安装器忽略 postinstall：启动后补跑一次从未执行过的插件安装脚本并刷新插件技能白名单。
    setTimeout(() => {
      Promise.resolve(hubCapabilities.repairPluginsOnStartup?.())
        .catch(error => console.warn('[hub-ai] 插件安装脚本补跑跳过：', error?.message || error))
    }, 10000).unref()
    setTimeout(() => {
      Promise.resolve(opencodeKernel?.reapplyProjectSkillPermissions?.())
        .catch(error => console.warn('[project-skills] 项目专属技能权限同步跳过：', error?.message || error))
    }, 16000).unref()
    // 已有主页会话同步最新 bongproject-hub-context（修正提醒/日历工具指引，只写指令条目不触发回合）。
    setTimeout(() => {
      Promise.resolve().then(async () => {
        if (!opencodeKernel || !database?.db) return
        await opencodeKernel.ensureStarted()
        const rows = database.db.prepare("SELECT source_session_id FROM chat_sessions WHERE COALESCE(is_hub, 0) = 1 AND source = 'opencode' LIMIT 200").all()
        const text = hubContextInstructionText()
        for (const row of rows) {
          if (row?.source_session_id) await opencodeKernel.setInstructionEntry(row.source_session_id, 'bongproject-hub-context', text).catch(() => {})
        }
      }).catch(() => {})
    }, 12000).unref()
    codexImportService = new CodexImportService({
      chatService,
      kernel: opencodeKernel,
      opencodeDbPath: path.join(app.getPath('userData'), 'opencode-kernel', 'data', 'opencode', 'opencode.db'),
      resolveProjectRoots: projectId => projectDirectoryRoots(projectId),
      emit: payload => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('codex:import:progress', payload)
      }
    })
    assetFrecency = new FrecencyService({ dataDir: app.getPath('userData') })
    assetSearch = new DbWorkerService({
      workerPath: path.join(__dirname, 'services', 'asset-search-worker.js'),
      dbPath: path.join(app.getPath('userData'), 'database.db'),
      keyOf: payload => `asset:${payload.projectId}`
    })
    chatSearch = new DbWorkerService({
      workerPath: path.join(__dirname, 'services', 'chat-search-worker.js'),
      dbPath: path.join(app.getPath('userData'), 'database.db'),
      keyOf: payload => `chat:${payload.projectId}`
    })
    assetWatch = new AssetWatchService({
      onBatch: async payload => {
        try { await assetService.refreshDirectory(payload.projectId, payload.sourceId, payload.relativePath) } catch { /* 刷新失败时下次事件会重试 */ }
        try {
          if (payload.sender && !payload.sender.isDestroyed?.()) {
            payload.sender.send('asset:watchEvent', { projectId: payload.projectId, sourceId: payload.sourceId, path: payload.relativePath, rescan: payload.rescan, names: payload.names })
          }
        } catch { /* window closed while refreshing */ }
      }
    })
    activityService = new ActivityService(database, bongmaster)
    quotaSettings = new QuotaSettingsStore({ dataDir: app.getPath('userData') })
    quotaService = new QuotaService({ dataDir: app.getPath('userData'), database: database.db })
    paperWatch = new PaperWatchService({
      databasePath: path.join(app.getPath('userData'), 'database.db'),
      legacyDbPath: path.join(app.getPath('appData'), 'com.rrwatch.desktop', 'rrwatch.sqlite'),
      windowGetter: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
      onEvent: payload => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('paper-watch:event', payload)
      },
      onNotify: ({ title, body }) => {
        try {
          if (Notification.isSupported()) new Notification({ title, body }).show()
        } catch { /* 通知失败不影响后台任务 */ }
      }
    })
    plannerHub = new PlannerHubService(database, {
      bongmaster: null,
      localTasks,
      userData: app.getPath('userData'),
      dialog,
      shell,
      getWindow: () => mainWindow,
      onChange: scope => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('hub:changed', { scope })
      }
    })
    // 首次启动从 BongMaster 库「只读」拷贝一次历史便签/任务/提醒/日历/习惯/工时到本地表；之后彻底断开 BongMaster，不再同步。
    try {
      const migrator = new PlannerHubService(database, {
        bongmaster,
        localTasks,
        userData: app.getPath('userData'),
        onChange: () => {}
      })
      const migrated = migrator.migrateLocalFromBongMasterOnce({ localNotes })
      migrator.bongmaster = null
      if (!migrated.skipped) console.log('[hub] BongMaster 历史数据已一次性迁入本地库:', JSON.stringify(migrated))
    } catch (err) {
      console.warn('[hub] BongMaster 一次性本地迁移跳过:', err?.message || err)
    }
    try { bongmaster.close() } catch { /* 关闭句柄失败不影响本地库运行 */ }
    setupHandlers()
    try {
      browserBridge = await listenForBrowserOpens(app.getPath('userData'), async ({ url, projectId }) => {
        if (!mainWindow || mainWindow.isDestroyed()) return false
        const targetUrl = normalizeExternalUrl(url)
        if (new URL(targetUrl).protocol === 'mailto:') return false
        const id = Number(projectId ?? activeBrowserProjectId)
        if (!Number.isSafeInteger(id) || id <= 0) return false
        database.getProject(id)
        mainWindow.webContents.send('browser:open', { projectId: id, url: targetUrl })
        return true
      })
    } catch { browserBridge = null }
    try {
      pdfEditBridge = await listenForPdfEditRequests(app.getPath('userData'), async ({ projectId, ref }) => {
        if (!mainWindow || mainWindow.isDestroyed()) return { delivered: false, error: 'BongProject 窗口未运行' }
        const id = Number(projectId)
        if (!Number.isSafeInteger(id) || id <= 0) throw new Error('无效的项目 ID')
        database.getProject(id)
        if (!ref || !['asset', 'literature'].includes(ref.type)) throw new Error('无效的 PDF 引用')
        const file = ref.type === 'asset'
          ? await assetService.resolveAsset(id, ref.assetId)
          : await literatureService.resolveAttachment(id, ref.itemId, ref.attachmentId)
        if (path.extname(file.path).toLowerCase() !== '.pdf') throw new Error('该引用不是 PDF 文件')
        focusMainWindow()
        mainWindow.webContents.send('pdf-editor:open', { projectId: id, ref, name: file.name })
        return { delivered: true, name: file.name }
      })
    } catch { pdfEditBridge = null }
    try {
      const { listenForHubBridge } = require('./services/hub-bridge-service')
      const { createHubBridgeHandler } = require('./services/hub-mcp-actions')
      hubBridge = await listenForHubBridge(app.getPath('userData'), createHubBridgeHandler({
        getHubCapabilities: () => hubCapabilities,
        getLearning: () => learningService,
        getPlannerHub: () => plannerHub,
        getHubNotes: () => hubNotes,
        emitChange: domain => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('hub:changed', { scope: 'hub-tools', domain })
        }
      }))
    } catch { hubBridge = null }
    try {
      texcraftBridge = await listenForTexcraftRequests(app.getPath('userData'), async request => {
        if (!texcraftService) return { ok: false, error: 'BongProject 窗口未运行' }
        return texcraftService.bridgeCall(request)
      })
    } catch { texcraftBridge = null }
    Menu.setApplicationMenu(buildAppMenu())
    const windowListHelper = [
      app.isPackaged ? path.join(process.resourcesPath, 'screenshot-helper', 'window-list') : '',
      path.join(app.getAppPath(), 'vendor', 'screenshot-helper', 'window-list')
    ].find(candidate => candidate && fs.existsSync(candidate)) || ''
    screenshotService = new ScreenshotService({
      getMainWindow: () => mainWindow,
      helperPath: windowListHelper,
      getProjectWorkspace: projectId => {
        try { return database.getWorkspace(projectId) } catch { return null }
      }
    })
    screenshotService.install()
    registerScreenshotShortcut()
    createWindow()
    createTray()
    startUpdateWatcher()
    setTimeout(function backfillAssetPinyin() {
      try {
        if (database.backfillAssetPinyin(1000) > 0) setTimeout(backfillAssetPinyin, 60)
      } catch { /* 拼音回填失败不影响使用 */ }
    }, 3000)
    literatureService.migrateLibrary().catch(error => console.error('[literature] 迁移文献副本失败:', error))
    chatService.onIndexChange(result => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('chat:index', result)
      updateDockMenu()
    })
    if (!chatOpenCodeOnly()) chatService.startWatching()
    updateDockMenu()
    app.on('activate', () => { if (!mainWindow) createWindow(); else if (!mainWindow.isVisible()) mainWindow.show() })
  }).catch(error => {
    dialog.showErrorBox('BongProject 无法启动', error.message)
    app.quit()
  })
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
let kimiQuitPending = false
function askKeepKimiKernel() {
  const options = {
    type: 'question',
    buttons: ['保留', '关闭 Kimi Code'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: '退出 BongProject',
    message: '退出时关闭 Kimi Code kernel？',
    detail: '保留：会话在后台继续跑，下次打开 BongProject 会直接接管这个 kernel。\n关闭：结束当前所有正在运行的对话。'
  }
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  const choice = win ? dialog.showMessageBoxSync(win, options) : dialog.showMessageBoxSync(options)
  return choice === 0
}
app.on('will-quit', event => {
  globalShortcut.unregister(SCREENSHOT_SHORTCUT)
  screenshotService?.dispose()
  workbenchWatch.dispose()
  learningService?.dispose()
  assetWatch?.dispose()
  assetSearch?.dispose()
  chatSearch?.dispose()
  assetFrecency?.dispose()
  if (!kimiQuitPending && kimiLive?.serverChild && kimiLive.serverChild.exitCode === null) {
    kimiQuitPending = true
    event.preventDefault()
    const child = kimiLive.serverChild
    if (askKeepKimiKernel()) {
      // 保留：把 kernel 从 App 生命周期里摘出去，下次启动 discover() 会接管
      try { child.removeAllListeners('exit') } catch { /* ignore */ }
      try { child.unref() } catch { /* ignore */ }
      kimiLive.serverChild = null
      kimiLive.serverInstance = null
      kimiLive.serverToken = ''
      app.quit()
      return
    }
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      try { child.kill('SIGKILL') } catch { /* 已经退出 */ }
      app.quit()
    }
    child.once('exit', finish)
    setTimeout(finish, 1500)
    kimiLive.stopLocalServer()
    return
  }
  tray?.destroy()
  tray = null
  navFloat?.destroy()
  navFloat = null
  Object.values(browserImports).forEach(service => service.dispose())
  browserImports = {}
  browserBridge?.close()
  pdfEditBridge?.close()
  hubBridge?.close()
  texcraftBridge?.close()
  browserService?.dispose()
  papilotService?.dispose()
  papilotService = null
  texcraftService?.dispose()
  texcraftService = null
  chatService?.stopWatching()
  kimiLive?.dispose()
  opencodeKernel?.dispose()
  paperWatch?.dispose()
  submissionService?.dispose()
  pdfEngine?.stop()
  database?.db.close()
})
