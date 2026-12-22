// Screen-area capture (ported from macshot's "Capture Area" flow):
// freeze all displays -> full-screen overlay per display -> drag/window/full-screen
// selection -> clipboard + PNG file.
const { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, screen, shell, systemPreferences } = require('electron')
const { execFile, spawn } = require('node:child_process')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const OVERLAY_HTML = path.join(__dirname, '..', 'screenshot.html')
const OVERLAY_PRELOAD = path.join(__dirname, '..', 'screenshot-preload.js')
const FRONT_APP_SCRIPT = path.join(__dirname, '..', 'screenshot-frontapp.jxa.js')

// 通过 JXA 读取/恢复最前面应用：不弹权限框、不激活本应用。
function runFrontAppHelper(payload) {
  return new Promise(resolve => {
    try {
      const script = fs.readFileSync(FRONT_APP_SCRIPT, 'utf8')
      const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-', JSON.stringify(payload || {})], { stdio: ['pipe', 'pipe', 'ignore'] })
      let out = ''
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, 2500)
      child.stdout.on('data', chunk => { out += String(chunk) })
      child.on('error', () => { clearTimeout(timer); resolve(null) })
      child.on('close', code => {
        clearTimeout(timer)
        if (code !== 0) return resolve(null)
        try { resolve(JSON.parse(String(out || '').trim() || 'null')) } catch { resolve(null) }
      })
      child.stdin.on('error', () => {})
      child.stdin.end(script)
    } catch { resolve(null) }
  })
}

function normalizeRect(rect) {
  if (!rect) return null
  let x = Number(rect.x)
  let y = Number(rect.y)
  let width = Number(rect.width)
  let height = Number(rect.height)
  if (![x, y, width, height].every(Number.isFinite)) return null
  if (width < 0) { x += width; width = -width }
  if (height < 0) { y += height; height = -height }
  return { x, y, width, height }
}

function intersection(a, b) {
  if (!a || !b) return null
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.width, b.x + b.width)
  const y2 = Math.min(a.y + a.height, b.y + b.height)
  if (x2 <= x || y2 <= y) return null
  return { x, y, width: x2 - x, height: y2 - y }
}

function contains(outer, inner) {
  if (!outer || !inner) return false
  return inner.x >= outer.x - 0.01 && inner.y >= outer.y - 0.01 &&
    inner.x + inner.width <= outer.x + outer.width + 0.01 &&
    inner.y + inner.height <= outer.y + outer.height + 0.01
}

function unionBounds(boundsList) {
  const list = boundsList.filter(Boolean)
  if (!list.length) return { x: 0, y: 0, width: 1, height: 1 }
  const x = Math.min(...list.map(item => item.x))
  const y = Math.min(...list.map(item => item.y))
  const x2 = Math.max(...list.map(item => item.x + item.width))
  const y2 = Math.max(...list.map(item => item.y + item.height))
  return { x, y, width: x2 - x, height: y2 - y }
}

function fileStamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

class ScreenshotService {
  constructor(options = {}) {
    this.getMainWindow = typeof options.getMainWindow === 'function' ? options.getMainWindow : () => null
    this.getProjectWorkspace = typeof options.getProjectWorkspace === 'function' ? options.getProjectWorkspace : () => null
    this.helperPath = String(options.helperPath || '')
    this.session = null
    this.starting = null
    this.pendingSave = null
    this.installed = false
  }

  install() {
    if (this.installed) return
    this.installed = true
    ipcMain.on('screenshot:loaded', event => this.onOverlayLoaded(event))
    ipcMain.on('screenshot:shown', event => this.onOverlayShown(event))
    ipcMain.on('screenshot:focus', event => this.onOverlayFocus(event))
    ipcMain.on('screenshot:syncSelection', (event, selection) => this.onSelectionSync(event, selection))
    ipcMain.on('screenshot:confirm', (event, selection) => { this.onConfirm(event, selection).catch(() => {}) })
    ipcMain.on('screenshot:cancel', () => this.cancel())
    ipcMain.on('screenshot:composed', (event, bytes) => this.onComposed(event, bytes))
    ipcMain.on('screenshot:final', (event, payload) => this.onFinal(event, payload))
    ipcMain.on('screenshot:saveResult', (event, payload) => this.onSaveResult(event, payload))
  }

