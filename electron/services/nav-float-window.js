const { BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const MARGIN = 4
const DEFAULT_WIDTH = 68
const DEFAULT_HEIGHT = 58
const CHANNELS = ['nav-float:resize', 'nav-float:dragMove', 'nav-float:dragEnd', 'nav-float:click', 'nav-float:contextmenu']

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

// 浮动项目按钮：独立的透明子窗口，层级在 BrowserService 的原生 WebContentsView 之上，
// 所以可以盖在网页上任意摆放、拖动。位置按主窗口内容区的比例保存（userData/nav-float.json）。
class NavFloatWindow {
  constructor({ mainWindow, userDataDir, htmlPath, preloadPath }) {
    this.menuOpen = false
    this.menuSize = null
    this.buttonBounds = null
    this.mainWindow = mainWindow
    this.file = path.join(userDataDir, 'nav-float.json')
    this.htmlPath = htmlPath
    this.preloadPath = preloadPath
    this.win = null
    this.loaded = false
    this.size = { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }
    this.ratio = this.readRatio()
    this.state = { visible: false, running: false, accent: '#2e6e8e', errorCount: 0, doneCount: 0, active: false, title: '' }
    this.handlers = null
    this.layoutListener = () => this.layout()
    mainWindow.on('resize', this.layoutListener)
    mainWindow.on('move', this.layoutListener)
    mainWindow.on('enter-full-screen', this.layoutListener)
    mainWindow.on('leave-full-screen', this.layoutListener)
    mainWindow.on('restore', this.layoutListener)
    mainWindow.on('show', this.layoutListener)
    mainWindow.on('closed', () => this.destroy())
    this.registerIpc()
  }

  readRatio() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (raw && Number.isFinite(Number(raw.rx)) && Number.isFinite(Number(raw.ry))) {
        return { rx: clamp(Number(raw.rx), 0, 1), ry: clamp(Number(raw.ry), 0, 1) }
      }
    } catch { /* 首次运行或文件损坏时使用默认位置 */ }
    return null
  }

  persistRatio() {
    if (!this.ratio) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify(this.ratio))
    } catch { /* 写入失败不影响本次会话位置 */ }
  }

  registerIpc() {
    const valid = sender => Boolean(this.win && !this.win.isDestroyed() && sender === this.win.webContents)
    this.handlers = {
      'nav-float:resize': (event, size) => {
        if (!valid(event.sender) || !size) return
        const width = Math.max(1, Math.round(Number(size.width) || 0))
        const height = Math.max(1, Math.round(Number(size.height) || 0))
        if (!width || !height || (width === this.size.width && height === this.size.height)) return
        this.size = { width, height }
        this.layout()
      },
      'nav-float:dragMove': (event, pos) => {
        if (!valid(event.sender) || !pos) return
        const screenX = Number(pos.screenX)
        const screenY = Number(pos.screenY)
        if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return
        const main = this.mainWindow
        if (!main || main.isDestroyed()) return
        const content = main.getContentBounds()
        const width = this.size.width
        const height = this.size.height
        const minX = content.x + MARGIN
        const minY = content.y + MARGIN
        const maxX = Math.max(minX, content.x + content.width - width - MARGIN)
        const maxY = Math.max(minY, content.y + content.height - height - MARGIN)
        const x = Math.round(clamp(screenX - (Number(pos.offsetX) || 0), minX, maxX))
        const y = Math.round(clamp(screenY - (Number(pos.offsetY) || 0), minY, maxY))
        if (!this.win || this.win.isDestroyed()) return
        this.win.setBounds({ x, y, width, height })
        this.ratio = {
          rx: clamp((x - content.x) / Math.max(1, content.width), 0, 1),
          ry: clamp((y - content.y) / Math.max(1, content.height), 0, 1)
        }
      },
      'nav-float:dragEnd': event => {
        if (!valid(event.sender)) return
        this.persistRatio()
      },
      'nav-float:click': event => {
        if (!valid(event.sender)) return
        const main = this.mainWindow
        if (main && !main.isDestroyed()) main.webContents.send('app:nav-float-click')
      },
      'nav-float:contextmenu': () => {
        if (this.win && !this.win.isDestroyed() && this.loaded) this.win.webContents.send('nav-float:menuMode', { open: true })
      },
      'nav-float:menuOpen': (event, size) => {
        if (!valid(event.sender)) return
        this.openMenu(size || {})
      },
      'nav-float:menuAction': (event, payload) => {
        if (!valid(event.sender)) return
        this.closeMenu()
        const main = this.mainWindow
        if (main && !main.isDestroyed()) main.webContents.send('app:nav-float-action', payload || {})
      }
    }
    for (const [channel, handler] of Object.entries(this.handlers)) ipcMain.on(channel, handler)
  }

  // 右键菜单渲染在同一透明子窗口里（DOM 菜单，样式与原来的 .bp-cmenu 一致），
  // 菜单打开时子窗口临时改成菜单大小并移到按钮旁，关闭后恢复按钮大小。
  openMenu(size) {
    const win = this.win
    const main = this.mainWindow
    if (!win || win.isDestroyed() || !main || main.isDestroyed() || !this.loaded) return
    const width = Math.max(80, Math.round(Number(size?.width) || 160))
    const height = Math.max(24, Math.round(Number(size?.height) || 72))
    const bounds = win.getBounds()
    if (!this.menuOpen) this.buttonBounds = { ...bounds }
    const content = main.getContentBounds()
    const anchor = this.buttonBounds || bounds
    const pad = 8
    const shadow = 16
    let x = Math.round(anchor.x + anchor.width - 14 - shadow)
    let y = Math.round(anchor.y + anchor.height - 4 - shadow)
    if (x + width > content.x + content.width - pad) x = Math.round(anchor.x + anchor.width - width + shadow + 6)
    if (y + height > content.y + content.height - pad) y = Math.round(anchor.y - height + 4 + shadow)
    x = Math.round(clamp(x, content.x + pad, Math.max(content.x + pad, content.x + content.width - width - pad)))
    y = Math.round(clamp(y, content.y + pad, Math.max(content.y + pad, content.y + content.height - height - pad)))
    this.menuOpen = true
    this.menuSize = { width, height }
    win.setBounds({ x, y, width, height })
  }

  closeMenu() {
    if (!this.menuOpen) return
    this.menuOpen = false
    this.menuSize = null
    this.buttonBounds = null
    const win = this.win
    if (win && !win.isDestroyed()) {
      if (this.loaded) win.webContents.send('nav-float:menuMode', { open: false })
      this.layout()
    }
  }

  ensureWindow() {
    if (this.win && !this.win.isDestroyed()) return this.win
    const main = this.mainWindow
    if (!main || main.isDestroyed()) return null
    const win = new BrowserWindow({
      width: this.size.width,
      height: this.size.height,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      roundedCorners: false,
      backgroundColor: '#00000000',
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      acceptFirstMouse: true,
      parent: main,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    })
    win.setMenu?.(null)
    this.win = win
    this.loaded = false
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null
        this.loaded = false
      }
    })
    win.webContents.on('did-finish-load', () => {
      if (this.win !== win) return
      this.loaded = true
      this.pushState()
      if (this.state.visible) this.show()
    })
    win.loadFile(this.htmlPath).catch(() => {})
    return win
  }

  pushState() {
    const win = this.win
    if (!win || win.isDestroyed() || !this.loaded) return
    win.webContents.send('nav-float:state', this.state)
  }

  layout() {
    const win = this.win
    const main = this.mainWindow
    if (!win || win.isDestroyed() || !main || main.isDestroyed()) return
    if (this.menuOpen) { this.closeMenu(); return }
    const content = main.getContentBounds()
    const { width, height } = this.size
    const minX = content.x + MARGIN
    const minY = content.y + MARGIN
    const maxX = Math.max(minX, content.x + content.width - width - MARGIN)
    const maxY = Math.max(minY, content.y + content.height - height - MARGIN)
    let x
    let y
    if (this.ratio) {
      x = content.x + this.ratio.rx * content.width
      y = content.y + this.ratio.ry * content.height
    } else {
      x = content.x + content.width - content.width * 0.036 - width
      y = content.y + content.height * 0.23
    }
    win.setBounds({
      x: Math.round(clamp(x, minX, maxX)),
      y: Math.round(clamp(y, minY, maxY)),
      width,
      height
    })
  }

  show() {
    if (!this.state.visible) return
    if (this.menuOpen) this.closeMenu()
    const win = this.ensureWindow()
    if (!win || !this.loaded) return
    this.layout()
    if (!win.isVisible()) win.showInactive()
  }

  update(patch = {}) {
    const next = { ...this.state }
    if (typeof patch.visible === 'boolean') next.visible = patch.visible
    if (typeof patch.running === 'boolean') next.running = patch.running
    if (typeof patch.active === 'boolean') next.active = patch.active
    if (typeof patch.accent === 'string' && patch.accent) next.accent = patch.accent
    if (Number.isFinite(Number(patch.errorCount))) next.errorCount = Math.max(0, Math.trunc(Number(patch.errorCount)))
    if (Number.isFinite(Number(patch.doneCount))) next.doneCount = Math.max(0, Math.trunc(Number(patch.doneCount)))
    if (typeof patch.title === 'string') next.title = patch.title
    if (Array.isArray(patch.menu)) next.menu = patch.menu
    this.state = next
    if (this.menuOpen && this.loaded && this.win && !this.win.isDestroyed()) this.win.webContents.send('nav-float:menuMode', { open: true })
    if (next.visible) {
      if (!this.win || this.win.isDestroyed()) this.ensureWindow()
      if (this.loaded) this.show()
    } else if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.win.hide()
    }
    this.pushState()
  }

  destroy() {
    const main = this.mainWindow
    if (main && !main.isDestroyed()) {
      main.removeListener('resize', this.layoutListener)
      main.removeListener('move', this.layoutListener)
      main.removeListener('enter-full-screen', this.layoutListener)
      main.removeListener('leave-full-screen', this.layoutListener)
      main.removeListener('restore', this.layoutListener)
      main.removeListener('show', this.layoutListener)
    }
    if (this.handlers) {
      for (const [channel, handler] of Object.entries(this.handlers)) ipcMain.removeListener(channel, handler)
      this.handlers = null
    }
    const win = this.win
    this.win = null
    this.loaded = false
    if (win && !win.isDestroyed()) win.destroy()
  }
}

module.exports = { NavFloatWindow }