  dispose() {
    if (this.pendingSave) {
      const pending = this.pendingSave
      this.pendingSave = null
      try { pending.resolve('') } catch { /* ignore */ }
    }
    this.endSession()
  }

  start(options = {}) {
    if (this.pendingSave) return Promise.resolve({ ok: false, error: '请先完成当前截图的保存' })
    if (this.session) {
      this.focusOverlay()
      return Promise.resolve({ ok: true })
    }
    if (this.starting) return this.starting
    this.starting = this.begin(options).finally(() => { this.starting = null })
    return this.starting
  }

  async begin(options = {}) {
    if (process.platform !== 'darwin' || !desktopCapturer) {
      return { ok: false, error: '屏幕截图仅支持 macOS' }
    }
    const statusBefore = this.screenPermissionStatus()
    if (statusBefore === 'denied' || statusBefore === 'restricted') return this.blockedByPermission()

    const displays = screen.getAllDisplays()
    if (!displays.length) return { ok: false, error: '没有可用显示器' }
    const cursor = screen.getCursorScreenPoint()
    // 触发来源由调用方明确传入：主窗口按钮触发的截图 (fromApp: true) 始终按应用内截图处理，
    // 结束后把主窗口重新聚焦；托盘/菜单触发 (fromApp 未传) 保持后台行为：不唤出本应用，
    // 交互结束后还原之前的前台应用。不要用 BrowserWindow.getFocusedWindow() 猜测来源：
    // 焦点可能落在遮罩/子窗口或处于切换瞬间，会误判成托盘触发而把其他窗口留在前面。
    const appWasActive = options.fromApp === true
    const projectId = Number(options.projectId) > 0 ? Number(options.projectId) : 0
    const session = { shots: [], windows: [], focusShot: null, composePending: null, closing: false, capture: null, captureDone: false, focusRequested: false, appWasActive, activated: false, prevFrontPromise: null, projectId, hiddenMainWindow: false }
    if (!appWasActive) session.prevFrontPromise = runFrontAppHelper({ action: 'front' })
    this.session = session

    for (const display of displays) {
      const bounds = display.bounds
      const scale = Number(display.scaleFactor) || 1
      session.shots.push({
        display,
        bounds,
        scale,
        pixelWidth: Math.max(1, Math.round(bounds.width * scale)),
        pixelHeight: Math.max(1, Math.round(bounds.height * scale)),
        image: null,
        png: null,
        win: null,
        loaded: false,
        shown: false,
        frameReady: false
      })
    }
    session.focusShot = session.shots.find(shot => {
      const b = shot.bounds
      return cursor.x >= b.x && cursor.x < b.x + b.width && cursor.y >= b.y && cursor.y < b.y + b.height
    }) || session.shots[0]

    // 隐藏窗口截图：抓屏前先收起主窗口（连带其子窗口），等一帧让桌面过渡动画结束，
    // 这样冻结的屏幕上不会出现 BongProject 窗口；结束时由 finishSession 重新显示主窗口。
    if (options.hideMainWindow === true) {
      const mainWin = this.getMainWindow()
      if (mainWin && !mainWin.isDestroyed() && mainWin.isVisible()) {
        try {
          mainWin.hide()
          session.hiddenMainWindow = true
        } catch { /* 隐藏失败时仍按普通方式截图 */ }
      }
      if (session.hiddenMainWindow) {
        await new Promise(resolve => setTimeout(resolve, 220))
        if (this.session !== session) return { ok: false, error: '已取消' }
      }
    }

    // 先发起冻结屏幕的抓取，再建遮罩窗口：抓到的画面里不会出现遮罩，窗口也能并行创建。
    // 抓取途中的遮罩只能无焦点显示（showInactive），等帧到齐后再聚焦：抓取进行中若让遮罩
    // 窗口成为焦点窗口，macOS 的屏幕缩略图会漏掉本应用自己的主窗口（主页面像被隐藏）。
    session.capture = this.captureFrames(session).then(count => {
      if (this.session !== session) return count
      if (!count && !session.shots.some(shot => shot.frameReady)) {
        this.endSession()
        this.focusMainWindow()
        this.blockedByPermission().catch(() => {})
        return count
      }
      // 抓取完成后才开启内容保护：提前开启会让 desktopCapturer 拿到空画面
      for (const shot of session.shots) {
        try { if (shot.win && !shot.win.isDestroyed()) shot.win.setContentProtection(true) } catch { /* ignore */ }
      }
      session.captureDone = true
      for (const shot of session.shots) {
        if (shot.loaded || shot.shown) this.revealOverlay(session, shot)
      }
      if (session.focusRequested && session.focusShot && session.focusShot.win && !session.focusShot.win.isDestroyed()) {
        if (!session.appWasActive) session.activated = true
        try { session.focusShot.win.focus() } catch { /* ignore */ }
      }
      return count
    }).catch(() => 0)

    for (const shot of session.shots) {
      const bounds = shot.bounds
      const win = new BrowserWindow({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: false,
        roundedCorners: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        enableLargerThanScreen: true,
        acceptFirstMouse: true,
        show: false,
        webPreferences: {
          preload: OVERLAY_PRELOAD,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          backgroundThrottling: false
        }
      })
      shot.win = win
      try { win.setBounds(bounds, false) } catch { /* 使用构造时的边界 */ }
      try { win.setAlwaysOnTop(true, 'screen-saver', 1) } catch { win.setAlwaysOnTop(true, 'screen-saver') }
      // skipTransformProcessType 必须开启：macOS 上带 visibleOnFullScreen 的 setVisibleOnAllWorkspaces
      // 默认会把整个进程转换成 accessory (UIElement) 激活策略，Dock 图标随即显示「未运行」，
      // 主窗口也失去激活/焦点，截图结束后无法回到主界面。
      try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }) } catch { /* 较旧系统忽略 */ }
      win.on('closed', () => {
        if (this.session === session && !session.closing) this.cancel()
      })
      win.loadFile(OVERLAY_HTML).catch(() => {})
    }

    this.listWindows().then(windows => {
      if (this.session !== session) return
      const ownPid = process.pid
      const ownName = String(app.getName() || 'BongProject')
      session.windows = windows
        .filter(item => Number(item.pid) !== ownPid && String(item.owner || '') !== ownName)
        .filter(item => item.width >= 40 && item.height >= 40)
      const payload = { windows: this.wireWindows(session.windows) }
      for (const shot of session.shots) this.sendToOverlay(shot, 'screenshot:windows', payload)
    }).catch(() => {})

    return { ok: true }
  }

  wireWindows(windows) {
    return (windows || []).map(item => ({
      windowId: item.windowId,
      owner: String(item.owner || ''),
      name: String(item.name || ''),
      x: Number(item.x) || 0,
      y: Number(item.y) || 0,
      width: Number(item.width) || 0,
      height: Number(item.height) || 0
    }))
  }

  sendToOverlay(shot, channel, payload) {
    if (!shot || !shot.loaded || !shot.win || shot.win.isDestroyed()) return
    try { shot.win.webContents.send(channel, payload) } catch { /* 窗口正在关闭 */ }
  }

  sendFrame(shot) {
    if (!shot || !shot.frameReady) return
    this.sendToOverlay(shot, 'screenshot:frame', { png: shot.png, pixelWidth: shot.pixelWidth, pixelHeight: shot.pixelHeight })
  }

  screenPermissionStatus() {
    if (typeof systemPreferences.getMediaAccessStatus !== 'function') return 'granted'
    try { return systemPreferences.getMediaAccessStatus('screen') } catch { return 'granted' }
  }

  async blockedByPermission() {
    const win = this.getMainWindow()
    const result = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
      type: 'info',
      message: '需要「屏幕录制」权限才能截图',
      detail: '请在 系统设置 → 隐私与安全性 → 屏幕录制 中允许 BongProject，然后重试。首次授权后可能需要重新打开应用。',
      buttons: ['打开系统设置', '取消'],
      defaultId: 0,
      cancelId: 1
    })
    if (result.response === 0) {
      shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture').catch(() => {})
    }
    return { ok: false, error: '需要屏幕录制权限，请在系统设置中允许 BongProject', permission: true }
  }

  listWindows() {
    if (!this.helperPath || !fs.existsSync(this.helperPath)) return Promise.resolve([])
    return new Promise(resolve => {
      execFile(this.helperPath, [], { timeout: 1500, windowsHide: true }, (error, stdout) => {
        if (error) return resolve([])
        try {
          const list = JSON.parse(String(stdout || '[]'))
          resolve(Array.isArray(list) ? list : [])
        } catch {
          resolve([])
        }
      })
    })
  }

  async grabScreenSources(size) {
    let sources = []
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size, fetchWindowIcons: false })
      } catch {
        sources = []
      }
      if (Array.isArray(sources) && sources.some(item => item.thumbnail && !item.thumbnail.isEmpty())) return sources
      await new Promise(resolve => setTimeout(resolve, 120))
    }
    return Array.isArray(sources) ? sources : []
  }

  async captureFrames(session) {
    let count = 0
    for (let index = 0; index < session.shots.length; index += 1) {
      const shot = session.shots[index]
      if (this.session !== session) return count
      const sources = await this.grabScreenSources({ width: shot.pixelWidth, height: shot.pixelHeight })
      if (this.session !== session) return count
      const source = sources.find(item => String(item.display_id || '') === String(shot.display.id)) || sources[index] || sources[0]
      const thumbnail = source?.thumbnail
      if (!thumbnail || thumbnail.isEmpty()) continue
      const size = thumbnail.getSize()
      if (!size.width || !size.height) continue
      const png = thumbnail.toPNG()
      if (!png || !png.length) continue
      shot.image = thumbnail
      shot.png = png
      shot.pixelWidth = size.width
      shot.pixelHeight = size.height
      shot.frameReady = true
      count += 1
      this.sendFrame(shot)
    }
    return count
  }

  shotForSender(sender) {
    if (!this.session || !sender) return null
    return this.session.shots.find(shot => shot.win && !shot.win.isDestroyed() && shot.win.webContents === sender) || null
  }

  onOverlayLoaded(event) {
    const shot = this.shotForSender(event.sender)
    if (!shot || !this.session) return
    const session = this.session
    shot.loaded = true
    event.sender.send('screenshot:init', {
      selfId: event.sender.id,
      display: { id: shot.display.id, bounds: shot.bounds, scaleFactor: shot.scale },
      displays: session.shots.map(item => ({ id: item.display.id, bounds: item.bounds, scaleFactor: item.scale })),
      pixelWidth: shot.pixelWidth,
      pixelHeight: shot.pixelHeight,
      windows: this.wireWindows(session.windows)
    })
    if (shot.frameReady) this.sendFrame(shot)
  }

  onOverlayShown(event) {
    const shot = this.shotForSender(event.sender)
    if (!shot || !this.session || shot.win.isDestroyed()) return
    const session = this.session
    shot.shown = true
    // 冻结帧抓取完成前不显示任何遮罩窗口（连 showInactive 也不调用）：遮罩覆盖在主窗口上方时
    // desktopCapturer 会把本应用主窗口从缩略图里漏掉/拍到旧帧，用户就会看到主页面消失或
    // 其他窗口跑到前面。等帧到齐后由 revealOverlay 一次性显示。
    if (!session.captureDone) return
    this.revealOverlay(session, shot)
  }

  revealOverlay(session, shot) {
    if (!session || !shot || !shot.win || shot.win.isDestroyed() || session.closing) return
    if (session.appWasActive && session.focusShot === shot) {
      try { shot.win.show(); shot.win.focus(); shot.win.moveTop() } catch { /* ignore */ }
      return
    }
    try {
      if (!shot.win.isVisible()) shot.win.showInactive()
      shot.win.moveTop()
    } catch { /* ignore */ }
  }

  onOverlayFocus(event) {
    const shot = this.shotForSender(event.sender)
    if (!shot || !this.session || shot.win.isDestroyed()) return
    const session = this.session
    session.focusShot = shot
    if (!session.captureDone) {
      session.focusRequested = true
      return
    }
    if (!session.appWasActive) session.activated = true
    try { shot.win.focus() } catch { /* ignore */ }
  }

  onSelectionSync(event, selection) {
    const shot = this.shotForSender(event.sender)
    if (!shot || !this.session) return
    const rect = selection ? normalizeRect(selection) : null
    for (const other of this.session.shots) {
      if (other === shot || !other.win || other.win.isDestroyed()) continue
      other.win.webContents.send('screenshot:sync', { selection: rect, ownerId: event.sender.id })
    }
  }

  focusOverlay() {
    const session = this.session
    if (!session) return
    if (!session.captureDone) {
      session.focusRequested = true
      return
    }
    const target = (session.focusShot && session.focusShot.win && !session.focusShot.win.isDestroyed()) ? session.focusShot.win : session.shots.find(shot => shot.win && !shot.win.isDestroyed())?.win
    if (!target) return
    if (session.appWasActive) {
      try { target.show(); target.focus(); target.moveTop() } catch { /* ignore */ }
    } else {
      try { target.showInactive(); target.moveTop() } catch { /* ignore */ }
    }
  }

  async onConfirm(event, rawSelection) {
    const shot = this.shotForSender(event.sender)
    if (!shot || !this.session || this.session.composePending) return
    if (this.session.capture) { try { await this.session.capture } catch { /* handled by capture task */ } }
    if (!this.session || this.session.composePending || this.shotForSender(event.sender) !== shot || !shot.image) return
    const sel = normalizeRect(rawSelection)
    if (!sel || sel.width < 1 || sel.height < 1) return
    const union = unionBounds(this.session.shots.map(item => item.bounds))
    const clamped = intersection(sel, union)
    if (!clamped || clamped.width < 1 || clamped.height < 1) return

    const overlapping = this.session.shots
      .map(item => ({ shot: item, inter: intersection(item.bounds, clamped) }))
      .filter(entry => entry.inter && entry.inter.width > 0 && entry.inter.height > 0)
    if (!overlapping.length) return

    if (overlapping.length === 1) {
      const image = this.cropShot(overlapping[0].shot, overlapping[0].inter)
      await this.deliver(image)
      return
    }

    const outScale = Number(shot.pixelWidth) / Math.max(1, Number(shot.bounds.width)) || 1
    const outWidth = Math.max(1, Math.round(clamped.width * outScale))
    const outHeight = Math.max(1, Math.round(clamped.height * outScale))
    const parts = []
    for (const { shot: item, inter } of overlapping) {
      const crop = this.cropShot(item, inter)
      parts.push({
        dataUrl: `data:image/png;base64,${crop.toPNG().toString('base64')}`,
        x: Math.round((inter.x - clamped.x) * outScale),
        y: Math.round((inter.y - clamped.y) * outScale),
        width: Math.max(1, Math.round(inter.width * outScale)),
        height: Math.max(1, Math.round(inter.height * outScale))
      })
    }
    try {
      const image = await this.composeOnOverlay(shot, { width: outWidth, height: outHeight, parts })
      await this.deliver(image)
    } catch (error) {
      this.finishSession(this.session, { notify: { ok: false, error: String(error?.message || '截图合成失败') } })
    }
  }

  cropShot(shot, inter) {
    const sx = Math.round((inter.x - shot.bounds.x) * shot.pixelWidth / shot.bounds.width)
    const sy = Math.round((inter.y - shot.bounds.y) * shot.pixelHeight / shot.bounds.height)
    const ex = Math.round((inter.x + inter.width - shot.bounds.x) * shot.pixelWidth / shot.bounds.width)
    const ey = Math.round((inter.y + inter.height - shot.bounds.y) * shot.pixelHeight / shot.bounds.height)
    const x = Math.max(0, Math.min(shot.pixelWidth - 1, sx))
    const y = Math.max(0, Math.min(shot.pixelHeight - 1, sy))
    const width = Math.max(1, Math.min(shot.pixelWidth - x, ex - sx))
    const height = Math.max(1, Math.min(shot.pixelHeight - y, ey - sy))
    return shot.image.crop({ x, y, width, height })
  }

  composeOnOverlay(shot, payload) {
    const session = this.session
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (session.composePending?.timer === timer) session.composePending = null
        reject(new Error('截图合成超时'))
      }, 8000)
      session.composePending = { resolve, reject, timer, shot }
      shot.win.webContents.send('screenshot:compose', payload)
    })
  }

  onComposed(event, bytes) {
    const session = this.session
    if (!session || !session.composePending) return
    const shot = this.shotForSender(event.sender)
    if (!shot || shot !== session.composePending.shot) return
    const pending = session.composePending
    session.composePending = null
    clearTimeout(pending.timer)
    try {
      const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || [])
      if (!buffer.length) throw new Error('截图数据为空')
      const image = nativeImage.createFromBuffer(buffer)
      if (image.isEmpty()) throw new Error('截图数据无效')
      pending.resolve(image)
    } catch (error) {
      pending.reject(error)
    }
  }

  onFinal(event, payload) {
    const shot = this.shotForSender(event.sender)
    const session = this.session
    if (!shot || !session || session.closing) return
    const raw = payload && payload.bytes
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || [])
    if (!buffer.length) return
    const image = nativeImage.createFromBuffer(buffer)
    if (!image || image.isEmpty()) return
    const requested = String(payload?.action || '')
    const action = requested === 'copy' || requested === 'save' ? requested : 'both'
    this.deliver(image, action).catch(() => {
      this.finishSession(session, { notify: { ok: false, error: '保存截图失败' } })
    })
  }

  async deliver(image, action = 'both') {
    const session = this.session
    if (!session) return
    if (!image || image.isEmpty()) {
      await this.finishSession(session)
      return
    }
    const png = image.toPNG()
    const size = image.getSize()
    if (action === 'copy' || action === 'both') {
      try { clipboard.writeImage(image) } catch { /* 剪贴板不可用时仍尝试保存文件 */ }
    }
    if (action !== 'save' && action !== 'both') {
      await this.finishSession(session, { notify: { ok: true, action: 'copy', width: size.width, height: size.height } })
      return
    }
    // 遮罩窗口是 screen-saver 层级：先收起遮罩再让用户选择保存位置，否则保存界面被遮住、看起来像卡死。
    // 保存位置由用户决定：在主窗口弹出内部工作台风格的保存弹窗；按项目记忆上次保存的文件夹
    // （第一次默认当前项目的目录）。主窗口不可用时退回系统保存面板。
    session.finishing = true
    this.teardown(session)
    if (!session.appWasActive) session.activated = true
    let savedPath = ''
    let saveFailed = false
    let target = ''
    try {
      target = await this.requestSaveTarget(session, size)
    } catch { target = '' }
    if (target) {
      try {
        await fsp.mkdir(path.dirname(target), { recursive: true })
        await fsp.writeFile(target, png)
        savedPath = target
        this.rememberSaveDir(path.dirname(target), session.projectId)
      } catch { saveFailed = true }
    }
    if (action === 'save' && !savedPath) {
      await this.finishSession(session, saveFailed ? { notify: { ok: false, error: '无法保存截图文件' } } : {})
      return
    }
    const notify = savedPath
      ? { ok: true, action: 'save', width: size.width, height: size.height, path: savedPath }
      : { ok: true, action: 'copy', width: size.width, height: size.height }
    await this.finishSession(session, { notify })
  }

  settingsFilePath() {
    return path.join(app.getPath('userData'), 'screenshot-settings.json')
  }

  readSettings() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.settingsFilePath(), 'utf8'))
      return raw && typeof raw === 'object' ? raw : {}
    } catch { return {} }
  }

  isDirectory(candidate) {
    if (!candidate) return false
    try { return fs.statSync(candidate).isDirectory() } catch { return false }
  }

  rememberedSaveDir(projectId = 0) {
    const data = this.readSettings()
    const projectDirs = data.projectDirs && typeof data.projectDirs === 'object' ? data.projectDirs : {}
    // 每个项目各自记忆：有项目 ID 时只认这个项目自己的目录，不能退回到别的项目写下的全局目录。
    const dir = projectId ? projectDirs[String(projectId)] : data.saveDir
    return this.isDirectory(dir) ? dir : ''
  }

  rememberSaveDir(dir, projectId = 0) {
    const data = this.readSettings()
    data.saveDir = dir
    if (projectId) {
      const projectDirs = data.projectDirs && typeof data.projectDirs === 'object' ? data.projectDirs : {}
      projectDirs[String(projectId)] = dir
      data.projectDirs = projectDirs
    }
    try { fs.writeFileSync(this.settingsFilePath(), JSON.stringify(data)) } catch { /* ignore */ }
  }

  savePlaces(projectId) {
    const places = []
    const workspace = projectId && typeof this.getProjectWorkspace === 'function' ? this.getProjectWorkspace(projectId) : null
    for (const source of (workspace?.sources || [])) {
      if (source?.kind !== 'directory' || !this.isDirectory(source.path)) continue
      places.push({ label: String(source.name || path.basename(source.path)), path: source.path, kind: 'project' })
    }
    const add = (label, key) => {
      try {
        const value = app.getPath(key)
        if (this.isDirectory(value)) places.push({ label, path: value, kind: 'common' })
      } catch { /* 系统目录不可用 */ }
    }
    add('主目录', 'home')
    add('图片', 'pictures')
    add('桌面', 'desktop')
    add('下载', 'downloads')
    add('文稿', 'documents')
    return places
  }

  defaultSaveDir() {
    try {
      const pictures = app.getPath('pictures')
      const preferred = path.join(pictures, 'BongProject Screenshots')
      if (this.isDirectory(preferred)) return preferred
      if (this.isDirectory(pictures)) return pictures
    } catch { /* ignore */ }
    try { return app.getPath('downloads') } catch { return app.getPath('home') }
  }

  resolveSaveStartDir(projectId, places) {
    if (projectId) {
      // 项目内截图：该项目记住的目录 → 项目自己的目录 → 默认截图目录；不借用其他项目的记忆。
      const remembered = this.rememberedSaveDir(projectId)
      if (remembered) return remembered
      const projectPlace = places.find(place => place.kind === 'project')
      if (projectPlace) return projectPlace.path
      return this.defaultSaveDir()
    }
    // 托盘/无项目上下文：沿用上次保存目录。
    return this.rememberedSaveDir(0) || this.defaultSaveDir()
  }

  buildSaveRequest(session, size) {
    const projectId = Number(session.projectId) > 0 ? Number(session.projectId) : 0
    const places = this.savePlaces(projectId)
    return {
      id: `shot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      defaultName: `screenshot-${fileStamp()}.png`,
      width: size.width,
      height: size.height,
      projectId,
      startDir: this.resolveSaveStartDir(projectId, places),
      places
    }
  }

  // 在主窗口弹出内部保存弹窗（App.vue ScreenshotSaveDialog）；等渲染进程回传路径或取消。
  // 托盘触发的截图（fromApp:false）不唤出主窗口，仍走系统保存面板，保持后台截图不抢前台的行为。
  requestSaveTarget(session, size) {
    if (!session.appWasActive) return this.pickSavePath(false)
    const win = this.getMainWindow()
    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) {
      return this.pickSavePath(Boolean(session.appWasActive))
    }
    try {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      app.focus({ steal: true })
    } catch { /* ignore */ }
    const request = this.buildSaveRequest(session, size)
    return new Promise(resolve => {
      this.pendingSave = { id: request.id, session, resolve }
      try {
        win.webContents.send('screenshot:saveRequest', request)
      } catch {
        this.pendingSave = null
        resolve(this.pickSavePath(Boolean(session.appWasActive)))
      }
    })
  }

  onSaveResult(event, payload) {
    const pending = this.pendingSave
    if (!pending) return
    const win = this.getMainWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return
    if (String(payload?.id || '') !== pending.id) return
    this.pendingSave = null
    const canceled = payload?.canceled === true
    const picked = canceled ? '' : String(payload?.path || '').trim()
    if (!picked) { pending.resolve(''); return }
    pending.resolve(/\.png$/i.test(picked) ? picked : `${picked}.png`)
  }

  pickSavePath(attached = false) {
    let defaultDir = this.rememberedSaveDir()
    if (!defaultDir) {
      try { defaultDir = path.join(app.getPath('pictures'), 'BongProject Screenshots') } catch { defaultDir = app.getPath('downloads') }
    }
    const options = {
      title: '保存截图',
      defaultPath: path.join(defaultDir, `screenshot-${fileStamp()}.png`),
      filters: [{ name: 'PNG 图片', extensions: ['png'] }]
    }
    const win = this.getMainWindow()
    const parent = attached && win && !win.isDestroyed() && win.isVisible() ? win : null
    const pending = parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options)
    return pending
      .then(result => {
        if (result.canceled || !result.filePath) return ''
        return /\.png$/i.test(result.filePath) ? result.filePath : `${result.filePath}.png`
      })
      .catch(() => '')
  }

  cancel() {
    const session = this.session
    if (!session) return
    this.finishSession(session).catch(() => { /* ignore */ })
  }

  // 后台（托盘）触发时的收尾：先把最前面的应用还给用户，再确认遮罩已收起；
  // 应用内触发时维持原行为——把主窗口重新聚焦。
  async finishSession(session, options = {}) {
    if (!session || session.done) return
    session.done = true
    session.finishing = true
    this.teardown(session)
    if (!session.appWasActive && session.activated) {
      try {
        const prev = await session.prevFrontPromise
        if (prev && Number(prev.pid) && Number(prev.pid) !== process.pid) {
          await runFrontAppHelper({ action: 'activate', pid: Number(prev.pid) })
        }
      } catch { /* 恢复失败时保持现状 */ }
    }
    if (session.appWasActive || session.hiddenMainWindow) this.focusMainWindow()
    if (options.notify) this.notify(options.notify)
  }

  teardown(session) {
    if (!session) return
    session.closing = true
    if (this.session === session) this.session = null
    if (session.composePending) {
      clearTimeout(session.composePending.timer)
      session.composePending.reject(new Error('已取消'))
      session.composePending = null
    }
    for (const shot of session.shots) {
      try {
        if (shot.win && !shot.win.isDestroyed()) shot.win.destroy()
      } catch { /* ignore */ }
    }
  }

  endSession() {
    this.teardown(this.session)
  }

  focusMainWindow() {
    const win = this.getMainWindow()
    if (!win || win.isDestroyed()) return
    try {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      app.focus({ steal: true })
    } catch { /* ignore */ }
  }

  notify(payload) {
    const win = this.getMainWindow()
    if (!win || win.isDestroyed()) return
    try { win.webContents.send('screenshot:done', payload) } catch { /* ignore */ }
  }
}

module.exports = { ScreenshotService }
